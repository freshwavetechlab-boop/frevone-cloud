using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Configuration;
using MimeKit;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Services;

public class RecruitmentOfferConversationTests
{
    [Fact]
    public void Compose_normalizes_shared_headers_and_keeps_each_candidate_in_their_own_To()
    {
        var supplied=new RecruitmentOfferMailCompose{Cc=["HR@example.com","hr@example.com","candidate@example.com"],Bcc=["HR@example.com","audit@example.com"],Subject="  Offer  ",Body="<p>Offer attached.</p><script>bad()</script>",DraftId=4};
        var normalized=CommunicationRepository.NormalizeOfferCompose(supplied);
        Assert.Equal(["candidate@example.com","hr@example.com"],normalized.Cc);Assert.Equal(["audit@example.com"],normalized.Bcc);
        Assert.Equal("Offer",normalized.Subject);Assert.DoesNotContain("<script",normalized.Body);Assert.Equal(4,normalized.DraftId);
        var first=CommunicationRepository.OfferComposeForRecipient(normalized,"CANDIDATE@example.com");
        Assert.Equal(["hr@example.com"],first.Cc);Assert.Equal(["audit@example.com"],first.Bcc);
        var second=CommunicationRepository.OfferComposeForRecipient(normalized,"someoneelse@example.com");
        Assert.Contains("candidate@example.com",second.Cc);Assert.DoesNotContain("someoneelse@example.com",second.Cc);
        Assert.Equal(3,supplied.Cc.Count);
    }

    [Theory]
    [InlineData("hr@example.com\r\nBcc: other@example.com")]
    [InlineData("HR <hr@example.com>")]
    [InlineData("one@example.com,two@example.com")]
    [InlineData("invalid")]
    public void Header_injection_or_multiple_addresses_in_one_value_are_rejected(string address)=>
        Assert.Throws<InvalidOperationException>(()=>CommunicationRepository.NormalizeOfferCompose(new(){Cc=[address]}));

    [Fact]
    public void Content_and_recipient_limits_are_validated_before_any_io()
    {
        Assert.Throws<InvalidOperationException>(()=>CommunicationRepository.NormalizeOfferCompose(new(){Cc=Enumerable.Range(0,101).Select(i=>$"hr{i}@example.com").ToList()}));
        Assert.Throws<InvalidOperationException>(()=>CommunicationRepository.NormalizeOfferCompose(new(){Subject="x\ny"}));
        Assert.Throws<InvalidOperationException>(()=>CommunicationRepository.NormalizeOfferCompose(new(){Subject=new string('s',501)}));
        Assert.Throws<InvalidOperationException>(()=>CommunicationRepository.NormalizeOfferCompose(new(){Body="<script>bad()</script>"}));
        Assert.Throws<InvalidOperationException>(()=>CommunicationRepository.NormalizeOfferCompose(new(){Body=new string('अ',333334)}));
        Assert.Throws<InvalidOperationException>(()=>CommunicationRepository.NormalizeOfferCompose(new(){DraftId=0}));
    }

    [Fact]
    public void Released_pdf_integrity_guard_accepts_only_the_saved_copy_recipient_snapshot()
    {
        var bytes=Encoding.ASCII.GetBytes("%PDF-1.7\nimmutable original");var hash=Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
        var queue=new NotificationQueueItem{Id=1,ClientId=7,EventCode=NotificationRepository.RosterOfferEvent,ResourceType="RecruitmentRosterOffer",ResourceId="2",ToJson="[\"candidate@example.com\"]",CcJson="[\"hr@example.com\"]",BccJson="[\"audit@example.com\"]"};
        var source=new NotificationRepository.ReleasedOfferAttachment{Id=2,ClientId=7,ReleaseClientId=7,RosterId=8,ReleaseRosterId=8,QueueId=1,Recipient="candidate@example.com",PdfBytes=bytes,PdfHash=hash,ReleasePdfHash=hash,FileName="offer.pdf",CcJson=queue.CcJson,BccJson=queue.BccJson};
        var builder=new BodyBuilder();NotificationRepository.AttachVerifiedReleasedOffer(builder,queue,source);Assert.Single(builder.Attachments);
        queue.CcJson="[\"outside@example.com\"]";Assert.Throws<InvalidOperationException>(()=>NotificationRepository.AttachVerifiedReleasedOffer(new(),queue,source));
        queue.CcJson=source.CcJson;queue.BccJson="[]";Assert.Throws<InvalidOperationException>(()=>NotificationRepository.AttachVerifiedReleasedOffer(new(),queue,source));
    }

    [Fact]
    public async Task Conversation_and_draft_adapters_require_TA_issue_and_exact_client_before_opening_database()
    {
        var repository=new RecruitmentDocumentRepository(new ConfigurationBuilder().Build(),null!,new());
        var user=new AuthUser{Id=1,IsActive=true,ClientAccessMode="Selected",AssignedClientIds=[7],Permissions=["employee.communication.send"]};
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.OfferMailComposeAsync(7,user));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.CreateOfferMailDraftAsync(7,user));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.OfferConversationAsync(7,1,user));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.ReplyOfferConversationAsync(7,1,new(){Body="test"},user));
        user.Permissions=["recruitment.offer.issue"];
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.OfferConversationAsync(8,1,user));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.ReleasedOfferPdfAsync(8,1,2,user));
    }
}
