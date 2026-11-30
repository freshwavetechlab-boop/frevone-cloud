namespace Payroll.API.Services;

public sealed record NotificationImapCursor(uint ForwardUid, uint BeforeUid, uint AfterUid, bool BootstrapPending);
public sealed record NotificationImapBatchItem(uint Uid, bool IsBackfill, bool IsBootstrap);

public static class NotificationImapBatch
{
    public static IReadOnlyList<NotificationImapBatchItem> Plan(NotificationImapCursor cursor,
        IEnumerable<uint> forward, IEnumerable<uint> history, int limit = 50)
    {
        if (cursor.BootstrapPending)
            return forward.Where(uid => uid > cursor.ForwardUid).Distinct().OrderDescending().Take(limit)
                .Select(uid => new NotificationImapBatchItem(uid, false, true)).ToArray();
        var current = forward.Where(uid => uid > cursor.ForwardUid).Distinct().Order().Take(limit)
            .Select(uid => new NotificationImapBatchItem(uid, false, false)).ToList();
        current.AddRange(history.Where(uid => uid < cursor.BeforeUid && uid > cursor.AfterUid).Distinct()
            .OrderDescending().Take(Math.Max(0, limit - current.Count)).Select(uid => new NotificationImapBatchItem(uid, true, false)));
        return current;
    }

    // Advance only alongside a committed envelope. Descending history means a
    // crash cannot skip the remaining entries in an already selected batch.
    public static NotificationImapCursor Advance(NotificationImapCursor cursor, NotificationImapBatchItem item) => new(
        item.IsBackfill ? cursor.ForwardUid : Math.Max(cursor.ForwardUid, item.Uid),
        item.IsBootstrap || item.IsBackfill ? item.Uid : cursor.BeforeUid,
        cursor.AfterUid, false);
}
