using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class LocationSalaryRulesTests
{
    private const int Client = 912;
    private static readonly string Setup = JsonSerializer.Serialize(new
    {
        salaryComponents = new[]
        {
            new { id = "1", code = "BASIC", name = "Basic", active = true },
            new { id = "2", code = "HRA", name = "HRA", active = true },
            new { id = "3", code = "TRAVEL", name = "Travel", active = true }
        },
        salaryStructures = new[]
        {
            new { id = "main", clientId = Client.ToString(), active = true, lines = new[] { new { componentId = "1" }, new { componentId = "2" } } },
            new { id = "other", clientId = "913", active = true, lines = new[] { new { componentId = "1" }, new { componentId = "2" } } }
        }
    });

    private static SaveLocationSalaryRulesRequest Request() => new()
    {
        Locations = [new() { WorkLocationId = 4, CityCategory = "Metro" }, new() { WorkLocationId = 5, CityCategory = "NonMetro" }],
        Rules = [new() { Id = "hra-metro", ComponentId = "2", CityCategory = "Metro", CalculationType = "Percent", Value = 20, BaseComponentCode = "BASIC" }],
        Bindings = [new() { TemplateId = "main", ComponentId = "2", Source = "LocationRule", Scope = "PerLocation" }]
    };
    private static LocationSalaryRulesDocument Document(SaveLocationSalaryRulesRequest request) => new()
        { ClientId = Client, Revision = 1, Locations = request.Locations, Rules = request.Rules, Bindings = request.Bindings };

    [Fact]
    public void Exact_location_zero_overrides_category_and_never_falls_back_to_percentage()
    {
        var request = Request();
        request.Rules.Add(new() { Id = "hra-exact", ComponentId = "2", WorkLocationId = 4, CalculationType = "Percent", Value = 0 });
        LocationSalaryRules.Validate(request, Client, Setup, [4, 5]);
        var resolved = LocationSalaryRules.Resolve(Document(request), "main", "2", 4);
        Assert.Equal(0, resolved!.Rule.Value);
        Assert.Equal("hra-exact", resolved.Rule.Id);
        Assert.Equal("Metro", resolved.CityCategory);
    }

    [Fact]
    public void Missing_rule_raises_actionable_error_instead_of_zero_or_another_location()
    {
        var document = Document(Request());
        var error = Assert.Throws<InvalidOperationException>(() => LocationSalaryRules.Resolve(document, "main", "2", 5));
        Assert.Contains("no salary rule", error.Message);
        Assert.Null(LocationSalaryRules.Resolve(document, "main", "1", 5));
        document.Bindings[0].Source = "Template";
        Assert.Null(LocationSalaryRules.Resolve(document, "main", "2", 4));
    }

    [Fact]
    public void Category_fallback_is_case_insensitive_and_inactive_exact_rule_does_not_override_it()
    {
        var request = Request(); request.Locations[0].CityCategory = "metro";
        request.Rules.Add(new() { Id = "inactive", ComponentId = "2", WorkLocationId = 4, CalculationType = "Percent", Value = 0, Active = false });
        LocationSalaryRules.Validate(request, Client, Setup, [4, 5]);
        Assert.Equal(20, LocationSalaryRules.Resolve(Document(request), "main", "2", 4)!.Rule.Value);
    }

    [Theory]
    [InlineData("MonthlyAmount", 0)] [InlineData("DailyRate", 700.1256)] [InlineData("Percent", 10.1234)]
    public void Explicit_zero_and_four_place_rates_are_kept_exact(string kind, decimal amount)
    {
        var request = Request(); var rule = request.Rules[0]; rule.CalculationType = kind; rule.Value = amount; rule.BaseComponentCode = null;
        LocationSalaryRules.Validate(request, Client, Setup, [4, 5]);
        Assert.Equal(amount, LocationSalaryRules.Resolve(Document(request), "main", "2", 4)!.Rule.Value);
    }

    [Theory]
    [InlineData("Formula", 20)] [InlineData("Percent", -1)] [InlineData("Percent", 1001)] [InlineData("DailyRate", 0.12345)]
    public void Formula_overrides_invalid_ranges_and_implicit_rounding_are_rejected(string kind, decimal amount)
    {
        var request = Request(); request.Rules[0].CalculationType = kind; request.Rules[0].Value = amount;
        Assert.Throws<InvalidOperationException>(() => LocationSalaryRules.Validate(request, Client, Setup, [4, 5]));
    }

    [Fact]
    public void Blank_rule_is_missing_not_zero()
    {
        var request = Request(); request.Rules[0].Value = null;
        Assert.Throws<InvalidOperationException>(() => LocationSalaryRules.Validate(request, Client, Setup, [4, 5]));
    }

    [Fact]
    public void Rules_and_bindings_cannot_reference_other_client_locations_templates_or_absent_components()
    {
        var request = Request(); request.Rules[0].WorkLocationId = 400; request.Rules[0].CityCategory = null;
        Assert.Throws<InvalidOperationException>(() => LocationSalaryRules.Validate(request, Client, Setup, [4, 5]));
        request = Request(); request.Bindings[0].TemplateId = "other";
        Assert.Throws<InvalidOperationException>(() => LocationSalaryRules.Validate(request, Client, Setup, [4, 5]));
        request = Request(); request.Bindings[0].ComponentId = "3";
        Assert.Throws<InvalidOperationException>(() => LocationSalaryRules.Validate(request, Client, Setup, [4, 5]));
        request = Request(); request.Rules[0].BaseComponentCode = "TRAVEL";
        Assert.Throws<InvalidOperationException>(() => LocationSalaryRules.Validate(request, Client, Setup, [4, 5]));
    }

    [Fact]
    public void Duplicate_selector_is_not_arbitrarily_resolved()
    {
        var request = Request(); request.Rules.Add(new() { Id = "copy", ComponentId = "2", CityCategory = "metro", CalculationType = "Percent", Value = 30 });
        Assert.Throws<InvalidOperationException>(() => LocationSalaryRules.Validate(request, Client, Setup, [4, 5]));
        Assert.Throws<InvalidOperationException>(() => LocationSalaryRules.Resolve(Document(request), "main", "2", 4));
    }

    [Fact]
    public void Catalogue_exposes_non_cash_rate_operand_without_adding_salary_component()
    {
        var document = Document(Request());
        var operands = LocationSalaryRules.OperandDefinitions(document, "main", new Dictionary<string, string> { ["2"] = "HRA" });
        var operand = Assert.Single(operands);
        Assert.Equal("LOCATION_HRA_RATE", operand.Token); Assert.Equal("PercentPoints", operand.Unit); Assert.Equal("2", operand.ComponentId);
        Assert.Equal("LOCATION_TRAVEL_VALUE", LocationSalaryRules.OperandToken("travel", "MonthlyAmount"));
        Assert.Empty(LocationSalaryRules.OperandDefinitions(document, "other", new Dictionary<string, string> { ["2"] = "HRA" }));
    }

    [Fact]
    public void New_template_declaration_uses_exact_configured_rule_component_without_requiring_a_binding()
    {
        var document = Document(Request()); document.Bindings.Clear();
        var actualCodes = new Dictionary<string, string> { ["1"] = "BASIC", ["2"] = "HRA" };
        Assert.Equal("LOCATION_HRA_RATE", Assert.Single(LocationSalaryRules.DeclaredOperandDefinitions(document, actualCodes, ["1", "2"])).Token);
        Assert.Empty(LocationSalaryRules.DeclaredOperandDefinitions(document, actualCodes, ["1"]));
        document.Rules[0].Active = false;
        Assert.Empty(LocationSalaryRules.DeclaredOperandDefinitions(document, actualCodes));
    }

    [Fact]
    public void Location_formula_requires_an_exact_trusted_declaration_and_valid_syntax()
    {
        var tokens = LocationSalaryRules.DeclaredOperandTokens(Document(Request()), new Dictionary<string, string> { ["2"] = "HRA" }, ["2"]);
        LocationSalaryRules.RequireDeclaredOperands(["BASIC * LOCATION_HRA_RATE / 100"], tokens);
        Assert.Throws<InvalidOperationException>(() => LocationSalaryRules.RequireDeclaredOperands(["BASIC * LOCATION_HRA_RATE / 100"], null));
        Assert.Throws<InvalidOperationException>(() => LocationSalaryRules.RequireDeclaredOperands(["BASIC * LOCATION_MADEUP_RATE / 100"], tokens));
        Assert.Throws<InvalidOperationException>(() => LocationSalaryRules.RequireDeclaredOperands(["BASIC * (LOCATION_HRA_RATE / 100"], tokens));
    }

    [Fact]
    public void Caller_component_codes_cannot_mint_reserved_location_catalogue_operands()
    {
        Assert.Throws<InvalidOperationException>(() => PayrollValueCatalogue.Build(new([new("2", "LOCATION_HRA_RATE", "Not an authoritative rate", true)])));
    }

    [Theory] [InlineData("LOCATION_ALLOWANCE")] [InlineData("LOCATION_PAY")]
    public void Ordinary_existing_location_prefixed_components_remain_valid(string code)
    {
        Assert.Contains(PayrollValueCatalogue.Build(new([new("7", code, "Location allowance", true)])), d => d.Token == code);
        var snapshot = new PayrollReviewSnapshot("Template", Client, "", 1200,
            [new("7", code, "Earning", "Regular Earning", "None", "Fixed Amount", "100", "", "", true, true, true, 10, "Fixed Pay")], [new("7")]);
        PayrollAdvisorService.Validate(snapshot);
        Assert.All(PayrollAdvisorService.Check(snapshot).Scenarios, scenario => Assert.Null(scenario.Error));
        Assert.Empty(LocationSalaryRules.ReferencedOperands([code + "*10%"]));
    }

    [Fact]
    public void Same_component_cannot_mix_active_amount_rate_and_percentage_units_across_locations()
    {
        var request = Request();
        request.Rules.Add(new() { Id = "hra-nonmetro", ComponentId = "2", CityCategory = "NonMetro", CalculationType = "MonthlyAmount", Value = 1000 });
        var error = Assert.Throws<InvalidOperationException>(() => LocationSalaryRules.Validate(request, Client, Setup, [4, 5]));
        Assert.Contains("one input type", error.Message);
        request.Rules[1].Active = false;
        LocationSalaryRules.Validate(request, Client, Setup, [4, 5]);
        request.Rules[1].CalculationType = "Percent"; request.Rules[1].Value = 10; request.Rules[1].Active = true;
        LocationSalaryRules.Validate(request, Client, Setup, [4, 5]);
    }

    [Fact]
    public void Advisor_validates_declared_location_formula_without_claiming_calculation_from_an_invented_rate()
    {
        var components = new List<PayrollReviewComponent>
        {
            new("1", "BASIC", "Earning", "Regular Earning", "None", "Fixed Amount", "31000", "", "", true, true, true, 10, "Fixed Pay"),
            new("2", "HRA", "Earning", "Regular Earning", "None", "Formula", "0", "", "", true, true, true, 20, "Fixed Pay")
        };
        var snapshot = new PayrollReviewSnapshot("Template", Client, "", 372000, components,
            [new("1", "31000", "", "Fixed Amount"), new("2", "0", "BASIC*LOCATION_HRA_RATE/100", "Formula")]);
        var tokens = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "LOCATION_HRA_RATE" };
        Assert.Throws<InvalidOperationException>(() => PayrollAdvisorService.Validate(snapshot));
        PayrollAdvisorService.Validate(snapshot, tokens);
        var report = PayrollAdvisorService.Check(snapshot, tokens);
        Assert.All(report.Scenarios, s => { Assert.Empty(s.Amounts); Assert.Contains("Select a work location", s.Error); });
    }

    [Fact]
    public void Stale_revision_is_conflict_and_does_not_merge_over_another_users_changes()
    {
        LocationSalaryRules.RequireRevision(5, 5);
        Assert.Throws<System.Data.DBConcurrencyException>(() => LocationSalaryRules.RequireRevision(5, 4));
        Assert.Throws<System.Data.DBConcurrencyException>(() => LocationSalaryRules.RequireRevision(1, 0));
    }

    [Fact]
    public void Unlink_removes_only_reviewed_template_component_binding_and_retains_all_shared_rules_and_other_bindings()
    {
        var document = Document(Request());
        document.Bindings.Add(new() { TemplateId = "another", ComponentId = "2", Source = "LocationRule", Scope = "Monthly" });
        document.Bindings.Add(new() { TemplateId = "main", ComponentId = "1", Source = "Template", Scope = "PerLocation" });
        var rulesBefore = JsonSerializer.Serialize(document.Rules); var locationsBefore = JsonSerializer.Serialize(document.Locations);
        var now = new DateTime(2026, 11, 28, 0, 0, 0, DateTimeKind.Utc);
        LocationSalaryRules.DetachTemplateBinding(document, "main", "2", 77, now);
        Assert.Equal(2, document.Revision); Assert.Equal("77", document.UpdatedBy); Assert.Equal(now, document.UpdatedAtUtc);
        Assert.DoesNotContain(document.Bindings, b => b.TemplateId == "main" && b.ComponentId == "2");
        Assert.Contains(document.Bindings, b => b.TemplateId == "another" && b.ComponentId == "2");
        Assert.Contains(document.Bindings, b => b.TemplateId == "main" && b.ComponentId == "1");
        Assert.Equal(rulesBefore, JsonSerializer.Serialize(document.Rules)); Assert.Equal(locationsBefore, JsonSerializer.Serialize(document.Locations));
        Assert.Throws<InvalidOperationException>(() => LocationSalaryRules.DetachTemplateBinding(document, "main", "2", 77, now));
        Assert.Equal(2, document.Revision);
    }

    [Fact]
    public void Assigned_client_access_and_permissions_both_required()
    {
        var user = new AuthUser { Id = 7, IsActive = true, ClientAccessMode = "Selected", AssignedClientIds = [Client], Permissions = ["settings.manage"] };
        Assert.True(LocationSalaryRules.CanManage(user, Client)); Assert.False(LocationSalaryRules.CanManage(user, Client + 1));
        user.Permissions = ["payroll.run"];
        Assert.True(LocationSalaryRules.CanRead(user, Client)); Assert.False(LocationSalaryRules.CanManage(user, Client));
        user.Permissions = ["attendance.manage"]; Assert.False(LocationSalaryRules.CanRead(user, Client));
        user.MustChangePassword = true; Assert.False(LocationSalaryRules.CanRead(user, Client));
        user.MustChangePassword = false; user.IsActive = false; Assert.False(LocationSalaryRules.CanManage(user, Client));
    }

    [Fact]
    public void Component_dependency_includes_inactive_rules_percentage_guidance_bases_and_template_scope_mappings()
    {
        var document = Document(Request());
        document.Rules[0].Active = false;
        Assert.True(LocationSalaryRules.ReferencesComponent(document, "2", "HRA"));
        Assert.True(LocationSalaryRules.ReferencesComponent(document, "1", "basic"));
        Assert.False(LocationSalaryRules.ReferencesComponent(document, "3", "TRAVEL"));
        document.Rules.Clear();
        Assert.True(LocationSalaryRules.ReferencesComponent(document, "2", "HRA"));
        Assert.False(LocationSalaryRules.ReferencesComponent(document, "1", "BASIC"));
    }
}
