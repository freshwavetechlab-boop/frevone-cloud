using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public class RecruitmentNativeOfferMailTests
{
    [Fact]
    public async Task Manual_delivery_does_not_open_a_connection_or_queue_any_email()
    {
        // Null dependencies make accidental delivery/database work fail this test.
        var service = new RecruitmentLifecycleNotificationService(null!, null!, null!, null!);
        await service.QueueOfferMilestoneAsync(8, "Pending Candidate", new() { Id = 1 }, manualDelivery: true);
    }
    [Theory]
    [InlineData("Draft", false, 0L, false, false, false, false)]
    [InlineData("Draft", false, 0L, false, false, true, true)]
    [InlineData("Draft", true, 0L, false, false, true, false)]
    [InlineData("Draft", true, 12L, false, false, false, true)]
    [InlineData("Draft", true, 0L, true, true, false, true)]
    [InlineData("Approved", true, 12L, true, true, true, false)]
    public void ReleaseIntentFollowsExistingGlobalPipelineAndVarianceApprovals(string status, bool hasPipelinePolicy,
        long approvalWorkflowId, bool varianceExceeded, bool requireVarianceApproval, bool globalApprovalEnabled, bool expected)
    {
        Assert.Equal(expected, RecruitmentTalentRepository.OfferMailRequiresApproval(status, hasPipelinePolicy,
            approvalWorkflowId, varianceExceeded, requireVarianceApproval, globalApprovalEnabled));
    }

    [Fact]
    public void RecipientCopiesAreDeduplicatedAcrossToCcAndBcc()
    {
        var recipients = NotificationRepository.NormalizeDirectRecipients("Candidate <candidate@example.com>",
            ["CANDIDATE@example.com", "hr@example.com", "HR@example.com"],
            ["hr@example.com", "audit@example.com", "AUDIT@example.com"]);
        Assert.Equal("candidate@example.com", recipients.To);
        Assert.Equal(["hr@example.com"], recipients.Cc);
        Assert.Equal(["audit@example.com"], recipients.Bcc);
    }

    [Theory]
    [InlineData("not an email")]
    [InlineData("hr@example.com\r\nBcc: outside@example.com")]
    public void InvalidCopiesFailBeforeAQueueCanBeWritten(string address)
    {
        Assert.Throws<InvalidOperationException>(() => NotificationRepository.NormalizeDirectRecipients(
            "candidate@example.com", [address], []));
    }

    [Fact]
    public void TooManyCopiesCannotBypassTheRecipientLimit()
    {
        var addresses = Enumerable.Range(1, 101).Select(index => $"recipient{index}@example.com").ToList();
        Assert.Throws<InvalidOperationException>(() => NotificationRepository.NormalizeDirectRecipients(
            "candidate@example.com", addresses, []));
    }

    [Fact]
    public void CustomMessageRetainsTheMandatoryCandidateResponseLink()
    {
        const string url = "https://careers.example.com/candidate-action/secured-token?a=1&b=2";
        var body = RecruitmentLifecycleNotificationService.EnsureOfferReviewLink("<p>Please see the attached offer.</p>", url);
        Assert.Contains("https://careers.example.com/candidate-action/secured-token?a=1&amp;b=2", body);
        Assert.Contains("Review and respond to your offer", body);
        Assert.Equal(body, RecruitmentLifecycleNotificationService.EnsureOfferReviewLink(body, url));
    }

    [Fact]
    public void MissingPortalConfigurationDoesNotCreateAnEmptyResponseLink()
    {
        const string body = "<p>Offer attached.</p>";
        Assert.Equal(body, RecruitmentLifecycleNotificationService.EnsureOfferReviewLink(body, ""));
    }
}
