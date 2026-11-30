using System.Globalization;
using System.Text.Json;
using Payroll.API.Models;

namespace Payroll.API.Services;

internal static class WorkLocationSalaryCategory
{
    internal sealed record ProjectionResult(IReadOnlyDictionary<int, LocationSalaryRulesDocument> Documents, IReadOnlyDictionary<int, string> Errors);

    internal static LocationSalaryRulesDocument ReadProjection(int clientId, string? schemaVersionJson, string? ownerClientIdJson, string? revisionJson, string? locationsJson)
    {
        try
        {
            var document = new LocationSalaryRulesDocument
            {
                SchemaVersion = JsonSerializer.Deserialize<int>(schemaVersionJson ?? "1"),
                ClientId = JsonSerializer.Deserialize<int>(ownerClientIdJson ?? "null"),
                Revision = JsonSerializer.Deserialize<long>(revisionJson ?? "null"),
                Locations = JsonSerializer.Deserialize<List<LocationSalaryLocation>>(locationsJson ?? "[]", LocationSalaryRules.Json)!
            };
            RequireOwner(document, clientId);
            if (document.Revision < 1) throw new InvalidOperationException("The saved location salary-rule version is invalid. Review its configuration before changing the master.");
            return document;
        }
        catch (JsonException) { throw new InvalidOperationException("The Work Location salary categories could not be read. Existing location rules were retained."); }
    }

    internal static LocationSalaryRulesDocument ReadStored(int clientId, string json)
    {
        LocationSalaryRulesDocument document;
        try { document = JsonSerializer.Deserialize<LocationSalaryRulesDocument>(json, LocationSalaryRules.Json) ?? throw new JsonException(); }
        catch (JsonException) { throw new InvalidOperationException("The Work Location salary categories could not be read. Existing location rules were retained."); }
        RequireOwner(document, clientId);
        if (document.Revision < 1 || document.Rules is null || document.Bindings is null)
            throw new InvalidOperationException("The saved location salary-rule version is invalid. Review its configuration before changing the master.");
        return document;
    }

    internal static void Project(IReadOnlyCollection<WorkLocation> locations, IReadOnlyDictionary<int, LocationSalaryRulesDocument> documents, IReadOnlyDictionary<int, string>? errors = null)
    {
        foreach (var group in locations.GroupBy(location => location.ClientId))
        {
            if (errors is not null && errors.TryGetValue(group.Key, out var error))
            {
                foreach (var location in group) { location.SalaryCityCategory = null; location.SalaryCityCategoryError = error; }
                continue;
            }
            foreach (var location in group) location.SalaryCityCategoryError = null;
            if (!documents.TryGetValue(group.Key, out var document))
            { foreach (var location in group) location.SalaryCityCategory = ""; continue; }
            RequireOwner(document, group.Key);
            var categories = document.Locations.ToDictionary(location => location.WorkLocationId, location => location.CityCategory);
            foreach (var location in group) location.SalaryCityCategory = categories.GetValueOrDefault(location.Id, "");
        }
    }

    internal static bool Update(LocationSalaryRulesDocument document, int clientId, int workLocationId, string? value, int actorId, DateTime nowUtc)
    {
        RequireOwner(document, clientId);
        if (workLocationId <= 0) throw new InvalidOperationException("Select the saved Work Location before classifying its salary city category.");
        if (value is null) return false;
        var current = document.Locations.SingleOrDefault(location => location.WorkLocationId == workLocationId);
        if (value is not ("" or "Metro" or "NonMetro") && value != current?.CityCategory)
            throw new InvalidOperationException("Choose Metro, Non-metro or Not set for the Work Location salary city category.");
        if (value == (current?.CityCategory ?? "")) return false;
        if (current is null && value.Length > 0 && document.Locations.Count >= 2000)
            throw new InvalidOperationException("The existing location salary configuration supports up to 2,000 classified Work Locations per client.");
        if (current is not null) document.Locations.Remove(current);
        if (value.Length > 0) document.Locations.Add(new() { WorkLocationId = workLocationId, CityCategory = value });
        document.Revision = checked(document.Revision + 1);
        document.UpdatedAtUtc = nowUtc; document.UpdatedBy = actorId.ToString(CultureInfo.InvariantCulture);
        return true;
    }

    internal static List<LocationSalaryLocation> PreserveForFormulaSave(LocationSalaryRulesDocument current, SaveLocationSalaryRulesRequest request, IReadOnlyCollection<int> activeLocationIds)
    {
        RequireOwner(current, current.ClientId);
        var saved = current.Locations.Select(location => new LocationSalaryLocation { WorkLocationId = location.WorkLocationId, CityCategory = location.CityCategory }).ToList();
        // Classification is edited only in Work Locations. Retain inactive master
        // categories for reactivation, while validating formulas against active rows.
        request.Locations = saved.Where(location => activeLocationIds.Contains(location.WorkLocationId))
            .Select(location => new LocationSalaryLocation { WorkLocationId = location.WorkLocationId, CityCategory = location.CityCategory }).ToList();
        return saved;
    }

    private static void RequireOwner(LocationSalaryRulesDocument document, int clientId)
    {
        if (clientId <= 0 || document.ClientId != clientId || document.SchemaVersion != 1 || document.Revision < 0 || document.Locations is null
            || document.Locations.Any(location => location is null || location.WorkLocationId <= 0 || string.IsNullOrWhiteSpace(location.CityCategory)
                || location.CityCategory.Length > 60 || location.CityCategory != location.CityCategory.Trim() || location.CityCategory.Any(char.IsControl))
            || document.Locations.Select(location => location.WorkLocationId).Distinct().Count() != document.Locations.Count)
            throw new InvalidOperationException("The Work Location category owner or configuration is invalid. Reload the current client master.");
    }
}
