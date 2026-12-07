using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentTalentRepository
{
    private const string ManualAtsEvent = "ATS_UNAVAILABLE_MANUAL_REVIEW";
    private static async Task<Dictionary<long, ManualAtsContext>> ManualAtsContextsAsync(MySqlConnection db, long[] ids)
    {
        if (ids.Length == 0) return [];
        var rows = await db.QueryAsync<ManualAtsContext>(@"SELECT a.Id ApplicationId,CASE WHEN attachment.id IS NOT NULL AND attachment.is_deleted=FALSE THEN COALESCE(resume.Id,0) ELSE 0 END ResumeId,a.PositionId,
COALESCE(j.JobDescriptionVersionId,p.ApprovedJobDescriptionVersionId) JdId,SHA2(CONCAT_WS(CHAR(31),COALESCE(p.SnapshotJson,''),COALESCE(p.ExperienceRange,''),
COALESCE(p.RequiredSkills,''),COALESCE(p.PreferredSkills,''),p.PositionTitle),256) RoleFingerprint,c.UpdatedAt CandidateUpdated
FROM recruitment_candidate_applications a JOIN recruitment_open_positions p ON p.Id=a.PositionId
JOIN recruitment_candidates c ON c.Id=a.CandidateId
LEFT JOIN recruitment_candidate_resumes resume ON resume.Id=a.ResumeId AND resume.CandidateId=a.CandidateId
LEFT JOIN entity_attachments attachment ON attachment.public_id=CAST(resume.AttachmentPublicId AS CHAR(36))
LEFT JOIN recruitment_job_postings j ON j.Id=a.JobPostingId AND j.PositionId=p.Id
WHERE a.Id IN @Ids", new { Ids = ids });
        return rows.ToDictionary(x => x.ApplicationId);
    }
    private static async Task<Dictionary<long, RecruitmentManualAtsApproval>> ManualAtsApprovalsAsync(MySqlConnection db, long[] ids)
    {
        var contexts = await ManualAtsContextsAsync(db, ids);
        if (contexts.Count == 0) return [];
        var events = await db.QueryAsync<ManualAtsEventRow>(@"SELECT a.Id ApplicationId,e.MetadataJson,e.OccurredAt,e.ActorUserId
FROM recruitment_candidate_applications a JOIN person_activity_events e ON e.ClientId=a.ClientId AND e.CandidateId=a.CandidateId
AND e.ResourceType='RecruitmentApplication' AND e.ResourceId=CAST(a.Id AS CHAR) AND e.EventType=@Event
WHERE a.Id IN @Ids ORDER BY e.Id DESC", new { Ids = ids, Event = ManualAtsEvent });
        var result = new Dictionary<long, RecruitmentManualAtsApproval>();
        foreach (var item in events)
        {
            if (result.ContainsKey(item.ApplicationId)) continue;
            // Only the newest decision counts; malformed or outdated records never grant approval.
            var approval = new RecruitmentManualAtsApproval();
            try { approval = JsonSerializer.Deserialize<RecruitmentManualAtsApproval>(item.MetadataJson) ?? approval; }
            catch (JsonException) { }
            approval.Approved &= item.ActorUserId > 0 && approval.ContextKey == contexts[item.ApplicationId].Key;
            approval.ReviewedAtUtc = item.OccurredAt;
            result[item.ApplicationId] = approval;
        }
        return result;
    }
    public async Task<RecruitmentManualAtsApproval?> GetManualAtsApprovalAsync(long id, AuthUser user)
    {
        await using var db = Db(); await db.OpenAsync();
        return await ManualAtsApprovalContextAsync(db, id, user);
    }
    private static async Task<RecruitmentManualAtsApproval?> ManualAtsApprovalContextAsync(MySqlConnection db, long id, AuthUser user)
    {
        var app = await ApplicationByIdAsync(db, id, user);
        if (app is null) return null;
        var context = (await ManualAtsContextsAsync(db, [id])).GetValueOrDefault(id);
        if (context is null) return null;
        var approval = (await ManualAtsApprovalsAsync(db, [id])).GetValueOrDefault(id) ?? new();
        approval.ContextKey = context.Key;
        approval.Approved &= !app.AtsScore.HasValue;
        approval.CanApprove = RecruitmentEligibilityReviewPolicy.CanApproveExceptions(user) && !app.AtsScore.HasValue && context.ResumeId > 0;
        return approval;
    }
    public async Task<(RecruitmentManualAtsApproval? Row, string Error)> SaveManualAtsApprovalAsync(long id, SaveRecruitmentManualAtsApproval request, AuthUser user, CancellationToken ct)
    {
        if (!RecruitmentEligibilityReviewPolicy.CanApproveExceptions(user)) return (null, "Recruitment administration permission is required.");
        await using var db = Db(); await db.OpenAsync(ct);
        if (await RecruitmentApplicationResumeGuard.AcquireAsync(db, id, ct) != 1) return (null, "The application is being updated. Please retry after it finishes.");
        try
        {
            var app = await ApplicationByIdAsync(db, id, user);
            if (app is null) return (null, "Application was not found.");
            var context = (await ManualAtsContextsAsync(db, [id])).GetValueOrDefault(id);
            if (context is null) return (null, "Application was not found.");
            var error = RecruitmentManualAtsPolicy.Validate(user, request, context.Key, app.AtsScore.HasValue, context.ResumeId);
            if (error.Length > 0) return (null, error);
            var row = new RecruitmentManualAtsApproval { ContextKey = context.Key, Approved = request.Approve,
                Reason = request.Reason.Trim(), Reviewer = user.DisplayName.Length > 0 ? user.DisplayName : user.Email, ReviewedAtUtc = DateTime.UtcNow };
            await WriteActivityAsync(db, app.ClientId, app.CandidateId, null, "RECRUITMENT", ManualAtsEvent,
                request.Approve ? "Manually approved - ATS unavailable" : "Manual ATS approval withdrawn", row.Reason,
                "RecruitmentApplication", id.ToString(), user, metadataJson: JsonSerializer.Serialize(row));
            return (await ManualAtsApprovalContextAsync(db, id, user), "");
        }
        finally { await RecruitmentApplicationResumeGuard.ReleaseAsync(db, id); }
    }
    private sealed class ManualAtsContext
    {
        public long ApplicationId { get; set; }
        public long ResumeId { get; set; }
        public long PositionId { get; set; }
        public long? JdId { get; set; }
        public string RoleFingerprint { get; set; } = "";
        public DateTime CandidateUpdated { get; set; }
        public string Key => RecruitmentManualAtsPolicy.ContextKey(ApplicationId, ResumeId, PositionId, JdId, RoleFingerprint, CandidateUpdated);
    }
    private sealed class ManualAtsEventRow
    {
        public long ApplicationId { get; set; }
        public string MetadataJson { get; set; } = "{}";
        public int? ActorUserId { get; set; }
        public DateTime OccurredAt { get; set; }
    }
}
