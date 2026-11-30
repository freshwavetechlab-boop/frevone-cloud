using System.Text;
using Dapper;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Logging.Abstractions;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public class IncomingMailStorageDatabaseTests
{
    private sealed class IsolatedFactAttribute : FactAttribute
    {
        public IsolatedFactAttribute()
        {
            if (Environment.GetEnvironmentVariable("FREVO_ROSTER_TEST_DB") is null)
                Skip = "Explicit isolated localhost mail test database required.";
        }
    }

    [IsolatedFact]
    public async Task ImportedMimeFileUsesGlobalStorageIsImmutableAndCannotGrantRawMailboxAccessToASelectedAdmin()
    {
        var connection = Environment.GetEnvironmentVariable("FREVO_ROSTER_TEST_DB")!;
        var address = new MySqlConnectionStringBuilder(connection);
        Assert.Equal("127.0.0.1", address.Server); Assert.Equal((uint)33319, address.Port); Assert.Equal("roster_mail_test", address.Database);
        var suffix = Guid.NewGuid().ToString("N");
        var directory = Path.Combine(Path.GetTempPath(), "frevo-incoming-storage-" + suffix);
        Directory.CreateDirectory(directory);
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            { ["ConnectionStrings:Default"] = connection, ["AttachmentStorage:DataRootPath"] = directory, ["OutboundDelivery:Suppressed"] = "true" }).Build();
        var environment = new TestEnvironment { ContentRootPath = directory };
        var storage = new AttachmentStorageService(null!, environment, config, null!);
        var attachments = new AttachmentRepository(config, environment,
            new PortableIntegrationCredentialProtector(config, new EphemeralDataProtectionProvider(), NullLogger<PortableIntegrationCredentialProtector>.Instance),
            storage, null!, NullLogger<AttachmentRepository>.Instance);
        var notifications = new NotificationRepository(config, attachments, null!, NullLogger<NotificationRepository>.Instance);
        await notifications.InitializeImapAsync();
        await using var db = new MySqlConnection(connection); await db.OpenAsync();
        await db.ExecuteAsync("INSERT INTO attachment_storage_servers(server_code,server_name,storage_type,base_path,is_read_enabled,is_write_enabled,is_default_write_server,priority,is_active) VALUES(@Code,'Synthetic incoming storage','MountedFileSystem',@Path,TRUE,TRUE,TRUE,-1000,TRUE)", new { Code = "INCOMING_TEST_" + suffix, Path = directory });
        var employeeCount = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM employees WHERE ClientId=0");
        var incomingId = await db.ExecuteScalarAsync<long>("""
INSERT INTO notification_incoming_mail(MailboxKey,MessageKey,MessageId,Sender,Subject,BodyText,ReceivedAt,BodyStatus,AttachmentStatus)
VALUES(@Mailbox,@Key,@Message,'sender@example.invalid','Synthetic incoming document','Synthetic body',UTC_TIMESTAMP(),'Saved','Pending');SELECT LAST_INSERT_ID();
""", new { Mailbox = NotificationImapIdentity.Hash("mailbox:" + suffix), Key = NotificationImapIdentity.Hash("message:" + suffix), Message = suffix + "@example.invalid" });
        var bytes = Encoding.ASCII.GetBytes("%PDF-1.7\nSynthetic inbound immutable file.");
        using var buffer = new MemoryStream(bytes);
        var file = new FormFile(buffer, 0, bytes.Length, "file", "incoming.pdf") { Headers = new HeaderDictionary(), ContentType = "application/pdf" };
        var id = await attachments.StoreIncomingMailFileAsync(incomingId, 0, "1.2", file, CancellationToken.None);
        var repeated = await attachments.StoreIncomingMailFileAsync(incomingId, 0, "1.2", file, CancellationToken.None);
        Assert.Equal(id, repeated);
        Assert.Equal(employeeCount, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM employees WHERE ClientId=0"));
        var stored = await db.QuerySingleAsync<(string Entity, long EntityId, int ClientId, Guid PublicId)>("SELECT entity_type Entity,entity_id EntityId,client_id ClientId,public_id PublicId FROM entity_attachments WHERE id=@Id", new { Id = id });
        Assert.Equal("COMMUNICATION_INCOMING_MAIL", stored.Entity); Assert.Equal(incomingId, stored.EntityId); Assert.Equal(0, stored.ClientId);
        await db.ExecuteAsync("INSERT INTO notification_incoming_mail_attachments(IncomingMailId,PartKey,EntityAttachmentId,FileName,MimeType,SizeBytes,Status) VALUES(@Incoming,'1.2',@Attachment,'incoming.pdf','application/pdf',@Size,'Saved')", new { Incoming = incomingId, Attachment = id, Size = bytes.Length });
        var admin = new AuthUser { Id = 1, IsActive = true, ClientAccessMode = "Legacy", Permissions = ["settings.manage"] };
        Assert.NotNull((await attachments.GetForContentAsync(stored.PublicId, admin, "Preview", "local", "test")).Attachment);
        var selected = new AuthUser { Id = 1, IsActive = true, ClientAccessMode = "Selected", AssignedClientIds = [55], Permissions = ["settings.manage"] };
        Assert.Null((await attachments.GetForContentAsync(stored.PublicId, selected, "Preview", "local", "test")).Attachment);
        Assert.Null((await attachments.OpenMailboxAttachmentAsync(id, "Incoming", incomingId + 1, CancellationToken.None)).Handle);
        var opened = await attachments.OpenMailboxAttachmentAsync(id, "Incoming", incomingId, CancellationToken.None);
        Assert.NotNull(opened.Handle);
        await using (opened.Handle!)
        {
            using var actual = new MemoryStream(); await opened.Handle.Stream.CopyToAsync(actual);
            Assert.Equal(bytes, actual.ToArray());
        }
        using var changedBuffer = new MemoryStream(Encoding.ASCII.GetBytes("%PDF-1.7\nChanged source.") );
        var changed = new FormFile(changedBuffer, 0, changedBuffer.Length, "file", "incoming.pdf") { Headers = new HeaderDictionary(), ContentType = "application/pdf" };
        await Assert.ThrowsAsync<IncomingMailFileRejectedException>(() => attachments.StoreIncomingMailFileAsync(incomingId, 0, "1.2", changed, CancellationToken.None));
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM entity_attachments WHERE entity_type='COMMUNICATION_INCOMING_MAIL' AND entity_id=@Id", new { Id = incomingId }));

        // Employee Communication remains an independent, client-scoped consumer.
        // Its view permission grants only files on its exact inbound message.
        var client = await db.ExecuteScalarAsync<int>("INSERT INTO clients(Name,Code,IsActive) VALUES(@Name,@Code,TRUE);SELECT LAST_INSERT_ID();", new { Name = "Incoming employee fixture " + suffix, Code = "EMPMAIL_" + suffix[..12] });
        var employee = await db.ExecuteScalarAsync<int>("INSERT INTO employees(ClientId,EmployeeCode,FirstName,LastName,SalaryJson,PersonalJson,PaymentJson) VALUES(@Client,@Code,'Synthetic','Mail employee','{}','{}','{}');SELECT LAST_INSERT_ID();", new { Client = client, Code = "MAIL_" + suffix });
        async Task<(long Incoming, long Attachment, Guid PublicId)> ScopedFile(string key)
        {
            var incoming = await db.ExecuteScalarAsync<long>("""
INSERT INTO notification_incoming_mail(MailboxKey,MessageKey,MessageId,Sender,Subject,BodyText,ReceivedAt,ClientId,BodyStatus,AttachmentStatus)
VALUES(@Mailbox,@Key,@Message,'employee@example.invalid','Employee reply','Synthetic body',UTC_TIMESTAMP(),@Client,'Saved','Saved');SELECT LAST_INSERT_ID();
""", new { Mailbox = NotificationImapIdentity.Hash("employee:" + suffix), Key = NotificationImapIdentity.Hash(key + suffix), Message = key + suffix + "@example.invalid", Client = client });
            using var scopedBytes = new MemoryStream(bytes);
            var scopedFile = new FormFile(scopedBytes, 0, bytes.Length, "file", "employee.pdf") { Headers = new HeaderDictionary(), ContentType = "application/pdf" };
            var attachment = await attachments.StoreIncomingMailFileAsync(incoming, client, "1.2", scopedFile, CancellationToken.None);
            await db.ExecuteAsync("INSERT INTO notification_incoming_mail_attachments(IncomingMailId,PartKey,EntityAttachmentId,FileName,MimeType,SizeBytes,Status) VALUES(@Incoming,'1.2',@Attachment,'employee.pdf','application/pdf',@Size,'Saved')", new { Incoming = incoming, Attachment = attachment, Size = bytes.Length });
            return (incoming, attachment, await db.ExecuteScalarAsync<Guid>("SELECT public_id FROM entity_attachments WHERE id=@Id", new { Id = attachment }));
        }
        var employeeFile = await ScopedFile("linked");
        var unrelatedFile = await ScopedFile("unrelated");
        var conversation = await db.ExecuteScalarAsync<long>("INSERT INTO employee_communication_conversations(ClientId,EmployeeId,Channel,Destination) VALUES(@Client,@Employee,'Email','employee@example.invalid');SELECT LAST_INSERT_ID();", new { Client = client, Employee = employee });
        var message = await db.ExecuteScalarAsync<long>("INSERT INTO employee_communication_messages(ConversationId,IncomingMailId,Direction,MessageType,Subject,Body,Status) VALUES(@Conversation,@Incoming,'Inbound','Text','Employee reply','Synthetic body','Received');SELECT LAST_INSERT_ID();", new { Conversation = conversation, Incoming = employeeFile.Incoming });
        await db.ExecuteAsync("INSERT INTO employee_communication_message_attachments(MessageId,EntityAttachmentId) VALUES(@Message,@Attachment)", new { Message = message, Attachment = employeeFile.Attachment });
        var employeeViewer = new AuthUser { Id = 1, IsActive = true, ClientAccessMode = "Selected", AssignedClientIds = [client], Permissions = ["employee.communication.view"] };
        Assert.NotNull((await attachments.GetForContentAsync(employeeFile.PublicId, employeeViewer, "Preview", "local", "test")).Attachment);
        Assert.Null((await attachments.GetForContentAsync(unrelatedFile.PublicId, employeeViewer, "Preview", "local", "test")).Attachment);
        employeeViewer.AssignedClientIds = [client + 10000];
        Assert.Null((await attachments.GetForContentAsync(employeeFile.PublicId, employeeViewer, "Preview", "local", "test")).Attachment);
        employeeViewer.AssignedClientIds = [client]; employeeViewer.Permissions = ["employees.manage"];
        Assert.Null((await attachments.GetForContentAsync(employeeFile.PublicId, employeeViewer, "Preview", "local", "test")).Attachment);
    }

    private sealed class TestEnvironment : IWebHostEnvironment
    {
        public string ApplicationName { get; set; } = "Incoming synthetic tests";
        public string EnvironmentName { get; set; } = "Testing";
        public string ContentRootPath { get; set; } = "";
        public string WebRootPath { get; set; } = "";
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
        public IFileProvider WebRootFileProvider { get; set; } = new NullFileProvider();
    }
}
