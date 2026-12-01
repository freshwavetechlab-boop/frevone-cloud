using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.RegularExpressions;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class AuthRepository
{
    private static readonly ConcurrentDictionary<string, bool> NavigationColumnAvailability = new(StringComparer.Ordinal);
    private static string NavigationSchemaKey(MySqlConnection db) => db.ConnectionString;

    private static async Task<bool> HasNavigationVisibilityColumnAsync(MySqlConnection db, MySqlTransaction? transaction = null)
    {
        var key = NavigationSchemaKey(db);
        if (NavigationColumnAvailability.TryGetValue(key, out var available)) return available;
        available = await db.ExecuteScalarAsync<bool>(@"SELECT EXISTS(SELECT 1 FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='authroles' AND COLUMN_NAME='HiddenNavigationJson')", transaction: transaction);
        // Another API/worker may apply the additive column during a rolling
        // deployment. Do not keep a negative result after that schema exists.
        if (available) NavigationColumnAvailability[key] = true;
        return available;
    }

    private static async Task EnsureNavigationVisibilityColumnAsync(MySqlConnection db)
    {
        if (await HasNavigationVisibilityColumnAsync(db)) return;
        await EnsureColumnAsync(db, "authroles", "HiddenNavigationJson", "JSON NULL");
        NavigationColumnAvailability[NavigationSchemaKey(db)] = true;
    }

    private sealed class UserRoleNavigationRow
    {
        public int UserId { get; set; }
        public string Code { get; set; } = "";
        public string? NavigationJson { get; set; }
    }

    private sealed class RoleNavigationRow
    {
        public int Id { get; set; }
        public string? NavigationJson { get; set; }
    }

    private static List<string> ReadHiddenNavigationIds(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return [];
        try
        {
            return (JsonSerializer.Deserialize<List<string>>(json) ?? [])
                .Where(id => !string.IsNullOrWhiteSpace(id)).Distinct(StringComparer.Ordinal).ToList();
        }
        catch (JsonException) { return []; }
    }

    private static List<string> ValidateHiddenNavigationIds(IReadOnlyCollection<string> values)
    {
        if (values.Count > 1000 || values.Any(id => string.IsNullOrWhiteSpace(id) || id.Length > 256
            || !Regex.IsMatch(id, @"\A(?:module:|group:|/)[A-Za-z0-9._~:/?=&%+\-]*\z")))
            throw new InvalidOperationException("Choose valid module and menu visibility options.");
        return values.Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal).ToList();
    }

    private static List<string> EffectiveHiddenNavigationIds(AuthUser user, IEnumerable<UserRoleNavigationRow> assignedRoles)
    {
        // Navigation preferences never grant or revoke API permissions. Legacy
        // roles without a saved preference have no presentation opinion, so an
        // existing ESS role does not cancel a configured Career role. Configured
        // roles combine additively; an explicit [] means all menus are visible.
        // Keep the unrestricted owner able to administer the instance.
        if (user.ClientId is null && user.ClientAccessMode.Equals("Legacy", StringComparison.OrdinalIgnoreCase)
            && user.Roles.Contains("super_admin", StringComparer.OrdinalIgnoreCase)) return [];
        HashSet<string>? hidden = null;
        foreach (var role in assignedRoles)
        {
            if (string.IsNullOrWhiteSpace(role.NavigationJson)) continue;
            var roleHidden = ReadHiddenNavigationIds(role.NavigationJson);
            if (hidden is null) hidden = new(roleHidden, StringComparer.Ordinal);
            else hidden.IntersectWith(roleHidden);
            if (hidden.Count == 0) break;
        }
        return hidden?.Order(StringComparer.Ordinal).ToList() ?? [];
    }
}
