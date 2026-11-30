using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class MailboxNotificationTests
{
    [Fact]
    public async Task Notification_guards_run_before_any_database_access()
    {
        var repository = new CommunicationRepository(new ConfigurationBuilder().Build(), new EphemeralDataProtectionProvider(), [], NullLogger<CommunicationRepository>.Instance);
        var user = new AuthUser { Id = 7, IsActive = true, Permissions = ["employees.manage"] };
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => repository.MailboxNotificationsAsync(user));
        user.Permissions = ["recruitment.offer.issue"];
        await Assert.ThrowsAsync<InvalidOperationException>(() => repository.MailboxNotificationsAsync(user, -1));
        await Assert.ThrowsAsync<InvalidOperationException>(() => repository.MailboxNotificationsAsync(user, 0, 51));
        user.MustChangePassword = true;
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => repository.MailboxNotificationsAsync(user));
    }

    private sealed class Ownership : ISelectedClientOwnershipLookup
    {
        public Task<int?> ClientIdAsync(ScopeOwnershipReference reference, CancellationToken token = default) => Task.FromResult<int?>(null);
    }

    [Theory]
    [InlineData("GET", "?offset=0&limit=20", null, true)]
    [InlineData("GET", "?clientId=20", null, false)]
    [InlineData("GET", "", "20", false)]
    [InlineData("POST", "", null, false)]
    public async Task Only_the_exact_aggregate_read_retains_the_authenticated_identity(string method, string query, string? header, bool allowed)
    {
        var user = new AuthUser { Id = 7, IsActive = true, ClientAccessMode = "Selected", AssignedClientIds = [20, 21], Permissions = ["recruitment.offer.issue"] };
        var context = new DefaultHttpContext(); context.Items["User"] = user;
        context.Request.Method = method; context.Request.Path = "/api/communication/mail-notifications"; context.Request.QueryString = new(query);
        context.Response.Body = new MemoryStream();
        if (header is not null) context.Request.Headers[SelectedClientScopeMiddleware.Header] = header;
        var reached = false;
        await new SelectedClientScopeMiddleware(next => { reached = true; Assert.Same(user, next.Items["User"]); return Task.CompletedTask; }).InvokeAsync(context, new Ownership());
        Assert.Equal(allowed, reached);
        if (!allowed) Assert.Equal(403, context.Response.StatusCode);
    }
}
