using Microsoft.Extensions.Configuration;

namespace Payroll.API.Services;

public static class PortalCorsPolicy
{
    public static bool IsAllowedOrigin(string? origin, IConfiguration configuration, bool allowLocalhost = false)
    {
        if (!Uri.TryCreate(origin, UriKind.Absolute, out var uri)
            || uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps
            || !string.IsNullOrEmpty(uri.UserInfo)
            || uri.AbsolutePath != "/"
            || !string.IsNullOrEmpty(uri.Query)
            || !string.IsNullOrEmpty(uri.Fragment))
            return false;

        if (allowLocalhost && (uri.IsLoopback || uri.Host.Equals("localhost", StringComparison.OrdinalIgnoreCase)))
            return true;

        if (!uri.IsDefaultPort) return false;

        var authority = uri.GetLeftPart(UriPartial.Authority);
        var configuredOrigins = configuration.GetSection("Cors:AllowedOrigins").GetChildren();
        if (configuredOrigins.Any(item => string.Equals(
                item.Value?.Trim().TrimEnd('/'), authority, StringComparison.OrdinalIgnoreCase)))
            return true;

        return uri.Scheme == Uri.UriSchemeHttps
            && TenantSubdomain.TryGetFromOrigin(origin, configuration["TenantDomains:RootDomain"], out _);
    }
}
