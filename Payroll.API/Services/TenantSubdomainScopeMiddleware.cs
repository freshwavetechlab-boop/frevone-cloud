using Payroll.API.Models;
using Payroll.API.Repositories;
using Microsoft.Extensions.Caching.Memory;

namespace Payroll.API.Services;

public sealed class TenantSubdomainScopeMiddleware(RequestDelegate next, IConfiguration configuration, IMemoryCache cache)
{
    public async Task InvokeAsync(HttpContext context, OrganizationRepository organizations)
    {
        if (!TenantSubdomain.TryGetFromRequest(context, configuration["TenantDomains:RootDomain"], out var subdomain))
        {
            await next(context);
            return;
        }

        var client = await cache.GetOrCreateAsync($"client-subdomain:{subdomain}", entry =>
        {
            entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(2);
            return organizations.GetClientBrandBySubdomainAsync(subdomain);
        });
        if (client is null)
        {
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            await context.Response.WriteAsJsonAsync(new { error = "This client workspace is not configured." });
            return;
        }

        context.Items["TenantClientId"] = client.Id;
        if (context.Items["User"] is AuthUser user)
        {
            if (!TenantSubdomain.CanAccessClient(user, client.Id))
            {
                context.Response.StatusCode = StatusCodes.Status403Forbidden;
                await context.Response.WriteAsJsonAsync(new { error = "Your account does not have access to this client workspace." });
                return;
            }

            var scoped = SelectedClientAccess.ForRequest(user, client.Id);
            scoped.ClientAccessMode = "Selected";
            scoped.AssignedClientIds = [client.Id];
            context.Items["User"] = scoped;
            context.Request.Headers[SelectedClientScopeMiddleware.Header] = client.Id.ToString(System.Globalization.CultureInfo.InvariantCulture);
        }

        await next(context);
    }
}
