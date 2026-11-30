using System.Data;
using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;

namespace Payroll.API.Services;

// ModuleCode was historically globally unique. Qualifying new keys isolates
// clients on both that legacy index and the newer (client_id, ModuleCode) index.
// Legacy rows are read only when both their physical and JSON owners agree.
internal static class ClientModuleSettings
{
    internal sealed record Identity(int ClientId, string ModuleCode, int? JsonOwner);
    internal sealed class Stored
    {
        public int ClientId { get; set; }
        public string ModuleCode { get; set; } = "";
        public bool Enabled { get; set; }
        public string Json { get; set; } = "";
    }

    internal static string QualifiedCode(int clientId, string legacyCode)
    {
        if (clientId <= 0 || string.IsNullOrWhiteSpace(legacyCode) || legacyCode.Contains(":client:", StringComparison.Ordinal))
            throw new InvalidOperationException("Select a valid client configuration.");
        var code = legacyCode + ":client:" + clientId.ToString(CultureInfo.InvariantCulture);
        if (code.Length > 80) throw new InvalidOperationException("The client configuration key is too long.");
        return code;
    }

    internal static int? JsonOwner(string json)
    {
        if (string.IsNullOrWhiteSpace(json)) throw new InvalidOperationException("The saved client configuration could not be read. No configuration was replaced.");
        try
        {
            using var document = JsonDocument.Parse(json);
            if (document.RootElement.ValueKind != JsonValueKind.Object) return null;
            var owners = document.RootElement.EnumerateObject().Where(property => property.Name.Equals("clientId", StringComparison.OrdinalIgnoreCase)).ToArray();
            if (owners.Length != 1) return null;
            var value = owners[0].Value;
            if (value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var number)) return number;
            return value.ValueKind == JsonValueKind.String && int.TryParse(value.GetString(), NumberStyles.None, CultureInfo.InvariantCulture, out number) ? number : null;
        }
        catch (JsonException) { throw new InvalidOperationException("The saved client configuration could not be read. No configuration was replaced."); }
    }

    internal static string? SelectOwnedCode(int clientId, string legacyCode, IEnumerable<Identity> entries)
    {
        var code = QualifiedCode(clientId, legacyCode);
        var candidates = entries.Where(row => row.ModuleCode == code || row.ModuleCode == legacyCode).ToArray();
        if (candidates.Any(row => row.ClientId != clientId))
            throw new InvalidOperationException("The saved configuration key belongs to another client. No configuration was replaced.");
        var qualified = candidates.Where(row => row.ModuleCode == code).ToArray();
        if (qualified.Length > 1 || qualified.Any(row => row.JsonOwner != clientId))
            throw new InvalidOperationException("The saved client configuration owner is invalid. No configuration was replaced.");
        if (qualified.Length == 1) return code;
        var legacy = candidates.Where(row => row.ModuleCode == legacyCode).ToArray();
        if (legacy.Length > 1) throw new InvalidOperationException("The saved client configuration is ambiguous. No configuration was replaced.");
        // An old global-key collision can leave another client's JSON under this
        // row. Keep that evidence untouched; it is never either client's input.
        if (legacy.SingleOrDefault() is not { } previous) return null;
        if (previous.JsonOwner is null or <= 0)
            throw new InvalidOperationException("The saved client configuration owner could not be verified. No configuration was replaced.");
        return previous.JsonOwner == clientId ? legacyCode : null;
    }

    internal static async Task<Stored?> ReadAsync(MySqlConnection db, IDbTransaction? tx, int clientId, string legacyCode, bool locked = false)
    {
        var code = QualifiedCode(clientId, legacyCode);
        var entries = (await db.QueryAsync<Stored>("SELECT client_id ClientId,ModuleCode,IsEnabled Enabled,CAST(SettingsJson AS CHAR) Json FROM modulesettings WHERE client_id=@ClientId AND ModuleCode IN @Codes"
            + (locked ? " FOR UPDATE" : ""), new { ClientId = clientId, Codes = new[] { code, legacyCode } }, tx)).ToArray();
        // Qualified data supersedes legacy data, including malformed legacy JSON.
        var considered = entries.Any(row => row.ModuleCode == code) ? entries.Where(row => row.ModuleCode == code) : entries;
        var selected = SelectOwnedCode(clientId, legacyCode, considered.Select(row => new Identity(row.ClientId, row.ModuleCode, JsonOwner(row.Json))));
        return entries.SingleOrDefault(row => row.ModuleCode == selected);
    }

    internal static void RequireReadback(int clientId, string legacyCode, string expectedJson, bool enabled, Stored? stored)
    {
        if (stored is null || stored.ClientId != clientId || stored.ModuleCode != QualifiedCode(clientId, legacyCode)
            || stored.Enabled != enabled || JsonOwner(expectedJson) != clientId || JsonOwner(stored.Json) != clientId
            || !SameJson(expectedJson, stored.Json))
            throw new InvalidOperationException("The saved client configuration could not be verified. No changes were committed; reload before retrying.");
    }

    private static bool SameJson(string expected, string actual)
    {
        using var left = JsonDocument.Parse(expected); using var right = JsonDocument.Parse(actual);
        return SameValue(left.RootElement, right.RootElement);
    }

    private static bool SameValue(JsonElement left, JsonElement right)
    {
        if (left.ValueKind != right.ValueKind) return false;
        switch (left.ValueKind)
        {
            case JsonValueKind.Object:
                var expected = left.EnumerateObject().ToArray(); var saved = right.EnumerateObject().ToArray();
                if (expected.Length != saved.Length || expected.Select(property => property.Name).Distinct(StringComparer.Ordinal).Count() != expected.Length
                    || saved.Select(property => property.Name).Distinct(StringComparer.Ordinal).Count() != saved.Length) return false;
                return expected.All(property => right.TryGetProperty(property.Name, out var value) && SameValue(property.Value, value));
            case JsonValueKind.Array:
                return left.GetArrayLength() == right.GetArrayLength() && left.EnumerateArray().Zip(right.EnumerateArray()).All(pair => SameValue(pair.First, pair.Second));
            case JsonValueKind.Number:
                // MySQL stores JSON numerically: 1200.00 and 1200.0 are the same
                // amount. Decimal comparison preserves all supported payroll
                // values. Unsupported magnitudes require exact text: comparing
                // them as double could hide a changed value or an overflow.
                return left.TryGetDecimal(out var first) && right.TryGetDecimal(out var second) ? first == second : left.GetRawText() == right.GetRawText();
            case JsonValueKind.String: return left.GetString() == right.GetString();
            case JsonValueKind.True:
            case JsonValueKind.False:
            case JsonValueKind.Null: return true;
            default: return false;
        }
    }

    internal static void RequireWriteOwner(int clientId, IReadOnlyCollection<int> owners)
    {
        if (owners.Any(owner => owner != clientId) || owners.Count > 1)
            throw new InvalidOperationException("The saved configuration key belongs to another client. No configuration was replaced.");
    }

    internal static async Task WriteVerifiedAsync(MySqlConnection db, IDbTransaction tx, int clientId, string legacyCode, string json, bool enabled = true)
    {
        var code = QualifiedCode(clientId, legacyCode);
        if (JsonOwner(json) != clientId) throw new InvalidOperationException("The configuration belongs to another client. No changes were saved.");
        var owners = (await db.QueryAsync<int>("SELECT client_id FROM modulesettings WHERE ModuleCode=@Code FOR UPDATE", new { Code = code }, tx)).ToArray();
        RequireWriteOwner(clientId, owners);
        if (owners.Length == 0)
            await db.ExecuteAsync("INSERT INTO modulesettings(client_id,ModuleCode,IsEnabled,SettingsJson) VALUES(@ClientId,@Code,@Enabled,CAST(@Json AS JSON))", new { ClientId = clientId, Code = code, Enabled = enabled, Json = json }, tx);
        else
            await db.ExecuteAsync("UPDATE modulesettings SET IsEnabled=@Enabled,SettingsJson=CAST(@Json AS JSON) WHERE client_id=@ClientId AND ModuleCode=@Code", new { ClientId = clientId, Code = code, Enabled = enabled, Json = json }, tx);
        var saved = await db.QuerySingleOrDefaultAsync<Stored>("SELECT client_id ClientId,ModuleCode,IsEnabled Enabled,CAST(SettingsJson AS CHAR) Json FROM modulesettings WHERE client_id=@ClientId AND ModuleCode=@Code", new { ClientId = clientId, Code = code }, tx);
        RequireReadback(clientId, legacyCode, json, enabled, saved);
    }
}
