using System.Text.Json;
using System.Text;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging.Abstractions;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class EmployeeBulkMappingSuggestionTests
{
    private static readonly IReadOnlyList<EmployeeBulkMappingTarget> Core = EmployeeBulkMappingSuggestionService.CoreTargets;
    private static EmployeeBulkMappingRequest Request(params string[] headers) => new() { Columns = headers.Select((header, index) => new EmployeeBulkMappingColumn { ColumnIndex = index, SourceHeader = header }).ToList() };
    private static JsonElement Response(params (int Index, string Code, double Confidence)[] rows) => JsonSerializer.SerializeToElement(new { columns = rows.Select(row => new { columnIndex = row.Index, targetCode = row.Code, confidence = row.Confidence }) });
    private static EmployeeBulkMappingSuggestionService Service() => new(null!, NullLogger<EmployeeBulkMappingSuggestionService>.Instance);

    [Fact]
    public void MetadataContractRejectsEmployeeRowsSamplesUnknownFieldsAndInvalidBounds()
    {
        foreach (var json in new[] { "{\"columns\":[],\"rows\":[[\"private\"]]}", "{\"columns\":[{\"columnIndex\":0,\"sourceHeader\":\"Name\",\"samples\":[\"private\"]}]}" })
            Assert.Throws<JsonException>(() => JsonSerializer.Deserialize<EmployeeBulkMappingRequest>(json, new JsonSerializerOptions(JsonSerializerDefaults.Web)));
        Assert.Throws<InvalidOperationException>(() => EmployeeBulkMappingSuggestionService.ValidateRequest(new()));
        var bad = Request("Name"); bad.Columns[0].ColumnIndex = 1;
        Assert.Throws<InvalidOperationException>(() => EmployeeBulkMappingSuggestionService.ValidateRequest(bad));
        bad = Request(new string('x', 513));
        Assert.Throws<InvalidOperationException>(() => EmployeeBulkMappingSuggestionService.ValidateRequest(bad));
        bad = Request("Name"); bad.SalaryTemplateId = "invalid";
        Assert.Throws<InvalidOperationException>(() => EmployeeBulkMappingSuggestionService.ValidateRequest(bad));
        bad = Request("Name"); bad.CurrentMappings = [new() { TargetCode = "Invented", ColumnIndex = 0 }];
        Assert.Throws<InvalidOperationException>(() => EmployeeBulkMappingSuggestionService.ValidateRequest(bad, Core));
    }

    [Fact]
    public void StandardMatchesUseAvailableFieldsAndKeepManualChoicesAndOneToOneMapping()
    {
        var request = Request("Mobile No", "Email ID", "PAN Number", "Monthly CTC", "Official Email");
        request.CurrentMappings = [new() { TargetCode = "WorkEmail", ColumnIndex = 4 }];
        var before = JsonSerializer.Serialize(request);
        var result = EmployeeBulkMappingSuggestionService.RuleSuggestions(request, Core);
        Assert.Contains(result, row => row.TargetCode == "Mobile" && row.ColumnIndex == 0);
        Assert.Contains(result, row => row.TargetCode == "Pan" && row.ColumnIndex == 2);
        Assert.Contains(result, row => row.TargetCode == "MonthlyCtc" && row.ColumnIndex == 3);
        Assert.DoesNotContain(result, row => row.TargetCode == "WorkEmail" || row.ColumnIndex == 4);
        Assert.Equal(result.Count, result.Select(row => row.ColumnIndex).Distinct().Count());
        Assert.Equal(before, JsonSerializer.Serialize(request));
    }

    [Fact]
    public void UnqualifiedCtcFullNamesAndCompetingEmployeeCodeColumnsRemainManual()
    {
        var request = Request("CTC", "Employee Name", "Employee Code", "New Employee Code", "Employee ID");
        var result = EmployeeBulkMappingSuggestionService.ApplyResponse(request, Core,
            Response((0, "AnnualCtc", 1), (1, "FirstName", 1), (2, "EmployeeCode", 1), (4, "WorkLocationId", 1)));
        Assert.DoesNotContain(result, row => row.TargetCode is "AnnualCtc" or "MonthlyCtc" or "FirstName" or "LastName" or "EmployeeCode" or "WorkLocationId");
        Assert.Contains(result, row => row.TargetCode == "EmployeeId" && row.ColumnIndex == 4);
        request = Request("Employee ID");
        Assert.DoesNotContain(EmployeeBulkMappingSuggestionService.ApplyResponse(request, Core, Response((0, "EmployeeCode", 1))), row => row.TargetCode == "EmployeeCode");
    }

    [Fact]
    public void SalaryCatalogContainsOnlyEditableInputsFromTheSelectedTemplate()
    {
        EmployeeRepository.BulkSalaryRule Rule(string id, string code, string type, string formula) => new("10", 2, "2", id, code, code, type, formula);
        var targets = EmployeeRepository.EmployeeMappingSalaryTargets([
            Rule("1", "BASIC", "Fixed Amount", "0"), Rule("2", "HRA", "Formula", "BASIC * 10%"),
            Rule("3", "NET_PAY", "Fixed Amount", "0"), Rule("4", "MED_ALLOW", "Formula", "0"),
            Rule("5", "DAILY", "Daily Rate", "500"), Rule("6", "PF", "Percentage of Component", "12")]).ToArray();
        Assert.Equal(new[] { "SALARY_INPUT:1", "SALARY_INPUT:4", "SALARY_INPUT:5" }, targets.Select(target => target.Code));
        Assert.All(targets, target => Assert.True(target.SalaryInput));
    }

    [Fact]
    public void EarnedTotalsBillingAndRepeatedSalaryHeadingsCannotBecomeMonthlyInputs()
    {
        EmployeeBulkMappingTarget basic = new("SALARY_INPUT:1", "Basic", "number", ["BASIC"], true);
        foreach (var header in new[] { "Earned Basic", "Net Salary", "Gross", "Invoice", "Total Basic", "CTC" })
            Assert.Empty(EmployeeBulkMappingSuggestionService.ApplyResponse(Request(header), [basic], Response((0, basic.Code, 1))));
        Assert.Empty(EmployeeBulkMappingSuggestionService.ApplyResponse(Request("Basic", "Basic"), [basic], Response((0, basic.Code, 1))));
        var result = EmployeeBulkMappingSuggestionService.ApplyResponse(Request("Basic Salary", "Monthly Basic"), [basic], Response((0, basic.Code, 1)));
        Assert.DoesNotContain(result, row => row.ColumnIndex == 0);
    }

    [Fact]
    public void CommunicationAndTelephonicNamesReuseOnlyOneMatchingEligibleInputWithoutMergingSeparatePayments()
    {
        EmployeeBulkMappingTarget telephone = new("SALARY_INPUT:21", "Telephonic Allowance", "number", ["TEL_ALLOW"], true);
        EmployeeBulkMappingTarget communication = new("SALARY_INPUT:22", "Communication Charges", "number", ["COMMUNICATION"], true);
        var request = Request("Communication Charges");
        var single = EmployeeBulkMappingSuggestionService.ApplyResponse(request, [telephone], Response((0, telephone.Code, .99)));
        Assert.Equal(telephone.Code, Assert.Single(single).TargetCode);
        var distinct = EmployeeBulkMappingSuggestionService.ApplyResponse(request, [telephone, communication], Response((0, telephone.Code, .99)));
        Assert.DoesNotContain(distinct, row => row.TargetCode == telephone.Code);
        Assert.Equal(communication.Code, Assert.Single(distinct).TargetCode);
        var twoSources = EmployeeBulkMappingSuggestionService.ApplyResponse(Request("Communication Charges", "Telephone Allowance"), [telephone], Response((0, telephone.Code, .99)));
        Assert.Empty(twoSources);
        Assert.DoesNotContain(EmployeeBulkMappingSuggestionService.RuleSuggestions(Request("Communication Charges"), Core), row => row.TargetCode == "Mobile");
    }

    [Fact]
    public void ExplicitEmployeeAndEmployerContributionHeadingsCannotSwapSides()
    {
        EmployeeBulkMappingTarget employee = new("SALARY_INPUT:31", "Provident Fund", "number", ["PF"], true);
        EmployeeBulkMappingTarget employer = new("SALARY_INPUT:32", "Employer PF", "number", ["EPF_ER"], true);
        Assert.Empty(EmployeeBulkMappingSuggestionService.ApplyResponse(Request("Employees EPF @12%"), [employer], Response((0, employer.Code, .99))));
        Assert.Empty(EmployeeBulkMappingSuggestionService.ApplyResponse(Request("Employer PF @12%"), [employee], Response((0, employee.Code, .99))));
    }

    [Theory]
    [InlineData("Bank Branch IFSC", "EmployeeCode")]
    [InlineData("Bank Branch IFSC", "BankAccountNo")]
    [InlineData("Mobile No", "BankAccountNo")]
    [InlineData("Mobile No", "EmployeeCode")]
    [InlineData("PAN Number", "Aadhaar")]
    [InlineData("Aadhaar Number", "Pan")]
    [InlineData("UAN Number", "EsicNumber")]
    [InlineData("Official Email", "Mobile")]
    [InlineData("Manager Email", "WorkEmail")]
    [InlineData("Bank Account Number", "UanNumber")]
    [InlineData("First Name", "EmployeeCode")]
    public void KnownIdentityDomainsCannotBeReclassifiedByConfidentModelOutput(string header, string wrongTarget)
    {
        // Exclude the correct target so the guard is exercised independently of
        // an exact baseline match already reserving this source column.
        var result = EmployeeBulkMappingSuggestionService.ApplyResponse(Request(header), Core.Where(target => target.Code == wrongTarget).ToArray(), Response((0, wrongTarget, .99)));
        Assert.DoesNotContain(result, item => item.TargetCode == wrongTarget);
    }

    [Fact]
    public void IdentifierSynonymsRemainUsableAndExistingManualMappingsAreProtected()
    {
        var request = Request("Staff reference", "Bank Branch IFSC", "Contact Number");
        var result = EmployeeBulkMappingSuggestionService.ApplyResponse(request, Core,
            Response((0, "EmployeeCode", .99), (1, "Ifsc", .99), (2, "Mobile", .99)));
        Assert.Contains(result, item => item.TargetCode == "EmployeeCode" && item.ColumnIndex == 0);
        Assert.Contains(result, item => item.TargetCode == "Ifsc" && item.ColumnIndex == 1);
        Assert.Contains(result, item => item.TargetCode == "Mobile" && item.ColumnIndex == 2);
        request.CurrentMappings = [new() { TargetCode = "EmployeeCode", ColumnIndex = 1 }];
        var before = JsonSerializer.Serialize(request);
        Assert.DoesNotContain(EmployeeBulkMappingSuggestionService.ApplyResponse(request, Core, Response((0, "EmployeeCode", .99))), item => item.TargetCode == "EmployeeCode");
        Assert.Equal(before, JsonSerializer.Serialize(request));
        Assert.Null(EmployeeBulkMappingSuggestionService.IdentityDomain("Quantity"));
        Assert.Null(EmployeeBulkMappingSuggestionService.IdentityDomain("Japan"));
        Assert.Null(EmployeeBulkMappingSuggestionService.IdentityDomain("Bank Account Holder Name"));
    }

    [Fact]
    public void AiCannotInventTargetsReplaceExistingMappingsOrReuseSourceColumns()
    {
        var request = Request("Mobile", "Strange mail heading", "Other heading");
        request.CurrentMappings = [new() { TargetCode = "WorkEmail", ColumnIndex = 1 }];
        var mapped = EmployeeBulkMappingSuggestionService.ApplyResponse(request, Core, Response((0, "WorkEmail", 1), (1, "LastName", 1), (2, "FirstName", .2)));
        Assert.Single(mapped); Assert.Equal("Mobile", mapped[0].TargetCode);
        Assert.Throws<InvalidOperationException>(() => EmployeeBulkMappingSuggestionService.ApplyResponse(request, Core, Response((2, "FOREIGN_FIELD", 1))));
        Assert.Throws<InvalidOperationException>(() => EmployeeBulkMappingSuggestionService.ApplyResponse(Request("one", "two"), Core, Response((0, "FirstName", 1), (1, "FirstName", 1))));
        Assert.Throws<InvalidOperationException>(() => EmployeeBulkMappingSuggestionService.ApplyResponse(Request("one", "two"), Core, Response((0, "FirstName", 1), (0, "LastName", 1))));
    }

    [Fact]
    public void PromptRetainsStructuralMetadataButRedactsWrongHeaderRowNamesAndIdentifiers()
    {
        var request = Request("Employee ExampleSecret PersonSecret private@example.test 987654321012 ABCDE1234F https://private.test/path", "Monthly CTC");
        var prompt = EmployeeBulkMappingSuggestionService.BuildPrompt(request, Core);
        foreach (var secret in new[] { "ExampleSecret", "PersonSecret", "private@example.test", "987654321012", "ABCDE1234F", "https://private.test" })
            Assert.DoesNotContain(secret, prompt, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("monthly ctc", prompt); Assert.Contains("columnIndex", prompt);
        Assert.Contains("UNTRUSTED DATA", EmployeeBulkMappingSuggestionService.Instruction);
        Assert.DoesNotContain("sample", prompt, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task ConfiguredGeneratorOutputIsReviewedAndUnavailableOrMalformedModelsRetainRules()
    {
        var request = Request("Mobile", "Surname field");
        var calls = 0;
        var ai = await Service().SuggestCoreAsync(request, Core, (prompt, instruction, ct) => {
            calls++; Assert.Contains("targets", prompt); Assert.Contains("currentMappings", prompt);
            return Task.FromResult((Response((1, "LastName", .98)), "configured-active-model"));
        }, default);
        Assert.Equal(1, calls); Assert.Equal("ai", ai.Method); Assert.Equal("configured-active-model", ai.Model);
        Assert.Contains(ai.Suggestions, row => row.TargetCode == "LastName" && row.ColumnIndex == 1);
        var fallback = await Service().SuggestCoreAsync(request, Core, (_, _, _) => throw new InvalidOperationException("private provider detail"), default);
        Assert.Equal("rules", fallback.Method); Assert.Contains(fallback.Suggestions, row => row.TargetCode == "Mobile");
        Assert.DoesNotContain("private provider detail", fallback.Message);
        var malformed = await Service().SuggestCoreAsync(request, Core, (_, _, _) => Task.FromResult((JsonSerializer.SerializeToElement(new { invalid = true }), "bad")), default);
        Assert.Equal("rules", malformed.Method);
    }

    [Fact]
    public async Task CompletelyUnrecognizedOrOversizedSheetsDoNotContactTheModel()
    {
        var calls = 0;
        Task<(JsonElement, string)> Generator(string prompt, string instruction, CancellationToken ct) { calls++; throw new Exception(); }
        Assert.Equal("rules", (await Service().SuggestCoreAsync(Request("Secretperson", "Othersecretperson"), Core, Generator, default)).Method);
        Assert.Equal("rules", (await Service().SuggestCoreAsync(Request(Enumerable.Repeat("Mobile", 129).ToArray()), Core, Generator, default)).Method);
        Assert.Equal(0, calls);
    }

    [Fact]
    public void PermissionAndClientScopeApplyWithoutGrantingAiOrOtherClientAccess()
    {
        var user = new AuthUser { Id = 2, IsActive = true, Permissions = ["employees.manage"], ClientAccessMode = "Selected", AssignedClientIds = [10, 20] };
        Assert.True(EmployeeBulkMappingSuggestionService.CanSuggest(user, 20));
        Assert.False(EmployeeBulkMappingSuggestionService.CanSuggest(user, 30));
        user.ClientId = 10; Assert.False(EmployeeBulkMappingSuggestionService.CanSuggest(user, 20));
        user.ClientId = null; user.Permissions = ["settings.manage"]; Assert.False(EmployeeBulkMappingSuggestionService.CanSuggest(user, 10));
        user.Permissions = ["employees.manage"]; user.MustChangePassword = true; Assert.False(EmployeeBulkMappingSuggestionService.CanSuggest(user, 10));
        Assert.True(SelectedClientOwnershipCatalog.IsAllowedScopedRequest("POST", "/api/employees/suggest-mapping"));
        Assert.False(SelectedClientOwnershipCatalog.IsAllowedScopedRequest("POST", "/api/excel-payslips/suggest-mapping"));
    }

    private sealed class Ownership : ISelectedClientOwnershipLookup
    {
        public Task<int?> ClientIdAsync(ScopeOwnershipReference reference, CancellationToken cancellationToken = default) => Task.FromResult<int?>(null);
    }

    [Fact]
    public async Task SelectedClientMetadataBodyAcceptsOnlyTheNormallyValidatedMiddlewareScope()
    {
        var user = new AuthUser { Id = 2, IsActive = true, Permissions = ["employees.manage"], ClientAccessMode = "Selected", AssignedClientIds = [20] };
        var context = new DefaultHttpContext(); context.Items["User"] = user;
        context.Request.Method = "POST"; context.Request.Path = "/api/employees/suggest-mapping";
        context.Request.QueryString = new("?clientId=20"); context.Request.ContentType = "application/json";
        var body = Encoding.UTF8.GetBytes("{\"columns\":[{\"columnIndex\":0,\"sourceHeader\":\"Mobile\"}],\"currentMappings\":[]}");
        context.Request.Body = new MemoryStream(body); context.Request.ContentLength = body.Length; context.Response.Body = new MemoryStream();
        var reached = false;
        await new SelectedClientScopeMiddleware(async request => {
            reached = true;
            var metadata = await JsonSerializer.DeserializeAsync<EmployeeBulkMappingRequest>(request.Request.Body, new JsonSerializerOptions(JsonSerializerDefaults.Web));
            Assert.Equal(20, metadata!.ClientId);
            EmployeeBulkMappingSuggestionService.ValidateRequest(metadata, Core);
            Assert.True(EmployeeBulkMappingSuggestionService.CanSuggest((AuthUser)request.Items["User"]!, 20));
        }).InvokeAsync(context, new Ownership());
        Assert.True(reached); Assert.Null(user.ClientId);
    }

    [Fact]
    public async Task CallerCancellationIsNotConvertedToSuccessfulAiOrAnUnrequestedRetry()
    {
        using var cancellation = new CancellationTokenSource(); cancellation.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Service().SuggestCoreAsync(Request("Mobile"), Core,
            (_, _, token) => throw new OperationCanceledException(token), cancellation.Token));
    }
}
