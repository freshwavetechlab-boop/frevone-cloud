using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class SettingsRepository
{
    private static async Task PruneRemovedLocationTemplateBindingsAsync(MySqlConnection db, MySqlTransaction tx, int clientId, long templateId,
        IReadOnlyCollection<string> removedComponents, AuthUser? actor)
    {
        var document = await LocationSalaryRulesRepository.ReadAsync(db, tx, clientId, true);
        var key = templateId.ToString(CultureInfo.InvariantCulture);
        if (document.Bindings.RemoveAll(binding => binding.TemplateId == key && removedComponents.Contains(binding.ComponentId)) == 0) return;
        document.Revision = checked(document.Revision + 1); document.UpdatedAtUtc = DateTime.UtcNow;
        document.UpdatedBy = actor?.Id.ToString(CultureInfo.InvariantCulture) ?? "template-edit";
        await ClientModuleSettings.WriteVerifiedAsync(db, tx, clientId, LocationSalaryRules.ModuleCode, JsonSerializer.Serialize(document, LocationSalaryRules.Json));
    }

    private static LocationSalaryBinding[] LocationSalaryTemplateBindings(LocationSalaryRulesDocument document, long templateId) =>
        document.Bindings.Where(b => b.TemplateId == templateId.ToString(CultureInfo.InvariantCulture)).ToArray();

    private static async Task AddLocationSalaryTemplateMappingsAsync(MySqlConnection db, MySqlTransaction tx, int clientId,
        long templateId, List<SalaryTemplateMapping> mappings)
    {
        var document = await LocationSalaryRulesRepository.ReadAsync(db, tx, clientId);
        var bindings = LocationSalaryTemplateBindings(document, templateId);
        if (bindings.Length == 0) return;
        var labels = await LocationSalaryMappingLabelsAsync(db, tx, bindings);
        mappings.Add(new("Location salary rule mappings", bindings.Length,
            bindings.Take(5).Select(b => $"{labels.GetValueOrDefault(b.ComponentId, "Component #" + b.ComponentId)} · {b.Source} · {b.Scope}").ToArray()));
    }

    private static async Task<List<EditableSalaryTemplateMapping>> ReadEditableLocationSalaryMappingsAsync(MySqlConnection db, MySqlTransaction tx,
        int clientId, long templateId, string? onlyKey)
    {
        var document = await LocationSalaryRulesRepository.ReadAsync(db, tx, clientId);
        var bindings = LocationSalaryTemplateBindings(document, templateId).Where(b => onlyKey is null || b.ComponentId == onlyKey).ToArray();
        if (bindings.Length == 0) return [];
        var labels = await LocationSalaryMappingLabelsAsync(db, tx, bindings);
        return bindings.Select(binding => new EditableSalaryTemplateMapping("location-rules", binding.ComponentId, "Location salary rule mapping",
            $"{labels.GetValueOrDefault(binding.ComponentId, "Component #" + binding.ComponentId)} · {binding.Scope}",
            "Remove this template's location source/scope mapping. Shared rates, salary data and saved payroll are retained. Formulas using location operands need a new source mapping before another calculation.",
            EditableMappingVersion(clientId, templateId, "location-rules", binding.ComponentId, new { document.Revision, binding }))).ToList();
    }

    private static async Task<Dictionary<string, string>> LocationSalaryMappingLabelsAsync(MySqlConnection db, MySqlTransaction tx, LocationSalaryBinding[] bindings)
    {
        var rows = await db.QueryAsync<(string Id, string Code, string Name)>("SELECT CAST(Id AS CHAR) Id,Code,Name FROM salarycomponents WHERE Id IN @Ids",
            new { Ids = bindings.Select(b => b.ComponentId).ToArray() }, tx);
        return rows.ToDictionary(row => row.Id, row => $"{row.Name} · {row.Code}", StringComparer.Ordinal);
    }

    private static async Task UnlinkLocationSalaryMappingAsync(MySqlConnection db, MySqlTransaction tx, int clientId, long templateId,
        EditableSalaryTemplateMapping item, AuthUser actor)
    {
        var document = await LocationSalaryRulesRepository.ReadAsync(db, tx, clientId, true);
        var revision = document.Revision;
        var templateKey = templateId.ToString(CultureInfo.InvariantCulture);
        LocationSalaryRules.DetachTemplateBinding(document, templateKey, item.Key, actor.Id, DateTime.UtcNow);
        if (document.Revision != checked(revision + 1))
            throw new InvalidOperationException("The location salary configuration changed. Reload its mappings before removing a link.");
        await ClientModuleSettings.WriteVerifiedAsync(db, tx, clientId, LocationSalaryRules.ModuleCode, JsonSerializer.Serialize(document, LocationSalaryRules.Json));
    }
}
