using Payroll.API.Models;
using Payroll.API.Services;
using Xunit;

namespace Payroll.API.Tests.Services;

public class ManualLocationAttendanceTests
{
    private static ManualLocationAttendanceRow Row(int location = 10, string first = "P", int divisor = 31) => new()
    {
        EmployeeId = 1, WorkLocationId = location, PayrollDivisor = divisor, ApplicableDays = [1],
        Days = Enumerable.Range(1, 31).ToDictionary(day => day, day => day == 1 ? first : "N/A")
    };

    [Theory]
    [InlineData("2026-02", 28)] [InlineData("2028-02", 29)] [InlineData("2026-04", 30)] [InlineData("2026-10", 31)]
    public void CalendarUsesActualSelectedMonth(string month, int days) => Assert.Equal(days, ManualLocationAttendance.CalendarDays(month));

    [Fact]
    public void TwoLocationsBecomeOneEmployeeSummaryAndShareDivisor()
    {
        var a = Row(); var b = Row(20, "N/A");
        a.ApplicableDays = [1, 2]; b.ApplicableDays = [1, 2];
        a.Days[2] = "N/A"; b.Days[2] = "1";
        var total = Assert.Single(ManualLocationAttendance.Validate("2026-10", [a, b]));
        Assert.True(total.Complete); Assert.Equal(31, total.PayrollDivisor);
        Assert.Equal(2m, total.PresentDays); Assert.Equal(2m, total.PayableDays);
    }

    [Fact]
    public void TwoHalfDaysAllowedButTwoFullDaysOrDuplicateLocationRejected()
    {
        var total = Assert.Single(ManualLocationAttendance.Validate("2026-10", [Row(first: "0.5"), Row(20, "HD")]));
        Assert.Equal(1m, total.PayableDays);
        Assert.Throws<InvalidOperationException>(() => ManualLocationAttendance.Validate("2026-10", [Row(), Row(20)]));
        Assert.Throws<InvalidOperationException>(() => ManualLocationAttendance.Validate("2026-10", [Row(), Row()]));
        Assert.Throws<InvalidOperationException>(() => ManualLocationAttendance.Validate("2026-10", [Row(first: "A"), Row(20)]));
    }

    [Fact]
    public void PendingNeverBecomesAbsentAndExplicitZeroRemainsComplete()
    {
        Assert.False(Assert.Single(ManualLocationAttendance.Validate("2026-10", [Row(first: "")])).Complete);
        var zero = Assert.Single(ManualLocationAttendance.Validate("2026-10", [Row(first: "0")]));
        Assert.True(zero.Complete); Assert.Equal(0m, zero.PayableDays);
        Assert.False(Assert.Single(ManualLocationAttendance.Validate("2026-10", [Row(first: "N/A")])).Complete);
        var outside = Row(first: "N/A"); outside.ApplicableDays = [];
        Assert.True(Assert.Single(ManualLocationAttendance.Validate("2026-10", [outside])).Complete);
    }

    [Fact]
    public void DifferentDivisorsAndOutOfMonthDatesAreRejected()
    {
        Assert.Throws<InvalidOperationException>(() => ManualLocationAttendance.Validate("2026-10", [Row(), Row(20, "N/A", 30)]));
        Assert.Throws<InvalidOperationException>(() => ManualLocationAttendance.Validate("2026-02", [Row()]));
        var many = Row(divisor: 1); many.ApplicableDays = [1, 2]; many.Days[2] = "P";
        Assert.Throws<InvalidOperationException>(() => ManualLocationAttendance.Validate("2026-10", [many]));
    }

    [Fact]
    public void LeaveHolidayAndWeeklyOffNeedVerifiedCalendarUnits()
    {
        Assert.Throws<InvalidOperationException>(() => ManualLocationAttendance.Validate("2026-10", [Row(first: "WO")]));
        var row = Row(first: "WO");
        row.ResolvedDays[1] = new() { EmployeeId = 1, Day = 1, Status = "WO", Present = 0, Payable = 0,
            Reason = "Unpaid published weekly-off policy", RuleVersionId = "v1" };
        var total = Assert.Single(ManualLocationAttendance.Validate("2026-10", [row]));
        Assert.True(total.Complete); Assert.Equal(0m, total.PresentDays); Assert.Equal(0m, total.PayableDays);
        row.ResolvedDays[1].Payable = 1; row.ResolvedDays[1].Pending = true;
        total = Assert.Single(ManualLocationAttendance.Validate("2026-10", [row]));
        Assert.False(total.Complete); Assert.Equal(1m, total.PayableDays); Assert.Equal(0m, total.PresentDays);
    }

    [Fact]
    public void SingleEmployeeIgnoresUnrelatedStalePolicyAndInvalidAttendance()
    {
        var unrelated = Row(20, "UNKNOWN"); unrelated.EmployeeId = 2;
        var document = new ManualLocationAttendanceDocument { Rows = [Row(), unrelated], EmployeePolicyVersions = new() { [1] = "current-a", [2] = "old-b" } };
        ManualLocationAttendance.SelectPayrollEmployees(document, [1]);
        ManualLocationAttendance.RequireCurrentPolicy(document, new Dictionary<int, string> { [1] = "current-a", [2] = "changed-b" });
        Assert.Single(ManualLocationAttendance.Validate("2026-10", document.Rows));
        Assert.Throws<InvalidOperationException>(() => ManualLocationAttendance.RequireCurrentPolicy(document, new Dictionary<int, string> { [1] = "changed-a" }));
    }

    [Fact]
    public void ReviewHashChangesWithEditsScopeRevisionAndResolvedPolicyUnits()
    {
        var row = Row(first: "WO");
        row.ResolvedDays[1] = new() { EmployeeId = 1, Day = 1, Status = "WO", Present = 0, Payable = 1, RuleVersionId = "v1" };
        var original = ManualLocationAttendance.ReviewHash(7, "2026-10", 3, [row]);
        Assert.NotEqual(original, ManualLocationAttendance.ReviewHash(8, "2026-10", 3, [row]));
        Assert.NotEqual(original, ManualLocationAttendance.ReviewHash(7, "2026-10", 4, [row]));
        row.ResolvedDays[1].Payable = 0;
        Assert.NotEqual(original, ManualLocationAttendance.ReviewHash(7, "2026-10", 3, [row]));
        row.ResolvedDays[1].Payable = 1; row.Days[1] = "P";
        Assert.NotEqual(original, ManualLocationAttendance.ReviewHash(7, "2026-10", 3, [row]));
    }

    private static ManualLocationAttendanceRow MonthPart(int employeeId, int locationId, int from, int to) => new()
    {
        EmployeeId = employeeId, WorkLocationId = locationId, PayrollDivisor = 31,
        ApplicableDays = Enumerable.Range(1, 31).ToList(),
        Days = Enumerable.Range(1, 31).ToDictionary(day => day, day => day >= from && day <= to ? "P" : "N/A")
    };

    [Fact]
    public void SequentialLocationFilesPublishOneCompleteEmployeeMonthAndKeepOtherEmployees()
    {
        // The importer sends the reviewed canonical state after merging a new
        // location file; the persistence API keeps its full-grid contract.
        var other = MonthPart(2, 30, 1, 31);
        var document = new ManualLocationAttendanceDocument { ClientId = 7, Month = "2026-10", Rows = [other] };
        var delhi = MonthPart(1, 10, 1, 16);
        var first = Assert.Single(ManualLocationAttendance.Validate(document.Month, [delhi]));
        Assert.False(first.Complete);
        Assert.Equal(16m, first.PayableDays);
        ManualLocationAttendance.ReplaceReviewedEmployeeRows(document, [delhi]);

        var chamoli = MonthPart(1, 20, 17, 31);
        var reviewed = new List<ManualLocationAttendanceRow> { delhi, chamoli };
        var second = Assert.Single(ManualLocationAttendance.Validate(document.Month, reviewed));
        Assert.True(second.Complete);
        Assert.Equal(31m, second.PresentDays);
        Assert.Equal(31m, second.PayableDays);
        Assert.Equal(31, second.PayrollDivisor);
        ManualLocationAttendance.ReplaceReviewedEmployeeRows(document, reviewed);

        Assert.Equal(3, document.Rows.Count);
        Assert.Same(other, Assert.Single(document.Rows, row => row.EmployeeId == 2));
        Assert.Equal(2, document.Rows.Count(row => row.EmployeeId == 1));
        Assert.Single(ManualLocationAttendance.Validate(document.Month, document.Rows.Where(row => row.EmployeeId == 1).ToArray()));
    }

    [Fact]
    public void ReviewingSameLocationAgainUpdatesItsRowWithoutAddingDuplicateOrDroppingOtherLocations()
    {
        var delhi = MonthPart(1, 10, 1, 16);
        var chamoli = MonthPart(1, 20, 17, 31);
        var document = new ManualLocationAttendanceDocument { Month = "2026-10", Rows = [delhi, chamoli] };
        var corrected = MonthPart(1, 20, 17, 31);
        corrected.Days[31] = "0";
        var current = new List<ManualLocationAttendanceRow> { delhi, corrected };
        var total = Assert.Single(ManualLocationAttendance.Validate(document.Month, current));
        Assert.True(total.Complete);
        Assert.Equal(30m, total.PayableDays);
        ManualLocationAttendance.ReplaceReviewedEmployeeRows(document, current);

        Assert.Equal(2, document.Rows.Count);
        Assert.Same(delhi, Assert.Single(document.Rows, row => row.WorkLocationId == 10));
        Assert.Equal("A", Assert.Single(document.Rows, row => row.WorkLocationId == 20).Days[31]);
        ManualLocationAttendance.ReplaceReviewedEmployeeRows(document, current);
        Assert.Equal(2, document.Rows.Count);
    }

    [Fact]
    public void OverlapErrorNamesEmployeeBothLocationsAndCalendarDate()
    {
        var error = Assert.Throws<InvalidOperationException>(() => ManualLocationAttendance.Validate("2026-10",
            [MonthPart(1, 10, 1, 16), MonthPart(1, 20, 16, 31)],
            new Dictionary<int, string> { [1] = "GADNHI-DEMO" }));
        Assert.Contains("GADNHI-DEMO", error.Message);
        Assert.Contains("2026-10-16", error.Message);
        Assert.Contains("Location 10 / Location 20", error.Message);
    }

    [Fact]
    public void FullGridExplicitRemoveIsRetainedAndCannotLeaveTheEmployeeMonthReady()
    {
        var delhi = MonthPart(1, 10, 1, 16);
        var document = new ManualLocationAttendanceDocument { Month = "2026-10", Rows = [delhi, MonthPart(1, 20, 17, 31)] };
        Assert.True(Assert.Single(ManualLocationAttendance.Validate(document.Month, document.Rows)).Complete);
        Assert.False(Assert.Single(ManualLocationAttendance.Validate(document.Month, [delhi])).Complete);
        ManualLocationAttendance.ReplaceReviewedEmployeeRows(document, [delhi]);
        Assert.Single(document.Rows);
    }

    [Fact]
    public void DuplicateEmployeeLocationCannotBeAppliedAsASecondFileRow()
    {
        var document = new ManualLocationAttendanceDocument();
        Assert.Throws<InvalidOperationException>(() => ManualLocationAttendance.ReplaceReviewedEmployeeRows(document,
            [MonthPart(1, 10, 1, 16), MonthPart(1, 10, 17, 31)]));
        Assert.Empty(document.Rows);
    }
}
