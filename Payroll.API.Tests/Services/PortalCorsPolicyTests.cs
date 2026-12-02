using Microsoft.Extensions.Configuration;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class PortalCorsPolicyTests
{
    private static IConfiguration Configuration() => new ConfigurationBuilder()
        .AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["TenantDomains:RootDomain"] = "frevone.frevo.co.in",
            ["Cors:AllowedOrigins:0"] = "https://frevone.frevo.co.in",
            ["Cors:AllowedOrigins:1"] = "https://gad-hrms.frevo.co.in",
            ["Cors:AllowedOrigins:2"] = "https://gad-ess.frevo.co.in"
        })
        .Build();

    [Theory]
    [InlineData("https://litenergys.frevone.frevo.co.in")]
    [InlineData("https://frevone.frevo.co.in")]
    [InlineData("https://gad-hrms.frevo.co.in")]
    public void Allows_configured_portals_and_client_tenant_origins(string origin) =>
        Assert.True(PortalCorsPolicy.IsAllowedOrigin(origin, Configuration()));

    [Fact]
    public void Allows_localhost_only_when_development_is_enabled() =>
        Assert.True(PortalCorsPolicy.IsAllowedOrigin("http://localhost:5173", Configuration(), allowLocalhost: true));

    [Theory]
    [InlineData("https://litenergys.evil.example")]
    [InlineData("http://litenergys.frevone.frevo.co.in")]
    [InlineData("https://a.b.frevone.frevo.co.in")]
    [InlineData("https://litenergys.frevone.frevo.co.in:8443")]
    [InlineData("https://gad-hrms.frevo.co.in.evil.example")]
    [InlineData("http://localhost:5173")]
    public void Rejects_unconfigured_or_malformed_origins(string origin) =>
        Assert.False(PortalCorsPolicy.IsAllowedOrigin(origin, Configuration()));
}
