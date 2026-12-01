using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class CommunicationRepository
{
    // Shared by folder counts and page selection: never project message bodies,
    // receipt histories or file metadata across the entire mailbox.
    internal static string MailboxMetadataRowsSql(CommunicationMailboxScope? scope)
    {
        var (incoming,outgoing)=MailboxScopeFilters(scope);
        return $$"""
SELECT i.Id,'Incoming' Source,COALESCE(i.Direction,'Inbound') Direction,i.Status,i.ReceivedAt DateUtc,(i.Direction='Outbound') DefaultRead
FROM notification_incoming_mail i WHERE 1=1 {{incoming}}
UNION ALL
SELECT q.Id,'Outgoing','Outbound',q.Status,COALESCE(q.SentAt,q.CreatedAt),TRUE
FROM notification_queue q WHERE 1=1 {{outgoing}}
UNION ALL
SELECT d.Id,'Draft','Outbound','Draft',d.UpdatedAtUtc,TRUE
FROM communication_mailbox_drafts d JOIN employee_communication_drafts original ON original.Id=d.Id
WHERE d.ActorUserId=@Actor AND original.Status='Draft' AND d.SentQueueId IS NULL
AND ((@ScopeType IS NULL AND d.ContextType IS NULL) OR d.ContextType=@ScopeType AND d.ContextId=@ScopeId AND d.ClientId=@ScopeClient)
""";
    }

    private static async Task<List<CommunicationMailboxFolder>> ReadMailboxFolderCountsAsync(MySqlConnection db,AuthUser user,CommunicationMailboxScope? scope,CancellationToken token)
    {
        var sql=$"""
SELECT source.Source,source.Direction,source.Status,COALESCE(state.IsRead,source.DefaultRead) IsRead,
 COALESCE(state.IsArchived,FALSE) IsArchived,COUNT(*) Total
FROM ({MailboxMetadataRowsSql(scope)}) source
LEFT JOIN communication_mailbox_states state ON state.UserId=@Actor AND state.SourceKind=source.Source AND state.SourceId=source.Id
GROUP BY source.Source,source.Direction,source.Status,COALESCE(state.IsRead,source.DefaultRead),COALESCE(state.IsArchived,FALSE)
""";
        var groups=await db.QueryAsync<MailboxFolderStat>(new CommandDefinition(sql,MailboxScopeArguments(user,scope),cancellationToken:token));
        return MailboxFolderCounts(groups);
    }

    internal static List<CommunicationMailboxFolder> MailboxFolderCounts(IEnumerable<MailboxFolderStat> groups)
    {
        var names=new[]{"Inbox","Sent","Outbox","Drafts","Archived"};
        var counts=names.ToDictionary(name=>name,_=>(Total:0,Unread:0));
        foreach(var group in groups)
        {
            string? folder=group.IsArchived?"Archived":group.Source=="Draft"?"Drafts":
                group.Source=="Incoming"&&group.Direction=="Inbound"?"Inbox":
                group.Direction=="Outbound"&&group.Status is "Sent" or "Imported sent"?"Sent":
                group.Source=="Outgoing"&&group.Status is not("Sent" or "Cancelled")?"Outbox":null;
            if(folder is null)continue;
            var previous=counts[folder];counts[folder]=(previous.Total+group.Total,previous.Unread+(group.IsRead?0:group.Total));
        }
        return names.Select(name=>new CommunicationMailboxFolder(name,counts[name].Total,counts[name].Unread)).ToList();
    }

    private static object MailboxScopeArguments(AuthUser user,CommunicationMailboxScope? scope)=>new{Actor=user.Id,ScopeType=scope?.Type,ScopeId=scope?.Id,ScopeClient=scope?.ClientId};

    private static async Task<CommunicationMailboxPage> QueryMailboxSummaryPageAsync(MySqlConnection db,AuthUser user,CommunicationMailboxQuery query,CommunicationMailboxScope? scope,CancellationToken token)
    {
        var source=query.Folder=="Drafts"?"Draft":query.Folder=="Inbox"?"Incoming":query.Folder=="Outbox"?"Outgoing":"";
        var search=query.Search?.Trim()??"";
        var where="""
WHERE (@Source='' OR source.Source=@Source)
AND (@Folder<>'Sent' OR source.Direction='Outbound' AND source.Status IN('Sent','Imported sent'))
AND (@Folder<>'Inbox' OR source.Direction='Inbound') AND (@Folder<>'Outbox' OR source.Status NOT IN('Sent','Cancelled'))
AND ((@Folder='Archived' AND COALESCE(state.IsArchived,FALSE)=TRUE) OR (@Folder<>'Archived' AND COALESCE(state.IsArchived,FALSE)=FALSE))
AND (@Unread=FALSE OR COALESCE(state.IsRead,source.DefaultRead)=FALSE) AND (@Starred=FALSE OR COALESCE(state.IsStarred,FALSE)=TRUE)
AND (@Status='' OR source.Status=@Status) AND (@From IS NULL OR source.DateUtc>=@From) AND (@Until IS NULL OR source.DateUtc<@Until)
""";
        if(search.Length>0)where+=" AND "+MailboxSearchPredicate;
        var from=$"FROM ({MailboxMetadataRowsSql(scope)}) source LEFT JOIN communication_mailbox_states state ON state.UserId=@Actor AND state.SourceKind=source.Source AND state.SourceId=source.Id {where}";
        var args=new{Actor=user.Id,Source=source,Folder=query.Folder,Unread=query.UnreadOnly,Starred=query.StarredOnly,Pattern="%"+search+"%",Status=query.Status??"",From=ParseMailboxDate(query.FromDate),Until=ParseMailboxDate(query.ToDate)?.AddDays(1),Offset=(query.Page-1)*query.PageSize,Limit=query.PageSize,ScopeType=scope?.Type,ScopeId=scope?.Id,ScopeClient=scope?.ClientId};
        var total=await db.ExecuteScalarAsync<int>(new CommandDefinition("SELECT COUNT(*) "+from,args,cancellationToken:token));
        var keys=(await db.QueryAsync<MailboxPageKey>(new CommandDefinition("SELECT source.Id,source.Source "+from+" ORDER BY source.DateUtc DESC,source.Id DESC LIMIT @Limit OFFSET @Offset",args,cancellationToken:token))).ToList();
        var summaries=new Dictionary<(string Source,long Id),CommunicationMailboxMessage>();
        foreach(var group in keys.GroupBy(key=>key.Source))
        {
            var parameters=new{Actor=user.Id,Ids=group.Select(key=>key.Id).ToArray(),ScopeType=scope?.Type,ScopeId=scope?.Id,ScopeClient=scope?.ClientId};
            var rows=await db.QueryAsync<MailboxSqlRow>(new CommandDefinition(MailboxPageSummarySql(group.Key,scope),parameters,cancellationToken:token));
            foreach(var row in rows)
            {
                var item=MailboxMessage(row);item.Body="";item.BodyText="";
                summaries[(row.Source,row.Id)]=item;
            }
        }
        return new(keys.Where(key=>summaries.ContainsKey((key.Source,key.Id))).Select(key=>summaries[(key.Source,key.Id)]).ToList(),total,query.Page,query.PageSize);
    }

    private const string MailboxSearchPredicate="""
((source.Source='Incoming' AND EXISTS(SELECT 1 FROM notification_incoming_mail searched WHERE searched.Id=source.Id AND (searched.Subject LIKE @Pattern OR searched.BodyText LIKE @Pattern OR searched.Sender LIKE @Pattern OR searched.ToJson LIKE @Pattern OR searched.CcJson LIKE @Pattern)))
OR (source.Source='Outgoing' AND EXISTS(SELECT 1 FROM notification_queue searched WHERE searched.Id=source.Id AND (searched.Subject LIKE @Pattern OR searched.BodyHtml LIKE @Pattern OR searched.ToJson LIKE @Pattern OR searched.CcJson LIKE @Pattern OR EXISTS(SELECT 1 FROM employee_communication_messages sent WHERE sent.EmailQueueId=searched.Id AND sent.FromAddress LIKE @Pattern) OR EXISTS(SELECT 1 FROM notification_smtp_settings smtp WHERE smtp.Id=1 AND smtp.FromEmail LIKE @Pattern))))
OR (source.Source='Draft' AND EXISTS(SELECT 1 FROM communication_mailbox_drafts searched WHERE searched.Id=source.Id AND (searched.Subject LIKE @Pattern OR searched.BodyHtml LIKE @Pattern OR searched.ToJson LIKE @Pattern OR searched.CcJson LIKE @Pattern OR EXISTS(SELECT 1 FROM notification_smtp_settings smtp WHERE smtp.Id=1 AND smtp.FromEmail LIKE @Pattern)))))
""";

    private static string MailboxPageSummarySql(string source,CommunicationMailboxScope? scope)
    {
        var (incoming,outgoing)=MailboxScopeFilters(scope);
        return source switch
        {
            "Incoming"=>$$"""
SELECT i.Id,'Incoming' Source,{{MailboxIncomingThreadKeySql}} ThreadKey,i.MessageId,i.Subject,LEFT(i.BodyText,4000) BodyText,
i.Sender FromAddress,i.FromName,COALESCE(i.ToJson,'[]') ToJson,COALESCE(i.CcJson,'[]') CcJson,IF(i.Direction='Outbound',COALESCE(i.BccJson,'[]'),'[]') BccJson,
i.Status,i.ReceivedAt DateUtc,COALESCE(i.Direction,'Inbound') Direction,COALESCE(state.IsRead,i.Direction='Outbound') IsRead,COALESCE(state.IsStarred,FALSE) IsStarred,COALESCE(state.IsArchived,FALSE) IsArchived,
GREATEST(i.ExpectedAttachmentCount,(SELECT COUNT(*) FROM notification_incoming_mail_attachments file WHERE file.IncomingMailId=i.Id)) AttachmentCount
FROM notification_incoming_mail i LEFT JOIN communication_mailbox_links l ON l.SourceKind='Incoming' AND l.SourceId=i.Id LEFT JOIN communication_mailbox_threads t ON t.Id=l.ThreadId
LEFT JOIN communication_mailbox_links original ON original.SourceKind='Outgoing' AND original.SourceId=i.QueueId LEFT JOIN communication_mailbox_threads originalThread ON originalThread.Id=original.ThreadId
LEFT JOIN notification_queue originalQueue ON originalQueue.Id=i.QueueId AND originalQueue.ClientId<=>i.ClientId
LEFT JOIN communication_mailbox_states state ON state.UserId=@Actor AND state.SourceKind='Incoming' AND state.SourceId=i.Id
WHERE i.Id IN @Ids {{incoming}}
""",
            "Outgoing"=>$$"""
SELECT q.Id,'Outgoing' Source,COALESCE(t.ThreadKey,CONCAT('queue:',q.Id)) ThreadKey,q.Subject,LEFT(q.BodyHtml,4000) BodyText,
COALESCE((SELECT ProviderMessageId FROM notification_logs log WHERE log.QueueId=q.Id AND log.Status='Sent' ORDER BY log.Id DESC LIMIT 1),'') MessageId,
COALESCE((SELECT FromAddress FROM employee_communication_messages sent WHERE sent.EmailQueueId=q.Id ORDER BY sent.Id LIMIT 1),smtp.FromEmail,'') FromAddress,COALESCE(smtp.FromName,'') FromName,
q.ToJson,q.CcJson,q.BccJson,q.Status,COALESCE(q.SentAt,q.CreatedAt) DateUtc,'Outbound' Direction,COALESCE(state.IsRead,TRUE) IsRead,COALESCE(state.IsStarred,FALSE) IsStarred,COALESCE(state.IsArchived,FALSE) IsArchived,
(SELECT COUNT(*) FROM notification_queue_attachments file WHERE file.QueueId=q.Id)+(CASE WHEN q.EventCode='RECRUITMENT_ROSTER.OFFER_SEND' THEN 1 ELSE 0 END)+(SELECT COUNT(*) FROM communication_mailbox_queue_releases copied WHERE copied.QueueId=q.Id) AttachmentCount
FROM notification_queue q LEFT JOIN notification_smtp_settings smtp ON smtp.Id=1 LEFT JOIN communication_mailbox_links l ON l.SourceKind='Outgoing' AND l.SourceId=q.Id LEFT JOIN communication_mailbox_threads t ON t.Id=l.ThreadId
LEFT JOIN communication_mailbox_states state ON state.UserId=@Actor AND state.SourceKind='Outgoing' AND state.SourceId=q.Id
WHERE q.Id IN @Ids {{outgoing}}
""",
            "Draft"=>"""
SELECT d.Id,'Draft' Source,COALESCE(t.ThreadKey,'') ThreadKey,d.Subject,LEFT(d.BodyHtml,4000) BodyText,COALESCE(smtp.FromEmail,'') FromAddress,COALESCE(smtp.FromName,'') FromName,
d.ToJson,d.CcJson,d.BccJson,'Draft' Status,d.UpdatedAtUtc DateUtc,'Outbound' Direction,TRUE IsRead,FALSE IsStarred,FALSE IsArchived,
(SELECT COUNT(*) FROM entity_attachments file WHERE file.entity_type='EMPLOYEE_COMMUNICATION_DRAFT' AND file.entity_id=d.Id AND file.is_current=TRUE AND file.is_deleted=FALSE)+(SELECT COUNT(*) FROM communication_mailbox_draft_files originalFile WHERE originalFile.DraftId=d.Id) AttachmentCount
FROM communication_mailbox_drafts d JOIN employee_communication_drafts original ON original.Id=d.Id LEFT JOIN notification_smtp_settings smtp ON smtp.Id=1 LEFT JOIN communication_mailbox_threads t ON t.Id=d.ThreadId
WHERE d.Id IN @Ids AND d.ActorUserId=@Actor AND original.Status='Draft' AND d.SentQueueId IS NULL
AND ((@ScopeType IS NULL AND d.ContextType IS NULL) OR d.ContextType=@ScopeType AND d.ContextId=@ScopeId AND d.ClientId=@ScopeClient)
""",
            _=>throw new InvalidOperationException("Select a valid mail source.")
        };
    }

    internal sealed class MailboxFolderStat
    {
        public string Source{get;set;}="";public string Direction{get;set;}="";public string Status{get;set;}="";
        public bool IsRead{get;set;}public bool IsArchived{get;set;}public int Total{get;set;}
    }
    private sealed class MailboxPageKey{public long Id{get;set;}public string Source{get;set;}="";}
}
