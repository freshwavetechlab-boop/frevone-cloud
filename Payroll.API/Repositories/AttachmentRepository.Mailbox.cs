using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class AttachmentRepository
{
    internal const string IncomingMailEntity = "COMMUNICATION_INCOMING_MAIL";

    private static async Task<bool> IsFrozenMailboxAttachmentAsync(MySqlConnection db, long attachmentId, long? queueId = null, MySqlTransaction? transaction = null)
    {
        if (!await CommunicationRepository.MailTableExistsAsync(db, "communication_mailbox_draft_files", transaction)) return false;
        return await db.ExecuteScalarAsync<bool>("""
SELECT EXISTS(SELECT 1 FROM entity_attachments a
JOIN notification_queue_attachments qa ON qa.EntityAttachmentId=a.id
JOIN notification_queue q ON q.Id=qa.QueueId AND q.ResourceType='CommunicationMailboxDraft'
JOIN communication_mailbox_drafts d ON d.SentQueueId=q.Id AND q.ResourceId=CAST(d.Id AS CHAR)
JOIN employee_communication_messages m ON m.EmailQueueId=q.Id AND m.Direction='Outbound'
JOIN employee_communication_conversations cv ON cv.Id=m.ConversationId
JOIN employee_communication_message_attachments ma ON ma.MessageId=m.Id AND ma.EntityAttachmentId=a.id
WHERE a.id=@Attachment AND a.is_deleted=FALSE AND (@Queue IS NULL OR q.Id=@Queue)
AND ((d.ClientId=0 AND d.ContextType IS NULL AND cv.ClientId=0 AND cv.MailboxId IS NOT NULL)
 OR (d.ClientId=cv.ClientId AND ((d.ContextType='Roster' AND cv.RosterId=d.ContextId) OR (d.ContextType='Offer' AND cv.OfferId=d.ContextId))))
AND ((a.entity_type='EMPLOYEE_COMMUNICATION_DRAFT' AND a.entity_id=d.Id AND a.client_id=d.ClientId)
 OR EXISTS(SELECT 1 FROM communication_mailbox_draft_files snapshot WHERE snapshot.DraftId=d.Id AND snapshot.ContentKey=CONCAT('entity:',a.id)
 AND ((snapshot.SourceKind='Incoming' AND EXISTS(SELECT 1 FROM notification_incoming_mail_attachments source WHERE source.IncomingMailId=snapshot.SourceId AND source.EntityAttachmentId=a.id AND source.Status='Saved'))
 OR (snapshot.SourceKind='Outgoing' AND EXISTS(SELECT 1 FROM notification_queue_attachments source WHERE source.QueueId=snapshot.SourceId AND source.EntityAttachmentId=a.id)))))
)
""", new { Attachment = attachmentId, Queue = queueId }, transaction);
    }

    // The mailbox repository must authorize the exact message before calling this.
    // Membership is checked again here; no attachment ID alone grants system access.
    public async Task<(EntityAttachment? Attachment, AttachmentFileHandle? Handle)> OpenMailboxAttachmentAsync(
        long attachmentId, string source, long sourceId, CancellationToken token)
    {
        await using var db = Connection(); await db.OpenAsync(token);
        var belongs = source.Equals("Incoming", StringComparison.OrdinalIgnoreCase)
            ? await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM notification_incoming_mail_attachments WHERE IncomingMailId=@Source AND EntityAttachmentId=@Attachment AND Status='Saved')", new { Source = sourceId, Attachment = attachmentId })
            : source.Equals("Sent", StringComparison.OrdinalIgnoreCase) || source.Equals("Outgoing", StringComparison.OrdinalIgnoreCase) || source.Equals("Queue", StringComparison.OrdinalIgnoreCase)
                ? await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM notification_queue_attachments WHERE QueueId=@Source AND EntityAttachmentId=@Attachment)", new { Source = sourceId, Attachment = attachmentId })
                : false;
        if (!belongs) return (null, null);
        var attachment = await GetAttachmentByIdAsync(attachmentId);
        if (attachment is null || attachment.IsDeleted) return (null, null);
        var server = await GetStorageServerAsync(attachment.StorageServerId, true);
        if (server is null || !server.IsActive || !server.IsReadEnabled) return (null, null);
        return (attachment, await storageService.OpenReadAsync(server, attachment.StorageKey, token));
    }

    private async Task<bool?> MailboxDraftAccessAsync(AuthUser user, long draftId, bool forWrite)
    {
        await using var db = Connection(); await db.OpenAsync();
        if (!await CommunicationRepository.MailTableExistsAsync(db, "communication_mailbox_drafts")) return null;
        if (!await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM communication_mailbox_drafts WHERE Id=@Id)", new { Id = draftId })) return null;
        return await CommunicationRepository.CanAccessMailboxDraftAsync(db, user, draftId, forWrite);
    }

    private async Task<bool> CanReadIncomingMailAttachmentAsync(AuthUser user, long incomingId, int storedClientId, long? attachmentId = null)
    {
        if (NotificationRepository.CanReadCompanyMailbox(user)) return true;
        if (storedClientId <= 0 || user.Id <= 0 || !user.IsActive || user.MustChangePassword
            || user.ClientId.HasValue && user.ClientId != storedClientId || !SelectedClientAccess.Allows(user, storedClientId)) return false;
        await using var db = Connection(); await db.OpenAsync();
        if (!await CommunicationRepository.MailTableExistsAsync(db, "employee_communication_messages")) return false;
        if (attachmentId.HasValue && HasAnyPermission(user, "employee.communication.view")
            && await db.ExecuteScalarAsync<bool>("""
SELECT EXISTS(SELECT 1 FROM notification_incoming_mail_attachments part
JOIN entity_attachments a ON a.id=part.EntityAttachmentId AND a.entity_type='COMMUNICATION_INCOMING_MAIL'
 AND a.entity_id=part.IncomingMailId AND a.client_id=@Client AND a.is_deleted=FALSE
JOIN employee_communication_message_attachments ma ON ma.EntityAttachmentId=a.id
JOIN employee_communication_messages m ON m.Id=ma.MessageId AND m.Direction='Inbound' AND m.IncomingMailId=part.IncomingMailId
JOIN employee_communication_conversations cv ON cv.Id=m.ConversationId AND cv.ClientId=a.client_id AND cv.EmployeeId IS NOT NULL
JOIN employees employeeRow ON employeeRow.Id=cv.EmployeeId AND employeeRow.ClientId=cv.ClientId
WHERE part.IncomingMailId=@Incoming AND part.EntityAttachmentId=@Attachment AND part.Status='Saved')
""", new { Incoming = incomingId, Client = storedClientId, Attachment = attachmentId })) return true;
        if (!CanUseRecruitmentMailDraft(user, storedClientId)) return false;
        var contexts = await db.QueryAsync<RecruitmentDraftContext>("""
SELECT DISTINCT cv.RosterId,cv.OfferId FROM notification_incoming_mail_attachments part
JOIN entity_attachments a ON a.id=part.EntityAttachmentId AND a.entity_type='COMMUNICATION_INCOMING_MAIL' AND a.entity_id=part.IncomingMailId
JOIN employee_communication_message_attachments ma ON ma.EntityAttachmentId=a.id
JOIN employee_communication_messages m ON m.Id=ma.MessageId AND m.Direction='Inbound'
JOIN employee_communication_conversations cv ON cv.Id=m.ConversationId AND cv.EmployeeId IS NULL AND cv.ClientId=a.client_id
WHERE part.IncomingMailId=@Id AND part.Status='Saved' AND a.client_id=@Client
AND (cv.RosterId IS NOT NULL OR cv.OfferId IS NOT NULL)
""", new { Id = incomingId, Client = storedClientId });
        return await CanReadRecruitmentMailContextsAsync(db, user, storedClientId, contexts);
    }

    // Trusted IMAP ingestion only: global validation, inspection, storage, audit and
    // immutable part identity are reused; no public upload grant or fake employee is made.
    internal async Task<long> StoreIncomingMailFileAsync(long incomingId, int clientId, string partKey, IFormFile file, CancellationToken token)
    {
        await using var db = Connection(); await db.OpenAsync(token);
        var field = await db.QueryFirstOrDefaultAsync<AttachmentFieldConfiguration>(ConfigurationSelect + """

WHERE f.client_id=0 AND a.client_id=0 AND f.module_code='EMPLOYEE' AND f.form_code='EMPLOYEE_COMMUNICATION'
AND f.field_key='MESSAGE_ATTACHMENTS' AND f.is_active=TRUE AND a.is_active=TRUE
AND (f.effective_from_utc IS NULL OR f.effective_from_utc<=UTC_TIMESTAMP(6))
AND (f.effective_until_utc IS NULL OR f.effective_until_utc>=UTC_TIMESTAMP(6)) ORDER BY f.id LIMIT 1
""");
        if (field is null) throw new InvalidOperationException("Configure the active global Message attachments field and retry importing this file.");
        var metadata = new AttachmentUploadMetadata { EntityType = IncomingMailEntity, EntityId = incomingId, FieldConfigurationId = field.Id };
        var error = ValidateMetadata(field, metadata, file);
        if (error is not null) throw new IncomingMailFileRejectedException(error);
        var extension = Path.GetExtension(file.FileName).TrimStart('.').ToLowerInvariant();
        if (!ReadJsonList(field.AllowedExtensionsJson).Contains(extension, StringComparer.OrdinalIgnoreCase))
            throw new IncomingMailFileRejectedException($"File type .{extension} is not permitted by the global Message attachments configuration.");
        var inspection = await InspectFileAsync(file, token);
        if (!inspection.Ok) throw new IncomingMailFileRejectedException(inspection.Error);
        var mimeTypes = ReadJsonList(field.AllowedMimeTypesJson);
        if (mimeTypes.Count > 0 && !mimeTypes.Contains(inspection.DetectedMimeType, StringComparer.OrdinalIgnoreCase))
            throw new IncomingMailFileRejectedException("The detected file type is not permitted by the global Message attachments configuration.");
        await using var tx = await db.BeginTransactionAsync(token);
        var owner = await db.ExecuteScalarAsync<long?>("SELECT Id FROM notification_incoming_mail WHERE Id=@Id AND COALESCE(ClientId,0)=@Client FOR UPDATE", new { Id = incomingId, Client = clientId }, tx);
        if (!owner.HasValue) throw new InvalidOperationException("The incoming message context changed. Refresh before retrying the file.");
        var previous = await db.QuerySingleOrDefaultAsync<IncomingStoredFile>("SELECT id Id,sha256_hash Hash FROM entity_attachments WHERE entity_type=@Entity AND entity_id=@Id AND client_id=@Client AND document_number=@Part AND is_deleted=FALSE LIMIT 1", new { Entity = IncomingMailEntity, Id = incomingId, Client = clientId, Part = partKey }, tx);
        if (previous is not null)
        {
            if (!previous.Hash.Equals(inspection.Sha256Hash, StringComparison.OrdinalIgnoreCase))
                throw new IncomingMailFileRejectedException("The source MIME part changed. Its previously imported file was preserved.");
            return previous.Id;
        }
        var totals = await db.QuerySingleAsync<IncomingFileTotals>("SELECT COUNT(*) Count,COALESCE(SUM(file_size_bytes),0) Bytes FROM entity_attachments WHERE entity_type=@Entity AND entity_id=@Id AND client_id=@Client AND is_deleted=FALSE", new { Entity = IncomingMailEntity, Id = incomingId, Client = clientId }, tx);
        if (totals.Count >= Math.Min(IncomingMailContent.MaximumFiles, field.MaximumFileCount)
            || totals.Bytes + file.Length > Math.Min(IncomingMailContent.MaximumTotalFileBytes, field.MaximumTotalSizeBytes ?? IncomingMailContent.MaximumTotalFileBytes))
            throw new IncomingMailFileRejectedException("The incoming message exceeds the configured attachment count or combined size limit.");
        var publicId = Guid.NewGuid();
        var storedName = $"{publicId:N}.{extension}";
        var key = BuildStorageKey(clientId, IncomingMailEntity, incomingId, field.AttributeCode, storedName);
        var written = await WriteWithFailoverAsync(file, key, token);
        if (written.Server is null) throw new InvalidOperationException(written.Error ?? "Attachment storage is unavailable. Retry this incoming file.");
        try
        {
            var id = await db.ExecuteScalarAsync<long>("""
INSERT INTO entity_attachments(public_id,client_id,attachment_attribute_id,field_configuration_id,storage_server_id,entity_type,entity_id,
original_file_name,stored_file_name,storage_key,file_extension,declared_mime_type,detected_mime_type,file_size_bytes,sha256_hash,
version_number,document_number,verification_status,uploaded_by_user_id)
VALUES(@PublicId,@Client,@Attribute,@Field,@Storage,@Entity,@Incoming,@Original,@Stored,@Key,@Extension,@Declared,@Detected,@Size,@Hash,
1,@Part,@Verification,0);SELECT LAST_INSERT_ID();
""", new { PublicId = publicId.ToString(), Client = clientId, Attribute = field.AttachmentAttributeId, Field = field.Id,
                Storage = written.Server.Id, Entity = IncomingMailEntity, Incoming = incomingId,
                Original = SafeDisplayFileName(file.FileName), Stored = storedName, Key = written.StorageKey, Extension = extension,
                Declared = file.ContentType ?? "", Detected = inspection.DetectedMimeType, Size = file.Length, Hash = inspection.Sha256Hash,
                Part = partKey, Verification = field.RequiresVerification ? "Pending" : "NotRequired" }, tx);
            await WriteAuditAsync(db, tx, id, clientId, IncomingMailEntity, incomingId, "INCOMING_MAIL_IMPORT", null, true, "", "", "IMAP",
                new { publicId, Part = partKey, file.Length });
            await tx.CommitAsync(token);
            return id;
        }
        catch
        {
            try { await storageService.DeleteAsync(written.Server, written.StorageKey, CancellationToken.None); }
            catch { logger.LogWarning("A staged incoming-mail file could not be removed after a failed import."); }
            throw;
        }
    }

    private sealed class IncomingStoredFile { public long Id { get; set; } public string Hash { get; set; } = ""; }
    private sealed class IncomingFileTotals { public int Count { get; set; } public long Bytes { get; set; } }
}
