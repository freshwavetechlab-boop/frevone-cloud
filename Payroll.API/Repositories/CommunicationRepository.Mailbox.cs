using System.Globalization;
using System.Net;
using System.Text;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class CommunicationRepository
{
    public const string MailboxSendEvent="COMMUNICATION_MAILBOX.SEND";
    public static bool CanUseCompanyMailbox(AuthUser user)=>user.Id>0&&user.IsActive&&!user.MustChangePassword&&user.ClientId is null
        &&!SelectedClientAccess.IsSelected(user)&&user.Permissions.Contains("settings.manage",StringComparer.OrdinalIgnoreCase);
    public static bool CanUseGlobalMailbox(AuthUser user)=>CanUseCompanyMailbox(user);

    public async Task<CommunicationMailboxScope> ResolveMailboxScopeAsync(string type,long id,int clientId,AuthUser user)
    {
        if (type == "Employee")
        {
            var employeeScope = new CommunicationMailboxScope(type, id, clientId, 0, "");
            RequireMailboxUser(user, employeeScope);
            await using var employeeDb = Db();
            await employeeDb.OpenAsync();
            await RequireMailboxScopeAsync(employeeDb, user, employeeScope);
            return employeeScope;
        }
        if(type is not("Roster" or "Offer")||id<=0||clientId<=0||user.Id<=0||!user.IsActive||user.MustChangePassword||!RecruitmentPermissions.Has(user,"recruitment.offer.issue")||!SelectedClientAccess.Allows(user,clientId)||(user.ClientId.HasValue&&user.ClientId!=clientId))throw new UnauthorizedAccessException();
        await using var db=Db();await db.OpenAsync();
        var sql=type=="Roster"?"SELECT r.CandidateId,c.Email CandidateEmail FROM recruitment_document_roster r JOIN recruitment_candidates c ON c.Id=r.CandidateId AND c.ClientId=r.ClientId WHERE r.Id=@Id AND r.ClientId=@ClientId":"SELECT a.CandidateId,c.Email CandidateEmail FROM recruitment_offers o JOIN recruitment_candidate_applications a ON a.Id=o.ApplicationId JOIN recruitment_candidates c ON c.Id=a.CandidateId WHERE o.Id=@Id AND a.ClientId=@ClientId";
        var row=await db.QuerySingleOrDefaultAsync<MailboxScopeRow>(sql,new{Id=id,ClientId=clientId})??throw new UnauthorizedAccessException();
        var scope=new CommunicationMailboxScope(type,id,clientId,row.CandidateId,row.CandidateEmail);await RequireMailboxScopeAsync(db,user,scope);return scope;
    }

    private static void RequireMailboxUser(AuthUser user,CommunicationMailboxScope? scope)
    {
        if(scope is null){if(!CanUseCompanyMailbox(user))throw new UnauthorizedAccessException();return;}
        if (scope.Type == "Employee")
        {
            if (scope.Id <= 0 || scope.ClientId <= 0 || user.Id <= 0 || !user.IsActive || user.MustChangePassword
                || !SelectedClientAccess.Allows(user, scope.ClientId) || user.ClientId is { } client && client != scope.ClientId
                || !user.Permissions.Contains("employee.communication.view", StringComparer.OrdinalIgnoreCase)
                || !user.Permissions.Any(permission => permission is "employees.view" or "employees.manage"))
                throw new UnauthorizedAccessException();
            return;
        }
        if(user.Id<=0||!user.IsActive||user.MustChangePassword||!RecruitmentPermissions.Has(user,"recruitment.offer.issue")
            ||!SelectedClientAccess.Allows(user,scope.ClientId)||(user.ClientId.HasValue&&user.ClientId!=scope.ClientId)
            ||scope.Type is not("Roster" or "Offer")||scope.Id<=0||scope.CandidateId<=0)throw new UnauthorizedAccessException();
    }

    private static async Task RequireMailboxScopeAsync(MySqlConnection db,AuthUser user,CommunicationMailboxScope? scope,MySqlTransaction? tx=null)
    {
        RequireMailboxUser(user,scope);if(scope is null)return;
        if (scope.Type == "Employee")
        {
            if (!await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM employees WHERE Id=@Id AND ClientId=@ClientId)", scope, tx))
                throw new UnauthorizedAccessException();
            return;
        }
        if(scope.Type=="Roster")
        {
            var row=await db.QuerySingleOrDefaultAsync<MailboxScopeRow>("SELECT CandidateId,WorkLocationId FROM recruitment_document_roster WHERE Id=@Id AND ClientId=@ClientId",scope,tx);
            if(row is null||row.CandidateId!=scope.CandidateId||!await RecruitmentAccessScope.CanAccessWorkLocationIdAsync(db,user,scope.ClientId,row.WorkLocationId,tx))throw new UnauthorizedAccessException();
        }
        else
        {
            var row=await db.QuerySingleOrDefaultAsync<MailboxScopeRow>("SELECT app.CandidateId,app.Id ApplicationId,NULLIF(p.BranchId,0) WorkLocationId FROM recruitment_offers o JOIN recruitment_candidate_applications app ON app.Id=o.ApplicationId JOIN recruitment_open_positions p ON p.Id=app.PositionId WHERE o.Id=@Id AND app.ClientId=@ClientId",scope,tx);
            if(row is null||row.CandidateId!=scope.CandidateId||!await RecruitmentAccessScope.CanAccessWorkLocationIdAsync(db,user,scope.ClientId,row.WorkLocationId,tx)
                ||!(await RecruitmentPipelineStageAccess.AllowedApplicationIdsAsync(db,[row.ApplicationId],user,tx)).Contains(row.ApplicationId))throw new UnauthorizedAccessException();
        }
    }

    public static async Task EnsureMailboxSchemaAsync(MySqlConnection db)
    {
        if(await db.ExecuteScalarAsync<int>("SELECT GET_LOCK('frevo:communication-mailbox-schema',10)")!=1)throw new InvalidOperationException("The mail workspace is being initialized. Retry shortly.");
        try
        {
            await EnsureColumnAsync(db,"employee_communication_conversations","MailboxId","BIGINT NULL");
            await EnsureColumnAsync(db,"employee_communication_messages","IncomingMailId","BIGINT NULL");
            if(await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='employee_communication_conversations' AND INDEX_NAME='UX_CommunicationConversation_Mailbox'")==0)
                await db.ExecuteAsync("ALTER TABLE employee_communication_conversations ADD UNIQUE KEY UX_CommunicationConversation_Mailbox(ClientId,MailboxId,Channel)");
            await db.ExecuteAsync("""
CREATE TABLE IF NOT EXISTS communication_mailbox_threads(Id BIGINT PRIMARY KEY AUTO_INCREMENT,ThreadKey VARCHAR(120) NOT NULL,Subject VARCHAR(500) NOT NULL DEFAULT '',CreatedAtUtc DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),UNIQUE KEY UX_MailboxThread_Key(ThreadKey));
CREATE TABLE IF NOT EXISTS communication_mailbox_links(SourceKind VARCHAR(16) NOT NULL,SourceId BIGINT NOT NULL,ThreadId BIGINT NOT NULL,PRIMARY KEY(SourceKind,SourceId),INDEX IX_MailboxLinks_Thread(ThreadId));
CREATE TABLE IF NOT EXISTS communication_mailbox_states(UserId INT NOT NULL,SourceKind VARCHAR(16) NOT NULL,SourceId BIGINT NOT NULL,IsRead BOOLEAN NOT NULL DEFAULT FALSE,IsStarred BOOLEAN NOT NULL DEFAULT FALSE,IsArchived BOOLEAN NOT NULL DEFAULT FALSE,UpdatedAtUtc DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),PRIMARY KEY(UserId,SourceKind,SourceId));
CREATE TABLE IF NOT EXISTS communication_mailbox_drafts(
 Id BIGINT PRIMARY KEY,ActorUserId INT NOT NULL,ClientId INT NOT NULL DEFAULT 0,ContextType VARCHAR(16) NULL,ContextId BIGINT NULL,ContextCandidateId BIGINT NULL,
 Mode VARCHAR(16) NOT NULL,SourceKind VARCHAR(16) NULL,SourceId BIGINT NULL,ThreadId BIGINT NULL,ToJson JSON NOT NULL,CcJson JSON NOT NULL,BccJson JSON NOT NULL,
 Subject VARCHAR(500) NOT NULL DEFAULT '',BodyHtml MEDIUMTEXT NOT NULL,Revision INT NOT NULL DEFAULT 1,SentQueueId BIGINT NULL,SendRequestId VARCHAR(64) NULL,SendFingerprint CHAR(64) NULL,
 CreatedAtUtc DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),UpdatedAtUtc DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
 INDEX IX_MailboxDraft_Owner(ActorUserId,ContextType,ContextId,UpdatedAtUtc),UNIQUE KEY UX_MailboxDraft_SendRequest(ActorUserId,SendRequestId));
CREATE TABLE IF NOT EXISTS communication_mailbox_draft_files(DraftId BIGINT NOT NULL,ContentKey VARCHAR(100) NOT NULL,SourceKind VARCHAR(16) NOT NULL,SourceId BIGINT NOT NULL,PRIMARY KEY(DraftId,ContentKey));
CREATE TABLE IF NOT EXISTS communication_mailbox_queue_releases(QueueId BIGINT NOT NULL,ReleaseId BIGINT NOT NULL,SourceQueueId BIGINT NOT NULL,PdfHash CHAR(64) NOT NULL,PRIMARY KEY(QueueId,ReleaseId));
CREATE TABLE IF NOT EXISTS communication_mailbox_contexts(SourceKind VARCHAR(16) NOT NULL,SourceId BIGINT NOT NULL,ContextType VARCHAR(16) NOT NULL,ContextId BIGINT NOT NULL,ClientId INT NOT NULL,CandidateId BIGINT NOT NULL,PRIMARY KEY(SourceKind,SourceId,ContextType,ContextId,ClientId),INDEX IX_MailboxContext_Source(ClientId,ContextType,ContextId));
""");
        }
        finally{await db.ExecuteAsync("SELECT RELEASE_LOCK('frevo:communication-mailbox-schema')");}
    }

    public async Task MigrateMailboxAsync()
    {
        await using var db=Db();await db.OpenAsync();await EnsureMailboxSchemaAsync(db);await IndexMailboxAsync(db);await IndexMailboxContextsAsync(db);await BackfillHistoricalRecruitmentRepliesAsync(db);await BackfillMailboxIncomingAsync(db);
    }
    public async Task RefreshMailboxIndexAsync()
    {await using var db=Db();await db.OpenAsync();await IndexMailboxAsync(db);}

    private static Task IndexMailboxAsync(MySqlConnection db)=>db.ExecuteAsync("""
INSERT IGNORE INTO communication_mailbox_threads(ThreadKey,Subject)
SELECT COALESCE(CONCAT('conversation:',MIN(m.ConversationId)),CONCAT('queue:',q.Id)),LEFT(q.Subject,500) FROM notification_queue q LEFT JOIN employee_communication_messages m ON m.EmailQueueId=q.Id AND m.Direction='Outbound' WHERE q.Id>(SELECT COALESCE(MAX(SourceId),0) FROM communication_mailbox_links WHERE SourceKind='Outgoing') GROUP BY q.Id,q.Subject;
INSERT IGNORE INTO communication_mailbox_links(SourceKind,SourceId,ThreadId)
SELECT 'Outgoing',q.Id,t.Id FROM notification_queue q LEFT JOIN (SELECT EmailQueueId,MIN(ConversationId) ConversationId FROM employee_communication_messages WHERE Direction='Outbound' AND EmailQueueId>(SELECT COALESCE(MAX(SourceId),0) FROM communication_mailbox_links WHERE SourceKind='Outgoing') GROUP BY EmailQueueId) m ON m.EmailQueueId=q.Id JOIN communication_mailbox_threads t ON t.ThreadKey=COALESCE(CONCAT('conversation:',m.ConversationId),CONCAT('queue:',q.Id)) WHERE q.Id>(SELECT COALESCE(MAX(SourceId),0) FROM communication_mailbox_links WHERE SourceKind='Outgoing');
INSERT IGNORE INTO communication_mailbox_threads(ThreadKey,Subject) SELECT CONCAT('incoming:',i.Id),LEFT(i.Subject,500) FROM notification_incoming_mail i LEFT JOIN communication_mailbox_links l ON l.SourceKind='Outgoing' AND l.SourceId=i.QueueId WHERE l.SourceId IS NULL AND i.Id>(SELECT COALESCE(MAX(SourceId),0) FROM communication_mailbox_links WHERE SourceKind='Incoming');
INSERT IGNORE INTO communication_mailbox_links(SourceKind,SourceId,ThreadId)
SELECT 'Incoming',i.Id,COALESCE(l.ThreadId,t.Id) FROM notification_incoming_mail i LEFT JOIN communication_mailbox_links l ON l.SourceKind='Outgoing' AND l.SourceId=i.QueueId LEFT JOIN communication_mailbox_threads t ON t.ThreadKey=CONCAT('incoming:',i.Id) WHERE i.Id>(SELECT COALESCE(MAX(SourceId),0) FROM communication_mailbox_links WHERE SourceKind='Incoming');
""");

    public async Task<CommunicationMailboxSetup> MailboxSetupAsync(AuthUser user,CommunicationMailboxScope? scope=null,CancellationToken token=default)
    {
        RequireMailboxUser(user,scope);await using var db=Db();await db.OpenAsync(token);await RequireMailboxScopeAsync(db,user,scope);
        // Counts need only envelope/state metadata. Running the full message list
        // for each folder fetched bodies, receipts and attachments twenty times.
        var smtp=await db.QuerySingleOrDefaultAsync<NotificationSmtpSetting>(new CommandDefinition("SELECT FromEmail,FromName,Host,IsEnabled,DeliveryPaused,ImapEnabled,ImapLastSyncAt,ImapLastError FROM notification_smtp_settings WHERE Id=1",cancellationToken:token))??new();
        var result=new CommunicationMailboxSetup{FromAddress=smtp.FromEmail,FromName=smtp.FromName,DeliveryEnabled=smtp.IsEnabled,DeliveryPaused=smtp.DeliveryPaused,ImapEnabled=smtp.ImapEnabled,SettingsConfigured=!string.IsNullOrWhiteSpace(smtp.Host)&&!string.IsNullOrWhiteSpace(smtp.FromEmail),CanCompose=scope is null,CanSync=scope is null,LastSyncAtUtc=smtp.ImapLastSyncAt.HasValue?DateTime.SpecifyKind(smtp.ImapLastSyncAt.Value,DateTimeKind.Utc):null,SyncError=smtp.ImapLastError,AttachmentFieldConfigurationId=await MailboxAttachmentFieldAsync(db,scope?.ClientId??0)};
        result.Folders=await ReadMailboxFolderCountsAsync(db,user,scope,token);
        return result;
    }

    public async Task<CommunicationMailboxPage> ListMailboxAsync(AuthUser user,CommunicationMailboxQuery query,CommunicationMailboxScope? scope=null,CancellationToken token=default)
    {
        RequireMailboxUser(user,scope);ValidateMailboxQuery(query);await using var db=Db();await db.OpenAsync(token);await RequireMailboxScopeAsync(db,user,scope);await IndexMailboxAsync(db);
        return await QueryMailboxSummaryPageAsync(db,user,query,scope,token);
    }

    public async Task<EmployeeEssLinkDelivery> EmployeeEssLinkDeliveryAsync(AuthUser user, CommunicationMailboxScope scope, CancellationToken token)
    {
        if (scope.Type != "Employee") throw new UnauthorizedAccessException();
        RequireMailboxUser(user, scope);
        await using var db = Db();
        await db.OpenAsync(token);
        await RequireMailboxScopeAsync(db, user, scope);
        var latest = await db.QuerySingleOrDefaultAsync<EmployeeEssLinkDelivery>(new CommandDefinition("""
SELECT CASE WHEN q.Status='Sent' THEN 'Sent' WHEN q.Status IN ('Failed','Cancelled') THEN 'Failed' ELSE 'Queued' END Status,
       q.SentAt SentAtUtc
FROM employee_communication_recipients r
JOIN employee_communication_campaigns c ON c.Id=r.CampaignId AND c.ClientId=@ClientId AND c.Channel='Email'
JOIN communication_templates t ON t.Id=c.TemplateId AND t.ClientId=c.ClientId AND t.Code=@TemplateCode
JOIN notification_queue q ON q.Id=r.EmailQueueId AND q.ClientId=c.ClientId
WHERE r.EmployeeId=@Id
ORDER BY q.Id DESC LIMIT 1
""", new { scope.Id, scope.ClientId, EmployeeProfileCompletionService.TemplateCode }, cancellationToken: token));
        return latest is null ? new("Not sent", null) : latest with
        {
            SentAtUtc = latest.SentAtUtc is { } sent ? DateTime.SpecifyKind(sent, DateTimeKind.Utc) : null
        };
    }

    private static void ValidateMailboxQuery(CommunicationMailboxQuery query)
    {
        if(query.Folder is not("Inbox" or "Sent" or "Outbox" or "Drafts" or "Archived"))throw new InvalidOperationException("Select a valid mail folder.");
        if(query.Page<1||query.PageSize is <1 or >100||query.Search?.Length>500||query.Status?.Length>40)throw new InvalidOperationException("Choose a valid page, search and status filter.");
        foreach(var value in new[]{query.FromDate,query.ToDate})if(!string.IsNullOrEmpty(value)&&!DateTime.TryParseExact(value,"yyyy-MM-dd",CultureInfo.InvariantCulture,DateTimeStyles.None,out _))throw new InvalidOperationException("Use YYYY-MM-DD for date filters.");
        if(query.FromDate is not null&&query.ToDate is not null&&string.CompareOrdinal(query.FromDate,query.ToDate)>0)throw new InvalidOperationException("The end date must follow the start date.");
    }

    private static DateTime? ParseMailboxDate(string? value)=>string.IsNullOrWhiteSpace(value)?null:DateTime.ParseExact(value,"yyyy-MM-dd",CultureInfo.InvariantCulture);

    // Summary and detail must resolve the same thread even when an older message
    // has no index link. QueueId is the server-recorded reply relationship; never
    // infer a conversation from a matching subject or recipient address.
    private const string MailboxIncomingThreadKeySql="COALESCE(t.ThreadKey,originalThread.ThreadKey,CASE WHEN originalQueue.Id IS NOT NULL THEN CONCAT('queue:',originalQueue.Id) END,CONCAT('incoming:',i.Id))";

    private static string MailboxRowsSql(CommunicationMailboxScope? scope)
    {
        var (incomingScope,outgoingScope)=MailboxScopeFilters(scope);
        return $$"""
SELECT i.Id,'Incoming' Source,{{MailboxIncomingThreadKeySql}} ThreadKey,i.MessageId,i.Subject,i.BodyText,COALESCE(i.BodyHtml,'') BodyHtml,i.Sender FromAddress,COALESCE(i.FromName,'') FromName,COALESCE(i.ToJson,'[]') ToJson,COALESCE(i.CcJson,'[]') CcJson,IF(i.Direction='Outbound',COALESCE(i.BccJson,'[]'),'[]') BccJson,i.Status,i.ReceivedAt DateUtc,(i.Direction='Outbound') DefaultRead,COALESCE(i.InReplyTo,'') InReplyTo,COALESCE(i.ReferencesJson,'[]') ReferencesJson,COALESCE(i.Direction,'Inbound') Direction,
GREATEST(i.ExpectedAttachmentCount,(SELECT COUNT(*) FROM notification_incoming_mail_attachments a WHERE a.IncomingMailId=i.Id)) AttachmentCount
FROM notification_incoming_mail i LEFT JOIN communication_mailbox_links l ON l.SourceKind='Incoming' AND l.SourceId=i.Id LEFT JOIN communication_mailbox_threads t ON t.Id=l.ThreadId
LEFT JOIN communication_mailbox_links original ON original.SourceKind='Outgoing' AND original.SourceId=i.QueueId LEFT JOIN communication_mailbox_threads originalThread ON originalThread.Id=original.ThreadId
LEFT JOIN notification_queue originalQueue ON originalQueue.Id=i.QueueId AND originalQueue.ClientId<=>i.ClientId WHERE 1=1 {{incomingScope}}
UNION ALL
SELECT q.Id,'Outgoing',COALESCE(t.ThreadKey,CONCAT('queue:',q.Id)),COALESCE((SELECT ProviderMessageId FROM notification_logs log WHERE log.QueueId=q.Id AND log.Status='Sent' ORDER BY log.Id DESC LIMIT 1),''),q.Subject,q.BodyHtml,q.BodyHtml,COALESCE((SELECT FromAddress FROM employee_communication_messages m WHERE m.EmailQueueId=q.Id ORDER BY m.Id LIMIT 1),smtp.FromEmail,''),COALESCE(smtp.FromName,''),q.ToJson,q.CcJson,q.BccJson,q.Status,COALESCE(q.SentAt,q.CreatedAt),TRUE,'','[]','Outbound',(SELECT COUNT(*) FROM notification_queue_attachments a WHERE a.QueueId=q.Id)+(CASE WHEN q.EventCode='RECRUITMENT_ROSTER.OFFER_SEND' THEN 1 ELSE 0 END)+(SELECT COUNT(*) FROM communication_mailbox_queue_releases releaseCopy WHERE releaseCopy.QueueId=q.Id)
FROM notification_queue q LEFT JOIN notification_smtp_settings smtp ON smtp.Id=1 LEFT JOIN communication_mailbox_links l ON l.SourceKind='Outgoing' AND l.SourceId=q.Id LEFT JOIN communication_mailbox_threads t ON t.Id=l.ThreadId WHERE 1=1 {{outgoingScope}}
UNION ALL
SELECT d.Id,'Draft',COALESCE(t.ThreadKey,''),'',d.Subject,d.BodyHtml,d.BodyHtml,COALESCE(smtp.FromEmail,''),COALESCE(smtp.FromName,''),d.ToJson,d.CcJson,d.BccJson,'Draft',d.UpdatedAtUtc,TRUE,'','[]','Outbound',(SELECT COUNT(*) FROM entity_attachments a WHERE a.entity_type='EMPLOYEE_COMMUNICATION_DRAFT' AND a.entity_id=d.Id AND a.is_current=TRUE AND a.is_deleted=FALSE)+(SELECT COUNT(*) FROM communication_mailbox_draft_files originalFile WHERE originalFile.DraftId=d.Id)
FROM communication_mailbox_drafts d JOIN employee_communication_drafts draft ON draft.Id=d.Id LEFT JOIN notification_smtp_settings smtp ON smtp.Id=1 LEFT JOIN communication_mailbox_threads t ON t.Id=d.ThreadId
WHERE d.ActorUserId=@Actor AND draft.Status='Draft' AND d.SentQueueId IS NULL AND ((@ScopeType IS NULL AND d.ContextType IS NULL) OR d.ContextType=@ScopeType AND d.ContextId=@ScopeId AND d.ClientId=@ScopeClient)
""";
    }

    internal static (string Incoming,string Outgoing) MailboxScopeFilters(CommunicationMailboxScope? scope)
    {
        if (scope?.Type == "Employee") return (
            """
AND i.ClientId=@ScopeClient AND i.Direction='Inbound' AND EXISTS(
 SELECT 1 FROM employee_communication_messages m JOIN employee_communication_conversations cv ON cv.Id=m.ConversationId
 WHERE cv.ClientId=@ScopeClient AND cv.EmployeeId=@ScopeId AND cv.Channel='Email'
 AND ((m.Direction='Inbound' AND m.IncomingMailId=i.Id)
  OR (m.Direction='Outbound' AND m.EmailQueueId=i.QueueId AND i.Status='Reply received')))
""",
            """
AND q.ClientId=@ScopeClient AND EXISTS(
 SELECT 1 FROM employee_communication_messages m JOIN employee_communication_conversations cv ON cv.Id=m.ConversationId
 WHERE m.EmailQueueId=q.Id AND m.Direction='Outbound' AND cv.ClientId=@ScopeClient AND cv.EmployeeId=@ScopeId AND cv.Channel='Email')
""");
        var incomingScope=scope is null?"":"AND i.ClientId=@ScopeClient AND EXISTS(SELECT 1 FROM employee_communication_messages sm JOIN employee_communication_conversations cv ON cv.Id=sm.ConversationId WHERE sm.Direction='Inbound' AND (sm.IncomingMailId=i.Id OR (i.MessageId<>'' AND sm.IncomingMailId IS NULL AND BINARY sm.ProviderMessageId=BINARY i.MessageId AND EXISTS(SELECT 1 FROM employee_communication_messages originalMessage WHERE originalMessage.EmailQueueId=i.QueueId AND originalMessage.ConversationId=cv.Id AND originalMessage.Direction='Outbound'))) AND "+MailboxContextPredicate("cv")+")";
        if(scope is not null)incomingScope="AND (("+incomingScope[4..]+") OR EXISTS(SELECT 1 FROM communication_mailbox_contexts ctx WHERE ctx.SourceKind='Incoming' AND ctx.SourceId=i.Id AND ctx.ContextType=@ScopeType AND ctx.ContextId=@ScopeId AND ctx.ClientId=@ScopeClient))";
        var outgoingScope=scope is null?"":"AND (EXISTS(SELECT 1 FROM employee_communication_messages sm JOIN employee_communication_conversations cv ON cv.Id=sm.ConversationId WHERE sm.EmailQueueId=q.Id AND "+MailboxContextPredicate("cv")+") OR EXISTS(SELECT 1 FROM communication_mailbox_contexts ctx WHERE ctx.SourceKind='Outgoing' AND ctx.SourceId=q.Id AND ctx.ContextType=@ScopeType AND ctx.ContextId=@ScopeId AND ctx.ClientId=@ScopeClient))";
        return(incomingScope,outgoingScope);
    }
    private static string MailboxContextPredicate(string alias)=>$"{alias}.ClientId=@ScopeClient AND {alias}.EmployeeId IS NULL AND ((@ScopeType='Roster' AND {alias}.RosterId=@ScopeId) OR (@ScopeType='Offer' AND {alias}.OfferId=@ScopeId))";

    private static Task IndexMailboxContextsAsync(MySqlConnection db)=>db.ExecuteAsync("""
INSERT IGNORE INTO communication_mailbox_contexts(SourceKind,SourceId,ContextType,ContextId,ClientId,CandidateId)
SELECT 'Outgoing',m.EmailQueueId,IF(cv.RosterId IS NOT NULL,'Roster','Offer'),COALESCE(cv.RosterId,cv.OfferId),cv.ClientId,cv.CandidateId FROM employee_communication_messages m JOIN employee_communication_conversations cv ON cv.Id=m.ConversationId WHERE m.EmailQueueId IS NOT NULL AND cv.EmployeeId IS NULL AND (cv.RosterId IS NOT NULL OR cv.OfferId IS NOT NULL);
INSERT IGNORE INTO communication_mailbox_contexts(SourceKind,SourceId,ContextType,ContextId,ClientId,CandidateId)
SELECT 'Incoming',i.Id,ctx.ContextType,ctx.ContextId,ctx.ClientId,ctx.CandidateId FROM notification_incoming_mail i JOIN communication_mailbox_contexts ctx ON ctx.SourceKind='Outgoing' AND ctx.SourceId=i.QueueId WHERE i.Status='Reply received' AND i.ClientId=ctx.ClientId;
""");

    private static CommunicationMailboxMessage MailboxMessage(MailboxSqlRow row)=>new(){Id=row.Id,Source=row.Source,Direction=row.Direction,ThreadKey=row.ThreadKey,MessageId=row.MessageId,Subject=row.Subject,Preview=PreviewText(row.BodyText),Body=string.IsNullOrWhiteSpace(row.BodyHtml)?IncomingMailContent.PlainTextHtml(row.BodyText):row.Source=="Incoming"?IncomingMailContent.SafeHtml(row.BodyHtml):SanitizeHtml(row.BodyHtml),BodyText=row.Source=="Incoming"?row.BodyText:IncomingMailContent.PlainText(row.BodyHtml),FromAddress=row.FromAddress,FromName=row.FromName,ToAddresses=MailAddressJson(row.ToJson),CcAddresses=MailAddressJson(row.CcJson),BccAddresses=MailAddressJson(row.BccJson),Status=row.Status,DateUtc=DateTime.SpecifyKind(row.DateUtc,DateTimeKind.Utc),IsRead=row.IsRead,IsStarred=row.IsStarred,IsArchived=row.IsArchived,AttachmentCount=row.AttachmentCount,HasAttachments=row.AttachmentCount>0,InReplyTo=row.InReplyTo,References=MailAddressJson(row.ReferencesJson)};

    public async Task<CommunicationMailboxMessage> MailboxMessageAsync(AuthUser user,string source,long id,CommunicationMailboxScope? scope=null)
    {
        RequireMailboxUser(user,scope);await using var db=Db();await db.OpenAsync();await RequireMailboxScopeAsync(db,user,scope);await EnsureMailboxSchemaAsync(db);await IndexMailboxAsync(db);
        return await LoadMailboxMessageAsync(db,user,source,id,scope);
    }

    private static async Task<CommunicationMailboxMessage> LoadMailboxMessageAsync(MySqlConnection db,AuthUser user,string source,long id,CommunicationMailboxScope? scope,MySqlTransaction? tx=null)
    {
        if(source is not("Incoming" or "Outgoing")||id<=0)throw new InvalidOperationException("Select an existing email message.");
        var row=await db.QuerySingleOrDefaultAsync<MailboxSqlRow>($"SELECT source.*,COALESCE(state.IsRead,source.DefaultRead) IsRead,COALESCE(state.IsStarred,FALSE) IsStarred,COALESCE(state.IsArchived,FALSE) IsArchived FROM ({MailboxRowsSql(scope)}) source LEFT JOIN communication_mailbox_states state ON state.UserId=@Actor AND state.SourceKind=source.Source AND state.SourceId=source.Id WHERE source.Source=@Source AND source.Id=@Id",new{Actor=user.Id,Source=source,Id=id,ScopeType=scope?.Type,ScopeId=scope?.Id,ScopeClient=scope?.ClientId},tx)??throw new UnauthorizedAccessException();
        var message=MailboxMessage(row);
        message.Direction=row.Direction;
        await SeedMailboxMessageContextAsync(db,source,id,tx);
        message.Attachments=await LoadMailboxAttachmentsAsync(db,source,id,tx);
        if(source=="Incoming")
        {
            var warnings=await db.QuerySingleAsync<NotificationIncomingMail>("SELECT * FROM notification_incoming_mail WHERE Id=@Id",new{Id=id},tx);
            message.AttachmentStatus=warnings.AttachmentStatus;message.AttachmentError=warnings.AttachmentError;message.BodyStatus=warnings.BodyStatus;message.ExpectedAttachmentCount=warnings.ExpectedAttachmentCount;
        }
        message.Headers=new(){["Message-ID"]=message.MessageId,["From"]=message.FromAddress,["To"]=string.Join(", ",message.ToAddresses),["Cc"]=string.Join(", ",message.CcAddresses),["Date"]=message.DateUtc.ToString("O"),["In-Reply-To"]=message.InReplyTo,["References"]=string.Join(" ",message.References)};
        return message;
    }

    private static Task SeedMailboxMessageContextAsync(MySqlConnection db,string source,long id,MySqlTransaction? tx=null)=>db.ExecuteAsync("INSERT IGNORE INTO communication_mailbox_contexts(SourceKind,SourceId,ContextType,ContextId,ClientId,CandidateId) SELECT @Source,@Id,IF(cv.RosterId IS NOT NULL,'Roster','Offer'),COALESCE(cv.RosterId,cv.OfferId),cv.ClientId,cv.CandidateId FROM employee_communication_messages message JOIN employee_communication_conversations cv ON cv.Id=message.ConversationId WHERE cv.EmployeeId IS NULL AND (cv.RosterId IS NOT NULL OR cv.OfferId IS NOT NULL) AND ((@Source='Outgoing' AND message.EmailQueueId=@Id) OR (@Source='Incoming' AND message.IncomingMailId=@Id))",new{Source=source,Id=id},tx);

    private static async Task<List<CommunicationMailboxAttachment>> LoadMailboxAttachmentsAsync(MySqlConnection db,string source,long id,MySqlTransaction? tx=null)
    {
        var join=source=="Incoming"?"notification_incoming_mail_attachments link ON link.EntityAttachmentId=a.id WHERE link.IncomingMailId=@Id":source=="Outgoing"?"notification_queue_attachments link ON link.EntityAttachmentId=a.id WHERE link.QueueId=@Id":"entity_attachments link ON link.id=a.id WHERE a.entity_type='EMPLOYEE_COMMUNICATION_DRAFT' AND a.entity_id=@Id AND a.is_current=TRUE";
        var files=(await db.QueryAsync<CommunicationMailboxAttachment>($"SELECT a.id Id,a.id EntityAttachmentId,a.public_id PublicId,a.original_file_name FileName,a.detected_mime_type ContentType,a.file_size_bytes FileSizeBytes FROM entity_attachments a JOIN {join} AND a.is_deleted=FALSE ORDER BY a.id",new{Id=id},tx)).ToList();
        foreach(var file in files){file.ContentKey="entity:"+file.EntityAttachmentId;file.MessageSource=source;file.MessageId=id;}
        if(source=="Incoming")
        {
            var failed=await db.QueryAsync<CommunicationMailboxAttachment>("SELECT -part.Id Id,part.FileName,part.MimeType ContentType,part.SizeBytes FileSizeBytes,part.Status,part.Error FROM notification_incoming_mail_attachments part LEFT JOIN entity_attachments a ON a.id=part.EntityAttachmentId WHERE part.IncomingMailId=@Id AND (part.EntityAttachmentId IS NULL OR a.is_deleted=TRUE) ORDER BY part.Id",new{Id=id},tx);
            foreach(var file in failed){file.ContentKey="part:"+(-file.Id);file.MessageSource=source;file.MessageId=id;files.Add(file);}
        }
        if(source=="Outgoing"&&await MailTableExistsAsync(db,"recruitment_document_roster_releases",tx))
        {
            var released=await db.QuerySingleOrDefaultAsync<MailboxReleaseAttachment>("SELECT r.Id,r.FileName,CAST(OCTET_LENGTH(r.PdfBytes) AS SIGNED) FileSizeBytes FROM notification_queue q JOIN recruitment_document_mail_deliveries d ON d.QueueId=q.Id AND d.ClientId=q.ClientId JOIN recruitment_document_roster_releases r ON r.Id=d.ReleaseId AND r.ClientId=d.ClientId AND r.RosterId=d.RosterId WHERE q.Id=@Id AND q.EventCode='RECRUITMENT_ROSTER.OFFER_SEND'",new{Id=id},tx);
            if(released is not null)files.Insert(0,new(){Id=released.Id,ContentKey="release:"+released.Id,MessageSource=source,MessageId=id,FileName=released.FileName,FileSizeBytes=released.FileSizeBytes,ContentType="application/pdf"});
            var forwarded=await db.QueryAsync<MailboxReleaseAttachment>("SELECT r.Id,r.FileName,CAST(OCTET_LENGTH(r.PdfBytes) AS SIGNED) FileSizeBytes FROM communication_mailbox_queue_releases copied JOIN recruitment_document_roster_releases r ON r.Id=copied.ReleaseId AND r.PdfHash=copied.PdfHash WHERE copied.QueueId=@Id",new{Id=id},tx);
            foreach(var saved in forwarded)if(files.All(file=>file.ContentKey!="release:"+saved.Id))files.Add(new(){Id=saved.Id,ContentKey="release:"+saved.Id,MessageSource=source,MessageId=id,FileName=saved.FileName,FileSizeBytes=saved.FileSizeBytes,ContentType="application/pdf"});
        }
        return files;
    }

    public async Task<CommunicationMailboxThread> MailboxThreadAsync(AuthUser user,string threadKey,CommunicationMailboxScope? scope=null)
    {
        RequireMailboxUser(user,scope);if(threadKey.Length>120)throw new InvalidOperationException("Select a valid email thread.");
        await using var db=Db();await db.OpenAsync();await RequireMailboxScopeAsync(db,user,scope);await EnsureMailboxSchemaAsync(db);await IndexMailboxAsync(db);
        var rows=(await db.QueryAsync<(long Id,string Source,DateTime DateUtc)>($"SELECT source.Id,source.Source,source.DateUtc FROM ({MailboxRowsSql(scope)}) source WHERE source.ThreadKey=@Key AND source.Source<>'Draft' ORDER BY source.DateUtc,source.Id LIMIT 250",new{Actor=user.Id,Key=threadKey,ScopeType=scope?.Type,ScopeId=scope?.Id,ScopeClient=scope?.ClientId})).ToList();
        if(rows.Count==0)throw new UnauthorizedAccessException();
        // Older index gaps can leave an incoming reply in its own physical thread.
        // Include its exact original queue message without moving either thread or
        // dropping replies already attached to the current thread. Both ends pass
        // the same scope predicates; subject/address similarity never adds mail.
        var incomingIds=rows.Where(row=>row.Source=="Incoming").Select(row=>row.Id).ToArray();
        if(incomingIds.Length>0)
            rows.AddRange(await db.QueryAsync<(long Id,string Source,DateTime DateUtc)>($"""
SELECT source.Id,source.Source,source.DateUtc FROM ({MailboxRowsSql(scope)}) source
WHERE source.Source='Outgoing' AND source.Id IN (
 SELECT originalQueue.Id FROM notification_incoming_mail incoming
 JOIN notification_queue originalQueue ON originalQueue.Id=incoming.QueueId AND originalQueue.ClientId<=>incoming.ClientId
 WHERE incoming.Id IN @IncomingIds)
""",new{Actor=user.Id,IncomingIds=incomingIds,ScopeType=scope?.Type,ScopeId=scope?.Id,ScopeClient=scope?.ClientId}));
        var messages=new List<CommunicationMailboxMessage>();
        foreach(var row in rows.DistinctBy(row=>(row.Source,row.Id)).OrderBy(row=>row.DateUtc).ThenBy(row=>row.Id))
            messages.Add(await LoadMailboxMessageAsync(db,user,row.Source,row.Id,scope));
        return new(threadKey,messages);
    }

    public async Task MailboxStateAsync(AuthUser user,string source,long id,CommunicationMailboxStateRequest request,CommunicationMailboxScope? scope=null)
    {
        RequireMailboxUser(user,scope);await using var db=Db();await db.OpenAsync();await RequireMailboxScopeAsync(db,user,scope);await EnsureMailboxSchemaAsync(db);await IndexMailboxAsync(db);
        var item=await LoadMailboxMessageAsync(db,user,source,id,scope);
        await db.ExecuteAsync("INSERT INTO communication_mailbox_states(UserId,SourceKind,SourceId,IsRead,IsStarred,IsArchived) VALUES(@Actor,@Source,@Id,@Read,@Starred,@Archived) ON DUPLICATE KEY UPDATE IsRead=COALESCE(@RequestedRead,IsRead),IsStarred=COALESCE(@RequestedStarred,IsStarred),IsArchived=COALESCE(@RequestedArchived,IsArchived)",new{Actor=user.Id,Source=source,Id=id,Read=request.IsRead??item.IsRead,Starred=request.IsStarred??item.IsStarred,Archived=request.IsArchived??item.IsArchived,RequestedRead=request.IsRead,RequestedStarred=request.IsStarred,RequestedArchived=request.IsArchived});
    }

    private sealed class MailboxScopeRow{public long CandidateId{get;set;}public string CandidateEmail{get;set;}="";public long ApplicationId{get;set;}public int? WorkLocationId{get;set;}}
    private sealed class MailboxReleaseAttachment{public long Id{get;set;}public string FileName{get;set;}="";public long FileSizeBytes{get;set;}}
    private sealed class MailboxSqlRow
    {
        public long Id{get;set;}public string Source{get;set;}="";public string ThreadKey{get;set;}="";public string MessageId{get;set;}="";public string Subject{get;set;}="";
        public string BodyText{get;set;}="";public string BodyHtml{get;set;}="";public string FromAddress{get;set;}="";public string FromName{get;set;}="";
        public string ToJson{get;set;}="[]";public string CcJson{get;set;}="[]";public string BccJson{get;set;}="[]";public string Status{get;set;}="";public DateTime DateUtc{get;set;}
        public bool IsRead{get;set;}public bool IsStarred{get;set;}public bool IsArchived{get;set;}public int AttachmentCount{get;set;}public string InReplyTo{get;set;}="";public string ReferencesJson{get;set;}="[]";public string Direction{get;set;}="Inbound";
    }
}
