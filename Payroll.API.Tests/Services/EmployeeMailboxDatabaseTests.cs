using Dapper;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class EmployeeMailboxDatabaseTests
{
    private const string ConnectionVariable = "FREVO_EMPLOYEE_MAILBOX_TEST_DB";

    private sealed class IsolatedFactAttribute : FactAttribute
    {
        public IsolatedFactAttribute()
        {
            if (Environment.GetEnvironmentVariable(ConnectionVariable) is null) Skip = "Disposable loopback database required.";
        }
    }

    [IsolatedFact]
    public async Task Mailbox_uses_employee_identity_and_reports_actual_ess_delivery()
    {
        var connection = new MySqlConnectionStringBuilder(Environment.GetEnvironmentVariable(ConnectionVariable)!);
        Assert.Equal("127.0.0.1", connection.Server);
        Assert.Equal("employee_mailbox_test", connection.Database);
        await using var db = new MySqlConnection(connection.ConnectionString);
        await db.OpenAsync();
        Assert.Equal("frevo-employee-mailbox-test", await db.ExecuteScalarAsync<string>("SELECT @@hostname"));
        await db.ExecuteAsync("""
            CREATE TABLE IF NOT EXISTS employees (Id INT PRIMARY KEY, ClientId INT NOT NULL, WorkEmail VARCHAR(320));
            CREATE TABLE IF NOT EXISTS entity_attachments (id BIGINT PRIMARY KEY, entity_type VARCHAR(100), entity_id BIGINT, is_current BOOLEAN, is_deleted BOOLEAN);
            CREATE TABLE IF NOT EXISTS attachment_field_configurations (id BIGINT PRIMARY KEY,client_id INT,module_code VARCHAR(100),form_code VARCHAR(100),field_key VARCHAR(100),is_active BOOLEAN);
            CREATE TABLE IF NOT EXISTS schema_migrations (MigrationKey VARCHAR(190) PRIMARY KEY);
            INSERT IGNORE INTO employees VALUES(101,11,'shared@example.invalid'),(102,11,'shared@example.invalid'),(103,12,'shared@example.invalid');
            """);
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["ConnectionStrings:Default"] = connection.ConnectionString,
            ["OutboundDelivery:Suppressed"] = "true"
        }).Build();
        var notifications = new NotificationRepository(configuration, null!, null!, NullLogger<NotificationRepository>.Instance);
        var repo = new CommunicationRepository(configuration, new EphemeralDataProtectionProvider(), [], NullLogger<CommunicationRepository>.Instance);
        await notifications.InitializeAsync();
        await repo.InitializeAsync();
        await CommunicationRepository.EnsureMailboxSchemaAsync(db);

        var user = new AuthUser { Id = 1, IsActive = true, ClientAccessMode = "Selected", AssignedClientIds = [11], Permissions = ["employees.view", "employee.communication.view"] };
        var scope = await repo.ResolveMailboxScopeAsync("Employee", 101, 11, user);
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => repo.ResolveMailboxScopeAsync("Employee", 103, 12, user));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => repo.ResolveMailboxScopeAsync("Employee", 103, 11, user));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => repo.ResolveMailboxScopeAsync("Employee", 101, 11,
            new AuthUser { Id = 2, IsActive = true, Permissions = ["employees.manage", "recruitment.offer.issue"] }));
        Assert.Equal("Not sent", (await repo.EmployeeEssLinkDeliveryAsync(user, scope, default)).Status);

        async Task<long> Mail(int employeeId, int clientId)
        {
            var queue = await db.ExecuteScalarAsync<long>("""
                INSERT INTO notification_queue(EventCode,ResourceType,ResourceId,ClientId,ToJson,CcJson,BccJson,Subject,BodyHtml,Status)
                VALUES('EMPLOYEE_COMMUNICATION','EmployeeCommunicationRecipient','synthetic',@clientId,'["shared@example.invalid"]','[]','[]','Mail','Body','Pending');
                SELECT LAST_INSERT_ID();
                """, new { clientId });
            await db.ExecuteAsync("""
                INSERT INTO employee_communication_conversations(ClientId,EmployeeId,Channel,Destination)
                VALUES(@clientId,@employeeId,'Email','shared@example.invalid');
                INSERT INTO employee_communication_messages(ConversationId,Direction,Subject,Body,Status,EmailQueueId)
                VALUES(LAST_INSERT_ID(),'Outbound','Synthetic mail','Body','Queued',@queue);
                """, new { employeeId, clientId, queue });
            return queue;
        }
        var ownQueue = await Mail(101, 11);
        var otherQueue = await Mail(102, 11);
        await Mail(103, 12);
        await db.ExecuteAsync("""
            INSERT INTO communication_templates(ClientId,Channel,Code,Name,BodyTemplate) VALUES(11,'Email',@TemplateCode,'Profile completion','Test');
            INSERT INTO employee_communication_campaigns(ClientId,Channel,TemplateId,SelectionMode,BodySnapshot,IdempotencyKey,CreatedByUserId)
            VALUES(11,'Email',LAST_INSERT_ID(),'SelectedEmployees','Test','test-ess-send',1);
            INSERT INTO employee_communication_recipients(CampaignId,EmployeeId,RenderedBody,EmailQueueId)
            SELECT campaign.Id,employee.Id,'Test',IF(employee.Id=101,@ownQueue,@otherQueue)
            FROM employee_communication_campaigns campaign JOIN employees employee ON employee.ClientId=11 WHERE campaign.IdempotencyKey='test-ess-send';
            UPDATE notification_queue SET Status='Sent',SentAt=UTC_TIMESTAMP() WHERE Id=@otherQueue;
            """, new { ownQueue, otherQueue, EmployeeProfileCompletionService.TemplateCode });

        var (queuedStatus, queuedAt) = await repo.EmployeeEssLinkDeliveryAsync(user, scope, default);
        Assert.Equal("Queued", queuedStatus); Assert.Null(queuedAt);
        Assert.Equal(ownQueue, Assert.Single((await repo.ListMailboxAsync(user, new() { Folder = "Outbox" }, scope)).Items).Id);
        Assert.Empty((await repo.ListMailboxAsync(user, new() { Folder = "Sent" }, scope)).Items);
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => repo.MailboxMessageAsync(user, "Outgoing", otherQueue, scope));

        await db.ExecuteAsync("UPDATE notification_queue SET Status='Sent',SentAt=UTC_TIMESTAMP() WHERE Id=@ownQueue", new { ownQueue });
        var delivered = await repo.EmployeeEssLinkDeliveryAsync(user, scope, default);
        Assert.Equal("Sent", delivered.Status);
        Assert.Equal(DateTimeKind.Utc, delivered.SentAtUtc?.Kind);
        Assert.Equal(ownQueue, Assert.Single((await repo.ListMailboxAsync(user, new() { Folder = "Sent" }, scope)).Items).Id);
        var inboxId = await db.ExecuteScalarAsync<long>("""
            INSERT INTO notification_incoming_mail (MailboxKey,MessageKey,MessageId,Sender,Subject,BodyText,ReceivedAt,Status,Direction,ClientId,QueueId)
            VALUES(REPEAT('a',64),REPEAT('b',64),'own@example.invalid','shared@example.invalid','Reply','Own reply',UTC_TIMESTAMP(),'Reply received','Inbound',11,@ownQueue),
                  (REPEAT('a',64),REPEAT('c',64),'other@example.invalid','shared@example.invalid','Reply','Other employee reply',UTC_TIMESTAMP(),'Reply received','Inbound',11,@otherQueue),
                  (REPEAT('a',64),REPEAT('d',64),'unlinked@example.invalid','shared@example.invalid','Reply','Unlinked reply',UTC_TIMESTAMP(),'Received','Inbound',11,NULL);
            SELECT LAST_INSERT_ID();
            """, new { ownQueue, otherQueue });
        Assert.Equal(inboxId, Assert.Single((await repo.ListMailboxAsync(user, new() { Folder = "Inbox" }, scope)).Items).Id);
    }
}
