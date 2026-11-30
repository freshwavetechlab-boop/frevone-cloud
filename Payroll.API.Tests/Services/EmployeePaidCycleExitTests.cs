using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public class EmployeePaidCycleExitTests
{
    private static string Snapshot(string start = "2026-09-25", string end = "2026-10-24", int version = 1) => JsonSerializer.Serialize(new[] { new { Id = "GROSS_EARNED", attendancePolicy = new
    { SchemaVersion = version, PeriodStart = start, PeriodEnd = end, Source = "Saved dated payroll", Versions = Array.Empty<object>(), Days = Array.Empty<object>() } } });
    private static EmployeeExitPayrollProof.PayrollRow Paid(int run = 50, string month = "2026-10", string? details = null) => new()
    { PayRunId = run, ClientId = 7, EmployeeId = 11, PayPeriod = month, RunType = "Regular", Status = "Paid", PaymentStatus = "Paid", DetailsJson = details ?? Snapshot() };
    private static EmployeeResignationDefault Default(params EmployeeExitPayrollProof.PayrollRow[] rows) => EmployeeExitPayrollProof.Default(7, 11, "SYN-011", "Synthetic employee", rows);

    [Fact]
    public void PaidPolicyCycleSuggestsTheSaved24thRatherThanPaymentDateOrCalendarMonthEnd()
    {
        var result = Default(Paid());
        Assert.Equal("2026-10-24", result.LastWorkingDate); Assert.Equal("2026-09-25", result.CycleStart); Assert.Equal("2026-10-24", result.CycleEnd);
        Assert.Equal("2026-10", result.LastPayrollMonth); Assert.Equal(50, result.PaidPayRunId); Assert.Equal("PaidPolicyCycle", result.DefaultSource);
    }

    [Theory]
    [InlineData("Draft")][InlineData("Queued")][InlineData("Processing")][InlineData("Pending Approval")][InlineData("Approved")]
    public void AnUnpaidDraftOrApprovedPayrollCannotSupplyTheExitDate(string status)
    {
        var row = Paid(); row.Status = status; row.PaymentStatus = "Pending";
        var result = Default(row); Assert.Null(result.LastWorkingDate); Assert.Null(result.LastPayrollMonth); Assert.Equal("ManualReview", result.DefaultSource);
    }

    [Fact]
    public void TheEmployeesOwnPaidStatusMattersInAPartiallyPaidRun()
    {
        var row = Paid(); row.Status = "Partially Paid";
        Assert.Equal("2026-10-24", Default(row).LastWorkingDate);
        row.PaymentStatus = "Pending"; Assert.Null(Default(row).LastWorkingDate);
    }

    [Fact]
    public void ForeignEmployeesClientsSkippedRowsAndOffCycleBonusesCannotChooseADate()
    {
        var foreign = Paid(); foreign.ClientId = 8;
        var other = Paid(); other.EmployeeId = 12;
        var skipped = Paid(); skipped.IsSkipped = true;
        var bonus = Paid(); bonus.RunType = "Off Cycle";
        Assert.Null(Default(foreign, other, skipped, bonus).LastWorkingDate);
    }

    [Fact]
    public void LatestPaidPeriodWithoutProofDoesNotFallBackToAnOlderKnownCycle()
    {
        var older = Paid(40, "2026-09", Snapshot("2026-08-25", "2026-09-24"));
        var result = Default(older, Paid(details: "[]"));
        Assert.Null(result.LastWorkingDate); Assert.Equal("2026-10", result.LastPayrollMonth); Assert.Contains("unambiguous", result.ReviewMessage);
        Assert.Equal("ManualReview", result.DefaultSource);
    }

    [Fact]
    public void ConflictingLatestPaidCycleRangesRequireManualReviewButIdenticalProofsAreConsistent()
    {
        Assert.Null(Default(Paid(), Paid(51, details: Snapshot("2026-10-01", "2026-10-31"))).LastWorkingDate);
        Assert.Equal("2026-10-24", Default(Paid(), Paid(51)).LastWorkingDate);
        var inconsistent = Paid(); inconsistent.Status = "Failed";
        Assert.Null(Default(inconsistent).LastWorkingDate);
    }

    [Theory]
    [InlineData("2028-02-01", "2028-02-29", "2028-02")]
    [InlineData("2026-12-25", "2027-01-24", "2027-01")]
    [InlineData("2026-10-01", "2026-10-31", "2026-10")]
    public void FrozenCycleDatesPreserveLeapYearCalendarAndYearCrossing(string start, string end, string month)
    {
        Assert.True(EmployeeExitPayrollProof.TryReadRange(Snapshot(start, end), month, out var range));
        Assert.Equal(DateOnly.Parse(end), range!.End); Assert.Equal(end, Default(Paid(month: month, details: Snapshot(start, end))).LastWorkingDate);
    }

    [Theory]
    [InlineData("not-json")][InlineData("{}")][InlineData("[]")]
    [InlineData("[{\"attendancePolicy\":{\"SchemaVersion\":1,\"PeriodStart\":\"2026-09-25\",\"PeriodEnd\":\"2026-10-24\"}}]")]
    public void MissingOrMalformedFrozenProofNeverCreatesADefault(string details)
    {
        Assert.False(EmployeeExitPayrollProof.TryReadRange(details, "2026-10", out var range)); Assert.Null(range);
        Assert.Null(Default(Paid(details: details)).LastWorkingDate);
    }

    [Theory]
    [InlineData("2026-09-01", "2026-10-24", 1)]
    [InlineData("2026-10-25", "2026-10-24", 1)]
    [InlineData("2026-09-25", "2026-10-24", 2)]
    [InlineData("2026-08-25", "2026-09-24", 1)]
    public void FrozenProofMustMatchSupportedVersionBoundedDatesAndExactPayrollMonth(string start, string end, int version)
    {
        Assert.False(EmployeeExitPayrollProof.TryReadRange(Snapshot(start, end, version), "2026-10", out var range)); Assert.Null(range);
    }

    [Fact]
    public void Paid24thCycleDoesNotBlockExitOn25thButItBlocksAnExitBeforeItsCoveredEnd()
    {
        Assert.False(EmployeeExitPayrollProof.PayrollOverlapsExit(Paid(), new(2026, 10, 25)));
        Assert.True(EmployeeExitPayrollProof.PayrollOverlapsExit(Paid(), new(2026, 10, 24)));
        Assert.True(EmployeeExitPayrollProof.PayrollOverlapsExit(Paid(51, "2026-11", Snapshot("2026-10-25", "2026-11-24")), new(2026, 10, 25)));
        Assert.True(EmployeeExitPayrollProof.PayrollOverlapsExit(Paid(details: "[]"), new(2026, 10, 25)));
        Assert.False(EmployeeExitPayrollProof.PayrollOverlapsExit(Paid(40, "2026-09", "[]"), new(2026, 10, 25)));
    }

    [Fact]
    public void MonthlyCycleUsesActualDatesNotThe24CalendarDaysBeforeTheExit()
    {
        var cycle = new EmployeeExitPayrollProof.Range(new(2026, 9, 25), new(2026, 10, 24));
        Assert.False(EmployeeExitPayrollProof.MonthlyAttendanceOverlapsExit(cycle, 30, 30, new(2026, 10, 25)));
        Assert.False(EmployeeExitPayrollProof.MonthlyAttendanceOverlapsExit(cycle, 10, 10, new(2026, 10, 5)));
        Assert.True(EmployeeExitPayrollProof.MonthlyAttendanceOverlapsExit(cycle, 11, 11, new(2026, 10, 5)));
        Assert.True(EmployeeExitPayrollProof.MonthlyAttendanceOverlapsExit(cycle, 0, 1, new(2026, 9, 25)));
        Assert.True(EmployeeExitPayrollProof.MonthlyAttendanceOverlapsExit(null, null, 1, new(2026, 10, 25)));
        Assert.False(EmployeeExitPayrollProof.MonthlyAttendanceOverlapsExit(null, 0, 0, new(2026, 10, 25)));
    }

    [Fact]
    public void MonthlyValidationScopesEmploymentCountsAndRehireToTheConfiguredCycle()
    {
        var sql = EmployeeAttendanceEligibility.MonthlyValidationSql;
        Assert.Contains("submitted.CycleStart", sql); Assert.Contains("submitted.CycleEnd", sql);
        Assert.Contains("cycleRehire.EffectiveFrom BETWEEN GREATEST(submitted.CycleStart", sql);
        Assert.Contains("DATE_ADD(submitted.CycleStart", sql);
        Assert.DoesNotContain("MIN(g.id)", sql);
        Assert.Contains("COUNT(DISTINCT CONCAT(cycle_policy.attendance_cycle_start_day", sql);
    }
}
