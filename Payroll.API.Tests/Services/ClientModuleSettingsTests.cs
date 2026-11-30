using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Services;
using Xunit;

namespace Payroll.API.Tests.Services;

public class ClientModuleSettingsTests
{
    [Theory]
    [InlineData("payroll-location-salary-rules")]
    [InlineData("manual_location_attendance:2026-12")]
    public void BothAffectedModulesHaveDistinctBoundedKeysEvenWithTheLegacyGlobalUniqueIndex(string legacy)
    {
        var keys = new HashSet<string> { legacy, ClientModuleSettings.QualifiedCode(42, legacy), ClientModuleSettings.QualifiedCode(51, legacy) };
        Assert.Equal(3, keys.Count); Assert.All(keys, key => Assert.InRange(key.Length, 1, 80));
        Assert.EndsWith(":client:42", ClientModuleSettings.QualifiedCode(42, legacy));
    }

    [Theory]
    [InlineData("payroll-location-salary-rules")]
    [InlineData("manual_location_attendance:2026-12")]
    public void AContaminatedLegacyRowIsNotAdoptedByEitherClientOrTransferred(string legacy)
    {
        var contaminated = new ClientModuleSettings.Identity(42, legacy, 51);
        Assert.Null(ClientModuleSettings.SelectOwnedCode(42, legacy, [contaminated]));
        Assert.Throws<InvalidOperationException>(() => ClientModuleSettings.SelectOwnedCode(51, legacy, [contaminated]));
        var fresh = new ClientModuleSettings.Identity(42, ClientModuleSettings.QualifiedCode(42, legacy), 42);
        Assert.Equal(fresh.ModuleCode, ClientModuleSettings.SelectOwnedCode(42, legacy, [contaminated, fresh]));
        Assert.Equal(51, contaminated.JsonOwner); Assert.Equal(42, contaminated.ClientId);
    }

    [Fact]
    public void ValidLegacyDataRemainsReadableButQualifiedRevisionIsAuthoritative()
    {
        const string legacy = "payroll-location-salary-rules";
        var previous = new ClientModuleSettings.Identity(42, legacy, 42);
        Assert.Equal(legacy, ClientModuleSettings.SelectOwnedCode(42, legacy, [previous]));
        var current = new ClientModuleSettings.Identity(42, ClientModuleSettings.QualifiedCode(42, legacy), 42);
        Assert.Equal(current.ModuleCode, ClientModuleSettings.SelectOwnedCode(42, legacy, [previous, current]));
        Assert.Throws<InvalidOperationException>(() => ClientModuleSettings.SelectOwnedCode(42, legacy, [current with { JsonOwner = 51 }]));
        Assert.Throws<InvalidOperationException>(() => ClientModuleSettings.SelectOwnedCode(42, legacy, [previous with { JsonOwner = null }]));
    }

    [Fact]
    public void JsonOwnerAcceptsExistingCasingButRejectsAmbiguousOrUnprovenOwnership()
    {
        Assert.Equal(42, ClientModuleSettings.JsonOwner("{\"ClientId\":42,\"Month\":\"2026-12\"}"));
        Assert.Equal(42, ClientModuleSettings.JsonOwner("{\"clientId\":42,\"locations\":[]}"));
        Assert.Equal(42, ClientModuleSettings.JsonOwner("{\"clientId\":\"42\"}"));
        Assert.Null(ClientModuleSettings.JsonOwner("{\"clientId\":42,\"ClientId\":51}"));
        Assert.Null(ClientModuleSettings.JsonOwner("{}")); Assert.Null(ClientModuleSettings.JsonOwner("[]"));
        Assert.Throws<InvalidOperationException>(() => ClientModuleSettings.JsonOwner("{bad"));
    }

    [Fact]
    public void QualifiedWritesCannotClaimAnotherPhysicalOwnerOrAnAmbiguousKey()
    {
        ClientModuleSettings.RequireWriteOwner(42, []);
        ClientModuleSettings.RequireWriteOwner(42, [42]);
        Assert.Throws<InvalidOperationException>(() => ClientModuleSettings.RequireWriteOwner(42, [51]));
        Assert.Throws<InvalidOperationException>(() => ClientModuleSettings.RequireWriteOwner(42, [42, 42]));
    }

    [Fact]
    public void MasterCategoryAndFormulaRulesRoundtripWithoutUsingTheLegacyRow()
    {
        var document = new LocationSalaryRulesDocument { ClientId = 42 };
        WorkLocationSalaryCategory.Update(document, 42, 100, "Metro", 9, DateTime.UtcNow);
        document.Rules.Add(new() { Id = "hra", ComponentId = "10", WorkLocationId = 100, CalculationType = "Formula", Formula = "BASIC * 20%" });
        document.Revision++;
        var json = JsonSerializer.Serialize(document, LocationSalaryRules.Json);
        var stored = new ClientModuleSettings.Stored { ClientId = 42, ModuleCode = ClientModuleSettings.QualifiedCode(42, LocationSalaryRules.ModuleCode), Enabled = true, Json = json };
        ClientModuleSettings.RequireReadback(42, LocationSalaryRules.ModuleCode, json, true, stored);
        var reloaded = WorkLocationSalaryCategory.ReadStored(42, stored.Json);
        Assert.Equal("Metro", Assert.Single(reloaded.Locations).CityCategory);
        Assert.Equal("BASIC * 20%", Assert.Single(reloaded.Rules).Formula);
        Assert.Equal(2, reloaded.Revision);
        Assert.Throws<InvalidOperationException>(() => ClientModuleSettings.RequireReadback(42, LocationSalaryRules.ModuleCode, json, true,
            new() { ClientId = 42, ModuleCode = LocationSalaryRules.ModuleCode, Enabled = true, Json = json }));
    }

    [Fact]
    public void ReadbackRequiresTheExactSavedOwnerContentsAndEnabledState()
    {
        const string legacy = "manual_location_attendance:2026-12";
        const string json = "{\"ClientId\":42,\"Month\":\"2026-12\",\"Revision\":1,\"Amount\":1200.00,\"Rows\":[]}";
        var saved = new ClientModuleSettings.Stored { ClientId = 42, ModuleCode = ClientModuleSettings.QualifiedCode(42, legacy), Enabled = true,
            Json = "{ \"Rows\": [], \"Amount\": 1200.0, \"Revision\": 1, \"Month\": \"2026-12\", \"ClientId\": 42 }" };
        ClientModuleSettings.RequireReadback(42, legacy, json, true, saved);
        Assert.Throws<InvalidOperationException>(() => ClientModuleSettings.RequireReadback(42, legacy, json, false, saved));
        saved.Json = json.Replace("\"Revision\":1", "\"Revision\":2");
        Assert.Throws<InvalidOperationException>(() => ClientModuleSettings.RequireReadback(42, legacy, json, true, saved));
        saved.Json = json.Replace("\"ClientId\":42", "\"ClientId\":51");
        Assert.Throws<InvalidOperationException>(() => ClientModuleSettings.RequireReadback(42, legacy, json, true, saved));
    }

    [Theory]
    [InlineData("1e100", "1.0000000000000001e100")]
    [InlineData("1e1000", "1e2000")]
    public void UnsupportedLargeNumbersCannotPassReadbackThroughApproximateOrInfiniteEquality(string expected, string actual)
    {
        const string legacy = "payroll-location-salary-rules";
        var json = "{\"ClientId\":42,\"Value\":" + expected + "}";
        var saved = new ClientModuleSettings.Stored { ClientId = 42, ModuleCode = ClientModuleSettings.QualifiedCode(42, legacy), Enabled = true,
            Json = "{\"ClientId\":42,\"Value\":" + actual + "}" };
        Assert.Throws<InvalidOperationException>(() => ClientModuleSettings.RequireReadback(42, legacy, json, true, saved));
        saved.Json = json;
        ClientModuleSettings.RequireReadback(42, legacy, json, true, saved);
    }
}
