using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class ClientPublicPortalUrlTests
{
    [Theory]
    [InlineData(null)]
    [InlineData("https://gad-hrms.frevo.co.in")]
    [InlineData("https://frevone.frevo.co.in")]
    [InlineData("https://another.frevone.frevo.co.in")]
    [InlineData("https://unmanaged.example")]
    [InlineData("http://localhost:5173")]
    public void ProductionDestinationAlwaysUsesTheManagedClientSubdomain(string? origin) =>
        Assert.Equal("https://litenergys.frevone.frevo.co.in", PublicPortalUrlResolver.BuildClientBaseUrl("litenergys", "frevone.frevo.co.in", origin));

    [Theory]
    [InlineData("http://localhost:5173", "http://litenergys.localhost:5173")]
    [InlineData("http://another.localhost:5173", "http://litenergys.localhost:5173")]
    [InlineData("http://litenergys.localhost:5173", "http://litenergys.localhost:5173")]
    [InlineData("http://127.0.0.1:5173", "http://127.0.0.1:5173")]
    [InlineData(null, "http://litenergys.localhost")]
    public void LocalTestingUsesTheClientLocalHostAndUiPort(string? origin, string expected) =>
        Assert.Equal(expected, PublicPortalUrlResolver.BuildClientBaseUrl("litenergys", "localhost", origin));

    [Theory]
    [InlineData("", "frevone.frevo.co.in")]
    [InlineData("gad-hrms", "frevone.frevo.co.in")]
    [InlineData("client.evil", "frevone.frevo.co.in")]
    [InlineData("https://evil.example", "frevone.frevo.co.in")]
    [InlineData("client", "")]
    [InlineData("client", "frevone.frevo.co.in/evil")]
    [InlineData("client", "frevone.frevo.co.in@evil.example")]
    public void MissingOrInvalidClientDomainCannotBecomeAnArbitraryPublicUrl(string subdomain, string root) =>
        Assert.Equal("", PublicPortalUrlResolver.BuildClientBaseUrl(subdomain, root));

    [Fact]
    public void DifferentClientsGetDifferentAddressesWithoutARequestContext()
    {
        Assert.Equal("https://alpha.frevone.frevo.co.in", PublicPortalUrlResolver.BuildClientBaseUrl("ALPHA", "frevone.frevo.co.in"));
        Assert.Equal("https://beta.frevone.frevo.co.in", PublicPortalUrlResolver.BuildClientBaseUrl("beta", "frevone.frevo.co.in"));
    }
}
