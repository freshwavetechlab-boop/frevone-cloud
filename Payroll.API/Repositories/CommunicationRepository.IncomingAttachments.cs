using Dapper;
using MySqlConnector;

namespace Payroll.API.Repositories;

public sealed partial class CommunicationRepository
{
    public static async Task RecordIncomingRecruitmentAttachmentsAsync(MySqlConnection db, MySqlTransaction tx,
        long queueId, long incomingId, string incomingMessageId, string html, string text, string toJson, string ccJson,
        IReadOnlyList<long> attachmentIds)
    {
        if (!await MailTableExistsAsync(db, "recruitment_offer_mail_drafts", tx)) return;
        var messageIds = (await db.QueryAsync<long>("""
SELECT inbound.Id FROM employee_communication_messages inbound
JOIN employee_communication_conversations cv ON cv.Id=inbound.ConversationId AND cv.EmployeeId IS NULL
JOIN employee_communication_messages original ON original.ConversationId=cv.Id AND original.Direction='Outbound' AND original.EmailQueueId=@Queue
WHERE inbound.Direction='Inbound' AND (inbound.IncomingMailId=@Incoming OR (inbound.IncomingMailId IS NULL AND BINARY inbound.ProviderMessageId=BINARY @Message AND @Message<>''))
AND (cv.RosterId IS NOT NULL OR cv.OfferId IS NOT NULL)
""", new { Queue = queueId, Incoming = incomingId, Message = incomingMessageId }, tx)).Distinct().ToArray();
        foreach (var messageId in messageIds)
        {
            await db.ExecuteAsync("UPDATE employee_communication_messages SET IncomingMailId=@Incoming,MessageType=@Type,Body=@Body,ToJson=@To,CcJson=@Cc WHERE Id=@Id",
                new { Id = messageId, Incoming = incomingId, Type = string.IsNullOrWhiteSpace(html) ? "Text" : "Html", Body = string.IsNullOrWhiteSpace(html) ? text : html, To = toJson, Cc = ccJson }, tx);
            foreach (var attachmentId in attachmentIds.Distinct())
                await db.ExecuteAsync("""
INSERT IGNORE INTO employee_communication_message_attachments(MessageId,EntityAttachmentId)
SELECT @Message,part.EntityAttachmentId FROM notification_incoming_mail_attachments part
JOIN notification_incoming_mail mail ON mail.Id=part.IncomingMailId AND mail.QueueId=@Queue
JOIN employee_communication_messages m ON m.Id=@Message
JOIN employee_communication_conversations cv ON cv.Id=m.ConversationId AND cv.ClientId=mail.ClientId
WHERE part.IncomingMailId=@Incoming AND part.EntityAttachmentId=@Attachment AND part.Status='Saved'
""", new { Message = messageId, Queue = queueId, Incoming = incomingId, Attachment = attachmentId }, tx);
        }
    }
}
