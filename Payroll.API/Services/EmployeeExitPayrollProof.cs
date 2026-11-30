using System.Globalization;
using System.Text.Json;
using Payroll.API.Models;

namespace Payroll.API.Services;

// Employment dates follow the period that was actually paid. A month label,
// payment date or today's mutable policy is not a frozen attendance cycle.
internal static class EmployeeExitPayrollProof
{
    internal sealed record Range(DateOnly Start, DateOnly End);
    internal sealed class PayrollRow
    {
        public int PayRunId { get; set; }
        public int ClientId { get; set; }
        public int EmployeeId { get; set; }
        public string PayPeriod { get; set; } = "";
        public string RunType { get; set; } = "";
        public string Status { get; set; } = "";
        public string PaymentStatus { get; set; } = "";
        public bool IsSkipped { get; set; }
        public string DetailsJson { get; set; } = "[]";
    }
    private static readonly JsonSerializerOptions Json = new() { PropertyNameCaseInsensitive = true };

    internal static bool ValidMonth(string? month) => DateOnly.TryParseExact(month + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture,
        DateTimeStyles.None, out var date) && date.Year is >= 1900 and < 9999;

    internal static bool TryReadRange(string? detailsJson, string month, out Range? range)
    {
        range = null;
        if (!ValidMonth(month) || string.IsNullOrWhiteSpace(detailsJson) || detailsJson.Length > 5_000_000) return false;
        try
        {
            Range? found = null;
            using var document = JsonDocument.Parse(detailsJson);
            if (document.RootElement.ValueKind != JsonValueKind.Array) return false;
            foreach (var line in document.RootElement.EnumerateArray())
            {
                if (line.ValueKind != JsonValueKind.Object) return false;
                var fields = line.EnumerateObject().Where(property => property.Name.Equals("attendancePolicy", StringComparison.OrdinalIgnoreCase)).ToArray();
                if (fields.Length > 1) return false;
                if (fields.Length == 0) continue;
                if (fields[0].Value.ValueKind != JsonValueKind.Object) return false;
                var snapshot = JsonSerializer.Deserialize<PayrollAttendanceSnapshot>(fields[0].Value.GetRawText(), Json);
                if (snapshot is null || snapshot.SchemaVersion != 1 || snapshot.PeriodStart.Year < 1900 || snapshot.PeriodEnd.Year >= 9999
                    || snapshot.PeriodEnd.DayNumber - snapshot.PeriodStart.DayNumber is < 0 or > 30
                    || snapshot.PeriodEnd.ToString("yyyy-MM", CultureInfo.InvariantCulture) != month || snapshot.Days is null || snapshot.Versions is null
                    || snapshot.Days.Count > 31 || snapshot.Days.Any(day => day is null || day.Date < snapshot.PeriodStart || day.Date > snapshot.PeriodEnd)
                    || snapshot.Days.Select(day => day.Date).Distinct().Count() != snapshot.Days.Count) return false;
                var current = new Range(snapshot.PeriodStart, snapshot.PeriodEnd);
                if (found is not null && found != current) return false;
                found = current;
            }
            range = found;
            return found is not null;
        }
        catch (JsonException) { range = null; return false; }
    }

    internal static EmployeeResignationDefault Default(int clientId, int employeeId, string code, string name, IEnumerable<PayrollRow> payroll)
    {
        var rows = payroll.Where(row => row.ClientId == clientId && row.EmployeeId == employeeId && !row.IsSkipped
            && row.RunType == "Regular" && row.PaymentStatus == "Paid").ToArray();
        EmployeeResignationDefault Manual(string? month, int? runId, string reason) => new(employeeId, code, name, month, null)
        { DefaultSource = "ManualReview", ReviewMessage = reason, PaidPayRunId = runId };
        if (rows.Length == 0) return Manual(null, null, "No confirmed paid regular payroll cycle is available. Enter the reviewed last working date.");
        if (rows.Any(row => !ValidMonth(row.PayPeriod))) return Manual(null, null, "A paid payroll period is invalid. Review its saved record and enter the last working date manually.");
        var month = rows.Max(row => row.PayPeriod)!;
        var latest = rows.Where(row => row.PayPeriod == month).OrderByDescending(row => row.PayRunId).ToArray();
        Range? accepted = null;
        foreach (var row in latest)
        {
            if (row.Status is not ("Paid" or "Partially Paid") || !TryReadRange(row.DetailsJson, month, out var cycle) || accepted is not null && accepted != cycle)
                return Manual(month, latest[0].PayRunId, "The latest paid payroll has no unambiguous saved attendance cycle. Review its dates; the current policy and calendar month-end were not substituted.");
            accepted = cycle;
        }
        return new(employeeId, code, name, month, accepted!.End.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture))
        {
            DefaultSource = "PaidPolicyCycle", PaidPayRunId = latest[0].PayRunId,
            CycleStart = accepted.Start.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), CycleEnd = accepted.End.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            ReviewMessage = "Suggested from the saved paid payroll cycle. Review and edit this if the employee worked beyond that cycle."
        };
    }

    internal static bool PayrollOverlapsExit(PayrollRow row, DateOnly inactiveFrom)
    {
        if (row.IsSkipped) return false;
        if (TryReadRange(row.DetailsJson, row.PayPeriod, out var range)) return range!.End >= inactiveFrom;
        // Old payroll without a saved dated policy cannot certify a partial
        // month. Keep that month blocked for explicit review instead of guessing.
        return !ValidMonth(row.PayPeriod) || string.CompareOrdinal(row.PayPeriod, inactiveFrom.ToString("yyyy-MM", CultureInfo.InvariantCulture)) >= 0;
    }

    internal static bool MonthlyAttendanceOverlapsExit(Range? cycle, decimal? present, decimal payable, DateOnly inactiveFrom)
    {
        var units = Math.Max(present ?? 0, payable);
        if (units <= 0) return false;
        if (cycle is null || cycle.End < cycle.Start || cycle.End.DayNumber - cycle.Start.DayNumber > 30) return true;
        if (cycle.End < inactiveFrom) return false;
        if (cycle.Start >= inactiveFrom) return true;
        // Exact positive dated records are checked separately. With totals only,
        // preserve the existing bound without inventing dates for those units.
        return units > inactiveFrom.DayNumber - cycle.Start.DayNumber;
    }
}
