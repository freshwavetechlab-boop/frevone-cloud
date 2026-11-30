using Dapper;
using MySqlConnector;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Services;

[CollectionDefinition("Mailbox incoming database", DisableParallelization = true)]
public sealed class MailboxIncomingDatabaseCollection { }

[Collection("Mailbox incoming database")]
public sealed class MailboxIncomingBackfillDatabaseTests
{
    private sealed class IsolatedFactAttribute : FactAttribute
    {
        public IsolatedFactAttribute()
        {
            if (Environment.GetEnvironmentVariable("FREVO_ROSTER_TEST_DB") is null)
                Skip = "An explicit task-owned local mailbox database is required.";
        }
    }

    [IsolatedFact]
    public async Task Sent_parent_imported_after_reply_joins_exact_thread_and_retries_enrich_without_duplicate_mail_or_unread()
    {
        var connection = Environment.GetEnvironmentVariable("FREVO_ROSTER_TEST_DB")!;
        var target = new MySqlConnectionStringBuilder(connection);
        Assert.Equal("127.0.0.1", target.Server);
        Assert.Equal((uint)33319, target.Port);
        Assert.Equal("roster_mail_test", target.Database);
        await using var db = new MySqlConnection(connection);
        await db.OpenAsync();
        var token = Guid.NewGuid().ToString("N");
        var parentMessage = $"parent-{token}@example.invalid";
        var childMessage = $"reply-{token}@example.invalid";
        var received = new DateTime(2026, 11, 28, 10, 0, 0, DateTimeKind.Utc);
        var beforeQueues = await db.ExecuteScalarAsync<long>("SELECT COUNT(*) FROM notification_queue");
        async Task<long> Insert(string message, string direction, string reference, DateTime date)
        {
            return await db.ExecuteScalarAsync<long>("""
INSERT INTO notification_incoming_mail(MailboxKey,MessageKey,MessageId,Sender,Subject,BodyText,ReceivedAt,ToJson,CcJson,ReferencesJson,InReplyTo,Direction,FolderName)
VALUES(@Mailbox,@Key,@Message,@Sender,@Subject,'Original body',@Received,@Recipients,'[]',@References,@Reference,@Direction,@Folder);SELECT LAST_INSERT_ID();
""", new { Mailbox = token.PadRight(64, '0'), Key = Guid.NewGuid().ToString("N").PadRight(64, '0'), Message = message,
                Sender = direction == "Inbound" ? "synthetic@example.invalid" : "mailbox@example.invalid", Subject = "LOCAL thread " + token,
                Received = date, Recipients = direction == "Inbound" ? "[\"mailbox@example.invalid\"]" : "[\"synthetic@example.invalid\"]",
                References = string.IsNullOrEmpty(reference) ? "[]" : System.Text.Json.JsonSerializer.Serialize(new[] { reference }),
                Reference = reference, Direction = direction, Folder = direction == "Inbound" ? "INBOX" : "Sent" });
        }
        async Task Record(long id, string message, string sender, string html = "", string text = "Original body")
        {
            await using var tx = await db.BeginTransactionAsync();
            await CommunicationRepository.RecordMailboxInboundAsync(db, tx, id, null, sender, "LOCAL thread " + token, html, text, message, received, []);
            await tx.CommitAsync();
        }

        var child = await Insert(childMessage, "Inbound", parentMessage, received);
        await Record(child, childMessage, "synthetic@example.invalid");
        var parent = await Insert(parentMessage, "Outbound", "", received.AddMinutes(-1));
        await Record(parent, parentMessage, "mailbox@example.invalid");
        var threads = (await db.QueryAsync<long>("SELECT ThreadId FROM communication_mailbox_links WHERE SourceKind='Incoming' AND SourceId IN @Ids", new { Ids = new[] { child, parent } })).ToArray();
        Assert.Equal(2, threads.Length);
        Assert.Single(threads.Distinct());

        var full = "<p>Enriched complete message " + new string('x', 1600) + " END</p>";
        await Record(child, childMessage, "synthetic@example.invalid", full, "Enriched complete message END");
        await Record(child, childMessage, "synthetic@example.invalid", full, "Enriched complete message END");
        var messages = (await db.QueryAsync<(long Id, long IncomingMailId, string Body, DateTime CreatedAtUtc)>("""
SELECT message.Id,message.IncomingMailId,message.Body,message.CreatedAtUtc FROM employee_communication_messages message
JOIN employee_communication_conversations conversation ON conversation.Id=message.ConversationId AND conversation.MailboxId IS NOT NULL
WHERE message.IncomingMailId IN @Ids
""", new { Ids = new[] { child, parent } })).ToArray();
        Assert.Equal(2, messages.Length);
        var reply = Assert.Single(messages.Where(message => message.IncomingMailId == child));
        Assert.Contains("END</p>", reply.Body);
        Assert.True(reply.Body.Length > 1600);
        Assert.Equal(received, reply.CreatedAtUtc);
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT SUM(UnreadCount) FROM employee_communication_conversations WHERE MailboxId IN @Threads", new { Threads = threads.Distinct().ToArray() }));
        Assert.Equal(beforeQueues, await db.ExecuteScalarAsync<long>("SELECT COUNT(*) FROM notification_queue"));
    }
}
