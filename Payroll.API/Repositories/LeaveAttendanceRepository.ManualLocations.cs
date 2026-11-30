using System.Text.Json;
using Dapper;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class LeaveAttendanceRepository
{
    public async Task<ManualLocationAttendanceReview> ReviewManualLocationAttendanceAsync(SaveManualLocationAttendanceRequest request)
    {
        ManualLocationAttendance.CalendarDays(request.Month);
        if (request.ClientId <= 0 || request.Rows is null || request.Rows.Count is < 1 or > 10000
            || request.Rows.Any(row => row is null || row.EmployeeId <= 0 || row.Days is null)) throw new InvalidOperationException("Select a client and valid employee/location rows.");
        await using var db = CreateConnection(); await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(System.Data.IsolationLevel.ReadCommitted);
        var document = await ManualLocationAttendance.ReadAsync(db, tx, request.ClientId, request.Month);
        if (document.Revision != request.Revision) throw new InvalidOperationException("The saved location grid changed. Refresh before reviewing these values.");
        var ids = request.Rows.Select(row => row.EmployeeId).Distinct().ToArray();
        var employeeRows = (await db.QueryAsync<(int Id, string EmployeeCode)>("SELECT e.Id,e.EmployeeCode FROM employees e WHERE e.ClientId=@ClientId AND e.Id IN @Ids AND "
            + EmployeeEmploymentRules.EligibleInMonth("e", "@Month"), new { request.ClientId, request.Month, Ids = ids }, tx)).ToList();
        var employees = employeeRows.Select(row => row.Id).ToHashSet();
        var employeeLabels = employeeRows.ToDictionary(row => row.Id, row => string.IsNullOrWhiteSpace(row.EmployeeCode) ? $"Employee {row.Id}" : row.EmployeeCode);
        if (employees.Count != ids.Length) throw new InvalidOperationException("An employee is outside this client's eligible employment scope.");
        var current = await ManualLocationAttendance.PolicyVersionsAsync(db, tx, request.ClientId, request.Month, ids);
        if (request.EmployeePolicyVersions is null || current.Any(row => request.EmployeePolicyVersions.GetValueOrDefault(row.Key) != row.Value))
            throw new InvalidOperationException("A submitted employee's daily attendance, employment dates or weekly-off policy changed. Refresh before reviewing.");
        var applicable = await ManualLocationAttendance.ApplicableDaysAsync(db, tx, request.ClientId, request.Month, ids);
        if (applicable.Values.Any(days => days.Count == 0)) throw new InvalidOperationException("An employee has no eligible employment dates in the selected month.");
        foreach (var row in request.Rows) row.ApplicableDays = applicable[row.EmployeeId];
        var locationIds = request.Rows.Select(row => row.WorkLocationId).Distinct().ToArray();
        if (await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM worklocations WHERE ClientId=@ClientId AND IsActive=TRUE AND Id IN @Ids", new { request.ClientId, Ids = locationIds }, tx) != locationIds.Length)
            throw new InvalidOperationException("Select active locations belonging to this client.");
        var locked = await CanonicalMonthlyPayrollLockAsync(db, tx, request.ClientId, request.Month, ids);
        if (locked.HasValue) throw new InvalidOperationException($"Payroll #{locked} already covers a submitted employee/month. Reopen it before editing attendance.");
        var policy = await ManualLocationAttendance.ResolvePolicyUnitsAsync(db, tx, request.ClientId, request.Month, request.Rows);
        var totals = ManualLocationAttendance.Validate(request.Month, request.Rows, employeeLabels);
        return new() { Rows = request.Rows, Totals = totals, PolicyDays = policy,
            ReviewHash = ManualLocationAttendance.ReviewHash(request.ClientId, request.Month, request.Revision, request.Rows) };
    }

    public async Task<ManualLocationAttendanceContext> GetManualLocationAttendanceAsync(int clientId, string month)
    {
        var calendarDays = ManualLocationAttendance.CalendarDays(month);
        if (clientId <= 0) throw new InvalidOperationException("Select a client.");
        await using var db = CreateConnection();
        await db.OpenAsync();
        var document = await ManualLocationAttendance.ReadAsync(db, null, clientId, month);
        var employees = (await db.QueryAsync<ManualLocationAttendanceEmployee>(@"SELECT e.Id EmployeeId,e.EmployeeCode,
CONCAT(e.FirstName,' ',e.LastName) EmployeeName,e.WorkLocationId,
CASE WHEN a.working_days BETWEEN 1 AND 31 AND a.working_days=FLOOR(a.working_days) THEN a.working_days ELSE @CalendarDays END PayrollDivisor
FROM employees e LEFT JOIN employee_monthly_attendance a ON a.client_id=e.ClientId AND a.employee_id=e.Id AND a.attendance_month=@Month
WHERE e.ClientId=@ClientId AND " + EmployeeEmploymentRules.EligibleInMonth("e", "@Month") + " ORDER BY e.FirstName,e.LastName,e.EmployeeCode",
            new { ClientId = clientId, Month = month, CalendarDays = calendarDays })).ToList();
        var locks = (await db.QueryAsync<(int EmployeeId, int RunId)>(@"SELECT p.EmployeeId,MAX(r.Id) RunId FROM payruns r
JOIN payrunemployees p ON p.PayRunId=r.Id AND p.ClientId=r.ClientId AND p.IsSkipped=FALSE
WHERE r.ClientId=@ClientId AND r.PayPeriod=@Month AND r.RunType='Regular'
AND r.Status IN ('AwaitingProcessing','Queued','Processing','Draft','Pending Approval','Approved','Partially Paid','Paid') GROUP BY p.EmployeeId",
            new { ClientId = clientId, Month = month })).ToDictionary(row => row.EmployeeId, row => row.RunId);
        var queued = await db.QueryFirstOrDefaultAsync<int?>(@"SELECT Id FROM payruns WHERE ClientId=@ClientId AND PayPeriod=@Month
AND RunType='Regular' AND Status IN ('AwaitingProcessing','Queued','Processing') ORDER BY Id DESC LIMIT 1", new { ClientId = clientId, Month = month });
        foreach (var employee in employees) employee.LockedPayRunId = queued ?? (locks.TryGetValue(employee.EmployeeId, out var runId) ? runId : null);
        var applicable = await ManualLocationAttendance.ApplicableDaysAsync(db, null, clientId, month, employees.Select(row => row.EmployeeId).ToArray());
        foreach (var employee in employees) employee.ApplicableDays = applicable.GetValueOrDefault(employee.EmployeeId, []);
        var policyEmployeeIds = employees.Select(row => row.EmployeeId).ToArray();
        employees.RemoveAll(employee => employee.ApplicableDays!.Count == 0);
        foreach (var row in document.Rows)
        {
            row.ApplicableDays = applicable.GetValueOrDefault(row.EmployeeId, []);
            foreach (var day in row.Days.Keys.ToArray()) if (!row.ApplicableDays.Contains(day)) row.Days[day] = "N/A";
        }
        var currentPolicy = await ManualLocationAttendance.PolicyVersionsAsync(db, null, clientId, month, policyEmployeeIds.Concat(document.Rows.Select(row => row.EmployeeId)).Distinct().ToArray());
        var policyVersion = ManualLocationAttendance.PolicyVersion(currentPolicy.Where(row => policyEmployeeIds.Contains(row.Key)).ToDictionary(row => row.Key, row => row.Value));
        var needsReviewIds = document.Rows.Select(row => row.EmployeeId).Distinct().Where(id => document.EmployeePolicyVersions.GetValueOrDefault(id) != currentPolicy.GetValueOrDefault(id)).ToList();
        var needsReview = needsReviewIds.Count > 0;
        var policyDays = await ManualLocationAttendance.ResolvePolicyUnitsAsync(db, null, clientId, month, document.Rows, employees.Select(row => row.EmployeeId).ToArray(), rejectAmbiguousOwnership: false);
        var locationRules = await LocationSalaryRulesRepository.ReadAsync(db, null, clientId);
        var assignedPolicies = await EmployeeRepository.ReadTemplatePoliciesAsync(db, clientId, employees.Select(employee => employee.EmployeeId).ToArray());
        var masterTemplates = employees.Count == 0 ? new Dictionary<int, string>() :
            (await db.QueryAsync<(int Id, string TemplateId)>("SELECT Id,COALESCE(SalaryStructureId,'') TemplateId FROM employees WHERE ClientId=@ClientId AND Id IN @Ids",
                new { ClientId = clientId, Ids = employees.Select(employee => employee.EmployeeId).ToArray() })).ToDictionary(row => row.Id, row => row.TemplateId);
        var templateIds = employees.Select(employee => assignedPolicies.GetValueOrDefault(employee.EmployeeId, masterTemplates.GetValueOrDefault(employee.EmployeeId, "")))
            .Where(id => !string.IsNullOrWhiteSpace(id)).Distinct().ToArray();
        string[] mainComponents = templateIds.Length == 0 ? [] : (await db.QueryAsync<string>("SELECT DISTINCT ComponentId FROM salarystructurelines WHERE StructureId IN @Ids", new { Ids = templateIds })).ToArray();
        var recorded = (await GetDailyAttendanceMonthAsync(clientId, month)).Where(day => day.Status is "Present" or "A" or "Absent")
            .Where(day => day.PayableValue is 0 or .5m or 1m).Select(day => new ManualLocationAttendancePolicyDay
            {
                EmployeeId = day.EmployeeId, Day = day.AttendanceDate.Day,
                Status = day.Status is "A" or "Absent" || day.PayableValue == 0 ? "A" : day.PayableValue == .5m ? "HD" : "P",
                Present = day.Status == "Present" ? day.PayableValue : 0, Payable = day.PayableValue, Reason = "Saved daily working attendance"
            }).ToList();
        return new() { CalendarDays = calendarDays, Document = document, Employees = employees,
            PolicyDays = policyDays, PolicyVersion = policyVersion, EmployeePolicyVersions = currentPolicy, NeedsPolicyReview = needsReview, NeedsPolicyReviewEmployeeIds = needsReviewIds,
            HasLocationRules = LocationSalaryRules.HasAutomaticRules(locationRules, mainComponents) || templateIds.Any(template => LocationSalaryRules.LegacyComponentIds(locationRules, template, mainComponents).Count > 0),
            RecordedWorkingDays = recorded,
            Locations = (await db.QueryAsync<WorkLocation>("SELECT Id,ClientId,Name,State,City,IsActive FROM worklocations WHERE ClientId=@ClientId AND IsActive=TRUE ORDER BY Name", new { ClientId = clientId })).ToList() };
    }

    public async Task<ManualLocationAttendanceContext> SaveManualLocationAttendanceAsync(SaveManualLocationAttendanceRequest request, int userId)
    {
        ManualLocationAttendance.CalendarDays(request.Month);
        if (request.ClientId <= 0 || request.Revision < 0 || request.Rows is null || request.Rows.Count is < 1 or > 10000
            || request.Rows.Any(row => row is null || row.EmployeeId <= 0 || row.Days is null)) throw new InvalidOperationException("Select a client and reload the current attendance grid.");
        await using var db = CreateConnection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(System.Data.IsolationLevel.ReadCommitted);
        // Same serialization boundary as monthly payroll/attendance; no DDL or imported source rewrites.
        if (await db.QueryFirstOrDefaultAsync<int?>("SELECT Id FROM clients WHERE Id=@ClientId FOR UPDATE", new { request.ClientId }, tx) is null)
            throw new InvalidOperationException("The client was not found.");
        var document = await ManualLocationAttendance.ReadAsync(db, tx, request.ClientId, request.Month);
        if (document.Revision != request.Revision) throw new InvalidOperationException("Attendance changed after this grid was loaded. Refresh before replacing it.");
        var ids = request.Rows.Select(row => row.EmployeeId).Distinct().ToArray();
        var employeeRows = (await db.QueryAsync<(int Id, string EmployeeCode)>("SELECT e.Id,e.EmployeeCode FROM employees e WHERE e.ClientId=@ClientId AND e.Id IN @Ids AND "
            + EmployeeEmploymentRules.EligibleInMonth("e", "@Month") + " ORDER BY e.Id FOR UPDATE", new { request.ClientId, request.Month, Ids = ids }, tx)).ToList();
        var employees = employeeRows.Select(row => row.Id).ToHashSet();
        var employeeLabels = employeeRows.ToDictionary(row => row.Id, row => string.IsNullOrWhiteSpace(row.EmployeeCode) ? $"Employee {row.Id}" : row.EmployeeCode);
        if (employees.Count != ids.Length) throw new InvalidOperationException("An employee is outside this client's eligible employment scope.");
        var applicable = await ManualLocationAttendance.ApplicableDaysAsync(db, tx, request.ClientId, request.Month, ids);
        if (applicable.Values.Any(days => days.Count == 0)) throw new InvalidOperationException("An employee has no eligible employment dates in the selected month.");
        foreach (var row in request.Rows) row.ApplicableDays = applicable.GetValueOrDefault(row.EmployeeId, []);
        var currentPolicy = await ManualLocationAttendance.PolicyVersionsAsync(db, tx, request.ClientId, request.Month, ids);
        if (request.EmployeePolicyVersions is null || currentPolicy.Any(row => request.EmployeePolicyVersions.GetValueOrDefault(row.Key) != row.Value))
            throw new InvalidOperationException("Daily attendance, employment dates or weekly-off policy changed for a submitted employee. Refresh and review their current policy days.");
        await ManualLocationAttendance.ResolvePolicyUnitsAsync(db, tx, request.ClientId, request.Month, request.Rows);
        var totals = ManualLocationAttendance.Validate(request.Month, request.Rows, employeeLabels);
        if (string.IsNullOrEmpty(request.ReviewHash) || request.ReviewHash != ManualLocationAttendance.ReviewHash(request.ClientId, request.Month, request.Revision, request.Rows))
            throw new InvalidOperationException("Attendance values or policy-derived weekly-off units changed after preview. Wait for the current preview before saving.");
        var locationIds = request.Rows.Select(row => row.WorkLocationId).Distinct().ToArray();
        var locations = (await db.QueryAsync<int>("SELECT Id FROM worklocations WHERE ClientId=@ClientId AND IsActive=TRUE AND Id IN @Ids", new { request.ClientId, Ids = locationIds }, tx)).ToHashSet();
        if (locations.Count != locationIds.Length) throw new InvalidOperationException("Select active locations belonging to this client.");
        var locked = await CanonicalMonthlyPayrollLockAsync(db, tx, request.ClientId, request.Month, ids);
        if (locked.HasValue) throw new InvalidOperationException($"Payroll #{locked} already covers this employee/month. Reopen the payroll before changing attendance.");
        var dated = request.Rows.SelectMany(row => row.Days.Where(cell => ManualLocationAttendance.Units(row, cell.Key).Payable > 0)
            .Select(cell => (row.EmployeeId, DateTime.ParseExact($"{request.Month}-{cell.Key:00}", "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture))));
        var eligibilityError = await EmployeeAttendanceEligibility.ValidateDatesAsync(db, tx, request.ClientId, dated);
        if (eligibilityError is not null) throw new InvalidOperationException(eligibilityError);
        var weeklyOffError = await WeeklyOffAttendanceService.ValidateMonthlyChangesAsync(db, tx, request.ClientId, ids, request.Month);
        if (weeklyOffError is not null) throw new InvalidOperationException(weeklyOffError);
        ManualLocationAttendance.ReplaceReviewedEmployeeRows(document, request.Rows);
        foreach (var id in ids) document.EmployeePolicyVersions[id] = currentPolicy[id];
        document.PolicyVersion = ManualLocationAttendance.PolicyVersion(document.EmployeePolicyVersions);
        document.Revision++;
        document.UpdatedBy = userId;
        document.UpdatedAt = DateTime.UtcNow;
        await ClientModuleSettings.WriteVerifiedAsync(db, tx, request.ClientId, ManualLocationAttendance.ModuleCode(request.Month), JsonSerializer.Serialize(document));
        // An incomplete document cannot leave an old ready monthly summary behind. Pending is never LOP/zero.
        await db.ExecuteAsync("DELETE FROM employee_monthly_attendance WHERE client_id=@ClientId AND attendance_month=@Month AND employee_id IN @Ids",
            new { request.ClientId, request.Month, Ids = ids }, tx);
        var ready = totals.Where(row => row.Complete).Select(row => new { request.ClientId, request.Month, row.EmployeeId,
            WorkingDays = row.PayrollDivisor, row.PresentDays, row.PayableDays, LopDays = row.PayrollDivisor - row.PayableDays,
            Remarks = $"Reviewed manual location attendance; revision {document.Revision}." }).ToList();
        if (ready.Count > 0) await db.ExecuteAsync(@"INSERT INTO employee_monthly_attendance(client_id,employee_id,attendance_month,working_days,present_days,payable_days,lop_days,source_type,remarks)
VALUES(@ClientId,@EmployeeId,@Month,@WorkingDays,@PresentDays,@PayableDays,@LopDays,'ManualLocation',@Remarks)", ready, tx);
        await tx.CommitAsync();
        return await GetManualLocationAttendanceAsync(request.ClientId, request.Month);
    }
}
