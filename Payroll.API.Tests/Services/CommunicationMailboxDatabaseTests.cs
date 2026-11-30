using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Dapper;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using MySqlConnector;
using MimeKit;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;
using Payroll.API.Tests.Repositories;

namespace Payroll.API.Tests.Services;

public sealed class CommunicationMailboxDatabaseTests
{
    private sealed class IsolatedFactAttribute:FactAttribute
    {public IsolatedFactAttribute(){if(Environment.GetEnvironmentVariable("FREVO_ROSTER_TEST_DB") is null)Skip="Explicit task-owned localhost database required.";}}

    [IsolatedFact]
    public async Task Mailbox_reuses_smtp_and_threads_keeps_drafts_idempotent_and_scopes_module_history()
    {
        var connection=Environment.GetEnvironmentVariable("FREVO_ROSTER_TEST_DB")!;var parsed=new MySqlConnectionStringBuilder(connection);Assert.Equal("127.0.0.1",parsed.Server);Assert.Equal((uint)33319,parsed.Port);Assert.Equal("roster_mail_test",parsed.Database);
        var configuration=new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string,string?>{{"ConnectionStrings:Default",connection},{"OutboundDelivery:Suppressed","false"}}).Build();
        var repository=new CommunicationRepository(configuration,new EphemeralDataProtectionProvider(),[],NullLogger<CommunicationRepository>.Instance);
        var notifications=new NotificationRepository(configuration,null!,null!,NullLogger<NotificationRepository>.Instance);await notifications.InitializeImapAsync();await repository.InitializeAsync();await repository.MigrateMailboxAsync();
        var user=new AuthUser{Id=1,IsActive=true,DisplayName="Synthetic administrator",Permissions=["settings.manage"]};var other=new AuthUser{Id=2,IsActive=true,Permissions=["settings.manage"]};
        await using var db=new MySqlConnection(connection);await db.OpenAsync();var token=Guid.NewGuid().ToString("N")[..10];
        await db.ExecuteAsync("UPDATE notification_smtp_settings SET IsEnabled=TRUE,DeliveryPaused=FALSE,Host='127.0.0.1',Port=9,FromEmail='mailbox@example.invalid',FromName='Synthetic mailbox',ImapEnabled=FALSE,ImapLastSyncAt=UTC_TIMESTAMP() WHERE Id=1");
        async Task<long> Incoming(string direction,string messageId,string reference,string body)
        {
            var id=await db.ExecuteScalarAsync<long>("INSERT INTO notification_incoming_mail(MailboxKey,MessageKey,MessageId,Sender,FromName,Subject,BodyText,BodyHtml,ToJson,CcJson,ReferencesJson,InReplyTo,ReceivedAt,Status,Direction,FolderName,BodyStatus,AttachmentStatus) VALUES(@Mailbox,@Key,@Message,@From,'Synthetic sender',@Subject,@Body,@Html,@To,'[\"team@example.invalid\"]',@Refs,@Ref,UTC_TIMESTAMP(),'Received',@Direction,@Folder,'Saved','Saved');SELECT LAST_INSERT_ID();",new{Mailbox=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token))),Key=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(messageId))),Message=messageId,From=direction=="Inbound"?"candidate@example.invalid":"mailbox@example.invalid",Subject=token+" Message",Body=body,Html="<p>"+body+"</p>",To=direction=="Inbound"?"[\"mailbox@example.invalid\"]":"[\"candidate@example.invalid\"]",Refs=JsonSerializer.Serialize(string.IsNullOrEmpty(reference)?Array.Empty<string>():new[]{reference}),Ref=reference,Direction=direction,Folder=direction=="Inbound"?"INBOX":"Sent"});
            if(direction=="Outbound")await db.ExecuteAsync("UPDATE notification_incoming_mail SET Status='Imported sent' WHERE Id=@Id",new{Id=id});
            await using var tx=await db.BeginTransactionAsync();await CommunicationRepository.RecordMailboxInboundAsync(db,tx,id,null,direction=="Inbound"?"candidate@example.invalid":"mailbox@example.invalid",token+" Message","<p>"+body+"</p>",body,messageId,DateTime.UtcNow,[]);await tx.CommitAsync();return id;
        }
        var incoming=await Incoming("Inbound",token+"-original@example.invalid","",new string('x',1200));
        var externalSent=await Incoming("Outbound",token+"-sent@example.invalid",token+"-original@example.invalid","External sent message");
        var inbox=await repository.ListMailboxAsync(user,new(){Folder="Inbox",Search=token});Assert.Single(inbox.Items);Assert.Equal("Inbound",inbox.Items[0].Direction);
        var summaries=await repository.MailboxSetupAsync(user);
        foreach(var folder in summaries.Folders)Assert.Equal((await repository.ListMailboxAsync(user,new(){Folder=folder.Name,PageSize=1})).Total,folder.Total);
        Assert.All(inbox.Items,item=>{Assert.Empty(item.Body);Assert.Empty(item.BodyText);});
        var sent=await repository.ListMailboxAsync(user,new(){Folder="Sent",Search=token});Assert.Contains(sent.Items,item=>item.Id==externalSent&&item.Source=="Incoming"&&item.Direction=="Outbound");
        var detail=await repository.MailboxMessageAsync(user,"Incoming",incoming);Assert.Equal(DateTimeKind.Utc,detail.DateUtc.Kind);Assert.Equal(1200,detail.BodyText.Length);Assert.Equal(2,(await repository.MailboxThreadAsync(user,detail.ThreadKey)).Messages.Count);Assert.Equal(DateTimeKind.Utc,(await repository.MailboxSetupAsync(user)).LastSyncAtUtc!.Value.Kind);
        var incomingNotices=await repository.MailboxNotificationsAsync(user);Assert.Contains(incomingNotices.Items,item=>item.Id==incoming);Assert.DoesNotContain(incomingNotices.Items,item=>item.Id==externalSent);Assert.Equal(DateTimeKind.Utc,incomingNotices.Items.Single(item=>item.Id==incoming).ReceivedAtUtc.Kind);
        await repository.MailboxStateAsync(user,"Incoming",incoming,new(){IsRead=true});await repository.MailboxStateAsync(user,"Incoming",incoming,new(){IsStarred=true});
        Assert.DoesNotContain((await repository.MailboxNotificationsAsync(user)).Items,item=>item.Id==incoming);Assert.Contains((await repository.MailboxNotificationsAsync(other)).Items,item=>item.Id==incoming);
        Assert.True((await repository.MailboxMessageAsync(user,"Incoming",incoming)).IsRead);Assert.True((await repository.MailboxMessageAsync(user,"Incoming",incoming)).IsStarred);Assert.False((await repository.MailboxMessageAsync(other,"Incoming",incoming)).IsRead);
        var draft=await repository.CreateMailboxDraftAsync(user,new(){Mode="ReplyAll",Source=new("Incoming",incoming)});Assert.Equal(DateTimeKind.Utc,draft.UpdatedAtUtc.Kind);Assert.Equal(["candidate@example.invalid"],draft.To);Assert.Contains("team@example.invalid",draft.Cc);Assert.True(draft.AttachmentFieldConfigurationId>0);
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.GetMailboxDraftAsync(other,draft.Id));
        draft=await repository.SaveMailboxDraftAsync(user,draft.Id,new(){Revision=draft.Revision,To=draft.To,Cc=draft.Cc,Bcc=["audit@example.invalid"],Subject=token+" Reply",Body="<p>Reply retained.</p>"});
        await Assert.ThrowsAsync<InvalidOperationException>(()=>repository.SaveMailboxDraftAsync(user,draft.Id,new(){Revision=1}));
        var request=new SendCommunicationMailboxDraft(Guid.NewGuid().ToString(),draft.Revision);var queued=await repository.SendMailboxDraftAsync(user,draft.Id,request);Assert.Equal(queued.QueueId,(await repository.SendMailboxDraftAsync(user,draft.Id,request)).QueueId);
        var generic=await db.QuerySingleAsync<(int? EmployeeId,long? CandidateId,long? MailboxId)>("SELECT EmployeeId,CandidateId,MailboxId FROM employee_communication_conversations WHERE Id=@Id",new{Id=queued.ConversationId});Assert.Null(generic.EmployeeId);Assert.Null(generic.CandidateId);Assert.True(generic.MailboxId>0);
        await using(var sink=new LoopbackInterviewSmtp())
        {
            await db.ExecuteAsync("UPDATE notification_smtp_settings SET Host='127.0.0.1',Port=@Port,UserName='',Password='',EnableSsl=FALSE WHERE Id=1",new{sink.Port});Assert.Equal(1,await notifications.ProcessPendingAsync(CancellationToken.None,queued.QueueId));Assert.Equal(3,sink.Deliveries.Count);
        }
        // A real typed module source remains isolated while global replies retain passive context history.
        var client=await db.ExecuteScalarAsync<int>("INSERT INTO clients(Name,Code,IsActive) VALUES(@Name,@Code,TRUE);SELECT LAST_INSERT_ID();",new{Name="Mailbox test "+token,Code="MB"+token});
        var location=await db.ExecuteScalarAsync<int>("INSERT INTO worklocations(Name,ClientId,IsActive) VALUES('Synthetic location',@Client,TRUE);SELECT LAST_INSERT_ID();",new{Client=client});
        var issue=new AuthUser{Id=1,IsActive=true,ClientAccessMode="Selected",AssignedClientIds=[client],RecruitmentScopeMode="Client",Permissions=["recruitment.offer.issue"]};
        var roster=new RecruitmentDocumentRepository(configuration,null!,new());await roster.RowsAsync(client,issue);
        var candidate=await db.ExecuteScalarAsync<long>("INSERT INTO recruitment_candidates(CandidateCode,ClientId,FirstName,LastName,Email,Phone,PreferredLocationsJson,CreatedByUserId) VALUES(@Code,@Client,'Synthetic','Candidate','candidate@example.invalid','','[]',1);SELECT LAST_INSERT_ID();",new{Code="MB-CAN-"+token,Client=client});
        var row=await db.ExecuteScalarAsync<long>("INSERT INTO recruitment_document_roster(ClientId,CandidateId,TemplateId,WorkLocationId,SourceGroup,SourceFileName,SourceFileHash,SourceSheetName,SourceRow,TemplateHash,ValuesJson,SourceValuesJson,CreatedByUserId,UpdatedByUserId) VALUES(@Client,@Candidate,0,@Location,'Synthetic','synthetic.xlsx',@Hash,'Employees',1,@Hash,'{}','{}',1,1);SELECT LAST_INSERT_ID();",new{Client=client,Candidate=candidate,Location=location,Hash=new string('a',64)});
        var sourceQueue=await db.ExecuteScalarAsync<long>("INSERT INTO notification_queue(EventCode,ResourceType,ResourceId,ClientId,ToJson,CcJson,BccJson,Subject,BodyHtml,Status,SentAt) VALUES('SYNTHETIC.MAIL','RecruitmentRosterOffer','0',@Client,'[\"candidate@example.invalid\"]','[]','[]',@Subject,'<p>Original offer</p>','Sent',UTC_TIMESTAMP());SELECT LAST_INSERT_ID();",new{Client=client,Subject=token+" Offer"});
        await using(var tx=await db.BeginTransactionAsync()){await CommunicationRepository.RecordRecruitmentMailAsync(db,tx,client,candidate,row,null,sourceQueue,"candidate@example.invalid",token+" Offer","<p>Original offer</p>",1,new(),[]);await tx.CommitAsync();}
        var scope=await repository.ResolveMailboxScopeAsync("Roster",row,client,issue);Assert.False((await repository.MailboxSetupAsync(issue,scope)).CanCompose);
        var moduleIncoming=await Incoming("Inbound",token+"-module-reply@example.invalid","","Synthetic offer accepted");
        await db.ExecuteAsync("UPDATE notification_incoming_mail SET ClientId=@Client WHERE Id=@Incoming;INSERT INTO communication_mailbox_contexts(SourceKind,SourceId,ContextType,ContextId,ClientId,CandidateId) VALUES('Incoming',@Incoming,'Roster',@Roster,@Client,@Candidate)",new{Incoming=moduleIncoming,Roster=row,Client=client,Candidate=candidate});
        var moduleNotice=Assert.Single((await repository.MailboxNotificationsAsync(issue)).Items);Assert.Equal(moduleIncoming,moduleNotice.Id);Assert.Equal("Roster",moduleNotice.ContextType);Assert.Equal(row,moduleNotice.ContextId);Assert.Equal(client,moduleNotice.ClientId);
        await db.ExecuteAsync("UPDATE worklocations SET IsActive=FALSE WHERE Id=@Id",new{Id=location});Assert.Empty((await repository.MailboxNotificationsAsync(issue)).Items);
        await db.ExecuteAsync("UPDATE worklocations SET IsActive=TRUE WHERE Id=@Id",new{Id=location});Assert.Single((await repository.MailboxNotificationsAsync(issue)).Items);
        var noticeRestricted=new AuthUser{Id=1,IsActive=true,ClientAccessMode="Selected",AssignedClientIds=[client],RecruitmentScopeMode="SelectedLocations",RecruitmentLocationIds=[],Permissions=["recruitment.offer.issue"]};
        Assert.Empty((await repository.MailboxNotificationsAsync(noticeRestricted)).Items);noticeRestricted.RecruitmentLocationIds=[location];Assert.Single((await repository.MailboxNotificationsAsync(noticeRestricted)).Items);
        noticeRestricted.AssignedClientIds=[client+10000];Assert.Empty((await repository.MailboxNotificationsAsync(noticeRestricted)).Items);
        await repository.MailboxStateAsync(issue,"Incoming",moduleIncoming,new(){IsArchived=true},scope);Assert.Empty((await repository.MailboxNotificationsAsync(issue)).Items);
        await repository.MailboxStateAsync(issue,"Incoming",moduleIncoming,new(){IsArchived=false},scope);Assert.Single((await repository.MailboxNotificationsAsync(issue)).Items);
        await Assert.ThrowsAsync<InvalidOperationException>(()=>repository.CreateMailboxDraftAsync(issue,new(),scope));
        var globalReply=await repository.CreateMailboxDraftAsync(user,new(){Mode="Reply",Source=new("Outgoing",sourceQueue)});
        globalReply=await repository.SaveMailboxDraftAsync(user,globalReply.Id,new(){Revision=globalReply.Revision,To=globalReply.To,Subject=token+" Global reply",Body="<p>Global reply to module history</p>"});
        var globalQueue=await repository.SendMailboxDraftAsync(user,globalReply.Id,new(Guid.NewGuid().ToString(),globalReply.Revision));
        Assert.Equal(globalQueue.QueueId,(await repository.MailboxMessageAsync(issue,"Outgoing",globalQueue.QueueId,scope)).Id);
        var pdf=Encoding.ASCII.GetBytes("%PDF-1.7\nSynthetic frozen release for forwarded mail");var pdfHash=Convert.ToHexString(SHA256.HashData(pdf)).ToLowerInvariant();
        var release=await db.ExecuteScalarAsync<long>("INSERT INTO recruitment_document_roster_releases(RosterId,ClientId,OfferNumber,RevisionKey,TemplateHash,InputsHash,LocationHash,SignatureHash,HasSignature,PdfHash,PdfBytes,FileName,ReleasedByUserId,ReleasedAt) VALUES(@Roster,@Client,'SYNTHETIC',@Hash,@Hash,@Hash,@Hash,'',FALSE,@Hash,@Bytes,'original-offer.pdf',1,UTC_TIMESTAMP());SELECT LAST_INSERT_ID();",new{Roster=row,Client=client,Hash=pdfHash,Bytes=pdf});
        var delivery=await db.ExecuteScalarAsync<long>("INSERT INTO recruitment_document_mail_deliveries(ClientId,RosterId,ReleaseId,QueueId,Recipient,DeliveryKey,PdfHash,FileName) VALUES(@Client,@Roster,@Release,@Queue,'candidate@example.invalid',@Hash,@Hash,'original-offer.pdf');SELECT LAST_INSERT_ID();",new{Client=client,Roster=row,Release=release,Queue=sourceQueue,Hash=pdfHash});
        await db.ExecuteAsync("UPDATE notification_queue SET EventCode='RECRUITMENT_ROSTER.OFFER_SEND',ResourceId=@Delivery WHERE Id=@Id",new{Delivery=delivery.ToString(),Id=sourceQueue});
        var forward=await repository.CreateMailboxDraftAsync(issue,new(){Mode="Forward",Source=new("Outgoing",sourceQueue)},scope);var original=Assert.Single(forward.Attachments);Assert.True(original.IsOriginal);Assert.Equal("release:"+release,original.ContentKey);
        Assert.Equal(pdf,(await repository.MailboxContentAsync(user,"Outgoing",sourceQueue,original.ContentKey,null!,CancellationToken.None)).Bytes);
        forward=await repository.SaveMailboxDraftAsync(issue,forward.Id,new(){Revision=forward.Revision,To=["reviewer@example.invalid"],Subject=token+" Forward",Body=forward.Body},scope);
        var forwarded=await repository.SendMailboxDraftAsync(issue,forward.Id,new(Guid.NewGuid().ToString(),forward.Revision),scope);
        await using(var sink=new RecruitmentRosterMailDatabaseTests.SyntheticSmtp())
        {
            await db.ExecuteAsync("UPDATE notification_smtp_settings SET Host='127.0.0.1',Port=@Port,UserName='',Password='',EnableSsl=FALSE WHERE Id=1",new{sink.Port});
            Assert.Equal(1,await notifications.ProcessPendingAsync(CancellationToken.None,forwarded.QueueId));using var sentMessage=await sink.Message;
            var attachment=Assert.IsType<MimePart>(Assert.Single(sentMessage.Attachments));using var bytes=new MemoryStream();attachment.Content.DecodeTo(bytes);Assert.Equal(pdf,bytes.ToArray());
        }
        Assert.Equal(pdf,(await repository.MailboxContentAsync(issue,"Outgoing",forwarded.QueueId,original.ContentKey,null!,CancellationToken.None,scope)).Bytes);
        var removable=await repository.CreateMailboxDraftAsync(issue,new(){Mode="Forward",Source=new("Outgoing",sourceQueue)},scope);await repository.RemoveMailboxDraftAttachmentAsync(issue,removable.Id,original.ContentKey,scope);Assert.Empty((await repository.GetMailboxDraftAsync(issue,removable.Id,scope)).Attachments);
        // A forwarded historical entity file is frozen to its exact source, draft and queue.
        var temporaryFiles=Path.GetFullPath(Path.Combine(Path.GetTempPath(),"frevo-mailbox-file-"+token));Directory.CreateDirectory(temporaryFiles);var frozenPath=Path.Combine(temporaryFiles,"frozen.pdf");await File.WriteAllBytesAsync(frozenPath,pdf);
        var storageId=await db.ExecuteScalarAsync<long>("INSERT INTO attachment_storage_servers(server_code,server_name,storage_type,base_path,is_read_enabled,is_write_enabled,is_active) VALUES(@Code,'Synthetic mailbox files','MountedFileSystem',@Path,TRUE,TRUE,TRUE);SELECT LAST_INSERT_ID();",new{Code="MBOX_FILE_"+token,Path=temporaryFiles});
        var field=(await repository.MailboxSetupAsync(user)).AttachmentFieldConfigurationId!.Value;var filePublicId=Guid.NewGuid();
        var fileId=await db.ExecuteScalarAsync<long>("INSERT INTO entity_attachments(public_id,client_id,attachment_attribute_id,field_configuration_id,storage_server_id,entity_type,entity_id,original_file_name,stored_file_name,storage_key,file_extension,detected_mime_type,file_size_bytes,sha256_hash,uploaded_by_user_id) SELECT @Public,0,attachment_attribute_id,id,@Storage,'COMMUNICATION_INCOMING_MAIL',@Incoming,'frozen.pdf','frozen.pdf','frozen.pdf','pdf','application/pdf',@Size,@Hash,1 FROM attachment_field_configurations WHERE id=@Field;SELECT LAST_INSERT_ID();",new{Public=filePublicId.ToString(),Storage=storageId,Incoming=incoming,Size=pdf.Length,Hash=pdfHash,Field=field});
        await db.ExecuteAsync("INSERT INTO notification_incoming_mail_attachments(IncomingMailId,PartKey,EntityAttachmentId,FileName,MimeType,SizeBytes,Status) VALUES(@Incoming,'synthetic-pdf',@File,'frozen.pdf','application/pdf',@Size,'Saved')",new{Incoming=incoming,File=fileId,Size=pdf.Length});
        var fileForward=await repository.CreateMailboxDraftAsync(user,new(){Mode="Forward",Source=new("Incoming",incoming)});Assert.Single(fileForward.Attachments);
        fileForward=await repository.SaveMailboxDraftAsync(user,fileForward.Id,new(){Revision=fileForward.Revision,To=["reviewer@example.invalid"],Subject=token+" Frozen file",Body=fileForward.Body});
        var fileQueue=await repository.SendMailboxDraftAsync(user,fileForward.Id,new(Guid.NewGuid().ToString(),fileForward.Revision));await db.ExecuteAsync("UPDATE entity_attachments SET is_current=FALSE WHERE id=@Id",new{Id=fileId});
        var environment=new RecruitmentRosterMailDatabaseTests.SyntheticEnvironment{ContentRootPath=temporaryFiles};var storage=new AttachmentStorageService(null!,environment,configuration,null!);
        var attachments=new AttachmentRepository(configuration,environment,new PortableIntegrationCredentialProtector(configuration,new EphemeralDataProtectionProvider(),NullLogger<PortableIntegrationCredentialProtector>.Instance),storage,null!,NullLogger<AttachmentRepository>.Instance);
        Assert.Null((await attachments.OpenForSystemDeliveryAsync(fileId,CancellationToken.None,globalQueue.QueueId)).Handle);
        await using(var sink=new RecruitmentRosterMailDatabaseTests.SyntheticSmtp())
        {
            await db.ExecuteAsync("UPDATE notification_smtp_settings SET Port=@Port WHERE Id=1",new{sink.Port});var worker=new NotificationRepository(configuration,attachments,null!,NullLogger<NotificationRepository>.Instance);
            Assert.Equal(1,await worker.ProcessPendingAsync(CancellationToken.None,fileQueue.QueueId));using var sentMessage=await sink.Message;var part=Assert.IsType<MimePart>(Assert.Single(sentMessage.Attachments));using var frozen=new MemoryStream();part.Content.DecodeTo(frozen);Assert.Equal(pdf,frozen.ToArray());
        }
        await db.ExecuteAsync("UPDATE entity_attachments SET is_deleted=TRUE WHERE id=@Id",new{Id=fileId});Assert.Null((await attachments.OpenForSystemDeliveryAsync(fileId,CancellationToken.None,fileQueue.QueueId)).Handle);
        var draftCount=await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM communication_mailbox_drafts");await Assert.ThrowsAsync<InvalidOperationException>(()=>repository.CreateMailboxDraftAsync(user,new(){Mode="Forward",Source=new("Incoming",incoming)}));Assert.Equal(draftCount,await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM communication_mailbox_drafts"));
        File.Delete(frozenPath);Directory.Delete(temporaryFiles);
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.MailboxMessageAsync(issue,"Incoming",incoming,scope));
        var denied=new AuthUser{Id=1,IsActive=true,ClientAccessMode="Selected",AssignedClientIds=[client],RecruitmentScopeMode="SelectedLocations",RecruitmentLocationIds=[],Permissions=["recruitment.offer.issue"]};
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.MailboxMessageAsync(denied,"Outgoing",sourceQueue,scope));
        var discarded=await repository.CreateMailboxDraftAsync(user,new());Assert.False(await CommunicationRepository.CanAccessMailboxDraftAsync(db,other,discarded.Id,false));await repository.DiscardMailboxDraftAsync(user,discarded.Id);Assert.False(await CommunicationRepository.CanAccessMailboxDraftAsync(db,other,discarded.Id,false));Assert.DoesNotContain((await repository.ListMailboxAsync(user,new(){Folder="Drafts"})).Items,item=>item.Id==discarded.Id);
        var before=await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM notification_queue");await repository.MigrateMailboxAsync();await repository.MigrateMailboxAsync();Assert.Equal(before,await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM notification_queue"));
        // Exercise the real reusable route binder without starting production services or workers.
        var builder=WebApplication.CreateSlimBuilder();builder.Logging.ClearProviders();builder.WebHost.UseUrls("http://127.0.0.1:0");builder.Services.AddSingleton(repository);builder.Services.AddSingleton(notifications);builder.Services.AddSingleton(attachments);
        await using var app=builder.Build();var current=user;CommunicationMailboxEndpoints.Map(app,_=>current);await app.StartAsync();
        var address=app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();using var http=new HttpClient{BaseAddress=new Uri(address)};
        using(var response=await http.GetAsync("/api/communication/mailbox/messages")){Assert.True(response.IsSuccessStatusCode,await response.Content.ReadAsStringAsync());}
        current=issue;using(var response=await http.GetAsync("/api/communication/mailbox/messages"))Assert.Equal(System.Net.HttpStatusCode.Forbidden,response.StatusCode);
        using(var response=await http.GetAsync("/api/communication/mail-notifications")){Assert.True(response.IsSuccessStatusCode,await response.Content.ReadAsStringAsync());using var notices=JsonDocument.Parse(await response.Content.ReadAsStringAsync());var entry=Assert.Single(notices.RootElement.GetProperty("items").EnumerateArray());Assert.Equal(moduleIncoming,entry.GetProperty("id").GetInt64());Assert.Equal(row,entry.GetProperty("contextId").GetInt64());}
        using(var response=await http.GetAsync("/api/communication/mail-notifications?limit=bad"))Assert.Equal(System.Net.HttpStatusCode.BadRequest,response.StatusCode);
        using(var response=await http.GetAsync($"/api/recruitment/document-roster/rows/{row}/mailbox/messages?clientId={client}&folder=Sent")){Assert.True(response.IsSuccessStatusCode,await response.Content.ReadAsStringAsync());}
        using(var response=await http.GetAsync($"/api/recruitment/document-roster/rows/{row}/mailbox/messages/Outgoing/{sourceQueue}/attachments/release%3A{release}/content?clientId={client}")){Assert.True(response.IsSuccessStatusCode,await response.Content.ReadAsStringAsync());Assert.Equal(pdf,await response.Content.ReadAsByteArrayAsync());Assert.Equal("application/pdf",response.Content.Headers.ContentType!.MediaType);}
        current=user;using(var response=await http.GetAsync("/api/communication/mailbox/messages?page=invalid"))Assert.Equal(System.Net.HttpStatusCode.BadRequest,response.StatusCode);
        current=new AuthUser{Id=1,IsActive=true,Permissions=["employees.manage"]};using(var response=await http.GetAsync("/api/communication/mail-notifications"))Assert.Equal(System.Net.HttpStatusCode.Forbidden,response.StatusCode);
        await app.StopAsync();
    }
}
