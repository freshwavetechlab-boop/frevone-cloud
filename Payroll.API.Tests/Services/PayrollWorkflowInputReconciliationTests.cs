using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;
using static Payroll.API.Repositories.EmployeeRepository;

namespace Payroll.API.Tests.Services;

/// <summary>Cross-layer pure calculations; these tests never create employees or open a database.</summary>
public sealed class PayrollWorkflowInputReconciliationTests
{
    private static readonly List<string> Headers = ["Employee Code", "Basic [SALARY_INPUT:1]", "HRA [SALARY_INPUT:2]",
        "Phone [SALARY_INPUT:3]", "Recovery [SALARY_INPUT:4]", "Salary Template Id", "Salary Effective From", "Monthly CTC"];
    private static readonly Dictionary<string, int> HeaderMap = new() { ["employeecode"] = 0, ["salarytemplateid"] = 5,
        ["salaryeffectivefrom"] = 6, ["monthlyctc"] = 7 };
    private static List<BulkSalaryRule> Rules() => [new("101", 11, "11", "1", "BASIC", "Basic", "Fixed Amount", "0"),
        new("101", 11, "11", "2", "HRA", "HRA", "Fixed Amount", "0"), new("101", 11, "11", "3", "PHONE", "Phone", "Fixed Amount", "0"),
        new("101", 11, "11", "4", "RECOVERY", "Recovery", "Fixed Amount", "0")];
    private static BulkSalaryPatch Import(string basic = "31000", string hra = "9000", string phone = "1000", string recovery = "500", string monthlyCtc = "40000") =>
        ReadBulkSalaryPatch(["SYNTHETIC-1", basic, hra, phone, recovery, "101", "2030-01-01", monthlyCtc], HeaderMap,
            ReadSalaryInputColumns(Headers), Rules().ToLookup(rule => rule.TemplateId), "insert")!;
    private static PayrollReviewComponent Component(string id, string code, string category = "Earning", bool prorata = true, int priority = 10) =>
        new(id, code, category, category == "Deduction" ? "Regular Deduction" : "Regular Earning", "None", "Fixed Amount", "0", "", "", prorata, true, true, priority, "Fixed Pay");
    private static PayrollSimulationRequest Request(BulkSalaryPatch patch, params PayrollSimulationLocationInput[] locations)
    {
        List<PayrollReviewComponent> components = [Component("1", "BASIC"), Component("2", "HRA", priority: 20),
            Component("3", "PHONE", priority: 30), Component("4", "RECOVERY", "Deduction", false, 40)];
        return new() { Mode = "Template", ClientId = 11, TemplateId = patch.TemplateId, PayPeriod = "2030-01", PayrollDays = 31,
            PresentDays = locations.Sum(location => location.PresentDays), PayableDays = locations.Sum(location => location.PayableDays),
            AnnualCtc = patch.AnnualCtc ?? 0, AmountOverrides = new(patch.Inputs), LocationInputs = locations.ToList(),
            Snapshot = new("Template", 11, "", patch.AnnualCtc ?? 0, components, components.Select(component => new PayrollReviewLine(component.Id)).ToList()) };
    }
    private static LocationSalaryRulesDocument LocationRules() => new() { ClientId = 11, FormulaRulesEnabled = true, Rules = [
        new() { Id = "metro", ComponentId = "2", WorkLocationId = 10, CalculationType = "Formula", Formula = "BASIC*20%" },
        new() { Id = "other", ComponentId = "2", WorkLocationId = 20, CalculationType = "Formula", Formula = "BASIC*10%" }] };
    private static Dictionary<int, WorkLocation> Locations() => new() { [10] = new() { Id = 10, ClientId = 11, Name = "Synthetic A", State = "State A" },
        [20] = new() { Id = 20, ClientId = 11, Name = "Synthetic B", State = "State B" } };
    private static PayrollSimulationResult Calculate(PayrollSimulationRequest request) => PayRunRepository.SimulateManagedTemplate(request, LocationRules(), Locations());
    private static ManualLocationAttendanceRow Attendance(int location, int from, int to) => new() { EmployeeId = 1, WorkLocationId = location,
        PayrollDivisor = 31, ApplicableDays = Enumerable.Range(1, 31).ToList(), Days = Enumerable.Range(1, 31).ToDictionary(day => day, day => day >= from && day <= to ? "P" : "N/A") };

    [Fact]
    public void Before_template_identity_and_monthly_ctc_preflight_do_not_invent_salary_assignment()
    {
        List<string> headers = ["Employee Code", "First Name", "Monthly CTC"];
        List<string> values = ["SYNTHETIC-NEW", "Example", "40000"];
        var workbook = new EmployeeImportWorkbook(new() { ["Employees"] = [headers, values] });
        var row = Assert.Single(BuildImportIdentityPreflightRows(workbook, "insert", []));
        Assert.Empty(row.BlockingReasons); Assert.Null(row.MatchedEmployeeId);
        Assert.DoesNotContain(row.Changes, change => change.Field == "salaryTemplateId");
        var map = new Dictionary<string, int> { ["employeecode"] = 0, ["firstname"] = 1, ["monthlyctc"] = 2 };
        Assert.Equal(480000m, ReadImportAnnualCtc(values, map));
        Assert.Null(ReadBulkSalaryPatch(values, map, [], Array.Empty<BulkSalaryRule>().ToLookup(rule => rule.TemplateId), "insert"));
    }

    [Fact]
    public void Template_inputs_roundtrip_by_stable_id_and_explicit_zero_replaces_only_the_chosen_amount()
    {
        var patch = Import(); Assert.Equal(480000m, patch.AnnualCtc);
        var old = new Dictionary<string, decimal> { ["BASIC"] = 10000, ["2"] = 7000, ["99"] = 25 };
        var merged = MergeBulkSalaryInputs(old, patch, Rules().ToDictionary(rule => rule.ComponentId));
        Assert.Equal(31000m, merged["1"]); Assert.Equal(9000m, merged["2"]); Assert.Equal(25m, merged["99"]);
        Assert.False(merged.ContainsKey("BASIC")); Assert.Equal(10000m, old["BASIC"]);
        Assert.True(TrySalaryMap(JsonSerializer.Serialize(merged), out var exported));
        Assert.Equal(merged.OrderBy(item => item.Key), exported.OrderBy(item => item.Key));
        var corrected = MergeBulkSalaryInputs(exported, Import(basic: "0", hra: "", phone: "", recovery: "", monthlyCtc: ""), Rules().ToDictionary(rule => rule.ComponentId));
        Assert.Equal(0m, corrected["1"]); Assert.Equal(9000m, corrected["2"]); Assert.Equal(1000m, corrected["3"]); Assert.Equal(500m, corrected["4"]);
    }

    [Fact]
    public void First_sixteen_days_are_reviewable_but_not_complete_and_native_whatif_prorates_once()
    {
        var review = Assert.Single(ManualLocationAttendance.Validate("2030-01", [Attendance(10, 1, 16)]));
        Assert.Equal(16m, review.PresentDays); Assert.Equal(16m, review.PayableDays); Assert.False(review.Complete);
        var request = Request(Import(), new PayrollSimulationLocationInput(10, 16, 16)); var before = JsonSerializer.Serialize(request);
        var result = Calculate(request); Assert.True(result.Complete, JsonSerializer.Serialize(result.Issues));
        Assert.Equal(16000m, result.Lines.Single(line => line.Code == "BASIC").Earned);
        Assert.Equal(3200m, result.Lines.Single(line => line.Code == "HRA").Earned);
        Assert.Equal(516.13m, result.Lines.Single(line => line.Code == "PHONE").Earned);
        Assert.Equal(19716.13m, result.Gross); Assert.Equal(500m, result.Deductions); Assert.Equal(19216.13m, result.Net);
        Assert.Equal(before, JsonSerializer.Serialize(request));
    }

    [Fact]
    public void Two_location_days_use_the_same_employee_inputs_and_single_main_with_one_monthly_deduction()
    {
        var review = Assert.Single(ManualLocationAttendance.Validate("2030-01", [Attendance(10, 1, 16), Attendance(20, 17, 31)]));
        Assert.True(review.Complete); Assert.Equal(31m, review.PayableDays);
        var request = Request(Import(), new PayrollSimulationLocationInput(10, 16, 16), new PayrollSimulationLocationInput(20, 15, 15)); var before = JsonSerializer.Serialize(request);
        var result = Calculate(request); Assert.True(result.Complete, JsonSerializer.Serialize(result.Issues));
        Assert.Equal(31000m, result.Lines.Single(line => line.Code == "BASIC").Earned);
        Assert.Equal(4700m, result.Lines.Single(line => line.Code == "HRA").Earned);
        Assert.Equal(1000m, result.Lines.Single(line => line.Code == "PHONE").Earned);
        Assert.Equal(36700m, result.Gross); Assert.Equal(500m, result.Deductions); Assert.Equal(36200m, result.Net);
        Assert.All(result.LocationAllocations!.Parts, part => Assert.Equal("101", part.SalaryStructureId));
        Assert.Equal(before, JsonSerializer.Serialize(request));
    }
}
