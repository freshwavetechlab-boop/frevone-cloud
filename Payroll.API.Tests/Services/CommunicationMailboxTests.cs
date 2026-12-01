using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public class CommunicationMailboxTests
{
    [Fact]
    public void Folder_summary_counts_real_inbox_sent_outbox_drafts_and_user_archives()
    {
        var folders=CommunicationRepository.MailboxFolderCounts([
            new(){Source="Incoming",Direction="Inbound",Status="Received",Total=699},
            new(){Source="Outgoing",Direction="Outbound",Status="Sent",IsRead=true,Total=3},
            new(){Source="Incoming",Direction="Outbound",Status="Imported sent",Total=2},
            new(){Source="Outgoing",Direction="Outbound",Status="Failed",Total=1},
            new(){Source="Outgoing",Direction="Outbound",Status="Cancelled",Total=4},
            new(){Source="Draft",Direction="Outbound",Status="Draft",IsRead=true,Total=2},
            new(){Source="Incoming",Direction="Inbound",Status="Received",IsArchived=true,Total=7},
            new(){Source="Outgoing",Direction="Outbound",Status="Sent",IsArchived=true,IsRead=true,Total=1}
        ]).ToDictionary(folder=>folder.Name);
        Assert.Equal(new CommunicationMailboxFolder("Inbox",699,699),folders["Inbox"]);
        Assert.Equal(new CommunicationMailboxFolder("Sent",5,2),folders["Sent"]);
        Assert.Equal(new CommunicationMailboxFolder("Outbox",1,1),folders["Outbox"]);
        Assert.Equal(new CommunicationMailboxFolder("Drafts",2,0),folders["Drafts"]);
        Assert.Equal(new CommunicationMailboxFolder("Archived",8,7),folders["Archived"]);
    }

    [Fact]
    public void Counts_and_page_keys_never_load_bodies_receipts_files_or_depend_on_thread_indexing()
    {
        foreach(var scope in new CommunicationMailboxScope?[]{null,new("Roster",17,7,9,"candidate@example.invalid")})
        {
            var sql=CommunicationRepository.MailboxMetadataRowsSql(scope);
            foreach(var heavy in new[]{"BodyText","BodyHtml","notification_logs","entity_attachments","notification_incoming_mail_attachments","communication_mailbox_threads","ORDER BY"})Assert.DoesNotContain(heavy,sql,StringComparison.OrdinalIgnoreCase);
            Assert.Contains("d.ActorUserId=@Actor",sql);
            if(scope is not null){Assert.Contains("@ScopeClient",sql);Assert.Contains("@ScopeId",sql);Assert.Contains("communication_mailbox_contexts",sql);}
        }
    }
    [Theory]
    [InlineData("application/pdf",true)]
    [InlineData("image/png",true)]
    [InlineData("text/plain",true)]
    [InlineData("text/html",false)]
    [InlineData("application/xhtml+xml",false)]
    [InlineData("image/svg+xml",false)]
    public void Active_document_types_are_downloaded_instead_of_opened_inline(string type,bool expected)=>Assert.Equal(expected,CommunicationMailboxEndpoints.CanPreviewMailboxAttachment(type));
    [Fact]
    public void Raw_mailbox_requires_the_existing_full_company_settings_authority()
    {
        var user=new AuthUser{Id=1,IsActive=true,Permissions=["settings.manage"]};Assert.True(CommunicationRepository.CanUseGlobalMailbox(user));
        user.ClientAccessMode="Selected";user.AssignedClientIds=[1,2];Assert.False(CommunicationRepository.CanUseGlobalMailbox(user));
        user.ClientAccessMode="Legacy";user.ClientId=1;Assert.False(CommunicationRepository.CanUseGlobalMailbox(user));
        user.ClientId=null;user.Permissions=["employee.communication.send","recruitment.offer.issue"];Assert.False(CommunicationRepository.CanUseGlobalMailbox(user));
        user.Permissions=["settings.manage"];user.MustChangePassword=true;Assert.False(CommunicationRepository.CanUseGlobalMailbox(user));
    }

    [Fact]
    public async Task Global_and_context_guards_run_before_database_or_file_access()
    {
        var repository=new CommunicationRepository(new ConfigurationBuilder().Build(),new EphemeralDataProtectionProvider(),[],NullLogger<CommunicationRepository>.Instance);
        var user=new AuthUser{Id=1,IsActive=true,ClientAccessMode="Selected",AssignedClientIds=[7],Permissions=["settings.manage"]};
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.MailboxSetupAsync(user));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.ListMailboxAsync(user,new()));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.CreateMailboxDraftAsync(user,new()));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.SendMailboxDraftAsync(user,1,new(Guid.NewGuid().ToString(),1)));
        user.Permissions=["employee.communication.send"];
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.ResolveMailboxScopeAsync("Roster",1,7,user));
        user.Permissions=["recruitment.offer.issue"];
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.ResolveMailboxScopeAsync("Roster",1,8,user));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.CreateMailboxDraftAsync(user,new(),new("InventedResource",1,7,2,"candidate@example.invalid")));
    }

    [Fact]
    public void Raw_recipients_are_canonicalized_without_employee_lookup_and_enforce_all_header_limits()
    {
        var content=CommunicationRepository.NormalizeMailboxDraft(new(){To=["ONE@example.invalid","one@example.invalid"],Cc=["one@example.invalid","hr@example.invalid"],Bcc=["HR@example.invalid","audit@example.invalid"],Subject="Subject",Body="<p>Hello</p>"},true);
        Assert.Equal(["one@example.invalid"],content.To);Assert.Equal(["hr@example.invalid"],content.Cc);Assert.Equal(["audit@example.invalid"],content.Bcc);
        Assert.Throws<InvalidOperationException>(()=>CommunicationRepository.NormalizeMailboxDraft(new(){To=["a@example.invalid\r\nBcc: bad@example.invalid"]},false));
        Assert.Throws<InvalidOperationException>(()=>CommunicationRepository.NormalizeMailboxDraft(new(){To=Enumerable.Range(0,101).Select(i=>$"p{i}@example.invalid").ToList()},false));
        Assert.Throws<InvalidOperationException>(()=>CommunicationRepository.NormalizeMailboxDraft(new(){To=["a@example.invalid"],Subject="",Body="<p>Message</p>"},true));
        Assert.Throws<InvalidOperationException>(()=>CommunicationRepository.NormalizeMailboxDraft(new(){To=["a@example.invalid"],Subject="Valid",Body="<script>ignored()</script>"},true));
        Assert.Empty(CommunicationRepository.NormalizeMailboxDraft(new(),false).To);
    }

    [Fact]
    public void Reply_all_starts_empty_with_correct_recipients_and_forward_preserves_safe_quoted_content()
    {
        var source=new CommunicationMailboxMessage{Source="Incoming",Direction="Inbound",FromAddress="candidate@example.invalid",ToAddresses=["mailbox@example.invalid","team@example.invalid"],CcAddresses=["hr@example.invalid"],BccAddresses=["secret@example.invalid"],Subject="Offer",Body="<table><tr><td>"+new string('x',1800)+"</td></tr></table><img src='https://remote.invalid/pixel'><div style='background:url(https://remote.invalid/x)'>Text</div>",DateUtc=DateTime.UtcNow};
        var reply=CommunicationRepository.MailboxDraftDefaults("ReplyAll",source,"mailbox@example.invalid");
        Assert.Equal(["candidate@example.invalid"],reply.To);Assert.Equal(["team@example.invalid","hr@example.invalid"],reply.Cc);Assert.Empty(reply.Bcc);
        Assert.Empty(reply.Body);
        var forward=CommunicationRepository.MailboxDraftDefaults("Forward",source,"mailbox@example.invalid");
        Assert.Contains(new string('x',1800),forward.Body);Assert.Contains("<table",forward.Body);Assert.DoesNotContain("remote.invalid",forward.Body);Assert.DoesNotContain("style=",forward.Body);
        Assert.Empty(forward.To);
        source.Direction="Outbound";Assert.Equal(["team@example.invalid"],CommunicationRepository.MailboxDraftDefaults("Reply",source,"mailbox@example.invalid").To);
    }
}
