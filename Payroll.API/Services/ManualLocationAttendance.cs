using System.Data;
using System.Globalization;
using System.Text.Json;
using System.Security.Cryptography;
using System.Text;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Services;

public static class ManualLocationAttendance
{
    public static string ModuleCode(string month) => "manual_location_attendance:" + month;
    private static readonly JsonSerializerOptions JsonOptions = new() { PropertyNameCaseInsensitive = true };
    public static int CalendarDays(string month) => DateTime.TryParseExact(month + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture,
        DateTimeStyles.None, out var start) ? DateTime.DaysInMonth(start.Year, start.Month) : throw new InvalidOperationException("Select a valid payroll month.");

    public static async Task<ManualLocationAttendanceDocument> ReadAsync(MySqlConnection db, IDbTransaction? tx, int clientId, string month)
    {
        CalendarDays(month);
        var stored = await ClientModuleSettings.ReadAsync(db, tx, clientId, ModuleCode(month));
        if (stored is null) return new() { ClientId = clientId, Month = month };
        var document = JsonSerializer.Deserialize<ManualLocationAttendanceDocument>(stored.Json, JsonOptions)
            ?? throw new InvalidOperationException("The saved manual location attendance could not be read.");
        if (document.ClientId != clientId || document.Month != month || document.Version != 1 || document.Origin != "ManualLocationGrid")
            throw new InvalidOperationException("The saved manual location attendance has a different scope or version.");
        return document;
    }

    public static string Normalize(string? value) => (value ?? "").Trim().ToUpperInvariant() switch
    {
        "1" => "P", "0" => "A", "0.5" => "HD", "NA" => "N/A", "PENDING" => "", var other => other
    };
    public static (decimal Present, decimal Payable) Units(string? status) => Normalize(status) switch
    {
        "P" => (1m, 1m), "HD" => (.5m, .5m), _ => (0m, 0m)
    };

    public static (decimal Present, decimal Payable) Units(ManualLocationAttendanceRow row, int day) =>
        row.ResolvedDays.TryGetValue(day, out var policy) && Normalize(policy.Status) == Normalize(row.Days.GetValueOrDefault(day)) && PolicyApplies(policy, row.WorkLocationId)
            ? (policy.Present, policy.Payable) : Units(row.Days.GetValueOrDefault(day));

    internal static bool PolicyApplies(ManualLocationAttendancePolicyDay policy, int workLocationId) => Normalize(policy.Status) != "H"
        || policy.HolidayWorkLocationIds is null || policy.HolidayWorkLocationIds.Count > 0
        && policy.HolidayWorkLocationIds.All(id => id > 0) && policy.HolidayWorkLocationIds.Distinct().Count() == policy.HolidayWorkLocationIds.Count
        && policy.HolidayWorkLocationIds.Contains(workLocationId);

    public static async Task<List<ManualLocationAttendancePolicyDay>> ResolvePolicyUnitsAsync(MySqlConnection db, IDbTransaction? tx,
        int clientId, string month, IReadOnlyCollection<ManualLocationAttendanceRow> rows, int[]? employeeIds = null, bool rejectAmbiguousOwnership = true)
    {
        var start = DateTime.ParseExact(month + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture);
        foreach (var row in rows) row.ResolvedDays = [];
        var resolved = await WeeklyOffAttendanceService.ResolveManualLocationsAsync(db, tx, clientId,
            employeeIds ?? rows.Select(row => row.EmployeeId).Distinct().ToArray(), start, start.AddMonths(1).AddDays(-1), rows, rejectAmbiguousOwnership);
        var days = resolved.Days.Where(day => day.Status != "Present" && day.Status != "A" && day.Status != "Absent")
            .Select(day => new ManualLocationAttendancePolicyDay { EmployeeId = day.EmployeeId, Day = day.Date.Day,
                Status = Normalize(day.Status), Present = 0, Payable = day.PayableValue, Pending = day.Pending,
                Reason = day.Reason, RuleVersionId = day.RuleVersionId }).ToList();
        var optionMap = resolved.CalendarOptions.ToDictionary(day => (day.EmployeeId, day.Day, day.Status));
        foreach (var day in days)
            if (day.Status == "H" && optionMap.TryGetValue((day.EmployeeId, day.Day, day.Status), out var option)) day.HolidayWorkLocationIds = option.HolidayWorkLocationIds;
        var keys = days.Select(day => (day.EmployeeId, day.Day, day.Status)).ToHashSet();
        days.AddRange(resolved.CalendarOptions.Where(day => keys.Add((day.EmployeeId, day.Day, day.Status))));
        var byEmployee = days.ToLookup(day => day.EmployeeId);
        foreach (var row in rows)
        foreach (var day in byEmployee[row.EmployeeId].Where(day => Normalize(row.Days.GetValueOrDefault(day.Day)) == day.Status && PolicyApplies(day, row.WorkLocationId)))
            row.ResolvedDays[day.Day] = day;
        return days;
    }

    public static async Task<ManualLocationAttendanceDocument> ReadForPayrollAsync(MySqlConnection db, IDbTransaction? tx, int clientId, string month, IReadOnlyCollection<int>? employeeIds = null)
    {
        var document = await ReadAsync(db, tx, clientId, month);
        SelectPayrollEmployees(document, employeeIds);
        if (document.Rows.Count > 0)
        {
            var current = await PolicyVersionsAsync(db, tx, clientId, month, document.Rows.Select(row => row.EmployeeId).Distinct().ToArray());
            RequireCurrentPolicy(document, current);
            await ResolvePolicyUnitsAsync(db, tx, clientId, month, document.Rows);
        }
        return document;
    }

    public static void SelectPayrollEmployees(ManualLocationAttendanceDocument document, IReadOnlyCollection<int>? employeeIds)
    {
        if (employeeIds is null) return;
        var selected = employeeIds.ToHashSet();
        document.Rows.RemoveAll(row => row is null || !selected.Contains(row.EmployeeId));
    }

    public static void RequireCurrentPolicy(ManualLocationAttendanceDocument document, IReadOnlyDictionary<int, string> current)
    {
        if (document.Rows.Select(row => row.EmployeeId).Distinct().Any(id => !current.TryGetValue(id, out var version)
            || document.EmployeePolicyVersions.GetValueOrDefault(id) != version))
            throw new InvalidOperationException("Saved daily attendance, employment dates or weekly-off policy changed for a selected employee. Review and save their location day grid again before payroll.");
    }

    public static async Task<string> PolicyVersionAsync(MySqlConnection db, IDbTransaction? tx, int clientId, string month, int[] employeeIds)
        => PolicyVersion(await PolicyVersionsAsync(db, tx, clientId, month, employeeIds));

    public static string PolicyVersion(IReadOnlyDictionary<int, string> versions) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(versions.OrderBy(row => row.Key).ToArray())))).ToLowerInvariant();

    public static string ReviewHash(int clientId, string month, long revision, IReadOnlyCollection<ManualLocationAttendanceRow> rows)
    {
        var days = CalendarDays(month);
        var json = JsonSerializer.Serialize(new { ClientId = clientId, Month = month, Revision = revision,
            Rows = rows.OrderBy(row => row.EmployeeId).ThenBy(row => row.WorkLocationId).Select(row => new
            {
                row.EmployeeId, row.WorkLocationId, row.PayrollDivisor, ApplicableDays = row.ApplicableDays?.Order().ToArray(),
                Days = Enumerable.Range(1, days).Select(day => new { Day = day, Status = Normalize(row.Days.GetValueOrDefault(day)),
                    Units(row, day).Present, Units(row, day).Payable, Pending = row.ResolvedDays.GetValueOrDefault(day)?.Pending ?? false,
                    RuleVersionId = row.ResolvedDays.GetValueOrDefault(day)?.RuleVersionId,
                    HolidayWorkLocationIds = row.ResolvedDays.GetValueOrDefault(day)?.HolidayWorkLocationIds?.Order().ToArray() }).ToArray()
            }).ToArray() });
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(json))).ToLowerInvariant();
    }

    public static async Task<Dictionary<int, string>> PolicyVersionsAsync(MySqlConnection db, IDbTransaction? tx, int clientId, string month, int[] employeeIds)
    {
        var start = DateTime.ParseExact(month + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture);
        var policy = await WeeklyOffAttendanceService.ResolveManualLocationsAsync(db, tx, clientId, employeeIds, start, start.AddMonths(1).AddDays(-1), []);
        var applicable = await ApplicableDaysAsync(db, tx, clientId, month, employeeIds);
        var days = policy.Days.ToLookup(row => row.EmployeeId);
        var versions = policy.Versions.Where(row => row.EffectiveFrom.Date <= start.AddMonths(1).AddDays(-1)).OrderBy(row => row.VersionNumber).ToArray();
        return employeeIds.Distinct().ToDictionary(id => id, id =>
        {
            var json = JsonSerializer.Serialize(new { Days = days[id].OrderBy(row => row.Date).ToArray(), Versions = versions,
                policy.CalendarVersion, Employment = applicable.GetValueOrDefault(id, []) });
            return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(json))).ToLowerInvariant();
        });
    }

    public static async Task<Dictionary<int, List<int>>> ApplicableDaysAsync(MySqlConnection db, IDbTransaction? tx, int clientId, string month, int[] employeeIds)
    {
        var result = employeeIds.Distinct().ToDictionary(id => id, _ => new List<int>());
        if (result.Count == 0) return result;
        var start = DateTime.ParseExact(month + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture);
        var dates = Enumerable.Range(0, CalendarDays(month)).Select(day => start.AddDays(day).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)).ToArray();
        var rows = await db.QueryAsync<EmploymentDate>(@"SELECT e.Id EmployeeId,COALESCE(e.DateOfJoining,'') JoiningDate,calendar.AttendanceDate
FROM employees e CROSS JOIN JSON_TABLE(@Dates,'$[*]' COLUMNS(AttendanceDate DATE PATH '$')) calendar
WHERE e.ClientId=@ClientId AND e.Id IN @Ids AND " + EmployeeEmploymentRules.EligibleOn("e", "calendar.AttendanceDate", true),
            new { ClientId = clientId, Ids = result.Keys.ToArray(), Dates = JsonSerializer.Serialize(dates) }, tx);
        foreach (var row in rows)
        {
            if (DateTime.TryParseExact(row.JoiningDate.Length >= 10 ? row.JoiningDate[..10] : row.JoiningDate, "yyyy-MM-dd", CultureInfo.InvariantCulture,
                DateTimeStyles.None, out var joined) && row.AttendanceDate.Date < joined.Date) continue;
            result[row.EmployeeId].Add(row.AttendanceDate.Day);
        }
        foreach (var days in result.Values) days.Sort();
        return result;
    }
    private sealed class EmploymentDate
    {
        public int EmployeeId { get; set; }
        public string JoiningDate { get; set; } = "";
        public DateTime AttendanceDate { get; set; }
    }

    // Preview and Save both receive the complete, reviewed set of location
    // rows for each submitted employee. Import files may be partial, but the
    // importer merges them before this persistence boundary so omitted file
    // locations are not interpreted as a request to remove saved attendance.
    internal static void ReplaceReviewedEmployeeRows(ManualLocationAttendanceDocument document,
        IReadOnlyCollection<ManualLocationAttendanceRow> rows)
    {
        if (rows.Count == 0 || rows.Any(row => row is null || row.EmployeeId <= 0 || row.WorkLocationId <= 0)
            || rows.Select(row => (row.EmployeeId, row.WorkLocationId)).Distinct().Count() != rows.Count)
            throw new InvalidOperationException("Review each employee/location row once before saving attendance.");
        var employeeIds = rows.Select(row => row.EmployeeId).ToHashSet();
        document.Rows.RemoveAll(row => employeeIds.Contains(row.EmployeeId));
        document.Rows.AddRange(rows);
    }

    public static List<ManualLocationAttendanceTotal> Validate(string month, IReadOnlyCollection<ManualLocationAttendanceRow> rows,
        IReadOnlyDictionary<int, string>? employeeLabels = null, IReadOnlyDictionary<int, string>? locationLabels = null)
    {
        var days = CalendarDays(month);
        if (rows.Count is < 1 or > 10000 || rows.Any(row => row is null || row.EmployeeId <= 0 || row.WorkLocationId <= 0 || row.Days is null)
            || rows.Select(row => (row.EmployeeId, row.WorkLocationId)).Distinct().Count() != rows.Count)
            throw new InvalidOperationException("Use one location row per employee and location. Employee, location and day values are required.");
        foreach (var row in rows)
        {
            if (row.PayrollDivisor is < 1 or > 31 || row.Days.Keys.Any(day => day < 1 || day > days))
                throw new InvalidOperationException("Enter one whole monthly divisor from 1 to 31; dates must belong to the selected month.");
            foreach (var key in row.Days.Keys.ToArray())
            {
                var value = Normalize(row.Days[key]);
                if (value is not ("" or "P" or "A" or "HD" or "N/A") && (!row.ResolvedDays.TryGetValue(key, out var policy)
                    || policy.EmployeeId != row.EmployeeId || policy.Day != key || Normalize(policy.Status) != value || !PolicyApplies(policy, row.WorkLocationId) || policy.Present < 0 || policy.Payable < 0 || policy.Present > 1 || policy.Payable > 1))
                    throw new InvalidOperationException($"Employee {row.EmployeeId}, day {key}: use P/1, A/0, HD/0.5, N/A or blank (Pending). Leave/holiday/weekly-off codes require the policy-aware daily attendance screen.");
                row.Days[key] = value;
            }
        }
        var totals = new List<ManualLocationAttendanceTotal>();
        foreach (var employee in rows.GroupBy(row => row.EmployeeId))
        {
            var employeeLabel = employeeLabels?.GetValueOrDefault(employee.Key) ?? $"Employee {employee.Key}";
            if (employee.Select(row => row.PayrollDivisor).Distinct().Count() != 1)
                throw new InvalidOperationException($"{employeeLabel}: all location rows must use the same monthly divisor.");
            var applicable = (employee.First().ApplicableDays ?? Enumerable.Range(1, days).ToList()).ToHashSet();
            if (applicable.Any(day => day < 1 || day > days) || employee.Any(row => !(row.ApplicableDays ?? Enumerable.Range(1, days).ToList()).ToHashSet().SetEquals(applicable)))
                throw new InvalidOperationException($"Employee {employee.Key}: employment date coverage changed. Refresh the location grid.");
            decimal present = 0, payable = 0;
            var complete = true;
            for (var day = 1; day <= days; day++)
            {
                var states = employee.Select(row => row.Days.GetValueOrDefault(day, "")).ToList();
                if (states.Any(value => value == "") || employee.Any(row => row.ResolvedDays.GetValueOrDefault(day)?.Pending == true)) complete = false;
                var parts = states.Where(value => value is not ("N/A" or "")).ToList();
                if (!applicable.Contains(day) && parts.Count > 0)
                    throw new InvalidOperationException($"Employee {employee.Key}, day {day}: outside employment dates. Use N/A at every location.");
                if (applicable.Contains(day) && parts.Count == 0) complete = false;
                // Two half-days are allowed. A full-day/absence cannot silently coexist with another location's day.
                if (parts.Count > 1 && (parts.Count != 2 || parts.Any(value => value != "HD")))
                {
                    var conflictingLocations = employee.Where(row => row.Days.GetValueOrDefault(day, "") is not ("N/A" or ""))
                        .Select(row => locationLabels?.GetValueOrDefault(row.WorkLocationId) ?? $"Location {row.WorkLocationId}");
                    throw new InvalidOperationException($"{employeeLabel}, {month}-{day:00}: overlapping location attendance at {string.Join(" / ", conflictingLocations)}. Keep one location or two half-days; mark the other rows N/A.");
                }
                present += employee.Sum(row => Units(row, day).Present);
                payable += employee.Sum(row => Units(row, day).Payable);
            }
            var divisor = employee.First().PayrollDivisor;
            if (present > divisor || payable > divisor)
                throw new InvalidOperationException($"Employee {employee.Key}: combined location days exceed the monthly divisor {divisor}.");
            totals.Add(new(employee.Key, divisor, present, payable, complete));
        }
        return totals;
    }
}
