using System.Data;
using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    private const int PayrollInactivityThresholdDays = 65;
    private static readonly JsonSerializerOptions InactivityJson = new(JsonSerializerDefaults.Web);

    internal static bool CanSeeEmployeePayrollInactivity(AuthUser user) => user.Id > 0 && user.IsActive && !user.MustChangePassword
        && (user.ClientAccessMode.Equals("Legacy", StringComparison.OrdinalIgnoreCase) || SelectedClientAccess.IsSelected(user))
        && user.Permissions.Any(permission => permission.Equals("employees.view", StringComparison.OrdinalIgnoreCase)
            || permission.Equals("employees.manage", StringComparison.OrdinalIgnoreCase));

    internal static string? EmployeePayrollInactivityRequestError(int offset, int limit, string? kind) => offset < 0
        ? "Offset must be zero or greater." : limit is < 1 or > 100 ? "Limit must be between 1 and 100."
        : !string.IsNullOrEmpty(kind) && kind is not ("PayrollGap" or "NeverRun") ? "Choose PayrollGap or NeverRun." : null;

    public async Task<EmployeePayrollInactivityPage> EmployeePayrollInactivityAsync(AuthUser user, int offset = 0,
        int limit = 50, int? clientId = null, string? kind = null, CancellationToken token = default)
    {
        if (EmployeePayrollInactivityRequestError(offset, limit, kind) is { } error)
            throw new ArgumentException(error);
        var today = EmployeeEmploymentRules.Today;
        EmployeePayrollInactivityPage Empty() => new(today.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), PayrollInactivityThresholdDays,
            0, 0, 0, offset, limit, []);
        var selected = SelectedClientAccess.IsSelected(user);
        if (!CanSeeEmployeePayrollInactivity(user) || clientId.HasValue && (!SelectedClientAccess.Allows(user, clientId.Value)
            || !selected && user.ClientId.HasValue && user.ClientId != clientId)
            || SelectedClientAccess.IsSelected(user) && user.AssignedClientIds.Count == 0) return Empty();

        await using var db = Connection();
        await db.OpenAsync(token);
        await using var transaction = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, isReadOnly: true, cancellationToken: token);
        // Only directory/identity/date columns are read; salary, bank, profile JSON and calculation amounts stay out of this feed.
        var employees = (await db.QueryAsync<InactivityEmployee>(new CommandDefinition($@"
SELECT e.Id EmployeeId,e.ClientId,c.Name ClientName,e.EmployeeCode,
TRIM(CONCAT_WS(' ',e.FirstName,e.LastName)) EmployeeName,e.FirstName,e.LastName,
COALESCE(w.Name,'') WorkLocation,e.DateOfJoining,e.CreatedAt,e.IsActive,
{EmployeeEmploymentRules.EligibleOn("e", "@Today")} IsEligible,
(SELECT MAX(a.EffectiveFrom) FROM employee_it0000_actions a WHERE a.EmployeeId=e.Id AND a.ClientId=e.ClientId
 AND a.ActionType='Rehire' AND a.Status IN ('Active','Historical') AND a.EffectiveFrom<=@Today) RehireDate,
CASE WHEN p.EmployeeId IS NOT NULL THEN COALESCE(p.PanNumber,'') ELSE
 COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(e.PersonalJson,'$.pan')),'null'),
 NULLIF(JSON_UNQUOTE(JSON_EXTRACT(e.PersonalJson,'$.panNumber')),'null'),'') END Pan,
CASE WHEN p.EmployeeId IS NOT NULL THEN COALESCE(p.AadhaarNumber,'') ELSE
 COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(e.PersonalJson,'$.aadhaar')),'null'),
 NULLIF(JSON_UNQUOTE(JSON_EXTRACT(e.PersonalJson,'$.aadhaarNumber')),'null'),'') END Aadhaar,
CASE WHEN p.EmployeeId IS NOT NULL THEN COALESCE(p.UanNumber,'') ELSE
 COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(e.PersonalJson,'$.uan')),'null'),
 NULLIF(JSON_UNQUOTE(JSON_EXTRACT(e.PersonalJson,'$.uanNumber')),'null'),'') END Uan
FROM employees e JOIN clients c ON c.Id=e.ClientId AND c.IsActive=TRUE
LEFT JOIN worklocations w ON w.Id=e.WorkLocationId AND w.ClientId=e.ClientId
LEFT JOIN employeepersonaldetails p ON p.EmployeeId=e.Id
WHERE (@ClientId IS NULL OR e.ClientId=@ClientId)" + (selected ? " AND e.ClientId IN @Assigned" : ""),
            new { ClientId = clientId ?? (selected ? null : user.ClientId), Assigned = user.AssignedClientIds, Today = today }, transaction, cancellationToken: token))).ToArray();
        // Keep the full directory for identity/conflict checks, but do not read payroll
        // evidence for clients without any employee who could appear in this feed.
        var reviewableEmployees = employees.Where(employee => employee.IsActive && employee.IsEligible
            && !(InactivityDate(employee.DateOfJoining) > today.Date)).ToArray();
        var scope = reviewableEmployees.Select(employee => employee.ClientId).Distinct().ToArray();
        if (scope.Length == 0) return Empty();
        var activity = new Dictionary<int, InactivityPayrollEvidence>();
        var core = await db.QueryAsync<InactivityCorePayroll>(new CommandDefinition(@"
SELECT pe.EmployeeId,r.ClientId,r.PayPeriod,
CAST(JSON_EXTRACT(pe.DetailsJson,'$[*].attendancePolicy.PeriodStart') AS CHAR) PeriodStarts,
CAST(JSON_EXTRACT(pe.DetailsJson,'$[*].attendancePolicy.PeriodEnd') AS CHAR) PeriodEnds
FROM payrunemployees pe JOIN payruns r ON r.Id=pe.PayRunId AND pe.ClientId=r.ClientId
JOIN employees e ON e.Id=pe.EmployeeId AND e.ClientId=r.ClientId
WHERE r.ClientId IN @Clients AND r.RunType='Regular' AND pe.IsSkipped=FALSE
AND r.Status IN ('Draft','Pending Approval','Approved','Partially Paid','Paid')
AND COALESCE(r.ProcessingError,'')=''
AND JSON_TYPE(pe.DetailsJson)='ARRAY'
AND JSON_CONTAINS(pe.DetailsJson,JSON_OBJECT('Id','GROSS_EARNED'))
AND JSON_CONTAINS(pe.DetailsJson,JSON_OBJECT('Id','NET_PAY'));", new { Clients = scope }, transaction, cancellationToken: token));
        foreach (var row in core)
        {
            token.ThrowIfCancellationRequested();
            var end = InactivityPayrollThrough(row.PayPeriod, row.PeriodStarts, row.PeriodEnds);
            if (end.HasValue) AddInactivityEvidence(activity, row.EmployeeId, row.PayPeriod, end.Value);
        }

        // Excel evidence can only advance the latest payroll date. A client whose
        // employees all have recent core payroll in their current employment episode
        // cannot acquire a reminder from Excel, so avoid its historical JSON scan.
        var cutoff = today.Date.AddDays(-PayrollInactivityThresholdDays);
        var excelClients = reviewableEmployees.Where(employee =>
            !activity.TryGetValue(employee.EmployeeId, out var payroll) || payroll.ThroughDate <= cutoff
            || employee.RehireDate is { } rehire && payroll.ThroughDate < rehire.Date)
            .Select(employee => employee.ClientId).Distinct().ToArray();
        if (excelClients.Length > 0)
            await AddInactivityExcelEvidenceAsync(db, transaction, employees, excelClients, activity, token);
        await transaction.RollbackAsync(token);
        var items = new List<EmployeePayrollInactivityItem>();
        foreach (var employee in reviewableEmployees)
        {
            token.ThrowIfCancellationRequested();
            var joined = InactivityDate(employee.DateOfJoining);
            var reference = joined ?? employee.CreatedAt.Date;
            var referenceSource = joined.HasValue ? "JoiningDate" : "CreatedAt";
            if (employee.RehireDate is { } rehire && rehire.Date <= today.Date && (!joined.HasValue || rehire.Date >= joined.Value))
            {
                reference = rehire.Date;
                referenceSource = "RehireDate";
            }
            var payroll = activity.GetValueOrDefault(employee.EmployeeId);
            if (payroll is not null && employee.RehireDate is { } episode && payroll.ThroughDate < episode.Date) payroll = null;
            var itemKind = payroll is null ? "NeverRun" : "PayrollGap";
            if (payroll is not null) { reference = payroll.ThroughDate; referenceSource = "Payroll"; }
            var days = (today.Date - reference.Date).Days;
            if (days < PayrollInactivityThresholdDays) continue;
            items.Add(new(employee.EmployeeId, employee.EmployeeCode, employee.EmployeeName, employee.ClientId, employee.ClientName,
                employee.WorkLocation, itemKind, payroll?.Month, payroll?.ThroughDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                reference.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), referenceSource, days,
                $"/employees/master?clientId={employee.ClientId}&employeeId={employee.EmployeeId}"));
        }
        var ordered = items.OrderByDescending(item => item.DaysWithoutPayroll).ThenBy(item => item.ClientName, StringComparer.OrdinalIgnoreCase)
            .ThenBy(item => item.EmployeeName, StringComparer.OrdinalIgnoreCase).ThenBy(item => item.EmployeeId).ToArray();
        var filtered = ordered.Where(item => string.IsNullOrEmpty(kind) || item.Kind == kind).ToArray();
        return new(today.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), PayrollInactivityThresholdDays, filtered.Length,
            ordered.Count(item => item.Kind == "PayrollGap"), ordered.Count(item => item.Kind == "NeverRun"), offset, limit,
            filtered.Skip(offset).Take(limit).ToArray());
    }

    private static DateTime? InactivityDate(string? value) => DateTime.TryParseExact(value?.Trim(),
        ["yyyy-MM-dd", "dd/MM/yyyy", "dd-MM-yyyy", "d/M/yyyy", "d-M-yyyy"], CultureInfo.InvariantCulture, DateTimeStyles.None, out var date)
        && date.Year >= 1900 ? date.Date : null;

    private static DateTime? InactivityPayrollThrough(string month, string? startsJson = null, string? endsJson = null)
    {
        if (!DateTime.TryParseExact(month + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var start)
            || start.Year is < 1900 or >= 9999) return null;
        var calendarEnd = start.AddMonths(1).AddDays(-1);
        try
        {
            string[] starts = string.IsNullOrWhiteSpace(startsJson) ? [] : JsonSerializer.Deserialize<string[]>(startsJson) ?? [];
            string[] ends = string.IsNullOrWhiteSpace(endsJson) ? [] : JsonSerializer.Deserialize<string[]>(endsJson) ?? [];
            var valid = ends.Select(InactivityDate).Where(end => end.HasValue && end.Value >= start && end.Value <= calendarEnd
                && starts.Select(InactivityDate).Any(begin => begin.HasValue && begin.Value <= end.Value && begin.Value >= start.AddMonths(-1))).ToArray();
            if (valid.Length > 0) return valid.Max();
        }
        catch (JsonException) { }
        return calendarEnd;
    }

    private static void AddInactivityEvidence(Dictionary<int, InactivityPayrollEvidence> activity, int employeeId, string month, DateTime through)
    {
        if (!activity.TryGetValue(employeeId, out var current) || current.ThroughDate < through)
            activity[employeeId] = new(month, through);
    }

    private sealed class InactivityEmployee
    {
        public int EmployeeId { get; set; }
        public int ClientId { get; set; }
        public string ClientName { get; set; } = "";
        public string EmployeeCode { get; set; } = "";
        public string EmployeeName { get; set; } = "";
        public string FirstName { get; set; } = "";
        public string LastName { get; set; } = "";
        public string WorkLocation { get; set; } = "";
        public string DateOfJoining { get; set; } = "";
        public DateTime CreatedAt { get; set; }
        public DateTime? RehireDate { get; set; }
        public bool IsActive { get; set; }
        public bool IsEligible { get; set; }
        public string Pan { get; set; } = "";
        public string Aadhaar { get; set; } = "";
        public string Uan { get; set; } = "";
    }
    private sealed class InactivityCorePayroll
    {
        public int EmployeeId { get; set; }
        public int ClientId { get; set; }
        public string PayPeriod { get; set; } = "";
        public string? PeriodStarts { get; set; }
        public string? PeriodEnds { get; set; }
    }
    private sealed record InactivityPayrollEvidence(string Month, DateTime ThroughDate);
}
