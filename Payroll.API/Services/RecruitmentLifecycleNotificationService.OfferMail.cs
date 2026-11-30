using System.Net;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public sealed partial class RecruitmentLifecycleNotificationService
{
    public async Task MigrateNativeOfferMailHistoryAsync()
    {
        await using var db = Db();
        await db.OpenAsync();
        if (!await CommunicationRepository.MailTableExistsAsync(db, "recruitment_offers")
            || !await CommunicationRepository.MailTableExistsAsync(db, "recruitment_lifecycle_notification_deliveries")) return;
        await CommunicationRepository.EnsureRecruitmentMailSchemaAsync(db);
        var offers = (await db.QueryAsync<NativeHistoryOffer>("SELECT Id,ClientId FROM recruitment_offers ORDER BY Id")).ToList();
        foreach (var offer in offers) await BackfillNativeOfferMailHistoryAsync(db, offer.Id, offer.ClientId);
    }

    // These adapters are reached only after the API verifies the exact native offer
    // through GetOffersAsync, including its client and pipeline-stage permissions.
    public async Task<EmployeeCommunicationConversation?> GetOfferConversationAsync(long offerId, int clientId)
    {
        await using var db = Db();
        await db.OpenAsync();
        await CommunicationRepository.EnsureRecruitmentMailSchemaAsync(db);
        await BackfillNativeOfferMailHistoryAsync(db, offerId, clientId);
        return await CommunicationRepository.ReadRecruitmentConversationAsync(db, clientId, null, offerId);
    }

    public async Task<EmployeeCommunicationConversation> ReplyOfferConversationAsync(long offerId, int clientId,
        CommunicationConversationReplyRequest request, AuthUser actor)
    {
        await using var db = Db();
        await db.OpenAsync();
        var recipient = await db.QuerySingleOrDefaultAsync<OfferMailRecipient>(@"SELECT applicationRow.CandidateId,candidate.Email
FROM recruitment_offers offerRow
JOIN recruitment_candidate_applications applicationRow ON applicationRow.Id=offerRow.ApplicationId
JOIN recruitment_candidates candidate ON candidate.Id=applicationRow.CandidateId
WHERE offerRow.Id=@OfferId AND applicationRow.ClientId=@ClientId", new { OfferId = offerId, ClientId = clientId });
        if (recipient is null) throw new InvalidOperationException("The offer was not found in your permitted client scope.");
        return await CommunicationRepository.ReplyRecruitmentConversationAsync(db, clientId, recipient.CandidateId, null,
            offerId, recipient.Email, request, actor.Id, configuration.GetValue<bool>("OutboundDelivery:Suppressed"));
    }

    // Validate ownership before changing an offer's status. Recheck under the queue transaction
    // because another tab may consume the attachment draft while approval/release runs.
    public async Task ValidateOfferComposeAsync(long offerId, int clientId, AuthUser actor, RecruitmentOfferMailCompose compose)
    {
        var normalized = CommunicationRepository.NormalizeOfferCompose(compose);
        await using var db = Db();
        await db.OpenAsync();
        await EnsureSchemaAsync(db);
        if (await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_lifecycle_notification_deliveries delivery
JOIN recruitment_offers offerRow ON offerRow.Id=@OfferId
JOIN recruitment_candidate_applications applicationRow ON applicationRow.Id=offerRow.ApplicationId AND applicationRow.ClientId=@ClientId
JOIN recruitment_candidates candidate ON candidate.Id=applicationRow.CandidateId
WHERE delivery.EventKey=CONCAT('OFFER_PENDING_CANDIDATE:',offerRow.Id,':CANDIDATE') AND delivery.RecipientEmail=candidate.Email",
            new { OfferId = offerId, ClientId = clientId }) > 0) return;
        var recipient = await db.QuerySingleOrDefaultAsync<OfferMailRecipient>(@"SELECT applicationRow.CandidateId,candidate.Email
FROM recruitment_offers offerRow
JOIN recruitment_candidate_applications applicationRow ON applicationRow.Id=offerRow.ApplicationId
JOIN recruitment_candidates candidate ON candidate.Id=applicationRow.CandidateId
JOIN entity_attachments attachment ON attachment.public_id=CAST(offerRow.OfferLetterAttachmentPublicId AS CHAR(36))
 AND attachment.client_id=applicationRow.ClientId AND attachment.entity_type='CANDIDATE' AND attachment.entity_id=candidate.Id
 AND attachment.is_current=TRUE AND attachment.is_deleted=FALSE
JOIN attachment_attributes attributeRow ON attributeRow.id=attachment.attachment_attribute_id AND attributeRow.attribute_code='OFFER_LETTER'
WHERE offerRow.Id=@OfferId AND applicationRow.ClientId=@ClientId", new { OfferId = offerId, ClientId = clientId });
        if (recipient is null) throw new InvalidOperationException("Generate or link the current offer-letter attachment before releasing this offer.");
        if (!ValidEmail(recipient.Email)) throw new InvalidOperationException("Add a valid email address to this candidate before releasing the offer.");
        if (configuration.GetValue<bool>("OutboundDelivery:Suppressed"))
            throw new InvalidOperationException("Outbound delivery is suppressed for this application instance.");
        if (await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM notification_smtp_settings
WHERE Id=1 AND IsEnabled=TRUE AND DeliveryPaused=FALSE AND Host<>'' AND FromEmail<>''") == 0)
            throw new InvalidOperationException("Email delivery is not configured or is currently paused.");
        await CommunicationRepository.EnsureRecruitmentMailSchemaAsync(db);
        await using var tx = await db.BeginTransactionAsync();
        _ = await CommunicationRepository.ResolveOfferDraftAttachmentsAsync(db, tx, normalized.DraftId, clientId, actor.Id);
        await tx.RollbackAsync();
    }

    internal static string EnsureOfferReviewLink(string body, string portalUrl)
    {
        if (string.IsNullOrWhiteSpace(portalUrl)) return body;
        var encoded = WebUtility.HtmlEncode(portalUrl);
        if (new[] { encoded, portalUrl }.Any(url => body.Contains($"href=\"{url}\"", StringComparison.OrdinalIgnoreCase)
            || body.Contains($"href='{url}'", StringComparison.OrdinalIgnoreCase))) return body;
        return body + $"<p><a href=\"{encoded}\">Review and respond to your offer</a></p>";
    }

    private static async Task BackfillNativeOfferMailHistoryAsync(MySqlConnection db, long offerId, int clientId)
    {
        // Import only durable candidate-delivery receipts. Internal stakeholder mail must
        // remain outside the candidate conversation; no queue or replacement PDF is created.
        if (!await CommunicationRepository.MailTableExistsAsync(db, "recruitment_lifecycle_notification_deliveries")) return;
        var rows = (await db.QueryAsync<NativeHistoryQueue>(@"SELECT q.*,applicationRow.CandidateId,
JSON_UNQUOTE(JSON_EXTRACT(q.ToJson,'$[0]')) Recipient
FROM notification_queue q
JOIN recruitment_offers offerRow ON offerRow.Id=@OfferId AND q.ResourceId=CAST(offerRow.Id AS CHAR)
JOIN recruitment_candidate_applications applicationRow ON applicationRow.Id=offerRow.ApplicationId
WHERE applicationRow.ClientId=@ClientId AND q.ClientId=@ClientId
AND q.EventCode='RECRUITMENT_OFFER_MILESTONE' AND q.ResourceType='RecruitmentOffer'
AND JSON_LENGTH(q.ToJson)=1
AND EXISTS(SELECT 1 FROM recruitment_lifecycle_notification_deliveries delivery
 WHERE delivery.EventKey LIKE CONCAT('OFFER_%:',offerRow.Id,':CANDIDATE')
 AND delivery.RecipientEmail=JSON_UNQUOTE(JSON_EXTRACT(q.ToJson,'$[0]')))
AND NOT EXISTS(SELECT 1 FROM employee_communication_messages messageRow WHERE messageRow.EmailQueueId=q.Id)
ORDER BY q.Id", new { OfferId = offerId, ClientId = clientId })).ToList();
        foreach (var row in rows)
        {
            await using var tx = await db.BeginTransactionAsync();
            var attachments = (await db.QueryAsync<long>("SELECT EntityAttachmentId FROM notification_queue_attachments WHERE QueueId=@Id ORDER BY EntityAttachmentId",
                new { row.Id }, tx)).ToList();
            var conversation = await CommunicationRepository.RecordRecruitmentMailAsync(db, tx, clientId, row.CandidateId,
                null, offerId, row.Id, row.Recipient, row.Subject, row.BodyHtml, 0,
                new() { Cc = CommunicationRepository.MailAddressJson(row.CcJson), Bcc = CommunicationRepository.MailAddressJson(row.BccJson) }, attachments);
            await db.ExecuteAsync(@"UPDATE employee_communication_messages SET Status=@Status,CreatedAtUtc=@CreatedAt,
SentAtUtc=@SentAt,RetryCount=@RetryCount,ErrorMessage=@ErrorMessage,FromAddress=NULL WHERE EmailQueueId=@Id AND ConversationId=@Conversation;
UPDATE employee_communication_conversations SET LastMessageAtUtc=(SELECT MAX(CreatedAtUtc) FROM employee_communication_messages WHERE ConversationId=@Conversation)
WHERE Id=@Conversation", new { Status = row.Status is "Sent" or "Failed" or "Cancelled" ? row.Status : "Queued",
                row.CreatedAt, row.SentAt, row.RetryCount, row.ErrorMessage, row.Id, Conversation = conversation }, tx);
            await tx.CommitAsync();
        }
    }

    private async Task QueueReleasedOfferAsync(MySqlConnection db, OfferContext context, string eventKey,
        string email, string subject, string body, AuthUser actor, RecruitmentOfferMailCompose supplied)
    {
        await EnsureSchemaAsync(db);
        await CommunicationRepository.EnsureRecruitmentMailSchemaAsync(db);
        var compose = CommunicationRepository.OfferComposeForRecipient(supplied, email);
        try
        {
            var result = await notifications.QueueDirectWithHeadersAsync(email, subject, body, new NotificationEvent
            {
                EventCode = "RECRUITMENT_OFFER_MILESTONE", ResourceType = "RecruitmentOffer",
                ResourceId = context.Id.ToString(), ClientId = context.ClientId,
                ActorUserId = actor.Id, ActorName = actor.DisplayName, ActorEmail = actor.Email
            }, compose.Cc, compose.Bcc, onQueued: async (queueDb, tx, queueId) =>
            {
                var reserved = await queueDb.ExecuteAsync(@"INSERT IGNORE INTO recruitment_lifecycle_notification_deliveries
(EventKey,RecipientEmail,Status) VALUES(@EventKey,@Email,'Reserved')", new { EventKey = eventKey, Email = email }, tx);
                if (reserved == 0) throw new OfferMailAlreadyQueuedException();
                var letterId = await queueDb.ExecuteScalarAsync<long?>(@"SELECT attachment.id FROM entity_attachments attachment
JOIN attachment_attributes attributeRow ON attributeRow.id=attachment.attachment_attribute_id
WHERE attachment.public_id=@PublicId AND attachment.client_id=@ClientId
AND attachment.entity_type='CANDIDATE' AND attachment.entity_id=@CandidateId
AND attachment.is_current=TRUE AND attachment.is_deleted=FALSE AND attributeRow.attribute_code='OFFER_LETTER'
LIMIT 1 FOR UPDATE", new { PublicId = context.OfferLetterAttachmentPublicId?.ToString(), context.ClientId, context.CandidateId }, tx);
                if (letterId is null) throw new InvalidOperationException("The current offer-letter attachment is unavailable. Generate or link the offer letter and retry.");
                var attachments = await CommunicationRepository.ResolveOfferDraftAttachmentsAsync(queueDb, tx,
                    compose.DraftId, context.ClientId, actor.Id);
                attachments.Insert(0, letterId.Value);
                foreach (var attachmentId in attachments.Distinct())
                    await queueDb.ExecuteAsync("INSERT INTO notification_queue_attachments(QueueId,EntityAttachmentId) VALUES(@QueueId,@AttachmentId)",
                        new { QueueId = queueId, AttachmentId = attachmentId }, tx);
                await CommunicationRepository.RecordRecruitmentMailAsync(queueDb, tx, context.ClientId, context.CandidateId,
                    null, context.Id, queueId, email, subject, body, actor.Id, compose, attachments);
                await CommunicationRepository.ConsumeOfferDraftAsync(queueDb, tx, compose.DraftId, context.ClientId, actor.Id);
                await queueDb.ExecuteAsync(@"UPDATE recruitment_lifecycle_notification_deliveries
SET Status='Queued',QueuedAtUtc=UTC_TIMESTAMP(6),ErrorMessage='' WHERE EventKey=@EventKey AND RecipientEmail=@Email",
                    new { EventKey = eventKey, Email = email }, tx);
            });
            if (!result.QueueId.HasValue) throw new InvalidOperationException(result.Error);
        }
        catch (OfferMailAlreadyQueuedException)
        {
            // The queue and conversation were committed by the other request. Its delivery wins.
        }
    }

    private sealed class OfferMailAlreadyQueuedException : Exception { }
    private sealed class OfferMailRecipient
    {
        public long CandidateId { get; set; }
        public string Email { get; set; } = "";
    }
    private sealed class NativeHistoryQueue : NotificationQueueItem
    {
        public long CandidateId { get; set; }
        public string Recipient { get; set; } = "";
    }
    private sealed class NativeHistoryOffer
    {
        public long Id { get; set; }
        public int ClientId { get; set; }
    }
}
