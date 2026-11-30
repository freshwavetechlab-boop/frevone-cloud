using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;
using Dapper;
using MailKit.Net.Smtp;
using MailKit.Security;
using MimeKit;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class NotificationRepository(IConfiguration configuration, AttachmentRepository attachmentRepository, NotificationAutomationRepository automation, ILogger<NotificationRepository> logger, EngineRuntimeMonitor? engineMonitor = null)
{
    private static readonly JsonSerializerOptions JsonOptions = new() { PropertyNameCaseInsensitive = true };
    private bool DeliverySuppressed => configuration.GetValue<bool>("OutboundDelivery:Suppressed");
    private MySqlConnection Db() => new(configuration.GetConnectionString("Default"));

    public async Task InitializeAsync()
    {
        await using var db = Db();
        await db.OpenAsync();
        await db.ExecuteAsync(@"
CREATE TABLE IF NOT EXISTS notification_smtp_settings (
    Id TINYINT PRIMARY KEY,
    IsEnabled BOOLEAN NOT NULL DEFAULT FALSE,
    DeliveryPaused BOOLEAN NOT NULL DEFAULT FALSE,
    Host VARCHAR(220) NOT NULL DEFAULT '',
    Port INT NOT NULL DEFAULT 587,
    UserName VARCHAR(220) NOT NULL DEFAULT '',
    Password VARCHAR(500) NOT NULL DEFAULT '',
    EnableSsl BOOLEAN NOT NULL DEFAULT TRUE,
    FromEmail VARCHAR(220) NOT NULL DEFAULT '',
    FromName VARCHAR(220) NOT NULL DEFAULT '',
    UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS notification_templates (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    Code VARCHAR(120) NOT NULL,
    Name VARCHAR(220) NOT NULL,
    SubjectTemplate VARCHAR(500) NOT NULL,
    BodyTemplate MEDIUMTEXT NOT NULL,
    IsHtml BOOLEAN NOT NULL DEFAULT TRUE,
    IsActive BOOLEAN NOT NULL DEFAULT TRUE,
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY UX_NotificationTemplate_Code (Code),
    INDEX IX_NotificationTemplate_Active (IsActive)
);
CREATE TABLE IF NOT EXISTS notification_rules (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    Name VARCHAR(220) NOT NULL,
    EventCode VARCHAR(120) NOT NULL,
    ClientId INT NULL,
    TemplateId BIGINT NOT NULL,
    IsEnabled BOOLEAN NOT NULL DEFAULT TRUE,
    ConditionJson JSON NOT NULL,
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX IX_NotificationRules_Event (EventCode, ClientId, IsEnabled)
);
CREATE TABLE IF NOT EXISTS notification_recipients (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    RuleId BIGINT NOT NULL,
    RecipientType VARCHAR(10) NOT NULL DEFAULT 'To',
    SourceType VARCHAR(40) NOT NULL DEFAULT 'StaticEmail',
    SourceValue VARCHAR(500) NOT NULL DEFAULT '',
    TableName VARCHAR(120) NOT NULL DEFAULT '',
    MatchColumn VARCHAR(120) NOT NULL DEFAULT '',
    MatchValueSource VARCHAR(120) NOT NULL DEFAULT 'resourceId',
    EmailColumn VARCHAR(120) NOT NULL DEFAULT '',
    IsActive BOOLEAN NOT NULL DEFAULT TRUE,
    INDEX IX_NotificationRecipients_Rule (RuleId, IsActive)
);
CREATE TABLE IF NOT EXISTS notification_parameter_mappings (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    RuleId BIGINT NOT NULL,
    ParameterName VARCHAR(120) NOT NULL,
    SourceType VARCHAR(40) NOT NULL DEFAULT 'Payload',
    PayloadPath VARCHAR(200) NOT NULL DEFAULT '',
    TableName VARCHAR(120) NOT NULL DEFAULT '',
    MatchColumn VARCHAR(120) NOT NULL DEFAULT '',
    MatchValueSource VARCHAR(120) NOT NULL DEFAULT 'resourceId',
    ValueColumn VARCHAR(120) NOT NULL DEFAULT '',
    DefaultValue VARCHAR(1000) NOT NULL DEFAULT '',
    IsActive BOOLEAN NOT NULL DEFAULT TRUE,
    INDEX IX_NotificationParameters_Rule (RuleId, IsActive)
);
CREATE TABLE IF NOT EXISTS notification_queue (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    RuleId BIGINT NULL,
    EventCode VARCHAR(120) NOT NULL,
    ResourceType VARCHAR(100) NOT NULL,
    ResourceId VARCHAR(120) NOT NULL,
    ClientId INT NULL,
    ToJson JSON NOT NULL,
    CcJson JSON NOT NULL,
    BccJson JSON NOT NULL,
    Subject VARCHAR(500) NOT NULL,
    BodyHtml MEDIUMTEXT NOT NULL,
    Status VARCHAR(30) NOT NULL DEFAULT 'Pending',
    RetryCount INT NOT NULL DEFAULT 0,
    ErrorMessage TEXT NULL,
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    SentAt DATETIME NULL,
    INDEX IX_NotificationQueue_Status (Status, CreatedAt),
    INDEX IX_NotificationQueue_Resource (ResourceType, ResourceId)
);
CREATE TABLE IF NOT EXISTS notification_logs (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    QueueId BIGINT NOT NULL,
    EventCode VARCHAR(120) NOT NULL,
    ResourceType VARCHAR(100) NOT NULL,
    ResourceId VARCHAR(120) NOT NULL,
    Recipient VARCHAR(220) NOT NULL,
    Status VARCHAR(30) NOT NULL,
    ProviderMessageId VARCHAR(220) NOT NULL DEFAULT '',
    ErrorMessage TEXT NULL,
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX IX_NotificationLogs_Queue (QueueId),
    INDEX IX_NotificationLogs_Resource (ResourceType, ResourceId)
);
CREATE TABLE IF NOT EXISTS notification_queue_attachments (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    QueueId BIGINT NOT NULL,
    EntityAttachmentId BIGINT NOT NULL,
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY UX_NotificationQueueAttachment (QueueId, EntityAttachmentId),
    INDEX IX_NotificationQueueAttachment_Entity (EntityAttachmentId),
    CONSTRAINT FK_NotificationQueueAttachment_Queue FOREIGN KEY (QueueId) REFERENCES notification_queue(Id) ON DELETE CASCADE,
    CONSTRAINT FK_NotificationQueueAttachment_Entity FOREIGN KEY (EntityAttachmentId) REFERENCES entity_attachments(id)
);");
        await EnsureForeignKeyAsync(db, "notification_queue_attachments", "FK_NotificationQueueAttachment_Queue", "FOREIGN KEY (QueueId) REFERENCES notification_queue(Id) ON DELETE CASCADE");
        await EnsureForeignKeyAsync(db, "notification_queue_attachments", "FK_NotificationQueueAttachment_Entity", "FOREIGN KEY (EntityAttachmentId) REFERENCES entity_attachments(id)");
        await EnsureColumnAsync(db, "notification_smtp_settings", "DeliveryPaused", "BOOLEAN NOT NULL DEFAULT FALSE AFTER IsEnabled");
        await db.ExecuteAsync(@"INSERT INTO notification_smtp_settings (Id,IsEnabled,DeliveryPaused,Host,Port,UserName,Password,EnableSsl,FromEmail,FromName)
VALUES (1,FALSE,FALSE,'',587,'','',TRUE,'','')
ON DUPLICATE KEY UPDATE Id=Id;");
        await InitializeImapAsync();
        await EnsureDefaultsAsync(db);
    }

    public async Task<NotificationSetup> GetSetupAsync()
    {
        await using var db = Db();
        await db.OpenAsync();
        var setup = new NotificationSetup
        {
            Smtp = await db.QueryFirstOrDefaultAsync<NotificationSmtpSetting>("SELECT * FROM notification_smtp_settings WHERE Id=1") ?? new NotificationSmtpSetting(),
            Templates = (await db.QueryAsync<NotificationTemplate>("SELECT * FROM notification_templates ORDER BY IsActive DESC, Name")).ToList(),
            Rules = (await db.QueryAsync<NotificationRule>(@"SELECT r.*,COALESCE(c.Name,'All clients') ClientName,COALESCE(t.Name,'') TemplateName
FROM notification_rules r LEFT JOIN clients c ON c.Id=r.ClientId LEFT JOIN notification_templates t ON t.Id=r.TemplateId ORDER BY r.IsEnabled DESC,r.EventCode,r.Name")).ToList(),
            Queue = (await db.QueryAsync<NotificationQueueItem>("SELECT * FROM notification_queue ORDER BY CreatedAt DESC LIMIT 200")).ToList(),
            Logs = (await db.QueryAsync<NotificationLog>("SELECT * FROM notification_logs ORDER BY CreatedAt DESC LIMIT 300")).ToList()
        };
        var recipients = (await db.QueryAsync<NotificationRecipient>("SELECT * FROM notification_recipients ORDER BY RecipientType,Id")).ToList();
        var parameters = (await db.QueryAsync<NotificationParameterMapping>("SELECT * FROM notification_parameter_mappings ORDER BY ParameterName,Id")).ToList();
        foreach (var rule in setup.Rules)
        {
            rule.Recipients = recipients.Where(item => item.RuleId == rule.Id).ToList();
            rule.Parameters = parameters.Where(item => item.RuleId == rule.Id).ToList();
        }
        return setup;
    }

    public async Task<NotificationSmtpSetting> SaveSmtpAsync(NotificationSmtpSetting request)
    {
        await using var db = Db();
        await db.OpenAsync();
        await EnsureColumnAsync(db, "notification_smtp_settings", "DeliveryPaused", "BOOLEAN NOT NULL DEFAULT FALSE AFTER IsEnabled");
        if (request.ImapEnabled) ValidateImap(request);
        await db.ExecuteAsync(@"INSERT INTO notification_smtp_settings (Id,IsEnabled,DeliveryPaused,Host,Port,UserName,Password,EnableSsl,FromEmail,FromName,ImapEnabled,ImapHost,ImapPort,ImapFolder)
VALUES (1,@IsEnabled,@DeliveryPaused,@Host,@Port,@UserName,@Password,@EnableSsl,@FromEmail,@FromName,@ImapEnabled,@ImapHost,@ImapPort,@ImapFolder)
ON DUPLICATE KEY UPDATE IsEnabled=@IsEnabled,DeliveryPaused=@DeliveryPaused,Host=@Host,Port=@Port,UserName=@UserName,Password=@Password,EnableSsl=@EnableSsl,FromEmail=@FromEmail,FromName=@FromName,
ImapEnabled=@ImapEnabled,ImapHost=@ImapHost,ImapPort=@ImapPort,ImapFolder=@ImapFolder,ImapLastSyncAt=NULL", NormalizeSmtp(request));
        return await db.QuerySingleAsync<NotificationSmtpSetting>("SELECT * FROM notification_smtp_settings WHERE Id=1");
    }

    public async Task<NotificationTemplate> SaveTemplateAsync(NotificationTemplate request)
    {
        await using var db = Db();
        await db.OpenAsync();
        var data = new { request.Id, Code = CleanCode(request.Code), Name = request.Name.Trim(), request.SubjectTemplate, request.BodyTemplate, request.IsHtml, request.IsActive };
        if (string.IsNullOrWhiteSpace(data.Code) || string.IsNullOrWhiteSpace(data.Name) || string.IsNullOrWhiteSpace(data.SubjectTemplate))
            throw new InvalidOperationException("Template code, name, and subject are required.");
        if (request.Id == 0)
        {
            var id = await db.ExecuteScalarAsync<long>(@"INSERT INTO notification_templates (Code,Name,SubjectTemplate,BodyTemplate,IsHtml,IsActive)
VALUES (@Code,@Name,@SubjectTemplate,@BodyTemplate,@IsHtml,@IsActive)
ON DUPLICATE KEY UPDATE Name=VALUES(Name),SubjectTemplate=VALUES(SubjectTemplate),BodyTemplate=VALUES(BodyTemplate),IsHtml=VALUES(IsHtml),IsActive=VALUES(IsActive);
SELECT Id FROM notification_templates WHERE Code=@Code;", data);
            request.Id = id;
        }
        else
        {
            await db.ExecuteAsync(@"UPDATE notification_templates SET Code=@Code,Name=@Name,SubjectTemplate=@SubjectTemplate,BodyTemplate=@BodyTemplate,IsHtml=@IsHtml,IsActive=@IsActive WHERE Id=@Id", data);
        }
        return await db.QuerySingleAsync<NotificationTemplate>("SELECT * FROM notification_templates WHERE Id=@Id", new { request.Id });
    }

    public async Task<NotificationRule> SaveRuleAsync(NotificationRule request)
    {
        await using var db = Db();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync();
        var data = new { request.Id, Name = request.Name.Trim(), EventCode = CleanCode(request.EventCode), request.ClientId, request.TemplateId, request.IsEnabled, ConditionJson = string.IsNullOrWhiteSpace(request.ConditionJson) ? "{}" : request.ConditionJson };
        if (string.IsNullOrWhiteSpace(data.Name) || string.IsNullOrWhiteSpace(data.EventCode) || data.TemplateId <= 0)
            throw new InvalidOperationException("Rule name, event, and template are required.");
        if (request.Id == 0)
            request.Id = await db.ExecuteScalarAsync<long>("INSERT INTO notification_rules (Name,EventCode,ClientId,TemplateId,IsEnabled,ConditionJson) VALUES (@Name,@EventCode,@ClientId,@TemplateId,@IsEnabled,@ConditionJson);SELECT LAST_INSERT_ID();", data, tx);
        else
            await db.ExecuteAsync("UPDATE notification_rules SET Name=@Name,EventCode=@EventCode,ClientId=@ClientId,TemplateId=@TemplateId,IsEnabled=@IsEnabled,ConditionJson=@ConditionJson WHERE Id=@Id", data, tx);

        await db.ExecuteAsync("DELETE FROM notification_recipients WHERE RuleId=@RuleId;DELETE FROM notification_parameter_mappings WHERE RuleId=@RuleId;", new { RuleId = request.Id }, tx);
        foreach (var recipient in request.Recipients.Where(item => item.IsActive))
            await db.ExecuteAsync(@"INSERT INTO notification_recipients (RuleId,RecipientType,SourceType,SourceValue,TableName,MatchColumn,MatchValueSource,EmailColumn,IsActive)
VALUES (@RuleId,@RecipientType,@SourceType,@SourceValue,@TableName,@MatchColumn,@MatchValueSource,@EmailColumn,@IsActive)", new { RuleId = request.Id, RecipientType = CleanRecipientType(recipient.RecipientType), recipient.SourceType, recipient.SourceValue, recipient.TableName, recipient.MatchColumn, recipient.MatchValueSource, recipient.EmailColumn, recipient.IsActive }, tx);
        foreach (var parameter in request.Parameters.Where(item => item.IsActive && !string.IsNullOrWhiteSpace(item.ParameterName)))
            await db.ExecuteAsync(@"INSERT INTO notification_parameter_mappings (RuleId,ParameterName,SourceType,PayloadPath,TableName,MatchColumn,MatchValueSource,ValueColumn,DefaultValue,IsActive)
VALUES (@RuleId,@ParameterName,@SourceType,@PayloadPath,@TableName,@MatchColumn,@MatchValueSource,@ValueColumn,@DefaultValue,@IsActive)", new { RuleId = request.Id, ParameterName = parameter.ParameterName.Trim(), parameter.SourceType, parameter.PayloadPath, parameter.TableName, parameter.MatchColumn, parameter.MatchValueSource, parameter.ValueColumn, parameter.DefaultValue, parameter.IsActive }, tx);
        await tx.CommitAsync();
        return (await GetSetupAsync()).Rules.First(item => item.Id == request.Id);
    }

    public async Task PublishEventAsync(NotificationEvent notificationEvent)
    {
        if (DeliverySuppressed) return;
        if (string.IsNullOrWhiteSpace(notificationEvent.EventCode) || string.IsNullOrWhiteSpace(notificationEvent.ResourceType) || string.IsNullOrWhiteSpace(notificationEvent.ResourceId))
            return;
        try
        {
            await using var db = Db();
            await db.OpenAsync();
            var rules = (await db.QueryAsync<NotificationRule>(@"SELECT r.*,COALESCE(c.Name,'All clients') ClientName,COALESCE(t.Name,'') TemplateName
FROM notification_rules r LEFT JOIN clients c ON c.Id=r.ClientId LEFT JOIN notification_templates t ON t.Id=r.TemplateId
WHERE r.IsEnabled=TRUE AND r.EventCode=@EventCode AND (r.ClientId IS NULL OR r.ClientId=@ClientId)
ORDER BY r.ClientId IS NULL, r.Id", new { EventCode = CleanCode(notificationEvent.EventCode), notificationEvent.ClientId })).ToList();
            if (rules.Count == 0) return;
            var recipients = (await db.QueryAsync<NotificationRecipient>("SELECT * FROM notification_recipients WHERE RuleId IN @Ids AND IsActive=TRUE", new { Ids = rules.Select(item => item.Id).ToArray() })).ToList();
            var parameters = (await db.QueryAsync<NotificationParameterMapping>("SELECT * FROM notification_parameter_mappings WHERE RuleId IN @Ids AND IsActive=TRUE", new { Ids = rules.Select(item => item.Id).ToArray() })).ToList();
            var templates = (await db.QueryAsync<NotificationTemplate>("SELECT * FROM notification_templates WHERE Id IN @Ids AND IsActive=TRUE", new { Ids = rules.Select(item => item.TemplateId).Distinct().ToArray() })).ToDictionary(item => item.Id);
            foreach (var rule in rules)
            {
                if (!templates.TryGetValue(rule.TemplateId, out var template)) continue;
                rule.Recipients = recipients.Where(item => item.RuleId == rule.Id).ToList();
                rule.Parameters = parameters.Where(item => item.RuleId == rule.Id).ToList();
                await QueueRuleAsync(db, notificationEvent, rule, template);
            }
        }
        catch (Exception exception)
        {
            logger.LogError(exception, "Notification event publish failed for {EventCode} {ResourceType} {ResourceId}.", notificationEvent.EventCode, notificationEvent.ResourceType, notificationEvent.ResourceId);
        }
    }

    public async Task<(bool Sent, string Error)> SendDirectAsync(
        string recipientEmail,
        string subject,
        string bodyHtml,
        NotificationEvent notificationEvent,
        CancellationToken cancellationToken = default)
    {
        if (DeliverySuppressed)
            return (false, "Outbound delivery is suppressed for this application instance.");
        if (!MailboxAddress.TryParse((recipientEmail ?? "").Trim(), out var mailbox))
            return (false, "The recipient email address is invalid.");
        if (string.IsNullOrWhiteSpace(subject) || string.IsNullOrWhiteSpace(bodyHtml))
            return (false, "The email subject and content are required.");

        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var smtp = await db.QueryFirstOrDefaultAsync<NotificationSmtpSetting>("SELECT * FROM notification_smtp_settings WHERE Id=1") ?? new NotificationSmtpSetting();
        if (!smtp.IsEnabled || smtp.DeliveryPaused || string.IsNullOrWhiteSpace(smtp.Host) || string.IsNullOrWhiteSpace(smtp.FromEmail))
            return (false, "Email delivery is not configured or is currently paused.");

        var eventCode = CleanCode(string.IsNullOrWhiteSpace(notificationEvent.EventCode) ? "SYSTEM_EMAIL" : notificationEvent.EventCode);
        var queueId = await db.ExecuteScalarAsync<long>(@"INSERT INTO notification_queue
(RuleId,EventCode,ResourceType,ResourceId,ClientId,ToJson,CcJson,BccJson,Subject,BodyHtml,Status)
VALUES (NULL,@EventCode,@ResourceType,@ResourceId,@ClientId,@ToJson,'[]','[]',@Subject,@BodyHtml,'Processing');
SELECT LAST_INSERT_ID();", new
        {
            EventCode = eventCode,
            ResourceType = string.IsNullOrWhiteSpace(notificationEvent.ResourceType) ? "System" : notificationEvent.ResourceType,
            ResourceId = string.IsNullOrWhiteSpace(notificationEvent.ResourceId) ? "DIRECT" : notificationEvent.ResourceId,
            notificationEvent.ClientId,
            ToJson = JsonSerializer.Serialize(new[] { mailbox.Address }),
            Subject = subject.Trim(),
            BodyHtml = bodyHtml
        });
        var row = await db.QueryFirstAsync<NotificationQueueItem>("SELECT * FROM notification_queue WHERE Id=@Id", new { Id = queueId });
        try
        {
            var delivery = await SendAsync(db, smtp, row, cancellationToken);
            await db.ExecuteAsync("UPDATE notification_queue SET Status='Sent',SentAt=UTC_TIMESTAMP(),ErrorMessage=@Warning WHERE Id=@Id", new { Id = queueId, Warning = delivery.SentCopyWarning });
            await WriteLogsAsync(db, row, "Sent", delivery.SentCopyWarning, delivery.MessageId);
            await WriteSentCopyReceiptAsync(db, row, delivery);
            return (true, "");
        }
        catch (Exception exception)
        {
            await db.ExecuteAsync("UPDATE notification_queue SET Status='Failed',RetryCount=RetryCount+1,ErrorMessage=@Error WHERE Id=@Id", new { Id = queueId, Error = exception.Message });
            await WriteLogsAsync(db, row, "Failed", exception.Message);
            logger.LogWarning(exception, "Direct notification {QueueId} failed.", queueId);
            return (false, "The email could not be delivered. Please retry shortly.");
        }
    }

    public async Task<(bool Queued, string Error)> QueueDirectAsync(
        string recipientEmail,
        string subject,
        string bodyHtml,
        NotificationEvent notificationEvent,
        CancellationToken cancellationToken = default)
    {
        var result = await QueueDirectWithHeadersAsync(recipientEmail, subject, bodyHtml, notificationEvent,
            cancellationToken: cancellationToken);
        return (result.QueueId.HasValue, result.Error);
    }

    public async Task<(long? QueueId, string Error)> QueueDirectWithHeadersAsync(
        string recipientEmail,
        string subject,
        string bodyHtml,
        NotificationEvent notificationEvent,
        IReadOnlyList<string>? cc = null,
        IReadOnlyList<string>? bcc = null,
        IReadOnlyList<long>? attachmentIds = null,
        Func<MySqlConnection, MySqlTransaction, long, Task>? onQueued = null,
        CancellationToken cancellationToken = default)
    {
        if (DeliverySuppressed)
            return (null, "Outbound delivery is suppressed for this application instance.");
        (string To, List<string> Cc, List<string> Bcc) recipients;
        try { recipients = NormalizeDirectRecipients(recipientEmail, cc, bcc); }
        catch (InvalidOperationException exception) { return (null, exception.Message); }
        if (string.IsNullOrWhiteSpace(subject) || string.IsNullOrWhiteSpace(bodyHtml))
            return (null, "The email subject and content are required.");
        if (attachmentIds?.Any(id => id <= 0) == true)
            return (null, "An email attachment reference is invalid.");

        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var smtpReady = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM notification_smtp_settings
WHERE Id=1 AND IsEnabled=TRUE AND DeliveryPaused=FALSE AND Host<>'' AND FromEmail<>''");
        if (smtpReady == 0)
            return (null, "Email delivery is not configured or is currently paused.");

        var eventCode = CleanCode(string.IsNullOrWhiteSpace(notificationEvent.EventCode) ? "SYSTEM_EMAIL" : notificationEvent.EventCode);
        await using var tx = await db.BeginTransactionAsync(cancellationToken);
        await db.ExecuteAsync(@"INSERT INTO notification_queue
(RuleId,EventCode,ResourceType,ResourceId,ClientId,ToJson,CcJson,BccJson,Subject,BodyHtml,Status)
VALUES (NULL,@EventCode,@ResourceType,@ResourceId,@ClientId,@ToJson,@CcJson,@BccJson,@Subject,@BodyHtml,'Pending')", new
        {
            EventCode = eventCode,
            ResourceType = string.IsNullOrWhiteSpace(notificationEvent.ResourceType) ? "System" : notificationEvent.ResourceType,
            ResourceId = string.IsNullOrWhiteSpace(notificationEvent.ResourceId) ? "DIRECT" : notificationEvent.ResourceId,
            notificationEvent.ClientId,
            ToJson = JsonSerializer.Serialize(new[] { recipients.To }),
            CcJson = JsonSerializer.Serialize(recipients.Cc),
            BccJson = JsonSerializer.Serialize(recipients.Bcc),
            Subject = subject.Trim(),
            BodyHtml = bodyHtml
        }, tx);
        var queueId = await db.ExecuteScalarAsync<long>("SELECT LAST_INSERT_ID()", transaction: tx);
        foreach (var attachmentId in (attachmentIds ?? []).Distinct())
            await db.ExecuteAsync("INSERT INTO notification_queue_attachments(QueueId,EntityAttachmentId) VALUES(@QueueId,@AttachmentId)",
                new { QueueId = queueId, AttachmentId = attachmentId }, tx);
        if (onQueued is not null) await onQueued(db, tx, queueId);
        await tx.CommitAsync(cancellationToken);
        return (queueId, "");
    }

    internal static (string To, List<string> Cc, List<string> Bcc) NormalizeDirectRecipients(
        string recipientEmail, IReadOnlyList<string>? cc, IReadOnlyList<string>? bcc)
    {
        static string Address(string? value)
        {
            var input = (value ?? "").Trim();
            if (input.Length == 0 || input.IndexOfAny(['\r', '\n']) >= 0 || !MailboxAddress.TryParse(input, out var mailbox))
                throw new InvalidOperationException("An email recipient address is invalid.");
            return mailbox.Address;
        }
        if ((cc?.Count ?? 0) + (bcc?.Count ?? 0) > 100)
            throw new InvalidOperationException("Use at most 100 combined CC and BCC recipients.");
        var to = Address(recipientEmail);
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { to };
        var copies = (cc ?? []).Select(Address).Where(seen.Add).ToList();
        var blindCopies = (bcc ?? []).Select(Address).Where(seen.Add).ToList();
        return (to, copies, blindCopies);
    }

    public async Task<long?> QueueTemplateAsync(long templateId, string recipientEmail, NotificationEvent notificationEvent)
    {
        if (templateId <= 0 || string.IsNullOrWhiteSpace(recipientEmail)
            || !MailboxAddress.TryParse(recipientEmail.Trim(), out var mailbox)
            || string.IsNullOrWhiteSpace(notificationEvent.ResourceType)
            || string.IsNullOrWhiteSpace(notificationEvent.ResourceId)) return null;

        await using var db = Db();
        await db.OpenAsync();
        var template = await db.QueryFirstOrDefaultAsync<NotificationTemplate>(@"SELECT Id,TemplateCode Code,TemplateName Name,
SubjectTemplate,COALESCE(BodyTemplate,'') BodyTemplate,IsHtml,IsActive
FROM recruitment_templates
WHERE Id=@Id AND IsActive=TRUE AND (ClientId=0 OR ClientId=@ClientId)",
            new { Id = templateId, ClientId = notificationEvent.ClientId });
        if (template is null) return null;
        notificationEvent.EventCode = CleanCode(string.IsNullOrWhiteSpace(notificationEvent.EventCode)
            ? "RECRUITMENT_STAGE_ACTION" : notificationEvent.EventCode);
        var values = BuildBaseValues(notificationEvent);
        var id = await db.ExecuteScalarAsync<long>(@"INSERT INTO notification_queue
(RuleId,EventCode,ResourceType,ResourceId,ClientId,ToJson,CcJson,BccJson,Subject,BodyHtml,Status)
VALUES (NULL,@EventCode,@ResourceType,@ResourceId,@ClientId,@ToJson,'[]','[]',@Subject,@BodyHtml,@Status);
SELECT LAST_INSERT_ID();", new
        {
            notificationEvent.EventCode,
            notificationEvent.ResourceType,
            notificationEvent.ResourceId,
            notificationEvent.ClientId,
            ToJson = JsonSerializer.Serialize(new[] { mailbox.Address }),
            Subject = Render(template.SubjectTemplate, values),
            BodyHtml = Render(template.BodyTemplate, values),
            Status = DeliverySuppressed ? "Suppressed" : "Pending"
        });
        return id;
    }

    public async Task<int> ProcessPendingAsync(CancellationToken cancellationToken, long? queueId = null)
    {
        if (DeliverySuppressed) return 0;
        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var smtp = await db.QueryFirstOrDefaultAsync<NotificationSmtpSetting>("SELECT * FROM notification_smtp_settings WHERE Id=1") ?? new NotificationSmtpSetting();
        if (!smtp.IsEnabled || smtp.DeliveryPaused) return 0;
        var rows = (await db.QueryAsync<NotificationQueueItem>(@"SELECT * FROM notification_queue
WHERE (Status IN ('Pending','Retry') OR (EventCode IN (@ExcelEvent,@EmailRequestEvent,@EmailRequestPdfEvent) AND Status IN (@ExcelPending,@ExcelRetry)) OR (EventCode=@ExcelEvent AND Status IN (@CorrectedPending,@CorrectedRetry)) OR (EventCode=@OfferEvent AND Status IN (@OfferPending,@OfferRetry)) OR (EventCode=@RegisterEvent AND Status IN (@RegisterPending,@RegisterRetry))) AND RetryCount < 5
  AND (@QueueId IS NULL OR Id=@QueueId)
ORDER BY CreatedAt LIMIT 20", new { QueueId = queueId, ExcelEvent = ExcelPayslipEvent, EmailRequestEvent = ExcelPayslipEmailRequestEvent, EmailRequestPdfEvent = ExcelPayslipEmailRequestPdfEvent, ExcelPending = ExcelPayslipPendingStatus, ExcelRetry = ExcelPayslipRetryStatus, CorrectedPending = ExcelPayslipCorrectedPendingStatus, CorrectedRetry = ExcelPayslipCorrectedRetryStatus, OfferEvent=RosterOfferEvent,OfferPending=RosterOfferPending,OfferRetry=RosterOfferRetry, RegisterEvent=RegisterPdfEvent,RegisterPending=RegisterPdfPending,RegisterRetry=RegisterPdfRetry })).ToList();
        var count = 0;
        foreach (var row in rows)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var claimed = await db.ExecuteAsync(@"UPDATE notification_queue
SET Status='Processing'
WHERE Id=@Id AND (Status IN ('Pending','Retry') OR (EventCode IN (@ExcelEvent,@EmailRequestEvent,@EmailRequestPdfEvent) AND Status IN (@ExcelPending,@ExcelRetry)) OR (EventCode=@ExcelEvent AND Status IN (@CorrectedPending,@CorrectedRetry)) OR (EventCode=@OfferEvent AND Status IN (@OfferPending,@OfferRetry)) OR (EventCode=@RegisterEvent AND Status IN (@RegisterPending,@RegisterRetry))) AND RetryCount < 5",
                new { row.Id, ExcelEvent = ExcelPayslipEvent, EmailRequestEvent = ExcelPayslipEmailRequestEvent, EmailRequestPdfEvent = ExcelPayslipEmailRequestPdfEvent, ExcelPending = ExcelPayslipPendingStatus, ExcelRetry = ExcelPayslipRetryStatus, CorrectedPending = ExcelPayslipCorrectedPendingStatus, CorrectedRetry = ExcelPayslipCorrectedRetryStatus, OfferEvent=RosterOfferEvent,OfferPending=RosterOfferPending,OfferRetry=RosterOfferRetry,RegisterEvent=RegisterPdfEvent,RegisterPending=RegisterPdfPending,RegisterRetry=RegisterPdfRetry });
            if (claimed == 0) continue;

            var correctedDelivery = false;
            NotificationMailDeliveryResult? acceptedOfferDelivery = null;
            try
            {
                correctedDelivery = row.EventCode == ExcelPayslipEvent && await IsCorrectedExcelDeliveryAsync(db, row.Id);
                var delivery = await SendAsync(db, smtp, row, cancellationToken);
                if(row.EventCode==RosterOfferEvent || correctedDelivery || row.EventCode==RegisterPdfEvent || row.EventCode==CommunicationRepository.MailboxSendEvent)acceptedOfferDelivery=delivery;
                await db.ExecuteAsync("UPDATE notification_queue SET Status='Sent',SentAt=UTC_TIMESTAMP(),ErrorMessage=@Warning WHERE Id=@Id", new { row.Id, Warning = delivery.SentCopyWarning });
                await WriteLogsAsync(db, row, "Sent", delivery.SentCopyWarning, delivery.MessageId);
                await WriteSentCopyReceiptAsync(db, row, delivery);
                count++;
            }
            catch (Exception exception)
            {
                if(acceptedOfferDelivery is not null)
                {
                    await db.ExecuteAsync("UPDATE notification_queue SET Status='Sent',SentAt=COALESCE(SentAt,UTC_TIMESTAMP()),ErrorMessage=@Warning WHERE Id=@Id",new{row.Id,Warning=(correctedDelivery ? "SMTP accepted the corrected payslip email" : row.EventCode==RegisterPdfEvent ? "SMTP accepted the payroll payslip email" : "SMTP accepted the offer email")+", but a delivery receipt could not be saved. Do not resend. "+exception.Message});
                    logger.LogWarning(exception,"Notification {QueueId} was accepted; receipt failure will not retry the email.",row.Id);
                    continue;
                }
                var status = row.RetryCount + 1 >= 5 ? "Failed" : correctedDelivery ? ExcelPayslipCorrectedRetryStatus : row.EventCode==RegisterPdfEvent ? RegisterPdfRetry : row.EventCode==RosterOfferEvent?RosterOfferRetry:row.EventCode is ExcelPayslipEvent or ExcelPayslipEmailRequestEvent or ExcelPayslipEmailRequestPdfEvent ? ExcelPayslipRetryStatus : "Retry";
                await db.ExecuteAsync("UPDATE notification_queue SET Status=@Status,RetryCount=RetryCount+1,ErrorMessage=@Error WHERE Id=@Id", new { row.Id, Status = status, Error = exception.Message });
                await WriteLogsAsync(db, row, status, exception.Message);
                logger.LogWarning(exception, "Queued notification {QueueId} failed.", row.Id);
            }
        }
        return count;
    }

    public async Task RetryAsync(long id)
    {
        await using var db = Db();
        await db.OpenAsync();
        var queuedEvent = await db.QuerySingleOrDefaultAsync<(string EventCode, string ResourceType)>("SELECT EventCode,ResourceType FROM notification_queue WHERE Id=@id", new { id });
        if (queuedEvent is ("PAYSLIP.SEND", "PayRunEmployee"))
        {
            await db.ExecuteAsync(@"UPDATE notification_queue q JOIN payrunemployees p ON p.ClientId=q.ClientId AND CAST(p.Id AS CHAR)=q.ResourceId
SET q.Status='Pending',q.RetryCount=0,q.ErrorMessage='',q.SentAt=NULL WHERE q.Id=@id AND q.Status<>'Cancelled'", new { id });
            return;
        }
        var registerPdf = queuedEvent.EventCode == RegisterPdfEvent;
        if (registerPdf || await IsCorrectedExcelDeliveryAsync(db, id))
        {
            await db.ExecuteAsync(@"UPDATE notification_queue SET Status=@Pending,RetryCount=0,ErrorMessage=''
WHERE Id=@Id AND Status='Failed' AND SentAt IS NULL
AND NOT EXISTS(SELECT 1 FROM notification_logs l WHERE l.QueueId=@Id AND l.Status='Sent')",
                new { Id = id, Pending = registerPdf ? RegisterPdfPending : ExcelPayslipCorrectedPendingStatus });
            return;
        }
        await db.ExecuteAsync("UPDATE notification_queue SET Status=CASE WHEN EventCode=@OfferEvent THEN @OfferPending WHEN EventCode IN (@ExcelEvent,@EmailRequestEvent,@EmailRequestPdfEvent) THEN @ExcelPending ELSE 'Pending' END,RetryCount=0,ErrorMessage='',SentAt=NULL WHERE Id=@Id AND (EventCode<>@OfferEvent OR (Status='Failed' AND SentAt IS NULL AND NOT EXISTS(SELECT 1 FROM notification_logs l WHERE l.QueueId=@Id AND l.Status='Sent')))",
            new { Id = id, ExcelEvent = ExcelPayslipEvent, EmailRequestEvent = ExcelPayslipEmailRequestEvent, EmailRequestPdfEvent = ExcelPayslipEmailRequestPdfEvent, ExcelPending = ExcelPayslipPendingStatus,OfferEvent=RosterOfferEvent,OfferPending=RosterOfferPending });
    }

    public async Task<int> RetryAndProcessAsync(long id, CancellationToken cancellationToken)
    {
        await RetryAsync(id);
        return await ProcessPendingAsync(cancellationToken, id);
    }

    public async Task QueueTestAsync(NotificationTestRequest request, int actorUserId)
    {
        await using var db = Db();
        await db.OpenAsync();
        var rule = await db.QueryFirstOrDefaultAsync<NotificationRule>("SELECT * FROM notification_rules WHERE Id=@RuleId", request);
        if (rule is null) throw new InvalidOperationException("Notification rule not found.");
        rule.Recipients = [new NotificationRecipient { RecipientType = "To", SourceType = "StaticEmail", SourceValue = request.ToEmail, IsActive = true }];
        rule.Parameters = (await db.QueryAsync<NotificationParameterMapping>("SELECT * FROM notification_parameter_mappings WHERE RuleId=@RuleId AND IsActive=TRUE", request)).ToList();
        var template = await db.QueryFirstAsync<NotificationTemplate>("SELECT * FROM notification_templates WHERE Id=@TemplateId", new { rule.TemplateId });
        await QueueRuleAsync(db, new NotificationEvent { EventCode = rule.EventCode, ResourceType = "Test", ResourceId = "TEST", ActorUserId = actorUserId, ActorName = "Test User", ActorEmail = request.ToEmail, PayloadJson = "{\"test\":\"true\"}" }, rule, template);
    }

    private async Task QueueRuleAsync(MySqlConnection db, NotificationEvent evt, NotificationRule rule, NotificationTemplate template)
    {
        var values = BuildBaseValues(evt);
        foreach (var mapping in rule.Parameters)
            values[mapping.ParameterName] = await ResolveParameterAsync(db, mapping, evt, values);
        var to = await ResolveRecipientsAsync(db, rule.Recipients.Where(item => item.RecipientType.Equals("To", StringComparison.OrdinalIgnoreCase)), evt, values);
        var cc = await ResolveRecipientsAsync(db, rule.Recipients.Where(item => item.RecipientType.Equals("Cc", StringComparison.OrdinalIgnoreCase)), evt, values);
        var bcc = await ResolveRecipientsAsync(db, rule.Recipients.Where(item => item.RecipientType.Equals("Bcc", StringComparison.OrdinalIgnoreCase)), evt, values);
        if (to.Count == 0 && cc.Count == 0 && bcc.Count == 0)
        {
            await db.ExecuteAsync(@"INSERT INTO notification_queue (RuleId,EventCode,ResourceType,ResourceId,ClientId,ToJson,CcJson,BccJson,Subject,BodyHtml,Status,ErrorMessage)
VALUES (@RuleId,@EventCode,@ResourceType,@ResourceId,@ClientId,'[]','[]','[]',@Subject,@BodyHtml,'Failed','No recipients resolved.')", new { RuleId = rule.Id, evt.EventCode, evt.ResourceType, evt.ResourceId, evt.ClientId, Subject = Render(template.SubjectTemplate, values), BodyHtml = Render(template.BodyTemplate, values) });
            return;
        }
        await db.ExecuteAsync(@"INSERT INTO notification_queue (RuleId,EventCode,ResourceType,ResourceId,ClientId,ToJson,CcJson,BccJson,Subject,BodyHtml,Status)
VALUES (@RuleId,@EventCode,@ResourceType,@ResourceId,@ClientId,@ToJson,@CcJson,@BccJson,@Subject,@BodyHtml,'Pending')", new { RuleId = rule.Id, evt.EventCode, evt.ResourceType, evt.ResourceId, evt.ClientId, ToJson = JsonSerializer.Serialize(to), CcJson = JsonSerializer.Serialize(cc), BccJson = JsonSerializer.Serialize(bcc), Subject = Render(template.SubjectTemplate, values), BodyHtml = Render(template.BodyTemplate, values) });
    }

    private Dictionary<string, string> BuildBaseValues(NotificationEvent evt)
    {
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["eventCode"] = evt.EventCode,
            ["resourceType"] = evt.ResourceType,
            ["resourceId"] = evt.ResourceId,
            ["clientId"] = evt.ClientId?.ToString() ?? "",
            ["actorName"] = evt.ActorName,
            ["actorEmail"] = evt.ActorEmail,
            ["requestedBy"] = evt.ActorName,
            ["requestedByEmail"] = evt.ActorEmail,
            ["now"] = DateTime.Now.ToString("dd-MM-yyyy HH:mm")
        };
        using var document = ParseJson(evt.PayloadJson);
        if (document is not null) FlattenJson(document.RootElement, "", values);
        return values;
    }

    private async Task<string> ResolveParameterAsync(MySqlConnection db, NotificationParameterMapping mapping, NotificationEvent evt, Dictionary<string, string> values)
    {
        if (mapping.SourceType.Equals("Payload", StringComparison.OrdinalIgnoreCase))
            return ValueFromDictionary(values, mapping.PayloadPath, mapping.DefaultValue);
        if (!mapping.SourceType.Equals("Lookup", StringComparison.OrdinalIgnoreCase)) return mapping.DefaultValue;
        if (!Safe(mapping.TableName) || !Safe(mapping.MatchColumn) || !Safe(mapping.ValueColumn)) return mapping.DefaultValue;
        var matchValue = ResolveMatchValue(mapping.MatchValueSource, evt, values);
        if (string.IsNullOrWhiteSpace(matchValue)) return mapping.DefaultValue;
        return await db.ExecuteScalarAsync<string?>($"SELECT `{mapping.ValueColumn}` FROM `{mapping.TableName}` WHERE `{mapping.MatchColumn}`=@MatchValue LIMIT 1", new { MatchValue = matchValue }) ?? mapping.DefaultValue;
    }

    private async Task<List<string>> ResolveRecipientsAsync(MySqlConnection db, IEnumerable<NotificationRecipient> rows, NotificationEvent evt, Dictionary<string, string> values)
    {
        var emails = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var row in rows)
        {
            if (row.SourceType.Equals("StaticEmail", StringComparison.OrdinalIgnoreCase)) AddEmails(emails, row.SourceValue);
            else if (row.SourceType.Equals("RequestorEmail", StringComparison.OrdinalIgnoreCase)) AddEmails(emails, evt.ActorEmail);
            else if (row.SourceType.Equals("PayloadEmail", StringComparison.OrdinalIgnoreCase)) AddEmails(emails, ValueFromDictionary(values, row.SourceValue, ""));
            else if (row.SourceType.Equals("UserRole", StringComparison.OrdinalIgnoreCase))
            {
                var roleEmails = await db.QueryAsync<string>(@"SELECT DISTINCT u.Email FROM authusers u JOIN authuserroles ur ON ur.UserId=u.Id JOIN authroles r ON r.Id=ur.RoleId
WHERE u.IsActive=TRUE AND (r.Code=@Role OR r.Name=@Role) AND (@ClientId IS NULL OR u.ClientId IS NULL OR u.ClientId=@ClientId)", new { Role = row.SourceValue, evt.ClientId });
                foreach (var email in roleEmails) AddEmails(emails, email);
            }
            else if (row.SourceType.Equals("ReportingManager", StringComparison.OrdinalIgnoreCase))
            {
                var email = await ResolveReportingManagerEmailAsync(db, evt);
                AddEmails(emails, email ?? "");
            }
            else if (row.SourceType.Equals("Stakeholder", StringComparison.OrdinalIgnoreCase))
            {
                var stakeholderEmails = await automation.ResolveEmailsAsync(row.SourceValue, evt);
                foreach (var email in stakeholderEmails) AddEmails(emails, email);
            }
            else if (row.SourceType.Equals("Lookup", StringComparison.OrdinalIgnoreCase) && Safe(row.TableName) && Safe(row.MatchColumn) && Safe(row.EmailColumn))
            {
                var matchValue = ResolveMatchValue(row.MatchValueSource, evt, values);
                if (!string.IsNullOrWhiteSpace(matchValue))
                {
                    var email = await db.ExecuteScalarAsync<string?>($"SELECT `{row.EmailColumn}` FROM `{row.TableName}` WHERE `{row.MatchColumn}`=@MatchValue LIMIT 1", new { MatchValue = matchValue });
                    AddEmails(emails, email ?? "");
                }
            }
        }
        return emails.OrderBy(item => item).ToList();
    }

    private static async Task<string?> ResolveReportingManagerEmailAsync(MySqlConnection db, NotificationEvent evt)
    {
        if (evt.ResourceType.Equals("LeaveRequest", StringComparison.OrdinalIgnoreCase))
            return await db.ExecuteScalarAsync<string?>(@"SELECT managerUser.Email
FROM essleaverequests request
JOIN employees employee ON employee.Id=request.EmployeeId
JOIN authusers managerUser ON managerUser.IsActive=TRUE
LEFT JOIN employees manager ON manager.Id=employee.ReportingManagerId
WHERE request.Id=@ResourceId
  AND (managerUser.Id=employee.ReportingManagerUserId OR (COALESCE(employee.ReportingManagerUserId,0)=0 AND managerUser.EmployeeId=manager.Id))
  AND managerUser.Email <> ''
ORDER BY managerUser.Id
LIMIT 1", new { evt.ResourceId });

        if (evt.ResourceType.Equals("ExpenseClaim", StringComparison.OrdinalIgnoreCase))
            return await db.ExecuteScalarAsync<string?>(@"SELECT managerUser.Email
FROM ess_expense_claims request
JOIN employees employee ON employee.Id=request.EmployeeId
JOIN authusers managerUser ON managerUser.IsActive=TRUE
LEFT JOIN employees manager ON manager.Id=employee.ReportingManagerId
WHERE request.Id=@ResourceId
  AND (managerUser.Id=employee.ReportingManagerUserId OR (COALESCE(employee.ReportingManagerUserId,0)=0 AND managerUser.EmployeeId=manager.Id))
  AND managerUser.Email <> ''
ORDER BY managerUser.Id
LIMIT 1", new { evt.ResourceId });

        if (evt.ResourceType.Equals("Employee", StringComparison.OrdinalIgnoreCase) || evt.ResourceType.Equals("EmployeeAction", StringComparison.OrdinalIgnoreCase))
            return await db.ExecuteScalarAsync<string?>(@"SELECT managerUser.Email
FROM employees employee
JOIN authusers managerUser ON managerUser.IsActive=TRUE
LEFT JOIN employees manager ON manager.Id=employee.ReportingManagerId
WHERE employee.Id=@ResourceId
  AND (managerUser.Id=employee.ReportingManagerUserId OR (COALESCE(employee.ReportingManagerUserId,0)=0 AND managerUser.EmployeeId=manager.Id))
  AND managerUser.Email <> ''
ORDER BY managerUser.Id
LIMIT 1", new { evt.ResourceId });

        return null;
    }

    private static string ResolveMatchValue(string source, NotificationEvent evt, Dictionary<string, string> values)
    {
        if (source.Equals("resourceId", StringComparison.OrdinalIgnoreCase)) return evt.ResourceId;
        if (source.Equals("clientId", StringComparison.OrdinalIgnoreCase)) return evt.ClientId?.ToString() ?? "";
        return ValueFromDictionary(values, source, "");
    }

    private static string Render(string template, Dictionary<string, string> values) =>
        Regex.Replace(template ?? "", @"\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}", match => WebUtility.HtmlEncode(ValueFromDictionary(values, match.Groups[1].Value, "")));

    private static string ValueFromDictionary(Dictionary<string, string> values, string key, string fallback) =>
        string.IsNullOrWhiteSpace(key) ? fallback : values.TryGetValue(key, out var value) ? value : fallback;

    private static void FlattenJson(JsonElement element, string prefix, Dictionary<string, string> values)
    {
        if (element.ValueKind != JsonValueKind.Object) return;
        foreach (var property in element.EnumerateObject())
        {
            var key = string.IsNullOrWhiteSpace(prefix) ? property.Name : $"{prefix}.{property.Name}";
            if (property.Value.ValueKind == JsonValueKind.Object) FlattenJson(property.Value, key, values);
            else values[key] = property.Value.ValueKind == JsonValueKind.String ? property.Value.GetString() ?? "" : property.Value.GetRawText();
        }
    }

    private static JsonDocument? ParseJson(string json)
    {
        try { return JsonDocument.Parse(string.IsNullOrWhiteSpace(json) ? "{}" : json); }
        catch { return null; }
    }

    private async Task<NotificationMailDeliveryResult> SendAsync(MySqlConnection db, NotificationSmtpSetting smtp, NotificationQueueItem row, CancellationToken cancellationToken)
    {
        using var observation = engineMonitor?.Observe("notifications",new EngineActivityContext("Deliver queued email", "Task",row.Id.ToString(System.Globalization.CultureInfo.InvariantCulture)));
        var message = new MimeMessage();
        message.MessageId = MimeKit.Utils.MimeUtils.GenerateMessageId();
        message.From.Add(new MailboxAddress(string.IsNullOrWhiteSpace(smtp.FromName) ? smtp.FromEmail : smtp.FromName, smtp.FromEmail));
        foreach (var email in ReadEmailArray(row.ToJson)) message.To.Add(MailboxAddress.Parse(email));
        foreach (var email in ReadEmailArray(row.CcJson)) message.Cc.Add(MailboxAddress.Parse(email));
        foreach (var email in ReadEmailArray(row.BccJson)) message.Bcc.Add(MailboxAddress.Parse(email));
        if (message.To.Count == 0 && message.Cc.Count == 0 && message.Bcc.Count == 0) throw new InvalidOperationException("No recipients found.");
        message.Subject = row.Subject;
        await ConfigureCommunicationEmailThreadAsync(db,row,message);
        var builder = new BodyBuilder { HtmlBody = row.BodyHtml, TextBody = IncomingMailContent.PlainText(row.BodyHtml) };
        if (row.EventCode == "PAYSLIP.SEND")
            builder.Attachments.Add($"payslip-{row.ResourceId}.html", System.Text.Encoding.UTF8.GetBytes(row.BodyHtml), new ContentType("text", "html"));
        if (row.EventCode == RegisterPdfEvent)
            await AttachRegisterPayslipPdfAsync(db, row, builder);
        if (row.EventCode == RosterOfferEvent)
            await AttachReleasedOfferAsync(db,row,builder);
        else if(row.EventCode==CommunicationRepository.MailboxSendEvent)
            await AttachMailboxFilesAsync(db,row,builder);
        else if (row.EventCode == ExcelPayslipEvent)
            await AttachExcelPayslipPdfAsync(db, row, builder);
        else if (row.EventCode == ExcelPayslipEmailRequestPdfEvent)
            await AttachExcelPayslipEmailRequestPdfAsync(db, row, builder);
        else if (row.EventCode == ExcelPayslipEmailRequestEvent)
            EmbedExcelPayslipImages(builder);
        var openHandles = new List<AttachmentFileHandle>();
        try
        {
            var attachmentIds = (await db.QueryAsync<long>(@"SELECT EntityAttachmentId FROM notification_queue_attachments
WHERE QueueId=@QueueId ORDER BY Id", new { QueueId = row.Id })).ToList();
            foreach (var attachmentId in attachmentIds)
            {
                var (attachment, handle) = await attachmentRepository.OpenForSystemDeliveryAsync(attachmentId, cancellationToken,row.Id);
                if (attachment is null || handle is null)
                    throw new InvalidOperationException("A queued attachment is unavailable from secured storage.");
                openHandles.Add(handle);
                var contentType = ContentType.TryParse(attachment.DetectedMimeType, out var parsedContentType)
                    ? parsedContentType
                    : new ContentType("application", "octet-stream");
                builder.Attachments.Add(attachment.OriginalFileName, handle.Stream, contentType);
            }
            message.Body = builder.ToMessageBody();

            using var client = new SmtpClient();
            var socketOptions = smtp.EnableSsl
                ? smtp.Port == 465 ? SecureSocketOptions.SslOnConnect : SecureSocketOptions.StartTls
                : SecureSocketOptions.None;
            await client.ConnectAsync(smtp.Host, smtp.Port, socketOptions, cancellationToken);
            if (!string.IsNullOrWhiteSpace(smtp.UserName))
                await client.AuthenticateAsync(smtp.UserName, smtp.Password, cancellationToken);
            var delivery = await NotificationMailDelivery.SendAsync(smtp, message,
                async token => { await client.SendAsync(message, token); }, cancellationToken);
            if (delivery.SentCopyError is not null)
                logger.LogWarning(delivery.SentCopyError, "Notification {QueueId} was sent, but its mailbox Sent copy could not be saved; delivery will not be retried for this error.", row.Id);
            try { await client.DisconnectAsync(true, cancellationToken); }
            catch (Exception exception)
            {
                logger.LogWarning(exception, "Notification {QueueId} was already accepted by SMTP; disconnect failed without changing its delivery status.", row.Id);
            }
            if(observation is not null) observation.Succeeded = true;
            return delivery;
        }
        finally
        {
            foreach (var handle in openHandles)
            {
                try { await handle.DisposeAsync(); }
                catch (Exception exception) { logger.LogWarning(exception, "Notification {QueueId} attachment cleanup failed without changing its delivery outcome.", row.Id); }
            }
        }
    }

    private static string StripHtml(string html) =>
        WebUtility.HtmlDecode(Regex.Replace(html ?? "", "<[^>]+>", " ")).Trim();

    private async Task WriteSentCopyReceiptAsync(MySqlConnection db, NotificationQueueItem row, NotificationMailDeliveryResult delivery)
    {
        // Archival bookkeeping must never retry an already SMTP-accepted email.
        try { await WriteLogsAsync(db, row, "SentCopy" + delivery.SentCopyStatus, delivery.SentCopyWarning, delivery.MessageId); }
        catch (Exception exception) { logger.LogWarning(exception, "Sent-copy receipt for notification {QueueId} could not be recorded; SMTP delivery will not be repeated.", row.Id); }
    }

    private static async Task WriteLogsAsync(MySqlConnection db, NotificationQueueItem row, string status, string error, string messageId = "")
    {
        foreach (var email in ReadEmailArray(row.ToJson).Concat(ReadEmailArray(row.CcJson)).Concat(ReadEmailArray(row.BccJson)).Distinct(StringComparer.OrdinalIgnoreCase))
            await db.ExecuteAsync(@"INSERT INTO notification_logs (QueueId,EventCode,ResourceType,ResourceId,Recipient,Status,ErrorMessage,ProviderMessageId)
VALUES (@QueueId,@EventCode,@ResourceType,@ResourceId,@Recipient,@Status,@Error,@messageId)", new { QueueId = row.Id, row.EventCode, row.ResourceType, row.ResourceId, Recipient = email, Status = status, Error = error, messageId });
    }

    private static List<string> ReadEmailArray(string json)
    {
        try { return JsonSerializer.Deserialize<List<string>>(json, JsonOptions) ?? []; }
        catch { return []; }
    }

    private static void AddEmails(HashSet<string> emails, string value)
    {
        foreach (var email in (value ?? "").Split([',', ';', '\n'], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            if (Regex.IsMatch(email, @"^[^\s@]+@[^\s@]+\.[^\s@]+$")) emails.Add(email);
    }

    private static NotificationSmtpSetting NormalizeSmtp(NotificationSmtpSetting row) => new()
    {
        IsEnabled = row.IsEnabled,
        DeliveryPaused = row.DeliveryPaused,
        Host = row.Host.Trim(),
        Port = row.Port <= 0 ? 587 : row.Port,
        UserName = row.UserName.Trim(),
        Password = row.Password,
        EnableSsl = row.EnableSsl,
        FromEmail = row.FromEmail.Trim(),
        FromName = row.FromName.Trim(),
        ImapEnabled = row.ImapEnabled,
        ImapHost = row.ImapHost.Trim(),
        ImapPort = row.ImapPort,
        ImapFolder = row.ImapFolder.Trim()
    };

    private static async Task EnsureColumnAsync(MySqlConnection connection, string tableName, string columnName, string definition)
    {
        var exists = await connection.ExecuteScalarAsync<int>(@"SELECT COUNT(*)
FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = @TableName AND COLUMN_NAME = @ColumnName", new { TableName = tableName, ColumnName = columnName });
        if (exists == 0) await connection.ExecuteAsync($"ALTER TABLE `{tableName}` ADD COLUMN `{columnName}` {definition}");
    }

    private static async Task EnsureForeignKeyAsync(MySqlConnection connection, string tableName, string constraintName, string definition)
    {
        var exists = await connection.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS
WHERE CONSTRAINT_SCHEMA=DATABASE() AND TABLE_NAME=@TableName AND CONSTRAINT_NAME=@ConstraintName", new { TableName = tableName, ConstraintName = constraintName });
        if (exists == 0) await connection.ExecuteAsync($"ALTER TABLE `{tableName}` ADD CONSTRAINT `{constraintName}` {definition}");
    }

    private static string CleanCode(string value) => (value ?? "").Trim().ToUpperInvariant();
    private static string CleanRecipientType(string value) => value.Equals("Cc", StringComparison.OrdinalIgnoreCase) ? "Cc" : value.Equals("Bcc", StringComparison.OrdinalIgnoreCase) ? "Bcc" : "To";
    private static bool Safe(string value) => Regex.IsMatch(value ?? "", @"^[A-Za-z_][A-Za-z0-9_]*$");

    private static Task EnsureDefaultsAsync(MySqlConnection db) => db.ExecuteAsync(@"INSERT INTO notification_templates (Code,Name,SubjectTemplate,BodyTemplate,IsHtml,IsActive) VALUES
('PAYSLIP_SEND_DEFAULT','Payslip email','Payslip {{payPeriod}} - {{clientName}} - {{employeeCode}}','<p>Hello {{employeeName}},</p><p>Your payslip for {{payPeriod}} is below and attached as a printable HTML document.</p>{{payslipHtml}}',TRUE,TRUE),
('PAYRUN_LOCKED_DEFAULT','Payroll locked notification','Payroll {{resourceId}} is locked','<p>Payroll request <b>{{resourceId}}</b> has been submitted by {{requestedBy}}.</p><p>Event: {{eventCode}}</p>',TRUE,TRUE),
('LEAVE_REQUEST_DEFAULT','Leave request notification','Leave request {{resourceId}} submitted','<p>Leave request <b>{{resourceId}}</b> has been submitted by {{requestedBy}}.</p>',TRUE,TRUE),
('ESS_WELCOME_DEFAULT','ESS welcome onboarding','Welcome to Frevo One HR','<p>Hello {{employeeName}},</p><p>Your ESS portal login has been created.</p><p><b>Portal:</b> <a href=""{{essPortalUrl}"">{{essPortalUrl}}</a><br/><b>Login ID:</b> {{loginId}}<br/><b>Temporary password:</b> {{temporaryPassword}}</p><p>You will be asked to change this password on first login.</p>',TRUE,TRUE),
('EXPENSE_CLAIM_SUBMIT_DEFAULT','Expense claim submission','Expense claim {{resourceId}} submitted','<p>Expense claim <b>{{resourceId}}</b> has been submitted by {{requestedBy}}.</p><p>Use My Tasks to review the request.</p>',TRUE,TRUE),
('EXPENSE_CLAIM_ACTION_DEFAULT','Expense claim workflow action','Expense claim {{resourceId}} updated','<p>Expense claim <b>{{resourceId}}</b> has been updated.</p><p>Event: {{eventCode}}</p>',TRUE,TRUE)
ON DUPLICATE KEY UPDATE Name=VALUES(Name);

INSERT INTO notification_rules (Name,EventCode,ClientId,TemplateId,IsEnabled,ConditionJson)
SELECT 'Payslip email to employee','PAYSLIP.SEND',NULL,t.Id,TRUE,'{}'
FROM notification_templates t WHERE t.Code='PAYSLIP_SEND_DEFAULT'
AND NOT EXISTS (SELECT 1 FROM notification_rules r WHERE r.EventCode='PAYSLIP.SEND');

INSERT INTO notification_recipients (RuleId,RecipientType,SourceType,SourceValue,TableName,MatchColumn,MatchValueSource,EmailColumn,IsActive)
SELECT r.Id,'To','PayloadEmail','employeeEmail','','','resourceId','',TRUE
FROM notification_rules r WHERE r.EventCode='PAYSLIP.SEND' AND r.Name='Payslip email to employee'
AND NOT EXISTS (SELECT 1 FROM notification_recipients x WHERE x.RuleId=r.Id);

UPDATE notification_templates
SET BodyTemplate=REPLACE(BodyTemplate,'{{employeeEmail}}','{{loginId}}')
WHERE Code='ESS_WELCOME_DEFAULT' AND BodyTemplate LIKE '%Login ID:%{{employeeEmail}}%';

INSERT INTO notification_rules (Name,EventCode,ClientId,TemplateId,IsEnabled,ConditionJson)
SELECT 'ESS welcome email to employee','ESS.WELCOME',NULL,t.Id,TRUE,'{}'
FROM notification_templates t
WHERE t.Code='ESS_WELCOME_DEFAULT'
  AND NOT EXISTS (SELECT 1 FROM notification_rules r WHERE r.EventCode='ESS.WELCOME' AND r.Name='ESS welcome email to employee');

INSERT INTO notification_recipients (RuleId,RecipientType,SourceType,SourceValue,TableName,MatchColumn,MatchValueSource,EmailColumn,IsActive)
SELECT r.Id,'To','PayloadEmail','employeeEmail','','','resourceId','',TRUE
FROM notification_rules r
WHERE r.EventCode='ESS.WELCOME' AND r.Name='ESS welcome email to employee'
  AND NOT EXISTS (SELECT 1 FROM notification_recipients x WHERE x.RuleId=r.Id AND x.RecipientType='To' AND x.SourceType='PayloadEmail');

INSERT INTO notification_rules (Name,EventCode,ClientId,TemplateId,IsEnabled,ConditionJson)
SELECT 'Expense claim submission to manager','EXPENSE_CLAIM.SUBMIT',NULL,t.Id,TRUE,'{}'
FROM notification_templates t
WHERE t.Code='EXPENSE_CLAIM_SUBMIT_DEFAULT'
  AND NOT EXISTS (SELECT 1 FROM notification_rules r WHERE r.EventCode='EXPENSE_CLAIM.SUBMIT' AND r.Name='Expense claim submission to manager');

INSERT INTO notification_recipients (RuleId,RecipientType,SourceType,SourceValue,TableName,MatchColumn,MatchValueSource,EmailColumn,IsActive)
SELECT r.Id,'To','ReportingManager','','','','resourceId','',TRUE
FROM notification_rules r
WHERE r.EventCode='EXPENSE_CLAIM.SUBMIT' AND r.Name='Expense claim submission to manager'
  AND NOT EXISTS (SELECT 1 FROM notification_recipients x WHERE x.RuleId=r.Id AND x.RecipientType='To' AND x.SourceType='ReportingManager');

INSERT INTO notification_recipients (RuleId,RecipientType,SourceType,SourceValue,TableName,MatchColumn,MatchValueSource,EmailColumn,IsActive)
SELECT r.Id,'Cc','RequestorEmail','','','','resourceId','',TRUE
FROM notification_rules r
WHERE r.EventCode='EXPENSE_CLAIM.SUBMIT' AND r.Name='Expense claim submission to manager'
  AND NOT EXISTS (SELECT 1 FROM notification_recipients x WHERE x.RuleId=r.Id AND x.RecipientType='Cc' AND x.SourceType='RequestorEmail');");
}
