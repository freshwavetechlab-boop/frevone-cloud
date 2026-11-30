using Dapper;
using MailKit;
using MailKit.Search;
using MySqlConnector;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class NotificationRepository
{
    private static async Task<(NotificationImapCursor Cursor, IReadOnlyList<NotificationImapBatchItem> Items)> PlanFolderBatchAsync(
        MySqlConnection db, IMailFolder folder, string mailbox, uint resumedForwardUid, CancellationToken token)
    {
        await db.ExecuteAsync("INSERT IGNORE INTO notification_imap_folder_cursors(MailboxKey,FolderName) VALUES(@Mailbox,@Folder)", new { Mailbox = mailbox, Folder = folder.FullName });
        var saved = await db.QuerySingleAsync<ImapFolderCursorRow>("SELECT * FROM notification_imap_folder_cursors WHERE MailboxKey=@Mailbox", new { Mailbox = mailbox });
        var bootstrap = !saved.BootstrapComplete || saved.UidValidity != folder.UidValidity || resumedForwardUid == 0;
        var cursor = new NotificationImapCursor(resumedForwardUid, bootstrap ? 0 : saved.BackfillBeforeUid,
            bootstrap ? resumedForwardUid : saved.BackfillAfterUid, bootstrap);
        if (!bootstrap && cursor.BeforeUid > 0 && (cursor.BeforeUid <= cursor.AfterUid || cursor.BeforeUid - cursor.AfterUid <= 1))
            cursor = cursor with { BeforeUid = 0 };
        uint[] forward = resumedForwardUid == uint.MaxValue ? [] : (await folder.SearchAsync(
            SearchQuery.Uids(new UniqueIdRange(new UniqueId(resumedForwardUid + 1), UniqueId.MaxValue)), token)).Select(uid => uid.Id).ToArray();
        uint[] history = [];
        if (!bootstrap && cursor.BeforeUid > cursor.AfterUid && cursor.BeforeUid - cursor.AfterUid > 1)
        {
            history = (await folder.SearchAsync(SearchQuery.Uids(new UniqueIdRange(new UniqueId(cursor.AfterUid + 1), new UniqueId(cursor.BeforeUid - 1))), token)).Select(uid => uid.Id).ToArray();
            if (history.Length == 0) cursor = cursor with { BeforeUid = 0 };
        }
        var plan = NotificationImapBatch.Plan(cursor, forward, history);
        if (plan.Count == 0)
        {
            cursor = cursor with { BootstrapPending = false };
            await SaveFolderCursorAsync(db, null, folder, mailbox, cursor);
        }
        return (cursor, plan);
    }

    private static Task SaveFolderCursorAsync(MySqlConnection db, MySqlTransaction? tx, IMailFolder folder, string mailbox, NotificationImapCursor cursor) =>
        db.ExecuteAsync("""
UPDATE notification_imap_folder_cursors SET UidValidity=@Validity,LastUid=@Forward,BackfillBeforeUid=@Before,
BackfillAfterUid=@After,BootstrapComplete=TRUE,LastSyncAt=UTC_TIMESTAMP(),LastError='' WHERE MailboxKey=@Mailbox
""", new { Mailbox = mailbox, Validity = folder.UidValidity, Forward = cursor.ForwardUid, Before = cursor.BeforeUid, After = cursor.AfterUid }, tx);

    private sealed class ImapFolderCursorRow
    {
        public uint UidValidity { get; set; }
        public uint LastUid { get; set; }
        public uint BackfillBeforeUid { get; set; }
        public uint BackfillAfterUid { get; set; }
        public bool BootstrapComplete { get; set; }
    }
}
