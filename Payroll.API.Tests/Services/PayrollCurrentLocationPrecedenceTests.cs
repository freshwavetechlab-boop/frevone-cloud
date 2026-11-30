using System.Collections;
using System.Reflection;
using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

/// <summary>Exercises the real source-store selector and native managed payroll body without a database.</summary>
public sealed class PayrollCurrentLocationPrecedenceTests
{
    private static readonly Type EmployeeType = typeof(PayRunRepository).GetNestedType("PayRunSourceEmployee", BindingFlags.NonPublic)!;
    private const string Month = "2030-01";
    private static void Set(object target, string name, object? value) => target.GetType().GetProperty(name)!.SetValue(target, value);
    private static T Get<T>(object target, string name) => (T)target.GetType().GetProperty(name)!.GetValue(target)!;
    private static object Employee(bool bulk = true, string template = "Main")
    {
        var employee = Activator.CreateInstance(EmployeeType)!;
        Set(employee, "Id", 7); Set(employee, "ClientId", 42); Set(employee, "EmployeeCode", "SYNTHETIC-7");
        Set(employee, "SalaryStructureId", template); Set(employee, "IsBulkSalaryInput", bulk); Set(employee, "EffectiveSalaryHistoryId", 77L);
        Set(employee, "AnnualCtc", 480000m); Set(employee, "WorkLocationId", 10); Set(employee, "HasPersonalDetails", true);
        var inputs = new Dictionary<string, decimal> { ["1"] = 31000, ["2"] = 9000, ["3"] = 1000, ["4"] = 500 };
        Set(employee, "SalaryComponents", inputs); Set(employee, "SalaryJson", JsonSerializer.Serialize(inputs));
        Set(employee, "LocationParts", new PayrollLocationPartPeriod { ClientId = 42, EmployeeId = 7, PayPeriod = Month,
            Parts = [new() { SalaryStructureId = "old-source", SalaryInputs = new() { ["1"] = 99999 } }] });
        return employee;
    }
    private static object[] Select(object employee, bool current)
    {
        var list = (IList)Activator.CreateInstance(typeof(List<>).MakeGenericType(EmployeeType))!; list.Add(employee);
        return ((IList)typeof(PayRunRepository).GetMethod("SelectLocationStoreEmployees", BindingFlags.Static | BindingFlags.NonPublic)!
            .Invoke(null, [list, current])!).Cast<object>().ToArray();
    }
    private static ManualLocationAttendanceRow Days(int location, int from, int through) => new() { EmployeeId = 7,
        WorkLocationId = location, PayrollDivisor = 31, ApplicableDays = Enumerable.Range(1, 31).ToList(),
        Days = Enumerable.Range(1, 31).ToDictionary(day => day, day => day >= from && day <= through ? "P" : "N/A") };
    private static void ManagedAttendance(object employee, List<ManualLocationAttendanceRow> rows)
    {
        var proof = new ManualLocationAttendanceDocument { ClientId = 42, Month = Month, Rows = rows, EmployeePolicyVersions = new() { [7] = "current-proof" } };
        ManualLocationAttendance.RequireCurrentPolicy(proof, new Dictionary<int, string> { [7] = "current-proof" });
        var contextType = typeof(PayRunRepository).GetNestedType("ManagedLocationSalaryContext", BindingFlags.NonPublic)!;
        var context = Activator.CreateInstance(contextType)!;
        Set(context, "Rules", new LocationSalaryRulesDocument { ClientId = 42, FormulaRulesEnabled = true, Rules = [
            new() { Id = "a", ComponentId = "2", WorkLocationId = 10, CalculationType = "Formula", Formula = "BASIC*20%" },
            new() { Id = "b", ComponentId = "2", WorkLocationId = 20, CalculationType = "Formula", Formula = "BASIC*10%" }] });
        Set(context, "Locations", new Dictionary<int, WorkLocation> { [10] = new() { Id = 10, ClientId = 42, Name = "A" }, [20] = new() { Id = 20, ClientId = 42, Name = "B" } });
        Set(context, "SavedRows", rows); Set(employee, "ManagedLocationContext", context); Set(employee, "ManagedLocationMonth", Month);
    }
    private static PayRunEmployee Calculate(object employee, decimal days)
    {
        var components = new[] { ("1", "BASIC", "Earning", true), ("2", "HRA", "Earning", true),
            ("3", "PHONE", "Earning", true), ("4", "RECOVERY", "Deduction", false) }
            .Select(item => new { id = item.Item1, code = item.Item2, name = item.Item2, category = item.Item3,
                proRata = item.Item4, active = true, calculationType = "Fixed Amount", value = "0", formula = "", statutoryType = "None", priority = int.Parse(item.Item1), payType = "Fixed Pay" }).ToArray();
        var setup = JsonSerializer.Serialize(new { salaryComponents = components, salaryStructures = new[] {
            new { id = "Main", clientId = "42", name = "Current", active = true, lines = components.Select(component => new { componentId = component.id, value = "0" }) } } });
        try { return (PayRunEmployee)typeof(PayRunRepository).GetMethod("BuildEmployee", BindingFlags.Static | BindingFlags.NonPublic)!
            .Invoke(null, [0, employee, setup, Month, 31, days, days, Array.Empty<PayrollAdjustment>(), 0m, 0m, -1m, false, "TDS"])!; }
        catch (TargetInvocationException error) { throw error.InnerException!; }
    }
    private static decimal Amount(PayRunEmployee result, string code)
    {
        using var details = JsonDocument.Parse(result.DetailsJson);
        return details.RootElement.EnumerateArray().Single(line => line.GetProperty("Id").GetString() == code).GetProperty("amount").GetDecimal();
    }
    private static InvalidOperationException LegacyGuard() => Assert.Throws<InvalidOperationException>(() => PayRunRepository.ReadLocationPartPeriods([], [
        new() { AssignmentId = new('a', 32), EmployeeId = 7, ClientId = 42, Status = "Active", ConfigurationEffectiveFrom = "2029-10-01" }
    ], new Dictionary<int, int> { [7] = 42 }, Month));

    [Fact]
    public void Normal_dated_main_inputs_skip_old_source_store_and_use_complete_saved_manual_parts_once()
    {
        var employee = Employee(); var old = Get<PayrollLocationPartPeriod>(employee, "LocationParts"); var before = JsonSerializer.Serialize(old);
        Assert.True(Get<bool>(employee, "UsesExplicitTemplateInputs")); Assert.Null(EmployeeType.GetProperty("SalaryInputTemplateId")!.GetValue(employee));
        Assert.Empty(Select(employee, true)); Assert.Null(EmployeeType.GetProperty("LocationParts")!.GetValue(employee));
        var days = new List<ManualLocationAttendanceRow> { Days(10, 1, 16), Days(20, 17, 31) };
        Assert.True(Assert.Single(ManualLocationAttendance.Validate(Month, days)).Complete);
        ManagedAttendance(employee, days); var result = Calculate(employee, 31);
        Assert.Equal(31000m, Amount(result, "BASIC")); Assert.Equal(4700m, Amount(result, "HRA"));
        Assert.Equal(36700m, result.GrossPay); Assert.Equal(500m, result.StatutoryDeductions); Assert.Equal(36200m, result.NetPay);
        var parts = Get<PayrollLocationPartPeriod>(employee, "LocationParts"); Assert.Equal("MainLocationRules", parts.Origin);
        Assert.Equal(new[] { 16m, 15m }, parts.Parts.Select(part => part.PayableDays));
        Assert.All(parts.Parts, part => Assert.Equal("Main", part.SalaryStructureId)); Assert.Equal(before, JsonSerializer.Serialize(old));
    }

    [Fact]
    public void Normal_dated_main_inputs_still_reject_incomplete_first_sixteen_days()
    {
        var employee = Employee(); Assert.Empty(Select(employee, true));
        var rows = new List<ManualLocationAttendanceRow> { Days(10, 1, 16) };
        Assert.False(Assert.Single(ManualLocationAttendance.Validate(Month, rows)).Complete);
        ManagedAttendance(employee, rows);
        Assert.Contains("Location attendance is pending", Assert.Throws<InvalidOperationException>(() => Calculate(employee, 16)).Message);
    }

    [Fact]
    public void Historical_and_direct_source_path_keeps_bulk_history_allocations_and_the_original_missing_allocation_guard()
    {
        var employee = Employee(); var old = Get<PayrollLocationPartPeriod>(employee, "LocationParts");
        Assert.Same(employee, Assert.Single(Select(employee, false))); Assert.Same(old, Get<PayrollLocationPartPeriod>(employee, "LocationParts"));
        Assert.Contains("attendance allocations for this payroll month", LegacyGuard().Message);
    }

    [Fact]
    public void Ordinary_no_policy_salary_is_not_promoted_to_explicit_main_by_a_template_label()
    {
        var employee = Employee(false); var old = Get<PayrollLocationPartPeriod>(employee, "LocationParts");
        Assert.False(Get<bool>(employee, "UsesExplicitTemplateInputs")); Assert.Same(employee, Assert.Single(Select(employee, true)));
        Assert.Same(old, Get<PayrollLocationPartPeriod>(employee, "LocationParts")); Assert.Contains("attendance allocations", LegacyGuard().Message);
    }

    [Fact]
    public void Managed_days_cannot_invent_a_missing_template_assignment()
    {
        var employee = Employee(template: ""); Assert.Empty(Select(employee, true));
        ManagedAttendance(employee, [Days(10, 1, 31)]);
        Assert.Contains("Select one active Main salary template", Assert.Throws<InvalidOperationException>(() => Calculate(employee, 31)).Message);
    }

    [Fact]
    public void Current_manual_policy_proof_remains_required_and_zero_inputs_do_not_restore_old_source_amounts()
    {
        var document = new ManualLocationAttendanceDocument { ClientId = 42, Month = Month, Rows = [Days(10, 1, 31)], EmployeePolicyVersions = new() { [7] = "old" } };
        Assert.Throws<InvalidOperationException>(() => ManualLocationAttendance.RequireCurrentPolicy(document, new Dictionary<int, string> { [7] = "current" }));
        var employee = Employee(); Assert.Empty(Select(employee, true));
        var zeros = new Dictionary<string, decimal> { ["1"] = 0, ["2"] = 0, ["3"] = 0, ["4"] = 0 };
        Set(employee, "SalaryComponents", zeros); Set(employee, "SalaryJson", JsonSerializer.Serialize(zeros));
        ManagedAttendance(employee, [Days(10, 1, 31)]); var result = Calculate(employee, 31);
        Assert.Equal(0m, result.GrossPay); Assert.Equal(0m, result.NetPay);
    }
}
