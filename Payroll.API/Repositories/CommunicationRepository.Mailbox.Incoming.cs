using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class CommunicationRepository
{
    public static async Task RecordMailboxInboundAsync(MySqlConnection db,MySqlTransaction tx,long incomingId,long? queueId,string sender,string subject,string bodyHtml,string bodyText,string messageId,DateTime receivedAt,IReadOnlyList<long> attachmentIds)
    {
        if(!await MailTableExistsAsync(db,"communication_mailbox_threads",tx))return;
        var envelope=await db.QuerySingleAsync<MailboxIncomingEnvelope>("SELECT COALESCE(ToJson,'[]') ToJson,COALESCE(CcJson,'[]') CcJson,COALESCE(ReferencesJson,'[]') ReferencesJson,COALESCE(InReplyTo,'') InReplyTo,COALESCE(Direction,'Inbound') Direction FROM notification_incoming_mail WHERE Id=@Id",new{Id=incomingId},tx);
        long? thread=queueId.HasValue?await db.ExecuteScalarAsync<long?>("SELECT ThreadId FROM communication_mailbox_links WHERE SourceKind='Outgoing' AND SourceId=@Id",new{Id=queueId},tx):null;
        var referencedIds=MailAddressJson(envelope.ReferencesJson).Append(envelope.InReplyTo).Where(value=>!string.IsNullOrWhiteSpace(value)).Select(value=>value.Trim('<','>')).Distinct(StringComparer.Ordinal).ToArray();
        if(thread is null&&referencedIds.Length>0)
        {
            var matches=(await db.QueryAsync<long>("SELECT DISTINCT link.ThreadId FROM notification_incoming_mail original JOIN communication_mailbox_links link ON link.SourceKind='Incoming' AND link.SourceId=original.Id WHERE BINARY original.MessageId IN @References AND original.Id<>@Id ORDER BY link.ThreadId",new{References=referencedIds,Id=incomingId},tx)).ToList();
            if(matches.Count>0)
            {
                thread=matches[0];var old=await db.ExecuteScalarAsync<long?>("SELECT ThreadId FROM communication_mailbox_links WHERE SourceKind='Incoming' AND SourceId=@Id",new{Id=incomingId},tx);if(old.HasValue)matches.Add(old.Value);
                await db.ExecuteAsync("UPDATE communication_mailbox_links SET ThreadId=@Thread WHERE ThreadId IN @Old;UPDATE communication_mailbox_drafts SET ThreadId=@Thread WHERE ThreadId IN @Old",new{Thread=thread,Old=matches.Distinct().ToArray()},tx);
            }
        }
        // A Sent parent may arrive after its Inbox replies. Use exact headers in
        // both directions; subject or sender similarity never joins threads.
        if(!string.IsNullOrWhiteSpace(messageId))
        {
            var children=(await db.QueryAsync<long>("SELECT DISTINCT link.ThreadId FROM notification_incoming_mail child JOIN communication_mailbox_links link ON link.SourceKind='Incoming' AND link.SourceId=child.Id WHERE child.Id<>@Id AND (BINARY child.InReplyTo=@Message OR JSON_CONTAINS(child.ReferencesJson,JSON_QUOTE(@Message))) ORDER BY link.ThreadId",new{Id=incomingId,Message=messageId.Trim('<','>')},tx)).ToList();
            if(children.Count>0)
            {
                thread??=children[0];
                var previous=await db.ExecuteScalarAsync<long?>("SELECT ThreadId FROM communication_mailbox_links WHERE SourceKind='Incoming' AND SourceId=@Id",new{Id=incomingId},tx);
                if(previous.HasValue)children.Add(previous.Value);
                await db.ExecuteAsync("UPDATE communication_mailbox_links SET ThreadId=@Thread WHERE ThreadId IN @Old;UPDATE communication_mailbox_drafts SET ThreadId=@Thread WHERE ThreadId IN @Old",new{Thread=thread,Old=children.Distinct().ToArray()},tx);
            }
        }
        if(thread is null)
        {
            var originalConversation=queueId.HasValue?await db.ExecuteScalarAsync<long?>("SELECT ConversationId FROM employee_communication_messages WHERE EmailQueueId=@Id AND Direction='Outbound' ORDER BY Id LIMIT 1",new{Id=queueId},tx):null;
            var key=originalConversation.HasValue?"conversation:"+originalConversation:queueId.HasValue?"queue:"+queueId:"incoming:"+incomingId;
            thread=await db.ExecuteScalarAsync<long>("INSERT INTO communication_mailbox_threads(ThreadKey,Subject) VALUES(@Key,@Subject) ON DUPLICATE KEY UPDATE Id=LAST_INSERT_ID(Id);SELECT LAST_INSERT_ID();",new{Key=key,Subject=subject},tx);
            if(queueId.HasValue)await db.ExecuteAsync("INSERT IGNORE INTO communication_mailbox_links(SourceKind,SourceId,ThreadId) VALUES('Outgoing',@Id,@Thread)",new{Id=queueId,Thread=thread},tx);
        }
        await db.ExecuteAsync("INSERT INTO communication_mailbox_links(SourceKind,SourceId,ThreadId) VALUES('Incoming',@Id,@Thread) ON DUPLICATE KEY UPDATE ThreadId=VALUES(ThreadId)",new{Id=incomingId,Thread=thread},tx);
        if(queueId.HasValue)await db.ExecuteAsync("INSERT IGNORE INTO communication_mailbox_contexts(SourceKind,SourceId,ContextType,ContextId,ClientId,CandidateId) SELECT 'Incoming',@Incoming,ContextType,ContextId,ClientId,CandidateId FROM communication_mailbox_contexts WHERE SourceKind='Outgoing' AND SourceId=@Queue",new{Incoming=incomingId,Queue=queueId},tx);
        var conversation=await db.ExecuteScalarAsync<long>("INSERT INTO employee_communication_conversations(ClientId,EmployeeId,MailboxId,Channel,Destination,LastMessagePreview,LastMessageAtUtc,UnreadCount) VALUES(0,NULL,@Mailbox,'Email',@Sender,@Preview,@Received,0) ON DUPLICATE KEY UPDATE Id=LAST_INSERT_ID(Id),LastMessagePreview=IF(LastMessageAtUtc IS NULL OR LastMessageAtUtc<=@Received,VALUES(LastMessagePreview),LastMessagePreview),LastMessageAtUtc=GREATEST(COALESCE(LastMessageAtUtc,@Received),@Received);SELECT LAST_INSERT_ID();",new{Mailbox=thread,Sender=sender,Preview=PreviewText(bodyText),Received=receivedAt},tx);
        var existing=await db.ExecuteScalarAsync<long?>("SELECT message.Id FROM employee_communication_messages message JOIN employee_communication_conversations cv ON cv.Id=message.ConversationId WHERE cv.MailboxId IS NOT NULL AND message.IncomingMailId=@Incoming ORDER BY message.Id LIMIT 1",new{Incoming=incomingId},tx);
        long record;if(existing.HasValue)
        {
            record=existing.Value;
            await db.ExecuteAsync("UPDATE employee_communication_messages SET ConversationId=@Conversation,MessageType=@Type,Body=@Body,FromAddress=@Sender,ToJson=@To,CcJson=@Cc WHERE Id=@Id",new{Conversation=conversation,Id=record,Type=string.IsNullOrWhiteSpace(bodyHtml)?"Text":"Html",Body=string.IsNullOrWhiteSpace(bodyHtml)?bodyText:SanitizeHtml(bodyHtml),Sender=sender,To=envelope.ToJson,Cc=envelope.CcJson},tx);
        }
        else
        {
            record=await db.ExecuteScalarAsync<long>("INSERT INTO employee_communication_messages(ConversationId,IncomingMailId,Direction,MessageType,Subject,Body,Status,ProviderMessageId,IdempotencyKey,CreatedByUserId,FromAddress,ToJson,CcJson,BccJson,ReceivedAtUtc,CreatedAtUtc) VALUES(@Conversation,@Incoming,@Direction,@Type,@Subject,@Body,@Status,@MessageId,@Key,0,@Sender,@To,@Cc,'[]',@Received,@Received);SELECT LAST_INSERT_ID();",new{Conversation=conversation,Incoming=incomingId,envelope.Direction,Status=envelope.Direction=="Outbound"?"Sent":"Received",Type=string.IsNullOrWhiteSpace(bodyHtml)?"Text":"Html",Subject=subject,Body=string.IsNullOrWhiteSpace(bodyHtml)?bodyText:SanitizeHtml(bodyHtml),MessageId=messageId,Key="mailbox-incoming:"+incomingId,Sender=sender,To=envelope.ToJson,Cc=envelope.CcJson,Received=receivedAt},tx);
            if(envelope.Direction=="Inbound")await db.ExecuteAsync("UPDATE employee_communication_conversations SET UnreadCount=UnreadCount+1 WHERE Id=@Id",new{Id=conversation},tx);
        }
        foreach(var attachment in attachmentIds)await db.ExecuteAsync("INSERT IGNORE INTO employee_communication_message_attachments(MessageId,EntityAttachmentId) VALUES(@Message,@Attachment)",new{Message=record,Attachment=attachment},tx);
        if(queueId.HasValue&&envelope.Direction=="Inbound")
        {
            await RecordRecruitmentInboundAsync(db,tx,queueId.Value,messageId,sender,subject,bodyText,receivedAt,incomingId);
            await EnrichBoundIncomingMessagesAsync(db,tx,incomingId,queueId.Value,sender,messageId,bodyHtml,bodyText,envelope);
        }
    }

    public static async Task BackfillHistoricalRecruitmentRepliesAsync(MySqlConnection db)
    {
        if(!await MailTableExistsAsync(db,"notification_incoming_mail")||!await MailTableExistsAsync(db,"communication_mailbox_threads"))return;
        long after=0;
        while(true)
        {
          var rows=(await db.QueryAsync<NotificationIncomingMail>("SELECT incoming.* FROM notification_incoming_mail incoming WHERE incoming.Id>@After AND incoming.QueueId IS NOT NULL AND incoming.Status='Reply received' AND EXISTS(SELECT 1 FROM employee_communication_messages m JOIN employee_communication_conversations cv ON cv.Id=m.ConversationId WHERE m.EmailQueueId=incoming.QueueId AND m.Direction='Outbound' AND (cv.EmployeeId IS NOT NULL OR cv.RosterId IS NOT NULL OR cv.OfferId IS NOT NULL)) ORDER BY incoming.Id LIMIT 100",new{After=after})).ToList();
          if(rows.Count==0)break;
          foreach(var row in rows)
          {
            await using var tx=await db.BeginTransactionAsync();
            await RecordRecruitmentInboundAsync(db,tx,row.QueueId!.Value,row.MessageId,row.Sender,row.Subject,row.BodyText,row.ReceivedAt,row.Id);
            var envelope=new MailboxIncomingEnvelope{ToJson=row.ToJson??"[]",CcJson=row.CcJson??"[]"};
            await EnrichBoundIncomingMessagesAsync(db,tx,row.Id,row.QueueId.Value,row.Sender,row.MessageId,row.BodyHtml??"",row.BodyText,envelope);
            await tx.CommitAsync();
            after=row.Id;
          }
        }
    }

    private static async Task BackfillMailboxIncomingAsync(MySqlConnection db)
    {
        long after=0;
        while(true)
        {
          var incoming=(await db.QueryAsync<NotificationIncomingMail>("SELECT * FROM notification_incoming_mail WHERE Id>@After ORDER BY Id LIMIT 100",new{After=after})).ToList();
          if(incoming.Count==0)break;
          foreach(var row in incoming)
          {
            await using var tx=await db.BeginTransactionAsync();
            var files=(await db.QueryAsync<long>("SELECT EntityAttachmentId FROM notification_incoming_mail_attachments WHERE IncomingMailId=@Id AND EntityAttachmentId IS NOT NULL",new{row.Id},tx)).ToList();
            await RecordMailboxInboundAsync(db,tx,row.Id,row.QueueId,row.Sender,row.Subject,row.BodyHtml??"",row.BodyText,row.MessageId,row.ReceivedAt,files);await tx.CommitAsync();
            after=row.Id;
          }
        }
    }

    private static async Task EnrichBoundIncomingMessagesAsync(MySqlConnection db,MySqlTransaction tx,long incomingId,long queueId,string sender,string messageId,string html,string text,MailboxIncomingEnvelope envelope)
    {
        var messages=(await db.QueryAsync<long>("""
SELECT DISTINCT inbound.Id FROM employee_communication_messages inbound
JOIN employee_communication_conversations cv ON cv.Id=inbound.ConversationId
JOIN employee_communication_messages original ON original.ConversationId=cv.Id AND original.Direction='Outbound' AND original.EmailQueueId=@Queue
JOIN notification_queue q ON q.Id=original.EmailQueueId AND q.ClientId=cv.ClientId
WHERE inbound.Direction='Inbound' AND inbound.FromAddress=@Sender
AND (inbound.IncomingMailId=@Incoming OR (@Message<>'' AND inbound.ProviderMessageId=@Message))
AND (cv.EmployeeId IS NOT NULL OR cv.RosterId IS NOT NULL OR cv.OfferId IS NOT NULL)
""",new{Queue=queueId,Incoming=incomingId,Sender=sender,Message=messageId},tx)).ToList();
        foreach(var message in messages)
        {
            await db.ExecuteAsync("UPDATE employee_communication_messages SET IncomingMailId=@Incoming,MessageType=@Type,Body=@Body,ToJson=@To,CcJson=@Cc WHERE Id=@Id",new{Id=message,Incoming=incomingId,Type=string.IsNullOrWhiteSpace(html)?"Text":"Html",Body=string.IsNullOrWhiteSpace(html)?text:SanitizeHtml(html),To=envelope.ToJson,Cc=envelope.CcJson},tx);
            await db.ExecuteAsync("""
INSERT IGNORE INTO employee_communication_message_attachments(MessageId,EntityAttachmentId)
SELECT @Message,part.EntityAttachmentId FROM notification_incoming_mail_attachments part
JOIN notification_incoming_mail mail ON mail.Id=part.IncomingMailId AND mail.QueueId=@Queue
JOIN employee_communication_messages m ON m.Id=@Message
JOIN employee_communication_conversations cv ON cv.Id=m.ConversationId
JOIN entity_attachments a ON a.id=part.EntityAttachmentId AND a.client_id=cv.ClientId AND a.is_deleted=FALSE
WHERE part.IncomingMailId=@Incoming AND part.EntityAttachmentId IS NOT NULL AND part.Status='Saved'
""",new{Message=message,Queue=queueId,Incoming=incomingId},tx);
        }
    }
    private sealed class MailboxIncomingEnvelope{public string ToJson{get;set;}="[]";public string CcJson{get;set;}="[]";public string ReferencesJson{get;set;}="[]";public string InReplyTo{get;set;}="";public string Direction{get;set;}="Inbound";}
}
