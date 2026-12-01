using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    private const string SalaryApplyMode = "Salary Apply Mode";
    private const string RecurringSalaryAction = "Recurring Salary Input";

    internal sealed record RecurringSalaryAmount(string Code, decimal? Amount);

    internal sealed record RecurringSalaryState(string? TemplateId, string? PolicyAtAssignment,
        decimal? AnnualCtc, Dictionary<string, RecurringSalaryAmount> Inputs)
    {
        [System.Text.Json.Serialization.JsonIgnore]
        public long Revision { get; init; }
    }

    private sealed record RecurringSalarySnapshot(string SalaryStructureId, decimal AnnualCtc,
        Dictionary<string, decimal> SalaryComponents, RecurringSalaryState RecurringInputs);

    // A recurring revision is an employee input policy and history snapshot, separate
    // from the IT0008 intervals used by reviewed historical payroll.
    internal static async Task<Dictionary<int, RecurringSalaryState>> ReadRecurringSalaryAsync(MySqlConnection db,
        MySqlTransaction? tx, int? clientId, int[] ids)
    {
        if (ids.Length == 0) return [];
        try
        {
            var rows = await db.QueryAsync<(int EmployeeId, long Revision, string Json)>(@"
SELECT r.EmployeeId,r.Id Revision,CAST(JSON_EXTRACT(r.DataJson,'$.RecurringInputs') AS CHAR) Json
FROM employee_infotype_records r JOIN employees e ON e.Id=r.EmployeeId AND e.ClientId=r.ClientId
WHERE r.EmployeeId IN @Ids AND (@ClientId IS NULL OR r.ClientId=@ClientId)
 AND r.InfotypeCode='0008' AND r.ActionType=@Action AND r.Status='Active'",
            new { ClientId = clientId, Ids = ids, Action = RecurringSalaryAction }, tx);
            return rows.ToDictionary(r => r.EmployeeId, r => (JsonSerializer.Deserialize<RecurringSalaryState>(r.Json)
                ?? throw new InvalidOperationException("A saved recurring salary revision could not be read.")) with { Revision = r.Revision });
        }
        catch (MySqlException error) when (error.Number == 1146) { return []; }
    }

    internal static string RecurringSalaryTemplate(RecurringSalaryState state, string currentTemplate, string? currentPolicy) =>
        state.TemplateId is { } template && string.Equals(state.PolicyAtAssignment, currentPolicy, StringComparison.Ordinal)
            ? template : currentTemplate;

    internal static Dictionary<string, decimal> ApplyRecurringSalaryAmounts(IReadOnlyDictionary<string, decimal> basis, RecurringSalaryState state)
    {
        var result = new Dictionary<string, decimal>(basis, StringComparer.OrdinalIgnoreCase);
        foreach (var (id, input) in state.Inputs)
        {
            result.Remove(input.Code);
            if (input.Amount is { } amount) result[id] = amount;
            else result.Remove(id);
        }
        return result;
    }

    private static void ApplyRecurringSalaryView(Employee employee, RecurringSalaryState state, string? policy)
    {
        employee.SalaryStructureId = RecurringSalaryTemplate(state, employee.SalaryStructureId, policy);
        employee.AnnualCtc = state.AnnualCtc ?? employee.AnnualCtc;
        employee.SalaryComponents = ApplyRecurringSalaryAmounts(employee.SalaryComponents, state);
        employee.SalaryJson = JsonSerializer.Serialize(employee.SalaryComponents);
        employee.UsesDatedSalaryInputs = true; // Use the same explicit inputs contract in Basic Pay.
        employee.RecurringSalaryRevision = state.Revision > 0 ? state.Revision : null;
    }

    private static Employee RecurringSalaryBasis(Employee current, List<ClosedSalaryHistoryRow> history,
        string? policy, RecurringSalaryState? state)
    {
        var basis = CloneEmployee(current);
        if (EffectiveBulkSalary(history, EmployeeEmploymentRules.Today) is { } active) ApplyDirectorySalaryView(basis, active);
        if (policy is not null) basis.SalaryStructureId = policy;
        if (state is not null) ApplyRecurringSalaryView(basis, state, policy);
        return basis;
    }

    private static string RecurringSalaryWitness(Employee current, List<ClosedSalaryHistoryRow> history,
        string? policy, RecurringSalaryState? state) => ClosedSalaryHash(new { Base = BulkSalaryWitness(current, history), Policy = policy, Revision = state?.Revision });

    private static async Task SaveRecurringBasicPayAsync(MySqlConnection db, MySqlTransaction tx,
        Employee employee, Employee shown, RecurringSalaryState prior, string? policy, string actor, string? reason)
    {
        if (employee.RecurringSalaryRevision != prior.Revision)
            throw new InvalidOperationException("The recurring salary inputs changed. Reopen Basic Pay to edit the latest amounts.");
        var templateChanged = employee.SalaryStructureId != shown.SalaryStructureId;
        var selected = employee.SalaryStructureId;
        var rules = (await ReadBulkSalaryRulesAsync(db, tx, employee.ClientId, [selected], true))[selected];
        if (employee.AnnualCtc < 0 || employee.AnnualCtc > MaxAnnualCtc || decimal.Round(employee.AnnualCtc, 2) != employee.AnnualCtc)
            throw new InvalidOperationException("Annual CTC must be a non-negative amount with up to 16 integer digits and two decimal places.");

        decimal? Amount(IReadOnlyDictionary<string, decimal> values, BulkSalaryRule rule)
        {
            if (values.TryGetValue(rule.ComponentId, out var idAmount)) return idAmount;
            var byCode = values.Where(pair => pair.Key.Equals(rule.Code, StringComparison.OrdinalIgnoreCase)).Select(pair => pair.Value).Distinct().ToArray();
            if (byCode.Length > 1) throw new InvalidOperationException($"{rule.Name}: conflicting salary amounts were supplied.");
            return byCode.Length == 1 ? byCode[0] : null;
        }
        var inputs = new Dictionary<string, RecurringSalaryAmount>(prior.Inputs, StringComparer.OrdinalIgnoreCase);
        var ctcChanged = shown.AnnualCtc != employee.AnnualCtc;
        var changed = templateChanged || ctcChanged;
        foreach (var rule in rules.Where(rule => rule.Editable))
        {
            var before = Amount(shown.SalaryComponents, rule);
            var after = Amount(employee.SalaryComponents, rule);
            if (before == after) continue;
            if (after is < 0 or > 1_000_000_000) throw new InvalidOperationException($"{rule.Name}: enter an amount between 0 and 1000000000.");
            inputs[rule.ComponentId] = new(rule.Code, after is { } actual ? decimal.Round(actual, 4, MidpointRounding.AwayFromZero) : null);
            changed = true;
        }
        if (!changed) return;
        if (templateChanged) await ValidateSalaryTemplateAssignmentAsync(db, employee, null, tx);
        var state = new RecurringSalaryState(templateChanged ? selected : prior.TemplateId,
            templateChanged ? policy : prior.PolicyAtAssignment, ctcChanged ? employee.AnnualCtc : prior.AnnualCtc, inputs);
        var saved = CloneEmployee(shown);
        ApplyRecurringSalaryView(saved, state, policy);
        await RecordRecurringSalaryAsync(db, tx, shown, saved, state, actor, reason);
    }

    private static async Task RecordRecurringSalaryAsync(MySqlConnection db, MySqlTransaction tx,
        Employee before, Employee salary, RecurringSalaryState state, string actor, string? changeReason)
    {
        var savedOn = EmployeeEmploymentRules.Today;
        var snapshot = new RecurringSalarySnapshot(salary.SalaryStructureId, salary.AnnualCtc, salary.SalaryComponents, state);
        var args = new
        {
            EmployeeId = salary.Id, salary.ClientId, SavedOn = savedOn, Action = RecurringSalaryAction,
            DataJson = JsonSerializer.Serialize(snapshot), Actor = actor,
            Reason = string.IsNullOrWhiteSpace(changeReason) ? "Recurring salary inputs updated" : changeReason.Trim()
        };
        // Keep every saved snapshot and point current pay to the new revision.
        await db.ExecuteAsync(@"UPDATE employee_infotype_records SET Status='Historical'
WHERE ClientId=@ClientId AND EmployeeId=@EmployeeId AND InfotypeCode='0008' AND ActionType=@Action AND Status='Active'", args, tx);
        await db.ExecuteAsync(@"INSERT INTO employee_infotype_records
(EmployeeId,ClientId,InfotypeCode,InfotypeName,ActionType,EffectiveFrom,Status,DataJson,ChangeReason,CreatedBy)
VALUES(@EmployeeId,@ClientId,'0008','Basic Pay',@Action,@SavedOn,'Active',@DataJson,@Reason,@Actor)", args, tx);
        await WriteAuditRowsAsync(db, salary, before, RecurringSalaryAction, savedOn, actor, ["0008"], tx);
    }

    private static async Task SaveRecurringSalaryDraftAsync(MySqlConnection db, MySqlTransaction tx,
        EmployeeImportDraft draft, EmployeeImportWorkbook workbook, string? infotypes,
        Employee current, IReadOnlyDictionary<string, BulkSalaryRule> rules)
    {
        var employee = draft.Employee;
        var patch = draft.SalaryPatch!;
        var isNew = employee.Id == 0;
        var history = isNew ? [] : await ReadBulkSalaryHistoryAsync(db, tx, employee.ClientId, [employee.Id], true);
        var policy = isNew ? null : (await ReadTemplatePoliciesAsync(db, employee.ClientId, [employee.Id], tx)).GetValueOrDefault(employee.Id);
        var prior = isNew ? null : (await ReadRecurringSalaryAsync(db, tx, employee.ClientId, [employee.Id])).GetValueOrDefault(employee.Id);
        if (!isNew && (!workbook.SalaryWitnesses.TryGetValue(current.Id, out var expected) || expected != RecurringSalaryWitness(current, history, policy, prior)))
            throw new InvalidOperationException($"Salary data changed for {employee.EmployeeCode}. Review the upload again.");

        var basis = RecurringSalaryBasis(current, history, policy, prior);
        var inputs = new Dictionary<string, RecurringSalaryAmount>(prior?.Inputs ?? [], StringComparer.OrdinalIgnoreCase);
        var templateChanged = patch.TemplateId.Length > 0 && basis.SalaryStructureId != patch.TemplateId;
        var changed = templateChanged;
        foreach (var (id, amount) in patch.Inputs)
        {
            var value = new RecurringSalaryAmount(rules[id].Code, amount);
            changed |= !inputs.TryGetValue(id, out var existing) || existing != value;
            inputs[id] = value;
        }
        changed |= patch.AnnualCtc.HasValue && patch.AnnualCtc != prior?.AnnualCtc;
        var state = new RecurringSalaryState(templateChanged ? patch.TemplateId : prior?.TemplateId,
            templateChanged ? policy : prior?.PolicyAtAssignment, patch.AnnualCtc ?? prior?.AnnualCtc, inputs);

        // Profile fields use the ordinary importer and leave the legacy salary basis intact.
        employee.SalaryComponents = new(current.SalaryComponents);
        employee.SalaryStructureId = isNew && patch.TemplateId.Length > 0 ? patch.TemplateId : current.SalaryStructureId;
        employee.SalaryJson = current.SalaryJson;
        employee.AnnualCtc = current.AnnualCtc;
        if (isNew || draft.Infotypes.Count > 0)
            await SaveWithOpenConnectionAsync(db, employee, workbook.AssignmentActor, infotypes, draft.ChangeReason, tx, datedSalaryForHire: isNew);
        if (!changed && !isNew) { draft.SalaryPatch = null; return; }

        basis.Id = employee.Id;
        var saved = CloneEmployee(basis);
        ApplyRecurringSalaryView(saved, state, policy);
        await RecordRecurringSalaryAsync(db, tx, basis, saved, state, workbook.AssignmentActor, draft.ChangeReason);
    }
}
