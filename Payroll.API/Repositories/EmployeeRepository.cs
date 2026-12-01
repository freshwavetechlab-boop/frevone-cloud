using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;
using System.Collections.Concurrent;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Xml.Linq;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository(IConfiguration configuration, AuthRepository authRepository, NotificationRepository notificationRepository, ILogger<EmployeeRepository>? logger = null)
{
    private const string InsertImportMode = "insert";
    private const string UpdateImportMode = "update";
    private const string UpsertImportMode = "upsert";
    private static readonly ConcurrentDictionary<Guid, EmployeeImportJobStatus> ImportJobs = new();
    private static readonly ConcurrentDictionary<Guid, EmployeeImportReviewState> ImportReviews = new();
    private static readonly TimeSpan ImportReviewLifetime = TimeSpan.FromMinutes(30);
    private static readonly string[] SkillCategories = ["Highly skilled", "Skilled", "Semi-skilled", "Unskilled"];
    private static readonly string[] It0000ImportHeaders = ["Date Of Joining", "Active"];
    private static readonly string[] It0001ImportHeaders = ["Work Email", "Department", "Designation", "Grade", "Employee Type", "Employee Category", "Work Location Id", "Work Location", "Reporting Manager User Id", "Reporting Manager Email", "Portal Access"];
    private static readonly string[] It0002ImportHeaders = ["First Name", "Last Name", "Gender", "Date Of Birth", "Mobile", "PAN", "Aadhaar", "UAN Number", "ESIC Number"];
    private static readonly string[] It0006ImportHeaders = ["Address", "Correspondence Address", "Permanent Address", "City", "District", "State"];
    private static readonly string[] It0008ImportHeaders = ["Salary Template Id", "Salary Template", "Annual CTC", "Monthly CTC", "Salary Json"];
    private static readonly string[] It0009ImportHeaders = ["Bank Name", "Bank Account No", "IFSC", "Payment Mode"];
    private MySqlConnection Connection() => new(configuration.GetConnectionString("Default"));
    public async Task InitializeAsync()
    {
        await using var db = Connection();
        await db.OpenAsync();
        await EnsureEmployeeInfotypeTablesAsync(db);
        await EnsureImportJobSchemaAsync(db);
        await EnsureTemplatePolicySchemaAsync(db);
    }
    // Startup initialization creates the infotype tables. Directory reads should
    // not execute DDL and INFORMATION_SCHEMA probes on every refresh.
    public async Task<IEnumerable<Employee>> GetAsync(int? clientId = null)
    {
        await using var db = Connection();
        await db.OpenAsync();
        var rows = (await db.QueryAsync<Employee>("SELECT * FROM employees WHERE (@ClientId IS NULL OR ClientId=@ClientId) ORDER BY FirstName, LastName", new { ClientId = clientId })).ToList();
        await PayrollDataTableStore.ApplyEmployeeTablesAsync(db, rows);
        var dated = await CurrentDirectorySalaryAsync(db, clientId);
        foreach (var row in rows)
            if (dated.TryGetValue(row.Id, out var salary)) ApplyDirectorySalaryView(row, salary);
        await ApplyDirectoryTemplateLabelsAsync(db, rows, clientId);
        await ApplyEmploymentStatusAsync(db, rows);
        return rows;
    }
    public async Task<int?> GetClientIdAsync(int employeeId) { await using var db = Connection(); await db.OpenAsync(); return await db.ExecuteScalarAsync<int?>("SELECT ClientId FROM employees WHERE Id=@EmployeeId", new { EmployeeId = employeeId }); }
    public async Task<IEnumerable<WorkflowApprover>> GetManagerUsersAsync(int? clientId = null)
    {
        await using var db = Connection(); await db.OpenAsync();
        return await db.QueryAsync<WorkflowApprover>(@"SELECT u.Id,u.DisplayName,u.Email,u.ClientId,COALESCE(c.Name,'All clients') ClientName
FROM authusers u
LEFT JOIN clients c ON c.Id=u.ClientId
WHERE u.IsActive=TRUE
  AND (@ClientId IS NULL OR u.ClientId=@ClientId)
ORDER BY u.DisplayName,u.Email", new { ClientId = clientId });
    }
    public async Task<EmployeeSaveResult> SaveAsync(Employee employee, string changedBy = "System", string? infotypeCode = null, string? changeReason = null)
    {
        await using var db = Connection(); await db.OpenAsync(); await EnsureEmployeeInfotypeTablesAsync(db);
        await EnsureDefaultTaxProfileTableAsync(db);
        if (employee.Id > 0 && NormalizeInfotypeCodes(infotypeCode)?.SetEquals(["0008"]) == true)
            await EnsureTemplatePolicyAvailableForWriteAsync(db);
        await using var tx = await db.BeginTransactionAsync();
        await db.ExecuteScalarAsync<int>("SELECT Id FROM clients WHERE Id=@ClientId FOR UPDATE", new { employee.ClientId }, tx);
        if (employee.Id > 0 && await db.ExecuteScalarAsync<int?>("SELECT ClientId FROM employees WHERE Id=@Id FOR UPDATE", new { employee.Id }, tx) != employee.ClientId)
            throw new InvalidOperationException("Employee does not belong to the selected client. Use the employee transfer action to change its client.");
        var personalOnly = employee.Id > 0 && NormalizeInfotypeCodes(infotypeCode)?.SetEquals(["0002"]) == true;
        var bankOnly = employee.Id > 0 && NormalizeInfotypeCodes(infotypeCode)?.SetEquals(["0009"]) == true;
        if (personalOnly)
            employee = PersonalInfotypeState(await LoadEmployeeAsync(db, employee.Id, tx)
                ?? throw new InvalidOperationException("Employee not found."), employee);
        if (bankOnly)
            employee = BankInfotypeState(await LoadEmployeeAsync(db, employee.Id, tx)
                ?? throw new InvalidOperationException("Employee not found."), employee);
        if (employee.Id > 0 && !personalOnly && !bankOnly &&
            await PrepareDirectorySalaryEditAsync(db, tx, employee, infotypeCode, changedBy, changeReason))
        {
            var receipt = await ReadSavedEmployeeCodeAsync(db, tx, employee.Id, employee.ClientId);
            await tx.CommitAsync();
            return receipt;
        }
        var identity = (await PreviewRecruitmentAsync(employee, db, tx)).Rows.Single();
        if (identity.BlockingReasons.Count > 0) throw new InvalidOperationException(string.Join(" ", identity.BlockingReasons));
        if (identity.MatchedEmployeeId.HasValue && identity.MatchedEmployeeId != employee.Id)
            throw new InvalidOperationException($"This person matches employee {identity.MatchedEmployeeCode}. Edit the existing employee instead of creating a duplicate.");
        var id = await SaveWithOpenConnectionAsync(db, employee, changedBy, infotypeCode, changeReason, tx,
            synchronizeAttendancePolicies: !personalOnly && !bankOnly, personalOnly: personalOnly, bankOnly: bankOnly);
        var saved = await ReadSavedEmployeeCodeAsync(db, tx, id, employee.ClientId);
        await tx.CommitAsync();
        return saved;
    }

    private static async Task<int> SaveWithOpenConnectionAsync(MySqlConnection db, Employee employee, string changedBy = "System", string? infotypeCode = null, string? changeReason = null, MySqlTransaction? tx = null, DateTime? effectiveDate = null, bool synchronizeAttendancePolicies = true, bool salaryOnly = false, bool personalOnly = false, bool bankOnly = false, bool datedSalaryForHire = false)
    {
        if (salaryOnly) ValidateExcelSalaryOnlyScope(employee,infotypeCode,synchronizeAttendancePolicies);
        var wasNew = employee.Id == 0;
        if (personalOnly && (wasNew || salaryOnly || bankOnly || synchronizeAttendancePolicies
            || NormalizeInfotypeCodes(infotypeCode)?.SetEquals(["0002"]) != true))
            throw new InvalidOperationException("A personal-data save requires one existing employee and only infotype0002.");
        if (bankOnly && (wasNew || salaryOnly || personalOnly || synchronizeAttendancePolicies
            || NormalizeInfotypeCodes(infotypeCode)?.SetEquals(["0009"]) != true))
            throw new InvalidOperationException("A bank-data save requires one existing employee and only infotype0009.");
        var before = employee.Id > 0 ? await LoadEmployeeAsync(db, employee.Id, tx) : null;
        await ValidateSalaryTemplateAssignmentAsync(db, employee, before, tx);
        if (!wasNew && employee.IsActive && await db.ExecuteScalarAsync<bool>("SELECT COALESCE(" + EmployeeEmploymentRules.LatestAction("e", "@Today") + ", 'Rehire') IN ('Resign','Retire','Terminate') FROM employees e WHERE e.Id=@Id AND e.ClientId=@ClientId", new { employee.Id, employee.ClientId, Today = EmployeeEmploymentRules.Today }, tx))
            throw new InvalidOperationException("This employee has left. Use the Rehire action with an effective date instead of enabling Active in a master update.");
        var actionType = wasNew ? "Hire" : "Master Update";
        if (salaryOnly)
            await WriteExcelPayrollSalaryStateAsync(db,tx!,employee);
        else if (personalOnly)
        {
            await db.ExecuteAsync(@"UPDATE employees SET FirstName=@FirstName,LastName=@LastName,Gender=@Gender,
DateOfJoining=@DateOfJoining WHERE Id=@Id AND ClientId=@ClientId", employee, tx);
            await PayrollDataTableStore.SyncEmployeePersonalOnlyAsync(db, employee, tx!);
            await db.ExecuteAsync("UPDATE employees SET PersonalJson=@PersonalJson WHERE Id=@Id AND ClientId=@ClientId", employee, tx);
        }
        else if (bankOnly)
        {
            await PayrollDataTableStore.SyncEmployeePaymentOnlyAsync(db, employee, tx!);
            await db.ExecuteAsync("UPDATE employees SET PaymentJson=@PaymentJson WHERE Id=@Id AND ClientId=@ClientId", employee, tx);
        }
        else
        {
            if (employee.Id == 0) employee.Id = (int)await db.ExecuteScalarAsync<long>(@"INSERT INTO employees (ClientId,EmployeeCode,FirstName,LastName,Gender,DateOfJoining,WorkEmail,Department,Designation,Grade,WorkLocationId,ReportingManagerId,ReportingManagerUserId,PortalAccess,SalaryStructureId,AnnualCtc,SalaryJson,PersonalJson,PaymentJson,IsActive) VALUES (@ClientId,@EmployeeCode,@FirstName,@LastName,@Gender,@DateOfJoining,@WorkEmail,@Department,@Designation,@Grade,@WorkLocationId,@ReportingManagerId,@ReportingManagerUserId,@PortalAccess,@SalaryStructureId,@AnnualCtc,@SalaryJson,@PersonalJson,@PaymentJson,@IsActive); SELECT LAST_INSERT_ID();", employee, tx);
            else await db.ExecuteAsync(@"UPDATE employees SET ClientId=@ClientId,EmployeeCode=@EmployeeCode,FirstName=@FirstName,LastName=@LastName,Gender=@Gender,DateOfJoining=@DateOfJoining,WorkEmail=@WorkEmail,Department=@Department,Designation=@Designation,Grade=@Grade,WorkLocationId=@WorkLocationId,ReportingManagerId=@ReportingManagerId,ReportingManagerUserId=@ReportingManagerUserId,PortalAccess=@PortalAccess,SalaryStructureId=@SalaryStructureId,AnnualCtc=@AnnualCtc,IsActive=@IsActive WHERE Id=@Id", employee, tx);
            if (wasNew) await EnsureDefaultTaxProfileAsync(db, employee.Id, employee.ClientId, tx);
            await PayrollDataTableStore.SyncEmployeeTablesAsync(db, employee, tx);
            await db.ExecuteAsync("UPDATE employees SET SalaryJson=@SalaryJson,PersonalJson=@PersonalJson,PaymentJson=@PaymentJson WHERE Id=@Id", employee, tx);
        }
        // A bank read overlays the still-active previous IT0009. Do not read that
        // old value back over the reviewed correction before writing its new version.
        var after = personalOnly || bankOnly ? employee : await LoadEmployeeAsync(db, employee.Id, tx) ?? employee;
        var reason = string.IsNullOrWhiteSpace(changeReason) ? wasNew ? "Employee hired" : "Infotype updated" : changeReason.Trim();
        if (bankOnly)
            await WriteAuditRowsAsync(db, after, before, actionType, effectiveDate ?? EffectiveDate(after), changedBy ?? "", NormalizeInfotypeCodes(infotypeCode), tx);
        else
            await WriteCurrentInfotypesAsync(db, after, actionType, effectiveDate ?? EffectiveDate(after), reason, changedBy, before,
                wasNew && datedSalaryForHire ? ["0000", "0001", "0002", "0006", "0009"] : wasNew ? null : NormalizeInfotypeCodes(infotypeCode), tx);
        if (synchronizeAttendancePolicies) await SyncAttendancePolicyMappingsAsync(db, after, before, tx);
        await RecruitmentEmployeeMasterSync.EmployeeSavedAsync(db, tx, before, after, changedBy ?? "System");
        return employee.Id;
    }

    private static async Task EnsureDefaultTaxProfileAsync(MySqlConnection db, int employeeId, int clientId, MySqlTransaction? tx = null)
    {
        if (tx is null) await EnsureDefaultTaxProfileTableAsync(db);
        await db.ExecuteAsync(@"INSERT INTO employee_tax_regime_selections (employee_id,client_id,financial_year,regime,status)
VALUES (@EmployeeId,@ClientId,@FinancialYear,'New','Draft')
ON DUPLICATE KEY UPDATE client_id=@ClientId",
            new { EmployeeId = employeeId, ClientId = clientId, FinancialYear = CurrentFinancialYear() }, tx);
    }

    private static async Task EnsureDefaultTaxProfileTableAsync(MySqlConnection db)
    {
        await db.ExecuteAsync(@"CREATE TABLE IF NOT EXISTS employee_tax_regime_selections (
id INT PRIMARY KEY AUTO_INCREMENT,
employee_id INT NOT NULL, client_id INT NOT NULL DEFAULT 0, financial_year VARCHAR(10) NOT NULL, regime VARCHAR(20) NOT NULL DEFAULT 'New',
status VARCHAR(30) NOT NULL DEFAULT 'Draft', submitted_at DATETIME NULL, approved_at DATETIME NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
UNIQUE KEY UX_employee_tax_regime (employee_id, financial_year));");
    }

    private static string CurrentFinancialYear()
    {
        var today = DateTime.Today;
        var startYear = today.Month >= 4 ? today.Year : today.Year - 1;
        return $"{startYear}-{(startYear + 1) % 100:00}";
    }
    public async Task<EmployeeDeletePreview?> GetDeletePreviewAsync(int id)
    {
        return await ReadManagementPreviewAsync(id);
    }
    public async Task<(bool Ok, string Error)> DeleteAsync(int id)
    {
        var preview = await GetDeletePreviewAsync(id);
        if (preview is null) return (false, "Employee not found.");
        if (preview.Links.Count > 0) return (false, $"Cannot delete {preview.EmployeeName}. Linked records: {string.Join(" | ", preview.Links)}");
        await using var db = Connection(); await db.OpenAsync();
        await db.ExecuteAsync("UPDATE employees SET IsActive=FALSE WHERE Id=@id", new { id });
        return (true, "");
    }

    public async Task<IEnumerable<EmployeeInfotypeRecord>> GetInfotypesAsync(int employeeId, bool activeOnly = false)
    {
        await using var db = Connection(); await db.OpenAsync(); await EnsureEmployeeInfotypeTablesAsync(db);
        var filter = activeOnly ? "AND t.Status='Active'" : "";
        var rows = await db.QueryAsync<EmployeeInfotypeRecord>(InfotypeHistorySql($"t.EmployeeId=@employeeId {filter}"),
            new { employeeId, Action = RecurringSalaryAction });
        return WithCurrentBasicPay(rows, activeOnly).OrderByDescending(row => row.EffectiveFrom)
            .ThenByDescending(row => row.CreatedAt).ThenByDescending(row => Math.Abs(row.Id));
    }

    public async Task<IEnumerable<EmployeeInfotypeRecord>> GetActiveInfotypesAsync(int clientId)
    {
        await using var db = Connection(); await db.OpenAsync(); await EnsureEmployeeInfotypeTablesAsync(db);
        var rows = await db.QueryAsync<EmployeeInfotypeRecord>(InfotypeHistorySql("t.ClientId=@clientId AND t.Status='Active' AND e.IsActive=TRUE"),
            new { clientId, Action = RecurringSalaryAction });
        return WithCurrentBasicPay(rows, activeOnly: true).OrderBy(row => row.EmployeeCode).ThenBy(row => row.InfotypeCode);
    }

    private static string InfotypeHistorySql(string where) => $@"{InfotypeUnionSql(where)}
UNION ALL
SELECT -CAST(t.Id AS SIGNED), t.EmployeeId,t.ClientId,e.EmployeeCode,CONCAT(e.FirstName,' ',e.LastName),
    t.InfotypeCode,t.InfotypeName,t.ActionType,t.EffectiveFrom,t.EffectiveTo,t.Status,
    JSON_REMOVE(t.DataJson,'$.RecurringInputs'),t.ChangeReason,t.CreatedBy,t.CreatedAt
FROM employee_infotype_records t JOIN employees e ON e.Id=t.EmployeeId AND e.ClientId=t.ClientId
WHERE t.InfotypeCode='0008' AND t.ActionType=@Action AND {where}";

    private static IEnumerable<EmployeeInfotypeRecord> WithCurrentBasicPay(IEnumerable<EmployeeInfotypeRecord> rows, bool activeOnly)
    {
        var today = EmployeeEmploymentRules.Today;
        var records = rows.ToList();
        foreach (var group in records.Where(row => row.InfotypeCode == "0008" && row.Status == "Active")
            .GroupBy(row => (row.ClientId, row.EmployeeId)))
        {
            // The recurring entry owns today's Basic Pay view. Dated rows still supply historical payroll.
            var ordered = group.OrderByDescending(row => row.ActionType == RecurringSalaryAction)
                .ThenByDescending(row => row.EffectiveFrom <= today && (row.EffectiveTo is null || row.EffectiveTo >= today))
                .ThenByDescending(row => row.EffectiveFrom).ThenByDescending(row => row.CreatedAt).ThenByDescending(row => Math.Abs(row.Id));
            foreach (var row in ordered.Skip(1)) row.Status = "Historical";
        }
        return activeOnly ? records.Where(row => row.Status == "Active") : records;
    }

    public async Task<IEnumerable<EmployeeAuditTrail>> GetAuditTrailAsync(int employeeId)
    {
        await using var db = Connection(); await db.OpenAsync(); await EnsureEmployeeInfotypeTablesAsync(db);
        return await db.QueryAsync<EmployeeAuditTrail>("SELECT * FROM employee_audit_trail WHERE EmployeeId=@employeeId ORDER BY ChangedAt DESC, Id DESC", new { employeeId });
    }

    public async Task<(Employee? Employee, string? Error)> ProcessActionAsync(EmployeeActionRequest request, string changedBy)
    {
        if (request.EmployeeId <= 0) return (null, "Select an employee.");
        if (!EmployeeActions.Contains(request.ActionType)) return (null, "Select a valid employee action.");
        if (request.ActionType == "Resign")
        {
            if (request.EffectiveDate.Year is < 1900 or >= 9999) return (null, "Enter a valid resignation effective date.");
            var client = await GetClientIdAsync(request.EmployeeId);
            if (client is null) return (null, "Employee not found.");
            try
            {
                await MarkResignedAsync(new() { ClientId = client.Value, EmployeeIds = [request.EmployeeId], LastWorkingDate = request.EffectiveDate.Date.AddDays(-1).ToString("yyyy-MM-dd"), Reason = request.Reason }, changedBy);
                return ((await GetAsync(client.Value)).Single(row => row.Id == request.EmployeeId), null);
            }
            catch (InvalidOperationException issue) { return (null, issue.Message); }
        }
        await using var db = Connection(); await db.OpenAsync(); await EnsureEmployeeInfotypeTablesAsync(db);
        await using var tx = await db.BeginTransactionAsync();
        await db.ExecuteScalarAsync<int?>("SELECT Id FROM employees WHERE Id=@EmployeeId FOR UPDATE", new { request.EmployeeId }, tx);
        var before = await LoadEmployeeAsync(db, request.EmployeeId, tx);
        if (before is null) return (null, "Employee not found.");
        var next = CloneEmployee(before);
        if (request.ActionType is "Promotion" or "Demotion" or "Transfer")
        {
            if (!string.IsNullOrWhiteSpace(request.Department)) next.Department = request.Department.Trim();
            if (!string.IsNullOrWhiteSpace(request.Designation)) next.Designation = request.Designation.Trim();
            if (!string.IsNullOrWhiteSpace(request.Grade)) next.Grade = request.Grade.Trim();
            if (request.WorkLocationId > 0) next.WorkLocationId = request.WorkLocationId;
        }
        if (request.ActionType is "Salary Change")
        {
            if (request.AnnualCtc > 0) next.AnnualCtc = request.AnnualCtc;
            if (!string.IsNullOrWhiteSpace(request.SalaryStructureId)) next.SalaryStructureId = request.SalaryStructureId;
            if (!string.IsNullOrWhiteSpace(request.SalaryJson) && request.SalaryJson != "{}") next.SalaryJson = request.SalaryJson;
        }
        if (request.ActionType is "Retire" or "Terminate" or "Resign") next.IsActive = false;
        if (request.ActionType == "Rehire") next.IsActive = true;

        try { await ValidateSalaryTemplateAssignmentAsync(db, next, before, tx); }
        catch (InvalidOperationException issue) { return (null, issue.Message); }
        await db.ExecuteAsync(@"UPDATE employees SET Department=@Department,Designation=@Designation,Grade=@Grade,WorkLocationId=@WorkLocationId,SalaryStructureId=@SalaryStructureId,AnnualCtc=@AnnualCtc,SalaryJson=@SalaryJson,IsActive=@IsActive WHERE Id=@Id", next, tx);
        await PayrollDataTableStore.SyncEmployeeTablesAsync(db, next, tx);
        var after = await LoadEmployeeAsync(db, request.EmployeeId, tx) ?? next;
        await WriteCurrentInfotypesAsync(db, after, request.ActionType, request.EffectiveDate, request.Reason, changedBy, before, ActionInfotypeCodes(request.ActionType), tx);
        await SyncAttendancePolicyMappingsAsync(db, after, before, tx);
        await tx.CommitAsync();
        return (after, null);
    }

    public async Task<EmployeeImportResult> ImportCsvAsync(int clientId, IFormFile file)
    {
        return await ImportCsvAsync(clientId, file, UpsertImportMode);
    }

    public async Task<EmployeeImportResult> ImportCsvAsync(int clientId, IFormFile file, string? mode)
    {
        return await ImportCsvAsync(clientId, file, mode, null, null);
    }

    public async Task<EmployeeImportResult> ImportCsvAsync(int clientId, IFormFile? file, string? mode, Guid? reviewToken, string? decisionsJson, string? forceSalaryActor = null, int requestedByUserId = 0, string? cleanupActor = null)
    {
        if (!TryNormalizeImportMode(mode, out var normalizedMode, out var error))
            return new EmployeeImportResult(0, 0, 0, [error]);
        var prepared = await PrepareReviewedImportAsync(clientId, file, normalizedMode, reviewToken, decisionsJson, forceSalaryActor, cleanupActor);
        if (prepared.Error is not null) return prepared.Error;
        if (requestedByUserId > 0) prepared.Workbook!.AssignmentActor = $"User #{requestedByUserId}";
        return await ImportWorkbookAsync(clientId, prepared.Workbook!, normalizedMode);
    }

    public async Task<EmployeeImportJobStatus> StartImportCsvJobAsync(int clientId, IFormFile file)
    {
        return await StartImportCsvJobAsync(clientId, file, UpsertImportMode);
    }

    public async Task<EmployeeImportJobStatus> StartImportCsvJobAsync(int clientId, IFormFile file, string? mode)
    {
        return await StartImportCsvJobAsync(clientId, file, mode, null, null);
    }

    public async Task<EmployeeImportJobStatus> StartImportCsvJobAsync(int clientId, IFormFile? file, string? mode, Guid? reviewToken, string? decisionsJson, string? forceSalaryActor = null, int requestedByUserId = 0, string? cleanupActor = null)
    {
        if (!TryNormalizeImportMode(mode, out var normalizedMode, out var modeError))
        {
            var failed = new EmployeeImportJobStatus(Guid.NewGuid(), "Failed", 0, 0, 0, 0, [modeError]) { ClientId = clientId, RequestedByUserId = requestedByUserId };
            RememberImportRejection(failed);
            return failed;
        }
        var prepared = await PrepareReviewedImportAsync(clientId, file, normalizedMode, reviewToken, decisionsJson, forceSalaryActor, cleanupActor);
        if (prepared.Error is not null)
        {
            var result = prepared.Error;
            var state = result.RequiresConfirmation ? "NeedsConfirmation" : "Failed";
            var failed = new EmployeeImportJobStatus(Guid.NewGuid(), state, result.TotalRows, 0, 0, 0, result.Errors, result.ReviewToken, result.RequiresConfirmation, result.ReviewRows) { ClientId = clientId, RequestedByUserId = requestedByUserId };
            RememberImportRejection(failed);
            return failed;
        }
        var workbook = prepared.Workbook!;
        return await QueueEmployeeImportAsync(clientId, requestedByUserId, workbook, normalizedMode);
    }

    public async Task<EmployeeImportPreflightResult> PreflightImportCsvAsync(int clientId, IFormFile file, string? mode, string? forceSalaryActor = null, string? cleanupActor = null)
    {
        PruneImportReviews();
        if (!TryNormalizeImportMode(mode, out var normalizedMode, out var modeError))
            return new EmployeeImportPreflightResult(Guid.Empty, 0, false, false,
                [new EmployeeImportPreflightRow(1, "Employees", "", "Blocked", null, null, null, [], [modeError], [])],
                DateTime.UtcNow);
        var workbook = (await ParseImportWorkbookAsync(file)) with { ForceSalaryActor = forceSalaryActor ?? "", CleanupActor = cleanupActor };
        var result = await BuildImportPreflightAsync(clientId, workbook, normalizedMode);
        if (result.ReviewToken != Guid.Empty)
            ImportReviews[result.ReviewToken] = new EmployeeImportReviewState(clientId, normalizedMode, workbook, result, result.ExpiresAtUtc, await HashFileAsync(file));
        return result;
    }

    private async Task<(EmployeeImportWorkbook? Workbook, EmployeeImportResult? Error)> PrepareReviewedImportAsync(
        int clientId, IFormFile? file, string normalizedMode, Guid? reviewToken, string? decisionsJson, string? forceSalaryActor, string? cleanupActor)
    {
        PruneImportReviews();
        if (reviewToken.HasValue)
        {
            // Claim the token atomically so two confirmation requests cannot
            // queue the same reviewed workbook at the same time.
            if (!ImportReviews.TryRemove(reviewToken.Value, out var review))
                return (null, new EmployeeImportResult(0, 0, 0, ["Employee import review has expired or was already used. Run preflight again."]));
            if (review.ClientId != clientId || !string.Equals(review.Mode, normalizedMode, StringComparison.OrdinalIgnoreCase))
            {
                RestoreImportReview(reviewToken.Value, review);
                return (null, new EmployeeImportResult(review.Result.TotalRows, 0, 0, ["Review token does not belong to this client/import mode."]));
            }
            if (!string.Equals(review.Workbook.ForceSalaryActor, forceSalaryActor ?? "", StringComparison.Ordinal))
            {
                RestoreImportReview(reviewToken.Value, review);
                return (null, new EmployeeImportResult(review.Result.TotalRows, 0, 0, ["Use the same administrator and force setting that reviewed this assignment."]));
            }
            if (review.Workbook.CleanupActor != cleanupActor)
            {
                RestoreImportReview(reviewToken.Value, review);
                return (null, new EmployeeImportResult(review.Result.TotalRows, 0, 0, ["Use the same administrator and test payroll cleanup option as the preview."]));
            }
            if (file is null || file.Length == 0)
            {
                RestoreImportReview(reviewToken.Value, review);
                return (null, new EmployeeImportResult(review.Result.TotalRows, 0, 0, ["Re-upload the reviewed employee file when confirming the import."], review.Result.ReviewToken, true, review.Result.Rows));
            }
            if (!string.Equals(await HashFileAsync(file), review.FileHash, StringComparison.Ordinal))
            {
                RestoreImportReview(reviewToken.Value, review);
                return (null, new EmployeeImportResult(review.Result.TotalRows, 0, 0, ["The confirmation file is different from the reviewed file. Run preflight again."], review.Result.ReviewToken, true, review.Result.Rows));
            }
            var confirmed = ApplyImportReviewDecisions(review, decisionsJson);
            if (confirmed.Error is not null)
            {
                RestoreImportReview(reviewToken.Value, review);
                return (null, confirmed.Error);
            }
            return (confirmed.Workbook, null);
        }

        if (cleanupActor is not null) return (null, new EmployeeImportResult(0, 0, 0, ["Preview and confirm the test payroll records before removal."]));
        if (!string.IsNullOrEmpty(forceSalaryActor))
            return (null, new EmployeeImportResult(0, 0, 0, ["Review the forced salary template assignment before submitting it."]));
        if (file is null || file.Length == 0)
            return (null, new EmployeeImportResult(0, 0, 0, ["Select an employee CSV or Excel file."]));
        var workbook = await ParseImportWorkbookAsync(file);
        var preflight = await BuildImportPreflightAsync(clientId, workbook, normalizedMode);
        if (!preflight.CanImport || preflight.RequiresConfirmation)
        {
            ImportReviews[preflight.ReviewToken] = new EmployeeImportReviewState(clientId, normalizedMode, workbook, preflight, preflight.ExpiresAtUtc, await HashFileAsync(file));
            var errors = !preflight.CanImport
                ? preflight.Rows.SelectMany(row => row.BlockingReasons.Select(reason => $"{row.Sheet} row {row.RowNumber}: {reason}")).Distinct().ToList()
                : ["Employee import needs explicit review before any rows are saved."];
            return (null, new EmployeeImportResult(preflight.TotalRows, 0, 0, errors, preflight.ReviewToken, preflight.RequiresConfirmation, preflight.Rows));
        }
        return (workbook, null);
    }

    private async Task<EmployeeImportPreflightResult> BuildImportPreflightAsync(int clientId, EmployeeImportWorkbook workbook, string importMode, MySqlConnection? activeDb = null, MySqlTransaction? tx = null, bool validateConfigured = true, bool identityOnly = false)
    {
        var token = Guid.NewGuid();
        var expiresAt = DateTime.UtcNow.Add(ImportReviewLifetime);
        var totalRows = CountImportRows(workbook);
        var header = GetEmployeeDataSheet(workbook).FirstOrDefault() ?? [];
        var hasCleanupHeader = header.Any(h => Norm(h) == Norm(RemoveTestPayroll));
        if (hasCleanupHeader != (workbook.CleanupActor is not null) || hasCleanupHeader &&
            (importMode != UpdateImportMode || workbook.ForceSalaryDefaults || workbook.Sheets.Count != 1
            || !header.Any(h => Norm(h) == Norm(AssignSalaryOnly)) || !header.Any(h => Norm(h) == Norm(AssignTemplatePolicy))))
            return new(Guid.Empty, totalRows, false, false, [new(1, "Employees", "", "Blocked", null, null, null, [],
                ["Test payroll removal requires an administrator's reviewed bulk salary template assignment."], [])], expiresAt);
        if (workbook.ForceSalaryDefaults && (importMode != UpdateImportMode || workbook.Sheets.Count != 1
            || GetEmployeeDataSheet(workbook).FirstOrDefault()?.Any(header => Norm(header) == Norm(AssignSalaryOnly)) != true))
            return new(Guid.Empty, totalRows, false, false, [new(1, "Employees", "", "Blocked", null, null, null, [],
                ["Force is available only for a template-only assignment of selected Employee Master records."], [])], expiresAt);
        if (totalRows == 0)
            return new EmployeeImportPreflightResult(token, 0, false, false,
                [new EmployeeImportPreflightRow(1, "Employees", "", "Blocked", null, null, null, [], ["Import file has no data rows."], [])],
                expiresAt);

        // The identity preflight applies to the flat Employees worksheet. Existing
        // infotype workbooks retain their established Employee Code contract.
        if (HasDataSheet(workbook, "0001 Org Assignment", "0002 Personal Data", "0006 Addresses", "0008 Basic Pay", "0009 Bank Details"))
        {
            if (workbook.Sheets.Values.Any(sheet => sheet.FirstOrDefault()?.Any(h => Norm(h) == Norm(SalaryInputDate) || Norm(h) == Norm(SalaryApplyMode) || Norm(h) == Norm(AssignSalaryOnly) || h.Contains(SalaryInputMarker, StringComparison.OrdinalIgnoreCase)) == true))
                return new(token, totalRows, false, false, [new(1, "Employees", "", "Blocked", null, null, null, [],
                    ["Import mapped salary inputs in a flat Employees worksheet without additional infotype sheets."], [])], expiresAt);
            var payRows = GetSheet(workbook, "0008 Basic Pay");
            if (payRows.Count > 1)
            {
                var payMap = HeaderMap(payRows[0]);
                var errors = new List<EmployeeImportPreflightRow>();
                for (var i = 1; i < payRows.Count; i++)
                {
                    try { ReadImportAnnualCtc(payRows[i], payMap); }
                    catch (InvalidOperationException error)
                    {
                        errors.Add(new(i + 1, "0008 Basic Pay", Cell(payRows[i], payMap, "Employee Code"), "Blocked",
                            null, null, null, [], [error.Message], []));
                    }
                }
                if (errors.Count > 0) return new(Guid.Empty, totalRows, false, false, errors, expiresAt);
            }
            return new EmployeeImportPreflightResult(token, totalRows, true, false, [], expiresAt);
        }

        await using var ownedDb = activeDb is null ? Connection() : null;
        var db = activeDb ?? ownedDb!;
        if (activeDb is null) await db.OpenAsync();
        var rows = GetEmployeeDataSheet(workbook);
        var map = rows.Count > 0 ? HeaderMap(rows[0]) : new Dictionary<string, int>();
        var assignmentOnly = HasHeader(map, AssignSalaryOnly);
        var existing = assignmentOnly
            ? await ReadTemplateAssignmentTargetsAsync(db, clientId, rows.Skip(1).Select(row => AssignmentEmployeeId(row, map)).Where(id => id > 0).Distinct().ToArray(), tx,
                HasHeader(map, AssignTemplatePolicy) || HasHeader(map, ApplyTemplateForward))
            : (await db.QueryAsync<Employee>("SELECT * FROM employees WHERE ClientId=@clientId", new { clientId }, tx)).ToList();
        if (!assignmentOnly) await PayrollDataTableStore.ApplyEmployeeTablesAsync(db, existing, tx);
        var resultRows = assignmentOnly
            ? BuildTemplateAssignmentRows(rows, map, GetEmployeeDataSheetName(workbook), existing)
            : BuildImportIdentityPreflightRows(workbook, importMode, existing, includeFieldChanges: !identityOnly, allowDuplicateRowChoice: !identityOnly);

        if (validateConfigured && !assignmentOnly)
        {
            var forms = await EmployeeAttributeRepository.ExchangeFormsAsync(db, clientId, tx);
            var columns = EmployeeAttributeRepository.Columns(forms).ToDictionary(column => column.Code, StringComparer.OrdinalIgnoreCase);
            var customHeaders = rows[0].Select((header, index) => (Code: EmployeeAttributeRepository.HeaderKey(header), Index: index)).Where(column => column.Code.Length > 0).ToList();
            for (var index = 0; index < resultRows.Count; index++)
            {
                var item = resultRows[index]; var source = rows[item.RowNumber - 1];
                var input = customHeaders.Select(header => new EmployeeFieldInput(header.Code, header.Index < source.Count ? source[header.Index] : "")).ToList();
                var errors = new List<string>();
                if (customHeaders.Any(header => !columns.ContainsKey(header.Code))) errors.Add("A configured field is no longer active. Download the latest template.");
                if (customHeaders.GroupBy(header => header.Code).Any(group => group.Count() > 1)) errors.Add("A configured field header is duplicated.");
                foreach (var value in input.Where(value => columns.ContainsKey(value.Code) && !string.IsNullOrWhiteSpace(value.Value)))
                    try { EmployeeAttributeRepository.ParseCell(columns[value.Code].Field, value.Value); }
                    catch (InvalidOperationException error) { errors.Add(error.Message); }
                if (!item.MatchedEmployeeId.HasValue)
                    foreach (var required in columns.Values.Where(column => column.Field.IsRequired))
                        if (!input.Any(value => value.Code == required.Code && !string.IsNullOrWhiteSpace(value.Value))) errors.Add(required.Field.Label + " is required.");
                var changes = errors.Count > 0 || input.Count == 0 ? [] : await EmployeeAttributeRepository.TransferChangesAsync(db, item.MatchedEmployeeId ?? 0, clientId, forms, input.Where(value => !string.IsNullOrWhiteSpace(value.Value)).ToList(), tx);
                resultRows[index] = item with { Changes = [..item.Changes, ..changes.Where(change => change.OldValue != change.NewValue)], BlockingReasons = [..item.BlockingReasons, ..errors], MatchStatus = errors.Count > 0 ? "Blocked" : item.MatchStatus, CanResolveConflict = errors.Count == 0 && item.CanResolveConflict, CanGenerateEmployeeCode = errors.Count == 0 && item.CanGenerateEmployeeCode };
            }
        }

        if (!identityOnly && rows.Count > 0)
            await ReviewBulkSalaryAsync(db, tx, clientId, workbook, rows, map, existing, resultRows, importMode);
        FinalizeImportDuplicateGroups(resultRows);

        // A mixed workbook remains actionable: blocked rows can be explicitly
        // skipped while clean rows proceed. All-blocked/fatal files cannot import.
        var canImport = resultRows.Any(row => row.BlockingReasons.Count == 0 || row.CanResolveConflict);
        var requiresConfirmation = resultRows.Any(RowRequiresConfirmation);
        return new EmployeeImportPreflightResult(token, totalRows, canImport, requiresConfirmation, resultRows, expiresAt);
    }

    private static (EmployeeImportWorkbook? Workbook, EmployeeImportResult? Error) ApplyImportReviewDecisions(EmployeeImportReviewState review, string? decisionsJson)
        => ApplyImportReviewDecisions(review.Workbook, review.Result, decisionsJson);

    internal static (EmployeeImportWorkbook? Workbook, EmployeeImportResult? Error) ApplyImportReviewDecisions(
        EmployeeImportWorkbook sourceWorkbook, EmployeeImportPreflightResult review, string? decisionsJson)
    {
        List<EmployeeImportDecision> decisions;
        try
        {
            decisions = string.IsNullOrWhiteSpace(decisionsJson)
                ? []
                : JsonSerializer.Deserialize<List<EmployeeImportDecision>>(decisionsJson, new JsonSerializerOptions { PropertyNameCaseInsensitive = true }) ?? [];
        }
        catch (JsonException ex)
        {
            return (null, new EmployeeImportResult(review.TotalRows, 0, 0, [$"Decisions JSON is invalid: {ex.Message}"], review.ReviewToken, true, review.Rows));
        }

        var decisionMap = decisions
            .GroupBy(decision => $"{Norm(decision.Sheet)}:{decision.RowNumber}", StringComparer.OrdinalIgnoreCase)
            .ToDictionary(group => group.Key, group => group.Last(), StringComparer.OrdinalIgnoreCase);
        var errors = ValidateDuplicateImportChoices(review.Rows, decisionMap);
        var workbook = CloneWorkbook(sourceWorkbook);
        var sheetName = GetEmployeeDataSheetName(workbook);
        if (!workbook.Sheets.TryGetValue(sheetName, out var rows) || rows.Count == 0)
            return (null, new EmployeeImportResult(review.TotalRows, 0, 0, ["Employee worksheet is no longer available."], review.ReviewToken, true, review.Rows));
        var map = HeaderMap(rows[0]);
        var skipRows = new HashSet<int>();

        foreach (var reviewRow in review.Rows)
        {
            var prefix = $"{reviewRow.Sheet} row {reviewRow.RowNumber}";
            decisionMap.TryGetValue($"{Norm(reviewRow.Sheet)}:{reviewRow.RowNumber}", out var decision);
            if (reviewRow.BlockingReasons.Count > 0 && !reviewRow.CanResolveConflict)
            {
                if (string.Equals(decision?.Action?.Trim(), "skip", StringComparison.OrdinalIgnoreCase))
                {
                    skipRows.Add(reviewRow.RowNumber);
                    continue;
                }
                errors.Add($"{prefix}: this row is blocked and must be explicitly skipped. {string.Join(" | ", reviewRow.BlockingReasons)}");
                continue;
            }

            if (RowRequiresConfirmation(reviewRow) && decision is null)
            {
                errors.Add($"{prefix}: explicit update/insert/skip confirmation is required.");
                continue;
            }

            var defaultAction = reviewRow.MatchedEmployeeId.HasValue ? "update" : "insert";
            var action = (decision?.Action ?? defaultAction).Trim().ToLowerInvariant();
            if (action == "skip")
            {
                skipRows.Add(reviewRow.RowNumber);
                continue;
            }
            if (action is not ("update" or "insert"))
            {
                errors.Add($"{prefix}: action must be update, insert, or skip.");
                continue;
            }

            if (action == "update")
            {
                var employeeId = decision?.EmployeeId ?? reviewRow.MatchedEmployeeId;
                if (!employeeId.HasValue || employeeId.Value <= 0)
                {
                    errors.Add($"{prefix}: select the existing employee to update.");
                    continue;
                }
                var reviewedCandidates = reviewRow.CandidateEmployees ?? [];
                if (reviewRow.CanResolveConflict && reviewedCandidates.All(candidate => candidate.EmployeeId != employeeId.Value))
                {
                    errors.Add($"{prefix}: selected employee is not one of the reviewed identity candidates.");
                    continue;
                }
                if (!reviewRow.CanResolveConflict && reviewRow.MatchedEmployeeId.HasValue && employeeId.Value != reviewRow.MatchedEmployeeId.Value)
                {
                    errors.Add($"{prefix}: confirmed employee does not match the reviewed employee.");
                    continue;
                }
                var selectedCandidate = reviewedCandidates.FirstOrDefault(candidate => candidate.EmployeeId == employeeId.Value);
                var selectedChanges = reviewRow.DuplicateGroup is not null ? reviewRow.Changes : selectedCandidate?.Changes ?? reviewRow.Changes;
                var fieldChoices = decision?.FieldChoices is null
                    ? new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
                    : new Dictionary<string, string>(decision.FieldChoices, StringComparer.OrdinalIgnoreCase);
                foreach (var change in selectedChanges.Where(change => change.Sensitive || change.PayrollImpact))
                {
                    if (!fieldChoices.TryGetValue(change.Field, out var fieldChoice)
                        || fieldChoice is null
                        || (fieldChoice = fieldChoice.Trim()) is not ("keepExisting" or "useImported"))
                    {
                        errors.Add($"{prefix}: choose keepExisting or useImported for {change.Label}.");
                        continue;
                    }
                    if (fieldChoice == "keepExisting")
                    {
                        BlankImportField(rows[reviewRow.RowNumber - 1], map, change.Field);
                        continue;
                    }
                    if (IsIdentityField(change.Field))
                    {
                        var evidence = (reviewRow.IdentityEvidence ?? []).FirstOrDefault(item => item.Field.Equals(change.Field, StringComparison.OrdinalIgnoreCase));
                        var otherOwners = evidence?.Candidates.Where(candidate => candidate.EmployeeId != employeeId.Value).ToList() ?? [];
                        if (otherOwners.Count > 0)
                            errors.Add($"{prefix}: imported {change.Label} already belongs to {string.Join(", ", otherOwners.Select(candidate => candidate.EmployeeCode))}; choose keepExisting.");
                    }
                }
                if (HasHeader(map, AssignSalaryOnly))
                {
                    var removePayslips = selectedChanges.Any(change => change.Field == TestPayslipsField)
                        && fieldChoices.GetValueOrDefault(TestPayslipsField) == "useImported";
                    if (selectedChanges.Any(change => change.Field == TestPayslipsField) && !removePayslips)
                        errors.Add($"{prefix}: skip this row or explicitly confirm removing its reviewed test payslips.");
                    if (fieldChoices.GetValueOrDefault("salaryTemplateId") == "keepExisting" || !removePayslips && selectedChanges.All(change => change.Field != "salaryTemplateId"))
                        skipRows.Add(reviewRow.RowNumber);
                }
                else if (HasHeader(map, SalaryInputDate) || Cell(rows[reviewRow.RowNumber - 1], map, SalaryApplyMode).Length > 0)
                {
                    var source = rows[reviewRow.RowNumber - 1];
                    var mapped = ReadSalaryInputColumns(rows[0]);
                    if (fieldChoices.GetValueOrDefault("salaryTemplateId") == "keepExisting")
                    {
                        if (selectedChanges.Any(change => (change.Field == "annualCtc" || change.Field.StartsWith("salaryInput:", StringComparison.Ordinal)) &&
                            fieldChoices.GetValueOrDefault(change.Field) == "useImported"))
                            errors.Add($"{prefix}: imported salary amounts belong to the selected template. Apply that template or keep the existing salary amounts.");
                        foreach (var column in mapped)
                            if (column.Index < source.Count) source[column.Index] = "";
                        BlankImportField(source, map, "annualCtc");
                    }
                    if (Cell(source, map, "Annual CTC").Length == 0 && Cell(source, map, "Monthly CTC").Length == 0
                        && mapped.All(column => string.IsNullOrWhiteSpace(source.ElementAtOrDefault(column.Index))))
                    {
                        BlankImportField(source, map, "salaryTemplateId");
                        if (HasHeader(map, SalaryInputDate)) SetImportCell(source, map, SalaryInputDate, "");
                        if (HasHeader(map, SalaryApplyMode)) SetImportCell(source, map, SalaryApplyMode, "");
                    }
                }
                EnsureImportHeader(rows, map, "Employee ID");
                EnsureImportHeader(rows, map, "Employee Code");
                SetImportCell(rows[reviewRow.RowNumber - 1], map, "Employee ID", employeeId.Value.ToString());
                SetImportCell(rows[reviewRow.RowNumber - 1], map, "Employee Code", selectedCandidate?.EmployeeCode ?? reviewRow.MatchedEmployeeCode ?? reviewRow.ProposedEmployeeCode);
            }
            else
            {
                if (reviewRow.MatchStatus is "MatchedByEmployeeId" or "MatchedByEmployeeCode" or "MatchedByIdentifiers" or "IdentityConflict" or "DuplicateWorkbookRows")
                {
                    errors.Add($"{prefix}: an exact identifier already belongs to {reviewRow.MatchedEmployeeCode}; it cannot be inserted as another employee.");
                    continue;
                }
                if (string.IsNullOrWhiteSpace(reviewRow.ProposedEmployeeCode))
                {
                    errors.Add($"{prefix}: Employee Code is required before inserting.");
                    continue;
                }
            }
        }

        if (errors.Count > 0)
            return (null, new EmployeeImportResult(review.TotalRows, 0, 0, errors, review.ReviewToken, true, review.Rows));
        foreach (var rowNumber in skipRows.OrderByDescending(value => value))
            if (rowNumber > 1 && rowNumber <= rows.Count) rows.RemoveAt(rowNumber - 1);
        return (workbook, null);
    }

    private static Dictionary<string, List<Employee>> BuildIdentityMap(IEnumerable<Employee> employees, Func<Employee, string> selector)
    {
        var result = new Dictionary<string, List<Employee>>(StringComparer.OrdinalIgnoreCase);
        foreach (var employee in employees)
        {
            var key = selector(employee);
            if (string.IsNullOrWhiteSpace(key)) continue;
            if (!result.TryGetValue(key, out var matches)) result[key] = matches = [];
            matches.Add(employee);
        }
        return result;
    }

    private static List<Employee> LookupIdentity(Dictionary<string, List<Employee>> map, string key) =>
        string.IsNullOrWhiteSpace(key) || !map.TryGetValue(key, out var matches) ? [] : matches;

    private static void AddIdentifierMatches(
        Dictionary<int, (Employee Employee, List<string> Reasons)> candidates,
        IEnumerable<Employee> matches,
        string reason)
    {
        foreach (var employee in matches)
        {
            if (!candidates.TryGetValue(employee.Id, out var candidate))
                candidates[employee.Id] = (employee, [reason]);
            else if (!candidate.Reasons.Contains(reason, StringComparer.OrdinalIgnoreCase))
                candidate.Reasons.Add(reason);
        }
    }

    private static void AddReviewCandidate(
        Dictionary<int, (Employee Employee, List<string> Reasons)> candidates,
        Employee employee,
        string reason)
    {
        if (!candidates.TryGetValue(employee.Id, out var candidate))
            candidates[employee.Id] = (employee, [reason]);
        else if (!candidate.Reasons.Contains(reason, StringComparer.OrdinalIgnoreCase))
            candidate.Reasons.Add(reason);
    }

    private static List<EmployeeImportIdentityEvidence> BuildIdentityEvidence(
        List<string> row,
        Dictionary<string, int> headers,
        Dictionary<int, Employee> byId,
        Dictionary<string, List<Employee>> byCode,
        Dictionary<string, List<Employee>> byMobile,
        Dictionary<string, List<Employee>> byAadhaar,
        Dictionary<string, List<Employee>> byPan,
        Dictionary<string, List<Employee>> byBank)
    {
        var evidence = new List<EmployeeImportIdentityEvidence>();

        void Add(string field, string label, string header, bool sensitive, string normalized, IEnumerable<Employee> candidates, Func<Employee, string> existingValue)
        {
            if (!HasHeader(headers, header)) return;
            var uploaded = Cell(row, headers, header);
            if (string.IsNullOrWhiteSpace(uploaded)) return;
            evidence.Add(new EmployeeImportIdentityEvidence(
                field,
                label,
                sensitive ? MaskIdentityValue(field, uploaded) : uploaded.Trim(),
                sensitive,
                candidates.Select(employee => new EmployeeImportEvidenceCandidate(
                    employee.Id,
                    employee.EmployeeCode,
                    $"{employee.FirstName} {employee.LastName}".Trim(),
                    sensitive ? MaskIdentityValue(field, existingValue(employee)) : existingValue(employee))).ToList()));
        }

        var idText = Cell(row, headers, "Employee ID");
        var idCandidates = int.TryParse(idText, out var employeeId) && byId.TryGetValue(employeeId, out var byIdEmployee) ? new[] { byIdEmployee } : [];
        Add("employeeId", "Employee ID", "Employee ID", false, idText, idCandidates, employee => employee.Id.ToString());
        var code = Cell(row, headers, "Employee Code");
        Add("employeeCode", "Employee Code", "Employee Code", false, NormalizeCode(code), LookupIdentity(byCode, NormalizeCode(code)), employee => employee.EmployeeCode);
        var mobile = Cell(row, headers, "Mobile");
        Add("mobile", "Mobile", "Mobile", true, NormalizeMobile(mobile), LookupIdentity(byMobile, NormalizeMobile(mobile)), employee => employee.PersonalDetails?.Mobile ?? "");
        var aadhaar = Cell(row, headers, "Aadhaar");
        Add("aadhaar", "Aadhaar", "Aadhaar", true, NormalizeAadhaar(aadhaar), LookupIdentity(byAadhaar, NormalizeAadhaar(aadhaar)), employee => employee.PersonalDetails?.AadhaarNumber ?? "");
        var pan = Cell(row, headers, "PAN");
        Add("pan", "PAN", "PAN", true, NormalizePan(pan), LookupIdentity(byPan, NormalizePan(pan)), employee => employee.PersonalDetails?.PanNumber ?? "");
        var bank = Cell(row, headers, "Bank Account No");
        Add("bankAccountNo", "Bank Account", "Bank Account No", true, NormalizeBankAccount(bank), LookupIdentity(byBank, NormalizeBankAccount(bank)), employee => employee.PaymentDetails?.BankAccountNo ?? "");
        return evidence;
    }

    private static void TrackWorkbookIdentifier(Dictionary<string, List<int>> values, string label, string normalized, int rowIndex)
    {
        if (string.IsNullOrWhiteSpace(normalized)) return;
        var key = $"{label}:{normalized}";
        if (!values.TryGetValue(key, out var rows)) values[key] = rows = [];
        rows.Add(rowIndex);
    }

    private static List<Employee> FindNameAddressMatches(IEnumerable<Employee> existing, List<string> row, Dictionary<string, int> map)
    {
        var name = NormalizeWords($"{Cell(row, map, "First Name")} {Cell(row, map, "Last Name")}");
        var addresses = new[]
        {
            Cell(row, map, "Address"),
            Cell(row, map, "Correspondence Address"),
            Cell(row, map, "Permanent Address")
        }.Select(NormalizeWords).Where(value => !string.IsNullOrWhiteSpace(value)).ToHashSet(StringComparer.OrdinalIgnoreCase);
        if (string.IsNullOrWhiteSpace(name) || addresses.Count == 0) return [];
        return existing.Where(employee =>
        {
            if (!string.Equals(NormalizeWords($"{employee.FirstName} {employee.LastName}"), name, StringComparison.OrdinalIgnoreCase)) return false;
            var personal = employee.PersonalDetails ?? new EmployeePersonalDetails();
            var employeeAddresses = new[] { personal.Address, personal.CorrespondenceAddress, personal.PermanentAddress }
                .Select(NormalizeWords)
                .Where(value => !string.IsNullOrWhiteSpace(value));
            return employeeAddresses.Any(addresses.Contains);
        }).ToList();
    }

    private static List<EmployeeImportFieldChange> BuildImportChanges(List<string> row, Dictionary<string, int> map, Employee? existing, decimal? annualCtc)
    {
        // New rows are initial data capture, not changes requiring per-row approval.
        if (existing is not { } current) return [];
        var personal = current.PersonalDetails ?? new EmployeePersonalDetails();
        var payment = current.PaymentDetails ?? new EmployeePaymentDetails();
        var changes = new List<EmployeeImportFieldChange>();

        void Add(string header, string field, string oldValue, bool sensitive = false, bool payrollImpact = false, Func<string, string>? compare = null)
        {
            if (!HasHeader(map, header)) return;
            var next = Cell(row, map, header);
            if (string.IsNullOrWhiteSpace(next)) return;
            compare ??= value => value.Trim();
            if (string.Equals(compare(oldValue ?? ""), compare(next), StringComparison.OrdinalIgnoreCase)) return;
            changes.Add(new EmployeeImportFieldChange(
                field,
                header,
                sensitive ? MaskIdentityValue(field, oldValue) : oldValue ?? "",
                sensitive ? MaskIdentityValue(field, next) : next,
                sensitive,
                payrollImpact));
        }

        Add("First Name", "firstName", current.FirstName ?? "");
        Add("Last Name", "lastName", current.LastName ?? "");
        Add("Gender", "gender", current.Gender ?? "");
        Add("Date Of Joining", "dateOfJoining", current.DateOfJoining ?? "", payrollImpact: true, compare: NormalizeDate);
        Add("Date Of Birth", "dateOfBirth", personal.DateOfBirth, compare: NormalizeDate);
        Add("Work Email", "workEmail", current.WorkEmail ?? "", sensitive: true);
        Add("Mobile", "mobile", personal.Mobile, sensitive: true, compare: NormalizeMobileForComparison);
        Add("Department", "department", current.Department ?? "");
        Add("Designation", "designation", current.Designation ?? "");
        Add("Grade", "grade", current.Grade ?? "");
        Add("Employee Type", "employmentType", personal.EmploymentType);
        Add("Employee Category", "skillCategory", personal.SkillCategory);
        Add("Work Location Id", "workLocationId", current.WorkLocationId <= 0 ? "" : current.WorkLocationId.ToString());
        Add("Reporting Manager User Id", "reportingManagerUserId", current.ReportingManagerUserId?.ToString() ?? "");
        Add("Portal Access", "portalAccess", current.PortalAccess ? "TRUE" : "FALSE", sensitive: true, compare: NormalizeBoolean);
        Add("Active", "active", current.IsActive ? "TRUE" : "FALSE", payrollImpact: true, compare: NormalizeBoolean);
        Add("Salary Template Id", "salaryTemplateId", current.SalaryStructureId ?? "", payrollImpact: true);
        if (annualCtc is { } amount && current.AnnualCtc != amount)
            changes.Add(new("annualCtc", "Annual CTC", ExcelMasterNumber(current.AnnualCtc), ExcelMasterNumber(amount), false, true));
        Add("Salary Json", "salaryJson", current.SalaryJson ?? "{}", payrollImpact: true);
        Add("PAN", "pan", personal.PanNumber, sensitive: true, compare: NormalizePanForComparison);
        Add("Aadhaar", "aadhaar", personal.AadhaarNumber, sensitive: true, compare: NormalizeAadhaarForComparison);
        Add("UAN Number", "uanNumber", personal.UanNumber, sensitive: true, compare: NormalizeAlphaNumeric);
        Add("ESIC Number", "esicNumber", personal.EsicNumber, sensitive: true, compare: NormalizeAlphaNumeric);
        Add("Address", "address", personal.Address);
        Add("Correspondence Address", "correspondenceAddress", personal.CorrespondenceAddress);
        Add("Permanent Address", "permanentAddress", personal.PermanentAddress);
        Add("Bank Name", "bankName", payment.BankName, payrollImpact: true);
        Add("Bank Account No", "bankAccountNo", payment.BankAccountNo, sensitive: true, payrollImpact: true, compare: NormalizeBankForComparison);
        Add("IFSC", "ifsc", payment.IfscCode, sensitive: true, payrollImpact: true, compare: NormalizeAlphaNumeric);
        Add("Payment Mode", "paymentMode", payment.PaymentMode, payrollImpact: true);
        return changes;
    }

    private static bool RowRequiresConfirmation(EmployeeImportPreflightRow row) =>
        row.DuplicateGroup is not null || row.BlockingReasons.Count > 0
        || row.MatchStatus is "MatchedByIdentifiers" or "ProbableDuplicate"
        || row.Changes.Any(change => change.Sensitive || change.PayrollImpact);

    private static string NormalizeCode(string? value) => (value ?? "").Trim().ToUpperInvariant();
    private static string NormalizeDigits(string? value) => new((value ?? "").Where(char.IsDigit).ToArray());
    private static string NormalizeAlphaNumeric(string? value) => new((value ?? "").Where(char.IsLetterOrDigit).Select(char.ToUpperInvariant).ToArray());
    private static string NormalizeMobile(string? value)
    {
        var digits = NormalizeDigits(value);
        if (digits.Length < 10 || IsPlaceholder(digits)) return "";
        return digits.Length > 10 ? digits[^10..] : digits;
    }
    private static string NormalizeMobileForComparison(string? value)
    {
        var digits = NormalizeDigits(value);
        return digits.Length > 10 ? digits[^10..] : digits;
    }
    private static string NormalizeAadhaar(string? value)
    {
        var digits = NormalizeDigits(value);
        return digits.Length == 12 && !IsPlaceholder(digits) ? digits : "";
    }
    private static string NormalizePan(string? value)
    {
        var normalized = NormalizeAlphaNumeric(value);
        return Regex.IsMatch(normalized, @"^[A-Z]{5}[0-9]{4}[A-Z]$") ? normalized : "";
    }
    // Scientific display text cannot establish an exact account number. Never
    // expand an exponent or reconstruct digits that Excel may have rounded away.
    internal const string UnreliableBankIdentityMessage = "Bank Account is stored in scientific notation; its exact digits are unreliable. Review the original text and Employee Master bank details before importing. No bank value was changed.";
    internal static bool IsScientificBankAccount(string? value) =>
        Regex.IsMatch((value ?? "").Trim().TrimStart('\'').Trim(), @"^[+-]?[0-9]+(?:[.][0-9]+)?[eE][+-]?[0-9]+$", RegexOptions.CultureInvariant);

    private static string NormalizeBankAccount(string? value)
    {
        if (IsScientificBankAccount(value)) return "";
        var normalized = NormalizeAlphaNumeric(value);
        return normalized.Length >= 6 && !IsPlaceholder(normalized) ? normalized : "";
    }
    private static string NormalizeAadhaarForComparison(string? value) => NormalizeDigits(value);
    private static string NormalizePanForComparison(string? value) => NormalizeAlphaNumeric(value);
    private static string NormalizeBankForComparison(string? value) => NormalizeAlphaNumeric(value);
    private static bool IsPlaceholder(string value) =>
        string.IsNullOrWhiteSpace(value)
        || value is "NA" or "NIL" or "NONE" or "NOTAVAILABLE"
        || value.All(character => character == '0');
    private static string NormalizeWords(string? value) => string.Join(' ', Regex.Matches((value ?? "").ToLowerInvariant(), @"[\p{L}\p{N}]+").Select(match => match.Value));
    private static string NormalizeBoolean(string? value) =>
        (value ?? "").Trim().ToLowerInvariant() switch
        {
            "true" or "yes" or "active" or "1" => "true",
            "false" or "no" or "inactive" or "0" => "false",
            _ => (value ?? "").Trim().ToLowerInvariant()
        };
    private static string NormalizeDate(string? value) => TryDate(value ?? "", out var date) ? date : (value ?? "").Trim();
    private static string MaskIdentityValue(string field, string? value)
    {
        var normalized = NormalizeAlphaNumeric(value);
        if (string.IsNullOrWhiteSpace(normalized)) return "";
        if (field.Equals("mobile", StringComparison.OrdinalIgnoreCase))
        {
            var digits = NormalizeMobileForComparison(value);
            if (digits.Length <= 6) return $"••{digits}";
            return $"{digits[..2]}••••{digits[^4..]}";
        }
        if (field.Equals("pan", StringComparison.OrdinalIgnoreCase))
        {
            if (normalized.Length <= 5) return $"••{normalized}";
            return $"{normalized[..3]}•••••{normalized[^2..]}";
        }
        var visible = normalized.Length <= 4 ? normalized : normalized[^4..];
        return $"••••{visible}";
    }

    private static EmployeeImportWorkbook CloneWorkbook(EmployeeImportWorkbook workbook) =>
        new(workbook.Sheets.ToDictionary(
            sheet => sheet.Key,
            sheet => sheet.Value.Select(row => row.ToList()).ToList(),
            StringComparer.OrdinalIgnoreCase))
        {
            SalaryWitnesses = new(workbook.SalaryWitnesses),
            SalaryTemplateWitnesses = new(workbook.SalaryTemplateWitnesses),
            ForceSalaryActor = workbook.ForceSalaryActor,
            CleanupActor = workbook.CleanupActor,
            TestPayrollReviews = new(workbook.TestPayrollReviews),
            TemplatePolicyWitnesses = new(workbook.TemplatePolicyWitnesses),
            AssignmentActor = workbook.AssignmentActor
        };

    private static string GetEmployeeDataSheetName(EmployeeImportWorkbook workbook)
    {
        foreach (var name in new[] { "Employees", "Employee", "CSV" })
        {
            var exact = workbook.Sheets.Keys.FirstOrDefault(key => string.Equals(Norm(key), Norm(name), StringComparison.OrdinalIgnoreCase));
            if (exact is not null) return exact;
        }
        return workbook.Sheets
            .Where(sheet => !new[] { "references", "reference", "masters", "instructions" }.Contains(Norm(sheet.Key), StringComparer.OrdinalIgnoreCase))
            .FirstOrDefault(sheet => sheet.Value.Skip(1).Any(row => !Blank(row))).Key ?? "Employees";
    }

    private static void EnsureImportHeader(List<List<string>> rows, Dictionary<string, int> map, string header)
    {
        if (HasHeader(map, header)) return;
        var index = rows[0].Count;
        rows[0].Add(header);
        map[Norm(header)] = index;
        for (var row = 1; row < rows.Count; row++)
            while (rows[row].Count <= index) rows[row].Add("");
    }

    private static void SetImportCell(List<string> row, Dictionary<string, int> map, string header, string value)
    {
        var index = map[Norm(header)];
        while (row.Count <= index) row.Add("");
        row[index] = value;
    }

    private static void BlankImportField(List<string> row, Dictionary<string, int> map, string field)
    {
        if (field.StartsWith("salaryInput:", StringComparison.OrdinalIgnoreCase))
        {
            var suffix = Norm(SalaryInputMarker + field["salaryInput:".Length..] + "]");
            foreach (var (header, index) in map)
                if (header.EndsWith(suffix, StringComparison.OrdinalIgnoreCase) && index < row.Count) row[index] = "";
            return;
        }
        var headers = field switch
        {
            "dateOfJoining" => new[] { "Date Of Joining" },
            "workEmail" => ["Work Email"],
            "portalAccess" => ["Portal Access"],
            "active" => ["Active"],
            "salaryTemplateId" => ["Salary Template Id"],
            "annualCtc" => ["Annual CTC", "Monthly CTC"],
            "salaryJson" => ["Salary Json"],
            "mobile" => ["Mobile"],
            "pan" => ["PAN"],
            "aadhaar" => ["Aadhaar"],
            "uanNumber" => ["UAN Number"],
            "esicNumber" => ["ESIC Number"],
            "bankAccountNo" => ["Bank Account No"],
            "bankName" => ["Bank Name"],
            "ifsc" => ["IFSC"],
            "paymentMode" => ["Payment Mode"],
            _ => Array.Empty<string>()
        };
        foreach (var header in headers)
        {
            if (!map.TryGetValue(Norm(header), out var index)) continue;
            while (row.Count <= index) row.Add("");
            row[index] = "";
        }
    }

    private static bool IsIdentityField(string field) =>
        field is "mobile" or "aadhaar" or "pan" or "bankAccountNo";

    private static void PruneImportReviews()
    {
        var now = DateTime.UtcNow;
        foreach (var review in ImportReviews.Where(item => item.Value.ExpiresAtUtc <= now))
            ImportReviews.TryRemove(review.Key, out _);
    }

    private static void RestoreImportReview(Guid token, EmployeeImportReviewState review)
    {
        if (review.ExpiresAtUtc > DateTime.UtcNow)
            ImportReviews.TryAdd(token, review);
    }

    private static async Task<string> HashFileAsync(IFormFile file)
    {
        await using var stream = file.OpenReadStream();
        return Convert.ToHexString(await SHA256.HashDataAsync(stream));
    }

    public async Task<byte[]> BuildImportTemplateAsync(int clientId)
    {
        await using var db = Connection(); await db.OpenAsync();
        await PayrollDataTableStore.EnsureAsync(db);
        var client = await db.QueryFirstOrDefaultAsync<(int Id, string Name)>("SELECT Id, Name FROM clients WHERE Id=@clientId", new { clientId });
        var drops = (await db.QueryAsync<(string Type, string Value)>("SELECT Type, Value FROM dropdownmasters WHERE IsActive=TRUE AND (ClientId=0 OR ClientId=@clientId) AND Type IN ('Department','Designation','Employee Grade','Employee Category','Employment Type') ORDER BY Type, Value", new { clientId })).ToList();
        var locations = (await db.QueryAsync<LocationRef>("SELECT Id, Name, City, State FROM worklocations WHERE ClientId=@clientId AND IsActive=TRUE ORDER BY Name", new { clientId })).ToList();
        var templates = ReadSalaryTemplates(await PayrollDataTableStore.GetSetupJsonAsync(db)).Where(template => TemplateForClient(template, clientId)).ToList();
        string First(string type, string fallback) => drops.FirstOrDefault(item => item.Type == type).Value ?? fallback;
        var location = locations.FirstOrDefault();
        var template = templates.FirstOrDefault();
        var managerUsers = (await db.QueryAsync<UserRef>("SELECT Id,DisplayName,Email FROM authusers WHERE IsActive=TRUE AND (ClientId IS NULL OR ClientId=@clientId) ORDER BY DisplayName,Email", new { clientId })).ToList();
        var manager = managerUsers.FirstOrDefault();
        var employeeHeaders = new[]
        {
            "Employee Code", "First Name", "Last Name", "Gender", "Date Of Joining", "Date Of Birth", "Work Email", "Mobile",
            "Department", "Designation", "Grade", "Employee Type", "Employee Category", "Work Location", "Reporting Manager Email", "Portal Access", "Active",
            "Salary Template", "Annual CTC", "Monthly CTC", "PAN", "Aadhaar", "UAN Number", "ESIC Number", "Address", "Correspondence Address",
            "Permanent Address", "Bank Name", "Bank Account No", "IFSC", "Payment Mode", "Change Reason"
        };
        var employeeExample = new[]
        {
            "EMP001", "Rahul", "Sharma", "Male", "2026-04-01", "1995-01-15", "rahul@example.com", "9876543210",
            First("Department", ""), First("Designation", ""), First("Employee Grade", ""), First("Employment Type", ""), First("Employee Category", SkillCategories[0]), location?.Name ?? "", manager?.Email ?? "",
            "TRUE", "TRUE", template?.Name ?? "", template?.AnnualCtc ?? "600000", "", "ABCDE1234F", "123412341234", "100200300400", "",
            "Local address", "Correspondence address", "Permanent address", "HDFC Bank", "50100123456789", "HDFC0001234", "Bank Transfer", "Initial upload"
        };
        var instructions = new List<string[]>
        {
            new[] { "Column", "Required", "How to fill", "Validation" },
            new[] { "Employee Code", "Yes", "Unique employee code. Existing code updates that employee.", "No duplicate code in the file." },
            new[] { "First Name", "No", "Employee first name.", "Optional for bulk upload." },
            new[] { "Last Name", "No", "Employee last name.", "" },
            new[] { "Gender", "No", "Male, Female, or Other.", "Must match allowed values." },
            new[] { "Date Of Joining", "No", "Use yyyy-MM-dd, e.g. 2026-04-01.", "Optional. If filled, it must be a valid date." },
            new[] { "Work Email", "No", "Employee office email.", "Cannot already belong to another employee." },
            new[] { "Department / Designation / Grade", "No", "Use the master name.", "New names are added to the selected client after validation." },
            new[] { "Employee Type", "No", "Full time, part time, contractual, or your employment type.", "Existing Employment Type values are reused; new names are added for this client." },
            new[] { "Employee Category", "No", "Highly skilled, Skilled, Semi-skilled, or Unskilled.", "Used for workforce category reporting." },
            new[] { "Work Location", "No", "Use the work location name, not ID.", "Existing names are reused; new names are added to this client after validation." },
            new[] { "Reporting Manager Email", "No", "Use manager login email from Users.", "Must match an active user for the client or global user." },
            new[] { "Salary Template", "No", "Use salary template name, not ID.", "Must match one active salary template for the client." },
            new[] { "Annual CTC / Monthly CTC", "No", "Fill either amount. Monthly CTC is multiplied by 12.", "If you fill both, Monthly CTC must equal Annual CTC divided by 12, rounded to two decimals." },
            new[] { "Portal Access / Active", "No", "TRUE/FALSE, YES/NO, 1/0, Active/Inactive.", "Defaults are preserved for existing employees." },
            new[] { "Bank / Address / Statutory IDs", "No", "Fill text values directly.", "Stored as provided. Format validation is currently relaxed." }
        };
        var references = new List<string[]> { new[] { "Reference Type", "Id", "Value", "Extra", "Notes" } };
        if (client.Id > 0) references.Add(new[] { "Client", client.Id.ToString(), client.Name, "", "Selected client" });
        references.AddRange(drops.Select(item => new[] { item.Type, "", item.Value, "", "" }));
        references.AddRange(SkillCategories.Where(value => !drops.Any(item => item.Type == "Employee Category" && item.Value.Equals(value, StringComparison.OrdinalIgnoreCase))).Select(value => new[] { "Employee Category", "", value, "", "" }));
        references.AddRange(locations.Select(item => new[] { "Work Location", item.Id.ToString(), item.Name, item.City, item.State }));
        references.AddRange(managerUsers.Select(item => new[] { "Manager User", item.Id.ToString(), item.DisplayName, item.Email, "" }));
        references.AddRange(templates.Select(item => new[] { "Salary Template", item.Id, item.Name, item.AnnualCtc, $"ClientId={RefId(item.ClientId)}" }));
        references.AddRange(new[] { new[] { "Gender", "", "Male", "", "" }, new[] { "Gender", "", "Female", "", "" }, new[] { "Gender", "", "Other", "", "" } });
        references.AddRange(new[] { new[] { "Payment Mode", "", "Bank Transfer", "", "" }, new[] { "Payment Mode", "", "Cheque", "", "" }, new[] { "Payment Mode", "", "Cash", "", "" } });
        references.AddRange(new[] { new[] { "Boolean", "", "TRUE", "", "Allowed values: TRUE/FALSE, YES/NO, 1/0, Active/Inactive" }, new[] { "Date Format", "", "yyyy-MM-dd", "", "Example: 2026-04-01" } });
        var configured = EmployeeAttributeRepository.Columns(await EmployeeAttributeRepository.ExchangeFormsAsync(db, clientId));
        employeeHeaders = employeeHeaders.Concat(configured.Select(column => column.Header)).ToArray();
        employeeExample = employeeExample.Concat(configured.Select(_ => "")).ToArray();
        instructions.AddRange(configured.Select(column => new[] { column.Header, column.Field.IsRequired ? "New employees" : "No", column.Field.HelpText, $"{column.Field.FieldTypeCode}; keep the CUSTOM marker. Blank cells preserve existing data." }));
        references.AddRange(configured.SelectMany(column => column.Field.Options.Where(option => option.IsActive).Select(option => new[] { column.Header, option.OptionCode, option.OptionLabel, "", "Use this option code; separate multiple codes with a semicolon." })));
        return BuildXlsx(("Employees", new[] { employeeHeaders, employeeExample }), ("Instructions", instructions), ("References", references));
    }

    async Task<EmployeeImportResult> ImportWorkbookAsync(int clientId, EmployeeImportWorkbook workbook, string importMode, Func<int, int, int, Task>? progress = null)
    {
        await using var db = Connection(); await db.OpenAsync(); await EnsureEmployeeInfotypeTablesAsync(db); await PayrollDataTableStore.EnsureAsync(db);
        var totalRows = CountImportRows(workbook);
        var inserted = 0;
        var updated = 0;
        var completed = 0;
        try
        {
            var employeeRows = GetEmployeeDataSheet(workbook);
            if (employeeRows.FirstOrDefault() is { } headers && HasHeader(HeaderMap(headers), AssignSalaryOnly))
                return await ImportTemplateAssignmentsAsync(db, clientId, workbook, employeeRows, importMode, progress);
            if (totalRows == 0) return new EmployeeImportResult(0, 0, 0, ["Import file has no data rows."]);
            var validDrops = (await db.QueryAsync<(string Type, string Value)>("SELECT Type, Value FROM dropdownmasters WHERE IsActive=TRUE AND (ClientId=0 OR ClientId=@clientId) AND Type IN ('Department','Designation','Employee Grade','Employee Category','Employment Type')", new { clientId })).GroupBy(x => x.Type).ToDictionary(x => x.Key, x => x.Select(v => v.Value).ToHashSet(StringComparer.OrdinalIgnoreCase), StringComparer.OrdinalIgnoreCase);
            if (!validDrops.TryGetValue("Employee Category", out var categoryValues)) validDrops["Employee Category"] = categoryValues = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            categoryValues.UnionWith(SkillCategories);
            var originalDrops = validDrops.ToDictionary(x => x.Key, x => x.Value.ToHashSet(StringComparer.OrdinalIgnoreCase), StringComparer.OrdinalIgnoreCase);
            var locations = (await db.QueryAsync<LocationRef>("SELECT Id, Name, City, State FROM worklocations WHERE ClientId=@clientId AND IsActive=TRUE", new { clientId })).ToList();
            var locationsById = locations.ToDictionary(x => x.Id);
            var locationsByName = locations.GroupBy(x => x.Name, StringComparer.OrdinalIgnoreCase).ToDictionary(x => x.Key, x => x.ToList(), StringComparer.OrdinalIgnoreCase);
            var managerUsers = (await db.QueryAsync<UserRef>("SELECT Id,DisplayName,Email FROM authusers WHERE IsActive=TRUE AND (ClientId IS NULL OR ClientId=@clientId)", new { clientId })).ToList();
            var managerUsersById = managerUsers.ToDictionary(x => x.Id);
            var managerUsersByEmail = managerUsers.Where(x => !string.IsNullOrWhiteSpace(x.Email)).GroupBy(x => x.Email.Trim(), StringComparer.OrdinalIgnoreCase).ToDictionary(x => x.Key, x => x.First(), StringComparer.OrdinalIgnoreCase);
            var salaryTemplates = ReadSalaryTemplates(await PayrollDataTableStore.GetSetupJsonAsync(db)).Where(template => TemplateForClient(template, clientId)).ToList();
            var salaryTemplateById = salaryTemplates.ToDictionary(x => x.Id, StringComparer.OrdinalIgnoreCase);
            var salaryTemplateByName = salaryTemplates.GroupBy(x => x.Name, StringComparer.OrdinalIgnoreCase).ToDictionary(x => x.Key, x => x.ToList(), StringComparer.OrdinalIgnoreCase);
            var existing = (await db.QueryAsync<Employee>("SELECT * FROM employees WHERE ClientId=@clientId", new { clientId })).ToList();
            await PayrollDataTableStore.ApplyEmployeeTablesAsync(db, existing);
            var existingById = existing.ToDictionary(x => x.Id);
            var existingByCode = existing.Where(x => !string.IsNullOrWhiteSpace(x.EmployeeCode)).GroupBy(x => x.EmployeeCode, StringComparer.OrdinalIgnoreCase).ToDictionary(x => x.Key, x => x.First(), StringComparer.OrdinalIgnoreCase);
            var existingByEmail = existing.Where(x => !string.IsNullOrWhiteSpace(x.WorkEmail)).GroupBy(x => x.WorkEmail, StringComparer.OrdinalIgnoreCase).ToDictionary(x => x.Key, x => x.First(), StringComparer.OrdinalIgnoreCase);
            var customForms = await EmployeeAttributeRepository.ExchangeFormsAsync(db, clientId);
            var customColumns = EmployeeAttributeRepository.Columns(customForms).ToDictionary(column => column.Code, StringComparer.OrdinalIgnoreCase);
            var drafts = new Dictionary<string, EmployeeImportDraft>(StringComparer.OrdinalIgnoreCase);
            var errors = new List<string>();

            EmployeeImportDraft? DraftFor(string code, int rowNumber, string sheet, int? employeeId = null)
            {
                code = code.Trim();
                if (importMode == InsertImportMode && employeeId.HasValue)
                {
                    errors.Add($"{sheet} row {rowNumber}: Employee ID cannot be supplied in insert mode; IDs are generated by HRMS.");
                    return null;
                }
                var foundById = employeeId.HasValue ? existingById.GetValueOrDefault(employeeId.Value) : null;
                var foundByCode = !string.IsNullOrWhiteSpace(code) ? existingByCode.GetValueOrDefault(code) : null;

                if (employeeId.HasValue && foundById is null)
                {
                    errors.Add($"{sheet} row {rowNumber}: Employee ID {employeeId.Value} does not belong to this client.");
                    return null;
                }
                if (foundById is not null && !string.IsNullOrWhiteSpace(code) && !string.Equals(foundById.EmployeeCode, code, StringComparison.OrdinalIgnoreCase))
                {
                    errors.Add($"{sheet} row {rowNumber}: Employee ID {employeeId} belongs to employee code \"{foundById.EmployeeCode}\", not \"{code}\".");
                    return null;
                }
                if (foundById is not null && foundByCode is not null && foundById.Id != foundByCode.Id)
                {
                    errors.Add($"{sheet} row {rowNumber}: Employee ID {employeeId} and Employee Code \"{code}\" identify different employees.");
                    return null;
                }

                var matched = foundById ?? foundByCode;
                if (importMode == InsertImportMode && matched is not null)
                {
                    errors.Add($"{sheet} row {rowNumber}: Employee Code \"{matched.EmployeeCode}\" already exists. Insert mode accepts new employees only.");
                    return null;
                }
                if (importMode == UpdateImportMode && matched is null)
                {
                    errors.Add($"{sheet} row {rowNumber}: Employee \"{code}\" was not found. Update mode accepts existing employees only.");
                    return null;
                }

                var draftKey = matched is not null ? $"id:{matched.Id}" : $"code:{code}";
                if (drafts.TryGetValue(draftKey, out var existingDraft)) return existingDraft;
                var employee = matched is not null ? CloneEmployee(matched) : new Employee { ClientId = clientId, EmployeeCode = code, IsActive = true, SalaryJson = "{}", PersonalJson = "{}", PaymentJson = "{}", PersonalDetails = new EmployeePersonalDetails(), PaymentDetails = new EmployeePaymentDetails() };
                var draft = new EmployeeImportDraft(employee, rowNumber);
                drafts[draftKey] = draft;
                return draft;
            }

            void Mark(EmployeeImportDraft draft, string infotypeCode, string reason)
            {
                draft.Infotypes.Add(infotypeCode);
                if (!string.IsNullOrWhiteSpace(reason)) draft.ChangeReason = reason.Trim();
            }

            void ApplyCtc(Employee employee, List<string> row, Dictionary<string, int> map, SalaryTemplateRef? template, string sheet, int rowNumber)
            {
                try
                {
                    if (ReadImportAnnualCtc(row, map) is { } ctc) employee.AnnualCtc = ctc;
                    else if (HasHeader(map, "Annual CTC") && (!HasHeader(map, "Monthly CTC") || employee.Id == 0)
                        && template is not null && employee.AnnualCtc <= 0
                        && decimal.TryParse(template.AnnualCtc, System.Globalization.NumberStyles.Number, System.Globalization.CultureInfo.InvariantCulture, out var defaultCtc))
                        employee.AnnualCtc = defaultCtc;
                }
                catch (InvalidOperationException error) { errors.Add($"{sheet} row {rowNumber}: {error.Message}"); }
            }

            bool AddCodeError(string sheet, int rowNumber, string code, HashSet<string> seen)
            {
                if (string.IsNullOrWhiteSpace(code)) { errors.Add($"{sheet} row {rowNumber}: Employee Code is required."); return true; }
                if (!seen.Add(code)) { errors.Add($"{sheet} row {rowNumber}: Employee Code \"{code}\" is duplicated in this sheet."); return true; }
                return false;
            }

            void ProcessOrgRows(List<List<string>> rows, string sheet)
            {
                if (rows.Count < 2) return;
                var map = HeaderMap(rows[0]);
                var writesActions = HasAnyHeader(map, It0000ImportHeaders);
                var writesOrg = HasAnyHeader(map, It0001ImportHeaders);
                if (!writesActions && !writesOrg) { errors.Add($"{sheet}: no supported organizational or action headers were supplied."); return; }
                var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                for (var i = 1; i < rows.Count; i++)
                {
                    var row = rows[i]; if (Blank(row)) continue;
                    var rowNumber = i + 1; var code = Cell(row, map, "Employee Code");
                    if (AddCodeError(sheet, rowNumber, code, seen)) continue;
                    var draft = DraftFor(code, rowNumber, sheet); if (draft is null) continue;
                    var employee = draft.Employee;
                    var reason = Cell(row, map, "Change Reason");
                    if (writesActions)
                    {
                        if (HasHeader(map, "Date Of Joining"))
                        {
                            if (TryDate(Cell(row, map, "Date Of Joining"), out var doj)) { if (!string.IsNullOrWhiteSpace(doj)) employee.DateOfJoining = doj; }
                            else errors.Add($"{sheet} row {rowNumber}: Date Of Joining must be yyyy-MM-dd.");
                        }
                        if (HasHeader(map, "Active"))
                        {
                            if (TryBool(Cell(row, map, "Active"), employee.IsActive, out var active)) employee.IsActive = active;
                            else errors.Add($"{sheet} row {rowNumber}: Active must be TRUE/FALSE.");
                        }
                        Mark(draft, "0000", reason);
                    }
                    if (writesOrg)
                    {
                        if (HasHeader(map, "Work Email"))
                        {
                            var email = Cell(row, map, "Work Email");
                            if (!string.IsNullOrWhiteSpace(email))
                            {
                                if (!EmailOk(email)) errors.Add($"{sheet} row {rowNumber}: Work Email is not a valid email address.");
                                else
                                {
                                    employee.WorkEmail = email;
                                    if (existingByEmail.TryGetValue(email, out var emailOwner) && emailOwner.Id != employee.Id) errors.Add($"{sheet} row {rowNumber}: Work Email already belongs to employee {emailOwner.EmployeeCode}.");
                                }
                            }
                        }
                        if (HasHeader(map, "Department")) { var value = Cell(row, map, "Department"); ValidateMaster("Department", value, validDrops, errors, rowNumber, "Department", sheet); SetIfAny(next => employee.Department = next, value); }
                        if (HasHeader(map, "Designation")) { var value = Cell(row, map, "Designation"); ValidateMaster("Designation", value, validDrops, errors, rowNumber, "Designation", sheet); SetIfAny(next => employee.Designation = next, value); }
                        if (HasHeader(map, "Grade")) { var value = Cell(row, map, "Grade"); ValidateMaster("Employee Grade", value, validDrops, errors, rowNumber, "Grade", sheet); SetIfAny(next => employee.Grade = next, value); }
                        if (HasHeader(map, "Employee Type")) { var value = Cell(row, map, "Employee Type"); ValidateMaster("Employment Type", value, validDrops, errors, rowNumber, "Employee Type", sheet); SetIfAny(next => employee.PersonalDetails.EmploymentType = next, value); }
                        if (HasHeader(map, "Employee Category")) { var value = Cell(row, map, "Employee Category"); ValidateMaster("Employee Category", value, validDrops, errors, rowNumber, "Employee Category", sheet); SetIfAny(next => employee.PersonalDetails.SkillCategory = next, value); }
                        if (HasAnyHeader(map, "Work Location Id", "Work Location"))
                        {
                            var locationId = ResolveWorkLocationId(Cell(row, map, "Work Location Id"), Cell(row, map, "Work Location"), locationsById, locationsByName, errors, sheet, rowNumber);
                            if (locationId.HasValue) employee.WorkLocationId = locationId.Value;
                        }
                        if (HasAnyHeader(map, "Reporting Manager User Id", "Reporting Manager Email"))
                        {
                            var managerUserId = ResolveManagerUserId(Cell(row, map, "Reporting Manager User Id"), Cell(row, map, "Reporting Manager Email"), managerUsersById, managerUsersByEmail, errors, sheet, rowNumber);
                            if (managerUserId.HasValue) employee.ReportingManagerUserId = managerUserId.Value;
                        }
                        if (HasHeader(map, "Portal Access"))
                        {
                            if (TryBool(Cell(row, map, "Portal Access"), employee.PortalAccess, out var portal)) employee.PortalAccess = portal;
                            else errors.Add($"{sheet} row {rowNumber}: Portal Access must be TRUE/FALSE.");
                        }
                        Mark(draft, "0001", reason);
                    }
                }
            }

            void ProcessPersonalRows(List<List<string>> rows, string sheet)
            {
                if (rows.Count < 2) return;
                var map = HeaderMap(rows[0]);
                if (!HasAnyHeader(map, It0002ImportHeaders)) { errors.Add($"{sheet}: no supported personal-data headers were supplied."); return; }
                var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                for (var i = 1; i < rows.Count; i++)
                {
                    var row = rows[i]; if (Blank(row)) continue;
                    var rowNumber = i + 1; var code = Cell(row, map, "Employee Code");
                    if (AddCodeError(sheet, rowNumber, code, seen)) continue;
                    var draft = DraftFor(code, rowNumber, sheet); if (draft is null) continue;
                    var employee = draft.Employee; var personal = employee.PersonalDetails ?? new EmployeePersonalDetails(); employee.PersonalDetails = personal;
                    if (HasHeader(map, "First Name")) SetIfAny(value => employee.FirstName = value, Cell(row, map, "First Name"));
                    if (HasHeader(map, "Last Name")) SetIfAny(value => employee.LastName = value, Cell(row, map, "Last Name"));
                    if (HasHeader(map, "Gender")) { var gender = Cell(row, map, "Gender"); if (!string.IsNullOrWhiteSpace(gender)) { if (!new[] { "Male", "Female", "Other" }.Contains(gender, StringComparer.OrdinalIgnoreCase)) errors.Add($"{sheet} row {rowNumber}: Gender must be Male, Female, or Other."); else employee.Gender = gender; } }
                    if (HasHeader(map, "Date Of Birth")) { if (TryDate(Cell(row, map, "Date Of Birth"), out var dob)) { if (!string.IsNullOrWhiteSpace(dob)) personal.DateOfBirth = dob; } else errors.Add($"{sheet} row {rowNumber}: Date Of Birth must be yyyy-MM-dd."); }
                    SetIfAny(value => personal.Mobile = value, Cell(row, map, "Mobile"));
                    SetIfAny(value => personal.PanNumber = value, Cell(row, map, "PAN"));
                    SetIfAny(value => personal.AadhaarNumber = value, Cell(row, map, "Aadhaar"));
                    SetIfAny(value => personal.UanNumber = value, Cell(row, map, "UAN Number"));
                    SetIfAny(value => personal.EsicNumber = value, Cell(row, map, "ESIC Number"));
                    Mark(draft, "0002", Cell(row, map, "Change Reason"));
                }
            }

            void ProcessAddressRows(List<List<string>> rows, string sheet)
            {
                if (rows.Count < 2) return;
                var map = HeaderMap(rows[0]);
                if (!HasAnyHeader(map, It0006ImportHeaders)) { errors.Add($"{sheet}: no supported address headers were supplied."); return; }
                var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                for (var i = 1; i < rows.Count; i++)
                {
                    var row = rows[i]; if (Blank(row)) continue;
                    var rowNumber = i + 1; var code = Cell(row, map, "Employee Code");
                    if (AddCodeError(sheet, rowNumber, code, seen)) continue;
                    var draft = DraftFor(code, rowNumber, sheet); if (draft is null) continue;
                    var personal = draft.Employee.PersonalDetails ?? new EmployeePersonalDetails(); draft.Employee.PersonalDetails = personal;
                    SetIfAny(value => personal.Address = value, Cell(row, map, "Address"));
                    SetIfAny(value => personal.CorrespondenceAddress = value, Cell(row, map, "Correspondence Address"));
                    SetIfAny(value => personal.PermanentAddress = value, Cell(row, map, "Permanent Address"));
                    Mark(draft, "0006", Cell(row, map, "Change Reason"));
                }
            }

            void ProcessPayRows(List<List<string>> rows, string sheet)
            {
                if (rows.Count < 2) return;
                var map = HeaderMap(rows[0]);
                if (!HasAnyHeader(map, It0008ImportHeaders)) { errors.Add($"{sheet}: no supported basic-pay headers were supplied."); return; }
                var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                for (var i = 1; i < rows.Count; i++)
                {
                    var row = rows[i]; if (Blank(row)) continue;
                    var rowNumber = i + 1; var code = Cell(row, map, "Employee Code");
                    if (AddCodeError(sheet, rowNumber, code, seen)) continue;
                    var draft = DraftFor(code, rowNumber, sheet); if (draft is null) continue;
                    var employee = draft.Employee;
                    var template = HasAnyHeader(map, "Salary Template Id", "Salary Template")
                        ? ResolveSalaryTemplate(Cell(row, map, "Salary Template Id"), Cell(row, map, "Salary Template"), salaryTemplateById, salaryTemplateByName, errors, sheet, rowNumber)
                        : null;
                    if (template is not null) employee.SalaryStructureId = template.Id;
                    ApplyCtc(employee, row, map, template, sheet, rowNumber);
                    if (HasHeader(map, "Salary Json"))
                    {
                        var salaryJson = Cell(row, map, "Salary Json");
                        if (!string.IsNullOrWhiteSpace(salaryJson))
                        {
                            if (JsonObjectOk(salaryJson)) employee.SalaryJson = salaryJson;
                            else errors.Add($"{sheet} row {rowNumber}: Salary Json must be a valid JSON object.");
                        }
                    }
                    Mark(draft, "0008", Cell(row, map, "Change Reason"));
                }
            }

            void ProcessBankRows(List<List<string>> rows, string sheet)
            {
                if (rows.Count < 2) return;
                var map = HeaderMap(rows[0]);
                if (!HasAnyHeader(map, It0009ImportHeaders)) { errors.Add($"{sheet}: no supported bank-detail headers were supplied."); return; }
                var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                for (var i = 1; i < rows.Count; i++)
                {
                    var row = rows[i]; if (Blank(row)) continue;
                    var rowNumber = i + 1; var code = Cell(row, map, "Employee Code");
                    if (AddCodeError(sheet, rowNumber, code, seen)) continue;
                    var draft = DraftFor(code, rowNumber, sheet); if (draft is null) continue;
                    var payment = draft.Employee.PaymentDetails ?? new EmployeePaymentDetails(); draft.Employee.PaymentDetails = payment;
                    SetIfAny(value => payment.BankName = value, Cell(row, map, "Bank Name"));
                    SetIfAny(value => payment.BankAccountNo = value, Cell(row, map, "Bank Account No"));
                    SetIfAny(value => payment.IfscCode = value, Cell(row, map, "IFSC"));
                    var mode = Cell(row, map, "Payment Mode"); if (!string.IsNullOrWhiteSpace(mode)) { if (!new[] { "Bank Transfer", "Cheque", "Cash" }.Contains(mode, StringComparer.OrdinalIgnoreCase)) errors.Add($"{sheet} row {rowNumber}: Payment Mode must be Bank Transfer, Cheque, or Cash."); else payment.PaymentMode = mode; }
                    Mark(draft, "0009", Cell(row, map, "Change Reason"));
                }
            }

            async Task ProcessFlatRows(List<List<string>> rows)
            {
                if (rows.Count < 2) return;
                var map = HeaderMap(rows[0]);
                var salaryColumns = ReadSalaryInputColumns(rows[0]);
                var hasRecurringHeader = HasHeader(map, SalaryApplyMode);
                var mappedSalary = salaryColumns.Count > 0 || HasHeader(map, SalaryInputDate) || HasHeader(map, AssignSalaryOnly) || hasRecurringHeader;
                var salaryRules = mappedSalary ? await ReadBulkSalaryRulesAsync(db, null, clientId,
                    rows.Skip(1).Select(row => Cell(row, map, "Salary Template Id")).Where(id => id.Length > 0).Distinct().ToArray()) : null;
                var writesActions = HasAnyHeader(map, It0000ImportHeaders);
                var writesOrg = HasAnyHeader(map, It0001ImportHeaders);
                var writesPersonal = HasAnyHeader(map, It0002ImportHeaders);
                var writesAddress = HasAnyHeader(map, It0006ImportHeaders);
                var writesPay = HasAnyHeader(map, It0008ImportHeaders);
                var writesBank = HasAnyHeader(map, It0009ImportHeaders);
                var customHeaders = rows[0].Select((header, index) => (Code: EmployeeAttributeRepository.HeaderKey(header), Index: index)).Where(column => column.Code.Length > 0).ToList();
                if (customHeaders.GroupBy(column => column.Code).Any(group => group.Count() > 1)) errors.Add("Employees: a configured field header is duplicated.");
                if (customHeaders.Any(column => !customColumns.ContainsKey(column.Code))) errors.Add("Employees: a configured field is no longer active. Download the latest template.");
                if (!writesActions && !writesOrg && !writesPersonal && !writesAddress && !writesPay && !writesBank && customHeaders.Count == 0) { errors.Add("Employees: no supported employee field headers were supplied."); return; }
                var seenCodes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                var seenIds = new HashSet<int>();
                for (var i = 1; i < rows.Count; i++)
                {
                    var row = rows[i]; if (Blank(row)) continue;
                    var rowNumber = i + 1; var code = Cell(row, map, "Employee Code");
                    var employeeIdText = Cell(row, map, "Employee ID");
                    int? employeeId = null;
                    if (!string.IsNullOrWhiteSpace(employeeIdText))
                    {
                        if (!int.TryParse(employeeIdText, out var parsedEmployeeId) || parsedEmployeeId <= 0) { errors.Add($"Employees row {rowNumber}: Employee ID must be a positive whole number."); continue; }
                        employeeId = parsedEmployeeId;
                        if (!seenIds.Add(parsedEmployeeId)) { errors.Add($"Employees row {rowNumber}: Employee ID {parsedEmployeeId} is duplicated in this sheet."); continue; }
                    }
                    if (string.IsNullOrWhiteSpace(code) && !employeeId.HasValue) { errors.Add($"Employees row {rowNumber}: Employee Code or Employee ID is required."); continue; }
                    if (!string.IsNullOrWhiteSpace(code) && !seenCodes.Add(code)) { errors.Add($"Employees row {rowNumber}: Employee Code \"{code}\" is duplicated in this sheet."); continue; }
                    var draft = DraftFor(code, rowNumber, "Employees", employeeId); if (draft is null) continue;
                    var usesMappedSalary = mappedSalary && (!hasRecurringHeader || HasHeader(map, AssignSalaryOnly)
                        || Cell(row, map, SalaryApplyMode).Length > 0 || Cell(row, map, SalaryInputDate).Length > 0
                        || Cell(row, map, "Salary Template Id").Length > 0
                        || salaryColumns.Any(column => !string.IsNullOrWhiteSpace(row.ElementAtOrDefault(column.Index))));
                    draft.CustomValues.AddRange(customHeaders.Select(column => new EmployeeFieldInput(column.Code, column.Index < row.Count ? row[column.Index] : "")));
                    var employee = draft.Employee;
                    var personal = employee.PersonalDetails ?? new EmployeePersonalDetails(); employee.PersonalDetails = personal;
                    var reason = Cell(row, map, "Change Reason");

                    if (writesActions)
                    {
                        if (HasHeader(map, "Date Of Joining")) { if (TryDate(Cell(row, map, "Date Of Joining"), out var doj)) { if (!string.IsNullOrWhiteSpace(doj)) employee.DateOfJoining = doj; } else errors.Add($"Employees row {rowNumber}: Date Of Joining must be yyyy-MM-dd."); }
                        if (HasHeader(map, "Active")) { if (TryBool(Cell(row, map, "Active"), employee.IsActive, out var active)) employee.IsActive = active; else errors.Add($"Employees row {rowNumber}: Active must be TRUE/FALSE."); }
                        Mark(draft, "0000", reason);
                    }
                    if (writesOrg)
                    {
                        if (HasHeader(map, "Work Email")) { var email = Cell(row, map, "Work Email"); if (!string.IsNullOrWhiteSpace(email)) { if (!EmailOk(email)) errors.Add($"Employees row {rowNumber}: Work Email is not a valid email address."); else { employee.WorkEmail = email; if (existingByEmail.TryGetValue(email, out var emailOwner) && emailOwner.Id != employee.Id) errors.Add($"Employees row {rowNumber}: Work Email already belongs to employee {emailOwner.EmployeeCode}."); } } }
                        if (HasHeader(map, "Department")) { var value = Cell(row, map, "Department"); ValidateMaster("Department", value, validDrops, errors, rowNumber, "Department", "Employees"); SetIfAny(next => employee.Department = next, value); }
                        if (HasHeader(map, "Designation")) { var value = Cell(row, map, "Designation"); ValidateMaster("Designation", value, validDrops, errors, rowNumber, "Designation", "Employees"); SetIfAny(next => employee.Designation = next, value); }
                        if (HasHeader(map, "Grade")) { var value = Cell(row, map, "Grade"); ValidateMaster("Employee Grade", value, validDrops, errors, rowNumber, "Grade", "Employees"); SetIfAny(next => employee.Grade = next, value); }
                        if (HasHeader(map, "Employee Type")) { var value = Cell(row, map, "Employee Type"); ValidateMaster("Employment Type", value, validDrops, errors, rowNumber, "Employee Type", "Employees"); SetIfAny(next => personal.EmploymentType = next, value); }
                        if (HasHeader(map, "Employee Category")) { var value = Cell(row, map, "Employee Category"); ValidateMaster("Employee Category", value, validDrops, errors, rowNumber, "Employee Category", "Employees"); SetIfAny(next => personal.SkillCategory = next, value); }
                        if (HasAnyHeader(map, "Work Location Id", "Work Location")) { var locationId = ResolveWorkLocationId(Cell(row, map, "Work Location Id"), Cell(row, map, "Work Location"), locationsById, locationsByName, errors, "Employees", rowNumber); if (locationId.HasValue) employee.WorkLocationId = locationId.Value; }
                        if (HasAnyHeader(map, "Reporting Manager User Id", "Reporting Manager Email")) { var managerUserId = ResolveManagerUserId(Cell(row, map, "Reporting Manager User Id"), Cell(row, map, "Reporting Manager Email"), managerUsersById, managerUsersByEmail, errors, "Employees", rowNumber); if (managerUserId.HasValue) employee.ReportingManagerUserId = managerUserId.Value; }
                        if (HasHeader(map, "Portal Access")) { if (TryBool(Cell(row, map, "Portal Access"), employee.PortalAccess, out var portal)) employee.PortalAccess = portal; else errors.Add($"Employees row {rowNumber}: Portal Access must be TRUE/FALSE."); }
                        Mark(draft, "0001", reason);
                    }
                    if (writesPersonal)
                    {
                        if (HasHeader(map, "First Name")) SetIfAny(value => employee.FirstName = value, Cell(row, map, "First Name"));
                        if (HasHeader(map, "Last Name")) SetIfAny(value => employee.LastName = value, Cell(row, map, "Last Name"));
                        if (HasHeader(map, "Gender")) { var gender = Cell(row, map, "Gender"); if (!string.IsNullOrWhiteSpace(gender)) { if (!new[] { "Male", "Female", "Other" }.Contains(gender, StringComparer.OrdinalIgnoreCase)) errors.Add($"Employees row {rowNumber}: Gender must be Male, Female, or Other."); else employee.Gender = gender; } }
                        if (HasHeader(map, "Date Of Birth")) { if (TryDate(Cell(row, map, "Date Of Birth"), out var dob)) { if (!string.IsNullOrWhiteSpace(dob)) personal.DateOfBirth = dob; } else errors.Add($"Employees row {rowNumber}: Date Of Birth must be yyyy-MM-dd."); }
                        SetIfAny(value => personal.Mobile = value, Cell(row, map, "Mobile"));
                        SetIfAny(value => personal.PanNumber = value, Cell(row, map, "PAN"));
                        SetIfAny(value => personal.AadhaarNumber = value, Cell(row, map, "Aadhaar"));
                        SetIfAny(value => personal.UanNumber = value, Cell(row, map, "UAN Number"));
                        SetIfAny(value => personal.EsicNumber = value, Cell(row, map, "ESIC Number"));
                        Mark(draft, "0002", reason);
                    }
                    if (writesAddress)
                    {
                        SetIfAny(value => personal.Address = value, Cell(row, map, "Address"));
                        SetIfAny(value => personal.CorrespondenceAddress = value, Cell(row, map, "Correspondence Address"));
                        SetIfAny(value => personal.PermanentAddress = value, Cell(row, map, "Permanent Address"));
                        SetIfAny(value => personal.City = value, Cell(row, map, "City"));
                        SetIfAny(value => personal.District = value, Cell(row, map, "District"));
                        SetIfAny(value => personal.State = value, Cell(row, map, "State"));
                        Mark(draft, "0006", reason);
                    }
                    if (usesMappedSalary)
                    {
                        try
                        {
                            var salaryPatch = ReadBulkSalaryPatch(row, map, salaryColumns, salaryRules!, importMode);
                            draft.SalaryPatch = employee.Id > 0 && salaryPatch?.NewHireDefaults == true ? null : salaryPatch;
                        }
                        catch (InvalidOperationException error) { errors.Add($"Employees row {rowNumber}: {error.Message}"); }
                    }
                    if (usesMappedSalary)
                    {
                        draft.ScopedSalaryImport = true;
                        if (!string.IsNullOrWhiteSpace(reason)) draft.ChangeReason = reason;
                    }
                    if (writesPay && !usesMappedSalary && (!hasRecurringHeader || It0008ImportHeaders.Any(header => Cell(row, map, header).Length > 0)))
                    {
                        var template = HasAnyHeader(map, "Salary Template Id", "Salary Template") ? ResolveSalaryTemplate(Cell(row, map, "Salary Template Id"), Cell(row, map, "Salary Template"), salaryTemplateById, salaryTemplateByName, errors, "Employees", rowNumber) : null;
                        if (template is not null) employee.SalaryStructureId = template.Id;
                        ApplyCtc(employee, row, map, template, "Employees", rowNumber);
                        if (HasHeader(map, "Salary Json")) { var salaryJson = Cell(row, map, "Salary Json"); if (!string.IsNullOrWhiteSpace(salaryJson)) { if (TrySalaryMap(salaryJson, out var salary)) { employee.SalaryJson = salaryJson; employee.SalaryComponents = salary; } else errors.Add($"Employees row {rowNumber}: Salary Json must contain numeric component amounts."); } }
                        Mark(draft, "0008", reason);
                    }
                    if (writesBank)
                    {
                        var payment = employee.PaymentDetails ?? new EmployeePaymentDetails(); employee.PaymentDetails = payment;
                        SetIfAny(value => payment.BankName = value, Cell(row, map, "Bank Name"));
                        SetIfAny(value => payment.BankAccountNo = value, Cell(row, map, "Bank Account No"));
                        SetIfAny(value => payment.IfscCode = value, Cell(row, map, "IFSC"));
                        if (HasHeader(map, "Payment Mode")) { var paymentMode = Cell(row, map, "Payment Mode"); if (!string.IsNullOrWhiteSpace(paymentMode)) { if (!new[] { "Bank Transfer", "Cheque", "Cash" }.Contains(paymentMode, StringComparer.OrdinalIgnoreCase)) errors.Add($"Employees row {rowNumber}: Payment Mode must be Bank Transfer, Cheque, or Cash."); else payment.PaymentMode = paymentMode; } }
                        Mark(draft, "0009", reason);
                    }
                }
            }

            var hasInfotypeSheets = HasDataSheet(workbook, "0001 Org Assignment", "0002 Personal Data", "0006 Addresses", "0008 Basic Pay", "0009 Bank Details");
            if (hasInfotypeSheets)
            {
                ProcessOrgRows(GetSheet(workbook, "0001 Org Assignment"), "0001 Org Assignment");
                ProcessPersonalRows(GetSheet(workbook, "0002 Personal Data"), "0002 Personal Data");
                ProcessAddressRows(GetSheet(workbook, "0006 Addresses"), "0006 Addresses");
                ProcessPayRows(GetSheet(workbook, "0008 Basic Pay"), "0008 Basic Pay");
                ProcessBankRows(GetSheet(workbook, "0009 Bank Details"), "0009 Bank Details");
            }
            else await ProcessFlatRows(GetEmployeeDataSheet(workbook));

            foreach (var draft in drafts.Values)
            {
                if (string.IsNullOrWhiteSpace(draft.Employee.FirstName)) draft.Employee.FirstName = draft.Employee.EmployeeCode;
            }
            if (errors.Count > 0) return new EmployeeImportResult(totalRows, 0, 0, errors);

            await using (var validation = await db.BeginTransactionAsync())
            {
                foreach (var draft in drafts.Values)
                {
                    if (draft.Employee.Id == 0)
                    {
                        foreach (var required in customColumns.Values.Where(column => column.Field.IsRequired))
                            if (!draft.CustomValues.Any(value => value.Code == required.Code && !string.IsNullOrWhiteSpace(value.Value))) errors.Add($"Employees row {draft.FirstRow}: {required.Field.Label} is required.");
                    }
                    var error = await EmployeeAttributeRepository.SaveExchangeAsync(db, validation, draft.Employee.Id, clientId, customForms, draft.CustomValues, "BULK_UPLOAD", "", 0, allowIncomplete: draft.Employee.Id > 0, validateOnly: true);
                    if (error.Length > 0) errors.Add($"Employees row {draft.FirstRow}: {error}");
                }
                await validation.RollbackAsync();
            }
            if (errors.Count > 0) return new EmployeeImportResult(totalRows, 0, 0, errors);

            // Plan first; no master records are created for an invalid workbook.
            var newDrops = validDrops.SelectMany(group => group.Value.Where(value => !originalDrops.TryGetValue(group.Key, out var values) || !values.Contains(value)).Select(value => (Type: group.Key, Value: value))).ToList();
            var newLocations = locationsByName.Values.SelectMany(x => x).Where(x => x.Id < 0).ToList();
            if (newDrops.Count > 0 || newLocations.Count > 0)
            {
                await using var transaction = await db.BeginTransactionAsync();
                var clientName = await db.QuerySingleAsync<string>("SELECT Name FROM clients WHERE Id=@clientId FOR UPDATE", new { clientId }, transaction);
                foreach (var item in newDrops)
                {
                    var active = await db.QueryFirstOrDefaultAsync<bool?>("SELECT IsActive FROM dropdownmasters WHERE (ClientId=0 OR ClientId=@clientId) AND Type=@Type AND TRIM(Value)=@Value ORDER BY IsActive DESC LIMIT 1", new { clientId, item.Type, item.Value }, transaction);
                    if (active == false) throw new InvalidOperationException($"{item.Type} '{item.Value}' is inactive. Activate it before importing.");
                    if (active is null) await db.ExecuteAsync("INSERT INTO dropdownmasters (ClientId,Type,Value,ConfigJson,IsActive) VALUES (@clientId,@Type,@Value,NULL,TRUE)", new { clientId, item.Type, item.Value }, transaction);
                }
                foreach (var location in newLocations)
                {
                    var matches = (await db.QueryAsync<(int Id, bool IsActive)>("SELECT Id,IsActive FROM worklocations WHERE ClientId=@clientId AND TRIM(Name)=@Name", new { clientId, location.Name }, transaction)).ToList();
                    if (matches.Count > 1 || matches.Any(x => !x.IsActive)) throw new InvalidOperationException($"Work location '{location.Name}' is inactive or ambiguous. Review this client's work locations before importing.");
                    var id = matches.Count == 1 ? matches[0].Id : await db.ExecuteScalarAsync<int>("INSERT INTO worklocations (ClientId,ClientName,Name,Address,City,State,PostalCode,GSTIN,IsPrimary,IsActive) VALUES (@clientId,@clientName,@Name,'','','','','',FALSE,TRUE); SELECT LAST_INSERT_ID();", new { clientId, clientName, location.Name }, transaction);
                    foreach (var draft in drafts.Values.Where(x => x.Employee.WorkLocationId == location.Id)) draft.Employee.WorkLocationId = id;
                }
                await transaction.CommitAsync();
            }

            await EnsureDefaultTaxProfileTableAsync(db);
            var savedEmployees = new List<Employee>();
            foreach (var draft in drafts.Values.OrderBy(x => x.FirstRow))
            {
                var isNew = draft.Employee.Id == 0;
                if (isNew && draft.Employee.IsActive && !string.IsNullOrWhiteSpace(draft.Employee.EmployeeCode))
                    draft.Employee.PortalAccess = true;
                await using (var tx = await db.BeginTransactionAsync())
                {
                    await db.ExecuteScalarAsync<int>("SELECT Id FROM clients WHERE Id=@clientId FOR UPDATE", new { clientId }, tx);
                    var identity = (await PreviewRecruitmentAsync(draft.Employee, db, tx)).Rows.Single();
                    if (identity.BlockingReasons.Count > 0 || identity.MatchedEmployeeId.HasValue && identity.MatchedEmployeeId != draft.Employee.Id)
                        throw new InvalidOperationException($"Employees row {draft.FirstRow}: identity changed or conflicts with an existing employee. Review the upload again.");
                    var infotypes = isNew ? null : string.Join(',', draft.Infotypes.OrderBy(x => x));
                    if (draft.SalaryPatch != null)
                        await SaveBulkSalaryDraftAsync(db, tx, draft, workbook, infotypes);
                    else if (!draft.ScopedSalaryImport || isNew || draft.Infotypes.Count > 0)
                        await SaveWithOpenConnectionAsync(db, draft.Employee, "Bulk Upload", infotypes, draft.ChangeReason, tx);
                    var error = await EmployeeAttributeRepository.SaveExchangeAsync(db, tx, draft.Employee.Id, clientId, customForms, draft.CustomValues, "BULK_UPLOAD", draft.Employee.EmployeeCode, 0, allowIncomplete: !isNew);
                    if (error.Length > 0) throw new InvalidOperationException($"Employees row {draft.FirstRow}: {error}");
                    await tx.CommitAsync();
                }
                if (draft.Employee.IsActive && draft.Employee.PortalAccess && (!draft.ScopedSalaryImport || isNew || draft.Infotypes.Count > 0))
                    savedEmployees.Add(draft.Employee);
                if (isNew) inserted++;
                else if (!draft.ScopedSalaryImport || draft.SalaryPatch != null || draft.Infotypes.Count > 0 || draft.CustomValues.Any(value => !string.IsNullOrWhiteSpace(value.Value)))
                    updated++;
                completed++;
                if (progress is not null && (completed == drafts.Count || completed % 25 == 0))
                    await progress(Math.Min(totalRows, completed), inserted, updated);
            }
            if (savedEmployees.Count > 0) _ = Task.Run(() => ProvisionAndQueueWelcomeBatchAsync(savedEmployees));
            return new EmployeeImportResult(totalRows, inserted, updated, []);
        }
        catch (Exception ex) { return new EmployeeImportResult(totalRows, inserted, updated, [$"Import failed: {ex.Message}"]) { ProcessedRows = completed }; }
    }

    internal static bool TrySalaryMap(string json, out Dictionary<string, decimal> salary, bool allowLegacyNumericStrings = false)
    {
        salary = [];
        try
        {
            var options = allowLegacyNumericStrings ? SalaryReadOptions : null;
            salary = JsonSerializer.Deserialize<Dictionary<string, decimal>>(json, options) ?? [];
            return json.TrimStart().StartsWith('{');
        }
        catch (JsonException) { return false; }
    }

    private static readonly JsonSerializerOptions SalaryReadOptions = new() { NumberHandling = System.Text.Json.Serialization.JsonNumberHandling.AllowReadingFromString };


    async Task ProvisionAndQueueWelcomeAsync(Employee employee)
    {
        var provision = await authRepository.EnsureEmployeeLoginAsync(employee.Id);
        if (string.IsNullOrWhiteSpace(provision.TemporaryPassword) || provision.UserId is null || string.IsNullOrWhiteSpace(provision.NotificationEmail) || !EmailOk(provision.NotificationEmail)) return;
        var portalUrl = configuration["EssPortal:Url"] ?? configuration["AppUrls:EssPortal"] ?? "http://localhost:5174";
        await notificationRepository.PublishEventAsync(new NotificationEvent
        {
            EventCode = "ESS.WELCOME",
            ResourceType = "Employee",
            ResourceId = employee.Id.ToString(),
            ClientId = employee.ClientId,
            ActorName = "Bulk Upload",
            ActorEmail = "bulk-upload@system.local",
            PayloadJson = JsonSerializer.Serialize(new
            {
                employeeId = employee.Id,
                employeeCode = employee.EmployeeCode,
                employeeName = string.IsNullOrWhiteSpace(provision.EmployeeName) ? $"{employee.FirstName} {employee.LastName}".Trim() : provision.EmployeeName,
                employeeEmail = provision.NotificationEmail,
                loginId = provision.Email,
                temporaryPassword = provision.TemporaryPassword,
                essPortalUrl = portalUrl,
                loginUrl = portalUrl,
                mustChangePassword = true
            })
        });
    }

    async Task ProvisionAndQueueWelcomeBatchAsync(IEnumerable<Employee> employees)
    {
        foreach (var employee in employees)
        {
            try { await ProvisionAndQueueWelcomeAsync(employee); }
            catch { }
        }
    }
    static readonly HashSet<string> EmployeeActions = new(StringComparer.OrdinalIgnoreCase) { "Hire", "Promotion", "Salary Change", "Demotion", "Transfer", "Retire", "Terminate", "Resign", "Rehire", "Master Update" };
    static readonly HashSet<string> EmployeeInfotypeCodes = new(StringComparer.OrdinalIgnoreCase) { "0000", "0001", "0002", "0006", "0008", "0009" };

    static HashSet<string>? NormalizeInfotypeCodes(string? infotypeCode)
    {
        if (string.IsNullOrWhiteSpace(infotypeCode)) return new HashSet<string>(EmployeeInfotypeCodes, StringComparer.OrdinalIgnoreCase);
        var codes = infotypeCode.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Where(EmployeeInfotypeCodes.Contains)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        return codes.Count == 0 ? new HashSet<string>(EmployeeInfotypeCodes, StringComparer.OrdinalIgnoreCase) : codes;
    }

    static HashSet<string> ActionInfotypeCodes(string actionType) => actionType switch
    {
        "Salary Change" => new HashSet<string>(["0000", "0008"], StringComparer.OrdinalIgnoreCase),
        "Promotion" or "Demotion" => new HashSet<string>(["0000", "0001"], StringComparer.OrdinalIgnoreCase),
        "Transfer" => new HashSet<string>(["0000", "0001"], StringComparer.OrdinalIgnoreCase),
        "Retire" or "Terminate" or "Resign" or "Rehire" => new HashSet<string>(["0000"], StringComparer.OrdinalIgnoreCase),
        _ => new HashSet<string>(["0000"], StringComparer.OrdinalIgnoreCase)
    };

    static string InfotypeUnionSql(string where) => $@"
SELECT t.Id,t.EmployeeId,t.ClientId,e.EmployeeCode,CONCAT(e.FirstName,' ',e.LastName) EmployeeName,'0000' InfotypeCode,'Actions' InfotypeName,t.ActionType,t.EffectiveFrom,t.EffectiveTo,t.Status,JSON_OBJECT('IsActive',t.IsActive,'DateOfJoining',t.DateOfJoining) DataJson,t.ChangeReason,t.CreatedBy,t.CreatedAt
FROM employee_it0000_actions t JOIN employees e ON e.Id=t.EmployeeId WHERE {where}
UNION ALL
SELECT t.Id,t.EmployeeId,t.ClientId,e.EmployeeCode,CONCAT(e.FirstName,' ',e.LastName) EmployeeName,'0001' InfotypeCode,'Organizational Assignment' InfotypeName,t.ActionType,t.EffectiveFrom,t.EffectiveTo,t.Status,JSON_OBJECT('ClientId',t.ClientId,'Department',t.Department,'Designation',t.Designation,'Grade',t.Grade,'WorkLocationId',t.WorkLocationId,'ReportingManagerId',t.ReportingManagerId,'ReportingManagerUserId',t.ReportingManagerUserId,'ReportingManagerUser',COALESCE(u.DisplayName,''),'ReportingManagerEmail',COALESCE(u.Email,''),'WorkEmail',t.WorkEmail,'PortalAccess',t.PortalAccess) DataJson,t.ChangeReason,t.CreatedBy,t.CreatedAt
FROM employee_it0001_org_assignment t JOIN employees e ON e.Id=t.EmployeeId LEFT JOIN authusers u ON u.Id=t.ReportingManagerUserId WHERE {where}
UNION ALL
SELECT t.Id,t.EmployeeId,t.ClientId,e.EmployeeCode,CONCAT(e.FirstName,' ',e.LastName) EmployeeName,'0002' InfotypeCode,'Personal Data' InfotypeName,t.ActionType,t.EffectiveFrom,t.EffectiveTo,t.Status,JSON_OBJECT('FirstName',t.FirstName,'LastName',t.LastName,'Gender',t.Gender,'PersonalDetails',JSON_OBJECT('DateOfBirth',t.DateOfBirth,'Mobile',t.Mobile,'PanNumber',t.PanNumber,'AadhaarNumber',t.AadhaarNumber,'UanNumber',t.UanNumber,'EsicNumber',t.EsicNumber)) DataJson,t.ChangeReason,t.CreatedBy,t.CreatedAt
FROM employee_it0002_personal_data t JOIN employees e ON e.Id=t.EmployeeId WHERE {where}
UNION ALL
SELECT t.Id,t.EmployeeId,t.ClientId,e.EmployeeCode,CONCAT(e.FirstName,' ',e.LastName) EmployeeName,'0006' InfotypeCode,'Addresses' InfotypeName,t.ActionType,t.EffectiveFrom,t.EffectiveTo,t.Status,JSON_OBJECT('Address',t.Address,'CorrespondenceAddress',t.CorrespondenceAddress,'PermanentAddress',t.PermanentAddress) DataJson,t.ChangeReason,t.CreatedBy,t.CreatedAt
FROM employee_it0006_addresses t JOIN employees e ON e.Id=t.EmployeeId WHERE {where}
UNION ALL
SELECT t.Id,t.EmployeeId,t.ClientId,e.EmployeeCode,CONCAT(e.FirstName,' ',e.LastName) EmployeeName,'0008' InfotypeCode,'Basic Pay' InfotypeName,t.ActionType,t.EffectiveFrom,t.EffectiveTo,t.Status,JSON_OBJECT('SalaryStructureId',t.SalaryStructureId,'AnnualCtc',t.AnnualCtc,'SalaryComponents',JSON_EXTRACT(t.SalaryJson,'$')) DataJson,t.ChangeReason,t.CreatedBy,t.CreatedAt
FROM employee_it0008_basic_pay t JOIN employees e ON e.Id=t.EmployeeId WHERE {where}
UNION ALL
SELECT t.Id,t.EmployeeId,t.ClientId,e.EmployeeCode,CONCAT(e.FirstName,' ',e.LastName) EmployeeName,'0009' InfotypeCode,'Bank Details' InfotypeName,t.ActionType,t.EffectiveFrom,t.EffectiveTo,t.Status,JSON_OBJECT('BankName',t.BankName,'BankAccountNo',t.BankAccountNo,'IfscCode',t.IfscCode,'PaymentMode',t.PaymentMode) DataJson,t.ChangeReason,t.CreatedBy,t.CreatedAt
FROM employee_it0009_bank_details t JOIN employees e ON e.Id=t.EmployeeId WHERE {where}";

    static async Task EnsureEmployeeInfotypeTablesAsync(MySqlConnection db)
    {
        await db.ExecuteAsync(@"
CREATE TABLE IF NOT EXISTS employee_infotype_records (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    EmployeeId INT NOT NULL,
    ClientId INT NOT NULL,
    InfotypeCode VARCHAR(20) NOT NULL,
    InfotypeName VARCHAR(120) NOT NULL,
    ActionType VARCHAR(60) NOT NULL,
    EffectiveFrom DATE NOT NULL,
    EffectiveTo DATE NULL,
    Status VARCHAR(30) NOT NULL DEFAULT 'Active',
    DataJson JSON NOT NULL,
    ChangeReason VARCHAR(500) NOT NULL DEFAULT '',
    CreatedBy VARCHAR(190) NOT NULL DEFAULT '',
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX IX_EmployeeInfotype_Employee (EmployeeId, InfotypeCode, Status, EffectiveFrom),
    INDEX IX_EmployeeInfotype_Client_Active (ClientId, Status, InfotypeCode)
);
CREATE TABLE IF NOT EXISTS employee_it0000_actions (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    EmployeeId INT NOT NULL,
    ClientId INT NOT NULL,
    ActionType VARCHAR(60) NOT NULL,
    EffectiveFrom DATE NOT NULL,
    EffectiveTo DATE NULL,
    Status VARCHAR(30) NOT NULL DEFAULT 'Active',
    IsActive BOOLEAN NOT NULL DEFAULT TRUE,
    DateOfJoining VARCHAR(20) NOT NULL DEFAULT '',
    ChangeReason VARCHAR(500) NOT NULL DEFAULT '',
    CreatedBy VARCHAR(190) NOT NULL DEFAULT '',
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX IX_IT0000_Employee (EmployeeId, Status, EffectiveFrom),
    INDEX IX_IT0000_Client (ClientId, Status)
);
CREATE TABLE IF NOT EXISTS employee_it0001_org_assignment (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    EmployeeId INT NOT NULL,
    ClientId INT NOT NULL,
    ActionType VARCHAR(60) NOT NULL,
    EffectiveFrom DATE NOT NULL,
    EffectiveTo DATE NULL,
    Status VARCHAR(30) NOT NULL DEFAULT 'Active',
    Department VARCHAR(160) NOT NULL DEFAULT '',
    Designation VARCHAR(160) NOT NULL DEFAULT '',
    Grade VARCHAR(80) NOT NULL DEFAULT '',
    WorkLocationId INT NOT NULL DEFAULT 0,
    ReportingManagerId INT NOT NULL DEFAULT 0,
    ReportingManagerUserId INT NULL,
    WorkEmail VARCHAR(190) NOT NULL DEFAULT '',
    PortalAccess BOOLEAN NOT NULL DEFAULT FALSE,
    ChangeReason VARCHAR(500) NOT NULL DEFAULT '',
    CreatedBy VARCHAR(190) NOT NULL DEFAULT '',
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX IX_IT0001_Employee (EmployeeId, Status, EffectiveFrom),
    INDEX IX_IT0001_Client (ClientId, Status)
);
CREATE TABLE IF NOT EXISTS employee_it0002_personal_data (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    EmployeeId INT NOT NULL,
    ClientId INT NOT NULL,
    ActionType VARCHAR(60) NOT NULL,
    EffectiveFrom DATE NOT NULL,
    EffectiveTo DATE NULL,
    Status VARCHAR(30) NOT NULL DEFAULT 'Active',
    FirstName VARCHAR(120) NOT NULL DEFAULT '',
    LastName VARCHAR(120) NOT NULL DEFAULT '',
    Gender VARCHAR(40) NOT NULL DEFAULT '',
    DateOfBirth VARCHAR(20) NOT NULL DEFAULT '',
    Mobile VARCHAR(40) NOT NULL DEFAULT '',
    PanNumber VARCHAR(40) NOT NULL DEFAULT '',
    AadhaarNumber VARCHAR(40) NOT NULL DEFAULT '',
    UanNumber VARCHAR(40) NOT NULL DEFAULT '',
    EsicNumber VARCHAR(40) NOT NULL DEFAULT '',
    ChangeReason VARCHAR(500) NOT NULL DEFAULT '',
    CreatedBy VARCHAR(190) NOT NULL DEFAULT '',
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX IX_IT0002_Employee (EmployeeId, Status, EffectiveFrom),
    INDEX IX_IT0002_Client (ClientId, Status)
);
CREATE TABLE IF NOT EXISTS employee_it0006_addresses (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    EmployeeId INT NOT NULL,
    ClientId INT NOT NULL,
    ActionType VARCHAR(60) NOT NULL,
    EffectiveFrom DATE NOT NULL,
    EffectiveTo DATE NULL,
    Status VARCHAR(30) NOT NULL DEFAULT 'Active',
    Address TEXT NULL,
    CorrespondenceAddress TEXT NULL,
    PermanentAddress TEXT NULL,
    ChangeReason VARCHAR(500) NOT NULL DEFAULT '',
    CreatedBy VARCHAR(190) NOT NULL DEFAULT '',
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX IX_IT0006_Employee (EmployeeId, Status, EffectiveFrom),
    INDEX IX_IT0006_Client (ClientId, Status)
);
CREATE TABLE IF NOT EXISTS employee_it0008_basic_pay (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    EmployeeId INT NOT NULL,
    ClientId INT NOT NULL,
    ActionType VARCHAR(60) NOT NULL,
    EffectiveFrom DATE NOT NULL,
    EffectiveTo DATE NULL,
    Status VARCHAR(30) NOT NULL DEFAULT 'Active',
    SalaryStructureId VARCHAR(80) NOT NULL DEFAULT '',
    AnnualCtc DECIMAL(18,2) NOT NULL DEFAULT 0,
    SalaryJson JSON NOT NULL,
    ChangeReason VARCHAR(500) NOT NULL DEFAULT '',
    CreatedBy VARCHAR(190) NOT NULL DEFAULT '',
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX IX_IT0008_Employee (EmployeeId, Status, EffectiveFrom),
    INDEX IX_IT0008_Client (ClientId, Status)
);
CREATE TABLE IF NOT EXISTS employee_it0009_bank_details (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    EmployeeId INT NOT NULL,
    ClientId INT NOT NULL,
    ActionType VARCHAR(60) NOT NULL,
    EffectiveFrom DATE NOT NULL,
    EffectiveTo DATE NULL,
    Status VARCHAR(30) NOT NULL DEFAULT 'Active',
    BankName VARCHAR(190) NOT NULL DEFAULT '',
    BankAccountNo VARCHAR(80) NOT NULL DEFAULT '',
    IfscCode VARCHAR(40) NOT NULL DEFAULT '',
    PaymentMode VARCHAR(60) NOT NULL DEFAULT '',
    ChangeReason VARCHAR(500) NOT NULL DEFAULT '',
    CreatedBy VARCHAR(190) NOT NULL DEFAULT '',
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX IX_IT0009_Employee (EmployeeId, Status, EffectiveFrom),
    INDEX IX_IT0009_Client (ClientId, Status)
);
CREATE TABLE IF NOT EXISTS employee_audit_trail (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    EmployeeId INT NOT NULL,
    EmployeeCode VARCHAR(50) NOT NULL DEFAULT '',
    ActionType VARCHAR(60) NOT NULL,
    InfotypeCode VARCHAR(20) NOT NULL,
    FieldName VARCHAR(120) NOT NULL,
    OldValue TEXT NULL,
    NewValue TEXT NULL,
    EffectiveFrom DATE NOT NULL,
    ChangedBy VARCHAR(190) NOT NULL DEFAULT '',
    ChangedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX IX_EmployeeAudit_Employee (EmployeeId, ChangedAt),
    INDEX IX_EmployeeAudit_Action (ActionType, InfotypeCode)
);");
        await EnsureTableColumnAsync(db, "employees", "ReportingManagerUserId", "INT NULL AFTER ReportingManagerId");
        await EnsureTableColumnAsync(db, "employee_it0001_org_assignment", "ReportingManagerUserId", "INT NULL AFTER ReportingManagerId");
    }

    static async Task<Employee?> LoadEmployeeAsync(MySqlConnection db, int id, MySqlTransaction? tx = null)
    {
        var employee = await db.QueryFirstOrDefaultAsync<Employee>("SELECT * FROM employees WHERE Id=@id", new { id }, tx);
        if (employee is null) return null;
        var rows = new List<Employee> { employee };
        await PayrollDataTableStore.ApplyEmployeeTablesAsync(db, rows, tx);
        return rows[0];
    }

    static Employee CloneEmployee(Employee row) => new()
    {
        Id = row.Id, ClientId = row.ClientId, EmployeeCode = row.EmployeeCode, FirstName = row.FirstName, LastName = row.LastName, Gender = row.Gender,
        DateOfJoining = row.DateOfJoining, WorkEmail = row.WorkEmail, Department = row.Department, Designation = row.Designation, Grade = row.Grade,
        WorkLocationId = row.WorkLocationId, ReportingManagerId = row.ReportingManagerId, ReportingManagerUserId = row.ReportingManagerUserId, PortalAccess = row.PortalAccess, SalaryStructureId = row.SalaryStructureId,
        AnnualCtc = row.AnnualCtc, SalaryJson = row.SalaryJson, PersonalJson = row.PersonalJson, PaymentJson = row.PaymentJson, IsActive = row.IsActive,
        SalaryComponents = new Dictionary<string, decimal>(row.SalaryComponents),
        PersonalDetails = JsonSerializer.Deserialize<EmployeePersonalDetails>(JsonSerializer.Serialize(row.PersonalDetails)) ?? new EmployeePersonalDetails(),
        PaymentDetails = JsonSerializer.Deserialize<EmployeePaymentDetails>(JsonSerializer.Serialize(row.PaymentDetails)) ?? new EmployeePaymentDetails()
    };

    static DateTime EffectiveDate(Employee employee) =>
        DateTime.TryParse(employee.DateOfJoining, out var date) ? date.Date : DateTime.Today;

    static async Task WriteCurrentInfotypesAsync(MySqlConnection db, Employee employee, string actionType, DateTime effectiveDate, string reason, string changedBy, Employee? before, HashSet<string>? onlyInfotypeCodes = null, MySqlTransaction? tx = null)
    {
        effectiveDate = effectiveDate.Date;
        var beforeSnapshots = before is null ? new Dictionary<string, string>() : InfotypeSnapshots(before).ToDictionary(item => item.InfotypeCode, item => item.DataJson);
        var infotypes = InfotypeSnapshots(employee).Where(item => onlyInfotypeCodes is null || onlyInfotypeCodes.Contains(item.InfotypeCode));
        foreach (var item in infotypes)
        {
            if (beforeSnapshots.TryGetValue(item.InfotypeCode, out var oldJson) && oldJson == item.DataJson) continue;
            await WritePhysicalInfotypeAsync(db, employee, item.InfotypeCode, actionType, effectiveDate, reason, changedBy, tx);
        }
        await WriteAuditRowsAsync(db, employee, before, actionType, effectiveDate, changedBy ?? "", onlyInfotypeCodes, tx);
    }

    static async Task SyncAttendancePolicyMappingsAsync(MySqlConnection db, Employee employee, Employee? before, MySqlTransaction? tx = null)
    {
        // Dated exits retain their previous policy membership for historical attendance.
        if (!employee.IsActive && await db.ExecuteScalarAsync<bool>(@"SELECT EXISTS(SELECT 1 FROM employee_it0000_actions
WHERE EmployeeId=@Id AND ClientId=@ClientId AND ActionType IN ('Resign','Retire','Terminate') AND Status IN ('Active','Historical'))", new { employee.Id, employee.ClientId }, tx)) return;
        var clientIds = new[] { employee.ClientId, before?.ClientId ?? employee.ClientId }.Where(id => id > 0).Distinct().ToArray();
        var importedCohorts = await ReadExcelPayrollPolicyCohortsAsync(db, tx, clientIds);
        var importedGroupIds = importedCohorts.Where(c => c.ClientId == employee.ClientId).Select(c => c.GroupId).Distinct().ToArray();
        foreach (var clientId in clientIds)
        {
            await db.ExecuteAsync(@"DELETE age FROM attendance_group_employees age
JOIN attendance_groups g ON g.id=age.attendance_group_id
WHERE age.employee_id=@EmployeeId AND g.client_id=@ClientId", new { EmployeeId = employee.Id, ClientId = clientId }, tx);
        }

        if (!employee.IsActive || employee.Id <= 0 || employee.ClientId <= 0)
            return;

        // Reviewed Excel policies have an explicit source cohort. Their All/0 display scope
        // must never enroll a different employee through ordinary master auto-mapping.
        var selectedImportedGroups = SelectedExcelPayrollPolicyGroups(employee, importedCohorts);
        if (selectedImportedGroups.Length > 0)
            await db.ExecuteAsync(@"INSERT IGNORE INTO attendance_group_employees(attendance_group_id,employee_id)
SELECT id,@EmployeeId FROM attendance_groups WHERE client_id=@ClientId AND is_active=TRUE AND id IN @GroupIds",
                new { EmployeeId = employee.Id, employee.ClientId, GroupIds = selectedImportedGroups }, tx);

        // A blank employee value can still match a policy's All/empty scope.
        // Let the existing per-policy predicates reject specific mismatches.
        if (employee.WorkLocationId <= 0) return;

        await db.ExecuteAsync(@"INSERT IGNORE INTO attendance_group_employees (attendance_group_id, employee_id)
SELECT g.id, @EmployeeId
FROM attendance_groups g
WHERE g.client_id=@ClientId
  AND (g.work_location_id=0 OR g.work_location_id=@WorkLocationId)
  AND (g.department='' OR g.department='All' OR g.department=@Department)
  AND (g.designation='' OR g.designation='All' OR g.designation=@Designation)
  AND g.id NOT IN @ImportedGroupIds
  AND g.is_active=TRUE", new
        {
            EmployeeId = employee.Id,
            employee.ClientId,
            employee.WorkLocationId,
            ImportedGroupIds = importedGroupIds,
            Department = (employee.Department ?? "").Trim(),
            Designation = (employee.Designation ?? "").Trim()
        }, tx);
    }

    internal static async Task WritePhysicalInfotypeAsync(MySqlConnection db, Employee employee, string infotypeCode, string actionType, DateTime effectiveDate, string reason, string changedBy, MySqlTransaction? tx = null)
    {
        var meta = new { EmployeeId = employee.Id, employee.ClientId, ActionType = actionType, EffectiveFrom = effectiveDate, ChangeReason = reason ?? "", CreatedBy = changedBy ?? "" };
        switch (infotypeCode)
        {
            case "0000":
                await CloseActiveInfotypeAsync(db, "employee_it0000_actions", employee.Id, effectiveDate, tx);
                await db.ExecuteAsync(@"INSERT INTO employee_it0000_actions (EmployeeId,ClientId,ActionType,EffectiveFrom,Status,IsActive,DateOfJoining,ChangeReason,CreatedBy)
VALUES (@EmployeeId,@ClientId,@ActionType,@EffectiveFrom,'Active',@IsActive,@DateOfJoining,@ChangeReason,@CreatedBy)", new { meta.EmployeeId, meta.ClientId, meta.ActionType, meta.EffectiveFrom, employee.IsActive, employee.DateOfJoining, meta.ChangeReason, meta.CreatedBy }, tx);
                break;
            case "0001":
                await CloseActiveInfotypeAsync(db, "employee_it0001_org_assignment", employee.Id, effectiveDate, tx);
                await db.ExecuteAsync(@"INSERT INTO employee_it0001_org_assignment (EmployeeId,ClientId,ActionType,EffectiveFrom,Status,Department,Designation,Grade,WorkLocationId,ReportingManagerId,ReportingManagerUserId,WorkEmail,PortalAccess,ChangeReason,CreatedBy)
VALUES (@EmployeeId,@ClientId,@ActionType,@EffectiveFrom,'Active',@Department,@Designation,@Grade,@WorkLocationId,@ReportingManagerId,@ReportingManagerUserId,@WorkEmail,@PortalAccess,@ChangeReason,@CreatedBy)", new { meta.EmployeeId, meta.ClientId, meta.ActionType, meta.EffectiveFrom, employee.Department, employee.Designation, employee.Grade, employee.WorkLocationId, employee.ReportingManagerId, employee.ReportingManagerUserId, employee.WorkEmail, employee.PortalAccess, meta.ChangeReason, meta.CreatedBy }, tx);
                break;
            case "0002":
                await CloseActiveInfotypeAsync(db, "employee_it0002_personal_data", employee.Id, effectiveDate, tx);
                await db.ExecuteAsync(@"INSERT INTO employee_it0002_personal_data (EmployeeId,ClientId,ActionType,EffectiveFrom,Status,FirstName,LastName,Gender,DateOfBirth,Mobile,PanNumber,AadhaarNumber,UanNumber,EsicNumber,ChangeReason,CreatedBy)
VALUES (@EmployeeId,@ClientId,@ActionType,@EffectiveFrom,'Active',@FirstName,@LastName,@Gender,@DateOfBirth,@Mobile,@PanNumber,@AadhaarNumber,@UanNumber,@EsicNumber,@ChangeReason,@CreatedBy)", new { meta.EmployeeId, meta.ClientId, meta.ActionType, meta.EffectiveFrom, employee.FirstName, employee.LastName, employee.Gender, employee.PersonalDetails.DateOfBirth, employee.PersonalDetails.Mobile, employee.PersonalDetails.PanNumber, employee.PersonalDetails.AadhaarNumber, employee.PersonalDetails.UanNumber, employee.PersonalDetails.EsicNumber, meta.ChangeReason, meta.CreatedBy }, tx);
                break;
            case "0006":
                await CloseActiveInfotypeAsync(db, "employee_it0006_addresses", employee.Id, effectiveDate, tx);
                await db.ExecuteAsync(@"INSERT INTO employee_it0006_addresses (EmployeeId,ClientId,ActionType,EffectiveFrom,Status,Address,CorrespondenceAddress,PermanentAddress,ChangeReason,CreatedBy)
VALUES (@EmployeeId,@ClientId,@ActionType,@EffectiveFrom,'Active',@Address,@CorrespondenceAddress,@PermanentAddress,@ChangeReason,@CreatedBy)", new { meta.EmployeeId, meta.ClientId, meta.ActionType, meta.EffectiveFrom, employee.PersonalDetails.Address, employee.PersonalDetails.CorrespondenceAddress, employee.PersonalDetails.PermanentAddress, meta.ChangeReason, meta.CreatedBy }, tx);
                break;
            case "0008":
                await CloseActiveInfotypeAsync(db, "employee_it0008_basic_pay", employee.Id, effectiveDate, tx);
                await db.ExecuteAsync(@"INSERT INTO employee_it0008_basic_pay (EmployeeId,ClientId,ActionType,EffectiveFrom,Status,SalaryStructureId,AnnualCtc,SalaryJson,ChangeReason,CreatedBy)
VALUES (@EmployeeId,@ClientId,@ActionType,@EffectiveFrom,'Active',@SalaryStructureId,@AnnualCtc,@SalaryJson,@ChangeReason,@CreatedBy)", new { meta.EmployeeId, meta.ClientId, meta.ActionType, meta.EffectiveFrom, employee.SalaryStructureId, employee.AnnualCtc, SalaryJson = string.IsNullOrWhiteSpace(employee.SalaryJson) ? "{}" : employee.SalaryJson, meta.ChangeReason, meta.CreatedBy }, tx);
                break;
            case "0009":
                await CloseActiveInfotypeAsync(db, "employee_it0009_bank_details", employee.Id, effectiveDate, tx);
                await db.ExecuteAsync(@"INSERT INTO employee_it0009_bank_details (EmployeeId,ClientId,ActionType,EffectiveFrom,Status,BankName,BankAccountNo,IfscCode,PaymentMode,ChangeReason,CreatedBy)
VALUES (@EmployeeId,@ClientId,@ActionType,@EffectiveFrom,'Active',@BankName,@BankAccountNo,@IfscCode,@PaymentMode,@ChangeReason,@CreatedBy)", new { meta.EmployeeId, meta.ClientId, meta.ActionType, meta.EffectiveFrom, employee.PaymentDetails.BankName, employee.PaymentDetails.BankAccountNo, employee.PaymentDetails.IfscCode, employee.PaymentDetails.PaymentMode, meta.ChangeReason, meta.CreatedBy }, tx);
                break;
        }
    }

    static Task CloseActiveInfotypeAsync(MySqlConnection db, string tableName, int employeeId, DateTime effectiveDate, MySqlTransaction? tx = null) =>
        db.ExecuteAsync($@"UPDATE {tableName}
SET Status='Historical', EffectiveTo=DATE_SUB(@EffectiveFrom, INTERVAL 1 DAY)
WHERE EmployeeId=@EmployeeId AND Status='Active' AND EffectiveFrom<=@EffectiveFrom", new { EmployeeId = employeeId, EffectiveFrom = effectiveDate }, tx);

    static IEnumerable<(string InfotypeCode, string InfotypeName, string DataJson)> InfotypeSnapshots(Employee employee)
    {
        yield return ("0000", "Actions", JsonSerializer.Serialize(new { employee.IsActive, employee.DateOfJoining }));
        yield return ("0001", "Organizational Assignment", JsonSerializer.Serialize(new { employee.ClientId, employee.Department, employee.Designation, employee.Grade, employee.PersonalDetails.SkillCategory, employee.PersonalDetails.EmploymentType, employee.WorkLocationId, employee.ReportingManagerId, employee.ReportingManagerUserId, employee.WorkEmail }));
        yield return ("0002", "Personal Data", JsonSerializer.Serialize(new { employee.FirstName, employee.LastName, employee.Gender, employee.PersonalDetails }));
        yield return ("0006", "Addresses", JsonSerializer.Serialize(new { employee.PersonalDetails.Address, employee.PersonalDetails.CorrespondenceAddress, employee.PersonalDetails.PermanentAddress }));
        yield return ("0008", "Basic Pay", JsonSerializer.Serialize(new { employee.SalaryStructureId, employee.AnnualCtc, employee.SalaryComponents }));
        yield return ("0009", "Bank Details", JsonSerializer.Serialize(employee.PaymentDetails));
    }

    static async Task WriteAuditRowsAsync(MySqlConnection db, Employee after, Employee? before, string actionType, DateTime effectiveDate, string changedBy, HashSet<string>? onlyInfotypeCodes = null, MySqlTransaction? tx = null)
    {
        effectiveDate = effectiveDate.Date;
        var oldValues = before is null ? new Dictionary<string, string>() : AuditValues(before);
        var newValues = AuditValues(after);
        var rows = newValues.Keys.Union(oldValues.Keys).Select(key => new { Key = key, Old = oldValues.GetValueOrDefault(key, ""), New = newValues.GetValueOrDefault(key, "") }).Where(row => row.Old != row.New && (onlyInfotypeCodes is null || onlyInfotypeCodes.Contains(row.Key.Split(':')[0])))
            .Select(row => new { after.Id, after.EmployeeCode, ActionType = actionType, InfotypeCode = row.Key.Split(':')[0], FieldName = row.Key.Split(':')[1], OldValue = row.Old, NewValue = row.New, EffectiveFrom = effectiveDate, ChangedBy = changedBy ?? "" })
            .ToList();
        if (rows.Count == 0) return;
        await db.ExecuteAsync(@"INSERT INTO employee_audit_trail (EmployeeId,EmployeeCode,ActionType,InfotypeCode,FieldName,OldValue,NewValue,EffectiveFrom,ChangedBy)
VALUES (@Id,@EmployeeCode,@ActionType,@InfotypeCode,@FieldName,@OldValue,@NewValue,@EffectiveFrom,@ChangedBy)", rows, tx);
    }

    static Dictionary<string, string> AuditValues(Employee employee) => new()
    {
        ["0000:IsActive"] = employee.IsActive.ToString(),
        ["0001:EmployeeCode"] = employee.EmployeeCode,
        ["0001:EmploymentType"] = employee.PersonalDetails.EmploymentType,
        ["0001:SkillCategory"] = employee.PersonalDetails.SkillCategory,
        ["0001:Department"] = employee.Department ?? "",
        ["0001:Designation"] = employee.Designation ?? "",
        ["0001:Grade"] = employee.Grade ?? "",
        ["0001:WorkLocationId"] = employee.WorkLocationId.ToString(),
        ["0001:ReportingManagerId"] = employee.ReportingManagerId.ToString(),
        ["0001:ReportingManagerUserId"] = (employee.ReportingManagerUserId ?? 0).ToString(),
        ["0002:FirstName"] = employee.FirstName ?? "",
        ["0002:LastName"] = employee.LastName ?? "",
        ["0002:Gender"] = employee.Gender ?? "",
        ["0008:SalaryStructureId"] = employee.SalaryStructureId ?? "",
        ["0008:AnnualCtc"] = employee.AnnualCtc.ToString("0.##"),
        ["0008:SalaryJson"] = employee.SalaryJson ?? "{}",
        ["0009:BankName"] = employee.PaymentDetails.BankName ?? "",
        ["0009:BankAccountNo"] = employee.PaymentDetails.BankAccountNo ?? "",
        ["0009:IfscCode"] = employee.PaymentDetails.IfscCode ?? "",
        ["0009:PaymentMode"] = employee.PaymentDetails.PaymentMode ?? ""
    };

    static async Task<int> CountSafeAsync(MySqlConnection db, string table, string column, int id, string filter) { try { return await db.ExecuteScalarAsync<int>($"SELECT COUNT(*) FROM {table} WHERE {column}=@id {filter}", new { id }); } catch { return 0; } }
    static async Task EnsureTableColumnAsync(MySqlConnection db, string table, string column, string definition)
    {
        var exists = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=@table AND COLUMN_NAME=@column", new { table, column });
        if (exists == 0) await db.ExecuteAsync($"ALTER TABLE `{table}` ADD COLUMN `{column}` {definition}");
    }
    static void ValidateMaster(string type, string value, Dictionary<string, HashSet<string>> masters, List<string> errors, int row, string label, string sheet)
    {
        if (string.IsNullOrWhiteSpace(value)) return;
        if (value.Length > 100) { errors.Add($"{sheet} row {row}: {label} must be at most 100 characters."); return; }
        if (!masters.TryGetValue(type, out var values)) masters[type] = values = new(StringComparer.OrdinalIgnoreCase);
        values.Add(value.Trim());
    }
    static bool DateOk(string value) => TryDate(value, out _);
    static string? DbDate(string value) => TryDate(value, out var date) && !string.IsNullOrWhiteSpace(date) ? date : null;
    static string Norm(string? value) => (value ?? "").Replace(" ", "").Replace("_", "").Replace("-", "").ToLowerInvariant();
    static bool HasHeader(Dictionary<string, int> header, string name) => header.ContainsKey(Norm(name));
    static bool HasAnyHeader(Dictionary<string, int> header, params string[] names) => names.Any(name => HasHeader(header, name));
    static bool TryNormalizeImportMode(string? mode, out string normalized, out string error)
    {
        var key = Norm(string.IsNullOrWhiteSpace(mode) ? UpsertImportMode : mode.Trim());
        normalized = key switch
        {
            "insert" or "insertnew" or "insertonly" or "add" or "addnew" or "create" => InsertImportMode,
            "update" or "updateexisting" or "updateonly" => UpdateImportMode,
            "upsert" or "addorupdate" or "auto" or "automatic" => UpsertImportMode,
            _ => ""
        };
        error = string.IsNullOrWhiteSpace(normalized)
            ? $"Import mode \"{mode}\" is invalid. Use insert, update, or upsert."
            : "";
        return !string.IsNullOrWhiteSpace(normalized);
    }
    static async Task<EmployeeImportWorkbook> ParseImportWorkbookAsync(IFormFile file)
    {
        using var ms = new MemoryStream();
        await file.CopyToAsync(ms);
        var bytes = ms.ToArray();
        var isXlsx = file.FileName.EndsWith(".xlsx", StringComparison.OrdinalIgnoreCase) || (bytes.Length > 4 && bytes[0] == 0x50 && bytes[1] == 0x4B && bytes[2] == 0x03 && bytes[3] == 0x04);
        return isXlsx ? ParseXlsxWorkbook(bytes) : new EmployeeImportWorkbook(new Dictionary<string, List<List<string>>>(StringComparer.OrdinalIgnoreCase) { ["Employees"] = ParseCsv(Encoding.UTF8.GetString(bytes)) });
    }
    static List<List<string>> ParseCsv(string text) { var rows = new List<List<string>>(); var row = new List<string>(); var cell = new StringBuilder(); var q = false; for (var i = 0; i < text.Length; i++) { var c = text[i]; if (q && c == '"' && i + 1 < text.Length && text[i + 1] == '"') { cell.Append('"'); i++; } else if (c == '"') q = !q; else if (!q && c == ',') { row.Add(cell.ToString()); cell.Clear(); } else if (!q && (c == '\n' || c == '\r')) { if (c == '\r' && i + 1 < text.Length && text[i + 1] == '\n') i++; row.Add(cell.ToString()); cell.Clear(); rows.Add(row); row = []; } else cell.Append(c); } row.Add(cell.ToString()); if (row.Any(x => x.Length > 0)) rows.Add(row); return rows; }
    static EmployeeImportWorkbook ParseXlsxWorkbook(byte[] bytes)
    {
        using var zip = new ZipArchive(new MemoryStream(bytes), ZipArchiveMode.Read);
        var shared = ReadSharedStrings(zip);
        var sheetRefs = WorkbookSheets(zip).ToList();
        if (sheetRefs.Count == 0) sheetRefs = zip.Entries.Where(entry => entry.FullName.StartsWith("xl/worksheets/sheet", StringComparison.OrdinalIgnoreCase) && entry.FullName.EndsWith(".xml", StringComparison.OrdinalIgnoreCase)).OrderBy(entry => entry.FullName).Select((entry, index) => new SheetRef($"Sheet {index + 1}", entry.FullName)).ToList();
        var sheets = new Dictionary<string, List<List<string>>>(StringComparer.OrdinalIgnoreCase);
        foreach (var sheetRef in sheetRefs)
        {
            var entry = zip.GetEntry(sheetRef.Path);
            if (entry is not null) sheets[sheetRef.Name] = ParseXlsxSheet(entry, shared);
        }
        return new EmployeeImportWorkbook(sheets);
    }

    static IEnumerable<SheetRef> WorkbookSheets(ZipArchive zip)
    {
        var workbookEntry = zip.GetEntry("xl/workbook.xml");
        if (workbookEntry is null) yield break;
        var rels = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var relEntry = zip.GetEntry("xl/_rels/workbook.xml.rels");
        if (relEntry is not null)
        {
            using var relStream = relEntry.Open();
            var relDoc = XDocument.Load(relStream);
            foreach (var rel in relDoc.Descendants().Where(x => x.Name.LocalName == "Relationship"))
            {
                var id = (string?)rel.Attribute("Id") ?? "";
                var target = (string?)rel.Attribute("Target") ?? "";
                if (!string.IsNullOrWhiteSpace(id) && !string.IsNullOrWhiteSpace(target)) rels[id] = target;
            }
        }
        using var stream = workbookEntry.Open();
        var doc = XDocument.Load(stream);
        var index = 0;
        foreach (var sheet in doc.Descendants().Where(x => x.Name.LocalName == "sheet"))
        {
            index++;
            var name = (string?)sheet.Attribute("name") ?? $"Sheet {index}";
            var relId = (string?)sheet.Attributes().FirstOrDefault(attribute => attribute.Name.LocalName == "id") ?? $"rId{index}";
            var target = rels.GetValueOrDefault(relId, $"worksheets/sheet{index}.xml");
            var path = target.StartsWith('/') ? target.TrimStart('/') : target.StartsWith("xl/", StringComparison.OrdinalIgnoreCase) ? target : $"xl/{target}";
            yield return new SheetRef(name, path);
        }
    }

    static List<List<string>> ParseXlsxSheet(ZipArchiveEntry sheet, List<string> shared)
    {
        using var stream = sheet.Open();
        var doc = XDocument.Load(stream);
        XNamespace ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
        var rows = new List<List<string>>();
        foreach (var row in doc.Descendants(ns + "row"))
        {
            var values = new List<string>();
            foreach (var cell in row.Elements(ns + "c"))
            {
                var index = CellIndex((string?)cell.Attribute("r") ?? "A1");
                while (values.Count < index) values.Add("");
                var type = (string?)cell.Attribute("t") ?? "";
                var raw = type == "inlineStr" ? cell.Descendants(ns + "t").FirstOrDefault()?.Value ?? "" : cell.Element(ns + "v")?.Value ?? "";
                values.Add(type == "s" && int.TryParse(raw, out var si) && si >= 0 && si < shared.Count ? shared[si] : raw);
            }
            rows.Add(values);
        }
        return rows;
    }
    static List<string> ReadSharedStrings(ZipArchive zip) { var entry = zip.GetEntry("xl/sharedStrings.xml"); if (entry is null) return []; using var stream = entry.Open(); var doc = XDocument.Load(stream); XNamespace ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"; return doc.Descendants(ns + "si").Select(si => string.Concat(si.Descendants(ns + "t").Select(t => t.Value))).ToList(); }
    static int CellIndex(string reference) { var n = 0; foreach (var c in reference.TakeWhile(char.IsLetter)) n = n * 26 + char.ToUpperInvariant(c) - 'A' + 1; return Math.Max(0, n - 1); }
    static byte[] BuildXlsx(params (string Name, IEnumerable<string[]> Rows)[] sheets)
    {
        using var ms = new MemoryStream();
        using (var zip = new ZipArchive(ms, ZipArchiveMode.Create, true))
        {
            Add(zip, "[Content_Types].xml", ContentTypesXml(sheets.Length));
            Add(zip, "_rels/.rels", """<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>""");
            Add(zip, "xl/_rels/workbook.xml.rels", WorkbookRelsXml(sheets.Length));
            Add(zip, "xl/styles.xml", """<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="1"><xf/></cellXfs></styleSheet>""");
            Add(zip, "xl/workbook.xml", WorkbookXml(sheets.Select((s, i) => (SafeSheetName(s.Name), i + 1))));
            foreach (var (sheet, ix) in sheets.Select((s, i) => (s, i + 1))) Add(zip, $"xl/worksheets/sheet{ix}.xml", SheetXml(sheet.Rows));
        }
        return ms.ToArray();
    }
    static void Add(ZipArchive zip, string path, string text) { var entry = zip.CreateEntry(path); using var writer = new StreamWriter(entry.Open(), Encoding.UTF8); writer.Write(text); }
    static string ContentTypesXml(int sheetCount) => $"""<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>{string.Concat(Enumerable.Range(1, sheetCount).Select(i => $"""<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>"""))}</Types>""";
    static string WorkbookRelsXml(int sheetCount) => $"""<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{string.Concat(Enumerable.Range(1, sheetCount).Select(i => $"""<Relationship Id="rId{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i}.xml"/>"""))}<Relationship Id="rId{sheetCount + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>""";
    static string WorkbookXml(IEnumerable<(string Name, int Index)> sheets) => new XDocument(new XElement(XName.Get("workbook", "http://schemas.openxmlformats.org/spreadsheetml/2006/main"), new XAttribute(XNamespace.Xmlns + "r", "http://schemas.openxmlformats.org/officeDocument/2006/relationships"), new XElement(XName.Get("sheets", "http://schemas.openxmlformats.org/spreadsheetml/2006/main"), sheets.Select(s => new XElement(XName.Get("sheet", "http://schemas.openxmlformats.org/spreadsheetml/2006/main"), new XAttribute("name", s.Name), new XAttribute("sheetId", s.Index), new XAttribute(XName.Get("id", "http://schemas.openxmlformats.org/officeDocument/2006/relationships"), $"rId{s.Index}")))))).ToString(SaveOptions.DisableFormatting);
    static string SheetXml(IEnumerable<string[]> rows) => new XDocument(new XElement(XName.Get("worksheet", "http://schemas.openxmlformats.org/spreadsheetml/2006/main"), new XElement(XName.Get("sheetData", "http://schemas.openxmlformats.org/spreadsheetml/2006/main"), rows.Select((row, r) => new XElement(XName.Get("row", "http://schemas.openxmlformats.org/spreadsheetml/2006/main"), new XAttribute("r", r + 1), row.Select((cell, c) => new XElement(XName.Get("c", "http://schemas.openxmlformats.org/spreadsheetml/2006/main"), new XAttribute("r", $"{Col(c + 1)}{r + 1}"), new XAttribute("t", "inlineStr"), new XElement(XName.Get("is", "http://schemas.openxmlformats.org/spreadsheetml/2006/main"), new XElement(XName.Get("t", "http://schemas.openxmlformats.org/spreadsheetml/2006/main"), cell ?? ""))))))))).ToString(SaveOptions.DisableFormatting);
    static string Col(int n) { var s = ""; while (n > 0) { n--; s = (char)('A' + n % 26) + s; n /= 26; } return s; }
    static string SafeSheetName(string name) => string.Join("", name.Where(ch => !"[]:*?/\\ ".Contains(ch) || ch == ' ')).Trim() is var clean && clean.Length > 31 ? clean[..31] : string.IsNullOrWhiteSpace(clean) ? "Sheet" : clean;
    static Dictionary<string, int> HeaderMap(List<string> header) => header.Select((value, index) => (Key: Norm(value) == "employmenttype" ? "employeetype" : Norm(value), Index: index)).Where(item => !string.IsNullOrWhiteSpace(item.Key)).GroupBy(item => item.Key).ToDictionary(group => group.Key, group => group.First().Index, StringComparer.OrdinalIgnoreCase);
    static string Cell(List<string> row, Dictionary<string, int> header, string name) => header.TryGetValue(Norm(name), out var index) && index >= 0 && index < row.Count ? row[index].Trim() : "";
    static bool Blank(List<string> row) => row.All(string.IsNullOrWhiteSpace);
    static void SetIfAny(Action<string> set, string value) { if (!string.IsNullOrWhiteSpace(value)) set(value.Trim()); }
    static List<List<string>> GetSheet(EmployeeImportWorkbook workbook, params string[] names)
    {
        foreach (var name in names) if (workbook.Sheets.TryGetValue(name, out var rows)) return rows;
        var wanted = names.Select(Norm).ToHashSet(StringComparer.OrdinalIgnoreCase);
        return workbook.Sheets.FirstOrDefault(sheet => wanted.Contains(Norm(sheet.Key))).Value ?? [];
    }
    static List<List<string>> GetEmployeeDataSheet(EmployeeImportWorkbook workbook)
    {
        var rows = GetSheet(workbook, "Employees", "Employee", "CSV");
        if (rows.Count > 0) return rows;
        return workbook.Sheets
            .Where(sheet => !new[] { "references", "reference", "masters", "instructions" }.Contains(Norm(sheet.Key), StringComparer.OrdinalIgnoreCase))
            .Select(sheet => sheet.Value)
            .FirstOrDefault(sheetRows => sheetRows.Skip(1).Any(row => !Blank(row))) ?? [];
    }
    static bool HasDataSheet(EmployeeImportWorkbook workbook, params string[] names) => names.Any(name => GetSheet(workbook, name).Skip(1).Any(row => !Blank(row)));
    static int CountImportRows(EmployeeImportWorkbook workbook)
    {
        var known = new[] { "0001 Org Assignment", "0002 Personal Data", "0006 Addresses", "0008 Basic Pay", "0009 Bank Details" };
        var total = known.Sum(name => GetSheet(workbook, name).Skip(1).Count(row => !Blank(row)));
        return total > 0 ? total : GetEmployeeDataSheet(workbook).Skip(1).Count(row => !Blank(row));
    }
    internal static bool TryDate(string value, out string date) => EmployeeImportDate.TryNormalize(value, out date);
    static bool TryBool(string value, bool fallback, out bool result)
    {
        result = fallback;
        if (string.IsNullOrWhiteSpace(value)) return true;
        switch (value.Trim().ToLowerInvariant())
        {
            case "true": case "yes": case "active": case "1": result = true; return true;
            case "false": case "no": case "inactive": case "0": result = false; return true;
            default: return false;
        }
    }
    static bool JsonObjectOk(string value)
    {
        try { using var doc = JsonDocument.Parse(value); return doc.RootElement.ValueKind == JsonValueKind.Object; }
        catch { return false; }
    }
    static bool EmailOk(string value) => Regex.IsMatch(value.Trim(), @"^[^@\s]+@[^@\s]+\.[^@\s]+$");
    static int? ResolveWorkLocationId(string idText, string name, Dictionary<int, LocationRef> byId, Dictionary<string, List<LocationRef>> byName, List<string> errors, string sheet, int row)
    {
        if (!string.IsNullOrWhiteSpace(idText))
        {
            if (int.TryParse(idText, out var id) && byId.ContainsKey(id)) return id;
            errors.Add($"{sheet} row {row}: Work Location Id \"{idText}\" is not in Work Locations for this client.");
            return null;
        }
        if (string.IsNullOrWhiteSpace(name)) return null;
        name = name.Trim();
        if (name.Length > 200) { errors.Add($"{sheet} row {row}: Work Location must be at most 200 characters."); return null; }
        if (!byName.TryGetValue(name, out var matches))
        {
            // Negative IDs exist only in the validated import plan, never in the database.
            var location = new LocationRef { Id = -byName.Count - 1, Name = name };
            byName[name] = matches = [location];
        }
        if (matches.Count > 1) { errors.Add($"{sheet} row {row}: Work Location \"{name}\" is found more than once. Rename one location or use a unique location name."); return null; }
        return matches[0].Id;
    }
    static int? ResolveManagerUserId(string idText, string email, Dictionary<int, UserRef> byId, Dictionary<string, UserRef> byEmail, List<string> errors, string sheet, int row)
    {
        if (!string.IsNullOrWhiteSpace(idText))
        {
            if (int.TryParse(idText, out var id) && byId.ContainsKey(id)) return id;
            errors.Add($"{sheet} row {row}: Reporting Manager User Id \"{idText}\" is not an active user for this client.");
            return null;
        }
        if (string.IsNullOrWhiteSpace(email)) return null;
        if (byEmail.TryGetValue(email.Trim(), out var user)) return user.Id;
        errors.Add($"{sheet} row {row}: Reporting Manager Email \"{email}\" is not an active user for this client.");
        return null;
    }
    static SalaryTemplateRef? ResolveSalaryTemplate(string id, string name, Dictionary<string, SalaryTemplateRef> byId, Dictionary<string, List<SalaryTemplateRef>> byName, List<string> errors, string sheet, int row)
    {
        if (!string.IsNullOrWhiteSpace(id))
        {
            if (byId.TryGetValue(id, out var template)) return template;
            errors.Add($"{sheet} row {row}: Salary Template Id \"{id}\" is not in Salary Templates for this client.");
            return null;
        }
        if (string.IsNullOrWhiteSpace(name)) return null;
        if (!byName.TryGetValue(name, out var matches)) { errors.Add($"{sheet} row {row}: Salary Template \"{name}\" is not active for this client."); return null; }
        if (matches.Count > 1) { errors.Add($"{sheet} row {row}: Salary Template \"{name}\" is found more than once. Rename one salary template or use a unique template name."); return null; }
        return matches[0];
    }
    static List<SalaryTemplateRef> ReadSalaryTemplates(string setupJson)
    {
        try
        {
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(setupJson) ? "{}" : setupJson);
            if (!doc.RootElement.TryGetProperty("salaryStructures", out var structures) || structures.ValueKind != JsonValueKind.Array) return [];
            return structures.EnumerateArray()
                .Where(item => !item.TryGetProperty("active", out var active) || active.ValueKind != JsonValueKind.False)
                .Select(item => new SalaryTemplateRef(JsonText(item, "id"), JsonText(item, "name"), JsonText(item, "clientId"), JsonText(item, "annualCtc")))
                .Where(item => !string.IsNullOrWhiteSpace(item.Id))
                .ToList();
        }
        catch { return []; }
    }
    static string JsonText(JsonElement item, string property) => item.TryGetProperty(property, out var value) ? value.ValueKind switch { JsonValueKind.String => value.GetString() ?? "", JsonValueKind.Number => value.ToString(), JsonValueKind.True => "TRUE", JsonValueKind.False => "FALSE", _ => value.ToString() } : "";
    static string RefId(string value) => (value ?? "").Split(':')[0].Trim();
    static bool TemplateForClient(SalaryTemplateRef template, int clientId) { var refId = RefId(template.ClientId); return string.IsNullOrWhiteSpace(refId) || refId == "0" || refId == clientId.ToString(); }
    private sealed class EmployeeImportDraft(Employee employee, int firstRow)
    {
        public Employee Employee { get; } = employee;
        public int FirstRow { get; } = firstRow;
        public HashSet<string> Infotypes { get; } = new(StringComparer.OrdinalIgnoreCase);
        public string ChangeReason { get; set; } = "Bulk upload";
        public BulkSalaryPatch? SalaryPatch { get; set; }
        public bool ScopedSalaryImport { get; set; }
        public List<EmployeeFieldInput> CustomValues { get; } = [];
    }
    private sealed class LocationRef
    {
        public int Id { get; set; }
        public string Name { get; set; } = "";
        public string City { get; set; } = "";
        public string State { get; set; } = "";
    }
    private sealed class UserRef
    {
        public int Id { get; set; }
        public string DisplayName { get; set; } = "";
        public string Email { get; set; } = "";
    }
    private sealed record EmployeeImportReviewState(
        int ClientId,
        string Mode,
        EmployeeImportWorkbook Workbook,
        EmployeeImportPreflightResult Result,
        DateTime ExpiresAtUtc,
        string FileHash);
    private sealed record SalaryTemplateRef(string Id, string Name, string ClientId, string AnnualCtc);
    private sealed record SheetRef(string Name, string Path);
}

public record EmployeeImportWorkbook(Dictionary<string, List<List<string>>> Sheets)
{
    internal string ForceSalaryActor { get; init; } = "";
    internal string? CleanupActor { get; init; }
    internal Dictionary<int, PayRunRepository.TemplateCleanupReview> TestPayrollReviews { get; init; } = [];
    internal Dictionary<int, string> TemplatePolicyWitnesses { get; init; } = [];
    internal string AssignmentActor { get; set; } = "Bulk Upload";
    internal bool ForceSalaryDefaults => ForceSalaryActor.Length > 0;
    internal Dictionary<int, string> SalaryWitnesses { get; init; } = [];
    internal Dictionary<string, string> SalaryTemplateWitnesses { get; init; } = [];
}
public record EmployeeImportDecision(
    int RowNumber,
    string Sheet,
    string Action,
    int? EmployeeId = null,
    Dictionary<string, string>? FieldChoices = null);
public record EmployeeImportFieldChange(string Field, string Label, string OldValue, string NewValue, bool Sensitive, bool PayrollImpact);
public record EmployeeImportCandidate(
    int EmployeeId,
    string EmployeeCode,
    string EmployeeName,
    List<string> MatchReasons,
    List<EmployeeImportFieldChange> Changes);
public record EmployeeImportEvidenceCandidate(
    int EmployeeId,
    string EmployeeCode,
    string EmployeeName,
    string ExistingValue);
public record EmployeeImportIdentityEvidence(
    string Field,
    string Label,
    string UploadedValue,
    bool Sensitive,
    List<EmployeeImportEvidenceCandidate> Candidates);
public record EmployeeImportCodeSuggestion(
    int EmployeeId,
    string EmployeeCode,
    string EmployeeName,
    string Mobile,
    string BankAccountNo,
    List<string> MatchReasons);
public sealed record EmployeeImportDuplicateRow(int RowNumber, string Sheet, string EmployeeCode, string EmployeeName);
public sealed record EmployeeImportDuplicateGroup(string Key, int EmployeeId, string EmployeeCode, string EmployeeName,
    IReadOnlyList<EmployeeImportDuplicateRow> Rows);
public record EmployeeImportPreflightRow(
    int RowNumber,
    string Sheet,
    string ProposedEmployeeCode,
    string MatchStatus,
    int? MatchedEmployeeId,
    string? MatchedEmployeeCode,
    string? MatchedEmployeeName,
    List<string> MatchReasons,
    List<string> BlockingReasons,
    List<EmployeeImportFieldChange> Changes,
    List<EmployeeImportCandidate>? CandidateEmployees = null,
    List<EmployeeImportIdentityEvidence>? IdentityEvidence = null,
    bool CanResolveConflict = false,
    bool CanForceSalaryAssignment = false)
{
    public IReadOnlyList<EmployeeTestPayslip>? TestPayslips { get; init; }
    public DateTime? SalaryEffectiveFrom { get; init; }
    public DateTime? SalaryEffectiveTo { get; init; }
    public bool? SalaryChangesCurrentPay { get; init; }
    public bool CanGenerateEmployeeCode { get; init; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public EmployeeImportDuplicateGroup? DuplicateGroup { get; init; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<EmployeeImportCodeSuggestion>? CodeSuggestions { get; init; }
}
public record EmployeeImportPreflightResult(
    Guid ReviewToken,
    int TotalRows,
    bool CanImport,
    bool RequiresConfirmation,
    List<EmployeeImportPreflightRow> Rows,
    DateTime ExpiresAtUtc)
{
    [System.Text.Json.Serialization.JsonPropertyName("supportsDatedSalaryInputs")]
    public bool SupportsDatedSalaryInputs => true;
    public bool SupportsEmployeeSalaryTemplatePolicy => true;
    public bool SupportsRecurringSalaryInputs => true;
    public bool SupportsTestPayrollRemoval => true;
}
public record EmployeeImportResult(
    int TotalRows,
    int Inserted,
    int Updated,
    List<string> Errors,
    Guid? ReviewToken = null,
    bool RequiresConfirmation = false,
    List<EmployeeImportPreflightRow>? ReviewRows = null)
{
    internal int ProcessedRows { get; init; }
}
public record EmployeeImportJobStatus(
    Guid JobId,
    string State,
    int TotalRows,
    int CompletedRows,
    int Inserted,
    int Updated,
    List<string> Errors,
    Guid? ReviewToken = null,
    bool RequiresConfirmation = false,
    List<EmployeeImportPreflightRow>? ReviewRows = null)
{
    public int? ClientId { get; init; }
    internal int RequestedByUserId { get; init; }
    public string ClientName { get; init; } = "";
    public string Kind { get; init; } = "employee-import";
    public string Operation { get; init; } = "";
    public DateTime CreatedAtUtc { get; init; } = DateTime.UtcNow;
}
public record EmployeeDeletePreview(int EmployeeId, string EmployeeCode, string EmployeeName, List<string> Links, bool CanDelete)
{
    public int ClientId { get; init; }
    public List<EmployeeLinkedLogin> LinkedUsers { get; init; } = [];
    public List<EmployeeLinkedRecord> Dependencies { get; init; } = [];
}
