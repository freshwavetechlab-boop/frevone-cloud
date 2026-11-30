using Payroll.API.Models;
using Payroll.API.Services;
using Xunit;

namespace Payroll.API.Tests.Services;

public class ManualLocationPolicyCalendarTests
{
    private static readonly DateTime Start = new(2026, 10, 1), End = new(2026, 10, 31);
    private static ManualLocationCalendarSchedule Schedule(string name = "Sunday off", string? config = null) => new(1, 10, name, config);
    private static List<WeeklyOffAttendanceDay> Seed(ManualLocationCalendarSchedule schedule, WeeklyOffAttendanceDay[]? recorded = null,
        Holiday[]? holidays = null, WeeklyOffRuleVersion[]? versions = null, ManualLocationAttendanceRow[]? rows = null) =>
        ManualLocationPolicyCalendar.Seed(recorded ?? [], [schedule], versions ?? [], holidays ?? [], Start, End, rows ?? []);
    private static ManualLocationAttendanceRow Part(int location, int from = 1, int to = 31) => new()
    {
        EmployeeId = 1, WorkLocationId = location, PayrollDivisor = 31,
        Days = Enumerable.Range(1, 31).ToDictionary(day => day, day => day >= from && day <= to ? "P" : "N/A")
    };

    [Fact]
    public void ConfiguredSundaysSeedWeeklyOffButWorkingAndUnknownCalendarDatesStayPending()
    {
        var days = Seed(Schedule());
        Assert.Equal([4, 11, 18, 25], days.Select(day => day.Date.Day).ToArray());
        Assert.All(days, day => Assert.Equal("WO", day.Status));
        Assert.DoesNotContain(days, day => day.Date.Day == 5);
        Assert.Empty(Seed(Schedule("Unconfigured custom name")));
        Assert.Empty(Seed(Schedule("All days")));
    }

    [Fact]
    public void ConfiguredWorkingDaysAndSecondFourthSaturdayAreUsedWithoutAssumingAllSaturdaysOff()
    {
        var days = Seed(Schedule("Custom pattern", "{\"workingDays\":[1,2,3,4,5,6],\"offSaturdays\":[2,4]}"));
        Assert.Equal([4, 10, 11, 18, 24, 25], days.Select(day => day.Date.Day).ToArray());
        Assert.DoesNotContain(days, day => day.Date.Day is 3 or 17 or 31);
    }

    [Fact]
    public void PublishedWorkweekConfigAndWeeklyOffEntitlementUseTheExistingResolver()
    {
        var rule = new WeeklyOffRuleVersion { VersionId = "frozen", VersionNumber = 1, EffectiveFrom = Start, Mode = "Unpaid",
            WorkWeekConfigs = new() { ["Custom pattern"] = "{\"workingDays\":[1,2,3,4,5,6]}" } };
        var seeded = Seed(Schedule("Custom pattern", "{\"workingDays\":[0,1,2,3,4,5,6]}"), versions: [rule]);
        Assert.Equal(4, seeded.Count);
        var resolved = WeeklyOffPayableResolver.Resolve(seeded, [rule], "Custom pattern", "{\"workingDays\":[0,1,2,3,4,5,6]}", new HashSet<string>(), Start, End);
        Assert.All(resolved, day => { Assert.Equal(0m, day.PayableValue); Assert.Equal("frozen", day.RuleVersionId); });
    }

    [Fact]
    public void HolidayMastersUseTheOwnedLocationAndDoNotOverwriteRecordedApprovedLeaveOrWorkingAttendance()
    {
        var first = Part(10, 1, 16); var second = Part(20, 17, 31);
        var holidays = new[] { new Holiday { StartDate = Start.AddDays(4), EndDate = Start.AddDays(4), AllLocations = true },
            new Holiday { StartDate = Start.AddDays(19), EndDate = Start.AddDays(19), AllLocations = false, WorkLocationIds = [20] } };
        var leave = new WeeklyOffAttendanceDay(1, Start.AddDays(4), "CL", .5m);
        var work = new WeeklyOffAttendanceDay(1, Start.AddDays(10), "Present", 1);
        var days = Seed(Schedule(), [leave, work], holidays, rows: [first, second]);
        Assert.Equal(leave, Assert.Single(days, day => day.Date == leave.Date));
        Assert.Equal(work, Assert.Single(days, day => day.Date == work.Date));
        Assert.Equal("H", Assert.Single(days, day => day.Date.Day == 20).Status);
        Assert.DoesNotContain(days, day => day.Date.Day == 6);
    }

    [Fact]
    public void HolidayChangesAtASecondLocationInvalidateSavedPolicyEvenWhenHomeLocationHasNoHoliday()
    {
        var holiday = new Holiday { Id = 3, StartDate = Start.AddDays(19), EndDate = Start.AddDays(19), AllLocations = false, WorkLocationIds = [20] };
        var original = ManualLocationPolicyCalendar.HolidayVersion([holiday]);
        Assert.DoesNotContain(Seed(Schedule(), holidays: [holiday]), day => day.Date.Day == 20);
        holiday.WorkLocationIds = [30];
        Assert.NotEqual(original, ManualLocationPolicyCalendar.HolidayVersion([holiday]));
        holiday.WorkLocationIds = [20]; holiday.EndDate = holiday.EndDate.AddDays(1);
        Assert.NotEqual(original, ManualLocationPolicyCalendar.HolidayVersion([holiday]));
    }

    [Fact]
    public void AUniquePendingSecondLocationUsesItsOwnHolidayCalendar()
    {
        var first = Part(10, 1, 16); var second = Part(20, 17, 31); second.Days[20] = "";
        var holiday = new Holiday { StartDate = Start.AddDays(19), EndDate = Start.AddDays(19), AllLocations = false, WorkLocationIds = [10] };
        Assert.DoesNotContain(Seed(Schedule(), holidays: [holiday], rows: [first, second]), day => day.Date.Day == 20);
        holiday.WorkLocationIds = [20];
        Assert.Equal("H", Assert.Single(Seed(Schedule(), holidays: [holiday], rows: [first, second]), day => day.Date.Day == 20).Status);
    }

    [Fact]
    public void HolidayOptionsExposeEligibleLocationsAndRetainWeeklyOffFallbackWithoutOverridingRecordedLeave()
    {
        var holiday = new Holiday { StartDate = Start.AddDays(3), EndDate = Start.AddDays(3), AllLocations = false, WorkLocationIds = [20, 10, 20] };
        var options = ManualLocationPolicyCalendar.HolidayOptions([], [Schedule()], [holiday], Start, End);
        var scoped = Assert.Single(options);
        Assert.Equal("H", scoped.Status); Assert.Equal([10, 20], scoped.HolidayWorkLocationIds);
        Assert.Empty(ManualLocationPolicyCalendar.HolidayOptions([new(1, Start.AddDays(3), "CL", .5m)], [Schedule()], [holiday], Start, End));
        var fallback = Assert.Single(Seed(Schedule()), day => day.Date.Day == 4);
        Assert.Equal("WO", fallback.Status);
        holiday.AllLocations = true;
        Assert.Null(Assert.Single(ManualLocationPolicyCalendar.HolidayOptions([], [Schedule()], [holiday], Start, End)).HolidayWorkLocationIds);
    }

    [Fact]
    public void HolidayScopeIsStrictWhileAbsentMetadataAndNonHolidayPolicyStayBackwardCompatible()
    {
        var policy = new ManualLocationAttendancePolicyDay { Status = "H" };
        Assert.True(ManualLocationAttendance.PolicyApplies(policy, 20));
        policy.HolidayWorkLocationIds = [10];
        Assert.True(ManualLocationAttendance.PolicyApplies(policy, 10)); Assert.False(ManualLocationAttendance.PolicyApplies(policy, 20));
        foreach (var invalid in new List<int>[] { [], [0], [-1], [10, 10] })
        {
            policy.HolidayWorkLocationIds = invalid;
            Assert.False(ManualLocationAttendance.PolicyApplies(policy, 10));
        }
        policy.Status = "WO";
        Assert.True(ManualLocationAttendance.PolicyApplies(policy, 20));
        policy.Status = "CL";
        Assert.True(ManualLocationAttendance.PolicyApplies(policy, 20));
    }

    [Fact]
    public void HolidayUnitsAndReviewedProofRequireTheEligibleLocation()
    {
        var row = Part(20); row.ApplicableDays = [1];
        row.Days = Enumerable.Range(1, 31).ToDictionary(day => day, day => day == 1 ? "H" : "N/A");
        var policy = new ManualLocationAttendancePolicyDay { EmployeeId = 1, Day = 1, Status = "H", Payable = 1, HolidayWorkLocationIds = [10] };
        row.ResolvedDays[1] = policy;
        Assert.Equal(0m, ManualLocationAttendance.Units(row, 1).Payable);
        Assert.Throws<InvalidOperationException>(() => ManualLocationAttendance.Validate("2026-10", [row]));
        row.WorkLocationId = 10;
        Assert.Equal(1m, Assert.Single(ManualLocationAttendance.Validate("2026-10", [row])).PayableDays);
        var before = ManualLocationAttendance.ReviewHash(7, "2026-10", 1, [row]);
        policy.HolidayWorkLocationIds = [10, 20];
        var after = ManualLocationAttendance.ReviewHash(7, "2026-10", 1, [row]);
        Assert.NotEqual(before, after);
        policy.HolidayWorkLocationIds = [20, 10];
        Assert.Equal(after, ManualLocationAttendance.ReviewHash(7, "2026-10", 1, [row]));
    }

    [Fact]
    public void TwoHalfDaysUseTheirActualHolidayLocationsAndCannotHideAnApplicableHolidayBehindHomeLocation()
    {
        var first = Part(20); var second = Part(30); first.Days[20] = second.Days[20] = "HD";
        var holiday = new Holiday { StartDate = Start.AddDays(19), EndDate = Start.AddDays(19), AllLocations = false, WorkLocationIds = [10] };
        Assert.DoesNotContain(Seed(Schedule(), holidays: [holiday], rows: [first, second]), day => day.Date.Day == 20);
        holiday.WorkLocationIds = [20];
        var policy = Assert.Single(Seed(Schedule(), holidays: [holiday], rows: [first, second]), day => day.Date.Day == 20);
        Assert.Equal("H", policy.Status);
        Assert.Throws<InvalidOperationException>(() => ManualLocationPolicyCalendar.Apply([first, second], [policy], true));
    }

    [Fact]
    public void SavedApprovedLeaveAndWeeklyOffFollowTheirSingleLocationOwnerWithoutDoublePayment()
    {
        var first = Part(10, 1, 16); var second = Part(20, 17, 31);
        WeeklyOffAttendanceDay[] policy = [new(1, Start.AddDays(3), "WO", 1), new(1, Start.AddDays(19), "CL", .5m)];
        ManualLocationPolicyCalendar.Apply([first, second], policy, true);
        Assert.Equal("WO", first.Days[4]); Assert.Equal("N/A", second.Days[4]);
        Assert.Equal("N/A", first.Days[20]); Assert.Equal("CL", second.Days[20]);
        Assert.Equal("P", second.Days[21]);
    }

    [Fact]
    public void UnallocatedPolicyDatesStayPendingAndAmbiguousSplitDatesRequireALocationDecision()
    {
        var first = Part(10); var second = Part(20);
        WeeklyOffAttendanceDay[] policy = [new(1, Start, "WO", 1)];
        Assert.Throws<InvalidOperationException>(() => ManualLocationPolicyCalendar.Apply([first, second], policy, true));
        ManualLocationPolicyCalendar.Apply([first, second], policy, false);
        Assert.Equal("P", first.Days[1]); Assert.Equal("P", second.Days[1]);
        first.Days[1] = second.Days[1] = "N/A";
        ManualLocationPolicyCalendar.Apply([first, second], policy, true);
        Assert.Equal("N/A", first.Days[1]); Assert.Equal("N/A", second.Days[1]);
        first.Days[1] = "";
        ManualLocationPolicyCalendar.Apply([first, second], policy, true);
        Assert.Equal("WO", first.Days[1]); Assert.Equal("N/A", second.Days[1]);
    }

    [Fact]
    public void EmploymentDatesAreRespectedAndHalfDayLeaveKeepsItsRecordedPayableUnits()
    {
        var row = Part(10); row.ApplicableDays = [2]; row.Days[1] = "N/A";
        ManualLocationPolicyCalendar.Apply([row], [new(1, Start, "WO", 1), new(1, Start.AddDays(1), "CL", .5m)], true);
        Assert.Equal("N/A", row.Days[1]); Assert.Equal("CL", row.Days[2]);
        var days = Seed(Schedule(), [new(1, Start.AddDays(1), "CL", .5m)]);
        var leave = Assert.Single(WeeklyOffPayableResolver.Resolve(days, [], "Sunday off", null, new HashSet<string>(), Start.AddDays(1), Start.AddDays(1)));
        Assert.Equal(.5m, leave.PayableValue);
    }
}
