using System.Net;
using System.Text;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class CommunicationRepository
{
    private static Task<long?> MailboxAttachmentFieldAsync(MySqlConnection db,int clientId,MySqlTransaction? tx=null)=>db.ExecuteScalarAsync<long?>("SELECT id FROM attachment_field_configurations WHERE client_id IN(0,@Client) AND module_code='EMPLOYEE' AND form_code='EMPLOYEE_COMMUNICATION' AND field_key='MESSAGE_ATTACHMENTS' AND is_active=TRUE ORDER BY client_id DESC,id DESC LIMIT 1",new{Client=clientId},tx);

    public static async Task<bool> CanAccessMailboxDraftAsync(MySqlConnection db,AuthUser user,long draftId,bool forWrite)
    {
        var row=await db.QuerySingleOrDefaultAsync<MailboxDraftRow>("SELECT d.*,original.Status FROM communication_mailbox_drafts d JOIN employee_communication_drafts original ON original.Id=d.Id WHERE d.Id=@Id",new{Id=draftId});
        if(row is null||(!row.SentQueueId.HasValue&&row.ActorUserId!=user.Id)||forWrite&&(row.ActorUserId!=user.Id||row.Status!="Draft"||row.SentQueueId.HasValue))return false;
        var scope=row.ContextType is null?null:new CommunicationMailboxScope(row.ContextType,row.ContextId!.Value,row.ClientId,row.ContextCandidateId!.Value,"");
        try{await RequireMailboxScopeAsync(db,user,scope);return true;}catch(UnauthorizedAccessException){return false;}
    }

    private static void RequireDraftContext(MailboxDraftRow row,AuthUser user,CommunicationMailboxScope? scope)
    {
        if(row.ActorUserId!=user.Id||row.ClientId!=(scope?.ClientId??0)||row.ContextType!=scope?.Type||row.ContextId!=scope?.Id||row.ContextCandidateId!=scope?.CandidateId)throw new UnauthorizedAccessException();
    }

    public async Task<CommunicationMailboxDraft> CreateMailboxDraftAsync(AuthUser user,CreateCommunicationMailboxDraft request,CommunicationMailboxScope? scope=null)
    {
        RequireMailboxUser(user,scope);if(request.Mode is not("New" or "Reply" or "ReplyAll" or "Forward")||scope is not null&&request.Mode=="New")throw new InvalidOperationException("Select a message to reply to or forward.");
        await using var db=Db();await db.OpenAsync();await RequireMailboxScopeAsync(db,user,scope);await EnsureMailboxSchemaAsync(db);await IndexMailboxAsync(db);
        var smtp=await db.QuerySingleOrDefaultAsync<NotificationSmtpSetting>("SELECT * FROM notification_smtp_settings WHERE Id=1")??new();
        CommunicationMailboxMessage? source=null;if(request.Mode!="New")
        {
            if(request.Source is null)throw new InvalidOperationException("Select the source email.");
            source=await LoadMailboxMessageAsync(db,user,request.Source.Kind,request.Source.Id,scope);
            if(request.Mode=="Forward"&&(source.Attachments.Any(file=>file.Status!="Saved"||file.EntityAttachmentId<=0&&!file.ContentKey.StartsWith("release:",StringComparison.Ordinal))
                ||source.Source=="Incoming"&&source.AttachmentStatus is "Legacy" or "Pending" or "Retry" or "Needs attention"))
                throw new InvalidOperationException("The original email has attachments that are not available yet. Retry its files before forwarding; no draft has been created.");
        }
        else if(request.Source is not null)throw new InvalidOperationException("New mail cannot use a source message.");
        var defaults=MailboxDraftDefaults(request.Mode,source,smtp.FromEmail);
        var normalized=NormalizeMailboxDraft(new(){To=request.To??defaults.To,Cc=request.Cc??defaults.Cc,Bcc=request.Bcc??defaults.Bcc,Subject=request.Subject??defaults.Subject,Body=request.Body??defaults.Body},false);
        await using var tx=await db.BeginTransactionAsync();
        long? threadId=null;if(source is not null&&request.Mode!="Forward")threadId=await ResolveSourceMailboxThreadAsync(db,tx,source);
        var id=await db.ExecuteScalarAsync<long>("INSERT INTO employee_communication_drafts(ClientId,Channel,Status,CreatedByUserId) VALUES(@Client,'Email','Draft',@Actor);SELECT LAST_INSERT_ID();",new{Client=scope?.ClientId??0,Actor=user.Id},tx);
        await db.ExecuteAsync("""
INSERT INTO communication_mailbox_drafts(Id,ActorUserId,ClientId,ContextType,ContextId,ContextCandidateId,Mode,SourceKind,SourceId,ThreadId,ToJson,CcJson,BccJson,Subject,BodyHtml)
VALUES(@Id,@Actor,@Client,@ContextType,@ContextId,@Candidate,@Mode,@SourceKind,@SourceId,@Thread,@To,@Cc,@Bcc,@Subject,@Body)
""",new{Id=id,Actor=user.Id,Client=scope?.ClientId??0,ContextType=scope?.Type,ContextId=scope?.Id,Candidate=scope?.CandidateId,request.Mode,SourceKind=request.Source?.Kind,SourceId=request.Source?.Id,Thread=threadId,To=JsonSerializer.Serialize(normalized.To),Cc=JsonSerializer.Serialize(normalized.Cc),Bcc=JsonSerializer.Serialize(normalized.Bcc),normalized.Subject,normalized.Body},tx);
        if(request.Mode=="Forward"&&source is not null)foreach(var file in source.Attachments)
            await db.ExecuteAsync("INSERT INTO communication_mailbox_draft_files(DraftId,ContentKey,SourceKind,SourceId) VALUES(@Draft,@Key,@Source,@Id)",new{Draft=id,Key=file.ContentKey,Source=source.Source,source.Id},tx);
        await tx.CommitAsync();return await ReadMailboxDraftAsync(db,user,id,scope);
    }

    internal static SaveCommunicationMailboxDraft MailboxDraftDefaults(string mode,CommunicationMailboxMessage? source,string from)
    {
        if(mode=="New")return new();if(source is null)throw new InvalidOperationException("Select the source message.");
        IEnumerable<string> to=source.Direction=="Inbound"?new[]{source.FromAddress}:source.ToAddresses;
        var own=from.Trim();var replyTo=to.Where(value=>!value.Equals(own,StringComparison.OrdinalIgnoreCase)).ToList();
        var cc=mode=="ReplyAll"?source.ToAddresses.Concat(source.CcAddresses).Where(value=>!value.Equals(own,StringComparison.OrdinalIgnoreCase)&&!replyTo.Contains(value,StringComparer.OrdinalIgnoreCase)).Distinct(StringComparer.OrdinalIgnoreCase).ToList():[];
        var prefix=mode=="Forward"?"Fwd: ":"Re: ";var subject=source.Subject.StartsWith(prefix,StringComparison.OrdinalIgnoreCase)?source.Subject:prefix+source.Subject;
        var sourceBody=string.IsNullOrWhiteSpace(source.Body)||source.Body==source.BodyText
            ?IncomingMailContent.PlainTextHtml(source.BodyText):IncomingMailContent.SafeHtml(source.Body);
        var quote=$"<p></p><hr><p>From: {WebUtility.HtmlEncode(source.FromAddress)}<br>Date: {source.DateUtc:O}<br>Subject: {WebUtility.HtmlEncode(source.Subject)}<br>To: {WebUtility.HtmlEncode(string.Join(", ",source.ToAddresses))}</p><blockquote>{sourceBody}</blockquote>";
        // A reply starts with the author's own text. Its source remains linked by
        // SourceKind/SourceId/ThreadId and is displayed read-only in the mailbox.
        // Forwarding still includes the original message and its attachments.
        return new(){To=mode=="Forward"?[]:replyTo,Cc=cc,Bcc=[],Subject=subject,Body=mode=="Forward"?quote:""};
    }

    internal static SaveCommunicationMailboxDraft NormalizeMailboxDraft(SaveCommunicationMailboxDraft request,bool sending)
    {
        request.Subject??="";request.Body??="";
        var to=CleanMailAddresses(request.To,"To");var cc=CleanMailAddresses(request.Cc,"CC").Where(value=>!to.Contains(value,StringComparer.OrdinalIgnoreCase)).ToList();
        var bcc=CleanMailAddresses(request.Bcc,"BCC").Where(value=>!to.Contains(value,StringComparer.OrdinalIgnoreCase)&&!cc.Contains(value,StringComparer.OrdinalIgnoreCase)).ToList();
        if(to.Count+cc.Count+bcc.Count>100)throw new InvalidOperationException("Use at most 100 total To, CC and BCC recipients.");
        if(request.Subject.Length>500||request.Subject.IndexOfAny(['\r','\n'])>=0)throw new InvalidOperationException("Email subject must be one line and no longer than 500 characters.");
        if(Encoding.UTF8.GetByteCount(request.Body)>1_000_000)throw new InvalidOperationException("Email body must be no larger than 1 MB.");
        var body=SanitizeHtml(request.Body);
        if(sending&&(to.Count==0||string.IsNullOrWhiteSpace(request.Subject)||string.IsNullOrWhiteSpace(PreviewText(body))))throw new InvalidOperationException("Enter a To recipient, subject and message before sending.");
        return new(){To=to,Cc=cc,Bcc=bcc,Subject=request.Subject.Trim(),Body=body,Revision=request.Revision};
    }

    public async Task<CommunicationMailboxDraft> GetMailboxDraftAsync(AuthUser user,long id,CommunicationMailboxScope? scope=null)
    {RequireMailboxUser(user,scope);await using var db=Db();await db.OpenAsync();await RequireMailboxScopeAsync(db,user,scope);await EnsureMailboxSchemaAsync(db);return await ReadMailboxDraftAsync(db,user,id,scope);}

    private static async Task<CommunicationMailboxDraft> ReadMailboxDraftAsync(MySqlConnection db,AuthUser user,long id,CommunicationMailboxScope? scope,MySqlTransaction? tx=null)
    {
        var row=await db.QuerySingleOrDefaultAsync<MailboxDraftRow>("SELECT d.*,original.Status FROM communication_mailbox_drafts d JOIN employee_communication_drafts original ON original.Id=d.Id WHERE d.Id=@Id",new{Id=id},tx)??throw new UnauthorizedAccessException();RequireDraftContext(row,user,scope);
        var files=await LoadMailboxAttachmentsAsync(db,"Draft",id,tx);files.AddRange(await MailboxOriginalDraftFilesAsync(db,user,row,scope,tx));
        return new(){Id=id,Mode=row.Mode,Source=row.SourceKind is null?null:new(row.SourceKind,row.SourceId!.Value),To=MailAddressJson(row.ToJson),Cc=MailAddressJson(row.CcJson),Bcc=MailAddressJson(row.BccJson),Subject=row.Subject,Body=row.BodyHtml,Revision=row.Revision,Status=row.SentQueueId.HasValue?"Queued":"Draft",UpdatedAtUtc=DateTime.SpecifyKind(row.UpdatedAtUtc,DateTimeKind.Utc),AttachmentFieldConfigurationId=await MailboxAttachmentFieldAsync(db,row.ClientId,tx),Attachments=files};
    }

    private static async Task<List<CommunicationMailboxAttachment>> MailboxOriginalDraftFilesAsync(MySqlConnection db,AuthUser user,MailboxDraftRow row,CommunicationMailboxScope? scope,MySqlTransaction? tx=null)
    {
        var references=(await db.QueryAsync<string>("SELECT ContentKey FROM communication_mailbox_draft_files WHERE DraftId=@Id ORDER BY ContentKey",new{row.Id},tx)).ToList();if(references.Count==0)return [];
        var source=await LoadMailboxMessageAsync(db,user,row.SourceKind!,row.SourceId!.Value,scope,tx);var files=new List<CommunicationMailboxAttachment>();
        foreach(var key in references){var file=source.Attachments.FirstOrDefault(file=>file.ContentKey==key)??throw new InvalidOperationException("An original forwarded attachment is unavailable. Remove its draft reference or choose another message.");file.IsOriginal=true;files.Add(file);}return files;
    }

    public async Task RemoveMailboxDraftAttachmentAsync(AuthUser user,long id,string contentKey,CommunicationMailboxScope? scope=null)
    {
        RequireMailboxUser(user,scope);await using var db=Db();await db.OpenAsync();await RequireMailboxScopeAsync(db,user,scope);await EnsureMailboxSchemaAsync(db);await using var tx=await db.BeginTransactionAsync();
        var row=await LockMailboxDraftAsync(db,tx,user,id,scope);if(row.Status!="Draft"||row.SentQueueId.HasValue)throw new InvalidOperationException("This draft is no longer editable.");
        await db.ExecuteAsync("DELETE FROM communication_mailbox_draft_files WHERE DraftId=@Id AND ContentKey=@Key;UPDATE communication_mailbox_drafts SET Revision=Revision+1 WHERE Id=@Id",new{Id=id,Key=contentKey},tx);await tx.CommitAsync();
    }

    public async Task<CommunicationMailboxDraft> SaveMailboxDraftAsync(AuthUser user,long id,SaveCommunicationMailboxDraft request,CommunicationMailboxScope? scope=null)
    {
        RequireMailboxUser(user,scope);var normalized=NormalizeMailboxDraft(request,false);await using var db=Db();await db.OpenAsync();await RequireMailboxScopeAsync(db,user,scope);await EnsureMailboxSchemaAsync(db);
        await using var tx=await db.BeginTransactionAsync();var row=await LockMailboxDraftAsync(db,tx,user,id,scope);
        if(row.SentQueueId.HasValue||row.Status!="Draft")throw new InvalidOperationException("This draft was already sent. Open a new draft.");
        if(request.Revision!=row.Revision)throw new InvalidOperationException("This draft changed in another window. Reload it before saving.");
        await db.ExecuteAsync("UPDATE communication_mailbox_drafts SET ToJson=@To,CcJson=@Cc,BccJson=@Bcc,Subject=@Subject,BodyHtml=@Body,Revision=Revision+1 WHERE Id=@Id",new{Id=id,To=JsonSerializer.Serialize(normalized.To),Cc=JsonSerializer.Serialize(normalized.Cc),Bcc=JsonSerializer.Serialize(normalized.Bcc),normalized.Subject,normalized.Body},tx);
        await tx.CommitAsync();return await ReadMailboxDraftAsync(db,user,id,scope);
    }

    private static async Task<MailboxDraftRow> LockMailboxDraftAsync(MySqlConnection db,MySqlTransaction tx,AuthUser user,long id,CommunicationMailboxScope? scope)
    {
        var row=await db.QuerySingleOrDefaultAsync<MailboxDraftRow>("SELECT d.*,original.Status FROM communication_mailbox_drafts d JOIN employee_communication_drafts original ON original.Id=d.Id WHERE d.Id=@Id FOR UPDATE",new{Id=id},tx)??throw new UnauthorizedAccessException();RequireDraftContext(row,user,scope);return row;
    }

    public async Task DiscardMailboxDraftAsync(AuthUser user,long id,CommunicationMailboxScope? scope=null)
    {
        RequireMailboxUser(user,scope);await using var db=Db();await db.OpenAsync();await RequireMailboxScopeAsync(db,user,scope);await EnsureMailboxSchemaAsync(db);await using var tx=await db.BeginTransactionAsync();
        var row=await LockMailboxDraftAsync(db,tx,user,id,scope);if(row.SentQueueId.HasValue)throw new InvalidOperationException("A sent message cannot be discarded as a draft.");
        await db.ExecuteAsync("UPDATE employee_communication_drafts SET Status='Discarded',UpdatedAtUtc=UTC_TIMESTAMP() WHERE Id=@Id",new{Id=id},tx);await tx.CommitAsync();
    }

    public async Task<CommunicationMailboxSendResult> SendMailboxDraftAsync(AuthUser user,long id,SendCommunicationMailboxDraft request,CommunicationMailboxScope? scope=null)
    {
        RequireMailboxUser(user,scope);if(!Guid.TryParse(request.RequestId,out var requestId))throw new InvalidOperationException("Supply a unique send request ID.");
        if(configuration.GetValue<bool>("OutboundDelivery:Suppressed"))throw new InvalidOperationException("Outbound delivery is suppressed for this application instance.");
        await using var db=Db();await db.OpenAsync();await RequireMailboxScopeAsync(db,user,scope);await EnsureMailboxSchemaAsync(db);await IndexMailboxAsync(db);await using var tx=await db.BeginTransactionAsync();
        var row=await LockMailboxDraftAsync(db,tx,user,id,scope);
        if(row.SentQueueId.HasValue)
        {
            if(row.SendRequestId!=requestId.ToString("N")||request.Revision!=row.Revision)throw new InvalidOperationException("This draft was already queued by another send action.");
            var existing=await db.QuerySingleAsync<(long ConversationId,string Status)>("SELECT m.ConversationId,q.Status FROM employee_communication_messages m JOIN notification_queue q ON q.Id=m.EmailQueueId WHERE m.EmailQueueId=@Id ORDER BY m.Id LIMIT 1",new{Id=row.SentQueueId},tx);return new(row.SentQueueId.Value,existing.ConversationId,id,existing.Status);
        }
        if(row.Status!="Draft"||row.Revision!=request.Revision)throw new InvalidOperationException("This draft changed or was discarded. Reload it before sending.");
        var content=NormalizeMailboxDraft(new(){To=MailAddressJson(row.ToJson),Cc=MailAddressJson(row.CcJson),Bcc=MailAddressJson(row.BccJson),Subject=row.Subject,Body=row.BodyHtml},true);
        if(await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM notification_smtp_settings WHERE Id=1 AND IsEnabled=TRUE AND DeliveryPaused=FALSE AND Host<>'' AND FromEmail<>''",transaction:tx)!=1)throw new InvalidOperationException("Email delivery is not configured or is paused. Review the existing Email settings.");
        CommunicationMailboxMessage? source=null;if(row.SourceKind is not null)source=await LoadMailboxMessageAsync(db,user,row.SourceKind,row.SourceId!.Value,scope,tx);
        var attachments=(await db.QueryAsync<long>("SELECT id FROM entity_attachments WHERE entity_type='EMPLOYEE_COMMUNICATION_DRAFT' AND entity_id=@Id AND client_id=@Client AND is_current=TRUE AND is_deleted=FALSE ORDER BY id FOR UPDATE",new{Id=id,Client=row.ClientId},tx)).ToList();
        var originals=await MailboxOriginalDraftFilesAsync(db,user,row,scope,tx);
        attachments.AddRange(originals.Where(file=>file.EntityAttachmentId>0).Select(file=>file.EntityAttachmentId));
        attachments=attachments.Distinct().Order().ToList();
        var fingerprint=MailCompositionHash(new{Draft=id,row.Revision,Content=content,Attachments=attachments,Source=row.SourceKind,row.SourceId,row.Mode});
        var alreadyUsed=await db.ExecuteScalarAsync<long?>("SELECT Id FROM communication_mailbox_drafts WHERE ActorUserId=@Actor AND SendRequestId=@Request",new{Actor=user.Id,Request=requestId.ToString("N")},tx);
        if(alreadyUsed.HasValue)throw new InvalidOperationException("This send request ID belongs to another draft.");
        // Legacy drafts can predate a persisted thread index. Follow the re-authorized
        // source's canonical key so the sent reply stays beside its original mail.
        var threadId=source is not null&&(row.Mode is "Reply" or "ReplyAll")
            ?await ResolveSourceMailboxThreadAsync(db,tx,source)
            :row.ThreadId??await db.ExecuteScalarAsync<long>("INSERT INTO communication_mailbox_threads(ThreadKey,Subject) VALUES(@Key,@Subject);SELECT LAST_INSERT_ID();",new{Key="mail:"+Guid.NewGuid().ToString("N"),content.Subject},tx);
        var queueId=await db.ExecuteScalarAsync<long>("""
INSERT INTO notification_queue(RuleId,EventCode,ResourceType,ResourceId,ClientId,ToJson,CcJson,BccJson,Subject,BodyHtml,Status)
VALUES(NULL,@Event,'CommunicationMailboxDraft',@Resource,@Client,@To,@Cc,@Bcc,@Subject,@Body,'Pending');SELECT LAST_INSERT_ID();
""",new{Event=MailboxSendEvent,Resource=id.ToString(),Client=scope?.ClientId,To=JsonSerializer.Serialize(content.To),Cc=JsonSerializer.Serialize(content.Cc),Bcc=JsonSerializer.Serialize(content.Bcc),content.Subject,content.Body},tx);
        foreach(var attachment in attachments)await db.ExecuteAsync("INSERT INTO notification_queue_attachments(QueueId,EntityAttachmentId) VALUES(@Queue,@Attachment)",new{Queue=queueId,Attachment=attachment},tx);
        foreach(var file in originals.Where(file=>file.ContentKey.StartsWith("release:",StringComparison.Ordinal)))
        {
            var releasedId=long.Parse(file.ContentKey[8..],System.Globalization.CultureInfo.InvariantCulture);
            var copied=await db.ExecuteAsync("INSERT INTO communication_mailbox_queue_releases(QueueId,ReleaseId,SourceQueueId,PdfHash) SELECT @Queue,r.Id,@Source,r.PdfHash FROM recruitment_document_roster_releases r WHERE r.Id=@Release AND (EXISTS(SELECT 1 FROM recruitment_document_mail_deliveries d WHERE d.ReleaseId=r.Id AND d.ClientId=r.ClientId AND d.RosterId=r.RosterId AND d.QueueId=@Source) OR EXISTS(SELECT 1 FROM communication_mailbox_queue_releases prior WHERE prior.QueueId=@Source AND prior.ReleaseId=r.Id AND prior.PdfHash=r.PdfHash))",new{Queue=queueId,Release=releasedId,Source=file.MessageId},tx);
            if(copied!=1)throw new InvalidOperationException("The original released PDF could not be verified.");
        }
        var conversation=await RecordMailboxOutgoingAsync(db,tx,scope,threadId,queueId,user.Id,content,attachments);
        if(scope is not null)await db.ExecuteAsync("INSERT IGNORE INTO communication_mailbox_contexts(SourceKind,SourceId,ContextType,ContextId,ClientId,CandidateId) VALUES('Outgoing',@Queue,@Type,@Id,@Client,@Candidate)",new{Queue=queueId,scope.Type,scope.Id,Client=scope.ClientId,Candidate=scope.CandidateId},tx);
        if(row.SourceKind is not null)await db.ExecuteAsync("INSERT IGNORE INTO communication_mailbox_contexts(SourceKind,SourceId,ContextType,ContextId,ClientId,CandidateId) SELECT 'Outgoing',@Queue,ContextType,ContextId,ClientId,CandidateId FROM communication_mailbox_contexts WHERE SourceKind=@Source AND SourceId=@SourceId",new{Queue=queueId,Source=row.SourceKind,row.SourceId},tx);
        await db.ExecuteAsync("INSERT INTO communication_mailbox_links(SourceKind,SourceId,ThreadId) VALUES('Outgoing',@Queue,@Thread)",new{Queue=queueId,Thread=threadId},tx);
        await db.ExecuteAsync("UPDATE communication_mailbox_drafts SET ThreadId=@Thread,SentQueueId=@Queue,SendRequestId=@Request,SendFingerprint=@Fingerprint WHERE Id=@Id;UPDATE employee_communication_drafts SET Status='Consumed',ConsumedAtUtc=UTC_TIMESTAMP(),UpdatedAtUtc=UTC_TIMESTAMP() WHERE Id=@Id",new{Thread=threadId,Queue=queueId,Request=requestId.ToString("N"),Fingerprint=fingerprint,Id=id},tx);
        await tx.CommitAsync();return new(queueId,conversation,id,"Queued");
    }

    private static Task<long> ResolveSourceMailboxThreadAsync(MySqlConnection db,MySqlTransaction tx,CommunicationMailboxMessage source)=>
        db.ExecuteScalarAsync<long>("INSERT INTO communication_mailbox_threads(ThreadKey,Subject) VALUES(@Key,@Subject) ON DUPLICATE KEY UPDATE Id=LAST_INSERT_ID(Id);SELECT LAST_INSERT_ID();",new{Key=source.ThreadKey,source.Subject},tx);

    private static async Task<long> RecordMailboxOutgoingAsync(MySqlConnection db,MySqlTransaction tx,CommunicationMailboxScope? scope,long threadId,long queueId,int actor,SaveCommunicationMailboxDraft content,List<long> attachments)
    {
        long conversation;if(scope is null)
            conversation=await db.ExecuteScalarAsync<long>("INSERT INTO employee_communication_conversations(ClientId,EmployeeId,MailboxId,Channel,Destination,LastMessagePreview,LastMessageAtUtc) VALUES(0,NULL,@Mailbox,'Email',@Destination,@Preview,UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE Id=LAST_INSERT_ID(Id),LastMessagePreview=VALUES(LastMessagePreview),LastMessageAtUtc=UTC_TIMESTAMP();SELECT LAST_INSERT_ID();",new{Mailbox=threadId,Destination=string.Join(", ",content.To),Preview=PreviewText(content.Body)},tx);
        else
            conversation=await db.ExecuteScalarAsync<long>("INSERT INTO employee_communication_conversations(ClientId,EmployeeId,CandidateId,RosterId,OfferId,Channel,Destination,LastMessagePreview,LastMessageAtUtc) VALUES(@Client,NULL,@Candidate,@Roster,@Offer,'Email',@Destination,@Preview,UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE Id=LAST_INSERT_ID(Id),LastMessagePreview=VALUES(LastMessagePreview),LastMessageAtUtc=UTC_TIMESTAMP();SELECT LAST_INSERT_ID();",new{Client=scope.ClientId,Candidate=scope.CandidateId,Roster=scope.Type=="Roster"?(long?)scope.Id:null,Offer=scope.Type=="Offer"?(long?)scope.Id:null,Destination=scope.CandidateEmail,Preview=PreviewText(content.Body)},tx);
        var from=await db.ExecuteScalarAsync<string>("SELECT FromEmail FROM notification_smtp_settings WHERE Id=1",transaction:tx);
        var message=await db.ExecuteScalarAsync<long>("INSERT INTO employee_communication_messages(ConversationId,Direction,MessageType,Subject,Body,Status,EmailQueueId,IdempotencyKey,CreatedByUserId,FromAddress,ToJson,CcJson,BccJson) VALUES(@Conversation,'Outbound','Html',@Subject,@Body,'Queued',@Queue,@Key,@Actor,@From,@To,@Cc,@Bcc);SELECT LAST_INSERT_ID();",new{Conversation=conversation,content.Subject,content.Body,Queue=queueId,Key="mailbox-queue:"+queueId,Actor=actor,From=from,To=JsonSerializer.Serialize(content.To),Cc=JsonSerializer.Serialize(content.Cc),Bcc=JsonSerializer.Serialize(content.Bcc)},tx);
        foreach(var attachment in attachments)await db.ExecuteAsync("INSERT INTO employee_communication_message_attachments(MessageId,EntityAttachmentId) VALUES(@Message,@Attachment)",new{Message=message,Attachment=attachment},tx);return conversation;
    }

    private sealed class MailboxDraftRow
    {
        public long Id{get;set;}public int ActorUserId{get;set;}public int ClientId{get;set;}public string? ContextType{get;set;}public long? ContextId{get;set;}public long? ContextCandidateId{get;set;}
        public string Mode{get;set;}="";public string? SourceKind{get;set;}public long? SourceId{get;set;}public long? ThreadId{get;set;}
        public string ToJson{get;set;}="[]";public string CcJson{get;set;}="[]";public string BccJson{get;set;}="[]";public string Subject{get;set;}="";public string BodyHtml{get;set;}="";public int Revision{get;set;}
        public long? SentQueueId{get;set;}public string? SendRequestId{get;set;}public string? SendFingerprint{get;set;}public DateTime UpdatedAtUtc{get;set;}public string Status{get;set;}="";
    }
}
