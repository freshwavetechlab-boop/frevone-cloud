using System.Net.Mail;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class CommunicationRepository
{
    public static async Task EnsureRecruitmentMailSchemaAsync(MySqlConnection db)
    {
        if(await db.ExecuteScalarAsync<int>("SELECT GET_LOCK('frevo:offer-communication-schema',10)")!=1)throw new InvalidOperationException("The offer communication workspace is being initialized. Retry shortly.");
        try{await EnsureRecruitmentMailSchemaCoreAsync(db);}
        finally{await db.ExecuteAsync("SELECT RELEASE_LOCK('frevo:offer-communication-schema')");}
    }

    private static async Task EnsureRecruitmentMailSchemaCoreAsync(MySqlConnection db)
    {
        foreach (var table in new[] { "employee_communication_conversations", "employee_communication_messages", "employee_communication_drafts", "employee_communication_message_attachments" })
            if (!await MailTableExistsAsync(db, table)) throw new InvalidOperationException("Run the updated database migration before preparing offer email conversations.");
        var nullable = await db.ExecuteScalarAsync<string>("SELECT IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='employee_communication_conversations' AND COLUMN_NAME='EmployeeId'");
        if (nullable == "NO") await db.ExecuteAsync("ALTER TABLE employee_communication_conversations MODIFY EmployeeId INT NULL");
        foreach (var column in new[] { "CandidateId", "RosterId", "OfferId" })
            await EnsureColumnAsync(db, "employee_communication_conversations", column, "BIGINT NULL");
        foreach (var column in new[] { "ToJson", "CcJson", "BccJson" })
            await EnsureColumnAsync(db, "employee_communication_messages", column, "JSON NULL");
        await EnsureColumnAsync(db,"employee_communication_messages","FromAddress","VARCHAR(320) NULL");
        await EnsureColumnAsync(db,"employee_communication_messages","ReleaseId","BIGINT NULL");
        await EnsureColumnAsync(db,"employee_communication_messages","RequestFingerprint","CHAR(64) NULL");
        foreach(var target in new[]{"RosterId","OfferId"})
        {
            var index="UX_CommunicationConversation_"+target;
            if(await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='employee_communication_conversations' AND INDEX_NAME=@Index",new{Index=index})==0)
                await db.ExecuteAsync($"ALTER TABLE employee_communication_conversations ADD UNIQUE KEY `{index}`(ClientId,`{target}`,Channel)");
        }
        await db.ExecuteAsync("""
CREATE TABLE IF NOT EXISTS recruitment_offer_mail_drafts(
 DraftId BIGINT PRIMARY KEY,ClientId INT NOT NULL,ActorUserId INT NOT NULL,
 CreatedAtUtc DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6));
""");
    }

    internal static Task<bool> MailTableExistsAsync(MySqlConnection db,string table,MySqlTransaction? tx=null)=>db.ExecuteScalarAsync<bool>(
        "SELECT EXISTS(SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=@Table)",new{Table=table},tx);

    public static RecruitmentOfferMailCompose NormalizeOfferCompose(RecruitmentOfferMailCompose? supplied)
    {
        var input=supplied??new();
        var cc=CleanMailAddresses(input.Cc,"CC");
        var bcc=CleanMailAddresses(input.Bcc,"BCC");
        bcc=bcc.Where(email=>!cc.Contains(email,StringComparer.OrdinalIgnoreCase)).ToList();
        if(cc.Count+bcc.Count>100)throw new InvalidOperationException("Use at most 100 combined CC and BCC recipients.");
        if(input.Subject is not null && (string.IsNullOrWhiteSpace(input.Subject)||input.Subject.Length>500||input.Subject.IndexOfAny(['\r','\n'])>=0))
            throw new InvalidOperationException("Email subject must contain 1 to 500 characters on one line.");
        if(input.Body is not null && (string.IsNullOrWhiteSpace(input.Body)||Encoding.UTF8.GetByteCount(input.Body)>1_000_000))
            throw new InvalidOperationException("Email message must contain text and be no larger than 1 MB.");
        var body=input.Body is null?null:SanitizeHtml(input.Body);
        if(body is not null&&string.IsNullOrWhiteSpace(PreviewText(body)))throw new InvalidOperationException("Enter an email message before sending.");
        if(input.DraftId is <=0)throw new InvalidOperationException("Select a valid attachment draft.");
        return new(){Cc=cc,Bcc=bcc,Subject=input.Subject?.Trim(),Body=body,DraftId=input.DraftId};
    }

    private static List<string> CleanMailAddresses(IEnumerable<string>? addresses,string label)
    {
        var result=new List<string>();
        foreach(var value in addresses??[])
        {
            var text=value?.Trim()??"";
            if(text.Length is <3 or >254||text.IndexOfAny(['\r','\n',',',';'])>=0||!MailAddress.TryCreate(text,out var parsed)||!parsed.Address.Equals(text,StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException($"Enter a valid {label} email address: {text.Replace('\r',' ').Replace('\n',' ')}");
            if(!result.Contains(parsed.Address,StringComparer.OrdinalIgnoreCase))result.Add(parsed.Address.ToLowerInvariant());
        }
        return result.OrderBy(value=>value,StringComparer.Ordinal).ToList();
    }

    public static RecruitmentOfferMailCompose OfferComposeForRecipient(RecruitmentOfferMailCompose compose,string email)=>new(){
        Cc=compose.Cc.Where(value=>!value.Equals(email,StringComparison.OrdinalIgnoreCase)).ToList(),
        Bcc=compose.Bcc.Where(value=>!value.Equals(email,StringComparison.OrdinalIgnoreCase)).ToList(),
        Subject=compose.Subject,Body=compose.Body,DraftId=compose.DraftId};

    public static async Task<List<long>> ResolveOfferDraftAttachmentsAsync(MySqlConnection db,MySqlTransaction tx,long? draftId,int clientId,int actorId)
    {
        if(draftId is null)return [];
        var draft=await db.QuerySingleOrDefaultAsync<EmployeeCommunicationDraft>("""
SELECT d.* FROM employee_communication_drafts d JOIN recruitment_offer_mail_drafts own ON own.DraftId=d.Id AND own.ClientId=d.ClientId AND own.ActorUserId=d.CreatedByUserId
WHERE d.Id=@Id AND d.ClientId=@ClientId AND d.CreatedByUserId=@Actor AND d.Channel='Email' AND d.Status='Draft' FOR UPDATE
""",new{Id=draftId,ClientId=clientId,Actor=actorId},tx);
        if(draft is null)throw new InvalidOperationException("The offer attachment draft is unavailable, belongs to another user/client, or was already sent.");
        return (await db.QueryAsync<long>("""
SELECT id FROM entity_attachments WHERE client_id=@ClientId AND entity_type='EMPLOYEE_COMMUNICATION_DRAFT' AND entity_id=@DraftId
AND is_current=TRUE AND is_deleted=FALSE ORDER BY id FOR UPDATE
""",new{ClientId=clientId,DraftId=draftId},tx)).ToList();
    }

    public static Task ConsumeOfferDraftAsync(MySqlConnection db,MySqlTransaction tx,long? draftId,int clientId,int actorId)=>draftId.HasValue
        ?db.ExecuteAsync("UPDATE employee_communication_drafts SET Status='Consumed',ConsumedAtUtc=UTC_TIMESTAMP(),UpdatedAtUtc=UTC_TIMESTAMP() WHERE Id=@Id AND ClientId=@ClientId AND CreatedByUserId=@Actor AND Status='Draft'",new{Id=draftId,ClientId=clientId,Actor=actorId},tx):Task.CompletedTask;

    public static async Task<long> RecordRecruitmentMailAsync(MySqlConnection db,MySqlTransaction tx,int clientId,long candidateId,long? rosterId,long? offerId,
        long queueId,string destination,string subject,string body,int actorId,RecruitmentOfferMailCompose compose,IReadOnlyList<long> attachmentIds,long? releaseId=null)
    {
        if(clientId<=0||candidateId<=0||rosterId.HasValue==offerId.HasValue)throw new InvalidOperationException("Select one authoritative offer conversation target.");
        var conversationId=await db.ExecuteScalarAsync<long>("""
INSERT INTO employee_communication_conversations(ClientId,EmployeeId,CandidateId,RosterId,OfferId,Channel,Destination,Status,LastMessagePreview,LastMessageAtUtc,UnreadCount)
VALUES(@ClientId,NULL,@CandidateId,@RosterId,@OfferId,'Email',@Destination,'Open',@Preview,UTC_TIMESTAMP(),0)
ON DUPLICATE KEY UPDATE Id=LAST_INSERT_ID(Id),Destination=VALUES(Destination),LastMessagePreview=VALUES(LastMessagePreview),LastMessageAtUtc=UTC_TIMESTAMP(),UpdatedAtUtc=UTC_TIMESTAMP();SELECT LAST_INSERT_ID();
""",new{ClientId=clientId,CandidateId=candidateId,RosterId=rosterId,OfferId=offerId,Destination=destination,Preview=PreviewText(body)},tx);
        var existing=await db.ExecuteScalarAsync<long?>("SELECT Id FROM employee_communication_messages WHERE EmailQueueId=@Queue AND ConversationId=@Conversation",new{Queue=queueId,Conversation=conversationId},tx);
        if(existing.HasValue)return conversationId;
        var recipients=OfferComposeForRecipient(compose,destination);
        var from=await db.ExecuteScalarAsync<string>("SELECT FromEmail FROM notification_smtp_settings WHERE Id=1",transaction:tx);
        var messageId=await db.ExecuteScalarAsync<long>("""
INSERT INTO employee_communication_messages(ConversationId,Direction,MessageType,Subject,Body,Status,EmailQueueId,IdempotencyKey,CreatedByUserId,FromAddress,ToJson,CcJson,BccJson,ReleaseId)
VALUES(@Conversation,'Outbound','Html',@Subject,@Body,'Queued',@Queue,@Key,@Actor,@From,@To,@Cc,@Bcc,@Release);SELECT LAST_INSERT_ID();
""",new{Conversation=conversationId,Subject=subject,Body=body,Queue=queueId,Key="recruitment-queue:"+queueId,Actor=actorId,From=from,To=JsonSerializer.Serialize(new[]{destination}),Cc=JsonSerializer.Serialize(recipients.Cc),Bcc=JsonSerializer.Serialize(recipients.Bcc),Release=releaseId},tx);
        foreach(var attachment in attachmentIds.Distinct())
            await db.ExecuteAsync("INSERT IGNORE INTO employee_communication_message_attachments(MessageId,EntityAttachmentId) VALUES(@Message,@Attachment)",new{Message=messageId,Attachment=attachment},tx);
        return conversationId;
    }

    public static async Task<EmployeeCommunicationConversation?> ReadRecruitmentConversationAsync(MySqlConnection db,int clientId,long? rosterId,long? offerId,MySqlTransaction? tx=null)
    {
        var result=await db.QuerySingleOrDefaultAsync<EmployeeCommunicationConversation>("""
SELECT cv.*,c.CandidateCode EmployeeCode,TRIM(CONCAT_WS(' ',c.FirstName,c.LastName)) EmployeeName
FROM employee_communication_conversations cv JOIN recruitment_candidates c ON c.Id=cv.CandidateId
WHERE cv.ClientId=@ClientId AND cv.EmployeeId IS NULL AND ((@RosterId IS NOT NULL AND cv.RosterId=@RosterId) OR (@OfferId IS NOT NULL AND cv.OfferId=@OfferId)) AND cv.Channel='Email'
""",new{ClientId=clientId,RosterId=rosterId,OfferId=offerId},tx);
        if(result is null)return null;
        result.Messages=(await db.QueryAsync<EmployeeCommunicationMessage>("SELECT * FROM employee_communication_messages WHERE ConversationId=@Id ORDER BY CreatedAtUtc,Id",new{result.Id},tx)).ToList();
        foreach(var message in result.Messages)
        {
            message.ToAddresses=MailAddressJson(message.ToJson);message.CcAddresses=MailAddressJson(message.CcJson);message.BccAddresses=MailAddressJson(message.BccJson);
            message.Attachments=(await db.QueryAsync<CommunicationMessageAttachment>("""
SELECT ma.Id,ma.MessageId,ma.EntityAttachmentId,a.public_id PublicId,a.original_file_name FileName,a.detected_mime_type ContentType,a.file_size_bytes FileSizeBytes
FROM employee_communication_message_attachments ma JOIN entity_attachments a ON a.id=ma.EntityAttachmentId
WHERE ma.MessageId=@Id AND a.is_deleted=FALSE ORDER BY ma.Id
""",new{message.Id},tx)).ToList();
            if(message.ReleaseId.HasValue&&rosterId.HasValue)
                message.ReleasedOffer=await db.QuerySingleOrDefaultAsync<RecruitmentConversationRelease>("SELECT Id ReleaseId,RosterId,FileName,CAST(OCTET_LENGTH(PdfBytes) AS SIGNED) FileSizeBytes FROM recruitment_document_roster_releases WHERE Id=@Id AND ClientId=@ClientId AND RosterId=@RosterId",new{Id=message.ReleaseId,ClientId=clientId,RosterId=rosterId},tx);
        }
        return result;
    }

    internal static List<string> MailAddressJson(string? value)=>string.IsNullOrWhiteSpace(value)?[]:JsonSerializer.Deserialize<List<string>>(value)??[];
    internal static string MailCompositionHash(object value)=>Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(value)))).ToLowerInvariant();

    // The TA adapter must authorize its exact source record before calling this shared sender.
    public static async Task<EmployeeCommunicationConversation> ReplyRecruitmentConversationAsync(MySqlConnection db,int clientId,long candidateId,long? rosterId,long? offerId,
        string destination,CommunicationConversationReplyRequest request,int actorId,bool outboundSuppressed=false)
    {
        if(outboundSuppressed)throw new InvalidOperationException("Outbound delivery is suppressed for this application instance.");
        var compose=NormalizeOfferCompose(new(){Cc=request.Cc,Bcc=request.Bcc,Subject=string.IsNullOrWhiteSpace(request.Subject)?null:request.Subject,Body=request.Body,DraftId=request.DraftId});
        if(compose.Body is null)throw new InvalidOperationException("Enter a reply message.");
        if(!ExcelPayslipRepository.TryEmail(destination,out destination))throw new InvalidOperationException("The candidate does not have a valid email address.");
        if(string.IsNullOrWhiteSpace(request.IdempotencyKey)||request.IdempotencyKey.Length>100)throw new InvalidOperationException("Supply a unique reply request ID.");
        await EnsureRecruitmentMailSchemaAsync(db);
        await using var tx=await db.BeginTransactionAsync();
        var conversation=await ReadRecruitmentConversationAsync(db,clientId,rosterId,offerId,tx)??throw new InvalidOperationException("Send an offer letter before replying to its conversation.");
        if(conversation.CandidateId!=candidateId)throw new UnauthorizedAccessException();
        // Lock the conversation so concurrent retry clicks cannot queue another email.
        await db.ExecuteScalarAsync<long>("SELECT Id FROM employee_communication_conversations WHERE Id=@Id FOR UPDATE",new{conversation.Id},tx);
        var key="ta-reply:"+MailCompositionHash(new{clientId,rosterId,offerId,request.IdempotencyKey});
        var fingerprint=MailCompositionHash(new{clientId,candidateId,rosterId,offerId,destination,Compose=compose});
        var prior=await db.QuerySingleOrDefaultAsync<EmployeeCommunicationMessage>("SELECT * FROM employee_communication_messages WHERE CreatedByUserId=@Actor AND IdempotencyKey=@Key",new{Actor=actorId,Key=key},tx);
        var subject=compose.Subject??conversation.Messages.LastOrDefault(message=>message.Direction=="Outbound")?.Subject??"Offer letter";
        var recipients=OfferComposeForRecipient(compose,destination);
        if(prior is not null)
        {
            var priorFingerprint=await db.ExecuteScalarAsync<string>("SELECT RequestFingerprint FROM employee_communication_messages WHERE Id=@Id",new{prior.Id},tx);
            if(priorFingerprint!=fingerprint)throw new InvalidOperationException("This reply request ID was already used for different content or attachments.");
            if(prior.ConversationId!=conversation.Id||prior.Subject!=subject||prior.Body!=compose.Body||!MailAddressJson(prior.ToJson).SequenceEqual(new[]{destination},StringComparer.OrdinalIgnoreCase)||!MailAddressJson(prior.CcJson).SequenceEqual(recipients.Cc)||!MailAddressJson(prior.BccJson).SequenceEqual(recipients.Bcc))
                throw new InvalidOperationException("This reply request ID was already used for different content.");
            return conversation;
        }
        if(await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM notification_smtp_settings WHERE Id=1 AND IsEnabled=TRUE AND DeliveryPaused=FALSE AND Host<>'' AND FromEmail<>''",transaction:tx)!=1)
            throw new InvalidOperationException("Email delivery is not configured or is paused. Review Settings > Notifications.");
        var attachments=await ResolveOfferDraftAttachmentsAsync(db,tx,compose.DraftId,clientId,actorId);
        var queue=await db.ExecuteScalarAsync<long>("""
INSERT INTO notification_queue(RuleId,EventCode,ResourceType,ResourceId,ClientId,ToJson,CcJson,BccJson,Subject,BodyHtml,Status)
VALUES(NULL,'EMPLOYEE_COMMUNICATION.REPLY','RecruitmentOfferConversation',@ResourceId,@ClientId,@To,@Cc,@Bcc,@Subject,@Body,'Pending');SELECT LAST_INSERT_ID();
""",new{ResourceId=conversation.Id.ToString(),ClientId=clientId,To=JsonSerializer.Serialize(new[]{destination}),Cc=JsonSerializer.Serialize(recipients.Cc),Bcc=JsonSerializer.Serialize(recipients.Bcc),Subject=subject,Body=compose.Body},tx);
        foreach(var attachment in attachments)await db.ExecuteAsync("INSERT INTO notification_queue_attachments(QueueId,EntityAttachmentId) VALUES(@Queue,@Attachment)",new{Queue=queue,Attachment=attachment},tx);
        await RecordRecruitmentMailAsync(db,tx,clientId,candidateId,rosterId,offerId,queue,destination,subject,compose.Body,actorId,recipients,attachments);
        await db.ExecuteAsync("UPDATE employee_communication_messages SET IdempotencyKey=@Key,RequestFingerprint=@Fingerprint WHERE EmailQueueId=@Queue AND ConversationId=@Conversation",new{Key=key,Fingerprint=fingerprint,Queue=queue,Conversation=conversation.Id},tx);
        await ConsumeOfferDraftAsync(db,tx,compose.DraftId,clientId,actorId);
        await tx.CommitAsync();
        return (await ReadRecruitmentConversationAsync(db,clientId,rosterId,offerId))!;
    }

    public static async Task<EmployeeCommunicationDraft> CreateRecruitmentMailDraftAsync(MySqlConnection db,int clientId,int actorId)
    {
        await EnsureRecruitmentMailSchemaAsync(db);
        await using var tx=await db.BeginTransactionAsync();
        var id=await db.ExecuteScalarAsync<long>("INSERT INTO employee_communication_drafts(ClientId,Channel,Status,CreatedByUserId) VALUES(@ClientId,'Email','Draft',@Actor);SELECT LAST_INSERT_ID();",new{ClientId=clientId,Actor=actorId},tx);
        await db.ExecuteAsync("INSERT INTO recruitment_offer_mail_drafts(DraftId,ClientId,ActorUserId) VALUES(@Id,@ClientId,@Actor)",new{Id=id,ClientId=clientId,Actor=actorId},tx);
        var draft=await db.QuerySingleAsync<EmployeeCommunicationDraft>("SELECT * FROM employee_communication_drafts WHERE Id=@Id",new{Id=id},tx);
        draft.AttachmentFieldConfigurationId=await db.ExecuteScalarAsync<long?>("SELECT id FROM attachment_field_configurations WHERE client_id IN (0,@ClientId) AND module_code='EMPLOYEE' AND form_code='EMPLOYEE_COMMUNICATION' AND field_key='MESSAGE_ATTACHMENTS' AND is_active=TRUE ORDER BY client_id DESC,id DESC LIMIT 1",new{ClientId=clientId},tx);
        await tx.CommitAsync();return draft;
    }

    public static async Task<RecruitmentOfferMailComposeDefaults> ReadRecruitmentComposeDefaultsAsync(MySqlConnection db,int clientId)
    {
        var defaults=await db.QuerySingleOrDefaultAsync<NotificationTemplate>("SELECT * FROM notification_templates WHERE Code='RECRUITMENT_OFFER_SEND_DEFAULT' AND IsActive=TRUE");
        var templates=(await db.QueryAsync<RecruitmentOfferMailTemplate>("SELECT Id,Name,SubjectTemplate Subject,BodyTemplate Body FROM communication_templates WHERE Channel='Email' AND IsActive=TRUE AND (ClientId IS NULL OR ClientId=@ClientId) ORDER BY Name,Id",new{ClientId=clientId})).ToList();
        return new(defaults?.SubjectTemplate??"Offer letter - {{candidateName}}",defaults?.BodyTemplate??"<p>Dear {{candidateName}},</p><p>Please find your offer letter attached.</p>",templates);
    }

    // Import existing durable queue receipts only. This never regenerates a PDF, queues mail, or invents a send.
    public static async Task BackfillRecruitmentMailHistoryAsync(MySqlConnection db,int? clientId=null,long? rosterId=null)
    {
        if(!await MailTableExistsAsync(db,"recruitment_document_mail_deliveries")||!await MailTableExistsAsync(db,"recruitment_document_roster"))return;
        var rows=(await db.QueryAsync<RecruitmentHistoryQueue>("""
SELECT q.*,d.RosterId,d.ReleaseId,d.Recipient,r.CandidateId
FROM recruitment_document_mail_deliveries d JOIN recruitment_document_roster r ON r.Id=d.RosterId AND r.ClientId=d.ClientId
JOIN recruitment_candidates c ON c.Id=r.CandidateId AND c.ClientId=r.ClientId
JOIN notification_queue q ON q.Id=d.QueueId AND q.ClientId=d.ClientId AND q.EventCode='RECRUITMENT_ROSTER.OFFER_SEND' AND q.ResourceType='RecruitmentRosterOffer' AND q.ResourceId=CAST(d.Id AS CHAR)
WHERE (@ClientId IS NULL OR d.ClientId=@ClientId) AND (@RosterId IS NULL OR d.RosterId=@RosterId)
AND NOT EXISTS(SELECT 1 FROM employee_communication_messages m WHERE m.EmailQueueId=q.Id) ORDER BY q.Id
""",new{ClientId=clientId,RosterId=rosterId})).ToList();
        foreach(var row in rows)
        {
            if(!MailAddressJson(row.ToJson).SequenceEqual(new[]{row.Recipient},StringComparer.OrdinalIgnoreCase))continue;
            await using var tx=await db.BeginTransactionAsync();
            var attachments=(await db.QueryAsync<long>("SELECT EntityAttachmentId FROM notification_queue_attachments WHERE QueueId=@Id ORDER BY EntityAttachmentId",new{row.Id},tx)).ToList();
            var conversation=await RecordRecruitmentMailAsync(db,tx,row.ClientId!.Value,row.CandidateId,row.RosterId,null,row.Id,row.Recipient,row.Subject,row.BodyHtml,0,new(){Cc=MailAddressJson(row.CcJson),Bcc=MailAddressJson(row.BccJson)},attachments,row.ReleaseId);
            await db.ExecuteAsync("""
UPDATE employee_communication_messages SET Status=@Status,CreatedAtUtc=@CreatedAt,SentAtUtc=@SentAt,ErrorMessage=@ErrorMessage,FromAddress=NULL WHERE EmailQueueId=@Id AND ConversationId=@Conversation;
UPDATE employee_communication_conversations SET LastMessageAtUtc=(SELECT MAX(CreatedAtUtc) FROM employee_communication_messages WHERE ConversationId=@Conversation) WHERE Id=@Conversation;
""",new{Status=row.Status is "Sent" or "Failed" or "Cancelled"?row.Status:"Queued",row.CreatedAt,row.SentAt,row.ErrorMessage,row.Id,Conversation=conversation},tx);
            await tx.CommitAsync();
        }
    }

    internal static async Task RecordRecruitmentInboundAsync(MySqlConnection db,MySqlTransaction tx,long queueId,string messageId,string sender,string subject,string body,DateTime receivedAt,long? incomingId=null)
    {
        if(!await MailTableExistsAsync(db,"employee_communication_conversations",tx)||!await MailTableExistsAsync(db,"recruitment_offer_mail_drafts",tx))return;
        var original=await db.QueryFirstOrDefaultAsync<EmployeeCommunicationMessage>("""
SELECT m.*,COALESCE(m.ToJson,q.ToJson) ToJson,COALESCE(m.CcJson,q.CcJson) CcJson,COALESCE(m.BccJson,q.BccJson) BccJson FROM employee_communication_messages m JOIN employee_communication_conversations cv ON cv.Id=m.ConversationId JOIN notification_queue q ON q.Id=m.EmailQueueId
WHERE m.EmailQueueId=@Queue AND m.Direction='Outbound' AND (cv.EmployeeId IS NOT NULL OR cv.RosterId IS NOT NULL OR cv.OfferId IS NOT NULL) ORDER BY m.Id LIMIT 1
""",new{Queue=queueId},tx);
        if(original is null||!MailAddressJson(original.ToJson).Concat(MailAddressJson(original.CcJson)).Concat(MailAddressJson(original.BccJson)).Contains(sender,StringComparer.OrdinalIgnoreCase))return;
        if(incomingId.HasValue&&!string.IsNullOrWhiteSpace(messageId))
        {
            var prior=await db.ExecuteScalarAsync<long?>("SELECT Id FROM employee_communication_messages WHERE ConversationId=@Conversation AND Direction='Inbound' AND IncomingMailId IS NULL AND BINARY ProviderMessageId=BINARY @MessageId AND FromAddress=@Sender ORDER BY Id LIMIT 1",new{Conversation=original.ConversationId,MessageId=messageId,Sender=sender},tx);
            if(prior.HasValue){await db.ExecuteAsync("UPDATE employee_communication_messages SET IncomingMailId=COALESCE(IncomingMailId,@Incoming) WHERE Id=@Id",new{Id=prior,Incoming=incomingId},tx);return;}
        }
        var key="ta-inbound:"+(incomingId.HasValue?MailCompositionHash(new{queueId,incomingId}):MailCompositionHash(new{queueId,messageId}));
        if(await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM employee_communication_messages WHERE CreatedByUserId=0 AND IdempotencyKey=@Key",new{Key=key},tx)>0)return;
        await db.ExecuteAsync("""
INSERT INTO employee_communication_messages(ConversationId,Direction,MessageType,Subject,Body,Status,ProviderMessageId,IdempotencyKey,FromAddress,ToJson,CcJson,BccJson,ReceivedAtUtc,CreatedAtUtc)
VALUES(@Conversation,'Inbound','Text',@Subject,@Body,'Received',@MessageId,@Key,@Sender,@To,'[]','[]',@Received,@Received);
UPDATE employee_communication_conversations SET LastMessagePreview=@Preview,LastMessageAtUtc=@Received,UnreadCount=UnreadCount+1 WHERE Id=@Conversation;
""",new{Conversation=original.ConversationId,Subject=subject,Body=body,MessageId=messageId,Key=key,Sender=sender,To=JsonSerializer.Serialize(string.IsNullOrWhiteSpace(original.FromAddress)?Array.Empty<string>():new[]{original.FromAddress}),Received=receivedAt,Preview=PreviewText(body)},tx);
        if(incomingId.HasValue)await db.ExecuteAsync("UPDATE employee_communication_messages SET IncomingMailId=@Incoming WHERE ConversationId=@Conversation AND Direction='Inbound' AND IdempotencyKey=@Key",new{Incoming=incomingId,Conversation=original.ConversationId,Key=key},tx);
    }
    private sealed class RecruitmentHistoryQueue:NotificationQueueItem{public long RosterId{get;set;}public long ReleaseId{get;set;}public string Recipient{get;set;}="";public long CandidateId{get;set;}}
}
