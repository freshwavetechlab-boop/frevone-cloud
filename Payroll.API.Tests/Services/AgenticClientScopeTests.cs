using System.Text;
using Microsoft.AspNetCore.Http;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class AgenticClientScopeTests
{
    private sealed class Lookup : ISelectedClientOwnershipLookup
    {
        public Dictionary<ScopeOwnershipReference, int?> Owners { get; } = [];
        public Task<int?> ClientIdAsync(ScopeOwnershipReference reference, CancellationToken cancellationToken = default)
            => Task.FromResult(Owners.GetValueOrDefault(reference));
    }

    private static DefaultHttpContext Context(string path, string body, string query = "")
    {
        var context = new DefaultHttpContext();
        context.Items["User"] = new AuthUser { Id = 8, IsActive = true, ClientAccessMode = "Selected",
            AssignedClientIds = [20, 21], Permissions = ["recruitment.manage"] };
        context.Request.Method = "POST"; context.Request.Path = path; context.Request.QueryString = new(query);
        context.Request.Headers[SelectedClientScopeMiddleware.Header] = "20";
        context.Request.Body = new MemoryStream(Encoding.UTF8.GetBytes(body));
        context.Request.ContentLength = context.Request.Body.Length; context.Request.ContentType = "application/json";
        context.Response.Body = new MemoryStream();
        return context;
    }

    [Theory]
    [InlineData(20, true)]
    [InlineData(21, true)]
    [InlineData(99, false)]
    public async Task Read_only_setup_options_preserve_assigned_source_choices_but_validate_target_rows(int owner, bool allowed)
    {
        var lookup = new Lookup(); lookup.Owners[new("document-roster", "5")] = owner;
        var context = Context("/api/recruitment/document-roster/setup/options", $"{{\"clientId\":{owner},\"rosterIds\":[5]}}");
        var called = false;
        await new SelectedClientScopeMiddleware(ctx =>
        {
            called = true;
            Assert.Null(((AuthUser)ctx.Items["User"]!).ClientId);
            return Task.CompletedTask;
        }).InvokeAsync(context, lookup);
        Assert.Equal(allowed, called);
        Assert.Equal(allowed ? 200 : 403, context.Response.StatusCode);
    }

    [Fact]
    public async Task Setup_options_cannot_smuggle_another_clients_roster_row()
    {
        var lookup = new Lookup(); lookup.Owners[new("document-roster", "5")] = 21;
        var context = Context("/api/recruitment/document-roster/setup/options", "{\"clientId\":20,\"rosterIds\":[5]}");
        var called = false;
        await new SelectedClientScopeMiddleware(_ => { called = true; return Task.CompletedTask; }).InvokeAsync(context, lookup);
        Assert.False(called); Assert.Equal(403, context.Response.StatusCode);
    }

    [Theory]
    [InlineData(21, 21, true)]
    [InlineData(99, 99, false)]
    [InlineData(21, 20, false)]
    public async Task Pipeline_copy_validates_target_and_both_source_owners_without_narrowing_away_permitted_source(int pipelineOwner, int versionOwner, bool allowed)
    {
        var lookup = new Lookup();
        lookup.Owners[new("pipeline", "11")] = pipelineOwner;
        lookup.Owners[new("pipeline-version", "12")] = versionOwner;
        var context = Context("/api/recruitment/document-roster/setup/pipeline",
            "{\"mode\":\"Copy\",\"sourcePipelineId\":11,\"sourceVersionId\":12,\"name\":\"Target journey\"}", "?clientId=20");
        var called = false;
        await new SelectedClientScopeMiddleware(ctx =>
        {
            called = true; Assert.Null(((AuthUser)ctx.Items["User"]!).ClientId);
            return Task.CompletedTask;
        }).InvokeAsync(context, lookup);
        Assert.Equal(allowed, called); Assert.Equal(allowed ? 200 : 403, context.Response.StatusCode);
    }

    [Theory]
    [InlineData(20, true)]
    [InlineData(21, false)]
    public async Task Business_apply_stays_single_client_and_checks_roster_ids(int owner, bool allowed)
    {
        var lookup = new Lookup(); lookup.Owners[new("document-roster", "5")] = owner;
        var context = Context("/api/recruitment/document-roster/setup/apply", "{\"clientId\":20,\"rosterIds\":[5],\"groups\":[]}");
        var called = false;
        await new SelectedClientScopeMiddleware(_ => { called = true; return Task.CompletedTask; }).InvokeAsync(context, lookup);
        Assert.Equal(allowed, called); Assert.Equal(allowed ? 200 : 403, context.Response.StatusCode);
    }

    [Fact]
    public async Task Only_exact_suggestion_endpoint_is_allowed_and_it_keeps_normal_client_context()
    {
        var context = Context("/api/agentic/suggestions", "{\"clientId\":20,\"module\":\"recruitment-offer-import\",\"groups\":[]}");
        var called = false;
        await new SelectedClientScopeMiddleware(ctx =>
        {
            called = true; Assert.Equal(20, ((AuthUser)ctx.Items["User"]!).ClientId);
            return Task.CompletedTask;
        }).InvokeAsync(context, new Lookup());
        Assert.True(called);
        Assert.False(SelectedClientOwnershipCatalog.IsAllowedScopedRequest("POST", "/api/agentic/execute"));
        Assert.False(SelectedClientOwnershipCatalog.IsAllowedScopedRequest("GET", "/api/agentic/suggestions"));
    }
}
