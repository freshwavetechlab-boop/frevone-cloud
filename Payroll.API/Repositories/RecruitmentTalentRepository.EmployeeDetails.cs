using Dapper;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentTalentRepository
{
    public sealed class EmployeeHiringApplication
    {
        public long Id { get; set; }
        public long CandidateId { get; set; }
        public string ApplicationCode { get; set; } = "";
        public string PositionCode { get; set; } = "";
        public string PositionTitle { get; set; } = "";
        public string SourceType { get; set; } = "";
        public string JobDescriptionTitle { get; set; } = "";
        public int? JobDescriptionVersion { get; set; }
        public string JobDescriptionSummary { get; set; } = "";
        public bool FromJobPosting { get; set; }
        internal string? ResumeId { get; set; }
        public string? ResumePublicId { get; set; }
    }

    public sealed record EmployeeHiringDetails(IReadOnlyList<EmployeeHiringApplication> Applications,
        IReadOnlyList<EntityAttachment> Documents, IReadOnlyList<RecruitmentRosterSimpleJdLink> RosterJobDescriptions, bool CanViewHiring);

    public async Task<EmployeeHiringDetails> GetEmployeeHiringDetailsAsync(int employeeId, int clientId,
        AuthUser user, AttachmentRepository attachments)
    {
        var scopedUser = SelectedClientAccess.ForRequest(user, clientId);
        var canViewHiring = RecruitmentPermissions.Has(user, "recruitment.candidate.view");
        await using var db = Db();
        await db.OpenAsync();
        var scope = new { EmployeeId = employeeId, ClientId = clientId };
        var applications = (await db.QueryAsync<EmployeeHiringApplication>("""
SELECT a.Id,a.CandidateId,a.ApplicationCode,p.PositionCode,p.PositionTitle,a.SourceType,
       COALESCE(jd.Title,'') JobDescriptionTitle,jd.VersionNumber JobDescriptionVersion,
       COALESCE(NULLIF(jd.Summary,''),jd.RolePurpose,'') JobDescriptionSummary,
       (posting.JobDescriptionVersionId IS NOT NULL) FromJobPosting,
       CAST(resume.AttachmentPublicId AS CHAR(36)) ResumeId
FROM recruitment_candidate_applications a
JOIN recruitment_candidates c ON c.Id=a.CandidateId AND (c.EmployeeId IS NULL OR c.EmployeeId<=0 OR c.EmployeeId=@EmployeeId)
JOIN recruitment_open_positions p ON p.Id=a.PositionId AND p.ClientId=a.ClientId
LEFT JOIN recruitment_job_postings posting ON posting.Id=COALESCE(a.JobPostingId,
    CASE WHEN a.SourceType='Public Job' THEN a.SourceReferenceId END) AND posting.PositionId=p.Id
LEFT JOIN recruitment_job_description_versions jd ON jd.Id=COALESCE(posting.JobDescriptionVersionId,p.ApprovedJobDescriptionVersionId)
    AND jd.RequisitionId=p.RequisitionId AND jd.ClientId=a.ClientId
LEFT JOIN recruitment_candidate_resumes resume ON resume.Id=a.ResumeId AND resume.CandidateId=c.Id
WHERE a.JoinedEmployeeId=@EmployeeId AND a.ClientId=@ClientId AND a.ApplicationType='Application'
ORDER BY a.LastStageChangedAt DESC,a.Id DESC
""", scope)).ToArray();
        var allowedApplications = await RecruitmentPipelineStageAccess.AllowedApplicationIdsAsync(db, applications.Select(row => row.Id), scopedUser);
        var visibleApplications = new List<EmployeeHiringApplication>();
        foreach (var row in applications)
            if (allowedApplications.Contains(row.Id) && await RecruitmentAccessScope.CanAccessApplicationWorkLocationAsync(db, scopedUser, row.Id))
                visibleApplications.Add(row);

        var links = (await db.QueryAsync<AttachmentRepository.EmployeeDocumentLink>("""
SELECT Id CandidateId,EmployeeId FROM recruitment_candidates WHERE EmployeeId=@EmployeeId AND ClientId IN(0,@ClientId)
""", scope)).ToList();
        var hasRosterLink = await db.ExecuteScalarAsync<bool>("""
SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
  AND table_name='recruitment_document_roster' AND column_name='EmployeeId')
""");
        if (hasRosterLink)
        {
            links.AddRange(await db.QueryAsync<AttachmentRepository.EmployeeDocumentLink>("""
SELECT CandidateId,EmployeeId FROM recruitment_document_roster WHERE ClientId=@ClientId AND EmployeeId=@EmployeeId
""", scope));
        }
        var candidateIds = links.Select(row => row.CandidateId).Concat(visibleApplications.Select(row => row.CandidateId)).Distinct().ToArray();
        if (candidateIds.Length == 0) return new([], [], [], canViewHiring);

        var candidateLinks = await db.QueryAsync<AttachmentRepository.EmployeeDocumentLink>(
            "SELECT Id CandidateId,EmployeeId FROM recruitment_candidates WHERE Id IN @Ids", new { Ids = candidateIds });
        var rosterLinks = hasRosterLink
            ? await db.QueryAsync<AttachmentRepository.EmployeeDocumentLink>(
                "SELECT CandidateId,EmployeeId FROM recruitment_document_roster WHERE CandidateId IN @Ids AND ClientId=@ClientId",
                new { Ids = candidateIds, ClientId = clientId })
            : [];
        var linkedIds = AttachmentRepository.ResolveEmployeeDocumentCandidateLinks(
            links.Concat(candidateLinks).Concat(visibleApplications.Select(row => new AttachmentRepository.EmployeeDocumentLink
                { CandidateId = row.CandidateId, EmployeeId = employeeId })), rosterLinks, employeeId);
        visibleApplications.RemoveAll(row => !linkedIds.Contains(row.CandidateId));

        var files = new List<EntityAttachment>();
        foreach (var candidateId in linkedIds)
        {
            // A joined application outside this user's work-location or stage scope cannot contribute files.
            if (applications.Any(row => row.CandidateId == candidateId)
                && !visibleApplications.Any(row => row.CandidateId == candidateId)) continue;
            var resumeIds = visibleApplications.Where(row => row.CandidateId == candidateId && row.ResumeId is not null)
                .Select(row => row.ResumeId!).ToHashSet(StringComparer.OrdinalIgnoreCase);
            var candidateFiles = await attachments.GetAttachmentsAsync("CANDIDATE", candidateId, scopedUser);
            files.AddRange(candidateFiles.Where(file => file.ClientId == clientId
                || file.ClientId == 0 && resumeIds.Contains(file.PublicId.ToString())));
        }
        var visibleFileIds = files.Select(file => file.PublicId.ToString()).ToHashSet(StringComparer.OrdinalIgnoreCase);
        foreach (var row in visibleApplications)
            row.ResumePublicId = row.ResumeId is not null && visibleFileIds.Contains(row.ResumeId) ? row.ResumeId : null;

        var rosterIds = hasRosterLink && linkedIds.Count > 0
            ? (await db.QueryAsync<long>("""
SELECT Id FROM recruitment_document_roster
WHERE ClientId=@ClientId AND EmployeeId=@EmployeeId AND CandidateId IN @CandidateIds
""", new { EmployeeId = employeeId, ClientId = clientId, CandidateIds = linkedIds.ToArray() })).ToArray()
            : [];
        var rosterJds = await RecruitmentDocumentRepository.EmployeeRosterJdLinksAsync(db, clientId, user, rosterIds);
        return new(canViewHiring ? visibleApplications : [], files.DistinctBy(file => file.PublicId).ToArray(), rosterJds, canViewHiring);
    }
}
