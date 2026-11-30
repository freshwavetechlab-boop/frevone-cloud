using System.Data;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

// A dedicated document inside the existing settings table. Does not alter the
// global payroll setup, work-location schema, tax rules or employee salary data.
public sealed class LocationSalaryRulesRepository(IConfiguration configuration)
{
    private MySqlConnection Db() => new(configuration.GetConnectionString("Default"));

    internal static async Task<LocationSalaryRulesDocument> ReadAsync(MySqlConnection db, IDbTransaction? tx, int clientId, bool locked = false)
    {
        if (clientId <= 0) throw new InvalidOperationException("Select a client.");
        var row = await ClientModuleSettings.ReadAsync(db, tx, clientId, LocationSalaryRules.ModuleCode, locked);
        if (row is null) return new() { ClientId = clientId };
        if (!row.Enabled) throw new InvalidOperationException("The location salary-rule configuration is disabled. Review it before calculating payroll.");
        LocationSalaryRulesDocument? document;
        try { document = JsonSerializer.Deserialize<LocationSalaryRulesDocument>(row.Json, LocationSalaryRules.Json); }
        catch (JsonException) { throw new InvalidOperationException("The location salary-rule configuration is invalid; no default rules were substituted."); }
        if (document is null || document.SchemaVersion != 1 || document.ClientId != clientId || document.Revision < 1
            || document.Locations is null || document.Rules is null || document.Bindings is null)
            throw new InvalidOperationException("The location salary-rule owner/version is invalid; reload the saved configuration.");
        return document;
    }

    public async Task<LocationSalaryRulesDocument> GetAsync(int clientId, AuthUser actor)
    {
        if (!LocationSalaryRules.CanRead(actor, clientId)) throw new UnauthorizedAccessException();
        await using var db = Db(); await db.OpenAsync();
        if (await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM clients WHERE Id=@ClientId AND IsActive=TRUE", new { ClientId = clientId }) != 1)
            throw new InvalidOperationException("Select an active client.");
        return await ReadAsync(db, null, clientId);
    }

    internal static async Task<WorkLocationSalaryCategory.ProjectionResult> ReadWorkLocationCategoriesAsync(MySqlConnection db, IReadOnlyCollection<int> clientIds)
    {
        var documents = new Dictionary<int, LocationSalaryRulesDocument>(); var errors = new Dictionary<int, string>();
        if (clientIds.Count == 0) return new(documents, errors);
        // Global Work Location lists need only the classification metadata, not
        // every client's potentially large salary formulas and template bindings.
        var rows = await db.QueryAsync<CategoryStored>("""
 SELECT client_id ClientId,ModuleCode,
 CAST(COALESCE(JSON_EXTRACT(SettingsJson,'$.schemaVersion'),JSON_EXTRACT(SettingsJson,'$.SchemaVersion')) AS CHAR) SchemaVersionJson,
 CAST(COALESCE(JSON_EXTRACT(SettingsJson,'$.clientId'),JSON_EXTRACT(SettingsJson,'$.ClientId')) AS CHAR) OwnerClientIdJson,
 CAST(COALESCE(JSON_EXTRACT(SettingsJson,'$.revision'),JSON_EXTRACT(SettingsJson,'$.Revision')) AS CHAR) RevisionJson,
 CAST(COALESCE(JSON_EXTRACT(SettingsJson,'$.locations'),JSON_EXTRACT(SettingsJson,'$.Locations')) AS CHAR) LocationsJson
FROM modulesettings WHERE client_id IN @Ids AND (ModuleCode=@Code OR ModuleCode IN @QualifiedCodes)
""",
            new { Ids = clientIds.Distinct().ToArray(), Code = LocationSalaryRules.ModuleCode,
                QualifiedCodes = clientIds.Distinct().Select(id => ClientModuleSettings.QualifiedCode(id, LocationSalaryRules.ModuleCode)).ToArray() });
        foreach (var group in rows.GroupBy(row => row.ClientId))
        {
            try
            {
                var code = ClientModuleSettings.QualifiedCode(group.Key, LocationSalaryRules.ModuleCode);
                var considered = group.Any(row => row.ModuleCode == code) ? group.Where(row => row.ModuleCode == code) : group;
                var selectedCode = ClientModuleSettings.SelectOwnedCode(group.Key, LocationSalaryRules.ModuleCode,
                    considered.Select(row => new ClientModuleSettings.Identity(row.ClientId, row.ModuleCode,
                        ClientModuleSettings.JsonOwner("{\"clientId\":" + (row.OwnerClientIdJson ?? "null") + "}"))));
                var row = group.SingleOrDefault(row => row.ModuleCode == selectedCode);
                if (row is not null) documents.Add(row.ClientId, WorkLocationSalaryCategory.ReadProjection(row.ClientId, row.SchemaVersionJson, row.OwnerClientIdJson, row.RevisionJson, row.LocationsJson));
            }
            catch (InvalidOperationException ex) { errors.Add(group.Key, ex.Message); }
        }
        return new(documents, errors);
    }

    internal static async Task SaveWorkLocationCategoryAsync(MySqlConnection db, MySqlTransaction tx, WorkLocation location, int actorId)
    {
        if (location.SalaryCityCategory is null) return; // Legacy writes leave the classification alone.
        var stored = await ClientModuleSettings.ReadAsync(db, tx, location.ClientId, LocationSalaryRules.ModuleCode, true);
        var document = stored is null ? new LocationSalaryRulesDocument { ClientId = location.ClientId } : WorkLocationSalaryCategory.ReadStored(location.ClientId, stored.Json);
        if (!WorkLocationSalaryCategory.Update(document, location.ClientId, location.Id, location.SalaryCityCategory, actorId, DateTime.UtcNow)) return;
        var json = JsonSerializer.Serialize(document, LocationSalaryRules.Json);
        if (System.Text.Encoding.UTF8.GetByteCount(json) > 1_500_000) throw new InvalidOperationException("The location configuration is too large. Existing Work Location details and rules were retained.");
        await ClientModuleSettings.WriteVerifiedAsync(db, tx, location.ClientId, LocationSalaryRules.ModuleCode, json, stored?.Enabled ?? true);
    }

    internal static async Task<IReadOnlyList<PayrollValueDefinition>> ReadDeclaredDefinitionsAsync(MySqlConnection db, IDbTransaction? tx,
        int clientId, IReadOnlyCollection<PayrollCatalogueComponent> requestedComponents, IReadOnlyCollection<string>? includedComponentIds = null)
    {
        var document = await ReadAsync(db, tx, clientId);
        var requested = requestedComponents.Where(c => c.Active && (includedComponentIds is null || includedComponentIds.Contains(c.Id))).ToArray();
        if (requested.Select(c => c.Id).Distinct(StringComparer.Ordinal).Count() != requested.Length)
            throw new InvalidOperationException("Component identifiers must be unique when declaring location operands.");
        var ids = document.Rules.Where(r => r.Active && r.CalculationType != "Formula" && requested.Any(c => c.Id == r.ComponentId)).Select(r => r.ComponentId).Distinct(StringComparer.Ordinal).ToArray();
        if (ids.Length == 0) return [];
        var saved = (await db.QueryAsync<SavedCode>("SELECT CAST(Id AS CHAR) Id,Code FROM salarycomponents WHERE Active=TRUE AND Id IN @Ids", new { Ids = ids }, tx)).ToArray();
        foreach (var component in saved)
            if (!requested.Any(c => c.Id == component.Id && c.Code?.Equals(component.Code, StringComparison.OrdinalIgnoreCase) == true))
                throw new InvalidOperationException("A location-rule component code changed. Reload its saved master before referencing the location operand.");
        return LocationSalaryRules.DeclaredOperandDefinitions(document, saved.ToDictionary(c => c.Id, c => c.Code, StringComparer.Ordinal), includedComponentIds);
    }

    internal static async Task<IReadOnlySet<string>> ReadDeclaredOperandsAsync(MySqlConnection db, IDbTransaction? tx, int clientId,
        IReadOnlyCollection<PayrollCatalogueComponent> components, IReadOnlyCollection<string>? includedComponentIds = null) =>
        (await ReadDeclaredDefinitionsAsync(db, tx, clientId, components, includedComponentIds)).Select(d => d.Token).ToHashSet(StringComparer.OrdinalIgnoreCase);

    public async Task<IReadOnlyList<PayrollValueDefinition>> BuildCatalogueAsync(PayrollCatalogueRequest request, AuthUser actor)
    {
        var basic = PayrollValueCatalogue.Build(request);
        if (request.ClientId is null)
        {
            if (!string.IsNullOrWhiteSpace(request.TemplateId)) throw new InvalidOperationException("Select the client before loading template location operands.");
            return basic;
        }
        if (!LocationSalaryRules.CanRead(actor, request.ClientId.Value)) throw new UnauthorizedAccessException();
        if (request.TemplateId?.Length > 40) throw new InvalidOperationException("Select a valid saved template.");
        await using var db = Db(); await db.OpenAsync();
        if (await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM clients WHERE Id=@Id AND IsActive=TRUE", new { Id = request.ClientId }) != 1)
            throw new InvalidOperationException("Select an active client.");
        if (!string.IsNullOrWhiteSpace(request.TemplateId))
        {
            if (!long.TryParse(request.TemplateId, out var id) || id <= 0) throw new InvalidOperationException("Select a valid saved salary template.");
            var owner = await db.QuerySingleOrDefaultAsync<TemplateOwner>("SELECT ClientId,ClientRef,Active FROM salarystructures WHERE Id=@Id", new { Id = id });
            if (owner is null || !owner.Active || !(owner.ClientId == request.ClientId
                || (owner.ClientRef ?? "").Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries).Any(raw => raw.Split(':')[0] == request.ClientId.Value.ToString(System.Globalization.CultureInfo.InvariantCulture))))
                throw new InvalidOperationException("The saved template does not belong to the selected client.");
        }
        // Ordinary formulas use their real component names. Legacy numeric
        // operands remain internally validated but are not new setup choices.
        return basic;
    }

    public async Task<LocationSalaryRulesDocument> SaveAsync(int clientId, SaveLocationSalaryRulesRequest request, AuthUser actor)
    {
        if (!LocationSalaryRules.CanManage(actor, clientId)) throw new UnauthorizedAccessException();
        if (request is null) throw new InvalidOperationException("Review the location salary rules before saving.");
        if (request.Rules is null || request.Bindings is null || request.Locations is null || request.Rules.Any(r => r is null) || request.Bindings.Any(b => b is null)
            || request.Rules.Count > 10000 || request.Bindings.Count > 5000 || request.Locations.Count > 2000)
            throw new InvalidOperationException("Review a bounded client location salary-rule configuration.");
        await using var db = Db(); await db.OpenAsync(); await using var tx = await db.BeginTransactionAsync();
        // Serialize the initial revision as well as subsequent updates. No
        // INSERT-on-read and no competing first-save can overwrite another.
        if (await db.ExecuteScalarAsync<int?>("SELECT Id FROM clients WHERE Id=@ClientId AND IsActive=TRUE FOR UPDATE", new { ClientId = clientId }, tx) is null)
            throw new InvalidOperationException("Select an active client.");
        // Match component deletion/deactivation lock order: master rows first,
        // then the settings document. A new rule cannot race a disappearing master.
        var ids = request.Rules.Select(r => r.ComponentId).Concat(request.Bindings.Select(b => b.ComponentId)).Distinct(StringComparer.Ordinal).ToArray();
        var codes = request.Rules.Select(r => r.BaseComponentCode).Concat(request.Rules.Where(r => r.CalculationType == "Formula")
            .SelectMany(r => LocationSalaryRules.FormulaReferences(r.Formula ?? "").Select(LocationSalaryRules.BaseToken)))
            .Where(code => !string.IsNullOrWhiteSpace(code)).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        if (ids.Length > 0 || codes.Length > 0)
            await db.QueryAsync<long>("SELECT Id FROM salarycomponents WHERE Id IN @Ids OR Code IN @Codes ORDER BY Id LOCK IN SHARE MODE", new { Ids = ids, Codes = codes }, tx);
        var current = await ReadAsync(db, tx, clientId, true);
        LocationSalaryRules.RequireRevision(current.Revision, request.ExpectedRevision);
        var locationIds = (await db.QueryAsync<int>("SELECT Id FROM worklocations WHERE ClientId=@ClientId AND IsActive=TRUE LOCK IN SHARE MODE", new { ClientId = clientId }, tx)).ToArray();
        var masterCategories = WorkLocationSalaryCategory.PreserveForFormulaSave(current, request, locationIds);
        var setup = await PayrollDataTableStore.GetSetupJsonAsync(db, tx);
        LocationSalaryRules.Validate(request, clientId, setup, locationIds);
        var saved = new LocationSalaryRulesDocument
        {
            ClientId = clientId, Revision = checked(current.Revision + 1), FormulaRulesEnabled = current.FormulaRulesEnabled || request.FormulaRulesEnabled || request.Rules.Any(r => r.CalculationType == "Formula"), Locations = masterCategories,
            Rules = request.Rules, Bindings = request.Bindings, UpdatedAtUtc = DateTime.UtcNow, UpdatedBy = actor.Id.ToString(System.Globalization.CultureInfo.InvariantCulture)
        };
        var json = JsonSerializer.Serialize(saved, LocationSalaryRules.Json);
        if (System.Text.Encoding.UTF8.GetByteCount(json) > 1_500_000) throw new InvalidOperationException("The location rule configuration is too large; review a smaller client configuration.");
        await ClientModuleSettings.WriteVerifiedAsync(db, tx, clientId, LocationSalaryRules.ModuleCode, json);
        await tx.CommitAsync();
        return saved;
    }

    private sealed class CategoryStored
    {
        public int ClientId { get; set; }
        public string ModuleCode { get; set; } = "";
        public string? SchemaVersionJson { get; set; }
        public string? OwnerClientIdJson { get; set; }
        public string? RevisionJson { get; set; }
        public string? LocationsJson { get; set; }
    }
    private sealed class SavedCode { public string Id { get; set; } = ""; public string Code { get; set; } = ""; }
    private sealed class TemplateOwner { public int ClientId { get; set; } public string ClientRef { get; set; } = ""; public bool Active { get; set; } }
}
