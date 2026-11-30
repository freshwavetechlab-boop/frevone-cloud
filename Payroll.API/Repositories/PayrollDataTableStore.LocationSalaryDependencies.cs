using System.Data;
using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public static partial class PayrollDataTableStore
{
    private static async Task RequireLocationSalaryComponentChangesAsync(MySqlConnection db, MySqlTransaction tx,
        IReadOnlyCollection<ComponentRow> previous, IReadOnlyCollection<ComponentDto> proposed)
    {
        var next = proposed.Where(row => row.Id > 0).ToDictionary(row => row.Id);
        var changed = previous.Where(old => !next.TryGetValue(old.Id, out var row) || !row.Active
            || !string.Equals(row.Code, old.Code, StringComparison.OrdinalIgnoreCase)).ToArray();
        if (changed.Length == 0) return;
        var configurations = (await db.QueryAsync<(int ClientId, string ModuleCode, string Json)>("SELECT client_id ClientId,ModuleCode,CAST(SettingsJson AS CHAR) Json FROM modulesettings WHERE ModuleCode=@Code OR ModuleCode LIKE @QualifiedPrefix ORDER BY client_id LOCK IN SHARE MODE",
            new { Code = LocationSalaryRules.ModuleCode, QualifiedPrefix = LocationSalaryRules.ModuleCode + ":client:%" }, tx)).ToArray();
        foreach (var group in configurations.GroupBy(row => row.ClientId))
        {
            var qualifiedCode = ClientModuleSettings.QualifiedCode(group.Key, LocationSalaryRules.ModuleCode);
            if (group.Any(row => row.ModuleCode != LocationSalaryRules.ModuleCode && row.ModuleCode != qualifiedCode))
                throw new InvalidOperationException($"Location salary-rule ownership for client #{group.Key} could not be verified. No component was removed or deactivated.");
            var considered = group.Any(row => row.ModuleCode == qualifiedCode) ? group.Where(row => row.ModuleCode == qualifiedCode) : group;
            var selectedCode = ClientModuleSettings.SelectOwnedCode(group.Key, LocationSalaryRules.ModuleCode,
                considered.Select(row => new ClientModuleSettings.Identity(row.ClientId, row.ModuleCode, ClientModuleSettings.JsonOwner(row.Json))));
            if (selectedCode is null) continue;
            var configuration = group.Single(row => row.ModuleCode == selectedCode);
            LocationSalaryRulesDocument? document;
            try { document = JsonSerializer.Deserialize<LocationSalaryRulesDocument>(configuration.Json, LocationSalaryRules.Json); }
            catch (JsonException) { throw new InvalidOperationException($"Location salary rules for client #{configuration.ClientId} are unreadable. Review that configuration before deleting or deactivating component masters."); }
            if (document is null || document.SchemaVersion != 1 || document.ClientId != configuration.ClientId || document.Rules is null || document.Bindings is null
                || document.Rules.Any(rule => rule is null) || document.Bindings.Any(binding => binding is null))
                throw new InvalidOperationException($"Location salary-rule ownership for client #{configuration.ClientId} could not be verified. No component was removed or deactivated.");
            var used = changed.FirstOrDefault(component => LocationSalaryRules.ReferencesComponent(document, component.Id.ToString(CultureInfo.InvariantCulture), component.Code));
            if (used is not null)
                throw new InvalidOperationException($"{used.Name} ({used.Code}) is mapped in location salary rules for client #{configuration.ClientId}. Open Work Locations → Location salary rules, explicitly remove/remap its rules or base references and template source mappings, then save before deleting, deactivating or changing the component code. Hiding a column does not remove its rules.");
        }
    }
}
