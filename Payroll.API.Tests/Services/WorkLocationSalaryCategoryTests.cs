using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Services;
using Xunit;

namespace Payroll.API.Tests.Services;

public class WorkLocationSalaryCategoryTests
{
    private static LocationSalaryRulesDocument Document() => new()
    {
        ClientId = 7, Revision = 5, FormulaRulesEnabled = true, UpdatedBy = "old-actor", UpdatedAtUtc = new(2026, 1, 1),
        Locations = [new() { WorkLocationId = 10, CityCategory = "Metro" }, new() { WorkLocationId = 20, CityCategory = "NonMetro" }],
        Rules = [new() { Id = "metro", ComponentId = "HRA", CityCategory = "Metro", CalculationType = "Formula", Formula = "BASIC*20%" },
            new() { Id = "other", ComponentId = "HRA", CityCategory = "NonMetro", CalculationType = "Formula", Formula = "BASIC*10%" }],
        Bindings = [new() { TemplateId = "main", ComponentId = "HRA", Source = "LocationRule", Scope = "PerLocation" }]
    };

    [Fact]
    public void ProjectionUsesOnlyExactOwnedLocationAndDoesNotPropagateByCityName()
    {
        var locations = new List<WorkLocation> { new() { Id = 10, ClientId = 7, City = "Delhi" },
            new() { Id = 30, ClientId = 7, City = "Delhi" }, new() { Id = 40, ClientId = 8, City = "Delhi" } };
        WorkLocationSalaryCategory.Project(locations, new Dictionary<int, LocationSalaryRulesDocument> { [7] = Document() });
        Assert.Equal("Metro", locations[0].SalaryCityCategory);
        Assert.Equal("", locations[1].SalaryCityCategory); Assert.Equal("", locations[2].SalaryCityCategory);
    }

    [Fact]
    public void WrongOwnerOrDuplicateSavedLocationCannotBeProjected()
    {
        var document = Document(); document.ClientId = 8;
        Assert.Throws<InvalidOperationException>(() => WorkLocationSalaryCategory.Project([new() { Id = 10, ClientId = 7 }], new Dictionary<int, LocationSalaryRulesDocument> { [7] = document }));
        document.ClientId = 7; document.Locations.Add(new() { WorkLocationId = 10, CityCategory = "NonMetro" });
        Assert.Throws<InvalidOperationException>(() => WorkLocationSalaryCategory.ReadStored(7, JsonSerializer.Serialize(document, LocationSalaryRules.Json)));
    }

    [Fact]
    public void CompactCategoryProjectionAcceptsLegacyPropertyCasingWithoutLoadingFormulaPayloads()
    {
        var projected = WorkLocationSalaryCategory.ReadProjection(7, "1", "7", "5", "[{\"WorkLocationId\":10,\"CityCategory\":\"Metro\"}]");
        Assert.Equal("Metro", Assert.Single(projected.Locations).CityCategory);
        Assert.Empty(projected.Rules); Assert.Empty(projected.Bindings); Assert.Equal(5, projected.Revision);
        var legacyWithoutLocations = WorkLocationSalaryCategory.ReadProjection(7, null, "7", "2", null);
        Assert.Empty(legacyWithoutLocations.Locations); Assert.Equal(1, legacyWithoutLocations.SchemaVersion);
    }

    [Theory]
    [InlineData("2", "7", "5", "[]")]
    [InlineData("1", "8", "5", "[]")]
    [InlineData("1", "7", "0", "[]")]
    [InlineData("1", "7", "5", "null")]
    [InlineData("1", "7", "5", "[{\"workLocationId\":10,\"cityCategory\":\"\"}]")]
    [InlineData("1", "7", "5", "[{\"workLocationId\":10,\"cityCategory\":\"Metro\"},{\"workLocationId\":10,\"cityCategory\":\"NonMetro\"}]")]
    [InlineData("1", "null", "5", "[]")]
    public void CompactProjectionRejectsWrongOwnerVersionOrMalformedCategories(string schema, string owner, string revision, string locations)
    {
        Assert.Throws<InvalidOperationException>(() => WorkLocationSalaryCategory.ReadProjection(7, schema, owner, revision, locations));
    }

    [Fact]
    public void OneUnreadableClientsCategoriesDoNotHideOtherWorkLocationsOrPretendItsClassificationIsUnset()
    {
        var locations = new List<WorkLocation> { new() { Id = 10, ClientId = 7 }, new() { Id = 20, ClientId = 8 }, new() { Id = 30, ClientId = 9 } };
        WorkLocationSalaryCategory.Project(locations, new Dictionary<int, LocationSalaryRulesDocument> { [7] = Document() }, new Dictionary<int, string> { [8] = "Review this client's stored location categories." });
        Assert.Equal(3, locations.Count); Assert.Equal("Metro", locations[0].SalaryCityCategory); Assert.Null(locations[0].SalaryCityCategoryError);
        Assert.Null(locations[1].SalaryCityCategory); Assert.Contains("stored location", locations[1].SalaryCityCategoryError); Assert.Equal("", locations[2].SalaryCityCategory);
        var addressOnly = JsonSerializer.Deserialize<WorkLocation>(JsonSerializer.Serialize(locations[1], LocationSalaryRules.Json), LocationSalaryRules.Json)!;
        Assert.Null(addressOnly.SalaryCityCategory); // Unknown categories are never posted back as an explicit clear.
    }

    [Fact]
    public void LegacyWriteWithoutCategoryPreservesClassificationRevisionAndRules()
    {
        var location = JsonSerializer.Deserialize<WorkLocation>("{\"id\":10,\"clientId\":7,\"name\":\"HQ\"}", LocationSalaryRules.Json)!;
        var document = Document(); var before = JsonSerializer.Serialize(document, LocationSalaryRules.Json);
        Assert.Null(location.SalaryCityCategory);
        Assert.False(WorkLocationSalaryCategory.Update(document, 7, 10, location.SalaryCityCategory, 88, DateTime.UtcNow));
        Assert.Equal(before, JsonSerializer.Serialize(document, LocationSalaryRules.Json));
    }

    [Fact]
    public void UnchangedCategoryDoesNotInvalidateAnOpenFormulaEditor()
    {
        var document = Document();
        Assert.False(WorkLocationSalaryCategory.Update(document, 7, 10, "Metro", 88, DateTime.UtcNow));
        Assert.Equal(5, document.Revision); Assert.Equal("old-actor", document.UpdatedBy);
    }

    [Fact]
    public void MasterChangeUpdatesOneCategoryAndReusesExistingDefaultFormulaWithoutChangingItsDefinition()
    {
        var document = Document(); var rules = document.Rules; var bindings = document.Bindings; var now = new DateTime(2026, 11, 28);
        Assert.Equal("BASIC*20%", LocationSalaryRules.ResolveAutomatic(document, "HRA", 10)!.Rule.Formula);
        Assert.True(WorkLocationSalaryCategory.Update(document, 7, 10, "NonMetro", 88, now));
        Assert.Equal("BASIC*10%", LocationSalaryRules.ResolveAutomatic(document, "HRA", 10)!.Rule.Formula);
        Assert.Equal("NonMetro", document.Locations.Single(location => location.WorkLocationId == 20).CityCategory);
        Assert.Same(rules, document.Rules); Assert.Same(bindings, document.Bindings); Assert.True(document.FormulaRulesEnabled);
        Assert.Equal(6, document.Revision); Assert.Equal("88", document.UpdatedBy); Assert.Equal(now, document.UpdatedAtUtc);
    }

    [Fact]
    public void ExplicitBlankClearsOnlyTheMasterCategoryAndRetainsDefaultRules()
    {
        var document = Document();
        Assert.True(WorkLocationSalaryCategory.Update(document, 7, 10, "", 88, DateTime.UtcNow));
        Assert.DoesNotContain(document.Locations, location => location.WorkLocationId == 10);
        Assert.Null(LocationSalaryRules.ResolveAutomatic(document, "HRA", 10));
        Assert.Equal(2, document.Rules.Count); Assert.Single(document.Bindings);
    }

    [Fact]
    public void ExistingCustomLabelIsPreservedButMasterDoesNotInventNewCustomCategories()
    {
        var document = Document(); document.Locations[0].CityCategory = "Existing custom category";
        Assert.False(WorkLocationSalaryCategory.Update(document, 7, 10, "Existing custom category", 88, DateTime.UtcNow));
        Assert.Throws<InvalidOperationException>(() => WorkLocationSalaryCategory.Update(document, 7, 20, "Existing custom category", 88, DateTime.UtcNow));
        Assert.Equal(5, document.Revision);
    }

    [Theory]
    [InlineData("metro")]
    [InlineData("Non-Metro")]
    [InlineData(" Metro ")]
    [InlineData("Unknown")]
    public void InvalidNewCategoryLeavesTheDocumentUntouched(string value)
    {
        var document = Document(); var before = JsonSerializer.Serialize(document, LocationSalaryRules.Json);
        Assert.Throws<InvalidOperationException>(() => WorkLocationSalaryCategory.Update(document, 7, 10, value, 88, DateTime.UtcNow));
        Assert.Equal(before, JsonSerializer.Serialize(document, LocationSalaryRules.Json));
    }

    [Fact]
    public void FormulaSaveCannotOverwriteMasterCategoriesAndRetainsInactiveCategories()
    {
        var current = Document(); var request = new SaveLocationSalaryRulesRequest { Locations = [new() { WorkLocationId = 10, CityCategory = "NonMetro" }] };
        var stored = WorkLocationSalaryCategory.PreserveForFormulaSave(current, request, [10]);
        Assert.Equal("Metro", Assert.Single(request.Locations).CityCategory);
        Assert.Equal(2, stored.Count); Assert.Contains(stored, location => location.WorkLocationId == 20 && location.CityCategory == "NonMetro");
        request.Locations[0].CityCategory = "NonMetro";
        Assert.Equal("Metro", stored.Single(location => location.WorkLocationId == 10).CityCategory);
        Assert.Equal("Metro", current.Locations[0].CityCategory);
    }

    [Fact]
    public void ChangedMasterRevisionReturnsAnActionableConflictForStaleFormulaSave()
    {
        var document = Document(); WorkLocationSalaryCategory.Update(document, 7, 10, "NonMetro", 88, DateTime.UtcNow);
        var error = Assert.Throws<System.Data.DBConcurrencyException>(() => LocationSalaryRules.RequireRevision(document.Revision, 5));
        Assert.Contains("Work Location categories", error.Message); Assert.Contains("Reload", error.Message);
    }

    [Fact]
    public void NewUnsetMasterNeedsNoSettingsDocumentButFirstClassificationUsesExistingVersionOneShape()
    {
        var document = new LocationSalaryRulesDocument { ClientId = 7 };
        Assert.False(WorkLocationSalaryCategory.Update(document, 7, 10, "", 88, DateTime.UtcNow)); Assert.Equal(0, document.Revision);
        Assert.True(WorkLocationSalaryCategory.Update(document, 7, 10, "Metro", 88, DateTime.UtcNow));
        var saved = WorkLocationSalaryCategory.ReadStored(7, JsonSerializer.Serialize(document, LocationSalaryRules.Json));
        Assert.Equal(1, saved.SchemaVersion); Assert.Equal(1, saved.Revision); Assert.Empty(saved.Rules); Assert.Empty(saved.Bindings);
    }
}
