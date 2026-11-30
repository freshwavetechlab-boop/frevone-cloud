using System.Collections.Concurrent;
using System.Data;
using System.Globalization;
using System.Numerics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    private sealed record RosterAction(long Id, int EmployeeId, string ActionType, DateTime EffectiveFrom, string Status);
    private sealed record RosterSnapshot(List<Employee> Employees, HashSet<int> ActiveAsOf, string Hash);
    private sealed record RosterAbsenceProof(int ClientId, int ActorId, string AsOfDate, string FileHash,
        string RosterHash, HashSet<int> MissingIds, DateTime ExpiresAtUtc);
    private static readonly ConcurrentDictionary<Guid, RosterAbsenceProof> RosterAbsenceProofs = new();

    internal static bool CanManageClientRoster(AuthUser actor, int clientId) => clientId > 0 && actor.Id > 0 && actor.IsActive && !actor.MustChangePassword
        && actor.Permissions.Contains("employees.manage", StringComparer.OrdinalIgnoreCase) && SelectedClientAccess.Allows(actor, clientId);

    public async Task<EmployeeRosterPreviewResult> PreviewClientRosterAsync(EmployeeRosterPreviewRequest request, AuthUser actor)
    {
        if (!CanManageClientRoster(actor, request.ClientId)) throw new UnauthorizedAccessException();
        if (!DateOnly.TryParseExact(request.AsOfDate, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var asOf)
            || asOf.Year < 1900 || asOf > DateOnly.FromDateTime(EmployeeEmploymentRules.Today))
            throw new InvalidOperationException("Choose the date of this client list, no later than today.");
        if (request.File is null || request.File.Length is 0 or > 25_000_000)
            throw new InvalidOperationException("Select a client employee list up to 25 MB.");
        var workbook = await ParseImportWorkbookAsync(request.File);
        if (HasDataSheet(workbook, "0001 Org Assignment", "0002 Personal Data", "0006 Addresses", "0008 Basic Pay", "0009 Bank Details"))
            throw new InvalidOperationException("Use one flat Employees worksheet for client-list reconciliation. Map the file through Bulk tools first.");
        var source = GetEmployeeDataSheet(workbook);
        if (source.Count < 2 || CountImportRows(workbook) is < 1 or > 5000)
            throw new InvalidOperationException("Review a client list with 1–5,000 employee rows. An empty file cannot establish resignations.");
        var map = HeaderMap(source[0]);
        if (HasHeader(map, AssignSalaryOnly) || source[0].Any(header => Norm(header) == Norm(RemoveTestPayroll)))
            throw new InvalidOperationException("Use the ordinary employee list, not a salary-assignment or payroll-cleanup workbook.");

        PruneImportReviews();
        foreach (var expired in RosterAbsenceProofs.Where(item => item.Value.ExpiresAtUtc <= DateTime.UtcNow)) RosterAbsenceProofs.TryRemove(expired.Key, out _);
        await using var db = Connection(); await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, true);
        if (!await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM clients WHERE Id=@ClientId AND IsActive=TRUE)", new { request.ClientId }, tx))
            throw new InvalidOperationException("Select an active client.");
        var snapshot = await ReadRosterSnapshotAsync(db, tx, request.ClientId, request.AsOfDate, false);
        var review = await BuildImportPreflightAsync(request.ClientId, workbook, UpsertImportMode, db, tx);
        // Roster identity and onboarding completeness are different questions.
        // A new person missing a required configured field is still New, while
        // the unchanged full import review keeps that field blocking Apply.
        var fullRows = review.Rows.ToDictionary(row => (row.Sheet, row.RowNumber));
        var identities = BuildImportIdentityPreflightRows(workbook, UpsertImportMode, snapshot.Employees,
            includeFieldChanges: false, allowDuplicateRowChoice: true).Select(row => row with {
                CodeSuggestions = fullRows.GetValueOrDefault((row.Sheet, row.RowNumber))?.CodeSuggestions
            }).ToList();
        var resolutions = ResolveRosterCodes(workbook, identities, snapshot.Employees, request.CodePrefix);
        var result = EmployeeRosterReconciliation.Build(identities, snapshot.Employees, snapshot.ActiveAsOf, request.CompleteRoster);
        result = result with { Rows = result.Rows.Select(row => row.EmployeeName.Length > 0 || row.RowNumber < 2 || row.RowNumber > source.Count ? row
            : row with { EmployeeName = $"{Cell(source[row.RowNumber - 1], map, "First Name")} {Cell(source[row.RowNumber - 1], map, "Last Name")}".Trim() }).ToList() };
        result = result with { Rows = result.Rows.Select(row => row with { Reasons = row.Reasons.Concat(
            fullRows.GetValueOrDefault((row.Sheet, row.RowNumber))?.BlockingReasons ?? []).Distinct().ToList() }).ToList() };
        // A previous employee must use the existing dated Rehire action. The
        // general import review cannot reactivate that person through this tool.
        var returning = result.Rows.Where(row => row.Classification == "Returning").Select(row => (row.Sheet, row.RowNumber)).ToHashSet();
        if (returning.Count > 0)
            review = review with { Rows = review.Rows.Select(row => returning.Contains((row.Sheet, row.RowNumber))
                ? row with { MatchStatus = "Blocked", CanResolveConflict = false, CanGenerateEmployeeCode = false,
                    BlockingReasons = row.BlockingReasons.Append("This employee has left. Review their dated Rehire action; do not onboard another record.").Distinct().ToList() }
                : row).ToList(), RequiresConfirmation = true };
        await tx.RollbackAsync();
        var fileHash = await HashFileAsync(request.File);
        ImportReviews[review.ReviewToken] = new(request.ClientId, UpsertImportMode, workbook, review, review.ExpiresAtUtc, fileHash);
        var errors = new List<string>();
        var unresolvedCode = identities.Any(row => row.CanGenerateEmployeeCode && !resolutions.Any(code => code.Sheet == row.Sheet && code.RowNumber == row.RowNumber));
        if (unresolvedCode) errors.Add("Choose the employee code prefix before generating new codes. Existing employees keep their codes.");
        if (result.Counts.Conflicts > 0 || result.Counts.Returning > 0)
            errors.Add("Resolve identity conflicts and returning employees before marking any absent employees as resigned.");
        var canResign = result.CanResign && resolutions.Count == 0 && !unresolvedCode;
        var token = canResign ? Guid.NewGuid() : Guid.Empty;
        if (canResign) RosterAbsenceProofs[token] = new(request.ClientId, actor.Id, request.AsOfDate, fileHash, snapshot.Hash,
            result.MissingEmployees.Select(row => row.Id).ToHashSet(), review.ExpiresAtUtc);
        return new(request.ClientId, request.AsOfDate, request.CompleteRoster, token, review.ExpiresAtUtc, snapshot.Hash,
            review, result.Rows, result.MissingEmployees, result.Counts, resolutions, canResign, errors);
    }

    public async Task<BulkEmployeeResignationResult> ResignMissingClientRosterAsync(EmployeeRosterResignationRequest request, AuthUser actor)
    {
        if (!CanManageClientRoster(actor, request.ClientId)) throw new UnauthorizedAccessException();
        if (!RosterAbsenceProofs.TryGetValue(request.PreviewToken, out var proof))
            throw new DBConcurrencyException("The client-list review expired or was already used. Refresh the list comparison before resigning employees.");
        RequireRosterProof(proof.ClientId, proof.ActorId, proof.ExpiresAtUtc, proof.MissingIds, request.ClientId, actor.Id, request.EmployeeIds);
        var claimed = false;
        try
        {
            return await MarkResignedAsync(new() { ClientId = request.ClientId, EmployeeIds = request.EmployeeIds,
                LastWorkingDate = request.LastWorkingDate, LastWorkingDates = request.LastWorkingDates, Reason = request.Reason }, actor.Email,
                async (db, tx) =>
                {
                    // Executed after the same client lock used by employee
                    // imports/master edits and before any resignation mutation.
                    if (!await db.ExecuteScalarAsync<bool>("SELECT IsActive FROM clients WHERE Id=@ClientId", new { request.ClientId }, tx))
                        throw new DBConcurrencyException("This client is no longer active. Refresh the client scope before confirming resignations.");
                    var current = await ReadRosterSnapshotAsync(db, tx, request.ClientId, proof.AsOfDate, true);
                    if (current.Hash != proof.RosterHash) throw new DBConcurrencyException("The client roster changed after this review. Refresh Employee Sanitization before confirming resignations.");
                    if (!RosterAbsenceProofs.TryRemove(request.PreviewToken, out var currentProof) || !ReferenceEquals(proof, currentProof))
                        throw new DBConcurrencyException("This client-list review is already being applied. Refresh before retrying.");
                    RequireRosterProof(proof.ClientId, proof.ActorId, proof.ExpiresAtUtc, proof.MissingIds, request.ClientId, actor.Id, request.EmployeeIds);
                    claimed = true;
                });
        }
        catch
        {
            // A rolled-back date/payroll review can be corrected without losing
            // the absence proof. A successful confirmation consumes it once.
            if (claimed && proof.ExpiresAtUtc > DateTime.UtcNow) RosterAbsenceProofs.TryAdd(request.PreviewToken, proof);
            throw;
        }
    }

    internal static void RequireRosterProof(int proofClient, int proofActor, DateTime expiresAt, IReadOnlySet<int> allowedMissing,
        int clientId, int actorId, IReadOnlyList<int>? selected)
    {
        if (proofClient != clientId || proofActor != actorId) throw new UnauthorizedAccessException();
        if (expiresAt <= DateTime.UtcNow) throw new DBConcurrencyException("The client-list review expired. Refresh before resigning employees.");
        if (selected is null || selected.Count is < 1 or > 1000 || selected.Distinct().Count() != selected.Count || selected.Any(id => !allowedMissing.Contains(id)))
            throw new InvalidOperationException("Select only employees listed as missing in this complete client-list review (up to 1,000 at once).");
    }

    private static async Task<RosterSnapshot> ReadRosterSnapshotAsync(MySqlConnection db, MySqlTransaction tx, int clientId, string asOf, bool locked)
    {
        var employees = (await db.QueryAsync<Employee>("SELECT * FROM employees WHERE ClientId=@ClientId ORDER BY Id" + (locked ? " FOR UPDATE" : ""), new { ClientId = clientId }, tx)).ToList();
        await PayrollDataTableStore.ApplyEmployeeTablesAsync(db, employees, tx);
        var active = (await db.QueryAsync<int>("SELECT e.Id FROM employees e WHERE e.ClientId=@ClientId AND e.IsActive=TRUE AND "
            + EmployeeEmploymentRules.EligibleOn("e", "@AsOf", true) + " AND " + EmployeeEmploymentRules.EligibleOn("e", "@Today", true)
            + " AND (NULLIF(e.DateOfJoining,'') IS NULL OR DATE(e.DateOfJoining)<=DATE(@AsOf))",
            new { ClientId = clientId, AsOf = asOf, Today = EmployeeEmploymentRules.Today }, tx)).ToHashSet();
        var actions = (await db.QueryAsync<RosterAction>("SELECT Id,EmployeeId,ActionType,EffectiveFrom,Status FROM employee_it0000_actions WHERE ClientId=@ClientId AND ActionType IN ('Resign','Retire','Terminate','Rehire') AND Status IN ('Active','Historical') ORDER BY EmployeeId,EffectiveFrom,Id", new { ClientId = clientId }, tx)).ToArray();
        ApplyEmploymentStatus(employees, actions.Select(action => new LifecycleAction { Id = action.Id, EmployeeId = action.EmployeeId,
            ClientId = clientId, ActionType = action.ActionType, EffectiveFrom = action.EffectiveFrom }), EmployeeEmploymentRules.Today);
        var hash = RosterIdentityHash(employees, actions.Select(action => $"{action.EmployeeId}:{action.Id}:{action.ActionType}:{action.EffectiveFrom:yyyy-MM-dd}:{action.Status}"), asOf);
        return new(employees, active, hash);
    }

    internal static string RosterIdentityHash(IEnumerable<Employee> employees, IEnumerable<string> lifecycleWitnesses, string asOf)
    {
        var witness = new { AsOf = asOf, Employees = employees.OrderBy(employee => employee.Id).Select(employee => new {
            employee.Id, employee.ClientId, employee.EmployeeCode, employee.FirstName, employee.LastName, employee.Gender,
            employee.DateOfJoining, employee.WorkEmail, employee.WorkLocationId, employee.IsActive,
            employee.PersonalDetails, employee.PaymentDetails
        }), Lifecycle = lifecycleWitnesses.Order(StringComparer.Ordinal) };
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(witness))));
    }

    internal static List<EmployeeRosterCodeResolution> ResolveRosterCodes(EmployeeImportWorkbook workbook,
        IReadOnlyList<EmployeeImportPreflightRow> rows, IReadOnlyList<Employee> employees, string? requestedPrefix)
    {
        var sheet = GetEmployeeDataSheet(workbook); var map = HeaderMap(sheet[0]);
        var reserved = employees.Select(employee => employee.EmployeeCode.Trim()).Concat(rows.Select(row => row.ProposedEmployeeCode.Trim()))
            .Where(code => code.Length > 0).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var prefix = (requestedPrefix ?? "").Trim();
        if (prefix.Length == 0)
        {
            var prefixes = employees.Select(employee => Regex.Match(employee.EmployeeCode.Trim(), @"^(.*?\D)\d+$"))
                .Where(match => match.Success).GroupBy(match => match.Groups[1].Value, StringComparer.OrdinalIgnoreCase)
                .OrderByDescending(group => group.Count()).ToArray();
            if (prefixes.Length == 1 || prefixes.Length > 1 && prefixes[0].Count() > prefixes[1].Count()) prefix = prefixes[0].Key;
        }
        if (prefix.Length > 40 || prefix.Any(char.IsControl) || prefix.Any(char.IsWhiteSpace))
            throw new InvalidOperationException("Enter an employee code prefix up to 40 characters, without spaces or control characters.");
        var suffixes = prefix.Length == 0 ? [] : reserved.Where(code => code.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
            .Select(code => code[prefix.Length..]).Where(suffix => Regex.IsMatch(suffix, @"^\d+$")).ToArray();
        var next = suffixes.Select(suffix => BigInteger.Parse(suffix, CultureInfo.InvariantCulture)).DefaultIfEmpty(BigInteger.Zero).Max() + 1;
        var widths = suffixes.GroupBy(suffix => suffix.Length).OrderByDescending(group => group.Count()).ThenByDescending(group => group.Key).ToArray();
        var width = widths.FirstOrDefault()?.Key ?? 4;
        var result = new List<EmployeeRosterCodeResolution>();
        var matchedCounts = rows.Where(row => row.MatchedEmployeeId.HasValue).GroupBy(row => row.MatchedEmployeeId!.Value).ToDictionary(group => group.Key, group => group.Count());
        foreach (var row in rows)
        {
            if (row.RowNumber < 2 || row.RowNumber > sheet.Count || !string.IsNullOrWhiteSpace(Cell(sheet[row.RowNumber - 1], map, "Employee Code"))) continue;
            if (row.MatchedEmployeeId is int id && row.BlockingReasons.Count == 0 && matchedCounts[id] == 1
                && !string.IsNullOrWhiteSpace(row.MatchedEmployeeCode))
            {
                result.Add(new(row.Sheet, row.RowNumber, row.MatchedEmployeeCode, "Recovered")); continue;
            }
            if (prefix.Length == 0 || !row.CanGenerateEmployeeCode || row.MatchedEmployeeId.HasValue
                || row.CandidateEmployees?.Count > 0 || row.CodeSuggestions?.Count > 0) continue;
            string code;
            do { code = prefix + (next++).ToString(CultureInfo.InvariantCulture).PadLeft(width, '0'); } while (reserved.Contains(code));
            if (code.Length > 50) throw new InvalidOperationException("The generated employee code exceeds 50 characters. Review the prefix.");
            reserved.Add(code); result.Add(new(row.Sheet, row.RowNumber, code, "Generated"));
        }
        return result;
    }
}
