using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class CommunicationRepository
{
    public async Task<List<CommunicationMailboxRecipient>> MailboxRecipientsAsync(AuthUser user,string? search,int limit=25,CommunicationMailboxScope? scope=null,CancellationToken token=default)
    {
        RequireMailboxUser(user,scope);ValidateRecipientQuery(search,limit);
        await using var db=Db();await db.OpenAsync(token);await RequireMailboxScopeAsync(db,user,scope);
        return await ReadRecipientDirectoryAsync(db,user,search?.Trim()??"",limit,scope?.ClientId,scope,token);
    }

    public async Task<List<CommunicationMailboxRecipient>> RecruitmentMailRecipientsAsync(int clientId,AuthUser user,string? search,int limit=25,CancellationToken token=default)
    {
        if(user.Id<=0||!user.IsActive||user.MustChangePassword||!RecruitmentPermissions.Has(user,"recruitment.offer.issue")
            ||!SelectedClientAccess.Allows(user,clientId)||(user.ClientId.HasValue&&user.ClientId!=clientId))throw new UnauthorizedAccessException();
        ValidateRecipientQuery(search,limit);await using var db=Db();await db.OpenAsync(token);
        return await ReadRecipientDirectoryAsync(db,user,search?.Trim()??"",limit,clientId,null,token);
    }

    private static void ValidateRecipientQuery(string? search,int limit)
    {if(search?.Length>200||limit is <1 or >50)throw new InvalidOperationException("Search recipients with up to 200 characters and a limit from 1 to 50.");}

    internal static List<CommunicationMailboxRecipient> RecipientOptions(IEnumerable<CommunicationMailboxRecipient> candidates,string search,int limit)
    {
        var result=new List<CommunicationMailboxRecipient>();var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach(var item in candidates)
        {
            if(!ExcelPayslipRepository.TryEmail(item.Email,out var email))continue;
            if(search.Length>0&&!email.Contains(search,StringComparison.OrdinalIgnoreCase)&&!item.DisplayName.Contains(search,StringComparison.OrdinalIgnoreCase))continue;
            if(!seen.Add(email))continue;
            result.Add(new(email,item.DisplayName.Trim(),item.Source));if(result.Count==limit)break;
        }
        return result;
    }

    private static async Task<List<CommunicationMailboxRecipient>> ReadRecipientDirectoryAsync(MySqlConnection db,AuthUser user,string search,int limit,int? clientId,CommunicationMailboxScope? scope,CancellationToken token)
    {
        var candidates=new List<CommunicationMailboxRecipient>{new(user.Email,user.DisplayName,"You")};
        var sender=await db.QuerySingleOrDefaultAsync<RecipientContact>(new CommandDefinition("SELECT FromEmail Email,FromName DisplayName FROM notification_smtp_settings WHERE Id=1",cancellationToken:token));
        if(sender is not null)candidates.Add(new(sender.Email,sender.DisplayName,"Shared mailbox"));
        int[]? locations=null;
        if(clientId.HasValue)
        {
            if(scope is not null)
            {
                var location=scope.Type=="Roster"
                    ?await db.ExecuteScalarAsync<int?>(new CommandDefinition("SELECT WorkLocationId FROM recruitment_document_roster WHERE Id=@Id AND ClientId=@ClientId",scope,cancellationToken:token))
                    :await db.ExecuteScalarAsync<int?>(new CommandDefinition("SELECT NULLIF(p.BranchId,0) FROM recruitment_offers o JOIN recruitment_candidate_applications a ON a.Id=o.ApplicationId JOIN recruitment_open_positions p ON p.Id=a.PositionId WHERE o.Id=@Id AND a.ClientId=@ClientId",scope,cancellationToken:token));
                locations=location.HasValue?[location.Value]:[];
            }
            else if(RecruitmentAccessScope.IsRestricted(user))locations=(await RecruitmentAccessScope.WorkLocationsAsync(db,user,clientId.Value)).Select(location=>location.Id).ToArray();
        }

        // Recent addresses come from already authorized mail envelopes, never body
        // text. Blind copies are suggested only to the actor who composed them.
        var before=long.MaxValue;
        while(RecipientOptions(candidates,search,limit).Count<limit)
        {
            token.ThrowIfCancellationRequested();
            var rows=await ReadRecipientHistoryAsync(db,user,search,clientId,scope,locations,before,token);
            if(rows.Count==0)break;
            var applicationIds=rows.Where(row=>row.ApplicationId>0).Select(row=>row.ApplicationId).Distinct().ToArray();
            var allowed=applicationIds.Length==0?[]:await RecruitmentPipelineStageAccess.AllowedApplicationIdsAsync(db,applicationIds,user);
            foreach(var row in rows)
            {
                if(row.ApplicationId>0&&!allowed.Contains(row.ApplicationId))continue;
                candidates.Add(new(row.Email,row.DisplayName,"Recent mail"));
                foreach(var email in ReadRecipientAddresses(row.ToJson).Concat(ReadRecipientAddresses(row.CcJson)))candidates.Add(new(email,"","Recent mail"));
                if(row.ActorUserId==user.Id)foreach(var email in ReadRecipientAddresses(row.BccJson))candidates.Add(new(email,"","Your mail"));
            }
            if(rows.Count<100||clientId is null||scope is not null)break;
            before=rows[^1].Id;
        }

        var parameters=new{Client=clientId,AllClients=clientId is null,AllLocations=locations is null,Locations=locations is {Length:>0}?locations:[0],Pattern="%"+search+"%",Search=search,Limit=limit};
        if(RecipientOptions(candidates,search,limit).Count<limit)
        {
            var employees=await db.QueryAsync<RecipientContact>(new CommandDefinition("""
SELECT e.WorkEmail Email,TRIM(CONCAT_WS(' ',e.FirstName,e.LastName)) DisplayName FROM employees e
WHERE e.IsActive=TRUE AND e.WorkEmail<>'' AND (@AllClients=TRUE OR e.ClientId=@Client)
AND (@AllLocations=TRUE OR e.WorkLocationId IN @Locations)
AND (@Search='' OR e.WorkEmail LIKE @Pattern OR e.FirstName LIKE @Pattern OR e.LastName LIKE @Pattern)
ORDER BY e.FirstName,e.LastName,e.Id LIMIT @Limit
""",parameters,cancellationToken:token));
            candidates.AddRange(employees.Select(item=>new CommunicationMailboxRecipient(item.Email,item.DisplayName,"Employee")));
        }
        if(RecipientOptions(candidates,search,limit).Count<limit)
        {
            var users=await db.QueryAsync<RecipientContact>(new CommandDefinition("""
SELECT u.Email,u.DisplayName FROM authusers u LEFT JOIN employees e ON e.Id=u.EmployeeId AND e.IsActive=TRUE
WHERE u.IsActive=TRUE AND u.Email<>'' AND (@AllClients=TRUE OR ((u.ClientId IS NULL OR u.ClientId=@Client) AND (e.ClientId=@Client OR (@AllLocations=TRUE AND u.ClientId=@Client))))
AND (@AllLocations=TRUE OR e.WorkLocationId IN @Locations)
AND (@Search='' OR u.Email LIKE @Pattern OR u.DisplayName LIKE @Pattern)
ORDER BY u.DisplayName,u.Id LIMIT @Limit
""",parameters,cancellationToken:token));
            candidates.AddRange(users.Select(item=>new CommunicationMailboxRecipient(item.Email,item.DisplayName,"User")));
        }
        if(RecipientOptions(candidates,search,limit).Count<limit&&await MailTableExistsAsync(db,"recruitment_document_roster"))
        {
            var roster=await db.QueryAsync<RecipientContact>(new CommandDefinition("""
SELECT DISTINCT c.Email,TRIM(CONCAT_WS(' ',c.FirstName,c.LastName)) DisplayName FROM recruitment_document_roster r
JOIN recruitment_candidates c ON c.Id=r.CandidateId AND c.ClientId=r.ClientId
WHERE c.ProfileStatus<>'Archived' AND c.Email<>'' AND (@AllClients=TRUE OR r.ClientId=@Client)
AND (@AllLocations=TRUE OR r.WorkLocationId IN @Locations)
AND (@Search='' OR c.Email LIKE @Pattern OR c.FirstName LIKE @Pattern OR c.LastName LIKE @Pattern)
ORDER BY DisplayName,c.Email LIMIT @Limit
""",parameters,cancellationToken:token));
            candidates.AddRange(roster.Select(item=>new CommunicationMailboxRecipient(item.Email,item.DisplayName,"Candidate")));
        }
        if(scope is not null)
        {
            var subject=await db.QuerySingleOrDefaultAsync<RecipientContact>(new CommandDefinition("SELECT Email,TRIM(CONCAT_WS(' ',FirstName,LastName)) DisplayName FROM recruitment_candidates WHERE Id=@CandidateId AND ProfileStatus<>'Archived'",scope,cancellationToken:token));
            if(subject is not null)candidates.Add(new(subject.Email,subject.DisplayName,"Candidate"));
        }
        var after=0L;
        while(RecipientOptions(candidates,search,limit).Count<limit)
        {
            token.ThrowIfCancellationRequested();
            var apps=(await db.QueryAsync<RecipientContact>(new CommandDefinition("""
SELECT a.Id ApplicationId,c.Email,TRIM(CONCAT_WS(' ',c.FirstName,c.LastName)) DisplayName
FROM recruitment_candidate_applications a JOIN recruitment_candidates c ON c.Id=a.CandidateId JOIN recruitment_open_positions p ON p.Id=a.PositionId AND p.ClientId=a.ClientId
WHERE a.Id>@After AND c.ProfileStatus<>'Archived' AND c.Email<>'' AND (@AllClients=TRUE OR a.ClientId=@Client)
AND (@AllLocations=TRUE OR NULLIF(p.BranchId,0) IN @Locations)
AND (@Search='' OR c.Email LIKE @Pattern OR c.FirstName LIKE @Pattern OR c.LastName LIKE @Pattern)
ORDER BY a.Id LIMIT 100
""",new{parameters.Client,parameters.AllClients,parameters.AllLocations,parameters.Locations,parameters.Pattern,parameters.Search,After=after},cancellationToken:token))).ToList();
            if(apps.Count==0)break;
            var allowed=clientId is null?apps.Select(item=>item.ApplicationId).ToHashSet():await RecruitmentPipelineStageAccess.AllowedApplicationIdsAsync(db,apps.Select(item=>item.ApplicationId),user);
            candidates.AddRange(apps.Where(item=>allowed.Contains(item.ApplicationId)).Select(item=>new CommunicationMailboxRecipient(item.Email,item.DisplayName,"Candidate")));
            if(apps.Count<100)break;after=apps[^1].ApplicationId;
        }
        return RecipientOptions(candidates,search,limit);
    }

    private static IEnumerable<string> ReadRecipientAddresses(string? json)
    {try{return MailAddressJson(json);}catch(JsonException){return [];}}

    private static async Task<List<RecipientHistory>> ReadRecipientHistoryAsync(MySqlConnection db,AuthUser user,string search,int? clientId,CommunicationMailboxScope? scope,int[]? locations,long before,CancellationToken token)
    {
        const string match="(@Search='' OR history.Email LIKE @Pattern OR history.ToJson LIKE @Pattern OR history.CcJson LIKE @Pattern OR (history.ActorUserId=@Actor AND history.BccJson LIKE @Pattern))";
        var args=new{Actor=user.Id,Client=clientId,Pattern="%"+search+"%",Search=search,Before=before,AllLocations=locations is null,Locations=locations is {Length:>0}?locations:[0],ScopeType=scope?.Type,ScopeId=scope?.Id,ScopeClient=scope?.ClientId};
        var history="""
SELECT q.Id,'Outgoing' Source,COALESCE((SELECT FromAddress FROM employee_communication_messages m WHERE m.EmailQueueId=q.Id ORDER BY m.Id LIMIT 1),'') Email,'' DisplayName,
q.ToJson,q.CcJson,q.BccJson,COALESCE((SELECT CreatedByUserId FROM employee_communication_messages m WHERE m.EmailQueueId=q.Id ORDER BY m.Id LIMIT 1),0) ActorUserId,q.CreatedAt DateUtc
FROM notification_queue q
UNION ALL
SELECT i.Id,'Incoming',i.Sender,i.FromName,COALESCE(i.ToJson,'[]'),COALESCE(i.CcJson,'[]'),'[]',0,i.ReceivedAt FROM notification_incoming_mail i
UNION ALL
SELECT d.Id,'Draft','', '',d.ToJson,d.CcJson,d.BccJson,d.ActorUserId,d.UpdatedAtUtc FROM communication_mailbox_drafts d WHERE d.ActorUserId=@Actor
""";
        string sql;
        if(scope is not null)sql=$"SELECT history.*,0 ApplicationId FROM ({history}) history JOIN ({MailboxMetadataRowsSql(scope)}) permitted ON permitted.Source=history.Source AND permitted.Id=history.Id WHERE {match} ORDER BY history.DateUtc DESC,history.Id DESC LIMIT 100";
        else if(clientId is null)sql=$"SELECT history.*,0 ApplicationId FROM ({history}) history WHERE {match} ORDER BY history.DateUtc DESC,history.Id DESC LIMIT 100";
        else sql=$$"""
SELECT history.*,COALESCE(app.Id,0) ApplicationId FROM ({{history}}) history
JOIN (
 SELECT ctx.SourceKind Source,ctx.SourceId Id,ctx.ContextType Type,ctx.ContextId Target,ctx.CandidateId FROM communication_mailbox_contexts ctx WHERE ctx.ClientId=@Client
 UNION
 SELECT 'Outgoing',m.EmailQueueId,IF(cv.RosterId IS NOT NULL,'Roster','Offer'),COALESCE(cv.RosterId,cv.OfferId),cv.CandidateId FROM employee_communication_messages m JOIN employee_communication_conversations cv ON cv.Id=m.ConversationId WHERE cv.ClientId=@Client AND m.EmailQueueId IS NOT NULL AND cv.EmployeeId IS NULL AND (cv.RosterId IS NOT NULL OR cv.OfferId IS NOT NULL)
 UNION
 SELECT 'Incoming',m.IncomingMailId,IF(cv.RosterId IS NOT NULL,'Roster','Offer'),COALESCE(cv.RosterId,cv.OfferId),cv.CandidateId FROM employee_communication_messages m JOIN employee_communication_conversations cv ON cv.Id=m.ConversationId WHERE cv.ClientId=@Client AND m.IncomingMailId IS NOT NULL AND cv.EmployeeId IS NULL AND (cv.RosterId IS NOT NULL OR cv.OfferId IS NOT NULL)
) context ON context.Source=history.Source AND context.Id=history.Id
LEFT JOIN recruitment_document_roster roster ON context.Type='Roster' AND roster.Id=context.Target AND roster.ClientId=@Client AND roster.CandidateId=context.CandidateId
LEFT JOIN recruitment_offers offerRow ON context.Type='Offer' AND offerRow.Id=context.Target AND offerRow.ClientId=@Client
LEFT JOIN recruitment_candidate_applications app ON app.Id=offerRow.ApplicationId AND app.ClientId=@Client AND app.CandidateId=context.CandidateId
LEFT JOIN recruitment_open_positions positionRow ON positionRow.Id=app.PositionId AND positionRow.ClientId=@Client
WHERE history.Id<@Before AND {{match}} AND ((roster.Id IS NOT NULL AND (@AllLocations=TRUE OR roster.WorkLocationId IN @Locations)) OR (app.Id IS NOT NULL AND (@AllLocations=TRUE OR NULLIF(positionRow.BranchId,0) IN @Locations)))
ORDER BY history.Id DESC LIMIT 100
""";
        return (await db.QueryAsync<RecipientHistory>(new CommandDefinition(sql,args,cancellationToken:token))).ToList();
    }

    private class RecipientContact{public string Email{get;set;}="";public string DisplayName{get;set;}="";public long ApplicationId{get;set;}}
    private sealed class RecipientHistory:RecipientContact
    {public long Id{get;set;}public string ToJson{get;set;}="[]";public string CcJson{get;set;}="[]";public string BccJson{get;set;}="[]";public int ActorUserId{get;set;}}
}
