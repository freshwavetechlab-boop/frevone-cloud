using Dapper;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    internal async Task<IReadOnlyList<EmployeeBulkMappingTarget>> EmployeeMappingTargetsAsync(int clientId, string? salaryTemplateId)
    {
        await using var db = Connection();
        await db.OpenAsync();
        if (!await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM clients WHERE Id=@clientId AND IsActive=TRUE)", new { clientId }))
            throw new InvalidOperationException("Choose an active client before suggesting mappings.");
        var targets = EmployeeBulkMappingSuggestionService.CoreTargets.ToList();
        if (!string.IsNullOrWhiteSpace(salaryTemplateId))
        {
            var rules = await ReadBulkSalaryRulesAsync(db, null, clientId, [salaryTemplateId]);
            var selected = rules[salaryTemplateId].ToList();
            if (selected.Count == 0) throw new InvalidOperationException("Choose an active saved salary template belonging to this client.");
            targets.RemoveAll(target => target.Code is "SalaryJson" or "SalaryTemplate" or "SalaryTemplateId");
            targets.AddRange(EmployeeMappingSalaryTargets(selected));
        }
        var forms = await EmployeeAttributeRepository.ExchangeFormsAsync(db, clientId);
        targets.AddRange(EmployeeAttributeRepository.Columns(forms).Select(column => new EmployeeBulkMappingTarget(column.Code,
            column.Field.Label, column.Field.FieldTypeCode, [column.Header, column.Field.Label, column.Field.StableFieldCode])));
        return targets.GroupBy(target => target.Code, StringComparer.Ordinal).Select(group => group.First()).ToArray();
    }

    internal static IEnumerable<EmployeeBulkMappingTarget> EmployeeMappingSalaryTargets(IEnumerable<BulkSalaryRule> rules) => rules.Where(rule => rule.Editable)
        .Select(rule => new EmployeeBulkMappingTarget($"SALARY_INPUT:{rule.ComponentId}", rule.Name, "number",
            [rule.Code, rule.Name, rule.CalculationType == "Daily Rate" ? "Daily rate" : "Monthly amount"], true));
}
