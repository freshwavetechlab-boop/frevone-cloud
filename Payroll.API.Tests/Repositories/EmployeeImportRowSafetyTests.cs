using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public sealed class EmployeeImportRowSafetyTests
{
    private static Employee Master(int id, string first = "Synthetic", string last = "Person") => new() {
        Id = id, ClientId = 11, EmployeeCode = $"SYN{id:0000}", FirstName = first, LastName = last
    };
    private static EmployeeImportWorkbook Workbook(params string[][] rows) => new(new() { ["Employees"] = [
        ["Employee Code", "First Name", "Last Name", "Mobile", "Annual CTC"], ..rows.Select(row => row.ToList())
    ] });
    private static EmployeeImportPreflightRow Check(EmployeeImportWorkbook workbook, params Employee[] current) =>
        Assert.Single(EmployeeRepository.BuildImportIdentityPreflightRows(workbook, "upsert", current));

    [Theory]
    [InlineData("TOTAL", "", "")]
    [InlineData("total:", "", "NEW001")]
    [InlineData("GRAND", "TOTAL", "NEW002")]
    [InlineData("Sub", "Total", "")]
    [InlineData("SUBTOTAL", "", "NEW003")]
    public void Unmatched_summary_labels_are_blocked_before_they_can_become_new_employees(string first, string last, string code)
    {
        var workbook = Workbook([code, first, last, "", "0"]);
        var before = JsonSerializer.Serialize(workbook);
        var row = Check(workbook);
        Assert.Equal("Blocked", row.MatchStatus); Assert.Null(row.MatchedEmployeeId);
        Assert.False(row.CanGenerateEmployeeCode); Assert.False(row.CanResolveConflict);
        Assert.Contains(EmployeeRepository.EmployeeSummaryImportRowMessage, row.BlockingReasons);
        Assert.Equal(before, JsonSerializer.Serialize(workbook));
    }

    [Fact]
    public void Blocked_summary_can_only_be_explicitly_skipped_and_zero_amount_is_not_rewritten()
    {
        var workbook = Workbook(["NEW001", "TOTAL", "", "", "0"]);
        var row = Check(workbook);
        var review = new EmployeeImportPreflightResult(Guid.NewGuid(), 1, false, true, [row], DateTime.UtcNow.AddMinutes(10));
        var inserted = EmployeeRepository.ApplyImportReviewDecisions(workbook, review,
            JsonSerializer.Serialize(new[] { new EmployeeImportDecision(2, "Employees", "insert") }));
        Assert.NotNull(inserted.Error); Assert.Null(inserted.Workbook);
        var skipped = EmployeeRepository.ApplyImportReviewDecisions(workbook, review,
            JsonSerializer.Serialize(new[] { new EmployeeImportDecision(2, "Employees", "skip") }));
        Assert.Null(skipped.Error); Assert.Single(skipped.Workbook!.Sheets["Employees"]);
        Assert.Equal("0", workbook.Sheets["Employees"][1][4]);
    }

    [Fact]
    public void Exact_existing_code_or_strong_identifier_is_not_discarded_as_a_footer()
    {
        var current = Master(1); current.PersonalDetails.Mobile = "9000000001";
        var code = Check(Workbook([current.EmployeeCode, "TOTAL", "", "", "0"]), current);
        Assert.Equal("MatchedByEmployeeCode", code.MatchStatus); Assert.Empty(code.BlockingReasons);
        Assert.Equal(current.Id, code.MatchedEmployeeId);
        var phone = Check(Workbook(["", "TOTAL", "", current.PersonalDetails.Mobile, "0"]), current);
        Assert.Equal("MatchedByIdentifiers", phone.MatchStatus); Assert.Empty(phone.BlockingReasons);
        Assert.Equal(current.Id, phone.MatchedEmployeeId);
    }

    [Theory]
    [InlineData("Total", "Kumar")]
    [InlineData("Subtotal", "Person")]
    [InlineData("Grand", "Person")]
    public void Person_names_containing_summary_words_are_not_summary_rows(string first, string last)
    {
        var row = Check(Workbook(["NEW001", first, last, "", "0"]));
        Assert.Equal("New", row.MatchStatus); Assert.Empty(row.BlockingReasons);
    }

    [Fact]
    public void Repeated_name_only_blank_code_source_requires_identity_review_instead_of_next_new_codes()
    {
        var workbook = Workbook(["", "Synthetic A", "Person", "", "0"], ["", "Synthetic B", "Person", "", "0"], ["", "Synthetic C", "Person", "", "0"]);
        var first = EmployeeRepository.BuildImportIdentityPreflightRows(workbook, "upsert", []);
        Assert.All(first, row => Assert.True(row.CanGenerateEmployeeCode));
        var current = new[] { Master(1, "Synthetic A"), Master(2, "Synthetic B"), Master(3, "Synthetic C") };
        var before = JsonSerializer.Serialize(new { workbook, current });
        var repeated = EmployeeRepository.BuildImportIdentityPreflightRows(workbook, "upsert", current);
        Assert.All(repeated, row => {
            Assert.Equal("NameOnlyMatch", row.MatchStatus); Assert.Null(row.MatchedEmployeeId);
            Assert.False(row.CanGenerateEmployeeCode); Assert.False(row.CanResolveConflict);
            Assert.Empty(row.CandidateEmployees!); Assert.NotEmpty(row.CodeSuggestions!);
            Assert.Contains(EmployeeRepository.EmployeeNameOnlyCodeReviewMessage, row.BlockingReasons);
        });
        Assert.Equal(before, JsonSerializer.Serialize(new { workbook, current }));
    }

    [Fact]
    public void Explicit_supplied_new_code_allows_distinct_namesakes_but_blank_name_hint_is_not_a_merge()
    {
        var current = Master(1);
        var unresolved = Check(Workbook(["", current.FirstName, current.LastName, "", "0"]), current);
        Assert.Equal("NameOnlyMatch", unresolved.MatchStatus); Assert.Null(unresolved.MatchedEmployeeId);
        var explicitNew = Check(Workbook(["NEW001", current.FirstName, current.LastName, "", "0"]), current);
        Assert.Equal("New", explicitNew.MatchStatus); Assert.Null(explicitNew.MatchedEmployeeId);
        Assert.Empty(explicitNew.BlockingReasons); Assert.Equal("NEW001", explicitNew.ProposedEmployeeCode);
    }

    [Fact]
    public void Unique_strong_identifier_still_recovers_existing_code_even_when_names_match_more_people()
    {
        var first = Master(1); first.PersonalDetails.Mobile = "9000000001";
        var second = Master(2);
        var row = Check(Workbook(["", first.FirstName, first.LastName, first.PersonalDetails.Mobile, "0"]), first, second);
        Assert.Equal("MatchedByIdentifiers", row.MatchStatus); Assert.Equal(first.Id, row.MatchedEmployeeId);
        Assert.Equal(first.EmployeeCode, row.MatchedEmployeeCode); Assert.Empty(row.BlockingReasons);
        Assert.False(row.CanGenerateEmployeeCode);
    }

    [Theory]
    [InlineData("")]
    [InlineData("9000000001")]
    public void Unnamed_unmatched_blank_code_rows_cannot_turn_amount_or_phone_into_a_new_identity(string phone)
    {
        var row = Check(Workbook(["", "", "", phone, "0"]));
        Assert.Equal("Blocked", row.MatchStatus); Assert.False(row.CanGenerateEmployeeCode);
        Assert.Contains(EmployeeRepository.EmployeeMissingNameImportRowMessage, row.BlockingReasons);
        var supplied = Check(Workbook(["NEW001", "", "", phone, "0"]));
        Assert.Equal("New", supplied.MatchStatus); Assert.DoesNotContain(EmployeeRepository.EmployeeMissingNameImportRowMessage, supplied.BlockingReasons);
    }

    [Fact]
    public void Existing_blank_name_update_and_valid_zero_are_preserved()
    {
        var current = Master(1); current.PersonalDetails.Mobile = "9000000001"; current.AnnualCtc = 120000;
        var row = Check(Workbook(["", "", "", current.PersonalDetails.Mobile, "0"]), current);
        Assert.Equal("MatchedByIdentifiers", row.MatchStatus); Assert.Equal(current.Id, row.MatchedEmployeeId);
        Assert.Empty(row.BlockingReasons); Assert.Equal("0", Assert.Single(row.Changes, change => change.Field == "annualCtc").NewValue);
    }

    [Fact]
    public void Footer_label_in_code_without_name_is_reviewed_but_a_verified_total_code_is_preserved()
    {
        var workbook = Workbook(["TOTAL", "", "", "", "0"]);
        var footer = Check(workbook);
        Assert.Equal("Blocked", footer.MatchStatus); Assert.Contains(EmployeeRepository.EmployeeSummaryImportRowMessage, footer.BlockingReasons);
        var current = Master(1); current.EmployeeCode = "TOTAL";
        var matched = Check(workbook, current);
        Assert.Equal("MatchedByEmployeeCode", matched.MatchStatus); Assert.Equal(current.Id, matched.MatchedEmployeeId); Assert.Empty(matched.BlockingReasons);
        var person = Check(Workbook(["TOTAL", "Genuine", "Person", "", "0"]));
        Assert.Equal("New", person.MatchStatus); Assert.Empty(person.BlockingReasons);
    }
}
