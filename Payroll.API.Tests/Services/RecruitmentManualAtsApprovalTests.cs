using Payroll.API.Models;

namespace Payroll.API.Tests.Services;

public class RecruitmentManualAtsApprovalTests
{
    private static AuthUser Admin => new() { Id = 7, Permissions = ["recruitment.manage"] };
    private static SaveRecruitmentManualAtsApproval Request => new() { ContextKey = "current", Approve = true, RequirementsReviewed = true, Reason = "Resume reviewed; relevant degree verified on page one." };
    [Fact]
    public void RequiresAdministrationPermissionEvenWithAnAttestation() =>
        Assert.NotEmpty(RecruitmentManualAtsPolicy.Validate(new() { Permissions = ["recruitment.candidate.view"] }, Request, "current", false, 10));
    [Fact]
    public void RequiresExplicitReviewAndSupportingReason()
    {
        var request = Request; request.RequirementsReviewed = false;
        Assert.NotEmpty(RecruitmentManualAtsPolicy.Validate(Admin, request, "current", false, 10));
        request.RequirementsReviewed = true; request.Reason = "Suitable";
        Assert.NotEmpty(RecruitmentManualAtsPolicy.Validate(Admin, request, "current", false, 10));
        request.Reason = new string('x', 801);
        Assert.NotEmpty(RecruitmentManualAtsPolicy.Validate(Admin, request, "current", false, 10));
    }
    [Fact]
    public void RejectsStaleReviewMissingResumeAndExistingScore()
    {
        Assert.NotEmpty(RecruitmentManualAtsPolicy.Validate(Admin, Request, "changed", false, 10));
        Assert.NotEmpty(RecruitmentManualAtsPolicy.Validate(Admin, Request, "current", false, 0));
        Assert.NotEmpty(RecruitmentManualAtsPolicy.Validate(Admin, Request, "current", true, 10));
        Assert.Empty(RecruitmentManualAtsPolicy.Validate(Admin, Request, "current", false, 10));
    }
    [Fact]
    public void RevocationDoesNotRequireApprovingTheRequirementsAgain()
    {
        var request = Request; request.Approve = false; request.RequirementsReviewed = false;
        Assert.Empty(RecruitmentManualAtsPolicy.Validate(Admin, request, "current", true, 0));
    }
    [Fact]
    public void ApprovalIsBoundToApplicationResumeRoleAndCandidateFacts()
    {
        var at = new DateTime(2026, 12, 6);
        var key = RecruitmentManualAtsPolicy.ContextKey(1, 2, 3, 4, "role-v1", at);
        Assert.Equal(key, RecruitmentManualAtsPolicy.ContextKey(1, 2, 3, 4, "role-v1", at));
        Assert.NotEqual(key, RecruitmentManualAtsPolicy.ContextKey(9, 2, 3, 4, "role-v1", at));
        Assert.NotEqual(key, RecruitmentManualAtsPolicy.ContextKey(1, 9, 3, 4, "role-v1", at));
        Assert.NotEqual(key, RecruitmentManualAtsPolicy.ContextKey(1, 2, 9, 4, "role-v1", at));
        Assert.NotEqual(key, RecruitmentManualAtsPolicy.ContextKey(1, 2, 3, 9, "role-v1", at));
        Assert.NotEqual(key, RecruitmentManualAtsPolicy.ContextKey(1, 2, 3, 4, "role-v2", at));
        Assert.NotEqual(key, RecruitmentManualAtsPolicy.ContextKey(1, 2, 3, 4, "role-v1", at.AddSeconds(1)));
    }
    [Fact]
    public void ExplicitManualApprovalAllowsTransitionAndSchedulingWithoutInventingScore()
    {
        var app = new RecruitmentCandidateApplication { EligibilityStatus = "NeedsReview", ManualAtsApproved = true };
        Assert.True(RecruitmentEligibility.CanProceed(app));
        Assert.Empty(RecruitmentEligibility.InterviewSchedulingBlockReason(app));
        Assert.Null(app.AtsScore);
        Assert.Equal("NeedsReview", app.EligibilityStatus);
        app.ManualAtsApproved = false;
        Assert.False(RecruitmentEligibility.CanProceed(app));
        Assert.NotEmpty(RecruitmentEligibility.InterviewSchedulingBlockReason(app));
    }
    [Fact]
    public void NewScoreRestoresNormalEligibilityAndCutoffEvenIfOldApprovalIsPresent()
    {
        var app = new RecruitmentCandidateApplication { EligibilityStatus = "NeedsReview", ManualAtsApproved = true, AtsScore = 99 };
        Assert.False(RecruitmentEligibility.CanProceed(app));
        Assert.NotEmpty(RecruitmentEligibility.InterviewSchedulingBlockReason(app));
        app.EligibilityStatus = "Eligible"; app.AtsScore = 40;
        Assert.False(RecruitmentEligibility.CanProceed(app));
        app.AtsScore = 60;
        Assert.True(RecruitmentEligibility.CanProceed(app));
    }
}
