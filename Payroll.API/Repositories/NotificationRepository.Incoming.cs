using System.Text;
using System.Text.Json;
using Dapper;
using MailKit;
using MailKit.Search;
using MimeKit;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class NotificationRepository
{
    public static bool CanReadCompanyMailbox(AuthUser user) => CommunicationRepository.CanUseGlobalMailbox(user);

    private static async Task EnsureIncomingContentSchemaAsync(MySqlConnection db)
    {
        foreach (var (name, definition) in new[] {
            ("FromName", "VARCHAR(320) NOT NULL DEFAULT ''"), ("BodyHtml", "MEDIUMTEXT NULL"),
            ("Direction", "VARCHAR(16) NOT NULL DEFAULT 'Inbound'"), ("FolderName", "VARCHAR(180) NOT NULL DEFAULT 'INBOX'"),
            ("ToJson", "JSON NULL"), ("CcJson", "JSON NULL"), ("BccJson", "JSON NULL"), ("ReferencesJson", "JSON NULL"),
            ("InReplyTo", "TEXT NULL"), ("UidValidity", "BIGINT UNSIGNED NOT NULL DEFAULT 0"),
            ("ImapUid", "BIGINT UNSIGNED NOT NULL DEFAULT 0"), ("BodyStatus", "VARCHAR(30) NOT NULL DEFAULT 'Legacy'"),
            ("AttachmentStatus", "VARCHAR(30) NOT NULL DEFAULT 'Legacy'"), ("AttachmentError", "VARCHAR(1000) NOT NULL DEFAULT ''"),
            ("ExpectedAttachmentCount", "INT NOT NULL DEFAULT 0"), ("ImportAttempts", "INT NOT NULL DEFAULT 0") })
            await EnsureColumnAsync(db, "notification_incoming_mail", name, definition);
        await db.ExecuteAsync("""
CREATE TABLE IF NOT EXISTS notification_incoming_mail_attachments(
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,IncomingMailId BIGINT NOT NULL,PartKey VARCHAR(80) NOT NULL,
 EntityAttachmentId BIGINT NULL,FileName VARCHAR(180) NOT NULL,MimeType VARCHAR(200) NOT NULL,
 SizeBytes BIGINT NOT NULL DEFAULT 0,ContentId VARCHAR(300) NOT NULL DEFAULT '',
 Status VARCHAR(30) NOT NULL DEFAULT 'Pending',Error VARCHAR(1000) NOT NULL DEFAULT '',
 UpdatedAtUtc DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
 UNIQUE KEY UX_IncomingAttachment_Part(IncomingMailId,PartKey),INDEX IX_IncomingAttachment_Entity(EntityAttachmentId));
CREATE TABLE IF NOT EXISTS notification_imap_folder_cursors(
 MailboxKey CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,FolderName VARCHAR(180) NOT NULL,
 UidValidity BIGINT UNSIGNED NOT NULL DEFAULT 0,LastUid BIGINT UNSIGNED NOT NULL DEFAULT 0,
 LastSyncAt DATETIME NULL,LastError VARCHAR(500) NOT NULL DEFAULT '');
""");
        await EnsureColumnAsync(db, "notification_imap_folder_cursors", "BackfillBeforeUid", "BIGINT UNSIGNED NOT NULL DEFAULT 0");
        await EnsureColumnAsync(db, "notification_imap_folder_cursors", "BackfillAfterUid", "BIGINT UNSIGNED NOT NULL DEFAULT 0");
        await EnsureColumnAsync(db, "notification_imap_folder_cursors", "BootstrapComplete", "BOOLEAN NOT NULL DEFAULT FALSE");
        await db.ExecuteAsync("UPDATE notification_incoming_mail SET AttachmentError='Attachments for this older email were not imported. Retry to retrieve them from the configured IMAP folder.' WHERE AttachmentStatus='Legacy' AND AttachmentError=''");
    }

    public async Task<List<NotificationIncomingMail>> ListIncomingMailAsync(AuthUser user)
    {
        if (!CanReadCompanyMailbox(user)) throw new UnauthorizedAccessException();
        await using var db = Db(); await db.OpenAsync();
        return (await db.QueryAsync<NotificationIncomingMail>("SELECT Id,MessageId,Sender,FromName,Direction,FolderName,Subject,ReceivedAt,ProcessedAt,QueueId,ClientId,Status,BodyStatus,AttachmentStatus,AttachmentError,ExpectedAttachmentCount FROM notification_incoming_mail ORDER BY ReceivedAt DESC,Id DESC LIMIT 200")).ToList();
    }

    public async Task<NotificationIncomingMail?> GetIncomingMailAsync(long id, AuthUser user)
    {
        if (!CanReadCompanyMailbox(user)) throw new UnauthorizedAccessException();
        await using var db = Db(); await db.OpenAsync();
        var mail = await db.QuerySingleOrDefaultAsync<NotificationIncomingMail>("SELECT * FROM notification_incoming_mail WHERE Id=@Id", new { Id = id });
        if (mail is null) return null;
        mail.BodyHtml = IncomingMailContent.SafeHtml(mail.BodyHtml);
        mail.Attachments = await ReadIncomingAttachmentsAsync(db, id);
        return mail;
    }

    internal static async Task<List<NotificationIncomingAttachment>> ReadIncomingAttachmentsAsync(MySqlConnection db, long incomingId) =>
        (await db.QueryAsync<NotificationIncomingAttachment>("""
SELECT part.*,a.public_id PublicId FROM notification_incoming_mail_attachments part
LEFT JOIN entity_attachments a ON a.id=part.EntityAttachmentId AND a.is_deleted=FALSE
WHERE part.IncomingMailId=@Id ORDER BY part.Id
""", new { Id = incomingId })).ToList();

    public async Task<NotificationIncomingMail> RetryIncomingMailFilesAsync(long id, AuthUser user, CancellationToken token)
    {
        if (!CanReadCompanyMailbox(user)) throw new UnauthorizedAccessException();
        return await RetryIncomingMailFilesTrustedAsync(id, null, token);
    }

    // Called by the mailbox adapter only after it authorizes the exact incoming
    // message using its authenticated module scope. Scope is never request-bound.
    internal async Task<NotificationIncomingMail> RetryIncomingMailFilesTrustedAsync(long id, CommunicationMailboxScope? scope, CancellationToken token)
    {
        await using var db = Db(); await db.OpenAsync(token);
        var mail = await db.QuerySingleOrDefaultAsync<IncomingSource>("SELECT * FROM notification_incoming_mail WHERE Id=@Id", new { Id = id })
            ?? throw new InvalidOperationException("The incoming message was not found.");
        if (scope?.Type == "Employee")
        {
            var (incoming, _) = CommunicationRepository.MailboxScopeFilters(scope);
            if (!await db.ExecuteScalarAsync<bool>($"SELECT EXISTS(SELECT 1 FROM notification_incoming_mail i WHERE i.Id=@Id {incoming})",
                new { Id = id, ScopeClient = scope.ClientId, ScopeId = scope.Id })) throw new UnauthorizedAccessException();
        }
        else if (scope is not null && (mail.ClientId != scope.ClientId || !await db.ExecuteScalarAsync<bool>("""
SELECT EXISTS(SELECT 1 FROM employee_communication_messages m
JOIN employee_communication_conversations cv ON cv.Id=m.ConversationId AND cv.ClientId=@Client
WHERE m.Direction='Inbound' AND (m.IncomingMailId=@Incoming OR (m.IncomingMailId IS NULL AND BINARY m.ProviderMessageId=BINARY @Message AND @Message<>''
AND EXISTS(SELECT 1 FROM employee_communication_messages original WHERE original.ConversationId=cv.Id AND original.EmailQueueId=@Queue AND original.Direction='Outbound')))
AND ((@Type='Roster' AND cv.RosterId=@Context) OR (@Type='Offer' AND cv.OfferId=@Context)))
""", new { Client = scope.ClientId, Incoming = id, Message = mail.MessageId, Queue = mail.QueueId, Type = scope.Type, Context = scope.Id })))
            throw new UnauthorizedAccessException();
        var setting = await db.QuerySingleAsync<NotificationSmtpSetting>("SELECT * FROM notification_smtp_settings WHERE Id=1");
        using var client = new MailKit.Net.Imap.ImapClient();
        var folder = await OpenInboxAsync(client, setting, token);
        if (mail.Direction == "Outbound")
        {
            folder = await client.GetFolderAsync(mail.FolderName, token);
            await folder.OpenAsync(FolderAccess.ReadOnly, token);
        }
        var mailbox = NotificationImapIdentity.Mailbox(setting.ImapHost, setting.ImapPort, setting.UserName,
            mail.Direction == "Outbound" ? folder.FullName : setting.ImapFolder);
        if (mail.MailboxKey != mailbox)
            throw new InvalidOperationException("The original IMAP UID is no longer available for this message. The saved email and successfully imported files remain available.");
        IMessageSummary? summary = null;
        var fetch = new FetchRequest(MessageSummaryItems.UniqueId | MessageSummaryItems.Envelope | MessageSummaryItems.BodyStructure,
            new[] { HeaderId.InReplyTo, HeaderId.References });
        if (mail.ImapUid > 0 && mail.UidValidity == folder.UidValidity)
            summary = (await folder.FetchAsync(new[] { new UniqueId(mail.ImapUid) }, fetch, token)).SingleOrDefault();
        if (summary is null && !string.IsNullOrWhiteSpace(mail.MessageId))
        {
            var ids = await folder.SearchAsync(SearchQuery.HeaderContains("Message-Id", mail.MessageId.Trim('<', '>')), token);
            var summaries = await folder.FetchAsync(ids.OrderByDescending(uid => uid.Id).Take(20).ToArray(), fetch, token);
            summary = summaries.FirstOrDefault(item => NotificationImapIdentity.MessageKey(item.Envelope?.MessageId, folder.UidValidity, item.UniqueId.Id)
                == NotificationImapIdentity.MessageKey(mail.MessageId, mail.UidValidity, mail.ImapUid));
        }
        if (summary?.Envelope is null) throw new InvalidOperationException("The original message is no longer present in the configured IMAP folder. Saved content was retained.");
        mail.ImapUid = summary.UniqueId.Id; mail.UidValidity = folder.UidValidity;
        mail.ToJson = IncomingAddressJson(summary.Envelope.To); mail.CcJson = IncomingAddressJson(summary.Envelope.Cc);
        if (mail.BodyStatus == "Legacy") mail.BodyStatus = "Pending";
        await db.ExecuteAsync("UPDATE notification_incoming_mail SET ImportAttempts=0 WHERE Id=@Id", new { Id = id });
        await db.ExecuteAsync("UPDATE notification_incoming_mail SET UidValidity=@Validity,ImapUid=@Uid,ToJson=@To,CcJson=@Cc,ReferencesJson=@References,InReplyTo=@Reply WHERE Id=@Id",
            new { mail.Id, Validity = mail.UidValidity, Uid = mail.ImapUid, To = mail.ToJson, Cc = mail.CcJson,
                References = JsonSerializer.Serialize(NotificationImapIdentity.ReplyIds(summary.Headers?[HeaderId.InReplyTo], summary.Headers?[HeaderId.References])), Reply = summary.Headers?[HeaderId.InReplyTo] ?? "" });
        await ImportIncomingContentAsync(db, folder, summary, mail, token, retryRejected: true);
        await client.DisconnectAsync(true, token);
        var updated = await db.QuerySingleAsync<NotificationIncomingMail>("SELECT * FROM notification_incoming_mail WHERE Id=@Id", new { mail.Id });
        updated.BodyHtml = IncomingMailContent.SafeHtml(updated.BodyHtml);
        updated.Attachments = await ReadIncomingAttachmentsAsync(db, id);
        return updated;
    }

    private async Task RetryPendingIncomingAsync(MySqlConnection db, IMailFolder folder, string mailbox, CancellationToken token)
    {
        var pending = (await db.QueryAsync<IncomingSource>("""
SELECT * FROM notification_incoming_mail WHERE MailboxKey=@Mailbox AND UidValidity=@Validity AND ImapUid>0
AND ImportAttempts<5 AND (BodyStatus IN('Pending','Retry') OR AttachmentStatus IN('Pending','Retry')) ORDER BY Id LIMIT 5
""", new { Mailbox = mailbox, Validity = folder.UidValidity })).ToList();
        foreach (var mail in pending)
        {
            try
            {
                var summaries = await folder.FetchAsync(new[] { new UniqueId(mail.ImapUid) }, MessageSummaryItems.UniqueId | MessageSummaryItems.Envelope | MessageSummaryItems.BodyStructure, token);
                var summary = summaries.SingleOrDefault();
                if (summary is null) throw new InvalidOperationException("The source email is no longer available in the configured IMAP folder. Saved content was retained.");
                await ImportIncomingContentAsync(db, folder, summary, mail, token);
            }
            catch (OperationCanceledException) { throw; }
            catch (Exception exception)
            {
                await db.ExecuteAsync("UPDATE notification_incoming_mail SET ImportAttempts=ImportAttempts+1,AttachmentStatus='Retry',AttachmentError=@Error WHERE Id=@Id",
                    new { mail.Id, Error = Truncate(exception.Message, 1000) });
            }
        }
    }

    private async Task ImportIncomingContentAsync(MySqlConnection db, IMailFolder folder, IMessageSummary summary,
        IncomingSource mail, CancellationToken token, bool retryRejected = false)
    {
        await db.ExecuteAsync("UPDATE notification_incoming_mail SET ImportAttempts=ImportAttempts+1,AttachmentStatus='Pending' WHERE Id=@Id", new { mail.Id });
        var bodyStatus = "Saved";
        var bodyError = "";
        var text = mail.BodyText;
        var html = mail.BodyHtml;
        if (mail.BodyStatus is not "Saved")
        {
            try
            {
                text = await ReadIncomingTextAsync(folder, summary, summary.TextBody, token);
                html = IncomingMailContent.SafeHtml(await ReadIncomingTextAsync(folder, summary, summary.HtmlBody, token));
                if (string.IsNullOrWhiteSpace(text) && !string.IsNullOrWhiteSpace(html)) text = IncomingMailContent.PlainText(html);
            }
            catch (OperationCanceledException) { throw; }
            catch (IncomingMailFileRejectedException exception) { bodyStatus = "Rejected"; bodyError = exception.Message; }
            catch (Exception exception) { bodyStatus = "Retry"; bodyError = exception.Message; }
        }
        html = IncomingMailContent.SafeHtml(html);
        await db.ExecuteAsync("UPDATE notification_incoming_mail SET BodyText=@Text,BodyHtml=@Html,BodyStatus=@Status WHERE Id=@Id",
            new { mail.Id, Text = text ?? "", Html = html ?? "", Status = bodyStatus });
        var parts = NotificationDeliveryReport.Parts(summary.Body).OfType<BodyPartBasic>()
            .Where(part => !string.IsNullOrWhiteSpace(part.FileName) || part.ContentDisposition?.IsAttachment == true
                || (!string.IsNullOrWhiteSpace(part.ContentId) && part is not BodyPartText)).ToList();
        await db.ExecuteAsync("UPDATE notification_incoming_mail SET ExpectedAttachmentCount=@Count WHERE Id=@Id", new { mail.Id, Count = parts.Count });
        if (parts.Count > IncomingMailContent.MaximumFiles)
            await db.ExecuteAsync("""
INSERT INTO notification_incoming_mail_attachments(IncomingMailId,PartKey,FileName,MimeType,SizeBytes,Status,Error)
VALUES(@Incoming,'overflow',@Name,'application/octet-stream',0,'Rejected','Only the first 20 attachments can be imported. Ask the sender to split the remaining files across messages.')
ON DUPLICATE KEY UPDATE FileName=VALUES(FileName),Status='Rejected',Error=VALUES(Error)
""", new { Incoming = mail.Id, Name = $"{parts.Count - IncomingMailContent.MaximumFiles} additional attachments" });
        long totalOctets = 0;
        for (var index = 0; index < Math.Min(parts.Count, IncomingMailContent.MaximumFiles); index++)
        {
            var part = parts[index];
            var specifier = string.IsNullOrEmpty(part.PartSpecifier) ? (index + 1).ToString() : part.PartSpecifier;
            var partKey = specifier.Length > 80 ? "part:" + NotificationImapIdentity.Hash(specifier) : specifier;
            var name = IncomingMailContent.SafeFileName(part.FileName, $"attachment-{index + 1}.{part.ContentType.MediaSubtype}");
            await db.ExecuteAsync("""
INSERT IGNORE INTO notification_incoming_mail_attachments(IncomingMailId,PartKey,FileName,MimeType,SizeBytes,ContentId)
VALUES(@Incoming,@Part,@Name,@Mime,@Size,@ContentId)
""", new { Incoming = mail.Id, Part = partKey, Name = name, Mime = Truncate(part.ContentType.MimeType, 200), Size = (long)part.Octets, ContentId = Truncate(part.ContentId ?? "", 300) });
            var saved = await db.QuerySingleAsync<NotificationIncomingAttachment>("SELECT * FROM notification_incoming_mail_attachments WHERE IncomingMailId=@Id AND PartKey=@Part", new { mail.Id, Part = partKey });
            totalOctets += part.Octets;
            if (saved.Status == "Saved" || saved.Status == "Rejected" && !retryRejected) continue;
            try
            {
                if (part.Octets > IncomingMailContent.MaximumFileBytes || totalOctets > IncomingMailContent.MaximumTotalFileBytes)
                    throw new IncomingMailFileRejectedException("The file or combined encoded attachments exceed the 25 MB incoming-mail limit. Ask the sender to reduce or split the files.");
                using var entity = await folder.GetBodyPartAsync(summary.UniqueId, part, token);
                if (entity is not MimePart filePart || filePart.Content is null)
                    throw new IncomingMailFileRejectedException("This embedded message type cannot be imported as a file. Ask the sender to attach a supported document.");
                await using var bytes = new IncomingMailContent.BoundedMemoryStream(IncomingMailContent.MaximumFileBytes);
                await filePart.Content.DecodeToAsync(bytes, token);
                bytes.Position = 0;
                var file = new FormFile(bytes, 0, bytes.Length, "file", name) { Headers = new HeaderDictionary(), ContentType = part.ContentType.MimeType };
                var attachmentId = await attachmentRepository.StoreIncomingMailFileAsync(mail.Id, mail.ClientId ?? 0, partKey, file, token);
                await db.ExecuteAsync("UPDATE notification_incoming_mail_attachments SET EntityAttachmentId=@Attachment,SizeBytes=@Size,Status='Saved',Error='',UpdatedAtUtc=UTC_TIMESTAMP(6) WHERE Id=@Id", new { saved.Id, Attachment = attachmentId, Size = bytes.Length });
            }
            catch (OperationCanceledException) { throw; }
            catch (Exception exception)
            {
                await db.ExecuteAsync("UPDATE notification_incoming_mail_attachments SET Status=@Status,Error=@Error,UpdatedAtUtc=UTC_TIMESTAMP(6) WHERE Id=@Id",
                    new { saved.Id, Status = exception is IncomingMailFileRejectedException ? "Rejected" : "Retry", Error = Truncate(exception.Message, 1000) });
            }
        }
        var attachments = await ReadIncomingAttachmentsAsync(db, mail.Id);
        var attachmentState = attachments.Any(file => file.Status == "Retry") ? "Retry" : attachments.Any(file => file.Status == "Rejected") ? "Needs attention" : "Saved";
        var errors = new[] { bodyError }.Concat(attachments.Where(file => file.Status != "Saved").Select(file => file.FileName + ": " + file.Error)).Where(value => !string.IsNullOrWhiteSpace(value));
        var importError = Truncate(string.Join(" ", errors), 1000);
        await using var tx = await db.BeginTransactionAsync(token);
        var attachmentIds = attachments.Where(file => file.Status == "Saved" && file.EntityAttachmentId.HasValue).Select(file => file.EntityAttachmentId!.Value).ToArray();
        if (mail.QueueId.HasValue)
        {
            await CommunicationRepository.RecordRecruitmentInboundAsync(db, tx, mail.QueueId.Value, mail.MessageId, mail.Sender, mail.Subject,
                !string.IsNullOrWhiteSpace(html) ? html : text ?? "", mail.ReceivedAt, mail.Id);
            await CommunicationRepository.RecordIncomingRecruitmentAttachmentsAsync(db, tx, mail.QueueId.Value, mail.Id, mail.MessageId,
                html ?? "", text ?? "", mail.ToJson, mail.CcJson, attachmentIds);
        }
        await CommunicationRepository.RecordMailboxInboundAsync(db, tx, mail.Id, mail.QueueId, mail.Sender, mail.Subject,
            html ?? "", text ?? "", mail.MessageId, mail.ReceivedAt, attachmentIds);
        await db.ExecuteAsync("UPDATE notification_incoming_mail SET AttachmentStatus=@State,AttachmentError=@Error WHERE Id=@Id",
            new { mail.Id, State = attachmentState, Error = importError }, tx);
        await tx.CommitAsync(token);
    }

    private static async Task<string> ReadIncomingTextAsync(IMailFolder folder, IMessageSummary summary, BodyPartText? part, CancellationToken token)
    {
        if (part is null) return "";
        if (part.Octets > IncomingMailContent.MaximumBodyBytes) throw new IncomingMailFileRejectedException("The message body exceeds 1 MB; its envelope was saved. Ask the sender to send large content as an attachment.");
        using var entity = await folder.GetBodyPartAsync(summary.UniqueId, part, token);
        var value = entity is TextPart text ? text.Text : "";
        if (Encoding.UTF8.GetByteCount(value) > IncomingMailContent.MaximumBodyBytes) throw new IncomingMailFileRejectedException("The decoded message body exceeds 1 MB.");
        return value;
    }

    private sealed class IncomingSource
    {
        public long Id { get; set; }
        public string MailboxKey { get; set; } = "";
        public string MessageId { get; set; } = "";
        public string Sender { get; set; } = "";
        public string Subject { get; set; } = "";
        public string Direction { get; set; } = "Inbound";
        public string FolderName { get; set; } = "INBOX";
        public string BodyText { get; set; } = "";
        public string BodyHtml { get; set; } = "";
        public string BodyStatus { get; set; } = "Pending";
        public string ToJson { get; set; } = "[]";
        public string CcJson { get; set; } = "[]";
        public DateTime ReceivedAt { get; set; }
        public long? QueueId { get; set; }
        public int? ClientId { get; set; }
        public uint ImapUid { get; set; }
        public uint UidValidity { get; set; }
    }
}
