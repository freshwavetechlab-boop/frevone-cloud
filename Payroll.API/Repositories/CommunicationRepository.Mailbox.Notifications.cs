using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class CommunicationRepository
{
    internal static bool CanReadMailboxNotifications(AuthUser user) => user.Id > 0 && user.IsActive && !user.MustChangePassword
        && (CanUseGlobalMailbox(user) || RecruitmentPermissions.Has(user, "recruitment.offer.issue"));

    // Reuses each user's existing mailbox read/archive state. Merely listing
    // notifications never changes IMAP flags, starts a sync, or creates records.
    public async Task<CommunicationMailboxNotificationPage> MailboxNotificationsAsync(AuthUser user, int offset = 0, int limit = 20, CancellationToken token = default)
    {
        if (!CanReadMailboxNotifications(user)) throw new UnauthorizedAccessException();
        if (offset < 0 || limit is < 1 or > 50) throw new InvalidOperationException("Choose a valid notification page (1–50 messages).");
        await using var db = Db();
        await db.OpenAsync(token);
        var global = CanUseGlobalMailbox(user);
        var rosterIds = Array.Empty<long>();
        var offerIds = Array.Empty<long>();
        const string unread = "COALESCE(i.Direction,'Inbound')='Inbound' AND COALESCE(state.IsRead,FALSE)=FALSE AND COALESCE(state.IsArchived,FALSE)=FALSE";
        if (!global)
        {
            // Only contexts that actually have unread incoming mail are examined.
            // The same client, location and pipeline access helpers used by the
            // record mailbox determine what may appear in this aggregate feed.
            var contexts = (await db.QueryAsync<MailboxNotificationContext>(new CommandDefinition($"""
SELECT DISTINCT 'Roster' Type,r.Id,r.ClientId,r.WorkLocationId,0 ApplicationId
FROM communication_mailbox_contexts ctx JOIN recruitment_document_roster r ON ctx.ContextType='Roster' AND r.Id=ctx.ContextId AND r.ClientId=ctx.ClientId AND r.CandidateId=ctx.CandidateId
JOIN notification_incoming_mail i ON ctx.SourceKind='Incoming' AND i.Id=ctx.SourceId
LEFT JOIN communication_mailbox_states state ON state.UserId=@Actor AND state.SourceKind='Incoming' AND state.SourceId=i.Id
WHERE {unread} AND (@BoundClient IS NULL OR r.ClientId=@BoundClient) AND (@Selected=FALSE OR r.ClientId IN @Assigned)
UNION ALL
SELECT DISTINCT 'Offer',o.Id,app.ClientId,NULLIF(p.BranchId,0),app.Id
FROM communication_mailbox_contexts ctx JOIN recruitment_offers o ON ctx.ContextType='Offer' AND o.Id=ctx.ContextId AND o.ClientId=ctx.ClientId
JOIN recruitment_candidate_applications app ON app.Id=o.ApplicationId AND app.ClientId=ctx.ClientId AND app.CandidateId=ctx.CandidateId
JOIN recruitment_open_positions p ON p.Id=app.PositionId AND p.ClientId=app.ClientId
JOIN notification_incoming_mail i ON ctx.SourceKind='Incoming' AND i.Id=ctx.SourceId
LEFT JOIN communication_mailbox_states state ON state.UserId=@Actor AND state.SourceKind='Incoming' AND state.SourceId=i.Id
WHERE {unread} AND (@BoundClient IS NULL OR app.ClientId=@BoundClient) AND (@Selected=FALSE OR app.ClientId IN @Assigned)
""", new { Actor = user.Id, BoundClient = user.ClientId, Selected = SelectedClientAccess.IsSelected(user), Assigned = user.AssignedClientIds }, cancellationToken: token))).ToList();
            var locationsByClient = new Dictionary<int, HashSet<int>>();
            foreach (var client in contexts.Select(row => row.ClientId).Distinct())
                locationsByClient[client] = (await RecruitmentAccessScope.WorkLocationsAsync(db, user, client)).Select(location => location.Id).ToHashSet();
            // Match ResolveMailboxScopeAsync exactly, including inactive/removed
            // positive location IDs even for an unrestricted client-level user.
            contexts = contexts.Where(row => SelectedClientAccess.Allows(user, row.ClientId) && (!user.ClientId.HasValue || user.ClientId == row.ClientId)
                && (row.WorkLocationId is > 0 ? locationsByClient[row.ClientId].Contains(row.WorkLocationId.Value) : !RecruitmentAccessScope.IsRestricted(user))).ToList();
            var allowedApplications = await RecruitmentPipelineStageAccess.AllowedApplicationIdsAsync(db, contexts.Where(row => row.Type == "Offer").Select(row => row.ApplicationId), user);
            rosterIds = contexts.Where(row => row.Type == "Roster").Select(row => row.Id).Distinct().ToArray();
            offerIds = contexts.Where(row => row.Type == "Offer" && allowedApplications.Contains(row.ApplicationId)).Select(row => row.Id).Distinct().ToArray();
            if (rosterIds.Length == 0 && offerIds.Length == 0) return new([], 0, offset, limit);
        }
        var contextSql = """
SELECT ctx.SourceId,ctx.ContextType,ctx.ContextId,ctx.ClientId,
 ROW_NUMBER() OVER(PARTITION BY ctx.SourceId ORDER BY ctx.ContextType DESC,ctx.ContextId) Priority
FROM communication_mailbox_contexts ctx
LEFT JOIN recruitment_document_roster r ON ctx.ContextType='Roster' AND r.Id=ctx.ContextId AND r.ClientId=ctx.ClientId AND r.CandidateId=ctx.CandidateId
LEFT JOIN recruitment_offers o ON ctx.ContextType='Offer' AND o.Id=ctx.ContextId AND o.ClientId=ctx.ClientId
LEFT JOIN recruitment_candidate_applications app ON app.Id=o.ApplicationId AND app.ClientId=ctx.ClientId AND app.CandidateId=ctx.CandidateId
WHERE ctx.SourceKind='Incoming' AND ((ctx.ContextType='Roster' AND r.Id IN @RosterIds) OR (ctx.ContextType='Offer' AND app.Id IS NOT NULL AND o.Id IN @OfferIds))
""";
        var contextJoin = global ? "" : $"JOIN ({contextSql}) context ON context.SourceId=i.Id AND context.Priority=1";
        var from = $"""
FROM notification_incoming_mail i
LEFT JOIN communication_mailbox_states state ON state.UserId=@Actor AND state.SourceKind='Incoming' AND state.SourceId=i.Id
{contextJoin}
WHERE {unread}
""";
        var args = new { Actor = user.Id, RosterIds = rosterIds, OfferIds = offerIds, Offset = offset, Limit = limit };
        var total = await db.ExecuteScalarAsync<int>(new CommandDefinition("SELECT COUNT(*) " + from, args, cancellationToken: token));
        var contextColumns = global ? "NULL ContextType,NULL ContextId,NULL ClientId" : "context.ContextType,context.ContextId,context.ClientId";
        var items = (await db.QueryAsync<CommunicationMailboxNotification>(new CommandDefinition($"SELECT i.Id,i.Subject,i.Sender FromAddress,COALESCE(i.FromName,'') FromName,i.ReceivedAt ReceivedAtUtc,{contextColumns} {from} ORDER BY i.ReceivedAt DESC,i.Id DESC LIMIT @Limit OFFSET @Offset", args, cancellationToken: token))).ToList();
        foreach (var item in items) item.ReceivedAtUtc = DateTime.SpecifyKind(item.ReceivedAtUtc, DateTimeKind.Utc);
        return new(items, total, offset, limit);
    }

    private sealed class MailboxNotificationContext
    {
        public string Type { get; set; } = "";
        public long Id { get; set; }
        public int ClientId { get; set; }
        public int? WorkLocationId { get; set; }
        public long ApplicationId { get; set; }
    }
}
