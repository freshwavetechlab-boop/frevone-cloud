using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class AgenticSuggestionTests
{
    private static AgenticSuggestionRequest Request() => new()
    {
        ClientId = 55, Module = "recruitment-offer-import", ClientName = "Example Research",
        Groups = [new() { Key = "role-location-project", RoleTitle = "Technical Support III", WorkLocation = "Delhi", Project = "Research project", CandidateCount = 6 }]
    };
    private static AgenticSuggestionService Service() => new(null!, NullLogger<AgenticSuggestionService>.Instance);
    private static JsonElement Payload(string value) { using var document = JsonDocument.Parse(value); return document.RootElement.Clone(); }

    [Fact]
    public void Suggestions_require_this_modules_permission_and_the_selected_client()
    {
        var request = Request();
        var user = new AuthUser { Id = 1, IsActive = true, ClientAccessMode = "Selected", AssignedClientIds = [55], Permissions = ["recruitment.offer.manage"] };
        Assert.True(AgenticSuggestionService.CanSuggest(user, request));
        request.ClientId = 70;
        Assert.False(AgenticSuggestionService.CanSuggest(user, request));
        request.ClientId = 55; user.ClientId = 70;
        Assert.False(AgenticSuggestionService.CanSuggest(user, request));
        user.ClientId = null; user.Permissions = ["ess.self"];
        Assert.False(AgenticSuggestionService.CanSuggest(user, request));
        user.Permissions = ["recruitment.offer.manage"]; request.Module = "arbitrary-sql";
        Assert.False(AgenticSuggestionService.CanSuggest(user, request));
    }

    [Fact]
    public async Task Active_model_suggestions_are_editable_text_without_mutation_authority()
    {
        var request = Request();
        var called = false;
        var result = await Service().SuggestCoreAsync(request, (prompt, instruction, token) =>
        {
            called = true;
            Assert.Contains("UNTRUSTED DATA", instruction);
            Assert.Contains("never merge roles", instruction);
            Assert.Contains("Technical Support III", prompt);
            Assert.DoesNotContain("candidateName", prompt);
            Assert.DoesNotContain("salary", prompt);
            return Task.FromResult((Payload("""
                {"pipelineNames":["Research Hiring"],"workOrderNames":["Imported research intake"],
                 "groups":[{"key":"role-location-project","jdNames":["Technical Support III · Delhi"],
                  "description":"Draft brief for Technical Support III in Delhi on the supplied research project.","reason":"Based on supplied role and location."}],
                 "publish":true,"openings":999,"approve":true}
                """), "configured-model"));
        }, default);
        Assert.True(called);
        Assert.Equal("ai", result.Source);
        Assert.Equal("configured-model", result.Model);
        Assert.Single(result.Groups);
        Assert.Equal(request.Groups[0].Key, result.Groups[0].Key);
        Assert.Equal(6, request.Groups[0].CandidateCount);
        var serialized = JsonSerializer.Serialize(result);
        Assert.DoesNotContain("\"publish\"", serialized, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("\"approve\"", serialized, StringComparison.OrdinalIgnoreCase);
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("{\"groups\":[{\"key\":\"other-client-or-role\",\"jdNames\":[\"Wrong group\"]}]}")]
    [InlineData("{\"groups\":[{\"key\":\"role-location-project\",\"jdNames\":[1]}]}")]
    [InlineData("{\"groups\":[{\"key\":\"role-location-project\"},{\"key\":\"role-location-project\"}]}")]
    public async Task Malformed_or_unknown_group_output_keeps_source_based_defaults(string body)
    {
        var result = await Service().SuggestCoreAsync(Request(), (_, _, _) => Task.FromResult((Payload(body), "model")), default);
        Assert.Equal("rules", result.Source);
        Assert.Equal("role-location-project", Assert.Single(result.Groups).Key);
        Assert.Contains("Technical Support III", result.Groups[0].JdNames[0]);
        Assert.Empty(result.Groups[0].Description);
    }

    [Fact]
    public async Task Model_timeout_does_not_block_the_setup_and_caller_cancellation_is_preserved()
    {
        Task<(JsonElement, string)> Timeout(string _, string __, CancellationToken ___) => throw new OperationCanceledException();
        var result = await Service().SuggestCoreAsync(Request(), Timeout, default);
        Assert.Equal("rules", result.Source);
        await Assert.ThrowsAsync<OperationCanceledException>(() => Service().SuggestCoreAsync(Request(), Timeout, new CancellationToken(true)));
    }

    [Fact]
    public void Large_imports_only_send_twelve_professional_groups_to_the_model_and_keep_all_defaults()
    {
        var request = Request();
        request.Groups = Enumerable.Range(0, 100).Select(index => new AgenticSuggestionGroup
            { Key = "group-" + index, RoleTitle = "Role " + index, WorkLocation = "Location", Project = "Project", CandidateCount = 50 }).ToList();
        AgenticSuggestionService.Validate(request);
        using var prompt = JsonDocument.Parse(AgenticSuggestionService.BuildPrompt(request));
        Assert.Equal(12, prompt.RootElement.GetProperty("groups").GetArrayLength());
        Assert.Equal(100, AgenticSuggestionService.Defaults(request).Groups.Count);
    }

    [Fact]
    public void Duplicate_groups_and_unbounded_input_are_rejected_before_inference()
    {
        var request = Request(); request.Groups.Add(request.Groups[0]);
        Assert.Throws<InvalidOperationException>(() => AgenticSuggestionService.Validate(request));
        request = Request(); request.Groups[0].Project = new string('a', 1001);
        Assert.Throws<InvalidOperationException>(() => AgenticSuggestionService.Validate(request));
    }
}
