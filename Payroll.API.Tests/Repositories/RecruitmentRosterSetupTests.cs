using Payroll.API.Repositories;
using Payroll.API.Models;

namespace Payroll.API.Tests.Repositories;

public sealed class RecruitmentRosterSetupTests
{
    [Fact]
    public void Dual_link_native_display_uses_original_role_identity_and_native_view_scope()
    {
        var user = new AuthUser { Id = 8, IsActive = true, ClientAccessMode = "Selected", AssignedClientIds = [55],
            RecruitmentScopeMode = "SelectedLocations", RecruitmentLocationIds = [703], Permissions = ["recruitment.offer.manage", "recruitment.rfr.view"] };
        var key = RecruitmentDocumentRepository.Hash("RESEARCH ASSISTANT");
        var locations = new List<WorkLocation> { new() { Id = 703, ClientId = 55, IsActive = true } };
        Assert.True(RecruitmentDocumentRepository.CanUseDualLinkedSimpleJd(user, 703, 703, "Draft", "Draft", "Research Assistant", key, "Research Assistant", locations));
        Assert.False(RecruitmentDocumentRepository.CanUseDualLinkedSimpleJd(user, 703, 704, "Approved", "Approved", "Research Assistant", key, "Research Assistant", locations));
        Assert.False(RecruitmentDocumentRepository.CanUseDualLinkedSimpleJd(user, 703, 703, "Draft", "Cancelled", "Research Assistant", key, "Research Assistant", locations));
        Assert.False(RecruitmentDocumentRepository.CanUseDualLinkedSimpleJd(user, 703, 703, "Draft", "Draft", "Research Assistant", key, "Accountant", locations));
        user.Permissions = ["recruitment.offer.manage"];
        Assert.False(RecruitmentDocumentRepository.CanUseDualLinkedSimpleJd(user, 703, 703, "Draft", "Draft", "Research Assistant", key, "Research Assistant", locations));
    }

    [Fact]
    public void Group_identity_is_stable_across_case_spacing_and_source_batches()
    {
        var first = RecruitmentDocumentRepository.RosterSetupGroupKey(55, "Multi Tasking Staff", "Project A", "Dhalai");
        var correctedFile = RecruitmentDocumentRepository.RosterSetupGroupKey(55, " multi  tasking STAFF ", " PROJECT A ", " DHALAI ");
        Assert.Equal(first, correctedFile);
    }

    [Fact]
    public void Business_group_identity_separates_client_role_project_and_location()
    {
        var baseline = RecruitmentDocumentRepository.RosterSetupGroupKey(55, "MTS", "Project A", "Dhalai");
        Assert.NotEqual(baseline, RecruitmentDocumentRepository.RosterSetupGroupKey(70, "MTS", "Project A", "Dhalai"));
        Assert.NotEqual(baseline, RecruitmentDocumentRepository.RosterSetupGroupKey(55, "Research Assistant", "Project A", "Dhalai"));
        Assert.NotEqual(baseline, RecruitmentDocumentRepository.RosterSetupGroupKey(55, "MTS", "Project B", "Dhalai"));
        Assert.NotEqual(baseline, RecruitmentDocumentRepository.RosterSetupGroupKey(55, "MTS", "Project A", "Agartala"));
    }

    [Fact]
    public void Durable_reference_binds_actual_work_order_and_location_id()
    {
        var baseline = RecruitmentDocumentRepository.RosterSetupReference(55, "WO-2026-1", "MTS", "Project A", 703);
        Assert.Equal(baseline, RecruitmentDocumentRepository.RosterSetupReference(55, " wo-2026-1 ", " mts ", " project a ", 703));
        Assert.NotEqual(baseline, RecruitmentDocumentRepository.RosterSetupReference(55, "WO-2026-2", "MTS", "Project A", 703));
        Assert.NotEqual(baseline, RecruitmentDocumentRepository.RosterSetupReference(55, "WO-2026-1", "MTS", "Project A", 704));
        Assert.NotEqual(baseline, RecruitmentDocumentRepository.RosterSetupReference(55, "WO-2026-1", "MTS", "Project A", null));
    }

    [Fact]
    public void Openings_default_to_selected_candidates_but_can_be_less_for_historical_replacements()
    {
        Assert.Equal(15, RecruitmentDocumentRepository.RosterSetupOpenings(null, 15));
        Assert.Equal(2, RecruitmentDocumentRepository.RosterSetupOpenings(2, 15));
        Assert.Equal(20, RecruitmentDocumentRepository.RosterSetupOpenings(20, 15));
    }

    [Fact]
    public void Long_project_display_does_not_discard_full_identity_or_merge_same_prefix_projects()
    {
        var prefix = string.Join(" ", Enumerable.Repeat("National multi-location research and public health programme", 8));
        var first = prefix + " / Phase A";
        var second = prefix + " / Phase B";
        var display = RecruitmentDocumentRepository.RosterSetupProjectDisplay(first);
        Assert.Equal(160, display.Length);
        Assert.Equal(display, RecruitmentDocumentRepository.RosterSetupProjectDisplay(second));
        Assert.NotEqual(RecruitmentDocumentRepository.RosterSetupGroupKey(55, "Research Assistant", first, "Dhalai"),
            RecruitmentDocumentRepository.RosterSetupGroupKey(55, "Research Assistant", second, "Dhalai"));
        Assert.NotEqual(RecruitmentDocumentRepository.RosterSetupReference(55, "WO-1", "Research Assistant", first, 703),
            RecruitmentDocumentRepository.RosterSetupReference(55, "WO-1", "Research Assistant", second, 703));
        var metadata = System.Text.Json.JsonSerializer.Serialize(new { project = first });
        Assert.True(RecruitmentDocumentRepository.RosterSetupProjectMatches(display, metadata, first));
        Assert.False(RecruitmentDocumentRepository.RosterSetupProjectMatches(display, metadata, second));
        Assert.False(RecruitmentDocumentRepository.RosterSetupProjectMatches(display, "{}", first));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    [InlineData(1000001)]
    public void Invalid_opening_counts_are_rejected(int openings)
        => Assert.Throws<InvalidOperationException>(() => RecruitmentDocumentRepository.RosterSetupOpenings(openings, 15));
}
