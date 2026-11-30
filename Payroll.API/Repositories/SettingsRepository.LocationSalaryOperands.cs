using System.Data;
using System.Text.Json.Nodes;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class SettingsRepository
{
    private static async Task<IReadOnlySet<string>> LocationDailyPlaceholdersAsync(MySqlConnection db, IDbTransaction tx, int clientId,
        IReadOnlyList<SalaryTemplateCreateLine> lines, JsonArray masters)
    {
        var byId = masters.OfType<JsonObject>().ToDictionary(master => master["id"]?.ToString() ?? "");
        var zeros = lines.Where(line => byId.TryGetValue(line.ComponentId, out var master)
            && (string.IsNullOrWhiteSpace(line.CalculationType) ? master["calculationType"]?.ToString() : line.CalculationType) == "Daily Rate"
            && decimal.TryParse(new[] { line.Formula, line.Value, master["formula"]?.ToString(), master["value"]?.ToString() }.FirstOrDefault(value => !string.IsNullOrWhiteSpace(value)),
                System.Globalization.NumberStyles.Number, System.Globalization.CultureInfo.InvariantCulture, out var rate) && rate == 0).Select(line => line.ComponentId).ToArray();
        if (zeros.Length == 0) return new HashSet<string>();
        var document = await LocationSalaryRulesRepository.ReadAsync(db, tx, clientId);
        return zeros.Where(id => LocationSalaryRules.HasAutomaticRules(document, [id])).ToHashSet(StringComparer.Ordinal);
    }

    private static async Task ValidateLocationTemplateOperandsAsync(MySqlConnection db, IDbTransaction tx, int clientId,
        IReadOnlyList<SalaryTemplateCreateLine> lines, JsonArray? existingMasters = null, IReadOnlyList<SalaryTemplateCreateLine>? changedExpressions = null)
    {
        var expressions = (changedExpressions ?? lines).SelectMany(l => new[] { l.Formula, l.Value }).ToArray();
        if (LocationSalaryRules.ReferencedOperands(expressions).Count == 0) return;
        IReadOnlyCollection<PayrollCatalogueComponent> masters;
        if (existingMasters is not null)
            masters = existingMasters.OfType<JsonObject>().Where(c => c["active"]?.GetValue<bool>() == true)
                .Select(c => new PayrollCatalogueComponent(c["id"]?.ToString() ?? "", c["code"]?.ToString() ?? "", c["name"]?.ToString() ?? "", true)).ToArray();
        else
            masters = (await db.QueryAsync<PayrollCatalogueComponent>("SELECT CAST(Id AS CHAR) Id,Code,Name,Active FROM salarycomponents WHERE Active=TRUE AND Id IN @Ids LOCK IN SHARE MODE",
                new { Ids = lines.Select(l => l.ComponentId).ToArray() }, tx)).ToArray();
        var tokens = await LocationSalaryRulesRepository.ReadDeclaredOperandsAsync(db, tx, clientId, masters, lines.Select(l => l.ComponentId).ToArray());
        LocationSalaryRules.RequireDeclaredOperands(expressions, tokens);
    }
}
