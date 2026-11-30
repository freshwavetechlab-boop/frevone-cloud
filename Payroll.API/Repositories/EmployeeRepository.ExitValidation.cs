using System.Globalization;
using Dapper;
using MySqlConnector;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    private sealed class ExitMonthlyAttendance
    {
        public int EmployeeId { get; set; }
        public string Month { get; set; } = "";
        public decimal? PresentDays { get; set; }
        public decimal PayableDays { get; set; }
        public string SourceType { get; set; } = "";
        public DateTime? CycleStart { get; set; }
        public DateTime? CycleEnd { get; set; }
    }

    private static async Task RequireExitPeriodsSafeAsync(MySqlConnection db, MySqlTransaction tx, int clientId, IReadOnlyDictionary<int, DateTime> inactiveDates)
    {
        if (inactiveDates.Count == 0) return;
        var ids = inactiveDates.Keys.Order().ToArray();
        var first = inactiveDates.Values.Min().ToString("yyyy-MM", CultureInfo.InvariantCulture);
        var payroll = (await db.QueryAsync<EmployeeExitPayrollProof.PayrollRow>("""
SELECT pr.Id PayRunId,pr.ClientId,pe.EmployeeId,pr.PayPeriod,pr.RunType,pr.Status,pe.PaymentStatus,pe.IsSkipped,pe.DetailsJson
FROM payrunemployees pe JOIN payruns pr ON pr.Id=pe.PayRunId
WHERE pr.ClientId=@ClientId AND pe.EmployeeId IN @Ids AND pe.IsSkipped=FALSE AND pr.PayPeriod>=@Month
AND pr.Status IN ('Draft','Queued','Processing','Pending Approval','Approved','Partially Paid','Paid')
ORDER BY pe.EmployeeId,pr.PayPeriod,pr.Id
""", new { ClientId = clientId, Ids = ids, Month = first }, tx)).ToArray();
        var payrollByPeriod = payroll.ToLookup(row => (row.EmployeeId, row.PayPeriod));
        foreach (var row in payroll)
            if (EmployeeExitPayrollProof.PayrollOverlapsExit(row, DateOnly.FromDateTime(inactiveDates[row.EmployeeId])))
                throw new InvalidOperationException($"Employee #{row.EmployeeId} has payroll #{row.PayRunId} covering or after the proposed last working date. Review that run; saved reports were not rewritten. A legacy run without saved cycle dates still requires review.");

        foreach (var dateGroup in inactiveDates.GroupBy(pair => pair.Value))
            if (await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM employee_daily_attendance WHERE client_id=@ClientId AND employee_id IN @Ids AND attendance_date>=@InactiveFrom AND payable_value>0",
                new { ClientId = clientId, Ids = dateGroup.Select(pair => pair.Key).ToArray(), InactiveFrom = dateGroup.Key }, tx) > 0)
                throw new InvalidOperationException("Selected employees have payable dated attendance after the proposed last working date. Review that attendance first; historical records were not deleted.");

        var range = EmployeeEmploymentRules.PolicyCycleSql("e", "a.attendance_month");
        var monthly = await db.QueryAsync<ExitMonthlyAttendance>(@"SELECT a.employee_id EmployeeId,a.attendance_month Month,a.present_days PresentDays,a.payable_days PayableDays,a.source_type SourceType,"
            + range.Start + " CycleStart," + range.End + @" CycleEnd
FROM employee_monthly_attendance a JOIN employees e ON e.Id=a.employee_id AND e.ClientId=a.client_id
WHERE a.client_id=@ClientId AND a.employee_id IN @Ids AND a.attendance_month>=@Month AND (a.payable_days>0 OR a.present_days>0)",
            new { ClientId = clientId, Ids = ids, Month = first }, tx);
        foreach (var row in monthly)
        {
            var frozen = payrollByPeriod[(row.EmployeeId, row.Month)]
                .Select(run => EmployeeExitPayrollProof.TryReadRange(run.DetailsJson, run.PayPeriod, out var saved) ? saved : null).Where(saved => saved is not null).Distinct().ToArray();
            EmployeeExitPayrollProof.Range? cycle = null;
            if (row.SourceType.Equals("ManualLocation", StringComparison.OrdinalIgnoreCase) && EmployeeExitPayrollProof.ValidMonth(row.Month))
            {
                // This grid owns explicit dates of the calendar month, not an
                // undated policy-cycle aggregate, even when a policy differs.
                var month = DateOnly.ParseExact(row.Month + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture);
                cycle = new(month, month.AddMonths(1).AddDays(-1));
            }
            else if (frozen.Length == 1) cycle = frozen[0];
            else if (frozen.Length == 0 && row.CycleStart is DateTime start && row.CycleEnd is DateTime end)
                cycle = new(DateOnly.FromDateTime(start), DateOnly.FromDateTime(end));
            if (EmployeeExitPayrollProof.MonthlyAttendanceOverlapsExit(cycle, row.PresentDays, row.PayableDays, DateOnly.FromDateTime(inactiveDates[row.EmployeeId])))
                throw new InvalidOperationException($"Employee #{row.EmployeeId} has monthly attendance exceeding the employment dates in its {row.Month} cycle, or its cycle is ambiguous. Review attendance first; historical records were not deleted.");
        }
    }
}
