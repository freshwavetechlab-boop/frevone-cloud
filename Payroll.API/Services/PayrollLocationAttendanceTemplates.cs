using System.Text.Json;
using Payroll.API.Models;

namespace Payroll.API.Services;

// An explicit employee policy selects ordinary monthly payroll. Reviewed source
// location calculations remain historical inputs only for employees without it.
internal static class PayrollLocationAttendanceTemplates
{
    internal sealed record Selection(string EmployeeTemplateId, string TemplateId, bool UsesEmployeePolicy);
    internal sealed record MonthlyDays(int PayrollDays, decimal? PresentDays, decimal? PayableDays);
    internal static bool HasEmployeePolicy(IReadOnlyDictionary<int, string> policies, int employeeId) =>
        policies.TryGetValue(employeeId, out var policy) && !string.IsNullOrWhiteSpace(policy);
    internal static int[] LegacyEmployeeIds(IEnumerable<int> employeeIds, IReadOnlyDictionary<int, string> policies) =>
        employeeIds.Distinct().Where(id => !HasEmployeePolicy(policies, id)).ToArray();
    internal static string? ValidateMonthlyPolicyInputs(IEnumerable<EmployeeMonthlyAttendance> rows,
        IReadOnlyDictionary<int, string> policies)
    {
        foreach (var row in rows.Where(row => HasEmployeePolicy(policies, row.EmployeeId)))
        {
            var employee = string.IsNullOrWhiteSpace(row.EmployeeCode) ? $"Employee #{row.EmployeeId}" : row.EmployeeCode;
            if (row.WorkingDays is < 1 or > 31 || decimal.Truncate(row.WorkingDays) != row.WorkingDays)
                return $"{employee}: monthly payroll days must be a whole number from 1 to 31.";
            if (!row.PresentDays.HasValue)
                return $"{employee}: enter verified actual present days, including 0 when intended.";
            var values = new[] { row.PresentDays.Value, row.PayableDays, row.LopDays };
            if (values.Any(value => decimal.Round(value, 2) != value))
                return $"{employee}: monthly present, payable and LOP days support up to two decimal places. Review the entered values; they were not rounded or saved.";
            if (values.Any(value => value < 0 || value > row.WorkingDays))
                return $"{employee}: monthly present, payable and LOP days must be between 0 and payroll days.";
        }
        return null;
    }
    internal static void RequireLocationSave(IEnumerable<int> employeeIds, IReadOnlyDictionary<int, string> policies)
    {
        if (employeeIds.Any(id => HasEmployeePolicy(policies, id)))
            throw new InvalidOperationException("Employees with an assigned monthly salary template use Monthly attendance review. Refresh and save their attendance there.");
    }
    internal static bool MatchesClient(string? templateClient, int clientId, bool explicitPolicy) =>
        explicitPolicy && (string.IsNullOrWhiteSpace(templateClient) || templateClient == "0")
        || (templateClient ?? "").Split([';', ',', '|']).Any(value => value.Split(':')[0].Trim() == clientId.ToString(System.Globalization.CultureInfo.InvariantCulture));

    internal static Selection Resolve(string datedTemplateId, string? employeePolicyTemplateId, string? sourceTemplateId)
    {
        var hasPolicy = !string.IsNullOrWhiteSpace(employeePolicyTemplateId);
        var employeeTemplateId = hasPolicy ? employeePolicyTemplateId! : datedTemplateId;
        return new(employeeTemplateId, hasPolicy ? employeeTemplateId : sourceTemplateId ?? employeeTemplateId, hasPolicy);
    }

    internal static MonthlyDays ResolveMonthlyDays(bool hasSavedMonthlyAttendance, int selectedMonthDays,
        decimal? savedPayrollDays, decimal? savedPresentDays, decimal? savedPayableDays)
    {
        var payrollDays = savedPayrollDays > 0 ? (int)Math.Ceiling(savedPayrollDays.Value) : selectedMonthDays;
        if (hasSavedMonthlyAttendance) return new(payrollDays, savedPresentDays, savedPayableDays);
        // Main attendance never inherits old source days. Missing stays pending.
        return new(selectedMonthDays, null, null);
    }

    internal static string ContextVersion(PayrollLocationAttendanceContext context, IReadOnlyDictionary<int, string>? employeePolicies = null) =>
        PayrollLocationAttendancePlan.Hash(JsonSerializer.Serialize(new
        {
            clientId = context.ClientId, month = context.Month, policyBatchId = context.PolicyBatchId,
            context.GroupIds, context.StorageAvailable,
            employeeTemplatePolicies = context.Rows.Select(row => row.EmployeeId).Distinct().Order().Select(employeeId => new
            {
                employeeId, hasPolicy = employeePolicies?.ContainsKey(employeeId) == true,
                templateId = employeePolicies?.GetValueOrDefault(employeeId) ?? ""
            }),
            rows = context.Rows.Select(row => new
            {
                row.Key, row.AssignmentId, row.ReferenceAssignmentId, row.EmployeeId, row.EmployeeCode,
                row.WorkLocationId, row.TemplateId, row.EmployeeTemplateId, row.RulesHash, row.NativePart, row.Issue
            })
        }, new JsonSerializerOptions(JsonSerializerDefaults.Web)));
}
