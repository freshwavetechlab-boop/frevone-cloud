using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public class NotificationImapBatchTests
{
    [Fact]
    public void FirstSyncImportsTheNewestFiftyBeforeOlderHistory()
    {
        var cursor = new NotificationImapCursor(0, 0, 0, true);
        var batch = NotificationImapBatch.Plan(cursor, Uids(1, 30000), []);
        Assert.Equal(50, batch.Count);
        Assert.Equal(30000u, batch[0].Uid); Assert.Equal(29951u, batch[^1].Uid);
        Assert.All(batch, item => Assert.True(item.IsBootstrap));
    }

    [Fact]
    public void CrashAfterFirstBootstrapEnvelopeLeavesEveryOlderUidEligible()
    {
        var cursor = new NotificationImapCursor(0, 0, 0, true);
        var first = NotificationImapBatch.Plan(cursor, Uids(1, 120), [])[0];
        cursor = NotificationImapBatch.Advance(cursor, first);
        Assert.Equal(120u, cursor.ForwardUid); Assert.Equal(120u, cursor.BeforeUid);
        var resumed = NotificationImapBatch.Plan(cursor, [], Uids(1, 119));
        Assert.Equal(119u, resumed[0].Uid); Assert.Equal(70u, resumed[^1].Uid);
        Assert.All(resumed, item => Assert.True(item.IsBackfill));
    }

    [Fact]
    public void NewMailHasPriorityWhileHistoryUsesTheRemainingFiftyMessageBudget()
    {
        var cursor = new NotificationImapCursor(120, 71, 0, false);
        var batch = NotificationImapBatch.Plan(cursor, [123, 121, 122], Uids(1, 70));
        Assert.Equal(50, batch.Count);
        Assert.Equal(new uint[] { 121, 122, 123, 70, 69 }, batch.Take(5).Select(item => item.Uid));
        foreach (var item in batch) cursor = NotificationImapBatch.Advance(cursor, item);
        Assert.Equal(123u, cursor.ForwardUid); Assert.Equal(24u, cursor.BeforeUid);
    }

    [Fact]
    public void LegacyForwardCursorBecomesTheHistoricalLowerBoundWithoutSkippingTheGap()
    {
        var cursor = new NotificationImapCursor(20, 0, 20, true);
        var imported = new HashSet<uint>();
        while (true)
        {
            var batch = NotificationImapBatch.Plan(cursor, Uids(21, 120), Uids(1, 120));
            if (batch.Count == 0) break;
            foreach (var item in batch)
            {
                Assert.True(imported.Add(item.Uid), "A committed UID must not be imported again.");
                cursor = NotificationImapBatch.Advance(cursor, item);
            }
        }
        Assert.Equal(Uids(21, 120), imported.Order());
        Assert.Equal(120u, cursor.ForwardUid);
    }

    [Fact]
    public void BackfillCrashResumesImmediatelyBeforeTheLastCommittedUid()
    {
        var cursor = new NotificationImapCursor(30000, 29951, 0, false);
        var pending = NotificationImapBatch.Plan(cursor, [], Uids(1, 29950));
        cursor = NotificationImapBatch.Advance(cursor, pending[0]);
        var resumed = NotificationImapBatch.Plan(cursor, [], Uids(1, 29950));
        Assert.Equal(29949u, resumed[0].Uid);
        Assert.Equal(30000u, cursor.ForwardUid);
    }

    private static uint[] Uids(int first, int last) => Enumerable.Range(first, last - first + 1).Select(value => (uint)value).ToArray();
}
