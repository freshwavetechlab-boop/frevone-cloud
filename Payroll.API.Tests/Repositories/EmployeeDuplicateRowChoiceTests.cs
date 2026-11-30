using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public sealed class EmployeeDuplicateRowChoiceTests
{
    private static Employee Master(int id = 1) => new() {
        Id = id, ClientId = 11, EmployeeCode = $"SYN{id:000}", FirstName = "Example", LastName = "Person",
        AnnualCtc = 120000m, WorkEmail = "example@example.test", PersonalDetails = new() { Mobile = "9876543210" },
        PaymentDetails = new() { BankAccountNo = "123456789012" }
    };
    private static EmployeeImportWorkbook Workbook() => new(new() { ["Employees"] = [
        ["Employee Code", "First Name", "Last Name", "Annual CTC", "Mobile"],
        ["SYN001", "Example", "Person", "120000", "9876543210"],
        ["SYN001", "Example", "Person - prior period one day", "12000", "9876543210"]
    ] });
    private static List<EmployeeImportPreflightRow> Review(EmployeeImportWorkbook workbook, params Employee[] employees) =>
        EmployeeRepository.BuildImportIdentityPreflightRows(workbook, "update", employees.Length > 0 ? employees : [Master()], allowDuplicateRowChoice: true);
    private static EmployeeImportPreflightResult Result(List<EmployeeImportPreflightRow> rows) => new(Guid.NewGuid(), rows.Count, true, true, rows, DateTime.UtcNow.AddMinutes(10));
    private static EmployeeImportDecision Decision(EmployeeImportPreflightRow row, string action, Dictionary<string, string>? choices = null, int? employee = null) =>
        new(row.RowNumber, row.Sheet, action, employee ?? row.MatchedEmployeeId, choices);
    private static (EmployeeImportWorkbook? Workbook, EmployeeImportResult? Error) Apply(EmployeeImportWorkbook workbook,
        List<EmployeeImportPreflightRow> rows, params EmployeeImportDecision[] decisions) =>
        EmployeeRepository.ApplyImportReviewDecisions(workbook, Result(rows), JsonSerializer.Serialize(decisions));

    [Fact]
    public void SameExistingEmployeeGetsExplicitDuplicateGroupWithBothSourceRowsAndNames()
    {
        var workbook = Workbook(); var before = JsonSerializer.Serialize(workbook);
        var rows = Review(workbook);
        Assert.All(rows, row => {
            Assert.Equal("DuplicateWorkbookRows", row.MatchStatus);
            Assert.Equal(1, row.MatchedEmployeeId);
            Assert.Empty(row.BlockingReasons);
            Assert.False(row.CanResolveConflict);
            Assert.False(row.CanGenerateEmployeeCode);
            Assert.Contains(row.MatchReasons, reason => reason.Contains("Choose one row to keep"));
        });
        var group = rows[0].DuplicateGroup!;
        Assert.Same(group, rows[1].DuplicateGroup);
        Assert.Equal("Example Person", group.EmployeeName);
        Assert.Equal("SYN001", group.EmployeeCode);
        Assert.Equal(new[] { 2, 3 }, group.Rows.Select(row => row.RowNumber));
        Assert.Contains("prior period one day", group.Rows[1].EmployeeName);
        Assert.All(group.Rows, row => Assert.Equal("Employees", row.Sheet));
        Assert.Equal(before, JsonSerializer.Serialize(workbook));
    }

    [Fact]
    public void ARepeatedCodeOrMatchedIdAloneStillNeedsOneRowChoiceAndBlankRowsKeepSourceNumbers()
    {
        var workbook = new EmployeeImportWorkbook(new() { ["Employees"] = [
            ["Employee ID", "Employee Code", "First Name"], ["1", "SYN001", "Example"], [], ["1", "", "Example"]
        ] });
        var rows = Review(workbook);
        Assert.Equal(new[] { 2, 4 }, rows[0].DuplicateGroup!.Rows.Select(row => row.RowNumber));
        Assert.All(rows, row => Assert.Equal("DuplicateWorkbookRows", row.MatchStatus));
        var codeOnly = new EmployeeImportWorkbook(new() { ["Employees"] = [
            ["Employee Code"], ["SYN001"], ["SYN001"]
        ] });
        Assert.All(Review(codeOnly), row => Assert.NotNull(row.DuplicateGroup));
        // Shared source/recruitment paths keep their prior interpretation;
        // only Employee Master bulk review opts into code/target grouping.
        Assert.All(EmployeeRepository.BuildImportIdentityPreflightRows(codeOnly, "update", [Master()]), row => {
            Assert.Equal("MatchedByEmployeeCode", row.MatchStatus); Assert.Empty(row.BlockingReasons); Assert.Null(row.DuplicateGroup);
        });
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    public void EitherSourceRowCanBeRetainedWithoutSummingChangingOrMutatingSourceAmounts(int retained)
    {
        var workbook = Workbook(); var before = JsonSerializer.Serialize(workbook); var rows = Review(workbook);
        var keep = rows[retained];
        var choices = keep.Changes.Where(change => change.PayrollImpact || change.Sensitive).ToDictionary(change => change.Field, _ => "useImported");
        var applied = Apply(workbook, rows, Decision(keep, "update", choices), Decision(rows[1 - retained], "skip"));
        Assert.Null(applied.Error); Assert.NotNull(applied.Workbook);
        var source = applied.Workbook!.Sheets["Employees"];
        Assert.Equal(2, source.Count);
        Assert.Equal(retained == 0 ? "120000" : "12000", source[1][source[0].IndexOf("Annual CTC")]);
        Assert.Equal("1", source[1][source[0].IndexOf("Employee ID")]);
        // The locked identity/row parser sees one ordinary employee after the
        // reviewed skips, with the same authoritative target and no duplicate.
        var final = Assert.Single(EmployeeRepository.BuildImportIdentityPreflightRows(applied.Workbook, "update", [Master()]));
        Assert.Empty(final.BlockingReasons); Assert.Null(final.DuplicateGroup); Assert.Equal(1, final.MatchedEmployeeId);
        Assert.Equal(before, JsonSerializer.Serialize(workbook));
    }

    [Fact]
    public void KeepingTwoRowsOrLeavingTheOtherRowUnreviewedCannotPassConfirmation()
    {
        var workbook = Workbook(); var rows = Review(workbook);
        var both = Apply(workbook, rows, Decision(rows[0], "update"), Decision(rows[1], "update", new() { ["annualCtc"] = "useImported" }));
        Assert.Null(both.Workbook);
        Assert.Contains(both.Error!.Errors, error => error.Contains("Keep only one row"));
        Assert.Contains(both.Error.Errors, error => error.Contains("rows 2, 3"));
        var missing = Apply(workbook, rows, Decision(rows[0], "update"));
        Assert.Null(missing.Workbook);
        Assert.Contains(missing.Error!.Errors, error => error.Contains("explicitly choose"));
        var insert = Apply(workbook, rows, Decision(rows[0], "insert"), Decision(rows[1], "skip"));
        Assert.Null(insert.Workbook);
    }

    [Fact]
    public void RetainedRowStillNeedsCriticalFieldChoicesAndCannotChangeTheReviewedTarget()
    {
        var workbook = Workbook(); var rows = Review(workbook);
        var noChoice = Apply(workbook, rows, Decision(rows[1], "update"), Decision(rows[0], "skip"));
        Assert.Contains(noChoice.Error!.Errors, error => error.Contains("choose keepExisting or useImported"));
        var wrongTarget = Apply(workbook, rows, Decision(rows[0], "update", employee: 2), Decision(rows[1], "skip"));
        Assert.Contains(wrongTarget.Error!.Errors, error => error.Contains("reviewed employee target"));
        var kept = Apply(workbook, rows, Decision(rows[1], "update", new() { ["annualCtc"] = "keepExisting" }), Decision(rows[0], "skip"));
        Assert.Null(kept.Error);
        Assert.Equal("", kept.Workbook!.Sheets["Employees"][1][3]);
        var skipped = Apply(workbook, rows, Decision(rows[0], "skip"), Decision(rows[1], "skip"));
        Assert.Null(skipped.Error); Assert.Single(skipped.Workbook!.Sheets["Employees"]);
    }

    [Fact]
    public void CrossEmployeeSharedIdentifiersNewPeopleAndOtherHardErrorsKeepTheOldBlockers()
    {
        var first = Master(); var second = Master(2); second.FirstName = "Different";
        var workbook = Workbook(); workbook.Sheets["Employees"][2][0] = "SYN002";
        Assert.All(Review(workbook, first, second), row => { Assert.Null(row.DuplicateGroup); Assert.Equal("Blocked", row.MatchStatus); });
        var invalid = Workbook(); invalid.Sheets["Employees"][2][3] = "invalid amount";
        Assert.All(Review(invalid), row => { Assert.Null(row.DuplicateGroup); Assert.NotEmpty(row.BlockingReasons); });
        var noMaster = Workbook();
        Assert.All(EmployeeRepository.BuildImportIdentityPreflightRows(noMaster, "upsert", [], allowDuplicateRowChoice: true), row => {
            Assert.Null(row.DuplicateGroup); Assert.Equal("Blocked", row.MatchStatus);
        });
    }

    [Fact]
    public void SharedIdentityOnlyAndInsertPathsCannotUseTheEmployeeBulkReviewShortcut()
    {
        var workbook = Workbook();
        foreach (var rows in new[] {
            EmployeeRepository.BuildImportIdentityPreflightRows(workbook, "update", [Master()]),
            EmployeeRepository.BuildImportIdentityPreflightRows(workbook, "update", [Master()], includeFieldChanges: false, allowDuplicateRowChoice: true),
            EmployeeRepository.BuildImportIdentityPreflightRows(workbook, "insert", [Master()], allowDuplicateRowChoice: true)
        }) Assert.All(rows, row => { Assert.Null(row.DuplicateGroup); Assert.Equal("Blocked", row.MatchStatus); });
    }

    [Fact]
    public void LaterConfiguredOrSalaryValidationErrorsInvalidateTheWholeChoiceGroup()
    {
        var rows = Review(Workbook());
        rows[1] = rows[1] with { MatchStatus = "Blocked", BlockingReasons = ["Configured salary input is invalid."] };
        EmployeeRepository.FinalizeImportDuplicateGroups(rows);
        Assert.All(rows, row => { Assert.Null(row.DuplicateGroup); Assert.Equal("Blocked", row.MatchStatus); Assert.NotEmpty(row.BlockingReasons); });
        Assert.Contains(rows[1].BlockingReasons, reason => reason == "Configured salary input is invalid.");
    }
}
