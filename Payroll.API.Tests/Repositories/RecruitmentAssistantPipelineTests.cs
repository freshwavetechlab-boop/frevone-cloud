using Microsoft.Extensions.Configuration;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public sealed class RecruitmentAssistantPipelineTests
{
    private static AuthUser OfferUser() => new() { Id = 11, IsActive = true, ClientAccessMode = "Selected", AssignedClientIds = [55], Permissions = ["recruitment.offer.manage"] };
    private static RecruitmentPipelineRepository Repository()
    {
        var configuration = new ConfigurationBuilder().Build();
        return new(configuration, new WorkflowRepository(configuration));
    }

    [Fact]
    public void Standard_journey_passes_existing_graph_validation_without_client_forms_or_invented_approval_bindings()
    {
        Assert.Empty(RecruitmentPipelineRepository.AssistantStandardPipelineValidation());
        var draft = RecruitmentPipelineRepository.BuildAssistantStandardPipeline();
        Assert.Equal("Hybrid", draft.ScopeType);
        Assert.Equal(10, draft.Stages.Count);
        Assert.Equal(3, draft.Stages.Count(stage => stage.CardScope == "Position"));
        Assert.Equal(7, draft.Stages.Count(stage => stage.CardScope == "Application"));
        Assert.All(draft.Stages, stage => { Assert.Null(stage.ApprovalWorkflowId); Assert.False(stage.RequiresApproval); Assert.Null(stage.ExternalFormConfiguration); });
        Assert.All(draft.Stages, stage => Assert.Empty(stage.Actions));
        Assert.False(Assert.Single(draft.Stages, stage => stage.StageType == "ATS").AtsConfiguration!.AutoScoreOnEntry);
        Assert.Equal("Joining", Assert.Single(draft.Stages, stage => stage.StageName == "Joining Readiness").StageType);
        var rejected = Assert.Single(draft.Stages, stage => stage.StageType == "Rejected");
        Assert.True(rejected.IsTerminal);
        Assert.All(draft.Transitions.Where(route => route.ToStageId == rejected.Id), route => Assert.True(route.RequiresReason));
        Assert.DoesNotContain(draft.Transitions, route => route.FromStageCode == "HIRED");
    }

    [Fact]
    public void Standard_route_keeps_shared_hiring_before_candidate_steps_and_rejection_separate_from_success()
    {
        var draft = RecruitmentPipelineRepository.BuildAssistantStandardPipeline();
        var stage = Assert.Single(draft.Stages, candidate => candidate.StageName == "JD and Publishing");
        var handoff = Assert.Single(draft.Transitions, route => route.FromStageId == stage.Id);
        Assert.Equal("RESUME_SCREENING", handoff.ToStageCode);
        var successRoutes = draft.Transitions.Where(route => route.OutcomeCode.StartsWith("TO_", StringComparison.Ordinal)).ToList();
        Assert.Equal(8, successRoutes.Count);
        Assert.DoesNotContain(successRoutes, route => route.ToStageCode == "NOT_SELECTED");
    }

    [Fact]
    public async Task Skip_and_missing_configuration_permission_do_not_open_a_database_or_block_candidate_import()
    {
        var skipped = await Repository().EnsureAssistantPipelineAsync(55, new() { Mode = "Skip" }, OfferUser());
        Assert.Null(skipped.VersionId); Assert.Single(skipped.Warnings);
        foreach (var mode in new[] { "Standard", "Copy" })
        {
            var result = await Repository().EnsureAssistantPipelineAsync(55, new() { Mode = mode, SourcePipelineId = 1, SourceVersionId = 2 }, OfferUser());
            Assert.Null(result.PipelineId); Assert.Null(result.VersionId);
            Assert.Contains("not pipeline configuration", Assert.Single(result.Warnings));
        }
    }

    [Fact]
    public async Task Foreign_client_or_inactive_actor_cannot_bypass_scope_even_when_skipping()
    {
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => Repository().EnsureAssistantPipelineAsync(70, new() { Mode = "Skip" }, OfferUser()));
        var inactive = OfferUser(); inactive.IsActive = false;
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => Repository().EnsureAssistantPipelineAsync(55, new() { Mode = "Skip" }, inactive));
        var fixedClient = OfferUser(); fixedClient.ClientId = 70;
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => Repository().EnsureAssistantPipelineAsync(55, new() { Mode = "Skip" }, fixedClient));
        var passwordChange = OfferUser(); passwordChange.MustChangePassword = true;
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => Repository().EnsureAssistantPipelineAsync(55, new() { Mode = "Skip" }, passwordChange));
        var ess = OfferUser(); ess.Permissions = [];
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => Repository().EnsureAssistantPipelineAsync(55, new() { Mode = "Skip" }, ess));
    }

    [Fact]
    public void Retry_marker_is_client_and_exact_copy_version_bound_but_does_not_overwrite_renamed_configuration()
    {
        var choice = new RecruitmentAssistantPipelineChoice { Mode = "Copy", SourcePipelineId = 3, SourceVersionId = 4, Name = "First name" };
        var marker = RecruitmentPipelineRepository.AssistantPipelineMarker(55, choice);
        choice.Name = "Edited name";
        Assert.Equal(marker, RecruitmentPipelineRepository.AssistantPipelineMarker(55, choice));
        choice.SourceVersionId = 5;
        Assert.NotEqual(marker, RecruitmentPipelineRepository.AssistantPipelineMarker(55, choice));
        Assert.NotEqual(marker, RecruitmentPipelineRepository.AssistantPipelineMarker(70, choice));
        Assert.Matches("^[A-Z0-9_-]{2,80}$", RecruitmentPipelineRepository.AssistantPipelineCode(marker));
        choice.Mode = "Standard";
        var standard = RecruitmentPipelineRepository.AssistantPipelineMarker(55, choice);
        choice.SourcePipelineId = 77; choice.SourceVersionId = 88;
        Assert.Equal(standard, RecruitmentPipelineRepository.AssistantPipelineMarker(55, choice));
    }

    [Fact]
    public void Suggested_name_respects_native_length_limit_and_unrecognized_modes_are_not_interpreted_as_creation()
    {
        Assert.Equal("ICMR Hiring Journey", RecruitmentPipelineRepository.AssistantPipelineName(" ICMR "));
        Assert.Equal(180, RecruitmentPipelineRepository.AssistantPipelineName(new string('x', 300)).Length);
        Assert.Equal("Copy", RecruitmentPipelineRepository.AssistantPipelineMode(" copy "));
        Assert.Equal("Skip", RecruitmentPipelineRepository.AssistantPipelineMode(null));
        Assert.Null(RecruitmentPipelineRepository.AssistantPipelineMode("publish-everything"));
    }
}
