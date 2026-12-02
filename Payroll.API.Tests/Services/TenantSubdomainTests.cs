using Payroll.API.Services;
using Payroll.API.Models;

namespace Payroll.API.Tests.Services;

public sealed class TenantSubdomainTests
{
    [Theory]
    [InlineData("https://acme.frevone.frevo.co.in", "frevone.frevo.co.in", "acme")]
    [InlineData("https://north-01.frevone.frevo.co.in", "frevone.frevo.co.in", "north-01")]
    public void Resolves_one_client_label_under_configured_root(string origin, string root, string expected)
    {
        Assert.True(TenantSubdomain.TryGetFromOrigin(origin, root, out var subdomain));
        Assert.Equal(expected, subdomain);
    }

    [Theory]
    [InlineData("https://frevone.frevo.co.in", "frevone.frevo.co.in")]
    [InlineData("https://frevo.co.in", "frevone.frevo.co.in")]
    [InlineData("https://api.frevo.co.in", "frevone.frevo.co.in")]
    [InlineData("https://gad-hrms.frevo.co.in", "frevone.frevo.co.in")]
    [InlineData("https://gad-ess.frevo.co.in", "frevone.frevo.co.in")]
    [InlineData("https://api-frevone.frevo.co.in", "frevone.frevo.co.in")]
    [InlineData("https://acme.other.com", "frevone.frevo.co.in")]
    [InlineData("https://a.b.frevone.frevo.co.in", "frevone.frevo.co.in")]
    [InlineData("https://acme.frevone.frevo.co.in/path", "frevone.frevo.co.in")]
    public void Rejects_root_reserved_foreign_nested_and_path_origins(string origin, string root)
    {
        Assert.False(TenantSubdomain.TryGetFromOrigin(origin, root, out _));
    }

    [Theory]
    [InlineData(" Acme-01 ", "acme-01")]
    [InlineData("", "")]
    public void Normalizes_subdomain_labels(string value, string expected) =>
        Assert.Equal(expected, TenantSubdomain.Normalize(value));

    [Theory]
    [InlineData("-acme")]
    [InlineData("acme-")]
    [InlineData("www")]
    [InlineData("two.labels")]
    [InlineData("acme_name")]
    public void Rejects_invalid_or_reserved_labels(string value) =>
        Assert.Throws<ArgumentException>(() => TenantSubdomain.Normalize(value));

    [Fact]
    public void Tenant_access_requires_client_binding_assignment_or_unrestricted_admin()
    {
        Assert.True(TenantSubdomain.CanAccessClient(new AuthUser { Id = 1, IsActive = true, ClientId = 12 }, 12));
        Assert.False(TenantSubdomain.CanAccessClient(new AuthUser { Id = 1, IsActive = true, ClientId = 13 }, 12));
        Assert.True(TenantSubdomain.CanAccessClient(new AuthUser { Id = 1, IsActive = true, ClientAccessMode = "Selected", AssignedClientIds = [12] }, 12));
        Assert.False(TenantSubdomain.CanAccessClient(new AuthUser { Id = 1, IsActive = true, ClientAccessMode = "Selected", AssignedClientIds = [13] }, 12));
        Assert.False(TenantSubdomain.CanAccessClient(new AuthUser { Id = 1, IsActive = true }, 12));
        Assert.True(TenantSubdomain.CanAccessClient(new AuthUser { Id = 1, IsActive = true, Roles = ["super_admin"] }, 12));
    }
}
