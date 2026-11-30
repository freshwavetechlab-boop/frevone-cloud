using System.Collections;
using System.Reflection;
using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class PayrollLocationAttendanceTemplateTests
{
    [Theory]
    [InlineData(null, "old-dated", "source", false)]
    [InlineData("", "old-dated", "source", false)]
    [InlineData("MAIN", "MAIN", "MAIN", true)]
    [InlineData("source", "source", "source", true)]
    public void Employee_policy_supersedes_source_calculation_while_unassigned_employees_keep_it(string? policy, string employeeTemplate, string calculationTemplate, bool employeePolicy)
    {
        var selection = PayrollLocationAttendanceTemplates.Resolve("old-dated", policy, "source");
        Assert.Equal(employeeTemplate, selection.EmployeeTemplateId);
        Assert.Equal(calculationTemplate, selection.TemplateId);
        Assert.Equal(employeePolicy, selection.UsesEmployeePolicy);
    }

    [Fact]
    public void Only_real_canonical_policies_remove_employees_from_the_legacy_location_guard()
    {
        var policies = new Dictionary<int, string> { [7] = "MAIN", [8] = "", [9] = "  " };
        Assert.Equal(new[] { 8, 9, 10 }, PayrollLocationAttendanceTemplates.LegacyEmployeeIds([7, 8, 9, 10, 7], policies));
        Assert.Contains("Monthly attendance", Assert.Throws<InvalidOperationException>(() => PayrollLocationAttendanceTemplates.RequireLocationSave([7], policies)).Message);
        PayrollLocationAttendanceTemplates.RequireLocationSave([8, 9, 10], policies);
    }

    [Theory]
    [InlineData("42", false, true)][InlineData("42:1;9:2", false, true)]
    [InlineData("", true, true)][InlineData("0", true, true)][InlineData("", false, false)][InlineData("0", false, false)][InlineData("9", true, false)]
    public void Explicit_policy_can_use_shared_templates_without_relaxing_native_client_ownership(string clientRef, bool policy, bool expected) =>
        Assert.Equal(expected, PayrollLocationAttendanceTemplates.MatchesClient(clientRef, 42, policy));

    [Fact]
    public void Saved_monthly_days_win_including_zero_or_unknown_presence()
    {
        Assert.Equal(new PayrollLocationAttendanceTemplates.MonthlyDays(30, 0, 0),
            PayrollLocationAttendanceTemplates.ResolveMonthlyDays(true, 31, 30, 0, 0));
        Assert.Equal(new PayrollLocationAttendanceTemplates.MonthlyDays(26, null, 19),
            PayrollLocationAttendanceTemplates.ResolveMonthlyDays(true, 31, 26, null, 19));
    }

    [Theory]
    [InlineData("0")][InlineData("19.25")]
    public void Existing_monthly_storage_accepts_explicit_zero_and_exact_two_decimal_days(string input)
    {
        var value = decimal.Parse(input, System.Globalization.CultureInfo.InvariantCulture);
        var row = new EmployeeMonthlyAttendance { EmployeeId = 7, WorkingDays = 31, PresentDays = value, PayableDays = value, LopDays = 31 - value };
        Assert.Null(PayrollLocationAttendanceTemplates.ValidateMonthlyPolicyInputs([row], new Dictionary<int, string> { [7] = "MAIN" }));
        Assert.Equal(value, row.PayableDays);
    }

    [Theory]
    [InlineData("present")][InlineData("payable")][InlineData("lop")]
    public void Main_monthly_days_reject_excess_precision_before_database_rounding(string field)
    {
        var row = new EmployeeMonthlyAttendance { EmployeeId = 7, WorkingDays = 31, PresentDays = 19.25m, PayableDays = 19.25m, LopDays = 11.75m };
        if (field == "present") row.PresentDays = 19.255m;
        if (field == "payable") row.PayableDays = 19.255m;
        if (field == "lop") row.LopDays = 11.755m;
        var before = JsonSerializer.Serialize(row);
        Assert.Contains("two decimal places", PayrollLocationAttendanceTemplates.ValidateMonthlyPolicyInputs([row], new Dictionary<int, string> { [7] = "MAIN" }));
        Assert.Equal(before, JsonSerializer.Serialize(row));
        Assert.Null(PayrollLocationAttendanceTemplates.ValidateMonthlyPolicyInputs([row], new Dictionary<int, string>()));
    }

    [Theory]
    [InlineData("missing")][InlineData("zero-divisor")][InlineData("fractional-divisor")][InlineData("outside-divisor")]
    public void Main_monthly_inputs_do_not_change_missing_presence_or_invalid_divisors_into_valid_days(string problem)
    {
        var row = new EmployeeMonthlyAttendance { EmployeeId = 7, WorkingDays = 31, PresentDays = 0, PayableDays = 0, LopDays = 31 };
        if (problem == "missing") row.PresentDays = null;
        if (problem == "zero-divisor") row.WorkingDays = 0;
        if (problem == "fractional-divisor") row.WorkingDays = 30.5m;
        if (problem == "outside-divisor") row.PayableDays = 32;
        Assert.NotNull(PayrollLocationAttendanceTemplates.ValidateMonthlyPolicyInputs([row], new Dictionary<int, string> { [7] = "MAIN" }));
    }

    [Theory]
    [InlineData(28)][InlineData(29)][InlineData(30)][InlineData(31)]
    public void Missing_monthly_attendance_stays_pending_and_uses_only_selected_month_calendar_divisor(int calendarDays)
    {
        Assert.Equal(new PayrollLocationAttendanceTemplates.MonthlyDays(calendarDays, null, null),
            PayrollLocationAttendanceTemplates.ResolveMonthlyDays(false, calendarDays, 26, 26, 26));
    }

    [Theory]
    [InlineData("old-source")][InlineData("MAIN")][InlineData("")]
    public void Canonical_policy_calculates_main_once_with_employee_values_zero_and_current_formulas(string sourceTemplate)
    {
        var source = new PayrollLocationPartPeriod { ClientId = 42, EmployeeId = 7, PayPeriod = "2026-10", Parts = [new() { PartKey = "old-part", AssignmentId = "old-assignment", SalaryStructureId = "old-source", WorkLocationId = 3, AnnualCtc = 900000, SalaryInputs = new() { ["old-basic"] = 75000 }, PayrollDays = 31, PresentDays = 31, PayableDays = 31 }] };
        var before = JsonSerializer.Serialize(source);
        var employee = Employee(sourceTemplate, source);
        Assert.Empty(SelectLegacy(employee));
        Assert.Null(employee.GetType().GetProperty("LocationParts")!.GetValue(employee));
        var row = Calculate(employee);
        Assert.Equal(20000, Amount(row, "BASIC")); Assert.Equal(2000, Amount(row, "HRA")); Assert.Equal(0, Amount(row, "TEL")); Assert.Equal(22000, row.NetPay);
        Assert.Equal(before, JsonSerializer.Serialize(source));
    }

    [Fact]
    public void No_policy_preserves_exact_source_parts_and_only_matching_history_sidecars_are_current()
    {
        var source = new PayrollLocationPartPeriod(); var employee = Employee(null, source);
        Assert.Same(employee, Assert.Single(SelectLegacy(employee)));
        Assert.Same(source, employee.GetType().GetProperty("LocationParts")!.GetValue(employee));
        var history = employee.GetType().GetProperty("UsesMatchingSalaryHistory")!;
        Assert.True((bool)history.GetValue(employee)!);
        employee.GetType().GetProperty("SalaryInputTemplateId")!.SetValue(employee, "old-source"); Assert.False((bool)history.GetValue(employee)!);
        employee.GetType().GetProperty("SalaryInputTemplateId")!.SetValue(employee, "MAIN"); Assert.True((bool)history.GetValue(employee)!);
    }

    [Theory]
    [InlineData(true, 0)][InlineData(false, 555)]
    public void Main_zero_deduction_does_not_restore_a_legacy_personal_default(bool policy, decimal expectedDeduction)
    {
        var employee = Employee(policy ? "old-source" : null, new());
        employee.GetType().GetProperty("LocationParts")!.SetValue(employee, null);
        employee.GetType().GetProperty("Tds")!.SetValue(employee, 333m);
        employee.GetType().GetProperty("Recovery")!.SetValue(employee, 222m);
        var result = Calculate(employee, true);
        Assert.Equal(expectedDeduction, result.StatutoryDeductions);
    }

    [Fact]
    public void Policy_presence_and_identity_invalidate_old_downloads_but_independent_days_do_not()
    {
        var row = new PayrollLocationAttendanceRow { EmployeeId = 7, EmployeeTemplateId = "MAIN", TemplateId = "MAIN", Key = "employee:7", PayrollDays = 31, MonthlyPayrollDays = 31, InputVersion = "original" };
        var context = new PayrollLocationAttendanceContext { ClientId = 42, Month = "2026-10", GroupIds = [151], Rows = [row] };
        var noPolicy = PayrollLocationAttendanceTemplates.ContextVersion(context);
        var policy = new Dictionary<int, string> { [7] = "MAIN" };
        var before = PayrollLocationAttendanceTemplates.ContextVersion(context, policy);
        Assert.NotEqual(noPolicy, before);
        policy[7] = "OTHER"; Assert.NotEqual(before, PayrollLocationAttendanceTemplates.ContextVersion(context, policy)); policy[7] = "MAIN";
        row.PresentDays = row.PayableDays = 0; row.InputVersion = "changed";
        Assert.Equal(before, PayrollLocationAttendanceTemplates.ContextVersion(context, policy));
    }

    private static object Employee(string? inputTemplate, PayrollLocationPartPeriod source)
    {
        var type = typeof(PayRunRepository).GetNestedType("PayRunSourceEmployee", BindingFlags.NonPublic)!; var employee = Activator.CreateInstance(type)!;
        void Set(string name, object? value) => type.GetProperty(name)!.SetValue(employee, value);
        Set("Id", 7); Set("ClientId", 42); Set("EmployeeCode", "SYN007"); Set("SalaryStructureId", "MAIN"); Set("AnnualCtc", 0m); Set("HasPersonalDetails", true);
        Set("SalaryInputTemplateId", inputTemplate); Set("LocationParts", source);
        Set("SalaryComponents", new Dictionary<string, decimal> { ["BASIC"] = 20000, ["HRA"] = 999, ["TEL"] = 0 }); return employee;
    }
    private static object[] SelectLegacy(object employee)
    {
        var list = (IList)Activator.CreateInstance(typeof(List<>).MakeGenericType(employee.GetType()))!; list.Add(employee);
        return ((IList)typeof(PayRunRepository).GetMethod("SelectLegacyLocationEmployees", BindingFlags.Static | BindingFlags.NonPublic)!.Invoke(null, [list])!).Cast<object>().ToArray();
    }
    private static PayRunEmployee Calculate(object employee, bool zeroDeductions = false)
    {
        object C(string id, string code, string type, string formula, string category = "Earning") => new { id, code, name = code, active = true, category, calculationType = type, value = formula, formula, proRata = false, priority = int.Parse(id), payType = "Fixed Pay" };
        var components = new List<object> { C("1", "BASIC", "Fixed Amount", "0"), C("2", "HRA", "Formula", "BASIC*10%"), C("3", "TEL", "Fixed Amount", "1000") };
        if (zeroDeductions) components.AddRange([C("4", "TDS", "Formula", "0", "Deduction"), C("5", "RECOVERY", "Formula", "0", "Deduction")]);
        var setup = JsonSerializer.Serialize(new { salaryComponents = components, salaryStructures = new[] { new { id = "MAIN", clientId = "42", active = true, lines = components.Select(c => new { componentId = c.GetType().GetProperty("id")!.GetValue(c) }).ToArray() } } });
        try { return (PayRunEmployee)typeof(PayRunRepository).GetMethod("BuildEmployee", BindingFlags.Static | BindingFlags.NonPublic)!.Invoke(null, [0, employee, setup, "2026-10", 31, 31m, 31m, Array.Empty<PayrollAdjustment>(), 0m, 0m, -1m, false, "TDS"])!; }
        catch (TargetInvocationException error) { throw error.InnerException!; }
    }
    private static decimal Amount(PayRunEmployee row, string code)
    { using var doc = JsonDocument.Parse(row.DetailsJson); return doc.RootElement.EnumerateArray().Where(line => line.GetProperty("Id").GetString() == code).Sum(line => line.GetProperty("amount").GetDecimal()); }
}
