using System.Text.Json;
using Dapper;
using MailKit;
using MailKit.Net.Imap;
using MailKit.Search;
using MimeKit;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class NotificationRepository
{
    private static async Task<IMailFolder?> DiscoverSentFolderAsync(ImapClient client, CancellationToken token)
    {
        IMailFolder? sent = null;
        try { sent = client.GetFolder(SpecialFolder.Sent); }
        catch (FolderNotFoundException) { }
        catch (NotSupportedException) { }
        if (sent is not null) return sent;
        var folders = new List<IMailFolder>();
        foreach (var ns in client.PersonalNamespaces) folders.AddRange(await client.GetFoldersAsync(ns, false, token));
        return folders.FirstOrDefault(folder => (folder.Attributes & FolderAttributes.Sent) != 0)
            ?? new[] { "Sent", "INBOX.Sent", "Sent Items", "Sent Messages" }
                .Select(name => folders.FirstOrDefault(folder => folder.FullName.Equals(name, StringComparison.OrdinalIgnoreCase))).FirstOrDefault(folder => folder is not null);
    }

    private async Task<int> SyncSentMailAsync(MySqlConnection db, ImapClient client, NotificationSmtpSetting setting, CancellationToken token)
    {
        var folder = await DiscoverSentFolderAsync(client, token)
            ?? throw new InvalidOperationException("An existing Sent folder could not be discovered for the configured mailbox.");
        if (folder.FullName.Equals(setting.ImapFolder.Trim(), StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("The configured Inbox and discovered Sent folder must be different.");
        await folder.OpenAsync(FolderAccess.ReadOnly, token);
        var mailbox = NotificationImapIdentity.Mailbox(setting.ImapHost, setting.ImapPort, setting.UserName, folder.FullName);
        await db.ExecuteAsync("INSERT IGNORE INTO notification_imap_folder_cursors(MailboxKey,FolderName) VALUES(@Mailbox,@Folder)", new { Mailbox = mailbox, Folder = folder.FullName });
        try
        {
            var saved = await db.QuerySingleAsync<ImapFolderCursorRow>("SELECT * FROM notification_imap_folder_cursors WHERE MailboxKey=@Mailbox", new { Mailbox = mailbox });
            var lastUid = NotificationImapIdentity.ResumeUid(mailbox, mailbox, saved.UidValidity, folder.UidValidity, saved.LastUid);
            await RetryPendingIncomingAsync(db, folder, mailbox, token);
            var planned = await PlanFolderBatchAsync(db, folder, mailbox, lastUid, token);
            var cursor = planned.Cursor;
            var ids = planned.Items.Select(item => new UniqueId(item.Uid)).ToArray();
            IList<IMessageSummary> summaries = ids.Length == 0 ? [] : await folder.FetchAsync(ids,
                new FetchRequest(MessageSummaryItems.UniqueId | MessageSummaryItems.Envelope | MessageSummaryItems.BodyStructure, new[] { HeaderId.InReplyTo, HeaderId.References }), token);
            var count = 0;
            var byUid = summaries.ToDictionary(summary => summary.UniqueId.Id);
            foreach (var batchItem in planned.Items)
            {
                token.ThrowIfCancellationRequested();
                if (!byUid.TryGetValue(batchItem.Uid, out var summary))
                    throw new InvalidOperationException("The Sent folder changed while fetching a message. Retry synchronization; its cursor was not advanced.");
                if (summary.Envelope is null) throw new InvalidOperationException("The IMAP server did not provide the requested Sent message envelope. Retry synchronization.");
                var messageId = summary.Envelope.MessageId ?? "";
                var canonicalId = messageId.Trim().Trim('<', '>');
                var key = NotificationImapIdentity.MessageKey(messageId, folder.UidValidity, summary.UniqueId.Id);
                long? incomingId = null;
                await using var tx = await db.BeginTransactionAsync(token);
                var ownCopy = canonicalId.Length > 0 && await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM notification_logs WHERE Status='Sent' AND (BINARY ProviderMessageId=BINARY @Message OR BINARY ProviderMessageId=BINARY @Bracketed))",
                    new { Message = canonicalId, Bracketed = "<" + canonicalId + ">" }, tx);
                if (!ownCopy && !await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM notification_incoming_mail WHERE MailboxKey=@Mailbox AND MessageKey=@Key)", new { Mailbox = mailbox, Key = key }, tx))
                {
                    incomingId = await db.ExecuteScalarAsync<long>("""
INSERT INTO notification_incoming_mail(MailboxKey,MessageKey,MessageId,Sender,FromName,Direction,FolderName,Subject,BodyText,BodyHtml,
ToJson,CcJson,BccJson,ReferencesJson,InReplyTo,UidValidity,ImapUid,BodyStatus,AttachmentStatus,ReceivedAt,Status)
VALUES(@Mailbox,@Key,@Message,@Sender,@Name,'Outbound',@Folder,@Subject,'','',@To,@Cc,@Bcc,@References,@Reply,@Validity,@Uid,
'Pending','Pending',@Received,'Imported sent');SELECT LAST_INSERT_ID();
""", new { Mailbox = mailbox, Key = key, Message = messageId, Sender = Truncate(summary.Envelope.From?.Mailboxes.FirstOrDefault()?.Address ?? "", 320),
                        Name = Truncate(summary.Envelope.From?.Mailboxes.FirstOrDefault()?.Name ?? "", 320), Folder = folder.FullName,
                        Subject = Truncate(summary.Envelope.Subject ?? "", 500), To = IncomingAddressJson(summary.Envelope.To), Cc = IncomingAddressJson(summary.Envelope.Cc), Bcc = IncomingAddressJson(summary.Envelope.Bcc),
                        References = JsonSerializer.Serialize(NotificationImapIdentity.ReplyIds(summary.Headers?[HeaderId.InReplyTo], summary.Headers?[HeaderId.References])),
                        Reply = summary.Headers?[HeaderId.InReplyTo] ?? "", Validity = folder.UidValidity, Uid = summary.UniqueId.Id,
                        Received = (summary.Envelope.Date ?? DateTimeOffset.UtcNow).UtcDateTime }, tx);
                    count++;
                }
                cursor = NotificationImapBatch.Advance(cursor, batchItem);
                await SaveFolderCursorAsync(db, tx, folder, mailbox, cursor);
                await tx.CommitAsync(token);
                if (incomingId.HasValue)
                {
                    var incoming = await db.QuerySingleAsync<IncomingSource>("SELECT * FROM notification_incoming_mail WHERE Id=@Id", new { Id = incomingId });
                    try { await ImportIncomingContentAsync(db, folder, summary, incoming, token); }
                    catch (OperationCanceledException) { throw; }
                    catch (Exception exception) { await db.ExecuteAsync("UPDATE notification_incoming_mail SET AttachmentStatus='Retry',AttachmentError=@Error WHERE Id=@Id", new { Id = incomingId, Error = Truncate(exception.Message, 1000) }); }
                }
            }
            await db.ExecuteAsync("UPDATE notification_imap_folder_cursors SET LastSyncAt=UTC_TIMESTAMP(),LastError='' WHERE MailboxKey=@Mailbox", new { Mailbox = mailbox });
            return count;
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            await db.ExecuteAsync("UPDATE notification_imap_folder_cursors SET LastError=@Error WHERE MailboxKey=@Mailbox", new { Mailbox = mailbox, Error = Truncate(exception.Message, 500) });
            throw;
        }
    }
}
