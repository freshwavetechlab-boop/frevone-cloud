using Payroll.API.Models;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Payroll.API.Services;

internal sealed record ManualLocationCalendarSchedule(int EmployeeId, int WorkLocationId, string WorkWeek, string? ConfigJson);

/// <summary>Read-only policy defaults for the location calendar, using the existing dated workweek rules.</summary>
internal static class ManualLocationPolicyCalendar
{
    // Include all configured holiday locations even when an employee's home
    // location has no holiday there; a saved split may own that other location.
    internal static string HolidayVersion(IReadOnlyCollection<Holiday> holidays) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(
        JsonSerializer.Serialize(holidays.OrderBy(day => day.Id).Select(day => new
        { day.Id, day.StartDate, day.EndDate, day.AllLocations, Locations = day.WorkLocationIds.Order().ToArray() }))))).ToLowerInvariant();

    internal static List<ManualLocationAttendancePolicyDay> HolidayOptions(IEnumerable<WeeklyOffAttendanceDay> recorded,
        IEnumerable<ManualLocationCalendarSchedule> schedules, IReadOnlyCollection<Holiday> holidays, DateTime from, DateTime to)
    {
        var recordedDates = recorded.Select(day => (day.EmployeeId, day.Date.Date)).ToHashSet();
        var result = new List<ManualLocationAttendancePolicyDay>();
        foreach (var date in Enumerable.Range(0, (to.Date - from.Date).Days + 1).Select(offset => from.Date.AddDays(offset)))
        {
            var matches = holidays.Where(day => day.StartDate.Date <= date && day.EndDate.Date >= date).ToArray();
            if (matches.Length == 0) continue;
            var global = matches.Any(day => day.AllLocations || day.WorkLocationIds.Count == 0);
            var locations = matches.SelectMany(day => day.WorkLocationIds).Where(id => id > 0).Distinct().Order().ToList();
            if (!global && locations.Count == 0) continue;
            foreach (var schedule in schedules)
                if (!recordedDates.Contains((schedule.EmployeeId, date))) result.Add(new()
                {
                    EmployeeId = schedule.EmployeeId, Day = date.Day, Status = "H", Payable = 1,
                    Reason = "Holiday: configured location calendar", HolidayWorkLocationIds = global ? null : locations.ToList()
                });
        }
        return result;
    }

    internal static List<WeeklyOffAttendanceDay> Seed(IEnumerable<WeeklyOffAttendanceDay> recorded,
        IEnumerable<ManualLocationCalendarSchedule> schedules, IReadOnlyList<WeeklyOffRuleVersion> versions,
        IReadOnlyCollection<Holiday> holidays, DateTime from, DateTime to, IReadOnlyCollection<ManualLocationAttendanceRow> rows)
    {
        var result = recorded.GroupBy(day => (day.EmployeeId, day.Date.Date)).ToDictionary(group => group.Key, group => group.Last());
        var parts = rows.GroupBy(row => row.EmployeeId).ToDictionary(group => group.Key, group => group.ToArray());
        var calendars = new Dictionary<(string WorkWeek, string Config), AttendanceWorkWeek>();
        foreach (var schedule in schedules)
        for (var date = from.Date; date <= to.Date; date = date.AddDays(1))
        {
            var key = (schedule.EmployeeId, date);
            if (result.ContainsKey(key)) continue; // Saved attendance/approved leave is authoritative.
            var eligible = parts.GetValueOrDefault(schedule.EmployeeId, []).Where(row => row.ApplicableDays is null || row.ApplicableDays.Contains(date.Day)).ToArray();
            var owners = eligible.Where(row => Owns(row.Days.GetValueOrDefault(date.Day))).ToArray();
            var pending = eligible.Where(row => ManualLocationAttendance.Normalize(row.Days.GetValueOrDefault(date.Day)) == "").ToArray();
            var locations = owners.Length > 0 ? owners.Select(row => row.WorkLocationId).Distinct().ToArray()
                : [pending.Length == 1 ? pending[0].WorkLocationId : schedule.WorkLocationId];
            var holiday = holidays.Any(day => day.StartDate.Date <= date && day.EndDate.Date >= date
                && (day.AllLocations || day.WorkLocationIds.Count == 0 || locations.Any(location => location > 0 && day.WorkLocationIds.Contains(location))));
            if (holiday) { result[key] = new(schedule.EmployeeId, date, "H", 1); continue; }
            var version = WeeklyOffPayableResolver.ResolveVersion(versions, date);
            var config = version is not null && version.WorkWeekConfigs.TryGetValue(schedule.WorkWeek, out var frozen) ? frozen : schedule.ConfigJson;
            var calendarKey = (schedule.WorkWeek, config ?? "");
            if (!calendars.TryGetValue(calendarKey, out var calendar)) calendars[calendarKey] = calendar = new(schedule.WorkWeek, config);
            if (calendar.IsConfigured && !calendar.IsWorking(date)) result[key] = new(schedule.EmployeeId, date, "WO", 1);
            // A working or unknown-calendar date remains missing, never automatic Present/Absent.
        }
        return result.Values.OrderBy(day => day.EmployeeId).ThenBy(day => day.Date).ToList();
    }

    internal static void Apply(IReadOnlyCollection<ManualLocationAttendanceRow> rows,
        IEnumerable<WeeklyOffAttendanceDay> policyDays, bool rejectAmbiguousOwnership)
    {
        var employees = rows.GroupBy(row => row.EmployeeId).ToDictionary(group => group.Key, group => group.ToArray());
        foreach (var day in policyDays)
        {
            if (!employees.TryGetValue(day.EmployeeId, out var parts)) continue;
            var eligible = parts.Where(row => row.ApplicableDays is null || row.ApplicableDays.Contains(day.Date.Day)).ToArray();
            var owners = eligible.Where(row => Owns(row.Days.GetValueOrDefault(day.Date.Day))).ToArray();
            if (owners.Length > 1)
            {
                if (rejectAmbiguousOwnership) throw new InvalidOperationException($"Employee {day.EmployeeId}, {day.Date:yyyy-MM-dd}: {day.Status} is a policy-calendar date with more than one location. Use Move dates here to choose its location first.");
                continue;
            }
            var pending = eligible.Where(row => ManualLocationAttendance.Normalize(row.Days.GetValueOrDefault(day.Date.Day)) == "").ToArray();
            var target = owners.SingleOrDefault() ?? (pending.Length == 1 ? pending[0] : null);
            if (target is null) continue; // All N/A or several unallocated rows need a location decision.
            foreach (var part in eligible) part.Days[day.Date.Day] = ReferenceEquals(part, target) ? day.Status : "N/A";
        }
    }

    private static bool Owns(string? status) => ManualLocationAttendance.Normalize(status) is not ("" or "N/A");
}
