using Dapper;
using Microsoft.AspNetCore.Http;
using MySqlConnector;

namespace Payroll.API.Services;

public sealed class PublicPortalUrlResolver(
    IHttpContextAccessor httpContextAccessor,
    IWebHostEnvironment environment,
    IConfiguration configuration)
{
    public async Task<string> ResolveClientBaseUrlAsync(int clientId, MySqlConnection? connection = null, MySqlTransaction? transaction = null)
    {
        if (clientId <= 0) return "";
        if (connection is not null) return await ReadAsync(connection, clientId, transaction);
        await using var db = new MySqlConnection(configuration.GetConnectionString("Default"));
        await db.OpenAsync();
        return await ReadAsync(db, clientId, null);
    }

    private async Task<string> ReadAsync(MySqlConnection db, int clientId, MySqlTransaction? transaction)
    {
        var subdomain = await db.ExecuteScalarAsync<string?>("SELECT Subdomain FROM clients WHERE Id=@Id AND IsActive=TRUE LIMIT 1", new { Id = clientId }, transaction);
        return BuildClientBaseUrl(subdomain, configuration["TenantDomains:RootDomain"], LocalRuntimeOrigin(), environment.IsDevelopment());
    }

    // The root domain is platform configuration; the client contributes only a validated DNS label.
    // Legacy candidate-portal URLs and request hosts cannot choose a production destination.
    public static string BuildClientBaseUrl(string? subdomain, string? rootDomain, string? runtimeOrigin = null, bool development = false)
    {
        string label;
        try { label = TenantSubdomain.Normalize(subdomain); }
        catch (ArgumentException) { return ""; }
        var root = (rootDomain ?? "").Trim().Trim('.').ToLowerInvariant();
        if (label.Length == 0 || root.Length == 0 || root.IndexOfAny(['/', ':', '@', '?', '#']) >= 0
            || Uri.CheckHostName(root) != UriHostNameType.Dns) return "";
        var localRoot = root == "localhost";
        if ((localRoot || development) && Uri.TryCreate(runtimeOrigin, UriKind.Absolute, out var local)
            && (local.Scheme == "http" || local.Scheme == "https") && IsLocalHost(local.Host)
            && local.UserInfo.Length == 0)
        {
            var host = local.Host.Equals("localhost", StringComparison.OrdinalIgnoreCase) || local.Host.EndsWith(".localhost", StringComparison.OrdinalIgnoreCase)
                ? label + ".localhost" : local.Host;
            return new UriBuilder(local.Scheme, host, local.IsDefaultPort ? -1 : local.Port).Uri.GetLeftPart(UriPartial.Authority);
        }
        return $"{(localRoot ? "http" : "https")}://{label}.{root}";
    }

    private string? LocalRuntimeOrigin()
    {
        var request = httpContextAccessor.HttpContext?.Request;
        if (request is null) return null;
        foreach (var value in new[] { request.Headers.Origin.FirstOrDefault(), request.Headers.Referer.FirstOrDefault(), $"{request.Scheme}://{request.Host.Value}" })
            if (Uri.TryCreate(value, UriKind.Absolute, out var uri) && IsLocalHost(uri.Host))
                return uri.GetLeftPart(UriPartial.Authority);
        return null;
    }

    private static bool IsLocalHost(string host) => host.Equals("localhost", StringComparison.OrdinalIgnoreCase)
        || host.EndsWith(".localhost", StringComparison.OrdinalIgnoreCase)
        || Uri.TryCreate($"http://{host}", UriKind.Absolute, out var uri) && uri.IsLoopback;
}
