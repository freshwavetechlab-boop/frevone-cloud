using System.Net;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class EssProfileDocumentAccessTests
{
    [Fact]
    public async Task Documents_endpoint_rejects_unlinked_inactive_unpermitted_and_password_change_actors_before_repository_access()
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        var actor = new AuthUser();
        await using var app = builder.Build();
        app.MapEssProfileDocuments(_ => actor);
        await app.StartAsync();
        using var http = new HttpClient { BaseAddress = new Uri(app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single()) };
        foreach (var denied in new[]
        {
            new AuthUser { Id = 1, IsActive = false, EmployeeId = 10, Permissions = ["ess.self"] },
            new AuthUser { Id = 1, IsActive = true, EmployeeId = null, Permissions = ["ess.self"] },
            new AuthUser { Id = 1, IsActive = true, EmployeeId = 0, Permissions = ["ess.self"] },
            new AuthUser { Id = 1, IsActive = true, EmployeeId = 10, Permissions = ["employees.manage"] },
            new AuthUser { Id = 1, IsActive = true, EmployeeId = 10, MustChangePassword = true, Permissions = ["ess.self"] }
        })
        {
            actor = denied;
            using var response = await http.GetAsync("/api/ess/profile/documents?employeeId=99&clientId=30");
            Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
            Assert.True(response.Headers.CacheControl?.NoStore);
            Assert.True(response.Headers.CacheControl?.Private);
        }
        await app.StopAsync();
    }
}
