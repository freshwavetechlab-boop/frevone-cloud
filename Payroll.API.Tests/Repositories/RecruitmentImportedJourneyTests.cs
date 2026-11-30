using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public sealed class RecruitmentImportedJourneyTests
{
    private static RecruitmentPipelineStage Stage(long id, string type, bool initial = false) => new()
        { Id = id, StageName = type + " stage", StageType = type, CardScope = "Application", IsInitial = initial, IsActive = true };
    private static RecruitmentPipelineTransition Route(long from, long to) => new() { FromStageId = from, ToStageId = to, IsActive = true };
    private static AuthUser Manager() => new() { Id = 12, IsActive = true, Permissions = ["recruitment.manage"], ClientAccessMode = "Selected", AssignedClientIds = [42] };

    [Fact]
    public void Clear_configured_route_records_only_the_real_pre_offer_path_without_rejected_or_joining_branches()
    {
        var stages = new[] { Stage(1, "ATS", true), Stage(2, "Interview"), Stage(3, "Approval"), Stage(4, "Offer"), Stage(5, "Rejected"), Stage(6, "Joining") };
        var routes = new[] { Route(1, 2), Route(1, 5), Route(2, 3), Route(2, 5), Route(3, 4), Route(4, 6) };
        var (path, error) = RecruitmentPipelineRepository.ImportedJourneyPath(stages, routes);
        Assert.Empty(error);
        Assert.Equal(new long[] { 1, 2, 3, 4 }, path.Select(stage => stage.Id));
        Assert.Equal("IMPORTED_OFFER", RecruitmentPipelineRepository.ImportedOfferOutcome);
    }

    [Fact]
    public void Different_routes_to_offer_require_review_instead_of_inventing_a_selection_or_approval_path()
    {
        var stages = new[] { Stage(1, "ATS", true), Stage(2, "Interview"), Stage(3, "HR"), Stage(4, "Offer") };
        var (path, error) = RecruitmentPipelineRepository.ImportedJourneyPath(stages,
            [Route(1, 2), Route(1, 3), Route(2, 4), Route(3, 4)]);
        Assert.Empty(path); Assert.Contains("Multiple routes", error);
    }

    [Fact]
    public void Missing_initial_offer_or_route_are_explicit_review_cases()
    {
        Assert.Contains("Offer boundary", RecruitmentPipelineRepository.ImportedJourneyPath([Stage(1, "ATS", true)], []).Error);
        Assert.Contains("initial", RecruitmentPipelineRepository.ImportedJourneyPath([Stage(1, "ATS"), Stage(2, "Offer")], [Route(1, 2)]).Error);
        Assert.Contains("No configured route", RecruitmentPipelineRepository.ImportedJourneyPath([Stage(1, "ATS", true), Stage(2, "Offer")], []).Error);
    }

    [Fact]
    public void Loop_edges_do_not_recurse_forever_or_create_duplicate_historical_visits()
    {
        var (path, error) = RecruitmentPipelineRepository.ImportedJourneyPath(
            [Stage(1, "ATS", true), Stage(2, "Interview"), Stage(3, "Offer")],
            [Route(1, 2), Route(2, 1), Route(2, 3), Route(2, 3)]);
        Assert.Empty(error); Assert.Equal(new long[] { 1, 2, 3 }, path.Select(stage => stage.Id));
    }

    [Fact]
    public void Inactive_and_position_stages_cannot_be_used_as_a_candidate_shortcut()
    {
        var inactive = Stage(2, "Interview"); inactive.IsActive = false;
        var position = Stage(4, "Approval"); position.CardScope = "Position";
        var result = RecruitmentPipelineRepository.ImportedJourneyPath([Stage(1, "ATS", true), inactive, Stage(3, "Offer"), position],
            [Route(1, 2), Route(2, 3), Route(1, 4), Route(4, 3)]);
        Assert.NotEmpty(result.Error); Assert.Empty(result.Path);
    }

    [Fact]
    public void Backfill_authority_is_management_not_offer_issue_and_retains_client_boundaries()
    {
        var request = new RecruitmentImportedJourneySelection { ClientId = 42 };
        var user = Manager();
        RecruitmentPipelineRepository.RequireImportedJourneyAccess(request, user, false);
        user.Permissions = ["recruitment.offer.issue"];
        Assert.Throws<UnauthorizedAccessException>(() => RecruitmentPipelineRepository.RequireImportedJourneyAccess(request, user, false));
        user = Manager(); user.AssignedClientIds = [43];
        Assert.Throws<UnauthorizedAccessException>(() => RecruitmentPipelineRepository.RequireImportedJourneyAccess(request, user, false));
        user = Manager(); user.ClientId = 43;
        Assert.Throws<UnauthorizedAccessException>(() => RecruitmentPipelineRepository.RequireImportedJourneyAccess(request, user, false));
        user = Manager(); user.MustChangePassword = true;
        Assert.Throws<UnauthorizedAccessException>(() => RecruitmentPipelineRepository.RequireImportedJourneyAccess(request, user, false));
        user = Manager(); user.IsActive = false;
        Assert.Throws<UnauthorizedAccessException>(() => RecruitmentPipelineRepository.RequireImportedJourneyAccess(request, user, false));
    }

    [Fact]
    public void All_locations_zero_is_normalized_and_invalid_or_duplicate_selections_cannot_apply()
    {
        var request = new RecruitmentImportedJourneySelection { ClientId = 42, WorkLocationId = 0 };
        RecruitmentPipelineRepository.RequireImportedJourneyAccess(request, Manager(), false); Assert.Null(request.WorkLocationId);
        request.WorkLocationId = -1;
        Assert.Throws<InvalidOperationException>(() => RecruitmentPipelineRepository.RequireImportedJourneyAccess(request, Manager(), false));
        request.WorkLocationId = null;
        Assert.Throws<InvalidOperationException>(() => RecruitmentPipelineRepository.RequireImportedJourneyAccess(request, Manager(), true));
        request.PreviewToken = new string('a', 64);
        request.Items = [new() { SourceType = "Roster", SourceId = 7, Revision = new string('b', 64) }];
        RecruitmentPipelineRepository.RequireImportedJourneyAccess(request, Manager(), true);
        request.Items.Add(new() { SourceType = "Roster", SourceId = 7, Revision = new string('b', 64) });
        Assert.Throws<InvalidOperationException>(() => RecruitmentPipelineRepository.RequireImportedJourneyAccess(request, Manager(), true));
        request.Items = [new() { SourceType = "Invented", SourceId = 7, Revision = new string('b', 64) }];
        Assert.Throws<InvalidOperationException>(() => RecruitmentPipelineRepository.RequireImportedJourneyAccess(request, Manager(), true));
    }

    [Fact]
    public void Preview_fingerprint_is_order_independent_scope_bound_and_detects_changed_rows_or_a_partial_preview()
    {
        var one = new RecruitmentImportedJourneyItem { SourceType = "Offer", SourceId = 17, Revision = new string('a', 64) };
        var two = new RecruitmentImportedJourneyItem { SourceType = "Roster", SourceId = 17, Revision = new string('b', 64) };
        var full = RecruitmentPipelineRepository.ImportedJourneyPreviewToken([one, two], 42, null);
        Assert.Equal(full, RecruitmentPipelineRepository.ImportedJourneyPreviewToken([two, one], 42, null));
        Assert.NotEqual(full, RecruitmentPipelineRepository.ImportedJourneyPreviewToken([one], 42, null));
        Assert.NotEqual(full, RecruitmentPipelineRepository.ImportedJourneyPreviewToken([one, two], 43, null));
        Assert.NotEqual(full, RecruitmentPipelineRepository.ImportedJourneyPreviewToken([one, two], 42, 7));
        two.Revision = new string('c', 64);
        Assert.NotEqual(full, RecruitmentPipelineRepository.ImportedJourneyPreviewToken([one, two], 42, null));
    }

    [Fact]
    public void Hybrid_handoff_uses_seven_candidate_stages_without_completing_three_shared_hiring_demand_stages()
    {
        var demand = new[] { Stage(1, "Approval", true), Stage(2, "Approval"), Stage(3, "Documents") };
        foreach (var stage in demand) stage.CardScope = "Position";
        var candidate = new[] { Stage(4, "ATS"), Stage(5, "Screening"), Stage(6, "Interview"), Stage(7, "HR"), Stage(8, "Approval"), Stage(9, "Offer"), Stage(10, "Joining") };
        var (path, error) = RecruitmentPipelineRepository.ImportedJourneyPath(demand.Concat(candidate),
            Enumerable.Range(1, 9).Select(id => Route(id, id + 1)));
        Assert.Empty(error);
        Assert.Equal(new long[] { 4, 5, 6, 7, 8, 9 }, path.Select(stage => stage.Id));
        Assert.DoesNotContain(path, stage => stage.CardScope == "Position");
    }

    [Fact]
    public void Ambiguous_hybrid_candidate_handoffs_need_review()
    {
        var demand = Stage(1, "Approval", true); demand.CardScope = "Position";
        var (path, error) = RecruitmentPipelineRepository.ImportedJourneyPath([demand, Stage(2, "ATS"), Stage(3, "HR"), Stage(4, "Offer")],
            [Route(1, 2), Route(1, 3), Route(2, 4), Route(3, 4)]);
        Assert.Empty(path); Assert.NotEmpty(error);
    }

    [Fact]
    public void Joined_link_requires_one_exact_existing_same_client_employee_never_profile_status_inference()
    {
        var employees = new HashSet<int> { 75, 76 };
        Assert.Null(RecruitmentPipelineRepository.ResolveImportedJourneyEmployee([null, null], employees));
        Assert.Equal(75, RecruitmentPipelineRepository.ResolveImportedJourneyEmployee([75, null], employees));
        Assert.Equal(75, RecruitmentPipelineRepository.ResolveImportedJourneyEmployee([75, 75], employees));
        Assert.Throws<InvalidOperationException>(() => RecruitmentPipelineRepository.ResolveImportedJourneyEmployee([75, 76], employees));
        Assert.Throws<InvalidOperationException>(() => RecruitmentPipelineRepository.ResolveImportedJourneyEmployee([999, null], employees));
    }

    [Fact]
    public void Multiple_roster_aliases_for_the_same_candidate_and_planned_job_do_not_create_duplicate_missing_applications()
    {
        RecruitmentImportedJourneyItem Item(long source, long candidate = 2) => new()
            { SourceType = "Roster", SourceId = source, CandidateId = candidate, ApplicationId = null, Status = "Ready" };
        var first = Item(7); var duplicate = Item(8); var differentJob = Item(9); var differentCandidate = Item(10, 3);
        RecruitmentPipelineRepository.DeduplicateImportedJourneyTargets([(first, 100), (duplicate, 100), (differentJob, 101), (differentCandidate, 100)]);
        Assert.Equal("Ready", first.Status); Assert.Equal("Review", duplicate.Status);
        Assert.Equal("Ready", differentJob.Status); Assert.Equal("Ready", differentCandidate.Status);
    }
}
