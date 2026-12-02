using System.Text.RegularExpressions;
using Payroll.API.Models;

namespace Payroll.API.Services;

public static partial class TenantSubdomain
{
    private static readonly HashSet<string> Reserved = new(StringComparer.OrdinalIgnoreCase)
        { "www", "api", "admin", "app", "careers", "ess", "mss", "frevone", "gad-hrms", "gad-ess", "api-frevone", "coolify" };

    public static string Normalize(string? value)
    {
        var normalized = (value ?? string.Empty).Trim().TrimEnd('.').ToLowerInvariant();
        if (normalized.Length == 0) return string.Empty;
        if (normalized.Length > 63 || Reserved.Contains(normalized) || !LabelRegex().IsMatch(normalized))
            throw new ArgumentException("Use a unique DNS label for the client subdomain (letters, numbers and hyphens only).");
        return normalized;
    }

    public static bool CanAccessClient(AuthUser user, int clientId) => clientId > 0
        && (SelectedClientAccess.IsUnrestrictedAdministrator(user)
            || SelectedClientAccess.IsSelected(user) && user.AssignedClientIds.Contains(clientId)
            || !SelectedClientAccess.IsSelected(user) && user.ClientId == clientId);

    public static bool CanLoginToWorkspace(AuthUser user, int? clientId)
    {
        if (user.Id <= 0 || !user.IsActive) return false;
        if (clientId.HasValue) return CanAccessClient(user, clientId.Value);
        // Root sign-in is reserved for administrators with no client association.
        // Password-change-required administrators must still be able to sign in to change it.
        return user.ClientId is null && !SelectedClientAccess.IsSelected(user)
            && user.AssignedClientIds.Count == 0
            && (user.Roles.Contains("super_admin", StringComparer.OrdinalIgnoreCase)
                || user.Permissions.Any(p => p is "settings.manage" or "security.manage"));
    }

    public static bool TryGetFromOrigin(string? origin, string? rootDomain, out string subdomain)
    {
        subdomain = string.Empty;
        if (!Uri.TryCreate(origin, UriKind.Absolute, out var uri) || !string.IsNullOrEmpty(uri.UserInfo)
            || uri.AbsolutePath != "/" || !string.IsNullOrEmpty(uri.Query) || !string.IsNullOrEmpty(uri.Fragment)) return false;
        var root = (rootDomain ?? string.Empty).Trim().Trim('.').ToLowerInvariant();
        var host = uri.Host.TrimEnd('.').ToLowerInvariant();
        if (root.Length == 0 || !host.EndsWith('.' + root, StringComparison.Ordinal)) return false;
        var prefix = host[..^(root.Length + 1)];
        if (prefix.Contains('.') || Reserved.Contains(prefix) || !LabelRegex().IsMatch(prefix)) return false;
        subdomain = prefix;
        return true;
    }

    public static bool TryGetFromRequest(HttpContext context, string? rootDomain, out string subdomain)
    {
        var origin = context.Request.Headers.Origin.ToString();
        // A direct tenant host must remain scoped even if an Origin points to the central portal.
        if (TryGetFromOrigin($"{context.Request.Scheme}://{context.Request.Host.Value}", rootDomain, out subdomain))
            return true;
        return TryGetFromOrigin(origin, rootDomain, out subdomain);
    }

    [GeneratedRegex("^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$", RegexOptions.CultureInvariant)]
    private static partial Regex LabelRegex();
}
