using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using Dapper;
using Microsoft.AspNetCore.Http;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentTalentRepository(
    IConfiguration configuration,
    AttachmentRepository attachments,
    AttachmentStorageService attachmentStorage,
    ResumeParsingService resumeParser,
    RecruitmentSemanticScoringService semanticScoring,
    RecruitmentAiScoringService aiScoring,
    TemplatePdfService templatePdf,
    BrandedOfferPdfService brandedOfferPdf,
    EngineRuntimeMonitor engineMonitor,
    EmployeeRepository employees,
    WorkflowRepository workflows,
    ILogger<RecruitmentTalentRepository> logger,
    ResumePreviewCache? previewCache = null)
{
    private const int GlobalTalentPoolClientId = 0;
    private const string StandardApplicationType = "Application";
    private const string TalentPoolMatchApplicationType = "TalentPoolMatch";
    private MySqlConnection Db() => new(configuration.GetConnectionString("Default"));
    private static readonly AtsCriterionDefinition[] AtsCriterionDefinitions =
    [
        new("requiredSkills", "Required skills", "SkillMatch", 35m, 10),
        new("preferredSkills", "Preferred skills", "SkillMatch", 10m, 20),
        new("experience", "Relevant experience", "ExperienceRange", 20m, 30),
        new("qualification", "Qualification", "TextMatch", 10m, 40),
        new("certifications", "Certifications", "TextMatch", 5m, 50),
        new("roleSimilarity", "Role similarity", "TokenSimilarity", 10m, 60),
        new("location", "Location", "LocationMatch", 5m, 70),
        new("noticePeriod", "Notice period", "NoticePeriod", 5m, 80)
    ];
    private static readonly string[] AtsWeightKeys = AtsCriterionDefinitions.Select(row => row.Code).ToArray();
    private static readonly string[] InterviewStatuses = ["Scheduled", "Rescheduled", "Completed", "Cancelled", "No Show"];
    private static readonly string[] InterviewResults = ["Pending", "Selected", "Rejected", "On Hold", "No Show", "Reschedule"];
    private static readonly string[] InterviewRecommendations = ["Strong Hire", "Hire", "On Hold", "No Hire", "Strong No Hire"];
    private static readonly string[] OfferStatuses = ["Draft", "Pending Approval", "Approved", "Pending Candidate", "Released", "Negotiation", "Accepted", "Rejected", "Expired", "Withdrawn"];
    private static readonly string[] CandidateProfileStatuses = ["Active", "Inactive", "Joined", "Archived"];
    private static readonly string[] CandidateConsentStatuses = ["Pending", "Granted", "Revoked"];

    public async Task InitializeAsync()
    {
        await using var db = Db();
        await db.OpenAsync();
        await EnsureTablesAsync(db);
        await EnsureExistingColumnsAsync(db);
        await EnsureAiProviderPoolSchemaAsync(db);
        await EnsureTalentPoolMatchIndexAsync(db);
        await EnsureOfferIndexesAsync(db);
        await SeedAttachmentConfigurationsAsync(db);
        await MigrateLegacyRecruitmentIntelligenceAsync(db);
        await DropObsoleteAtsConfigurationColumnsAsync(db);
        await SeedScoringProfilesAsync(db);
        await SeedMissingScoringProfileCriteriaAsync(db);
        await EnsureApplicationResumeIntegrityAsync(db);
        await EnsureNormalizedAtsForeignKeysAsync(db);
    }

    public async Task<RecruitmentTalentDashboard> DashboardAsync(AuthUser user, int? requestedClientId = null)
    {
        await using var db = Db();
        await db.OpenAsync();
        var clientId = user.ClientId ?? (requestedClientId is > 0 ? requestedClientId : null);
        return new RecruitmentTalentDashboard
        {
            TalentProfiles = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidates c WHERE (@ClientId IS NULL OR c.ClientId=@ClientId OR EXISTS (SELECT 1 FROM recruitment_candidate_applications a WHERE a.CandidateId=c.Id AND a.ClientId=@ClientId AND a.ApplicationType='Application')) AND c.ProfileStatus<>'Archived'", new { ClientId = clientId }),
            ActiveApplications = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_applications WHERE ApplicationType='Application' AND (@ClientId IS NULL OR ClientId=@ClientId) AND CurrentStage NOT IN ('Rejected','Withdrawn','Joined')", new { ClientId = clientId }),
            InterviewsScheduled = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_interviews i JOIN recruitment_candidate_applications a ON a.Id=i.ApplicationId WHERE (@ClientId IS NULL OR a.ClientId=@ClientId) AND i.Status IN ('Scheduled','Rescheduled')", new { ClientId = clientId }),
            OffersPending = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_offers o JOIN recruitment_candidate_applications a ON a.Id=o.ApplicationId WHERE (@ClientId IS NULL OR a.ClientId=@ClientId) AND o.Status IN ('Draft','Pending Approval','Approved','Pending Candidate','Released','Negotiation')", new { ClientId = clientId }),
            PreOnboardingPending = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_candidate_checklist_items c JOIN recruitment_candidate_applications a ON a.Id=c.ApplicationId WHERE (@ClientId IS NULL OR a.ClientId=@ClientId) AND c.Status<>'Completed'", new { ClientId = clientId }),
            Joined = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_applications WHERE (@ClientId IS NULL OR ClientId=@ClientId) AND CurrentStage='Joined'", new { ClientId = clientId })
        };
    }

    public async Task<IEnumerable<RecruitmentCandidate>> SearchCandidatesAsync(AuthUser user, int? clientId, string query, string status)
    {
        await using var db = Db();
        await db.OpenAsync();
        var scopeClientId = user.ClientId ?? clientId;
        var rows = await db.QueryAsync<RecruitmentCandidate>($@"{CandidateSelect}
WHERE (@ClientId IS NULL OR c.ClientId=@ClientId OR EXISTS (SELECT 1 FROM recruitment_candidate_applications ca WHERE ca.CandidateId=c.Id AND ca.ClientId=@ClientId AND ca.ApplicationType='Application'))
  AND (@Status='' OR c.ProfileStatus=@Status)
  AND (@Query='' OR CONCAT(c.CandidateCode,' ',c.FirstName,' ',c.LastName,' ',c.Email,' ',c.Phone,' ',c.CurrentCompany,' ',c.CurrentTitle) LIKE CONCAT('%',@Query,'%') OR EXISTS (SELECT 1 FROM recruitment_candidate_skills cs WHERE cs.CandidateId=c.Id AND cs.SkillName LIKE CONCAT('%',@Query,'%')))
ORDER BY c.UpdatedAt DESC LIMIT 500", new { ClientId = scopeClientId, ScopeClientId = scopeClientId, Query = query?.Trim() ?? "", Status = status?.Trim() ?? "" });
        var allowed = await RecruitmentPipelineStageAccess.AllowedCandidateIdsAsync(db, rows.Select(r => r.Id), user);
        return rows.Where(r => allowed.Contains(r.Id)).ToList();
    }

    public async Task<IEnumerable<RecruitmentCandidate>> SearchGlobalTalentPoolAsync(AuthUser user, string query, string status)
    {
        if (user.ClientId is not null) return [];
        await using var db = Db();
        await db.OpenAsync();
        return await db.QueryAsync<RecruitmentCandidate>($@"{CandidateSelect}
WHERE c.ClientId=@GlobalClientId
  AND EXISTS (SELECT 1 FROM recruitment_candidate_resumes resume
              JOIN entity_attachments attachment ON attachment.public_id=resume.AttachmentPublicId
               AND attachment.entity_type='CANDIDATE' AND attachment.entity_id=resume.CandidateId
               AND attachment.is_current=TRUE AND attachment.is_deleted=FALSE
              WHERE resume.CandidateId=c.Id AND resume.IsPrimary=TRUE)
  AND (@Status='' OR c.ProfileStatus=@Status)
  AND (@Query='' OR CONCAT(c.CandidateCode,' ',c.FirstName,' ',c.LastName,' ',c.Email,' ',c.Phone,' ',c.CurrentCompany,' ',c.CurrentTitle) LIKE CONCAT('%',@Query,'%')
       OR EXISTS (SELECT 1 FROM recruitment_candidate_skills cs WHERE cs.CandidateId=c.Id AND cs.SkillName LIKE CONCAT('%',@Query,'%'))
       OR EXISTS (SELECT 1 FROM recruitment_candidate_resumes resumeSearch
                  WHERE resumeSearch.CandidateId=c.Id
                    AND (resumeSearch.ParsedText LIKE CONCAT('%',@Query,'%')
                         OR EXISTS (SELECT 1 FROM recruitment_resume_sections sectionSearch WHERE sectionSearch.ResumeId=resumeSearch.Id AND sectionSearch.Content LIKE CONCAT('%',@Query,'%'))
                         OR EXISTS (SELECT 1 FROM recruitment_resume_skills skillSearch WHERE skillSearch.ResumeId=resumeSearch.Id AND (skillSearch.SkillName LIKE CONCAT('%',@Query,'%') OR skillSearch.MatchedTerm LIKE CONCAT('%',@Query,'%'))))))
ORDER BY c.UpdatedAt DESC LIMIT 500", new
        {
            GlobalClientId = GlobalTalentPoolClientId,
            ClientId = (int?)null,
            ScopeClientId = (int?)null,
            Query = query?.Trim() ?? "",
            Status = status?.Trim() ?? ""
        });
    }

    public async Task<RecruitmentCandidateDetail?> GetCandidateDetailAsync(long id, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        if (IsPanelScoped(user))
        {
            var assigned = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_interviews interviewRow
JOIN recruitment_candidate_applications applicationRow ON applicationRow.Id=interviewRow.ApplicationId
LEFT JOIN recruitment_interview_panel_members panel ON panel.InterviewId=interviewRow.Id
WHERE applicationRow.CandidateId=@CandidateId AND (panel.PanelUserId=@UserId OR interviewRow.DecisionApproverUserId=@UserId)", new { CandidateId = id, UserId = user.Id });
            if (assigned == 0) return null;
        }
        var candidate = await db.QueryFirstOrDefaultAsync<RecruitmentCandidate>($@"{CandidateSelect}
WHERE c.Id=@Id AND (@ClientId IS NULL OR c.ClientId=@ClientId OR EXISTS (SELECT 1 FROM recruitment_candidate_applications ca WHERE ca.CandidateId=c.Id AND ca.ClientId=@ClientId AND ca.ApplicationType='Application'))", new { Id = id, ClientId = user.ClientId, ScopeClientId = user.ClientId });
        if (candidate is null) return null;
        if (!await RecruitmentPipelineStageAccess.AllowsCandidateAsync(db, id, user)) return null;
        var applications = (await ApplicationsAsync(db, user, candidateId: id)).ToList();
        if (IsPanelScoped(user))
            applications = (await db.QueryAsync<long>(@"SELECT DISTINCT interviewRow.ApplicationId FROM recruitment_interviews interviewRow
LEFT JOIN recruitment_interview_panel_members panel ON panel.InterviewId=interviewRow.Id
WHERE (panel.PanelUserId=@UserId OR interviewRow.DecisionApproverUserId=@UserId) AND interviewRow.ApplicationId IN @Ids", new { UserId = user.Id, Ids = applications.Select(row => row.Id).DefaultIfEmpty(0).ToArray() }))
                .Join(applications, id => id, row => row.Id, (_, row) => row).ToList();
        var applicationIds = applications.Select(row => row.Id).ToArray();
        var resumes = (await db.QueryAsync<RecruitmentCandidateResume>($@"{ResumeSummarySelect} WHERE r.CandidateId=@Id ORDER BY r.IsPrimary DESC,r.CreatedAt DESC", new { Id = id })).ToList();
        await HydrateResumeIntelligenceAsync(db, resumes);
        var scores = applicationIds.Length == 0
            ? new List<RecruitmentApplicationScore>()
            : (await db.QueryAsync<RecruitmentApplicationScore>("SELECT * FROM recruitment_application_scores WHERE ApplicationId IN @Ids ORDER BY IsCurrent DESC,ScoredAt DESC", new { Ids = applicationIds })).ToList();
        await HydrateScoresAsync(db, scores);
        return new RecruitmentCandidateDetail
        {
            Candidate = candidate,
            Resumes = resumes,
            Applications = applications,
            Skills = await db.QueryAsync<RecruitmentCandidateSkill>("SELECT * FROM recruitment_candidate_skills WHERE CandidateId=@Id ORDER BY Confidence DESC,SkillName", new { Id = id }),
            Experience = await db.QueryAsync<RecruitmentCandidateExperience>("SELECT * FROM recruitment_candidate_experience WHERE CandidateId=@Id ORDER BY DisplayOrder,StartDate DESC", new { Id = id }),
            Education = await db.QueryAsync<RecruitmentCandidateEducation>("SELECT * FROM recruitment_candidate_education WHERE CandidateId=@Id ORDER BY DisplayOrder,CompletionYear DESC", new { Id = id }),
            Certifications = await db.QueryAsync<RecruitmentCandidateCertification>("SELECT * FROM recruitment_candidate_certifications WHERE CandidateId=@Id ORDER BY IssueDate DESC", new { Id = id }),
            Scores = scores,
            Interviews = applicationIds.Length == 0 ? [] : await InterviewRowsAsync(db, user, null, applicationIds, IsPanelScoped(user) ? user.Id : null),
            Offers = IsPanelScoped(user) || applicationIds.Length == 0 ? [] : await OfferRowsAsync(db, user, null, applicationIds),
            Checklist = IsPanelScoped(user) || applicationIds.Length == 0 ? [] : await db.QueryAsync<RecruitmentCandidateChecklistItem>("SELECT * FROM recruitment_candidate_checklist_items WHERE ApplicationId IN @Ids ORDER BY ApplicationId,Mandatory DESC,DisplayOrder,ChecklistName", new { Ids = applicationIds }),
            Activity = await ActivityForCandidateAsync(db, id, user)
        };
    }

    public async Task<(RecruitmentCandidate? Row, string Error)> SaveCandidateAsync(SaveRecruitmentCandidate request, AuthUser user)
    {
        request.ClientId = user.ClientId ?? request.ClientId;
        var globalTalentProfile = request.ClientId == GlobalTalentPoolClientId && user.ClientId is null;
        if (request.ClientId <= 0 && !globalTalentProfile) return (null, "Client is required.");
        if (string.IsNullOrWhiteSpace(request.FirstName)) return (null, "Candidate first name is required.");
        if (!request.AllowIncompleteIdentity && string.IsNullOrWhiteSpace(request.Email) && string.IsNullOrWhiteSpace(request.Phone)) return (null, "Candidate email or phone is required.");
        if (!CanAccessClient(user, request.ClientId)) return (null, "Candidate client is outside your permitted scope.");
        if (!CandidateProfileStatuses.Contains(request.ProfileStatus, StringComparer.OrdinalIgnoreCase)) return (null, "Select a valid talent profile status.");
        if (!CandidateConsentStatuses.Contains(request.ConsentStatus, StringComparer.OrdinalIgnoreCase)) return (null, "Select a valid candidate consent status.");
        request.ProfileStatus = CandidateProfileStatuses.First(value => value.Equals(request.ProfileStatus, StringComparison.OrdinalIgnoreCase));
        request.ConsentStatus = CandidateConsentStatuses.First(value => value.Equals(request.ConsentStatus, StringComparison.OrdinalIgnoreCase));
        var normalizedEmail = NormalizeEmail(request.Email);
        var normalizedPhone = NormalizePhone(request.Phone);
        await using var db = Db();
        await db.OpenAsync();
        if (request.Id > 0 && !await RecruitmentPipelineStageAccess.AllowsCandidateAsync(db, request.Id, user)) return (null, "Candidate was not found in your assigned pipeline stages.");
        var globalLockAcquired = false;
        if (globalTalentProfile)
        {
            globalLockAcquired = await db.ExecuteScalarAsync<int?>("SELECT GET_LOCK('frevo:global-talent-candidate',10)") == 1;
            if (!globalLockAcquired)
                return (null, "Another global Talent Pool profile is being saved. Please retry this resume.");
        }
        try
        {
            var candidateRetentionMonths = Math.Max(1, configuration.GetValue<int?>("Recruitment:GlobalTalentPoolRetentionMonths") ?? 24);

            RecruitmentCandidate? duplicate;
            if (globalTalentProfile)
            {
                var matches = (await db.QueryAsync<RecruitmentCandidate>(@"SELECT * FROM recruitment_candidates
WHERE ClientId=@ClientId AND Id<>@Id AND ProfileStatus<>'Archived'
  AND ((@Email<>'' AND NormalizedEmail=@Email)
    OR (@Phone<>'' AND (NormalizedPhone=@Phone OR (LENGTH(@Phone)>=10 AND RIGHT(NormalizedPhone,10)=RIGHT(@Phone,10)))))
ORDER BY Id", new { request.ClientId, request.Id, Email = normalizedEmail, Phone = normalizedPhone })).ToList();
                if (matches.Count > 1)
                    return (null, "Extracted email and mobile point to different or duplicate active global Talent Pool profiles. Resolve the identity conflict before importing this resume.");
                duplicate = matches.SingleOrDefault();
                if (duplicate is not null && request.Id <= 0)
                    return (await CandidateByIdAsync(db, duplicate.Id), "");
                if (duplicate is not null)
                    return (null, $"A global Talent Pool profile already exists: {duplicate.CandidateCode} - {duplicate.FirstName} {duplicate.LastName}.");
            }
            else
            {
                duplicate = await db.QueryFirstOrDefaultAsync<RecruitmentCandidate>(@"SELECT * FROM recruitment_candidates WHERE Id<>@Id AND ProfileStatus<>'Archived'
AND ((@Email<>'' AND NormalizedEmail=@Email)
 OR (@Phone<>'' AND (NormalizedPhone=@Phone OR (LENGTH(@Phone)>=10 AND RIGHT(NormalizedPhone,10)=RIGHT(@Phone,10)))))
ORDER BY Id LIMIT 1", new { request.Id, Email = normalizedEmail, Phone = normalizedPhone });
                if (duplicate is not null)
                    return (null, CandidateConflictMessage(duplicate, user, request.ClientId));
            }

            var retention = request.RetentionUntil ?? (request.Id <= 0 ? DateTime.UtcNow.AddMonths(candidateRetentionMonths) : null);
            var consentCapturedAt = request.ConsentStatus == "Granted" ? request.ConsentCapturedAt ?? DateTime.UtcNow : request.ConsentCapturedAt;
            long id;
            RecruitmentCandidate? learningBefore = null;
            var action = request.Id > 0 ? "Updated" : "Created";
            if (request.Id <= 0)
            {
                var code = await NextNumberAsync(db, request.ClientId, "CAN", "CAN");
                id = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_candidates
(CandidateCode,ClientId,FirstName,LastName,Email,NormalizedEmail,Phone,NormalizedPhone,CurrentCompany,CurrentTitle,TotalExperienceMonths,CurrentLocation,PreferredLocationsJson,NoticePeriodDays,CurrentCtc,ExpectedCtc,HighestQualification,SourceType,SourceReferenceId,ProfileStatus,ConsentStatus,ConsentCapturedAt,RetentionUntil,DuplicateOfCandidateId,CreatedByUserId)
VALUES (@CandidateCode,@ClientId,@FirstName,@LastName,@Email,@NormalizedEmail,@Phone,@NormalizedPhone,@CurrentCompany,@CurrentTitle,@TotalExperienceMonths,@CurrentLocation,@PreferredLocationsJson,@NoticePeriodDays,@CurrentCtc,@ExpectedCtc,@HighestQualification,@SourceType,@SourceReferenceId,@ProfileStatus,@ConsentStatus,@ConsentCapturedAt,@RetentionUntil,@DuplicateOfCandidateId,@UserId);SELECT LAST_INSERT_ID();", new
                {
                    CandidateCode = code,
                    request.ClientId,
                    FirstName = request.FirstName.Trim(), LastName = request.LastName.Trim(), Email = request.Email.Trim(), NormalizedEmail = normalizedEmail,
                    Phone = request.Phone.Trim(), NormalizedPhone = normalizedPhone, request.CurrentCompany, request.CurrentTitle,
                    TotalExperienceMonths = Math.Max(0, request.TotalExperienceMonths), request.CurrentLocation,
                    PreferredLocationsJson = ValidJson(request.PreferredLocationsJson, "[]"), NoticePeriodDays = request.NoticePeriodDays.HasValue ? Math.Max(0, request.NoticePeriodDays.Value) : (int?)null,
                    CurrentCtc = request.CurrentCtc.HasValue ? Math.Max(0, request.CurrentCtc.Value) : (decimal?)null, ExpectedCtc = request.ExpectedCtc.HasValue ? Math.Max(0, request.ExpectedCtc.Value) : (decimal?)null, request.HighestQualification,
                    request.SourceType, request.SourceReferenceId, request.ProfileStatus, request.ConsentStatus, ConsentCapturedAt = consentCapturedAt,
                    RetentionUntil = retention, DuplicateOfCandidateId = duplicate?.Id, UserId = user.Id
                });
            }
            else
            {
                var existing = await db.QueryFirstOrDefaultAsync<RecruitmentCandidate>("SELECT * FROM recruitment_candidates WHERE Id=@Id", new { request.Id });
                if (existing is null || !await CanAccessCandidateAsync(db, user, existing)) return (null, "Candidate was not found.");
                if (existing.ClientId != request.ClientId) return (null, "A talent profile's client cannot be changed after creation. Create an application for another client instead.");
                learningBefore = existing;
                retention ??= existing.RetentionUntil;
                id = request.Id;
                await db.ExecuteAsync(@"UPDATE recruitment_candidates SET FirstName=@FirstName,LastName=@LastName,Email=@Email,NormalizedEmail=@NormalizedEmail,Phone=@Phone,NormalizedPhone=@NormalizedPhone,CurrentCompany=@CurrentCompany,CurrentTitle=@CurrentTitle,TotalExperienceMonths=@TotalExperienceMonths,CurrentLocation=@CurrentLocation,PreferredLocationsJson=@PreferredLocationsJson,NoticePeriodDays=@NoticePeriodDays,CurrentCtc=@CurrentCtc,ExpectedCtc=@ExpectedCtc,HighestQualification=@HighestQualification,SourceType=@SourceType,SourceReferenceId=@SourceReferenceId,ProfileStatus=@ProfileStatus,ConsentStatus=@ConsentStatus,ConsentCapturedAt=@ConsentCapturedAt,RetentionUntil=@RetentionUntil,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new
                {
                    request.Id, FirstName = request.FirstName.Trim(), LastName = request.LastName.Trim(), Email = request.Email.Trim(), NormalizedEmail = normalizedEmail,
                    Phone = request.Phone.Trim(), NormalizedPhone = normalizedPhone, request.CurrentCompany, request.CurrentTitle,
                    TotalExperienceMonths = Math.Max(0, request.TotalExperienceMonths), request.CurrentLocation,
                    PreferredLocationsJson = ValidJson(request.PreferredLocationsJson, "[]"), NoticePeriodDays = request.NoticePeriodDays.HasValue ? Math.Max(0, request.NoticePeriodDays.Value) : (int?)null,
                    CurrentCtc = request.CurrentCtc.HasValue ? Math.Max(0, request.CurrentCtc.Value) : (decimal?)null, ExpectedCtc = request.ExpectedCtc.HasValue ? Math.Max(0, request.ExpectedCtc.Value) : (decimal?)null, request.HighestQualification,
                    request.SourceType, request.SourceReferenceId, request.ProfileStatus, request.ConsentStatus, ConsentCapturedAt = consentCapturedAt, RetentionUntil = retention
                });
            }
            await WriteRecruitmentAuditAsync(db, "RecruitmentCandidate", id, action, user.Id, request);
            await WriteActivityAsync(db, request.ClientId, id, null, "RECRUITMENT", $"CANDIDATE_{action.ToUpperInvariant()}", $"Talent profile {action.ToLowerInvariant()}", $"{request.FirstName} {request.LastName}".Trim(), "RecruitmentCandidate", id.ToString(), user);
            if (learningBefore is not null) await RememberRecruiterProfileAsync(db, learningBefore, request, user);
            return (await CandidateByIdAsync(db, id), "");
        }
        finally
        {
            if (globalLockAcquired)
            {
                try { await db.ExecuteScalarAsync<int?>("SELECT RELEASE_LOCK('frevo:global-talent-candidate')"); }
                catch (Exception exception) { logger.LogWarning(exception, "Global Talent Pool identity lock could not be released explicitly; the database connection will release it."); }
            }
        }
    }

    public async Task<(RecruitmentCandidate? Row, string Error)> UpdateCandidateIntakeDetailsAsync(
        long candidateId,
        SaveRecruitmentCandidateIntakeDetails request,
        AuthUser user)
    {
        if (request.NoticePeriodDays is < 0 or > 3650) return (null, "Notice period must be between 0 and 3650 days.");
        if (request.CurrentCtc is < 0 or > 1000000000m || request.ExpectedCtc is < 0 or > 1000000000m)
            return (null, "CTC must be between 0 and 1,00,00,00,000.");

        await using var db = Db();
        await db.OpenAsync();
        var candidate = await CandidateByIdAsync(db, candidateId);
        if (candidate is null || !await CanAccessCandidateAsync(db, user, candidate)) return (null, "Candidate was not found.");

        var noticePeriodDays = request.NoticePeriodDays ?? candidate.NoticePeriodDays;
        var currentCtc = request.CurrentCtc ?? candidate.CurrentCtc;
        var expectedCtc = request.ExpectedCtc ?? candidate.ExpectedCtc;
        await db.ExecuteAsync(@"UPDATE recruitment_candidates SET NoticePeriodDays=@NoticePeriodDays,
CurrentCtc=@CurrentCtc,ExpectedCtc=@ExpectedCtc,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id",
            new { Id = candidateId, NoticePeriodDays = noticePeriodDays, CurrentCtc = currentCtc, ExpectedCtc = expectedCtc });
        await WriteRecruitmentAuditAsync(db, "RecruitmentCandidate", candidateId, "Intake details updated", user.Id,
            new { NoticePeriodDays = noticePeriodDays, CurrentCtc = currentCtc, ExpectedCtc = expectedCtc });
        await WriteActivityAsync(db, candidate.ClientId, candidateId, null, "RECRUITMENT", "CANDIDATE_INTAKE_DETAILS_UPDATED",
            "Resume intake details updated", "Notice period / CTC updated from bulk intake results.", "RecruitmentCandidate", candidateId.ToString(), user);
        return (await CandidateByIdAsync(db, candidateId), "");
    }

    public async Task<IEnumerable<RecruitmentCandidateApplication>> GetApplicationsAsync(AuthUser user, long? positionId, long? candidateId, string stage, bool negotiationOnly = false, int? clientId = null)
    {
        await using var db = Db();
        await db.OpenAsync();
        var rows = await ApplicationsAsync(db, user, positionId, candidateId, stage);
        if (clientId is > 0) rows = rows.Where(row => row.ClientId == clientId);
        if (!negotiationOnly) return rows;
        var candidates = (await RecruitmentHiringProgress.ReadCandidatesAsync(db, rows.Select(row => row.PositionId), user))
            .GroupBy(row => row.ApplicationId).ToDictionary(group => group.Key, group => group.First());
        return rows.Where(row => candidates.TryGetValue(row.Id, out var candidate) && RecruitmentHiringProgress.SelectionComplete(candidate) && !candidate.IsJoined);
    }

    private static async Task<string> NegotiationCandidateErrorAsync(MySqlConnection db, RecruitmentCandidateApplication application, AuthUser user,
        RecruitmentHiringProgress.Candidate? candidate = null)
    {
        var inPipeline = await db.ExecuteScalarAsync<bool>(@"SELECT EXISTS(
SELECT 1 FROM recruitment_application_pipeline_instances candidateFlow
JOIN recruitment_application_stage_instances candidateStage ON candidateStage.Id=candidateFlow.CurrentStageInstanceId
JOIN recruitment_pipeline_stages candidateDefinition ON candidateDefinition.Id=candidateStage.PipelineStageId
JOIN recruitment_position_pipeline_instances hiringCase ON hiringCase.PositionId=@PositionId AND hiringCase.ClientId=@ClientId
JOIN recruitment_requisitions liveRequest ON liveRequest.Id=hiringCase.RequisitionId AND liveRequest.ClientId=hiringCase.ClientId
JOIN recruitment_position_stage_instances positionStage ON positionStage.Id=hiringCase.CurrentStageInstanceId
JOIN recruitment_pipeline_stages positionDefinition ON positionDefinition.Id=positionStage.PipelineStageId
WHERE candidateFlow.ApplicationId=@Id AND candidateFlow.Status='Active'
 AND candidateStage.Status='Active' AND candidateDefinition.StageType IN ('HR','Offer','Documents','PreOnboarding','Joining')
 AND hiringCase.Status IN ('Active','Candidate Flow')
 AND (positionDefinition.StageCode IN ('NEGOTIATION_AND_MOM_TO_HR','HR_DIVISION_APPROVAL') OR positionDefinition.StageType='Offer'))", application);
        if (!inPipeline) return "The candidate must reach negotiation through the hiring pipeline first.";
        candidate ??= (await RecruitmentHiringProgress.ReadCandidatesAsync(db, [application.PositionId], user))
            .FirstOrDefault(row => row.ApplicationId == application.Id);
        if (candidate is null || !RecruitmentHiringProgress.MoMReady(candidate) || !RecruitmentHiringProgress.ReviewComplete(candidate) || candidate.IsJoined
            || application.CurrentStage is "Rejected" or "Withdrawn" or "Joined")
            return "Only continuing interview-selected candidates can be negotiated.";
        return await RecruitmentOfferReleaseGate.ValidateAsync(db, application.Id, submittingForApproval: true);
    }

    public async Task<bool> IsApplicationAutoRunAtsEnabledAsync(long applicationId)
    {
        await using var db = Db();
        await db.OpenAsync();
        return await db.ExecuteScalarAsync<bool>(@"SELECT COALESCE(posting.AutoRunAts,FALSE)
FROM recruitment_candidate_applications applicationRow
LEFT JOIN recruitment_job_postings posting ON posting.Id=applicationRow.JobPostingId
WHERE applicationRow.Id=@ApplicationId", new { ApplicationId = applicationId });
    }

    public async Task<(RecruitmentCandidateApplication? Row, string Error)> MoveCandidateToGlobalTalentPoolAsync(long applicationId, AuthUser user)
    {
        if (user.ClientId is not null) return (null, "Only an authorised central recruitment user can move profiles to the Global Talent Pool.");
        await using var db = Db();
        await db.OpenAsync();
        await using var transaction = await db.BeginTransactionAsync();
        // Match transition lock order, so eligibility cannot change between check and move.
        await db.QueryAsync<long>("SELECT Id FROM recruitment_application_pipeline_instances WHERE ApplicationId=@Id FOR UPDATE", new { Id = applicationId }, transaction);
        var source = await db.QueryFirstOrDefaultAsync<GlobalTalentPoolMoveRow>(@"SELECT applicationRow.CandidateId,applicationRow.ClientId ApplicationClientId,
candidate.NormalizedEmail,candidate.NormalizedPhone
FROM recruitment_candidate_applications applicationRow
JOIN recruitment_candidates candidate ON candidate.Id=applicationRow.CandidateId
WHERE applicationRow.Id=@ApplicationId AND applicationRow.ApplicationType='Application' FOR UPDATE", new { ApplicationId = applicationId }, transaction);
        if (source is null) return (null, "Candidate application was not found.");
        var eligibleForPool = await db.ExecuteScalarAsync<bool>("SELECT " + GlobalPoolEligibilitySql + " FROM recruitment_candidate_applications a WHERE a.Id=@Id", new { Id = applicationId }, transaction);
        if (!eligibleForPool) return (null, "This candidate is in an active hiring process. Global Talent Pool is available before profile shortlisting is completed, or after rejection, withdrawal or no-show.");
        var duplicateId = await db.ExecuteScalarAsync<long?>(@"SELECT Id FROM recruitment_candidates
WHERE ClientId=@GlobalClientId AND Id<>@CandidateId AND ProfileStatus<>'Archived'
 AND ((@Email<>'' AND NormalizedEmail=@Email)
  OR (@Phone<>'' AND (NormalizedPhone=@Phone OR (LENGTH(@Phone)>=10 AND RIGHT(NormalizedPhone,10)=RIGHT(@Phone,10)))))
ORDER BY Id LIMIT 1", new { GlobalClientId = GlobalTalentPoolClientId, source.CandidateId, Email = source.NormalizedEmail ?? "", Phone = source.NormalizedPhone ?? "" }, transaction);
        if (duplicateId.HasValue) return (null, "This person already has an active profile in the Global Talent Pool.");
        await db.ExecuteAsync(@"UPDATE recruitment_candidates
SET ClientId=@GlobalClientId,ProfileStatus='Active',UpdatedAt=UTC_TIMESTAMP()
WHERE Id=@CandidateId", new { GlobalClientId = GlobalTalentPoolClientId, source.CandidateId }, transaction);
        await transaction.CommitAsync();
        await WriteRecruitmentAuditAsync(db, "RecruitmentCandidate", source.CandidateId, "Moved To Global Talent Pool", user.Id, new { applicationId, source.ApplicationClientId });
        await WriteActivityAsync(db, source.ApplicationClientId, source.CandidateId, null, "RECRUITMENT", "MOVED_TO_GLOBAL_TALENT_POOL", "Candidate moved to Global Talent Pool", "The reusable profile remains available for future roles; the current application and pipeline history were retained.", "RecruitmentApplication", applicationId.ToString(CultureInfo.InvariantCulture), user);
        return (await ApplicationByIdAsync(db, applicationId, user), "");
    }

    public async Task<(RecruitmentCandidateDetail? Row, string Error)> SaveCandidateProfileSectionsAsync(long candidateId, SaveCandidateProfileSections request, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var candidate = await CandidateByIdAsync(db, candidateId);
        if (candidate is null || !await CanAccessCandidateAsync(db, user, candidate)) return (null, "Candidate was not found.");
        await using var transaction = await db.BeginTransactionAsync();
        await db.ExecuteAsync("DELETE FROM recruitment_candidate_experience WHERE CandidateId=@CandidateId;DELETE FROM recruitment_candidate_education WHERE CandidateId=@CandidateId;DELETE FROM recruitment_candidate_certifications WHERE CandidateId=@CandidateId;", new { CandidateId = candidateId }, transaction);
        var order = 10;
        foreach (var row in request.Experience.Where(row => !string.IsNullOrWhiteSpace(row.Employer) || !string.IsNullOrWhiteSpace(row.JobTitle)).Take(50))
        {
            await db.ExecuteAsync(@"INSERT INTO recruitment_candidate_experience (CandidateId,Employer,JobTitle,StartDate,EndDate,IsCurrent,Description,DisplayOrder) VALUES (@CandidateId,@Employer,@JobTitle,@StartDate,@EndDate,@IsCurrent,@Description,@DisplayOrder)", new { CandidateId = candidateId, Employer = row.Employer.Trim(), JobTitle = row.JobTitle.Trim(), row.StartDate, EndDate = row.IsCurrent ? null : row.EndDate, row.IsCurrent, Description = row.Description.Trim(), DisplayOrder = order }, transaction);
            order += 10;
        }
        order = 10;
        foreach (var row in request.Education.Where(row => !string.IsNullOrWhiteSpace(row.Qualification) || !string.IsNullOrWhiteSpace(row.Institution)).Take(30))
        {
            await db.ExecuteAsync(@"INSERT INTO recruitment_candidate_education (CandidateId,Qualification,Institution,Specialization,CompletionYear,Score,DisplayOrder) VALUES (@CandidateId,@Qualification,@Institution,@Specialization,@CompletionYear,@Score,@DisplayOrder)", new { CandidateId = candidateId, Qualification = row.Qualification.Trim(), Institution = row.Institution.Trim(), Specialization = row.Specialization.Trim(), row.CompletionYear, Score = row.Score.Trim(), DisplayOrder = order }, transaction);
            order += 10;
        }
        foreach (var row in request.Certifications.Where(row => !string.IsNullOrWhiteSpace(row.CertificationName)).Take(50))
            await db.ExecuteAsync(@"INSERT INTO recruitment_candidate_certifications (CandidateId,CertificationName,Issuer,IssueDate,ExpiryDate,CredentialId) VALUES (@CandidateId,@CertificationName,@Issuer,@IssueDate,@ExpiryDate,@CredentialId)", new { CandidateId = candidateId, CertificationName = row.CertificationName.Trim(), Issuer = row.Issuer.Trim(), row.IssueDate, row.ExpiryDate, CredentialId = row.CredentialId.Trim() }, transaction);
        await transaction.CommitAsync();
        await WriteRecruitmentAuditAsync(db, "RecruitmentCandidate", candidateId, "Profile Sections Updated", user.Id, request);
        await WriteActivityAsync(db, candidate.ClientId, candidateId, candidate.EmployeeId, "RECRUITMENT", "CANDIDATE_PROFILE_UPDATED", "Candidate profile details updated", $"{request.Experience.Count} experience, {request.Education.Count} education, {request.Certifications.Count} certification entries", "RecruitmentCandidate", candidateId.ToString(CultureInfo.InvariantCulture), user);
        return (await GetCandidateDetailAsync(candidateId, user), "");
    }

    public async Task<(RecruitmentCandidateApplication? Row, string Error)> CreateApplicationAsync(
        SaveCandidateApplication request,
        AuthUser user,
        bool suppressAutoScoring = false)
    {
        if (request.CandidateId <= 0 || request.PositionId <= 0) return (null, "Candidate and open position are required.");
        await using var db = Db();
        await db.OpenAsync();
        var candidate = await db.QueryFirstOrDefaultAsync<RecruitmentCandidate>("SELECT * FROM recruitment_candidates WHERE Id=@Id AND ProfileStatus<>'Archived'", new { Id = request.CandidateId });
        var position = await db.QueryFirstOrDefaultAsync<RecruitmentOpenPosition>("SELECT * FROM recruitment_open_positions WHERE Id=@Id", new { Id = request.PositionId });
        if (candidate is null || position is null || !CanAccessClient(user, position.ClientId) || !await RecruitmentAccessScope.CanAccessLocationAsync(db, user, position.ClientId, position.JobLocation) || !await CanAccessCandidateAsync(db, user, candidate)) return (null, "Candidate or open position was not found.");
        var autoRunAts = false;
        if (request.JobPostingId is > 0)
        {
            var posting = await db.QueryFirstOrDefaultAsync<JobPostingAtsRow>(@"SELECT Id,AutoRunAts FROM recruitment_job_postings
WHERE Id=@JobPostingId AND PositionId=@PositionId AND ClientId=@ClientId", new { request.JobPostingId, request.PositionId, position.ClientId });
            if (posting is null) return (null, "Selected job posting does not belong to this open position.");
            autoRunAts = posting.AutoRunAts;
        }
        if (!candidate.ProfileStatus.Equals("Active", StringComparison.OrdinalIgnoreCase)) return (null, $"A new application cannot be created for a {candidate.ProfileStatus} talent profile.");
        if (candidate.ConsentStatus.Equals("Revoked", StringComparison.OrdinalIgnoreCase)) return (null, "Candidate consent is revoked. A new application cannot be created.");
        if (candidate.RetentionUntil.HasValue && candidate.RetentionUntil.Value < DateTime.UtcNow) return (null, "Candidate retention period has expired. Review or archive the talent profile before further processing.");
        if (position.Status is "Closed" or "Cancelled" or "Filled") return (null, "Applications cannot be added to this position status.");
        var existingId = await db.ExecuteScalarAsync<long?>("SELECT Id FROM recruitment_candidate_applications WHERE CandidateId=@CandidateId AND PositionId=@PositionId", request);
        if (existingId.HasValue) return (await ApplicationByIdAsync(db, existingId.Value, user), "This candidate is already linked to the position.");
        var code = await NextNumberAsync(db, position.ClientId, "APP", "APP");
        var resumeId = request.ResumeId ?? await db.ExecuteScalarAsync<long?>("SELECT Id FROM recruitment_candidate_resumes WHERE CandidateId=@CandidateId AND IsPrimary=TRUE ORDER BY CreatedAt DESC LIMIT 1", request);
        if (resumeId.HasValue)
        {
            var validResume = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*)
FROM recruitment_candidate_resumes r
JOIN entity_attachments attachment ON attachment.public_id=r.AttachmentPublicId
 AND attachment.entity_type='CANDIDATE' AND attachment.entity_id=r.CandidateId
 AND attachment.is_current=TRUE AND attachment.is_deleted=FALSE
WHERE r.Id=@ResumeId AND r.CandidateId=@CandidateId", new { ResumeId = resumeId.Value, request.CandidateId });
            if (validResume == 0) return (null, "The selected resume is not an active document for this candidate.");
        }
        var recruiter = request.RecruiterUserId ?? (position.RecruiterUserId > 0 ? position.RecruiterUserId : null);
        var id = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_candidate_applications
(ApplicationCode,CandidateId,PositionId,JobPostingId,ClientId,SourceType,SourceReferenceId,ResumeId,CurrentStatus,CurrentStage,RecruiterUserId,AppliedAt,LastStageChangedAt)
VALUES (@Code,@CandidateId,@PositionId,@JobPostingId,@ClientId,@SourceType,@SourceReferenceId,@ResumeId,'New','New',@RecruiterUserId,UTC_TIMESTAMP(),UTC_TIMESTAMP());SELECT LAST_INSERT_ID();", new { Code = code, request.CandidateId, request.PositionId, request.JobPostingId, position.ClientId, request.SourceType, request.SourceReferenceId, ResumeId = resumeId, RecruiterUserId = recruiter });
        await db.ExecuteAsync("INSERT INTO recruitment_application_stage_history (ApplicationId,FromStage,ToStage,Reason,ChangedByUserId) VALUES (@Id,'','New','Application created',@UserId)", new { Id = id, UserId = user.Id });
        await AddPositionTimelineAsync(db, position.Id, "Candidate Added", "Candidate added", $"{candidate.FirstName} {candidate.LastName} / {code}", user.Id);
        await WriteActivityAsync(db, position.ClientId, candidate.Id, candidate.EmployeeId, "RECRUITMENT", "APPLICATION_CREATED", "Application created", $"Applied for {position.PositionTitle} ({position.PositionCode})", "RecruitmentApplication", id.ToString(), user);
        await RefreshPositionCountersAsync(db, position.Id);
        if (resumeId.HasValue && !suppressAutoScoring && autoRunAts) await QueueApplicationScoreAsync(db, id, user, true);
        return (await ApplicationByIdAsync(db, id, user), "");
    }

    public async Task<(RecruitmentCandidateApplication? Row, string Error)> ChangeStageAsync(long applicationId, ChangeCandidateStageRequest request, AuthUser user)
    {
        if (string.IsNullOrWhiteSpace(request.Stage)) return (null, "Candidate stage is required.");
        await using var db = Db();
        await db.OpenAsync();
        var row = await ApplicationByIdAsync(db, applicationId, user);
        if (row is null) return (null, "Application was not found.");
        var targetStage = request.Stage.Trim();
        if (row.PipelineInstanceId.HasValue)
            return (null, "Use this application's configured pipeline decision. Its stage history and approvals must stay synchronized.");
        if (row.CurrentStage.Equals(targetStage, StringComparison.OrdinalIgnoreCase)) return (row, "");
        if (row.CurrentStage is "Rejected" or "Withdrawn" or "Joined") return (null, $"An application in {row.CurrentStage} stage cannot be moved manually.");
        if (targetStage is "Offer Released" or "Offer Accepted" or "Joined") return (null, $"{targetStage} is controlled by the offer or employee-conversion workflow.");
        if (string.IsNullOrWhiteSpace(request.Reason)) return (null, "Reason is required for a manual candidate stage change.");
        if (!await IsConfiguredCandidateStatusAsync(db, row.ClientId, targetStage)) return (null, "Selected candidate stage is not configured in Recruitment Administration.");
        var features = await FeatureSettingsAsync(db, row.ClientId);
        if (features.RequireResumeForApplication
            && !targetStage.Equals("New", StringComparison.OrdinalIgnoreCase)
            && !targetStage.Equals("Rejected", StringComparison.OrdinalIgnoreCase)
            && !targetStage.Equals("Withdrawn", StringComparison.OrdinalIgnoreCase)
            && !await HasResumeAsync(db, row.CandidateId, row.ResumeId))
            return (null, "Upload a resume through Candidate Documents before moving this application forward.");
        var nextStatus = string.IsNullOrWhiteSpace(request.Status) ? request.Stage : request.Status.Trim();
        await db.ExecuteAsync(@"UPDATE recruitment_candidate_applications SET CurrentStage=@Stage,CurrentStatus=@Status,DispositionReason=@Reason,LastStageChangedAt=UTC_TIMESTAMP(),RejectedAt=CASE WHEN @Stage='Rejected' THEN UTC_TIMESTAMP() ELSE RejectedAt END,WithdrawnAt=CASE WHEN @Stage='Withdrawn' THEN UTC_TIMESTAMP() ELSE WithdrawnAt END,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { Id = applicationId, Stage = request.Stage.Trim(), Status = nextStatus, Reason = request.Reason.Trim() });
        await db.ExecuteAsync("INSERT INTO recruitment_application_stage_history (ApplicationId,FromStage,ToStage,Reason,ChangedByUserId) VALUES (@Id,@From,@To,@Reason,@UserId)", new { Id = applicationId, From = row.CurrentStage, To = request.Stage.Trim(), request.Reason, UserId = user.Id });
        await AddPositionTimelineAsync(db, row.PositionId, "Candidate Stage", $"{row.CandidateName}: {request.Stage}", request.Reason, user.Id);
        await WriteRecruitmentAuditAsync(db, "RecruitmentApplication", applicationId, "Stage Change", user.Id, new { from = row.CurrentStage, to = request.Stage, request.Reason });
        await WriteActivityAsync(db, row.ClientId, row.CandidateId, null, "RECRUITMENT", "APPLICATION_STAGE_CHANGED", $"Application moved to {request.Stage}", $"{row.PositionTitle}: {request.Reason}".Trim(), "RecruitmentApplication", applicationId.ToString(), user);
        await RefreshPositionCountersAsync(db, row.PositionId);
        return (await ApplicationByIdAsync(db, applicationId, user), "");
    }

    public async Task<(EntityAttachment? Attachment, RecruitmentCandidateResume? Resume, string Error)> UploadResumeAsync(
        long candidateId,
        CandidateResumeUploadRequest request,
        AuthUser user,
        string ipAddress,
        string userAgent,
        CancellationToken cancellationToken,
        ResumeParseResult? parsedResume = null,
        bool suppressAutoScoring = false,
        IReadOnlyList<string>? parsingJobContext = null,
        bool? enableResumeParsingOverride = null,
        bool? enableAiParsingOverride = null,
        bool queueApplicationScoring = true,
        int? parsingClientIdOverride = null,
        bool reuseReviewedPreview = false)
    {
        if (request.File is null) return (null, null, "Select a resume file.");
        if (request.ApplicationId is <= 0) return (null, null, "Select a valid candidate application.");
        await using var db = Db();
        await db.OpenAsync();
        var candidate = await CandidateByIdAsync(db, candidateId);
        if (candidate is null || !await CanAccessCandidateAsync(db, user, candidate)) return (null, null, "Candidate was not found.");
        if (candidate.ConsentStatus.Equals("Revoked", StringComparison.OrdinalIgnoreCase)) return (null, null, "Candidate consent is revoked. A new resume cannot be stored.");
        if (candidate.RetentionUntil.HasValue && candidate.RetentionUntil.Value < DateTime.UtcNow) return (null, null, "Candidate retention period has expired. Review the talent profile before uploading another resume.");
        var maximumFileSize = await db.ExecuteScalarAsync<long?>(@"SELECT f.maximum_file_size_bytes FROM attachment_field_configurations f JOIN attachment_attributes a ON a.id=f.attachment_attribute_id WHERE f.id=@Id AND f.is_active=TRUE AND a.is_active=TRUE AND a.attribute_code='RESUME' AND f.module_code='RECRUITMENT' AND f.form_code IN ('CANDIDATE_APPLICATION','EMPLOYEE_REFERRAL') LIMIT 1", new { Id = request.FieldConfigurationId });
        if (!maximumFileSize.HasValue) return (null, null, "Select an active global Resume attachment field.");
        if (request.File.Length > maximumFileSize.Value) return (null, null, $"Resume exceeds the configured {Math.Ceiling(maximumFileSize.Value / 1048576m):0.#} MB limit.");
        // Intake supplies its already validated job scope before an application
        // exists. Direct replacements resolve the linked job instead of forcing AI off.
        var uploadContext = parsingJobContext is null
            ? await ResumeUploadContextAsync(db, candidate, request.ApplicationId, user, cancellationToken) : null;
        if (request.ApplicationId.HasValue && !IsResumeApplicationContextAllowed(uploadContext, candidate.Id, request.ApplicationId, user.ClientId))
            return (null, null, "The selected application was not found in this candidate's permitted scope.");
        var parsingClientId = parsingClientIdOverride ?? uploadContext?.ClientId ?? candidate.ClientId;
        var features = await FeatureSettingsAsync(db, parsingClientId);
        var policy = ResumeParsingJobPolicy.Resolve(features.EnableResumeParsing, uploadContext?.EnableResumeParsing,
            uploadContext?.EnableAiParsing, enableResumeParsingOverride, enableAiParsingOverride);
        var jobContext = parsingJobContext ?? (uploadContext is null ? []
            : ResumeJobContextParts(await ResumeJobContextAsync(db, uploadContext.PositionId, uploadContext.ClientId)));
        var (attachment, error) = await attachments.UploadAsync(new AttachmentUploadMetadata
        {
            FieldConfigurationId = request.FieldConfigurationId,
            EntityType = "CANDIDATE",
            EntityId = candidateId,
            DocumentNumber = request.DocumentNumber,
            IssueDate = request.IssueDate,
            ExpiryDate = request.ExpiryDate
        }, request.File, user, ipAddress, userAgent, cancellationToken);
        if (attachment is null) return (null, null, error ?? "Resume upload failed.");
        // Only intake can supply this server-validated receipt after checking the
        // exact file, actor, job and current settings. Ordinary upload routes still run AI.
        var parse = await resumeParser.ParseForUploadAsync(request.File, parsingClientId, policy,
            jobContext, cancellationToken, parsedResume, reuseReviewedPreview);
        var resume = await RegisterResumeAsync(db, candidate, attachment, parse, user, suppressAutoScoring || !queueApplicationScoring,
            replacementApplicationId: request.ApplicationId);
        await PurgeSupersededResumeFilesAsync(candidate.Id, attachment.PublicId, user, ipAddress, userAgent, cancellationToken);
        return (attachment, resume, "");
    }

    public async Task<RecruitmentResumeIntakeResult> IntakeResumesAsync(
        RecruitmentResumeIntakeRequest request,
        AuthUser user,
        string ipAddress,
        string userAgent,
        CancellationToken cancellationToken)
    {
        var files = (request.Files ?? []).Where(file => file is not null && file.Length > 0).ToList();
        var result = new RecruitmentResumeIntakeResult { TotalFiles = files.Count };
        void CompleteImportedItem(RecruitmentResumeIntakeItem item, IEnumerable<string> notes)
        {
            item.Success = true;
            result.Imported++;
            var reviewNotes = notes.Where(note => !string.IsNullOrWhiteSpace(note)).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            if (reviewNotes.Count == 0) return;
            item.Error = string.Join(" ", reviewNotes);
            result.NeedsReview++;
        }
        var talentPoolOnly = request.TalentPoolOnly;
        if (talentPoolOnly && user.ClientId is not null)
        {
            result.Items.Add(new RecruitmentResumeIntakeItem { Error = "The global Talent Pool is available only to authorised central recruitment users." });
            result.NeedsReview = result.Items.Count;
            return result;
        }
        var clientId = talentPoolOnly ? GlobalTalentPoolClientId : user.ClientId ?? request.ClientId;
        if (!talentPoolOnly && (clientId <= 0 || request.PositionId <= 0 || !CanAccessClient(user, clientId)))
        {
            result.Items.Add(new RecruitmentResumeIntakeItem { Error = "Client and job/JD are required and must be within your permitted scope." });
            result.NeedsReview = result.Items.Count;
            return result;
        }
        if (files.Count == 0)
        {
            result.Items.Add(new RecruitmentResumeIntakeItem { Error = "Select at least one resume file." });
            result.NeedsReview = 1;
            return result;
        }
        if (files.Count > 50)
        {
            result.Items.Add(new RecruitmentResumeIntakeItem { Error = "A maximum of 50 resumes can be screened in one batch." });
            result.NeedsReview = 1;
            return result;
        }

        await using var lookupDb = Db();
        await lookupDb.OpenAsync(cancellationToken);
        var (intakeContext, contextError) = await ResumeIntakeParsingContextAsync(
            lookupDb, clientId, request.PositionId, request.JobPostingId, talentPoolOnly);
        if (intakeContext is null)
        {
            result.Items.Add(new RecruitmentResumeIntakeItem { Error = contextError });
            result.NeedsReview = 1;
            return result;
        }
        var jobContext = intakeContext.JobContext;
        var autoRunAts = intakeContext.AutoRunAts;
        var intakePolicy = intakeContext.Policy;
        var parsingEnabled = intakePolicy.ParsingEnabled;
        var retainForManualReview = request.ForceUpload || !parsingEnabled || request.DraftReviewed;
        var fieldConfigurationId = request.FieldConfigurationId is > 0 ? request.FieldConfigurationId.Value : await lookupDb.ExecuteScalarAsync<long?>(@"SELECT field.id
FROM attachment_field_configurations field
JOIN attachment_attributes attribute ON attribute.id=field.attachment_attribute_id
WHERE field.is_active=TRUE AND attribute.is_active=TRUE AND attribute.attribute_code='RESUME'
AND field.module_code='RECRUITMENT' AND field.form_code IN ('CANDIDATE_APPLICATION','EMPLOYEE_REFERRAL')
AND field.client_id IN (0,@ClientId)
ORDER BY (field.client_id=@ClientId) DESC,(field.form_code='CANDIDATE_APPLICATION') DESC,field.id DESC LIMIT 1", new { ClientId = clientId });
        if (fieldConfigurationId is null or <= 0)
        {
            result.Items.Add(new RecruitmentResumeIntakeItem { Error = "No active global Resume attachment field is configured for recruitment." });
            result.NeedsReview = 1;
            return result;
        }

        foreach (var file in files)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var item = new RecruitmentResumeIntakeItem { FileName = Path.GetFileName(file.FileName) };
            result.Items.Add(item);
            try
            {
                // Reuse only a server-issued review of these exact bytes and job
                // settings. Otherwise establish identity locally, then run any
                // outstanding AI review after attachment validation below.
                var previewKey = request.DraftReviewed && files.Count == 1 && !string.IsNullOrEmpty(request.PreviewToken)
                    ? await ResumePreviewKeyAsync(file, user, clientId, request.PositionId, request.JobPostingId,
                        talentPoolOnly, intakeContext, cancellationToken) : "";
                var receipt = previewCache?.Get(previewKey, request.PreviewToken);
                var parse = receipt?.Reviewed ?? (parsingEnabled
                    ? await resumeParser.ParseLocalAsync(file, clientId, cancellationToken)
                    : ResumeParseResult.WithoutContent("Disabled", "Disabled", "", "Resume parsing is disabled for this job."));
                var unreviewedFacts = receipt?.Local.Facts ?? parse.Facts;
                if (request.DraftReviewed)
                    parse = ApplyReviewedDraft(parse, request);
                var reviewNotes = new List<string>();
                var identityMissing = string.IsNullOrWhiteSpace(parse.Facts.Email) && string.IsNullOrWhiteSpace(parse.Facts.Phone);
                if (request.DraftReviewed && string.IsNullOrWhiteSpace(request.DraftFirstName))
                {
                    item.Error = "Mandatory field missing: Candidate first name. Enter it in the parsed draft before final upload.";
                    result.NeedsReview++;
                    continue;
                }
                if (identityMissing && !(retainForManualReview || request.DraftReviewed))
                {
                    item.Error = "Mandatory field missing: email or mobile. Enter one in the parsed draft, or enable Force upload for manual review.";
                    result.NeedsReview++;
                    continue;
                }
                if (!parse.Status.Equals("Parsed", StringComparison.OrdinalIgnoreCase))
                    reviewNotes.Add(string.IsNullOrWhiteSpace(parse.Error) ? $"Resume parsing status is {parse.Status}." : parse.Error);
                if (identityMissing)
                {
                    item.ForceUploaded = true;
                    var manualReviewMessage = parsingEnabled
                        ? "Force uploaded without extracted email or mobile. Complete the candidate identity manually before ATS scoring."
                        : "Resume parsing is disabled for this job. Complete the candidate identity manually from the Applications card.";
                    parse = parse with { Status = "NeedsReview", Error = manualReviewMessage };
                    reviewNotes.Add(manualReviewMessage);
                }
                item.ParsingStatus = parse.Status;
                item.DetectedName = parse.Facts.FullName;
                item.DetectedEmail = parse.Facts.Email;
                item.DetectedPhone = parse.Facts.Phone;
                item.DetectedAddress = parse.Facts.ResidentialAddress;
                var suppressAutoScoring = item.ForceUploaded
                    || !parse.Status.Equals("Parsed", StringComparison.OrdinalIgnoreCase)
                    || !autoRunAts;

                var normalizedEmail = NormalizeEmail(parse.Facts.Email);
                var normalizedPhone = NormalizePhone(parse.Facts.Phone);
                long? candidateId;
                await using (var candidateDb = Db())
                {
                    await candidateDb.OpenAsync(cancellationToken);
                    var matches = identityMissing
                        ? new List<IntakeCandidateMatchRow>()
                        : (await candidateDb.QueryAsync<IntakeCandidateMatchRow>(@"SELECT Id,
ClientId,
(@Email<>'' AND NormalizedEmail=@Email) EmailMatch,
(@Phone<>'' AND (NormalizedPhone=@Phone OR (LENGTH(@Phone)>=10 AND RIGHT(NormalizedPhone,10)=RIGHT(@Phone,10)))) PhoneMatch
FROM recruitment_candidates
WHERE ProfileStatus<>'Archived' AND (@CentralAccess=TRUE OR ClientId IN (0,@ClientId))
AND ((@Email<>'' AND NormalizedEmail=@Email)
 OR (@Phone<>'' AND (NormalizedPhone=@Phone OR (LENGTH(@Phone)>=10 AND RIGHT(NormalizedPhone,10)=RIGHT(@Phone,10)))))
ORDER BY (ClientId=@ClientId) DESC,(ClientId=0) DESC,Id", new { ClientId = clientId, CentralAccess = user.ClientId is null, Email = normalizedEmail, Phone = normalizedPhone })).ToList();
                    if (matches.Select(match => match.Id).Distinct().Count() > 1)
                    {
                        item.Error = "Extracted email and mobile point to different or duplicate active talent profiles. Resolve the identity conflict before importing this resume.";
                        result.NeedsReview++;
                        continue;
                    }
                    candidateId = matches.SingleOrDefault()?.Id;
                    if (request.DraftReviewed && request.DraftExistingCandidateId is > 0)
                    {
                        var reviewedCandidate = await candidateDb.QueryFirstOrDefaultAsync<RecruitmentCandidate>(@"SELECT * FROM recruitment_candidates
WHERE Id=@Id AND ProfileStatus<>'Archived' AND (@CentralAccess=TRUE OR ClientId IN (0,@ClientId))",
                            new { Id = request.DraftExistingCandidateId.Value, ClientId = clientId, CentralAccess = user.ClientId is null });
                        if (reviewedCandidate is null || (candidateId.HasValue && candidateId.Value != reviewedCandidate.Id))
                        {
                            item.Error = "The reviewed email or phone belongs to another talent profile. Resolve the identity conflict before final upload.";
                            result.NeedsReview++;
                            continue;
                        }
                        candidateId = reviewedCandidate.Id;
                    }
                    item.CandidateReused = candidateId.HasValue;
                    if (!candidateId.HasValue && identityMissing)
                    {
                        var fileHash = await ComputeFileSha256Async(file, cancellationToken);
                        candidateId = await candidateDb.ExecuteScalarAsync<long?>(@"SELECT candidate.Id
FROM recruitment_candidates candidate
JOIN entity_attachments attachment ON attachment.entity_type='CANDIDATE' AND attachment.entity_id=candidate.Id
JOIN attachment_attributes attribute ON attribute.id=attachment.attachment_attribute_id AND attribute.attribute_code='RESUME'
WHERE candidate.ClientId=@ClientId AND candidate.ProfileStatus<>'Archived'
  AND attachment.sha256_hash=@FileHash AND attachment.is_current=TRUE AND attachment.is_deleted=FALSE
ORDER BY attachment.id DESC LIMIT 1", new { ClientId = clientId, FileHash = fileHash });
                    }
                }
                if (!candidateId.HasValue)
                {
                    var fallbackName = ResumeParsingService.FilenameNameHint(file.FileName);
                    var names = SplitName(string.IsNullOrWhiteSpace(parse.Facts.FullName) ? fallbackName : parse.Facts.FullName);
                    var saved = await SaveCandidateAsync(new SaveRecruitmentCandidate
                    {
                        ClientId = clientId,
                        FirstName = names.FirstName,
                        LastName = names.LastName,
                        Email = parse.Facts.Email,
                        Phone = parse.Facts.Phone,
                        CurrentCompany = parse.Facts.CurrentCompany,
                        CurrentTitle = parse.Facts.CurrentTitle,
                        CurrentLocation = Truncate(string.IsNullOrWhiteSpace(parse.Facts.CurrentLocation) ? parse.Facts.ResidentialAddress : parse.Facts.CurrentLocation, 180),
                        TotalExperienceMonths = parse.Facts.TotalExperienceMonths ?? 0,
                        NoticePeriodDays = request.DraftReviewed && request.DraftNoticePeriodDays.HasValue ? Math.Max(0, request.DraftNoticePeriodDays.Value) : (int?)null,
                        CurrentCtc = request.DraftReviewed && request.DraftCurrentCtc.HasValue ? Math.Max(0, request.DraftCurrentCtc.Value) : (decimal?)null,
                        ExpectedCtc = request.DraftReviewed && request.DraftExpectedCtc.HasValue ? Math.Max(0, request.DraftExpectedCtc.Value) : (decimal?)null,
                        HighestQualification = parse.Facts.HighestQualification,
                        SourceType = string.IsNullOrWhiteSpace(request.SourceType) ? "Direct Sourcing" : request.SourceType.Trim(),
                        ProfileStatus = "Active",
                        ConsentStatus = "Pending",
                        AllowIncompleteIdentity = identityMissing && retainForManualReview
                    }, user);
                    if (saved.Row is null)
                    {
                        item.Error = saved.Error;
                        result.NeedsReview++;
                        continue;
                    }
                    candidateId = saved.Row.Id;
                }

                if (request.DraftReviewed)
                {
                    await using var reviewedDb = Db();
                    await reviewedDb.OpenAsync(cancellationToken);
                    await reviewedDb.ExecuteAsync(@"UPDATE recruitment_candidates SET
FirstName=@FirstName,LastName=@LastName,Email=@Email,NormalizedEmail=@NormalizedEmail,
Phone=@Phone,NormalizedPhone=@NormalizedPhone,CurrentLocation=@CurrentLocation,
TotalExperienceMonths=@TotalExperienceMonths,CurrentCompany=@CurrentCompany,
CurrentTitle=@CurrentTitle,HighestQualification=@HighestQualification,
NoticePeriodDays=COALESCE(@NoticePeriodDays,NoticePeriodDays),CurrentCtc=COALESCE(@CurrentCtc,CurrentCtc),
ExpectedCtc=COALESCE(@ExpectedCtc,ExpectedCtc),UpdatedAt=UTC_TIMESTAMP()
WHERE Id=@Id", new
                    {
                        Id = candidateId.Value,
                        FirstName = request.DraftFirstName.Trim(),
                        LastName = request.DraftLastName.Trim(),
                        Email = request.DraftEmail.Trim(),
                        NormalizedEmail = NormalizeEmail(request.DraftEmail),
                        Phone = request.DraftPhone.Trim(),
                        NormalizedPhone = NormalizePhone(request.DraftPhone),
                        CurrentLocation = Truncate(request.DraftAddress.Trim(), 180),
                        TotalExperienceMonths = Math.Max(0, request.DraftTotalExperienceMonths ?? 0),
                        CurrentCompany = Truncate(request.DraftCurrentCompany.Trim(), 180),
                        CurrentTitle = Truncate(request.DraftCurrentTitle.Trim(), 180),
                        HighestQualification = Truncate(request.DraftHighestQualification.Trim(), 250),
                        NoticePeriodDays = request.DraftNoticePeriodDays.HasValue ? Math.Max(0, request.DraftNoticePeriodDays.Value) : (int?)null,
                        CurrentCtc = request.DraftCurrentCtc.HasValue ? Math.Max(0, request.DraftCurrentCtc.Value) : (decimal?)null,
                        ExpectedCtc = request.DraftExpectedCtc.HasValue ? Math.Max(0, request.DraftExpectedCtc.Value) : (decimal?)null
                    });
                }

                var candidateOwnerClientId = clientId;
                var hadExistingResume = false;
                await using (var identityDb = Db())
                {
                    await identityDb.OpenAsync(cancellationToken);
                    candidateOwnerClientId = await identityDb.ExecuteScalarAsync<int>("SELECT ClientId FROM recruitment_candidates WHERE Id=@Id", new { Id = candidateId.Value });
                    hadExistingResume = await identityDb.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_resumes WHERE CandidateId=@Id AND IsPrimary=TRUE", new { Id = candidateId.Value }) > 0;
                }
                var effectiveFieldConfigurationId = fieldConfigurationId.Value;
                if (candidateOwnerClientId != clientId)
                {
                    effectiveFieldConfigurationId = await lookupDb.ExecuteScalarAsync<long?>(@"SELECT field.id
FROM attachment_field_configurations field
JOIN attachment_attributes attribute ON attribute.id=field.attachment_attribute_id
WHERE field.is_active=TRUE AND attribute.is_active=TRUE AND attribute.attribute_code='RESUME'
AND field.module_code='RECRUITMENT' AND field.form_code IN ('CANDIDATE_APPLICATION','EMPLOYEE_REFERRAL')
AND field.client_id IN (0,@ClientId)
ORDER BY (field.client_id=@ClientId) DESC,(field.form_code='CANDIDATE_APPLICATION') DESC,field.id DESC LIMIT 1", new { ClientId = candidateOwnerClientId }) ?? 0;
                    if (effectiveFieldConfigurationId <= 0)
                    {
                        item.Error = "The existing talent profile has no active Resume attachment configuration.";
                        result.NeedsReview++;
                        continue;
                    }
                }

                if (request.DraftReviewed)
                    await WriteRecruitmentAuditAsync(lookupDb, "RecruitmentCandidate", candidateId.Value, "Resume reviewed", user.Id,
                        new { Fields = new[] { "name", "email", "phone", "location", "experience", "company", "title", "qualification", "skills" } });
                var (_, resume, uploadError) = await UploadResumeAsync(candidateId.Value, new CandidateResumeUploadRequest
                {
                    FieldConfigurationId = effectiveFieldConfigurationId,
                    File = file
                }, user, ipAddress, userAgent, cancellationToken,
                    parsedResume: parse,
                    suppressAutoScoring: suppressAutoScoring,
                    parsingJobContext: jobContext,
                    enableResumeParsingOverride: intakePolicy.ParsingEnabled,
                    enableAiParsingOverride: intakePolicy.AiEnabled,
                    queueApplicationScoring: false,
                    parsingClientIdOverride: clientId,
                    reuseReviewedPreview: receipt is not null);
                if (resume is null)
                {
                    item.Error = uploadError;
                    result.NeedsReview++;
                    continue;
                }
                item.Resume = resume;
                if (request.DraftReviewed && parsingEnabled)
                    resumeParser.LearnReviewed(clientId, candidateId.Value, parse.Text, unreviewedFacts, parse.Facts, user.Id);
                item.ResumeReplaced = hadExistingResume;
                item.ParsingStatus = resume.ParsingStatus;
                if (resume.ParseFacts is not null)
                {
                    item.DetectedEmail = resume.ParseFacts.ExtractedEmail;
                    item.DetectedPhone = resume.ParseFacts.ExtractedPhone;
                }
                if (talentPoolOnly)
                {
                    await using var resultDb = Db();
                    await resultDb.OpenAsync(cancellationToken);
                    item.Candidate = await CandidateByIdAsync(resultDb, candidateId.Value);
                    item.Message = item.CandidateReused
                        ? "Already registered in the Global Talent Pool. The latest resume replaced the primary resume and refreshed parsed skills."
                        : "Added to the Global Talent Pool.";
                    CompleteImportedItem(item, reviewNotes);
                    continue;
                }
                var (application, applicationError) = await CreateApplicationAsync(new SaveCandidateApplication
                {
                    CandidateId = candidateId.Value,
                    PositionId = request.PositionId,
                    JobPostingId = request.JobPostingId,
                    SourceType = string.IsNullOrWhiteSpace(request.SourceType) ? "Direct Sourcing" : request.SourceType.Trim(),
                    SourceReferenceId = request.JobPostingId,
                    ResumeId = resume.Id
                }, user, suppressAutoScoring);
                if (application is null)
                {
                    item.Error = applicationError;
                    result.NeedsReview++;
                    continue;
                }
                item.ApplicationReused = !string.IsNullOrWhiteSpace(applicationError);
                item.Message = item.ApplicationReused
                    ? $"Already registered for this position as {application.ApplicationCode}. The latest resume was attached and ATS will be refreshed."
                    : item.CandidateReused
                        ? "Existing talent profile reused for this new position."
                        : "Candidate and application created.";
                var needsScoring = application.ResumeId != resume.Id || application.AtsScore is null;
                if (application.ResumeId != resume.Id)
                {
                    await using var applicationDb = Db();
                    await applicationDb.OpenAsync(cancellationToken);
                    await applicationDb.ExecuteAsync("UPDATE recruitment_candidate_applications SET ResumeId=@ResumeId,JobPostingId=COALESCE(@JobPostingId,JobPostingId),UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { ResumeId = resume.Id, request.JobPostingId, application.Id });
                    application.ResumeId = resume.Id;
                    application.JobPostingId ??= request.JobPostingId;
                }
                if (needsScoring && !suppressAutoScoring)
                {
                    await using var scoreDb = Db();
                    await scoreDb.OpenAsync(cancellationToken);
                    await QueueApplicationScoreAsync(scoreDb, application.Id, user, true);
                }
                item.Application = application;
                await using (var resultDb = Db())
                {
                    await resultDb.OpenAsync(cancellationToken);
                    item.Candidate = await CandidateByIdAsync(resultDb, candidateId.Value);
                }
                CompleteImportedItem(item, reviewNotes);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception exception)
            {
                logger.LogWarning(exception, "Admin resume intake failed for {FileName}.", item.FileName);
                item.Error = "Resume could not be processed. The remaining files will continue.";
                result.NeedsReview++;
            }
        }
        return result;
    }

    public async Task<(RecruitmentResumePreview? Preview, string Error)> PreviewResumeAsync(
        RecruitmentResumePreviewRequest request,
        AuthUser user,
        CancellationToken cancellationToken)
    {
        var previewStarted = System.Diagnostics.Stopwatch.GetTimestamp();
        if (request.File is null || request.File.Length <= 0) return (null, "Select a resume file.");
        var clientId = request.TalentPoolOnly ? GlobalTalentPoolClientId : request.ClientId;
        if (request.TalentPoolOnly && user.ClientId is not null)
            return (null, "The global Talent Pool is available only to authorised central recruitment users.");
        if (!request.TalentPoolOnly && (!CanAccessClient(user, clientId) || request.PositionId <= 0))
            return (null, "Select an accessible job position before parsing the resume.");

        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var (previewContext, contextError) = await ResumeIntakeParsingContextAsync(
            db, clientId, request.PositionId, request.JobPostingId, request.TalentPoolOnly);
        if (previewContext is null) return (null, contextError);

        // Use the server's selected-job policy before review. The request may opt
        // out of parsing, but cannot enable parsing/AI against the job's settings.
        // Provider usage may be recorded; candidate/application/attachment records
        // are still created only by Final upload.
        var effectiveContext = previewContext with { Policy = ResumeParsingJobPolicy.Resolve(
            previewContext.Policy.ParsingEnabled && request.EnableParsing,
            previewContext.Policy.ParsingEnabled && request.EnableParsing, previewContext.Policy.AiEnabled) };
        var previewKey = await ResumePreviewKeyAsync(request.File, user, clientId, request.PositionId,
            request.JobPostingId, request.TalentPoolOnly, effectiveContext, cancellationToken);
        var learningRevision = resumeParser.LearningFingerprint(clientId);
        var receipt = previewCache?.Get(previewKey, expectedLearningRevision: learningRevision);
        var reusedPreview = receipt is not null;
        ResumeParseResult parse;
        if (receipt is not null) parse = receipt.Reviewed;
        else
        {
            var extractionStarted = System.Diagnostics.Stopwatch.GetTimestamp();
            var local = effectiveContext.Policy.ParsingEnabled
                ? await resumeParser.ParseLocalAsync(request.File, clientId, cancellationToken)
                : ResumeParseResult.WithoutContent("Disabled", "Disabled", "", "Resume parsing is disabled for this job.");
            logger.LogInformation("Resume initial text extraction and parsing completed in {ExtractionMs:0} ms.",
                System.Diagnostics.Stopwatch.GetElapsedTime(extractionStarted).TotalMilliseconds);
            parse = await resumeParser.ParseForJobAsync(request.File, clientId,
                effectiveContext.Policy.ParsingEnabled, effectiveContext.Policy.AiEnabled,
                effectiveContext.JobContext, cancellationToken, local);
            receipt = previewCache?.Store(previewKey, local, parse, effectiveContext.Policy.AiEnabled, learningRevision);
        }
        var normalizedEmail = NormalizeEmail(parse.Facts.Email);
        var normalizedPhone = NormalizePhone(parse.Facts.Phone);
        List<RecruitmentCandidate> matches = string.IsNullOrWhiteSpace(normalizedEmail) && string.IsNullOrWhiteSpace(normalizedPhone)
            ? []
            : (await db.QueryAsync<RecruitmentCandidate>(@"SELECT * FROM recruitment_candidates
WHERE ProfileStatus<>'Archived' AND (@CentralAccess=TRUE OR ClientId IN (0,@ClientId))
AND ((@Email<>'' AND NormalizedEmail=@Email)
 OR (@Phone<>'' AND (NormalizedPhone=@Phone OR (LENGTH(@Phone)>=10 AND RIGHT(NormalizedPhone,10)=RIGHT(@Phone,10)))))
ORDER BY (ClientId=@ClientId) DESC,(ClientId=0) DESC,Id",
                new { ClientId = clientId, CentralAccess = user.ClientId is null, Email = normalizedEmail, Phone = normalizedPhone })).ToList();
        var identityConflict = matches.Select(row => row.Id).Distinct().Count() > 1;
        var candidate = identityConflict ? null : matches.SingleOrDefault();
        RecruitmentCandidateApplication? application = null;
        if (candidate is not null && request.PositionId > 0)
            application = await db.QueryFirstOrDefaultAsync<RecruitmentCandidateApplication>(
                "SELECT * FROM recruitment_candidate_applications WHERE CandidateId=@CandidateId AND PositionId=@PositionId ORDER BY Id LIMIT 1",
                new { CandidateId = candidate.Id, request.PositionId });
        var names = SplitName(string.IsNullOrWhiteSpace(parse.Facts.FullName)
            ? candidate is null ? ResumeParsingService.FilenameNameHint(request.File.FileName) : candidate.CandidateName
            : parse.Facts.FullName);
        logger.LogInformation("Resume preview completed in {ElapsedMs:0} ms; reused review: {Reused}; AI status: {AiStatus}.",
            System.Diagnostics.Stopwatch.GetElapsedTime(previewStarted).TotalMilliseconds, reusedPreview, parse.AiReviewStatus);
        return (new RecruitmentResumePreview
        {
            PreviewToken = receipt?.Token ?? "",
            AiReviewStatus = parse.AiReviewStatus,
            LearnedFieldCount = parse.LearnedFieldCount,
            ReviewIssues = parse.ReviewIssues,
            FileName = Path.GetFileName(request.File.FileName),
            ParsingStatus = parse.Status,
            ParsingError = identityConflict
                ? "Extracted email and mobile point to different active talent profiles. Edit the contact details before final upload."
                : string.IsNullOrWhiteSpace(parse.Facts.FullName) && candidate is null
                    ? $"{parse.Error} Candidate name is a filename suggestion; confirm it against the original resume.".Trim()
                    : string.Join(" ", new[] { parse.Error, ResumeParsingValidation.ReviewSummary(parse) }.Where(value => !string.IsNullOrWhiteSpace(value))),
            FirstName = names.FirstName,
            LastName = names.LastName,
            Email = string.IsNullOrWhiteSpace(parse.Facts.Email) ? candidate?.Email ?? "" : parse.Facts.Email,
            Phone = string.IsNullOrWhiteSpace(parse.Facts.Phone) ? candidate?.Phone ?? "" : parse.Facts.Phone,
            Address = !string.IsNullOrWhiteSpace(parse.Facts.CurrentLocation)
                ? parse.Facts.CurrentLocation
                : string.IsNullOrWhiteSpace(parse.Facts.ResidentialAddress) ? candidate?.CurrentLocation ?? "" : parse.Facts.ResidentialAddress,
            TotalExperienceMonths = parse.Facts.TotalExperienceMonths ?? candidate?.TotalExperienceMonths ?? 0,
            CurrentCompany = string.IsNullOrWhiteSpace(parse.Facts.CurrentCompany) ? candidate?.CurrentCompany ?? "" : parse.Facts.CurrentCompany,
            CurrentTitle = string.IsNullOrWhiteSpace(parse.Facts.CurrentTitle) ? candidate?.CurrentTitle ?? "" : parse.Facts.CurrentTitle,
            HighestQualification = string.IsNullOrWhiteSpace(parse.Facts.HighestQualification) ? candidate?.HighestQualification ?? "" : parse.Facts.HighestQualification,
            Skills = parse.Facts.Skills.ToList(),
            Certifications = parse.Facts.Certifications.ToList(),
            NoticePeriodDays = candidate?.NoticePeriodDays,
            CurrentCtc = candidate?.CurrentCtc,
            ExpectedCtc = candidate?.ExpectedCtc,
            ExistingCandidateId = candidate?.Id,
            ExistingCandidateCode = candidate?.CandidateCode ?? "",
            ExistingApplicationId = application?.Id,
            ExistingApplicationCode = application?.ApplicationCode ?? ""
        }, "");
    }

    private static async Task<string> ComputeFileSha256Async(IFormFile file, CancellationToken cancellationToken)
    {
        await using var stream = file.OpenReadStream();
        return Convert.ToHexString(await SHA256.HashDataAsync(stream, cancellationToken)).ToLowerInvariant();
    }

    public async Task<IEnumerable<RecruitmentCandidateApplication>> GetTalentPoolMatchesAsync(AuthUser user, long? positionId = null, string status = "")
    {
        if (user.ClientId is not null) return [];
        await using var db = Db();
        await db.OpenAsync();
        return await TalentPoolMatchesAsync(db, positionId, status);
    }

    public async Task<(RecruitmentTalentPoolMatchRunResult? Result, string Error)> RunTalentPoolMatchAsync(RecruitmentTalentPoolMatchRequest request, AuthUser user, CancellationToken cancellationToken)
    {
        if (user.ClientId is not null) return (null, "Only authorised central recruitment users can screen the global Talent Pool.");
        if (request.PositionId <= 0) return (null, "Select an approved open position and JD.");
        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var position = await db.QueryFirstOrDefaultAsync<TalentPoolPositionRow>(@"SELECT Id,ClientId,PositionCode,PositionTitle,Status,RecruiterUserId,ApprovedJobDescriptionVersionId
FROM recruitment_open_positions WHERE Id=@Id", new { Id = request.PositionId });
        if (position is null || position.Status is "Closed" or "Cancelled" or "Filled") return (null, "Select an active open position.");
        if (position.ApprovedJobDescriptionVersionId is null or <= 0) return (null, "The selected position does not have an approved job description for ATS matching.");

        // Local CPU inference (including an enabled failover) can exceed an ordinary
        // HTTP batch window. Use the same durable ATS queue already used by large batches.
        var providerSettings = await db.QueryAsync<RecruitmentAiScoringSettings>(new CommandDefinition(@"SELECT Id,ClientId,ProviderCode,IsActive,EnableAiScoring,IsPrimary,Priority
FROM recruitment_ai_scoring_settings WHERE ClientId IN (@ClientId,0) AND IsActive=TRUE AND EnableAiScoring=TRUE",
            new { position.ClientId }, commandTimeout: 5, cancellationToken: cancellationToken));
        var autoSwitch = await db.ExecuteScalarAsync<bool?>(new CommandDefinition(@"SELECT AutoSwitchEnabled
FROM recruitment_ai_runtime_settings WHERE ScopeClientId IN (@ClientId,0)
ORDER BY (ScopeClientId=@ClientId) DESC LIMIT 1", new { position.ClientId }, commandTimeout: 5, cancellationToken: cancellationToken)) ?? false;
        var localProviderEligible = RecruitmentAtsJobGuard.RequiresBackgroundScoring(providerSettings, position.ClientId, autoSwitch);

        var requestedCandidateIds = (request.CandidateIds ?? []).Where(id => id > 0).Distinct().ToArray();
        var candidates = (await db.QueryAsync<TalentPoolResumeRow>(@"SELECT c.Id CandidateId,resume.Id ResumeId
FROM recruitment_candidates c
JOIN recruitment_candidate_resumes resume ON resume.CandidateId=c.Id AND resume.IsPrimary=TRUE AND resume.ParsingStatus='Parsed'
JOIN entity_attachments attachment ON attachment.public_id=resume.AttachmentPublicId
 AND attachment.entity_type='CANDIDATE' AND attachment.entity_id=c.Id
 AND attachment.is_current=TRUE AND attachment.is_deleted=FALSE
WHERE c.ClientId=@GlobalClientId AND c.ProfileStatus='Active' AND c.ConsentStatus<>'Revoked'
 AND (c.RetentionUntil IS NULL OR c.RetentionUntil>=UTC_TIMESTAMP())
 AND (@UseIds=FALSE OR c.Id IN @CandidateIds)
ORDER BY c.UpdatedAt DESC,c.Id DESC LIMIT 500", new
        {
            GlobalClientId = GlobalTalentPoolClientId,
            UseIds = requestedCandidateIds.Length > 0,
            CandidateIds = requestedCandidateIds.Length > 0 ? requestedCandidateIds : [0L]
        })).ToList();
        if (candidates.Count == 0) return (null, "No active parsed resumes are available in the global Talent Pool.");

        var result = new RecruitmentTalentPoolMatchRunResult { TotalCandidates = candidates.Count };
        var applicationIds = new List<long>(candidates.Count);
        foreach (var candidate in candidates)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var existing = await db.QueryFirstOrDefaultAsync<(long Id, string ApplicationType, string CurrentStatus)>(@"SELECT Id,ApplicationType,CurrentStatus
FROM recruitment_candidate_applications WHERE CandidateId=@CandidateId AND PositionId=@PositionId LIMIT 1", new { candidate.CandidateId, PositionId = position.Id });
            if (existing.Id > 0 && !existing.ApplicationType.Equals(TalentPoolMatchApplicationType, StringComparison.OrdinalIgnoreCase))
            {
                result.Skipped++;
                continue;
            }

            long applicationId;
            if (existing.Id > 0)
            {
                applicationId = existing.Id;
                await db.ExecuteAsync(@"UPDATE recruitment_candidate_applications SET ResumeId=@ResumeId,
CurrentStatus=CASE WHEN CurrentStatus='Selected' THEN CurrentStatus ELSE 'Matched' END,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id",
                    new { candidate.ResumeId, Id = applicationId });
            }
            else
            {
                var code = await NextNumberAsync(db, position.ClientId, "APP", "APP");
                applicationId = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_candidate_applications
(ApplicationCode,CandidateId,PositionId,ClientId,ApplicationType,SourceType,ResumeId,CurrentStatus,CurrentStage,RecruiterUserId,AppliedAt,LastStageChangedAt)
VALUES (@Code,@CandidateId,@PositionId,@ClientId,'TalentPoolMatch','Talent Pool',@ResumeId,'Matched','Talent Pool Match',@RecruiterUserId,UTC_TIMESTAMP(),UTC_TIMESTAMP());SELECT LAST_INSERT_ID();",
                    new { Code = code, candidate.CandidateId, PositionId = position.Id, position.ClientId, candidate.ResumeId, RecruiterUserId = position.RecruiterUserId > 0 ? position.RecruiterUserId : (int?)null });
                await db.ExecuteAsync(@"INSERT INTO recruitment_application_stage_history
(ApplicationId,FromStage,ToStage,Reason,ChangedByUserId) VALUES (@Id,'','Talent Pool Match','ATS match created from the global Talent Pool',@UserId)", new { Id = applicationId, UserId = user.Id });
            }
            applicationIds.Add(applicationId);
        }

        var synchronous = applicationIds.Count <= 20 && !localProviderEligible;
        foreach (var applicationId in applicationIds)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (synchronous)
            {
                var (score, error) = await ScoreApplicationAsync(applicationId, user);
                if (score is not null) result.Scored++;
                else
                {
                    result.Skipped++;
                    if (!string.IsNullOrWhiteSpace(error) && result.Warnings.Count < 10) result.Warnings.Add(error);
                }
            }
            else
            {
                await QueueApplicationScoreAsync(db, applicationId, user, true);
                result.Queued++;
            }
        }
        result.Matches = (await TalentPoolMatchesAsync(db, position.Id, "")).ToList();
        await WriteRecruitmentAuditAsync(db, "RecruitmentOpenPosition", position.Id, "Global Talent Pool ATS Match", user.Id, new
        {
            position.PositionCode,
            position.PositionTitle,
            position.ApprovedJobDescriptionVersionId,
            result.TotalCandidates,
            result.Scored,
            result.Queued,
            result.Skipped
        });
        return (result, "");
    }

    public async Task<(RecruitmentCandidateApplication? Row, string Error)> DirectSelectTalentPoolCandidateAsync(
        RecruitmentTalentPoolDirectSelectionRequest request,
        AuthUser user)
    {
        if (user.ClientId is not null) return (null, "Only authorised central recruitment users can select from the global Talent Pool.");
        if (request.CandidateId <= 0 || request.PositionId <= 0) return (null, "Select a resume and an approved job role.");

        await using var db = Db();
        await db.OpenAsync();
        var position = await db.QueryFirstOrDefaultAsync<TalentPoolPositionRow>(@"SELECT Id,ClientId,PositionCode,PositionTitle,Status,RecruiterUserId,ApprovedJobDescriptionVersionId
FROM recruitment_open_positions WHERE Id=@Id", new { Id = request.PositionId });
        if (position is null || position.Status is "Closed" or "Cancelled" or "Filled") return (null, "Select an active open position.");
        if (position.ApprovedJobDescriptionVersionId is null or <= 0) return (null, "The selected position does not have an approved job description.");

        var resume = await db.QueryFirstOrDefaultAsync<TalentPoolResumeRow>(@"SELECT c.Id CandidateId,resume.Id ResumeId
FROM recruitment_candidates c
JOIN recruitment_candidate_resumes resume ON resume.CandidateId=c.Id AND resume.IsPrimary=TRUE
JOIN entity_attachments attachment ON attachment.public_id=resume.AttachmentPublicId
 AND attachment.entity_type='CANDIDATE' AND attachment.entity_id=c.Id
 AND attachment.is_current=TRUE AND attachment.is_deleted=FALSE
WHERE c.Id=@CandidateId AND c.ClientId=@GlobalClientId AND c.ProfileStatus='Active'
 AND c.ConsentStatus<>'Revoked' AND (c.RetentionUntil IS NULL OR c.RetentionUntil>=UTC_TIMESTAMP())
LIMIT 1", new { request.CandidateId, GlobalClientId = GlobalTalentPoolClientId });
        if (resume is null) return (null, "This active Talent Pool profile does not have a current resume.");

        var existing = await db.QueryFirstOrDefaultAsync<(long Id, string ApplicationType)>(@"SELECT Id,ApplicationType
FROM recruitment_candidate_applications WHERE CandidateId=@CandidateId AND PositionId=@PositionId LIMIT 1", request);
        if (existing.Id > 0 && !existing.ApplicationType.Equals(TalentPoolMatchApplicationType, StringComparison.OrdinalIgnoreCase))
            return (null, "This candidate is already in the hiring pipeline for the selected role.");

        long applicationId;
        if (existing.Id > 0)
        {
            applicationId = existing.Id;
            await db.ExecuteAsync(@"UPDATE recruitment_candidate_applications SET ResumeId=@ResumeId,
CurrentStatus='Selected',UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { resume.ResumeId, Id = applicationId });
        }
        else
        {
            var code = await NextNumberAsync(db, position.ClientId, "APP", "APP");
            applicationId = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_candidate_applications
(ApplicationCode,CandidateId,PositionId,ClientId,ApplicationType,SourceType,ResumeId,CurrentStatus,CurrentStage,RecruiterUserId,AppliedAt,LastStageChangedAt)
VALUES (@Code,@CandidateId,@PositionId,@ClientId,'TalentPoolMatch','Talent Pool',@ResumeId,'Selected','Talent Pool Match',@RecruiterUserId,UTC_TIMESTAMP(),UTC_TIMESTAMP());SELECT LAST_INSERT_ID();",
                new { Code = code, resume.CandidateId, PositionId = position.Id, position.ClientId, resume.ResumeId, RecruiterUserId = position.RecruiterUserId > 0 ? position.RecruiterUserId : (int?)null });
            await db.ExecuteAsync(@"INSERT INTO recruitment_application_stage_history
(ApplicationId,FromStage,ToStage,Reason,ChangedByUserId) VALUES (@Id,'','Talent Pool Match','Recruiter selected the resume directly; ATS was skipped',@UserId)", new { Id = applicationId, UserId = user.Id });
        }

        await WriteRecruitmentAuditAsync(db, "RecruitmentCandidateApplication", applicationId, "Talent Pool Direct Selection", user.Id, new
        {
            request.CandidateId,
            request.PositionId,
            position.ApprovedJobDescriptionVersionId,
            atsSkipped = true
        });
        await WriteActivityAsync(db, position.ClientId, resume.CandidateId, null, "RECRUITMENT", "TALENT_POOL_DIRECT_SELECTED", "Resume selected without ATS", $"Selected for {position.PositionTitle} ({position.PositionCode}); ATS skipped by recruiter", "RecruitmentCandidateApplication", applicationId.ToString(CultureInfo.InvariantCulture), user);
        var row = (await TalentPoolMatchesAsync(db, position.Id, "Selected")).FirstOrDefault(item => item.Id == applicationId);
        return row is null ? (null, "The selected Talent Pool match could not be reloaded.") : (row, "");
    }

    public async Task<(RecruitmentCandidateApplication? Row, string Error)> SetTalentPoolMatchSelectionAsync(long applicationId, bool selected, AuthUser user)
    {
        if (user.ClientId is not null) return (null, "Only authorised central recruitment users can select Talent Pool matches.");
        await using var db = Db();
        await db.OpenAsync();
        var changed = await db.ExecuteAsync(@"UPDATE recruitment_candidate_applications SET CurrentStatus=@Status,UpdatedAt=UTC_TIMESTAMP()
WHERE Id=@Id AND ApplicationType='TalentPoolMatch' AND PipelineInstanceId IS NULL", new { Id = applicationId, Status = selected ? "Selected" : "Matched" });
        if (changed == 0) return (null, "Talent Pool match was not found or has already been promoted.");
        var row = (await TalentPoolMatchesAsync(db, null, selected ? "Selected" : "Matched")).FirstOrDefault(item => item.Id == applicationId);
        await WriteRecruitmentAuditAsync(db, "RecruitmentCandidateApplication", applicationId, selected ? "Talent Pool Selected" : "Talent Pool Selection Removed", user.Id, new { selected });
        return row is null ? (null, "Talent Pool match could not be reloaded.") : (row, "");
    }

    public async Task<(RecruitmentCandidateApplication? Row, string Error)> GetTalentPoolMatchForPromotionAsync(long applicationId, AuthUser user)
    {
        if (user.ClientId is not null) return (null, "Only authorised central recruitment users can promote Talent Pool matches.");
        await using var db = Db();
        await db.OpenAsync();
        var row = (await TalentPoolMatchesAsync(db, null, "Selected")).FirstOrDefault(item => item.Id == applicationId);
        return row is null ? (null, "Select this Talent Pool match before promoting it.") : (row, "");
    }

    public async Task<(RecruitmentCandidateApplication? Row, string Error)> FinalizeTalentPoolMatchPromotionAsync(long applicationId, AuthUser user)
    {
        if (user.ClientId is not null) return (null, "Only authorised central recruitment users can promote Talent Pool matches.");
        await using var db = Db();
        await db.OpenAsync();
        var match = await db.QueryFirstOrDefaultAsync<(long Id, long CandidateId, long PositionId, int ClientId, string CurrentStage, long? PipelineInstanceId)>(@"SELECT Id,CandidateId,PositionId,ClientId,CurrentStage,PipelineInstanceId
FROM recruitment_candidate_applications WHERE Id=@Id AND ApplicationType='TalentPoolMatch' AND CurrentStatus='Selected'", new { Id = applicationId });
        if (match.Id <= 0 || match.PipelineInstanceId is null) return (null, "The selected match does not have an initialised hiring pipeline.");
        await db.ExecuteAsync(@"UPDATE recruitment_candidate_applications SET ApplicationType='Application',CurrentStatus=CurrentStage,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { Id = applicationId });
        await RefreshPositionCountersAsync(db, match.PositionId);
        await AddPositionTimelineAsync(db, match.PositionId, "Talent Pool", "Talent Pool candidate promoted", $"Application #{applicationId} promoted to {match.CurrentStage}", user.Id);
        await WriteActivityAsync(db, match.ClientId, match.CandidateId, null, "RECRUITMENT", "TALENT_POOL_PROMOTED", "Talent Pool candidate promoted", $"Promoted to the hiring pipeline at {match.CurrentStage}", "RecruitmentCandidateApplication", applicationId.ToString(), user);
        await WriteRecruitmentAuditAsync(db, "RecruitmentCandidateApplication", applicationId, "Talent Pool Promoted", user.Id, new { match.PositionId, match.CurrentStage });
        return (await ApplicationByIdAsync(db, applicationId, user), "");
    }

    private static async Task<IEnumerable<RecruitmentCandidateApplication>> TalentPoolMatchesAsync(MySqlConnection db, long? positionId, string status)
    {
        var rows = (await db.QueryAsync<RecruitmentCandidateApplication>(@"SELECT a.*,c.CandidateCode,TRIM(CONCAT(COALESCE(c.FirstName,''),' ',COALESCE(c.LastName,''))) CandidateName,
c.Email CandidateEmail,c.Phone CandidatePhone,p.PositionCode,p.PositionTitle,cl.Name ClientName,
COALESCE(u.DisplayName,u.Email,'') RecruiterName,COALESCE(s.OverrideScore,s.TotalScore) AtsScore,
COALESCE(s.ScoreStatus,'Not Scored') ScoreStatus
FROM recruitment_candidate_applications a
JOIN recruitment_candidates c ON c.Id=a.CandidateId
JOIN recruitment_open_positions p ON p.Id=a.PositionId
LEFT JOIN clients cl ON cl.Id=a.ClientId
LEFT JOIN authusers u ON u.Id=a.RecruiterUserId
LEFT JOIN recruitment_application_scores s ON s.ApplicationId=a.Id AND s.IsCurrent=TRUE
WHERE a.ApplicationType='TalentPoolMatch' AND (@PositionId IS NULL OR a.PositionId=@PositionId)
 AND (@Status='' OR a.CurrentStatus=@Status)
ORDER BY COALESCE(s.OverrideScore,s.TotalScore) DESC,a.UpdatedAt DESC", new { PositionId = positionId, Status = status?.Trim() ?? "" })).ToList();
        var assessments = await ApplicationEligibilityByIdAsync(db, rows.Select(x => x.Id).ToArray());
        foreach (var row in rows)
        {
            if (!assessments.TryGetValue(row.Id, out var assessment)) continue;
            row.AtsScore = assessment.AtsScore;
            row.ScoreStatus = assessment.ScoreStatus;
            row.EligibilityStatus = assessment.EligibilityStatus;
            row.EligibilityReasons = assessment.EligibilityReasons;
        }
        return rows;
    }

    public async Task<(EntityAttachment? Attachment, RecruitmentCandidateResume? Resume, string Error)> UploadReferralResumeAsync(long referralId, CandidateResumeUploadRequest request, AuthUser user, string ipAddress, string userAgent, CancellationToken cancellationToken)
    {
        if (!user.EmployeeId.HasValue) return (null, null, "Employee profile is required.");
        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var candidateId = await db.ExecuteScalarAsync<long?>(@"SELECT CandidateId FROM recruitment_employee_referrals
WHERE Id=@ReferralId AND ReferrerEmployeeId=@EmployeeId", new { ReferralId = referralId, EmployeeId = user.EmployeeId.Value });
        if (!candidateId.HasValue) return (null, null, "Referral candidate was not found.");
        return await UploadResumeAsync(candidateId.Value, request, user, ipAddress, userAgent, cancellationToken);
    }

    public async Task<(RecruitmentCandidateResume? Resume, string Error)> RegisterExistingResumeAsync(long candidateId, Guid publicId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var candidate = await CandidateByIdAsync(db, candidateId);
        if (candidate is null || !await CanAccessCandidateAsync(db, user, candidate)) return (null, "Candidate was not found.");
        var attachment = await db.QueryFirstOrDefaultAsync<EntityAttachment>(@"SELECT id Id,public_id PublicId,client_id ClientId,attachment_attribute_id AttachmentAttributeId,field_configuration_id FieldConfigurationId,storage_server_id StorageServerId,entity_type EntityType,entity_id EntityId,original_file_name OriginalFileName,version_number VersionNumber,uploaded_at_utc UploadedAtUtc FROM entity_attachments WHERE public_id=@PublicId AND entity_type='CANDIDATE' AND entity_id=@CandidateId AND is_current=TRUE AND is_deleted=FALSE", new { PublicId = publicId.ToString(), CandidateId = candidateId });
        if (attachment is null) return (null, "The selected global document is not linked to this candidate.");
        var existing = await db.QueryFirstOrDefaultAsync<RecruitmentCandidateResume>("SELECT * FROM recruitment_candidate_resumes WHERE AttachmentPublicId=@PublicId AND CandidateId=@CandidateId", new { PublicId = publicId.ToString(), CandidateId = candidateId });
        if (existing is null) return (null, "Use the candidate resume upload action so parsing can be completed.");
        await HydrateResumeIntelligenceAsync(db, [existing]);
        return (existing, "");
    }

    public async Task<long?> QueuePolicyScoreAsync(long applicationId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync();
        var allowed = await db.ExecuteScalarAsync<long?>(@"SELECT a.Id FROM recruitment_candidate_applications a
JOIN recruitment_job_postings p ON p.Id=a.JobPostingId
LEFT JOIN recruitment_application_stage_instances s ON s.Id=a.CurrentPipelineStageInstanceId
LEFT JOIN recruitment_pipeline_stages definition ON definition.Id=s.PipelineStageId
WHERE a.Id=@Id AND (@ClientId IS NULL OR a.ClientId=@ClientId) AND p.AutoRunAts=TRUE
AND a.ApplicationType='Application' AND a.JoinedEmployeeId IS NULL AND a.CurrentStage NOT IN ('Rejected','Withdrawn','Joined')
AND (a.CurrentPipelineStageInstanceId IS NULL OR (s.Status='Active' AND definition.StageType='ATS'))
AND NOT EXISTS(SELECT 1 FROM recruitment_interviews i WHERE i.ApplicationId=a.Id)
AND NOT EXISTS(SELECT 1 FROM recruitment_offers o WHERE o.ApplicationId=a.Id)
FOR UPDATE", new { Id = applicationId, user.ClientId }, tx);
        if (allowed is null) return null;
        // No manual-confirmation audit: a configuration update is not a human decision.
        var jobId = await QueueApplicationScoreAsync(db, applicationId, user, true, tx);
        await tx.CommitAsync();
        return jobId;
    }

    public async Task<long?> QueueManualScoreAsync(long applicationId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var application = await ApplicationByIdAsync(db, applicationId, user);
        if (application is null) return null;
        // Serialize enqueue per application, including requests from other API replicas.
        await using var transaction = await db.BeginTransactionAsync();
        await db.ExecuteScalarAsync<long>("SELECT Id FROM recruitment_candidate_applications WHERE Id=@Id FOR UPDATE", new { Id = applicationId }, transaction);
        var jobId = await QueueApplicationScoreAsync(db, applicationId, user, true, transaction);
        if (jobId.HasValue)
        {
            var resume = await db.QueryFirstOrDefaultAsync<RecruitmentCandidateResume>(@"SELECT ParsingStatus,ParsingError FROM recruitment_candidate_resumes
WHERE CandidateId=@CandidateId AND Id=COALESCE(@ResumeId,
 (SELECT Id FROM recruitment_candidate_resumes WHERE CandidateId=@CandidateId AND IsPrimary=TRUE ORDER BY CreatedAt DESC,Id DESC LIMIT 1))",
                new { application.CandidateId, application.ResumeId }, transaction);
            var prerequisiteError = AtsResumePreconditionError(resume?.ParsingStatus, resume?.ParsingError);
            if (prerequisiteError.Length > 0)
                await db.ExecuteAsync(@"UPDATE recruitment_ats_scoring_jobs SET Status='Failed',LastError=@Error,
StartedAt=UTC_TIMESTAMP(),CompletedAt=UTC_TIMESTAMP(),UpdatedAt=UTC_TIMESTAMP()
WHERE Id=@Id AND Status IN ('Queued','Retry')", new { Id = jobId.Value, Error = prerequisiteError }, transaction);
            await db.ExecuteAsync(@"INSERT INTO person_activity_events
(ClientId,CandidateId,ModuleCode,EventType,EventTitle,EventSummary,ResourceType,ResourceId,ActorUserId,Visibility,IsSensitive,MetadataJson,OccurredAt)
SELECT @ClientId,@CandidateId,'RECRUITMENT','ATS_MANUAL_REQUESTED','Manual ATS requested','','RecruitmentAtsJob',@JobId,@UserId,'HR',FALSE,'{}',UTC_TIMESTAMP()
WHERE NOT EXISTS (SELECT 1 FROM person_activity_events WHERE ResourceType='RecruitmentAtsJob' AND ResourceId=@JobId AND EventType='ATS_MANUAL_REQUESTED')",
                new { application.ClientId, application.CandidateId, JobId = jobId.Value.ToString(CultureInfo.InvariantCulture), UserId = user.Id }, transaction);
        }
        await transaction.CommitAsync();
        return jobId;
    }

    public static string AtsResumePreconditionError(string? parseStatus, string? parsingError = null)
    {
        if (parseStatus is null) return "Upload or select a resume before scoring the application.";
        if (parseStatus == "Parsed") return "";
        // ParsingError already contains the parser's candidate-safe explanation,
        // not its raw exception, resume text, provider response, or stack trace.
        var reason = string.IsNullOrWhiteSpace(parsingError) ? parseStatus switch
        {
            "Disabled" => "Resume parsing is disabled for this job. Enable Resume Parsing and re-upload the resume.",
            "Pending" or "Processing" => "Resume parsing has not completed. Wait for it to finish before running ATS.",
            "Failed" => "Resume parsing failed. Re-upload a readable PDF or DOCX and retry.",
            _ => "Review the resume and required candidate details, then re-upload or save a reviewed intake before running ATS."
        } : parsingError.Trim();
        // Retain the status prefix used by the queue's terminal-failure classifier.
        // Bound the whole message to the existing LastError VARCHAR(1000) column.
        return Truncate($"Resume parsing status is {parseStatus}. {reason}", 1000);
    }

    public async Task<List<EngineJobObservation>> GetAtsRuntimeActivityAsync(CancellationToken cancellationToken)
    {
        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        // Bounded primary-key scan, no candidate details or failure contents.
        return (await db.QueryAsync<EngineJobObservation>(new CommandDefinition(@"SELECT recent.Status,recent.StartedAt,recent.CompletedAt,recent.UpdatedAt
FROM (SELECT Id,Status,StartedAt,CompletedAt,UpdatedAt FROM recruitment_ats_scoring_jobs ORDER BY Id DESC LIMIT 2000) recent
WHERE recent.Status IN ('Queued','Retry','Processing') OR recent.UpdatedAt>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 10 MINUTE)",
            commandTimeout: 3, cancellationToken: cancellationToken))).ToList();
    }

    public async Task<RecruitmentAtsJobStatus?> GetScoreJobAsync(long applicationId, long jobId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        if (await ApplicationByIdAsync(db, applicationId, user) is null) return null;
        return await db.QueryFirstOrDefaultAsync<RecruitmentAtsJobStatus>(
            "SELECT Id,ApplicationId,Status,LastError FROM recruitment_ats_scoring_jobs WHERE Id=@JobId AND ApplicationId=@ApplicationId",
            new { JobId = jobId, ApplicationId = applicationId });
    }

    public async Task<(RecruitmentApplicationScore? Row, string Error)> ScoreApplicationAsync(long applicationId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var jobId = await QueueApplicationScoreAsync(db, applicationId, user, true);
        if (!jobId.HasValue) return (null, "The ATS scoring request could not be queued.");
        await ProcessAtsScoringJobAsync(jobId.Value, CancellationToken.None);
        var job = await WaitForAtsScoringJobAsync(db, jobId.Value, CancellationToken.None);
        if (!string.Equals(job.Status, "Completed", StringComparison.OrdinalIgnoreCase))
            return (null, string.IsNullOrWhiteSpace(job.LastError) ? "ATS scoring is queued for retry." : job.LastError);
        var row = await db.QueryFirstOrDefaultAsync<RecruitmentApplicationScore>("SELECT * FROM recruitment_application_scores WHERE ApplicationId=@ApplicationId AND IsCurrent=TRUE ORDER BY ScoredAt DESC,Id DESC LIMIT 1", new { ApplicationId = applicationId });
        if (row is not null) await HydrateScoresAsync(db, [row]);
        return row is null ? (null, "ATS scoring completed without producing a score.") : (row, "");
    }

    private static async Task<(string Status, string LastError)> WaitForAtsScoringJobAsync(
        MySqlConnection db,
        long jobId,
        CancellationToken cancellationToken)
    {
        for (var attempt = 0; attempt < 260; attempt++)
        {
            var job = await db.QueryFirstOrDefaultAsync<(string Status, string LastError)>(
                "SELECT Status,LastError FROM recruitment_ats_scoring_jobs WHERE Id=@Id",
                new { Id = jobId });
            if (!string.Equals(job.Status, "Queued", StringComparison.OrdinalIgnoreCase)
                && !string.Equals(job.Status, "Retry", StringComparison.OrdinalIgnoreCase)
                && !string.Equals(job.Status, "Processing", StringComparison.OrdinalIgnoreCase))
                return job;
            await Task.Delay(500, cancellationToken);
        }
        return ("Processing", "ATS scoring is still running in the background.");
    }

    public async Task<(RecruitmentApplicationScore? Score, string Warning)> ProcessPublicApplicationResumeAsync(
        long applicationId,
        AuthUser user,
        string ipAddress,
        string userAgent,
        CancellationToken cancellationToken)
    {
        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var parsingColumnsAvailable = await JobPostingParsingColumnsAvailableAsync(db);
        var link = await db.QueryFirstOrDefaultAsync<PublicApplicationResumeRow>($@"SELECT a.Id ApplicationId,a.CandidateId,a.PositionId,a.ClientId,a.ResumeId RequestedResumeId,
r.Id ResumeId,r.AttachmentPublicId,r.ParsingStatus,COALESCE(posting.AutoRunAts,FALSE) AutoRunAts,
{(parsingColumnsAvailable ? "COALESCE(posting.EnableResumeParsing,TRUE)" : "TRUE")} EnableResumeParsing,
{(parsingColumnsAvailable ? "COALESCE(posting.EnableAiParsing,TRUE)" : "TRUE")} EnableAiParsing
 FROM recruitment_candidate_applications a
LEFT JOIN recruitment_job_postings posting ON posting.Id=a.JobPostingId
LEFT JOIN recruitment_candidate_resumes r ON r.Id=a.ResumeId AND r.CandidateId=a.CandidateId
LEFT JOIN entity_attachments attachment ON attachment.public_id=r.AttachmentPublicId
 AND attachment.entity_type='CANDIDATE' AND attachment.entity_id=a.CandidateId
 AND attachment.is_current=TRUE AND attachment.is_deleted=FALSE
WHERE a.Id=@ApplicationId AND (r.Id IS NULL OR attachment.id IS NOT NULL)
LIMIT 1", new { ApplicationId = applicationId });
        if (link is null || !CanAccessClient(user, link.ClientId)) return (null, "The submitted application could not be prepared for ATS review.");
        if (link.RequestedResumeId.HasValue && link.ResumeId <= 0)
            return (null, "The selected resume is not linked to this candidate and needs HR review.");
        if (link.ResumeId <= 0 || !link.AttachmentPublicId.HasValue) return (null, "");

        // The newest resume is the candidate's single stored source document. Parsed
        // history remains in recruitment_candidate_resumes for audit, while superseded
        // file blobs are purged so repeated applications do not grow storage forever.
        await PurgeSupersededResumeFilesAsync(link.CandidateId, link.AttachmentPublicId.Value, user, ipAddress, userAgent, cancellationToken);

        var features = await FeatureSettingsAsync(db, link.ClientId);
        var publicPolicy = ResumeParsingJobPolicy.Resolve(features.EnableResumeParsing, link.EnableResumeParsing, link.EnableAiParsing);
        if (!publicPolicy.ParsingEnabled)
        {
            await db.ExecuteAsync(@"UPDATE recruitment_candidate_resumes SET ParsingStatus='Disabled',ParserName='Disabled',
ParserVersion='',ParsedAt=UTC_TIMESTAMP(),ParsingError='Resume parsing is disabled for this job.'
WHERE Id=@ResumeId AND CandidateId=@CandidateId AND ParsingStatus<>'Parsed'", link);
            return (null, "");
        }

        if (!link.ParsingStatus.Equals("Parsed", StringComparison.OrdinalIgnoreCase))
        {
            var publicId = link.AttachmentPublicId.Value;
            try
            {
                var (attachment, server, accessError) = await attachments.GetForContentAsync(publicId, user, "PUBLIC_RESUME_PARSE", ipAddress, userAgent);
                if (attachment is null || server is null)
                    return (null, string.IsNullOrWhiteSpace(accessError) ? "The uploaded resume could not be opened for parsing." : accessError!);
                await using var handle = await attachmentStorage.OpenReadAsync(server, attachment.StorageKey, cancellationToken);
                var jobContext = ResumeJobContextParts(await ResumeJobContextAsync(db, link.PositionId, link.ClientId));
                var parse = await engineMonitor.ObserveAsync("resume-parser", () => publicPolicy.AiEnabled
                    ? resumeParser.ParseAsync(handle.Stream, attachment.OriginalFileName, attachment.FileSizeBytes,
                        link.ClientId, jobContext, cancellationToken)
                    : resumeParser.ParseLocalAsync(handle.Stream, attachment.OriginalFileName, attachment.FileSizeBytes, link.ClientId, cancellationToken),
                    parse => !parse.Status.Equals("Failed", StringComparison.OrdinalIgnoreCase),
                    new EngineActivityContext("Parse saved candidate resume", CandidateId: link.CandidateId, PositionId: link.PositionId, ClientId: link.ClientId));
                var candidate = await CandidateByIdAsync(db, link.CandidateId);
                if (candidate is null) return (null, "The candidate profile could not be prepared for ATS review.");

                await using var transaction = await db.BeginTransactionAsync(cancellationToken);
                await db.ExecuteAsync(@"UPDATE recruitment_candidate_resumes SET ParsingStatus=@Status,ParsedText=@Text,
ParsedJson=JSON_OBJECT(),ParserName=@ParserName,ParserVersion=@ParserVersion,ParsedAt=UTC_TIMESTAMP(),ParsingError=@Error
WHERE Id=@ResumeId AND CandidateId=@CandidateId", new { parse.Status, parse.Text, ParserName = parse.ParserName, parse.ParserVersion, parse.Error, link.ResumeId, link.CandidateId }, transaction);
                await db.ExecuteAsync(@"INSERT INTO recruitment_resume_parser_runs
(ResumeId,ParserName,ParserVersion,ParseStatus,ExtractedCharacterCount,ExtractedLineCount,ErrorMessage,StartedAt,CompletedAt)
VALUES (@ResumeId,@ParserName,@ParserVersion,@Status,@CharacterCount,@LineCount,@Error,UTC_TIMESTAMP(),UTC_TIMESTAMP())", new { link.ResumeId, ParserName = parse.ParserName, parse.ParserVersion, parse.Status, CharacterCount = parse.Facts.CharacterCount, LineCount = parse.Facts.LineCount, parse.Error }, transaction);
                await db.ExecuteAsync(@"INSERT INTO recruitment_resume_parse_facts
(ResumeId,ExtractedEmail,ExtractedPhone,CharacterCount,LineCount,LanguageCode,SummaryText,TotalExperienceMonths)
VALUES (@ResumeId,@Email,@Phone,@CharacterCount,@LineCount,@LanguageCode,@SummaryText,@TotalExperienceMonths)
ON DUPLICATE KEY UPDATE ExtractedEmail=VALUES(ExtractedEmail),ExtractedPhone=VALUES(ExtractedPhone),
CharacterCount=VALUES(CharacterCount),LineCount=VALUES(LineCount),LanguageCode=VALUES(LanguageCode),
SummaryText=VALUES(SummaryText),TotalExperienceMonths=VALUES(TotalExperienceMonths),UpdatedAt=UTC_TIMESTAMP()", new { link.ResumeId, Email = parse.Facts.Email, Phone = parse.Facts.Phone, CharacterCount = parse.Facts.CharacterCount, LineCount = parse.Facts.LineCount, parse.Facts.LanguageCode, parse.Facts.SummaryText, parse.Facts.TotalExperienceMonths }, transaction);
                await db.ExecuteAsync("DELETE FROM recruitment_resume_sections WHERE ResumeId=@ResumeId;DELETE FROM recruitment_resume_skills WHERE ResumeId=@ResumeId;", new { link.ResumeId }, transaction);
                await InsertResumeSectionsAsync(db, transaction, link.ResumeId, parse.Sections);
                if (parse.Status == "Parsed")
                {
                    await db.ExecuteAsync("DELETE FROM recruitment_candidate_skills WHERE CandidateId=@CandidateId AND Source='Resume'", new { link.CandidateId }, transaction);
                    await ExtractCandidateSkillsAsync(db, candidate, link.ResumeId, parse.Text, transaction, parse.Facts.Skills);
                    await ApplyParsedContactAsync(db, candidate, parse.Facts, transaction);
                    await ApplyParsedProfileSectionsAsync(db, candidate.Id, parse.Facts, transaction);
                }
                await transaction.CommitAsync(cancellationToken);
                await WriteActivityAsync(db, link.ClientId, link.CandidateId, candidate.EmployeeId, "RECRUITMENT", "PUBLIC_RESUME_PARSED",
                    "Public application resume processed", $"{attachment.OriginalFileName} / {parse.Status}", "CandidateResume", link.ResumeId.ToString(CultureInfo.InvariantCulture), user);
                if (parse.Status != "Parsed")
                    return (null, "The application was submitted, but the resume needs manual review before ATS scoring.");
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception exception)
            {
                logger.LogError(exception, "Public resume processing failed for application {ApplicationId}, resume {ResumeId}.", applicationId, link.ResumeId);
                await db.ExecuteAsync(@"UPDATE recruitment_candidate_resumes SET ParsingStatus='Failed',ParserName='BuiltIn',
ParserVersion='2.0',ParsedAt=UTC_TIMESTAMP(),ParsingError='The stored resume could not be opened or parsed.'
WHERE Id=@ResumeId AND CandidateId=@CandidateId", link);
                await db.ExecuteAsync(@"INSERT INTO recruitment_resume_parser_runs
(ResumeId,ParserName,ParserVersion,ParseStatus,ExtractedCharacterCount,ExtractedLineCount,ErrorMessage,StartedAt,CompletedAt)
VALUES (@ResumeId,'BuiltIn','2.0','Failed',0,0,'The stored resume could not be opened or parsed.',UTC_TIMESTAMP(),UTC_TIMESTAMP())", link);
                return (null, "The application was submitted, but resume parsing needs HR review.");
            }
        }

        if (!features.EnableAtsScoring || !link.AutoRunAts) return (null, "");
        var jobId = await QueueApplicationScoreAsync(db, applicationId, user, true);
        if (!jobId.HasValue) return (null, "The application was submitted, but ATS scoring could not be queued.");
        return (null, "");
    }

    public async Task<(bool Processed, long? ApplicationId, string Warning)> ProcessNextPendingPublicResumeAsync(
        CancellationToken cancellationToken)
    {
        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var lockAcquired = await db.ExecuteScalarAsync<int>(
            "SELECT GET_LOCK('recruitment_public_resume_worker',0)");
        if (lockAcquired != 1) return (false, null, "");

        try
        {
            var applicationId = await db.ExecuteScalarAsync<long?>(@"SELECT applicationRow.Id
FROM recruitment_candidate_applications applicationRow
JOIN recruitment_candidate_resumes resume ON resume.Id=applicationRow.ResumeId
JOIN entity_attachments attachment ON attachment.public_id=resume.AttachmentPublicId
 AND attachment.entity_type='CANDIDATE' AND attachment.entity_id=applicationRow.CandidateId
 AND attachment.is_current=TRUE AND attachment.is_deleted=FALSE
LEFT JOIN recruitment_job_postings posting ON posting.Id=COALESCE(applicationRow.JobPostingId,
 CASE WHEN applicationRow.SourceType='Public Job' THEN applicationRow.SourceReferenceId END)
WHERE applicationRow.SourceType='Public Job' AND (
 (resume.ParsingStatus='Pending' OR (resume.ParsingStatus='Failed'
   AND resume.ParsedAt<=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 1 MINUTE)
   AND (SELECT COUNT(*) FROM recruitment_resume_parser_runs failedRun
        WHERE failedRun.ResumeId=resume.Id AND failedRun.ParseStatus='Failed')<3))
 OR (resume.ParsingStatus='Parsed' AND COALESCE(posting.AutoRunAts,FALSE)=TRUE
  AND NOT EXISTS (SELECT 1 FROM recruitment_application_scores score
   WHERE score.ApplicationId=applicationRow.Id AND score.IsCurrent=TRUE)
  AND NOT EXISTS (SELECT 1 FROM recruitment_ats_scoring_jobs scoringJob
   WHERE scoringJob.ApplicationId=applicationRow.Id))
)
ORDER BY (resume.ParsingStatus='Pending') DESC,(resume.ParsingStatus='Failed') DESC,applicationRow.AppliedAt,applicationRow.Id
LIMIT 1");
            if (!applicationId.HasValue) return (false, null, "");

            var systemUser = new AuthUser
            {
                Id = 0,
                ClientId = null,
                IsActive = true,
                DisplayName = "Public recruitment resume worker",
                Permissions = ["recruitment.manage"]
            };
            var (_, warning) = await ProcessPublicApplicationResumeAsync(
                applicationId.Value, systemUser, "background-worker", "Recruitment resume worker", cancellationToken);
            return (true, applicationId, warning);
        }
        finally
        {
            await db.ExecuteAsync("SELECT RELEASE_LOCK('recruitment_public_resume_worker')");
        }
    }

    public async Task<ResumeParseResult> ParseResumeDraftAsync(
        IFormFile file,
        int clientId,
        long positionId,
        bool enableAiParsing,
        CancellationToken cancellationToken)
    {
        // Public form file routes do not identify whether the field is a resume.
        // Observe only this actual parsing branch, never unrelated attachments.
        return await engineMonitor.ObserveAsync("resume-parser", async () =>
        {
            var local = await resumeParser.ParseLocalAsync(file, clientId, cancellationToken);
            if (!ResumeParsingJobPolicy.Resolve(true, true, enableAiParsing).AiEnabled) return local;
            await using var db = Db();
            await db.OpenAsync(cancellationToken);
            var jobContext = ResumeJobContextParts(await ResumeJobContextAsync(db, positionId, clientId));
            return await resumeParser.ParseForJobAsync(file, clientId, true, enableAiParsing, jobContext, cancellationToken, local);
        }, parse => !parse.Status.Equals("Failed", StringComparison.OrdinalIgnoreCase),
            new EngineActivityContext("Parse resume draft", "Position", positionId.ToString(CultureInfo.InvariantCulture), PositionId: positionId, ClientId: clientId));
    }

    public async Task<(RecruitmentApplicationScore? Row, string Error)> OverrideScoreAsync(long scoreId, OverrideApplicationScoreRequest request, AuthUser user)
    {
        if (request.Score is < 0 or > 100) return (null, "Override score must be between 0 and 100.");
        if (string.IsNullOrWhiteSpace(request.Reason)) return (null, "Override reason is required.");
        await using var db = Db();
        await db.OpenAsync();
        var row = await db.QueryFirstOrDefaultAsync<(long ApplicationId, int ClientId, long CandidateId, string PositionTitle, long? ScoringProfileId, bool IsCurrent, string CurrentStage)>(@"SELECT s.ApplicationId,a.ClientId,a.CandidateId,p.PositionTitle,s.ScoringProfileId,s.IsCurrent,a.CurrentStage FROM recruitment_application_scores s JOIN recruitment_candidate_applications a ON a.Id=s.ApplicationId JOIN recruitment_open_positions p ON p.Id=a.PositionId WHERE s.Id=@Id", new { Id = scoreId });
        if (row.ApplicationId <= 0 || !CanAccessClient(user, row.ClientId)) return (null, "Score was not found.");
        if (!row.IsCurrent) return (null, "Only the current ATS score can be overridden.");
        if ((row.CurrentStage is "Rejected" or "Withdrawn" or "Joined") || row.CurrentStage.StartsWith("Offer", StringComparison.OrdinalIgnoreCase)) return (null, $"ATS score cannot be overridden after the application reaches {row.CurrentStage} stage.");
        var features = await FeatureSettingsAsync(db, row.ClientId);
        if (!features.AllowManualScoreOverride) return (null, "Manual ATS score override is disabled in Recruitment Administration.");
        var allow = row.ScoringProfileId is null || await db.ExecuteScalarAsync<bool>("SELECT AllowManualOverride FROM recruitment_ats_scoring_profiles WHERE Id=@Id", new { Id = row.ScoringProfileId });
        if (!allow) return (null, "Manual score override is disabled for this scoring profile.");
        await db.ExecuteAsync("UPDATE recruitment_application_scores SET OverrideScore=@Score,OverrideReason=@Reason,OverriddenByUserId=@UserId,OverriddenAt=UTC_TIMESTAMP() WHERE Id=@Id", new { Id = scoreId, request.Score, Reason = request.Reason.Trim(), UserId = user.Id });
        await WriteRecruitmentAuditAsync(db, "RecruitmentApplicationScore", scoreId, "Manual Override", user.Id, request);
        await WriteActivityAsync(db, row.ClientId, row.CandidateId, null, "RECRUITMENT", "ATS_SCORE_OVERRIDDEN", "ATS score manually overridden", $"{row.PositionTitle}: {request.Score:0.##}/100 / {request.Reason.Trim()}", "RecruitmentApplicationScore", scoreId.ToString(CultureInfo.InvariantCulture), user);
        var result = await db.QueryFirstAsync<RecruitmentApplicationScore>("SELECT * FROM recruitment_application_scores WHERE Id=@Id", new { Id = scoreId });
        await HydrateScoresAsync(db, [result]);
        return (result, "");
    }

    public async Task<IEnumerable<RecruitmentInterview>> GetInterviewsAsync(AuthUser user, long? applicationId = null)
    {
        await using var db = Db();
        await db.OpenAsync();
        return await InterviewRowsAsync(db, user, applicationId, null, IsPanelScoped(user) ? user.Id : null);
    }

    public async Task<(RecruitmentInterviewInvitation? Row, string Error)> GetInterviewInvitationAsync(long interviewId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var row = await db.QueryFirstOrDefaultAsync<RecruitmentInterviewInvitation>(@"SELECT i.Id InterviewId,COALESCE(a.ClientId,i.DirectClientId) ClientId,
COALESCE(NULLIF(TRIM(CONCAT(COALESCE(c.FirstName,''),' ',COALESCE(c.LastName,''))),''),NULLIF(i.DirectName,''),i.DirectEmail) CandidateName,COALESCE(c.Email,i.DirectEmail) CandidateEmail,
COALESCE(p.PositionTitle,'Interview') PositionTitle,i.RoundCode,i.InterviewType,i.ScheduledStart,i.ScheduledEnd,COALESCE(i.TimeZoneId,'Asia/Kolkata') TimeZoneId,
i.Mode,COALESCE(i.LocationOrLink,'') LocationOrLink,i.Status
FROM recruitment_interviews i
LEFT JOIN recruitment_candidate_applications a ON a.Id=i.ApplicationId
LEFT JOIN recruitment_candidates c ON c.Id=a.CandidateId
LEFT JOIN recruitment_open_positions p ON p.Id=a.PositionId
WHERE i.Id=@InterviewId AND (@ClientId IS NULL OR COALESCE(a.ClientId,i.DirectClientId)=@ClientId)", new { InterviewId = interviewId, user.ClientId });
        if (row is null) return (null, "Interview was not found in your permitted client scope.");
        if (row.Status is not ("Scheduled" or "Rescheduled"))
            return (null, $"An invite cannot be sent for an interview marked {row.Status}.");
        row.PanelEmails = (await db.QueryAsync<string>(@"SELECT DISTINCT u.Email
FROM recruitment_interview_panel_members pm
JOIN authusers u ON u.Id=pm.PanelUserId
WHERE pm.InterviewId=@InterviewId AND u.IsActive=TRUE AND COALESCE(u.Email,'')<>''
ORDER BY u.Email", new { InterviewId = interviewId })).ToList();
        return (row, "");
    }

    public async Task<(bool Ok, string Error)> DeleteInterviewAsync(long id, AuthUser user, string ipAddress, string userAgent)
    {
        await using var db = Db();
        await db.OpenAsync();
        var row = await db.QueryFirstOrDefaultAsync<(long Id, long ApplicationId, int ClientId, long CandidateId, string CurrentStage)>(@"SELECT i.Id,i.ApplicationId,COALESCE(a.ClientId,i.DirectClientId),COALESCE(a.CandidateId,0),COALESCE(a.CurrentStage,'')
FROM recruitment_interviews i LEFT JOIN recruitment_candidate_applications a ON a.Id=i.ApplicationId
WHERE i.Id=@Id AND (@ClientId IS NULL OR COALESCE(a.ClientId,i.DirectClientId)=@ClientId)", new { Id = id, user.ClientId });
        if (row.Id <= 0) return (false, "Interview was not found in your permitted client scope.");
        if (await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM recruitment_process_documents WHERE InterviewId=@id AND (Status='Signed' OR WorkflowInstanceId IS NOT NULL))", new { id }))
            return (false, "Retain this interview because it has a signed MoM or an approval record.");
        if (row.CurrentStage.Equals("Joined", StringComparison.OrdinalIgnoreCase))
            return (false, "An interview belonging to an employee-converted application must be retained for audit.");

        var attachmentIds = (await db.QueryAsync<string>(@"SELECT CAST(AttachmentPublicId AS CHAR) FROM recruitment_process_documents
WHERE InterviewId=@Id AND AttachmentPublicId IS NOT NULL", new { Id = id })).ToList();
        foreach (var value in attachmentIds)
        {
            if (!Guid.TryParse(value, out var publicId)) continue;
            var (deleted, error) = await attachments.DeleteAsync(publicId, user, ipAddress, userAgent);
            if (!deleted) return (false, error ?? "An interview document could not be safely deleted.");
        }

        await using var transaction = await db.BeginTransactionAsync();
        await db.ExecuteAsync(@"DELETE signatureRow FROM recruitment_process_document_signatures signatureRow
JOIN recruitment_process_documents documentRow ON documentRow.Id=signatureRow.ProcessDocumentId
WHERE documentRow.InterviewId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_process_documents WHERE InterviewId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync(@"DELETE scoreRow FROM recruitment_interview_feedback_competency_scores scoreRow
JOIN recruitment_interview_feedback feedbackRow ON feedbackRow.Id=scoreRow.InterviewFeedbackId WHERE feedbackRow.InterviewId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_interview_feedback WHERE InterviewId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_interview_panel_members WHERE InterviewId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_interviews WHERE Id=@Id", new { Id = id }, transaction);
        await transaction.CommitAsync();
        await WriteRecruitmentAuditAsync(db, "RecruitmentInterview", id, "Admin Delete", user.Id, new { row.ApplicationId, row.ClientId });
        return (true, "");
    }

    public async Task<(RecruitmentInterviewSchedulingContext? Row, string Error)> GetInterviewSchedulingContextAsync(long applicationId, AuthUser user, bool standalone = false)
    {
        await using var db = Db();
        await db.OpenAsync();
        var application = await ApplicationByIdAsync(db, applicationId, user);
        if (application is null) return (null, "Application was not found.");
        var eligibilityError = RecruitmentEligibility.InterviewSchedulingBlockReason(application);
        if (eligibilityError.Length > 0) return (null, eligibilityError);
        if (standalone)
        {
            if (IsPanelScoped(user)) return (null, "Scheduling permission is required.");
            return (new RecruitmentInterviewSchedulingContext { ApplicationId = applicationId, FeedbackRequired = true }, "");
        }
        var pipeline = await InterviewPipelineContextAsync(db, applicationId, null);
        if (pipeline is { HasPipelineInstance: true } && !string.Equals(pipeline.StageType, "Interview", StringComparison.OrdinalIgnoreCase))
            return (null, $"Interview scheduling is available when the application reaches an Interview pipeline stage. Current stage: {pipeline.PipelineStageName}.");

        var context = new RecruitmentInterviewSchedulingContext { ApplicationId = applicationId };
        if (pipeline is { HasPipelineInstance: true })
        {
            context.IsPipelineManaged = true;
            context.SettingsMissing = pipeline.RoundConfigurationId is null;
            context.PipelineStageInstanceId = pipeline.PipelineStageInstanceId;
            context.RoundConfigurationId = pipeline.RoundConfigurationId;
            context.PipelineStageName = pipeline.PipelineStageName;
            context.RoundCode = pipeline.PipelineStageName;
            context.InterviewType = pipeline.InterviewType;
            context.DefaultDurationMinutes = Math.Max(1, pipeline.DefaultDurationMinutes);
            context.MinimumPanelCount = Math.Max(1, pipeline.MinimumPanelCount);
            context.MinimumPassingScore = pipeline.MinimumPassingScore;
            context.ScoreInputMode = pipeline.ScoreInputMode;
            context.PanelAggregationMethod = pipeline.PanelAggregationMethod;
            context.FeedbackRequired = pipeline.FeedbackRequired;
            context.CalendarEnabled = pipeline.CalendarEnabled;
            context.AllowReschedule = pipeline.AllowReschedule;
            context.NextAttemptNumber = await db.ExecuteScalarAsync<int>("SELECT COALESCE(MAX(AttemptNumber),0)+1 FROM recruitment_interviews WHERE ApplicationId=@ApplicationId AND RoundConfigurationId=@RoundConfigurationId", new { ApplicationId = applicationId, RoundConfigurationId = pipeline.RoundConfigurationId });
            context.Competencies = pipeline.RoundConfigurationId.HasValue ? (await InterviewCompetenciesAsync(db, pipeline.RoundConfigurationId.Value)).Select(ToStageCompetency).ToList() : [];
            context.DefaultPanelUserIds = (await db.QueryAsync<int>(@"SELECT PanelUserId FROM recruitment_stage_default_panel_members
WHERE PipelineStageId=@PipelineStageId ORDER BY DisplayOrder,Id", new { pipeline.PipelineStageId })).ToList();
            var scope = await RoundScopeAsync(db, applicationId, pipeline.PipelineStageId);
            var rounds = scope is null ? null : await ReadRoundsAsync(db, scope);
            if (rounds is not null)
            {
                var states = RecruitmentInterviewRounds.States(rounds.Rounds, await RoundAttemptsAsync(db, scope!));
                context.RoundPlan = new RecruitmentInterviewRoundPlan { ApplicationId=applicationId,PositionId=scope!.PositionId,StageName=scope.StageName,
                    Revision=rounds.Revision,IsConfigured=true,CanConfigure=true,Rounds=states };
                var next = states.FirstOrDefault(r => r.CanSchedule);
                context.RoundCode = next?.Name ?? "";
                context.InterviewType = next?.InterviewType ?? pipeline.InterviewType;
                context.NextAttemptNumber = next is null ? 1 : await db.ExecuteScalarAsync<int>(@"SELECT COALESCE(MAX(AttemptNumber),0)+1 FROM recruitment_interviews
WHERE ApplicationId=@ApplicationId AND PipelineStageInstanceId=@StageInstanceId AND RoundCode=@RoundCode",
                    new { ApplicationId=applicationId,StageInstanceId=pipeline.PipelineStageInstanceId,RoundCode=next.Name });
            }
        }
        return (context, "");
    }

    public async Task<(RecruitmentInterview? Row, string Error)> SaveInterviewAsync(SaveRecruitmentInterview request, AuthUser user)
    {
        request.PanelUserIds ??= [];
        request.RoundCode = (request.RoundCode ?? "").Trim();
        request.InterviewType = (request.InterviewType ?? "").Trim();
        request.Mode = (request.Mode ?? "").Trim();
        request.LocationOrLink = (request.LocationOrLink ?? "").Trim();
        request.Status = (request.Status ?? "").Trim();
        request.Result = (request.Result ?? "").Trim();
        request.OverallFeedback = (request.OverallFeedback ?? "").Trim();
        request.TimeZoneId = (request.TimeZoneId ?? "").Trim();
        if (request.ApplicationId <= 0 && !request.IsStandalone) return (null, "Application is required.");
        if (request.ScheduledEnd <= request.ScheduledStart) return (null, "Interview end time must be after start time.");
        if (!InterviewStatuses.Contains(request.Status, StringComparer.OrdinalIgnoreCase)) return (null, "Select a valid interview status.");
        if (!InterviewResults.Contains(request.Result, StringComparer.OrdinalIgnoreCase)) return (null, "Select a valid interview result.");
        request.Status = InterviewStatuses.First(value => value.Equals(request.Status, StringComparison.OrdinalIgnoreCase));
        request.Result = InterviewResults.First(value => value.Equals(request.Result, StringComparison.OrdinalIgnoreCase));
        if (request.Status == "Completed" && request.Result == "Pending") return (null, "Select the final interview result before marking the interview completed.");
        if (request.Id <= 0 && request.Status == "Completed") return (null, "Save the interview schedule before completing it.");
        await using var db = Db();
        await db.OpenAsync();
        var application = request.ApplicationId > 0 ? await ApplicationByIdAsync(db, request.ApplicationId, user) : new RecruitmentCandidateApplication { ClientId = user.ClientId ?? request.DirectClientId };
        if (application is null) return (null, "Application was not found.");
        var applicationStage = application.CurrentStage ?? "";
        if (request.Id <= 0 && request.ApplicationId > 0)
        {
            var eligibilityError = RecruitmentEligibility.InterviewSchedulingBlockReason(application);
            if (eligibilityError.Length > 0) return (null, eligibilityError);
        }
        await using var roundLease = await RecruitmentInterviewRounds.LockAsync(db, application.ClientId, application.PositionId);
        var existingDecision = request.Id > 0
            ? (await InterviewRowsAsync(db, user, request.ApplicationId, null, IsPanelScoped(user) ? user.Id : null)).FirstOrDefault(row => row.Id == request.Id) : null;
        if (request.Id > 0 && existingDecision is null) return (null, "Interview was not found.");
        if (existingDecision is not null) { request.IsStandalone = existingDecision.IsStandalone; request.DirectEmail = existingDecision.DirectEmail; request.DirectName = existingDecision.DirectName; request.DirectClientId = existingDecision.DirectClientId; }
        if (request.ApplicationId == 0) {
            if (!System.Net.Mail.MailAddress.TryCreate(request.DirectEmail?.Trim(), out var address) || address.Address != request.DirectEmail?.Trim()) return (null, "Enter a valid candidate email.");
            request.DirectEmail = address.Address;
            request.DirectClientId = user.ClientId ?? request.DirectClientId;
            application.ClientId = request.DirectClientId;
        }
        if (request.Id <= 0 && request.DecisionApproverUserId is not > 0) return (null, "Select the final decision approver.");
        if (request.Id <= 0 && IsPanelScoped(user)) return (null, "Scheduling permission is required.");
        if (existingDecision?.Status == "Completed") return (null, "Completed interview decisions are read-only. Schedule another configured round if needed.");
        if (IsPanelScoped(user))
        {
            if (existingDecision is null || existingDecision.DecisionApproverUserId != user.Id
                || request.Status != "Completed" || request.Result is not ("Selected" or "Rejected" or "On Hold")
                || request.DecisionApproverUserId != existingDecision.DecisionApproverUserId
                || request.RoundCode != existingDecision.RoundCode || request.InterviewType != existingDecision.InterviewType
                || request.ScheduledStart != existingDecision.ScheduledStart || request.ScheduledEnd != existingDecision.ScheduledEnd
                || request.Mode != existingDecision.Mode || request.LocationOrLink != existingDecision.LocationOrLink
                || request.TimeZoneId != existingDecision.TimeZoneId
                || !request.PanelUserIds.Order().SequenceEqual(existingDecision.PanelUserIds.Order()))
                return (null, "Only the assigned decision approver may record a final result; schedule and panel changes require scheduling permission.");
        }
        if (request.Status == "Completed" || (request.Result is "Selected" or "Rejected" or "On Hold" && request.Result != existingDecision?.Result))
        {
            if (existingDecision is null || !CanRecordInterviewDecision(user, existingDecision.DecisionApproverUserId))
                return (null, "Only the configured decision approver or global super admin can record this interview decision.");
            if (request.DecisionApproverUserId != existingDecision.DecisionApproverUserId)
                return (null, "Save the decision approver separately before recording the decision.");
            if (!existingDecision.CanRecordDecision)
                return (null, "Collect the required panel feedback on an active interview before recording the final decision.");
        }
        if (request.Result is "Selected" or "Rejected" && request.Status != "Completed")
            return (null, "Final selection or rejection requires completed panel feedback and a completed interview.");
        if (request.DecisionApproverUserId is > 0)
        {
            var validApprover = await db.ExecuteScalarAsync<bool>(@"SELECT COUNT(*)>0 FROM authusers u
WHERE u.Id=@Id AND u.IsActive=TRUE AND (u.ClientId=@ClientId OR u.ClientId IS NULL)
AND EXISTS(SELECT 1 FROM authuserroles ur JOIN authrolepermissions rp ON rp.RoleId=ur.RoleId
JOIN authpermissions permission ON permission.Id=rp.PermissionId
WHERE ur.UserId=u.Id AND permission.Code IN ('recruitment.interview.panel','recruitment.interview.schedule','recruitment.manage','settings.manage'))",
                new { Id = request.DecisionApproverUserId, application.ClientId });
            if (!validApprover) return (null, "Choose an active decision approver in this client/central administration with interview access.");
        }
        if (request.Id <= 0 && ((applicationStage is "Rejected" or "Withdrawn" or "Joined") || applicationStage.StartsWith("Offer", StringComparison.OrdinalIgnoreCase))) return (null, $"An interview cannot be scheduled for an application in {applicationStage} stage.");
        var plannedScope = request.ApplicationId > 0 ? await RoundScopeAsync(db,request.ApplicationId) : null;
        var plannedRounds = plannedScope is null ? null : await ReadRoundsAsync(db,plannedScope);
        if (request.IsStandalone && plannedRounds is not null && request.Id <= 0)
            return (null,"This job has configured interview rounds. Use Schedule Interviews so the round result stays linked to its pipeline.");
        var pipeline = request.IsStandalone && existingDecision?.PipelineStageInstanceId is null ? null : await InterviewPipelineContextAsync(db, request.ApplicationId, request.Id > 0 ? request.Id : null);
        if (pipeline is { HasPipelineInstance: true } && !string.Equals(pipeline.StageType, "Interview", StringComparison.OrdinalIgnoreCase))
            return (null, $"Interview scheduling is available when the application reaches an Interview pipeline stage. Current stage: {pipeline.PipelineStageName}.");
        if (pipeline is { HasPipelineInstance: true, RoundConfigurationId: null } && (string.IsNullOrWhiteSpace(request.RoundCode) || string.IsNullOrWhiteSpace(request.InterviewType)))
            return (null, "Enter the round name and interview type for this candidate.");
        var isPipelineManaged = pipeline is { HasPipelineInstance: true };
        if (isPipelineManaged)
        {
            var scope = await RoundScopeAsync(db,request.ApplicationId,pipeline!.PipelineStageId);
            var rounds = scope is null ? null : await ReadRoundsAsync(db,scope);
            if (rounds is not null)
            {
                var definition = rounds.Rounds.FirstOrDefault(r => r.Name.Equals(request.RoundCode,StringComparison.OrdinalIgnoreCase));
                if (definition is null) return (null,"Select the next configured interview round for this job.");
                if (existingDecision is not null && existingDecision.RoundCode != definition.Name)
                    return (null,"An existing interview cannot be moved to another round.");
                if (request.Id <= 0 && !RecruitmentInterviewRounds.States(rounds.Rounds,await RoundAttemptsAsync(db,scope!)).Any(r => r.Name==definition.Name && r.CanSchedule))
                    return (null,"Complete the previous round and resolve any active schedule before scheduling this round.");
                request.RoundCode=definition.Name;request.InterviewType=definition.InterviewType;
            }
            else if (pipeline.RoundConfigurationId.HasValue)
            {
                request.RoundCode = pipeline.PipelineStageName;
                request.InterviewType = pipeline.InterviewType;
            }
            request.TimeZoneId = string.IsNullOrWhiteSpace(request.TimeZoneId) ? "Asia/Kolkata" : request.TimeZoneId.Trim();
            var durationMinutes = (request.ScheduledEnd - request.ScheduledStart).TotalMinutes;
            if (durationMinutes < pipeline.DefaultDurationMinutes)
                return (null, $"This round requires at least {pipeline.DefaultDurationMinutes} minutes.");
        }
        else if (string.IsNullOrWhiteSpace(request.RoundCode)) return (null, "Interview round is required.");
        var panelUserIds = request.PanelUserIds.Where(value => value > 0).Distinct().ToArray();
        if (!isPipelineManaged && panelUserIds.Length == 0) return (null, "Select at least one panel member.");
        if (isPipelineManaged && request.Id <= 0 && panelUserIds.Length == 0)
            panelUserIds = (await db.QueryAsync<int>(@"SELECT PanelUserId FROM recruitment_stage_default_panel_members
WHERE PipelineStageId=@PipelineStageId ORDER BY DisplayOrder,Id", new { pipeline!.PipelineStageId })).Distinct().ToArray();
        if (isPipelineManaged && panelUserIds.Length < pipeline!.MinimumPanelCount)
            return (null, $"This round requires at least {pipeline.MinimumPanelCount} panel member(s).");
        if (panelUserIds.Length > 0)
        {
            var validPanelUsers = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM authusers u WHERE u.Id IN @Ids AND (u.ClientId=@ClientId OR u.ClientId IS NULL) AND (u.IsActive=TRUE OR (@InterviewId>0 AND EXISTS (SELECT 1 FROM recruitment_interview_panel_members pm WHERE pm.InterviewId=@InterviewId AND pm.PanelUserId=u.Id)))", new { Ids = panelUserIds, application.ClientId, InterviewId = request.Id });
            if (validPanelUsers != panelUserIds.Length) return (null, "One or more panel members are inactive or outside the application's client.");
            var conflict = await db.QueryFirstOrDefaultAsync<InterviewScheduleConflictRow>(@"SELECT i.Id,i.RoundCode,i.ScheduledStart,i.ScheduledEnd,COALESCE(u.DisplayName,u.Email,'Panel member') PanelUserName
FROM recruitment_interviews i JOIN recruitment_interview_panel_members pm ON pm.InterviewId=i.Id JOIN authusers u ON u.Id=pm.PanelUserId
WHERE pm.PanelUserId IN @PanelUserIds AND i.Id<>@InterviewId AND i.Status IN ('Scheduled','Rescheduled')
AND i.ScheduledStart<@ScheduledEnd AND i.ScheduledEnd>@ScheduledStart ORDER BY i.ScheduledStart LIMIT 1", new { PanelUserIds = panelUserIds, InterviewId = request.Id, request.ScheduledStart, request.ScheduledEnd });
            if (conflict is not null) return (null, $"{conflict.PanelUserName} is already assigned to {conflict.RoundCode} from {conflict.ScheduledStart:g} to {conflict.ScheduledEnd:g}.");
        }
        long id;
        if (request.Id <= 0)
        {
            var attempt = isPipelineManaged ? await db.ExecuteScalarAsync<int>("SELECT COALESCE(MAX(AttemptNumber),0)+1 FROM recruitment_interviews WHERE ApplicationId=@ApplicationId AND PipelineStageInstanceId=@StageId AND RoundConfigurationId <=> @RoundConfigurationId AND RoundCode=@RoundCode", new { ApplicationId = request.ApplicationId, StageId=pipeline!.PipelineStageInstanceId,RoundConfigurationId = pipeline.RoundConfigurationId,request.RoundCode }) : 1;
            id = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_interviews (DirectEmail,DirectName,DirectClientId,IsStandalone,DecisionApproverUserId,ApplicationId,RoundCode,InterviewType,ScheduledStart,ScheduledEnd,Mode,LocationOrLink,Status,Result,OverallFeedback,OverallScore,CreatedByUserId,PipelineStageInstanceId,RoundConfigurationId,TimeZoneId,AttemptNumber,RescheduleCount) VALUES (@DirectEmail,@DirectName,@DirectClientId,@IsStandalone,@DecisionApproverUserId,@ApplicationId,@RoundCode,@InterviewType,@ScheduledStart,@ScheduledEnd,@Mode,@LocationOrLink,@Status,@Result,@OverallFeedback,0,@UserId,@PipelineStageInstanceId,@RoundConfigurationId,@TimeZoneId,@AttemptNumber,0);SELECT LAST_INSERT_ID();", new { request.DirectEmail, request.DirectName, request.DirectClientId, request.IsStandalone, request.DecisionApproverUserId, request.ApplicationId, request.RoundCode, request.InterviewType, request.ScheduledStart, request.ScheduledEnd, request.Mode, request.LocationOrLink, request.Status, request.Result, request.OverallFeedback, UserId = user.Id, PipelineStageInstanceId = pipeline?.PipelineStageInstanceId, RoundConfigurationId = pipeline?.RoundConfigurationId, TimeZoneId = string.IsNullOrWhiteSpace(request.TimeZoneId) ? "Asia/Kolkata" : request.TimeZoneId, AttemptNumber = attempt });
        }
        else
        {
            var existing = await db.QueryFirstOrDefaultAsync<ExistingInterviewRow>(@"SELECT i.ApplicationId,i.Status,i.ScheduledStart,i.ScheduledEnd,i.RescheduleCount,i.PipelineStageInstanceId,i.RoundConfigurationId,i.TimeZoneId,i.AttemptNumber FROM recruitment_interviews i LEFT JOIN recruitment_candidate_applications a ON a.Id=i.ApplicationId WHERE i.Id=@Id AND (@ClientId IS NULL OR COALESCE(a.ClientId,i.DirectClientId)=@ClientId)", new { request.Id, ClientId = user.ClientId });
            if (existing is null) return (null, "Interview was not found.");
            if (existing.ApplicationId != request.ApplicationId) return (null, "An interview cannot be moved to another application.");
            var scheduleChanged = existing.ScheduledStart != request.ScheduledStart || existing.ScheduledEnd != request.ScheduledEnd;
            if (isPipelineManaged && scheduleChanged && !pipeline!.AllowReschedule) return (null, "Rescheduling is disabled for this interview round.");
            var feedbackPanelUserIds = (await db.QueryAsync<int>("SELECT PanelUserId FROM recruitment_interview_feedback WHERE InterviewId=@Id", new { request.Id })).ToArray();
            if (feedbackPanelUserIds.Except(panelUserIds).Any()) return (null, "A panel member with submitted feedback cannot be removed from the interview.");
            var feedbackMustBeComplete = !isPipelineManaged || pipeline!.FeedbackRequired;
            if (request.Status == "Completed" && feedbackMustBeComplete && panelUserIds.Except(feedbackPanelUserIds).Any()) return (null, "Collect feedback from every assigned panel member before completing the interview.");
            if (request.Status == "Completed" && isPipelineManaged && pipeline!.FeedbackRequired)
            {
                var competencyCount = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_interview_stage_competencies WHERE InterviewStageConfigurationId=@Id", new { Id = pipeline.RoundConfigurationId });
                if (competencyCount > 0)
                {
                    var completeFeedback = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_interview_feedback f WHERE f.InterviewId=@InterviewId AND (SELECT COUNT(*) FROM recruitment_interview_feedback_competency_scores s WHERE s.InterviewFeedbackId=f.Id)=@CompetencyCount", new { InterviewId = request.Id, CompetencyCount = competencyCount });
                    if (completeFeedback < panelUserIds.Length) return (null, "Every panel member must score all configured competencies before completing this round.");
                }
            }
            id = request.Id;
            await db.ExecuteAsync(@"UPDATE recruitment_interviews SET DecisionApproverUserId=@DecisionApproverUserId,RoundCode=@RoundCode,InterviewType=@InterviewType,ScheduledStart=@ScheduledStart,ScheduledEnd=@ScheduledEnd,Mode=@Mode,LocationOrLink=@LocationOrLink,Status=@Status,Result=@Result,OverallFeedback=@OverallFeedback,TimeZoneId=@TimeZoneId,RescheduleCount=@RescheduleCount,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { request.DecisionApproverUserId, request.Id, request.RoundCode, request.InterviewType, request.ScheduledStart, request.ScheduledEnd, request.Mode, request.LocationOrLink, request.Status, request.Result, request.OverallFeedback, TimeZoneId = string.IsNullOrWhiteSpace(request.TimeZoneId) ? existing.TimeZoneId : request.TimeZoneId.Trim(), RescheduleCount = existing.RescheduleCount + (scheduleChanged ? 1 : 0) });
        }
        await db.ExecuteAsync("DELETE FROM recruitment_interview_panel_members WHERE InterviewId=@Id", new { Id = id });
        foreach (var panelUserId in panelUserIds)
            await db.ExecuteAsync(@"INSERT INTO recruitment_interview_panel_members (InterviewId,PanelUserId,PanelRole)
VALUES (@InterviewId,@PanelUserId,COALESCE((SELECT defaultPanel.PanelRole FROM recruitment_stage_default_panel_members defaultPanel
WHERE defaultPanel.PipelineStageId=@PipelineStageId AND defaultPanel.PanelUserId=@PanelUserId LIMIT 1),'Panelist'))", new { InterviewId = id, PanelUserId = panelUserId, PipelineStageId = pipeline?.PipelineStageId });
        var stage = request.Status.Equals("Completed", StringComparison.OrdinalIgnoreCase)
            ? "Interview Completed"
            : (request.Status.Equals("Scheduled", StringComparison.OrdinalIgnoreCase) || request.Status.Equals("Rescheduled", StringComparison.OrdinalIgnoreCase)) ? "Interview Scheduled" : "";
        if (!request.IsStandalone && !isPipelineManaged && !string.IsNullOrWhiteSpace(stage) && !string.Equals(applicationStage, stage, StringComparison.OrdinalIgnoreCase))
        {
            await db.ExecuteAsync("UPDATE recruitment_candidate_applications SET CurrentStage=@Stage,CurrentStatus=@Stage,LastStageChangedAt=UTC_TIMESTAMP(),UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { Id = application.Id, Stage = stage });
            await db.ExecuteAsync("INSERT INTO recruitment_application_stage_history (ApplicationId,FromStage,ToStage,Reason,ChangedByUserId) VALUES (@Id,@From,@To,@Reason,@UserId)", new { Id = application.Id, From = applicationStage, To = stage, Reason = $"{request.RoundCode} interview {request.Status}", UserId = user.Id });
        }
        if (isPipelineManaged && pipeline!.PipelineStageInstanceId is > 0)
            await db.ExecuteAsync("INSERT INTO recruitment_stage_events (StageInstanceId,EventType,EventTitle,EventDetails,ActorUserId) VALUES (@StageInstanceId,@EventType,@EventTitle,@Details,@UserId)", new { StageInstanceId = pipeline.PipelineStageInstanceId, EventType = request.Status == "Completed" ? "InterviewCompleted" : "InterviewScheduled", EventTitle = $"{request.RoundCode} {request.Status}", Details = $"{request.InterviewType} / {request.ScheduledStart:g} - {request.ScheduledEnd:g} / {request.TimeZoneId}", UserId = user.Id });
        var activityTitle = string.IsNullOrWhiteSpace(stage) ? $"Interview {request.Status}" : stage;
        if (application.Id > 0) {
        await AddPositionTimelineAsync(db, application.PositionId, "Interview", $"{activityTitle}: {application.CandidateName}", $"{request.RoundCode} / {request.InterviewType}", user.Id);
        await WriteActivityAsync(db, application.ClientId, application.CandidateId, null, "RECRUITMENT", "INTERVIEW_UPDATED", activityTitle, $"{application.PositionTitle}: {request.RoundCode} / {request.Result}; decision approver {existingDecision?.DecisionApproverUserId?.ToString() ?? "unassigned"} -> {request.DecisionApproverUserId?.ToString() ?? "unassigned"}", "RecruitmentInterview", id.ToString(), user);
        await RefreshPositionCountersAsync(db, application.PositionId);
        }
        return ((await InterviewRowsAsync(db, user, null, application.Id > 0 ? [application.Id] : null)).FirstOrDefault(row => row.Id == id), "");
    }

    public async Task<IEnumerable<RecruitmentInterviewFeedback>> GetInterviewFeedbackAsync(long interviewId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var interview = (await InterviewRowsAsync(db, user, null, null)).FirstOrDefault(row => row.Id == interviewId);
        if (interview is null) return [];
        if (IsPanelScoped(user) && !interview.PanelUserIds.Contains(user.Id) && interview.DecisionApproverUserId != user.Id) return [];
        return await InterviewFeedbackRowsAsync(db, interviewId, CanRecordOtherPanelFeedback(user) ? null : user.Id);
    }

    public async Task<(RecruitmentInterviewFeedback? Row, string Error)> SaveInterviewFeedbackAsync(long interviewId, SaveRecruitmentInterviewFeedback request, AuthUser user)
    {
        if (!CanRecordOtherPanelFeedback(user) && request.PanelUserId != user.Id)
            return (null, "You can submit or edit only your own panel feedback.");
        request.CompetencyScores ??= [];
        request.Recommendation = (request.Recommendation ?? "").Trim();
        request.CompetencyScoresJson = string.IsNullOrWhiteSpace(request.CompetencyScoresJson) ? "{}" : request.CompetencyScoresJson;
        request.Comments = (request.Comments ?? "").Trim();
        if (request.PanelUserId <= 0) return (null, "Panel member is required.");
        if (request.OverallScore is < 0 or > 100) return (null, "Interview score must be between 0 and 100.");
        if (!InterviewRecommendations.Contains(request.Recommendation, StringComparer.OrdinalIgnoreCase)) return (null, "Select a valid interview recommendation.");
        request.Recommendation = InterviewRecommendations.First(value => value.Equals(request.Recommendation, StringComparison.OrdinalIgnoreCase));
        await using var db = Db();
        await db.OpenAsync();
        var interview = (await InterviewRowsAsync(db, user, null, null)).FirstOrDefault(row => row.Id == interviewId);
        if (interview is null) return (null, "Interview was not found.");
        if (IsPanelScoped(user) && !interview.PanelUserIds.Contains(user.Id)) return (null, "This interview is not assigned to you.");
        if (interview.Status == "Completed") return (null, "This interview is completed. Submitted feedback is read-only.");
        if ((interview.Status ?? "") is "Cancelled" or "No Show") return (null, $"Feedback cannot be submitted for an interview marked {interview.Status}.");
        var application = interview.ApplicationId > 0 ? await ApplicationByIdAsync(db, interview.ApplicationId, user) : new RecruitmentCandidateApplication { ClientId = interview.ClientId };
        if (application is null) return (null, "Interview application was not found.");
        var isPanelMember = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_interview_panel_members WHERE InterviewId=@InterviewId AND PanelUserId=@PanelUserId", new { InterviewId = interviewId, request.PanelUserId });
        if (isPanelMember == 0) return (null, "Feedback can only be recorded for an assigned panel member.");
        var configured = interview.RoundConfigurationId is > 0 ? (await InterviewCompetenciesAsync(db, interview.RoundConfigurationId.Value)).ToList() : [];
        var pointsMode = interview.ScoreInputMode.Equals("Points", StringComparison.OrdinalIgnoreCase);
        if (configured.Count > 0 && request.CompetencyScores.Count == 0 && !string.IsNullOrWhiteSpace(request.CompetencyScoresJson) && request.CompetencyScoresJson.Trim() != "{}")
            request.CompetencyScores = LegacyCompetencyScores(request.CompetencyScoresJson, configured);
        var scoreSource = "LegacyOverall";
        if (configured.Count > 0)
        {
            var duplicate = request.CompetencyScores.GroupBy(row => row.InterviewStageCompetencyId).FirstOrDefault(group => group.Count() > 1);
            if (duplicate is not null) return (null, "Each configured competency can be scored only once.");
            var configuredIds = configured.Select(row => row.Id).ToHashSet();
            if (request.CompetencyScores.Any(row => !configuredIds.Contains(row.InterviewStageCompetencyId))) return (null, "One or more competency scores do not belong to this interview round.");
            if (interview.FeedbackRequired && configured.Any(row => request.CompetencyScores.All(score => score.InterviewStageCompetencyId != row.Id))) return (null, "Score every configured competency before submitting feedback.");
            if (request.CompetencyScores.Any(score =>
            {
                var config = configured.First(row => row.Id == score.InterviewStageCompetencyId);
                return score.Score < 0 || score.Score > (pointsMode ? config.WeightPercent : 100m);
            })) return (null, pointsMode ? "A competency score cannot exceed its configured maximum points." : "Competency scores must be between 0 and 100.");
            var selected = configured.Join(request.CompetencyScores, config => config.Id, score => score.InterviewStageCompetencyId, (config, score) => new { Config = config, Score = score }).ToList();
            if (selected.Count == 0) return (null, "At least one configured competency score is required.");
            var totalWeight = selected.Sum(row => row.Config.WeightPercent);
            request.OverallScore = totalWeight > 0
                ? Math.Round(pointsMode
                    ? selected.Sum(row => row.Score.Score) * 100m / totalWeight
                    : selected.Sum(row => row.Score.Score * row.Config.WeightPercent) / totalWeight, 2)
                : Math.Round(selected.Average(row => row.Score.Score), 2);
            scoreSource = pointsMode ? "ConfiguredPoints" : "ConfiguredCompetencies";
        }
        var legacyJson = scoreSource == "LegacyOverall" ? ValidJson(request.CompetencyScoresJson, "{}") : "{}";
        await using var transaction = await db.BeginTransactionAsync();
        var id = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_interview_feedback (InterviewId,PanelUserId,OverallScore,Recommendation,CompetencyScoresJson,WeightedScore,ScoreSource,Comments,SubmittedAt) VALUES (@InterviewId,@PanelUserId,@OverallScore,@Recommendation,@CompetencyScoresJson,@WeightedScore,@ScoreSource,@Comments,UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE Id=LAST_INSERT_ID(Id),OverallScore=VALUES(OverallScore),Recommendation=VALUES(Recommendation),CompetencyScoresJson=VALUES(CompetencyScoresJson),WeightedScore=VALUES(WeightedScore),ScoreSource=VALUES(ScoreSource),Comments=VALUES(Comments),SubmittedAt=UTC_TIMESTAMP();SELECT LAST_INSERT_ID();", new { InterviewId = interviewId, request.PanelUserId, request.OverallScore, request.Recommendation, CompetencyScoresJson = legacyJson, WeightedScore = request.OverallScore, ScoreSource = scoreSource, Comments = (request.Comments ?? "").Trim() }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_interview_feedback_competency_scores WHERE InterviewFeedbackId=@Id", new { Id = id }, transaction);
        foreach (var score in request.CompetencyScores)
        {
            var config = configured.First(row => row.Id == score.InterviewStageCompetencyId);
            await db.ExecuteAsync(@"INSERT INTO recruitment_interview_feedback_competency_scores (InterviewFeedbackId,InterviewStageCompetencyId,CompetencyId,CompetencyCode,CompetencyName,WeightPercent,MinimumScore,Score,WeightedScore,Comments) VALUES (@InterviewFeedbackId,@InterviewStageCompetencyId,@CompetencyId,@CompetencyCode,@CompetencyName,@WeightPercent,@MinimumScore,@Score,@WeightedScore,@Comments)", new { InterviewFeedbackId = id, score.InterviewStageCompetencyId, config.CompetencyId, config.CompetencyCode, config.CompetencyName, config.WeightPercent, config.MinimumScore, score.Score, WeightedScore = pointsMode ? score.Score : Math.Round(score.Score * config.WeightPercent / 100m, 2), Comments = (score.Comments ?? "").Trim() }, transaction);
        }
        await db.ExecuteAsync("UPDATE recruitment_interview_panel_members SET AttendanceStatus='Attended' WHERE InterviewId=@InterviewId AND PanelUserId=@PanelUserId", new { InterviewId = interviewId, request.PanelUserId }, transaction);
        var panelScores = (await db.QueryAsync<PanelAggregateScore>(@"SELECT feedback.OverallScore,panel.PanelRole
FROM recruitment_interview_feedback feedback
JOIN recruitment_interview_panel_members panel ON panel.InterviewId=feedback.InterviewId AND panel.PanelUserId=feedback.PanelUserId
WHERE feedback.InterviewId=@InterviewId ORDER BY feedback.OverallScore", new { InterviewId = interviewId }, transaction)).ToList();
        var aggregateScore = AggregatePanelScore(panelScores, interview.PanelAggregationMethod);
        await db.ExecuteAsync("UPDATE recruitment_interviews SET OverallScore=@OverallScore,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@InterviewId", new { InterviewId = interviewId, OverallScore = aggregateScore }, transaction);
        await transaction.CommitAsync();
        await WriteRecruitmentAuditAsync(db, "RecruitmentInterviewFeedback", id, "Submitted", user.Id, request);
        if (application.Id > 0) await WriteActivityAsync(db, application.ClientId, application.CandidateId, null, "RECRUITMENT", "INTERVIEW_FEEDBACK_SUBMITTED", $"Interview feedback: {request.Recommendation}", $"{interview.RoundCode} / {request.OverallScore:0.##}/100", "RecruitmentInterview", interviewId.ToString(CultureInfo.InvariantCulture), user);
        var saved = (await InterviewFeedbackRowsAsync(db, interviewId)).FirstOrDefault(row => row.Id == id);
        if (saved is null) return (null, "Interview feedback was saved but could not be reloaded.");
        return (saved, "");
    }

    public async Task<IEnumerable<RecruitmentOffer>> GetOffersAsync(AuthUser user, long? applicationId = null)
    {
        await using var db = Db();
        await db.OpenAsync();
        return await OfferRowsAsync(db, user, applicationId, null);
    }

    public async Task<(bool Ok, string Error)> DeleteOfferAsync(long id, AuthUser user, string ipAddress, string userAgent)
    {
        if (!RecruitmentPermissions.CanHardDeleteOffers(user)) return (false, "Only an unrestricted Superadmin can permanently delete offers.");
        await using var db = Db();
        await db.OpenAsync();
        var row = await db.QueryFirstOrDefaultAsync<(long Id, long ApplicationId, int ClientId, string OfferNumber, string CurrentStage, string? AttachmentPublicId)>(@"SELECT o.Id,o.ApplicationId,o.ClientId,o.OfferNumber,a.CurrentStage,CAST(o.OfferLetterAttachmentPublicId AS CHAR) AttachmentPublicId
FROM recruitment_offers o JOIN recruitment_candidate_applications a ON a.Id=o.ApplicationId
WHERE o.Id=@Id AND (@ClientId IS NULL OR o.ClientId=@ClientId)", new { Id = id, user.ClientId });
        if (row.Id <= 0) return (false, "Offer was not found in your permitted client scope.");
        if (row.CurrentStage.Equals("Joined", StringComparison.OrdinalIgnoreCase))
            return (false, "An offer belonging to an employee-converted application must be retained for audit.");
        if (Guid.TryParse(row.AttachmentPublicId, out var publicId))
        {
            var (deleted, error) = await attachments.DeleteAsync(publicId, user, ipAddress, userAgent);
            if (!deleted) return (false, error ?? "The generated offer letter could not be safely deleted.");
        }
        await db.ExecuteAsync("DELETE FROM recruitment_offers WHERE Id=@Id", new { Id = id });
        await WriteRecruitmentAuditAsync(db, "RecruitmentOffer", id, "Admin Delete", user.Id, new { row.OfferNumber, row.ApplicationId, row.ClientId });
        return (true, "");
    }

    public async Task<(RecruitmentOffer? Row, string Error)> GenerateOfferLetterAsync(
        long offerId,
        AuthUser user,
        string ipAddress,
        string userAgent,
        CancellationToken cancellationToken,
        long? finalApprovalInstanceId = null)
    {
        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var context = await db.QueryFirstOrDefaultAsync<OfferLetterContext>(@"SELECT o.*,a.CandidateId,
c.FirstName CandidateFirstName,c.LastName CandidateLastName,TRIM(CONCAT(COALESCE(c.FirstName,''),' ',COALESCE(c.LastName,''))) CandidateName,
p.PositionTitle,p.JobLocation,c.Email CandidateEmail,c.Phone CandidatePhone,COALESCE(client.Name,'') ClientName,
t.Id TemplateId,t.ClientId TemplateClientId,t.TemplateType,t.SubjectTemplate,t.BodyTemplate,t.IsActive TemplateIsActive
FROM recruitment_offers o
JOIN recruitment_candidate_applications a ON a.Id=o.ApplicationId
JOIN recruitment_candidates c ON c.Id=a.CandidateId
JOIN recruitment_open_positions p ON p.Id=a.PositionId
LEFT JOIN clients client ON client.Id=o.ClientId
LEFT JOIN recruitment_templates t ON t.Id=o.OfferTemplateId
WHERE o.Id=@OfferId AND (@ClientId IS NULL OR o.ClientId=@ClientId)", new { OfferId = offerId, user.ClientId });
        if (context is null) return (null, "Offer was not found.");
        if (!await RecruitmentPipelineStageAccess.AllowsApplicationAsync(db, context.ApplicationId, user)) return (null, "Offer was not found in your assigned pipeline stages.");
        FinalOfferApproval? finalApproval = null;
        if (finalApprovalInstanceId.HasValue)
        {
            finalApproval = await db.QueryFirstOrDefaultAsync<FinalOfferApproval>(@"SELECT i.Id,i.Status,i.PayloadJson,
(SELECT h.Comment FROM workflowhistory h WHERE h.InstanceId=i.Id AND h.Action=@Event ORDER BY h.Id DESC LIMIT 1) AttachmentId
FROM workflowinstances i WHERE i.Id=@Id AND i.ResourceType=@Type AND i.ResourceId=@OfferId
AND NOT EXISTS(SELECT 1 FROM workflowinstances newer WHERE newer.ResourceType=i.ResourceType AND newer.ResourceId=i.ResourceId AND newer.Id>i.Id)",
                new { Id = finalApprovalInstanceId, Type = FinalOfferResource, OfferId = offerId.ToString(CultureInfo.InvariantCulture), Event = FinalDocumentEvent });
            if (context.Status != "Accepted" || finalApproval?.Status != "Approved")
                return (null, "An accepted offer and its current approved departmental workflow are required.");
            if (Guid.TryParse(finalApproval.AttachmentId, out _) && await db.ExecuteScalarAsync<int>(
                "SELECT COUNT(*) FROM entity_attachments WHERE public_id=@Id AND is_current=TRUE AND is_deleted=FALSE", new { Id = finalApproval.AttachmentId }) == 1)
                return ((await OfferRowsAsync(db, user, context.ApplicationId, null)).First(row => row.Id == offerId), "");
            using var payload = JsonDocument.Parse(finalApproval.PayloadJson);
            var approvedTerms = payload.RootElement;
            if (approvedTerms.ValueKind != JsonValueKind.Object
                || !approvedTerms.TryGetProperty("FinalOfferBody", out var body) || body.ValueKind != JsonValueKind.String)
                return (null, "The final offer template snapshot is missing.");
            if (!approvedTerms.TryGetProperty("CandidateName", out var name) || name.ValueKind != JsonValueKind.String || name.GetString() != context.CandidateName
                || !approvedTerms.TryGetProperty("PositionTitle", out var title) || title.ValueKind != JsonValueKind.String || title.GetString() != context.PositionTitle)
                return (null, "Candidate or job identity differs from the approved final document. Obtain a fresh departmental approval.");
            context.BodyTemplate = body.GetString() ?? "";
            context.TemplateId = 0;
            context.WorkflowInstanceId = finalApproval.Id;
            if (!context.BodyTemplate.Contains(BrandedOfferPdfService.Marker, StringComparison.Ordinal))
                return (null, "The approved final offer template is not the branded reference template.");
        }
        var branded = context.BodyTemplate.Contains(BrandedOfferPdfService.Marker, StringComparison.Ordinal);
        if (finalApproval is null && context.Status != "Draft" && !(branded && context.Status == "Approved"))
            return (null, "Generate or regenerate the offer letter while the offer is still in Draft status.");
        if (finalApproval is null && (context.TemplateId is null or <= 0 || !context.TemplateIsActive
            || !(context.TemplateType ?? "").Contains("offer", StringComparison.OrdinalIgnoreCase)
            || (context.TemplateClientId != 0 && context.TemplateClientId != context.ClientId)))
            return (null, "Select an active Offer Letter template in the current pipeline Offer stage, then save the draft again.");

        var culture = CultureInfo.GetCultureInfo("en-IN");
        var organization = await db.QueryFirstOrDefaultAsync<Organization>("SELECT * FROM organizations ORDER BY Id LIMIT 1");
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["offerNumber"] = context.OfferNumber,
            ["candidateName"] = context.CandidateName.Trim(),
            ["candidateFirstName"] = context.CandidateFirstName,
            ["candidateLastName"] = context.CandidateLastName,
            ["positionTitle"] = context.PositionTitle,
            ["clientName"] = context.ClientName,
            ["companyName"] = context.ClientName,
            ["organizationName"] = organization?.Name ?? "",
            ["candidateEmail"] = context.CandidateEmail,
            ["candidatePhone"] = context.CandidatePhone,
            ["jobLocation"] = context.JobLocation,
            ["ctcInWords"] = BrandedOfferPdfService.AmountInWords(context.OfferedCtc),
            ["currency"] = context.Currency,
            ["offeredCtc"] = context.OfferedCtc.ToString("0.##", CultureInfo.InvariantCulture),
            ["formattedCtc"] = context.OfferedCtc.ToString("N2", culture),
            ["proposedJoiningDate"] = context.ProposedJoiningDate.ToString("dd MMMM yyyy", culture),
            ["joiningDate"] = context.ProposedJoiningDate.ToString("dd MMMM yyyy", culture),
            ["expiryDate"] = context.ExpiryDate?.ToString("dd MMMM yyyy", culture) ?? "",
            ["offerDate"] = DateTime.Today.ToString(branded ? "dd-MM-yyyy" : "dd MMMM yyyy", culture),
            ["date"] = DateTime.Today.ToString("dd MMMM yyyy", culture),
            ["remarks"] = context.Remarks ?? ""
        };
        byte[]? bytes;
        string renderError;
        if (branded)
        {
            var (text, textError) = templatePdf.RenderOfferText(context.BodyTemplate, values);
            if (text is null) return (null, textError);
            var logo = organization?.LogoDataUrl ?? "";
            if (!logo.StartsWith("data:image/", StringComparison.OrdinalIgnoreCase) || !logo.Contains(";base64,"))
                return (null, "Upload the organization's PNG or JPEG logo before generating the branded offer letter.");
            byte[]? signature = null;
            if (context.Status == "Approved" || finalApproval is not null)
            {
                var authorizedUserId = configuration.GetValue<int>("OfferSigning:Uidai:FinalApproverUserId");
                var authorizedClientId = configuration.GetValue<int>("OfferSigning:Uidai:ClientId");
                if (finalApproval is not null)
                {
                    var signing = await ResolveSigningSettingsAsync(db, context.ClientId);
                    if (!signing.Enabled) return (null, "Final offer signing is disabled for this client.");
                    authorizedUserId = signing.FinalApproverUserId ?? 0;
                    authorizedClientId = context.ClientId;
                }
                if (authorizedUserId <= 0 || authorizedClientId != context.ClientId)
                    return (null, "Configure this client's authorized final signatory before issuing its signed offer letter.");
                var approved = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM workflowinstances instance
JOIN workflowtasks task ON task.InstanceId=instance.Id
JOIN workflowstages stage ON stage.Id=task.StageId
WHERE instance.Id=@WorkflowInstanceId AND instance.ResourceType=@ResourceType
AND instance.ResourceId=@OfferId AND instance.Status='Approved'
AND task.Status='Approved' AND task.ApproverUserId=@AuthorizedUserId
AND NOT EXISTS (SELECT 1 FROM workflowstages later WHERE later.WorkflowId=instance.WorkflowId AND later.StageOrder>stage.StageOrder)",
                    new { context.WorkflowInstanceId, OfferId = context.Id.ToString(CultureInfo.InvariantCulture), AuthorizedUserId = authorizedUserId,
                        ResourceType = finalApproval is null ? "RecruitmentOffer" : FinalOfferResource });
                if (approved == 0) return (null, "The authorized signatory has not approved the final offer workflow stage.");
                var approvalPayload = await db.ExecuteScalarAsync<string>("SELECT PayloadJson FROM workflowinstances WHERE Id=@Id", new { Id = context.WorkflowInstanceId });
                if (!BrandedOfferPdfService.MatchesApprovedTerms(approvalPayload, context.BodyTemplate, context.OfferedCtc, context.Currency, context.ProposedJoiningDate, context.TemplateId ?? -1))
                    return (null, "The offer terms or template differ from the approved version. Obtain a fresh final approval before signing.");
                var signaturePath = BrandedOfferPdfService.SigningAssetPath(configuration["OfferSigning:Uidai:SignaturePath"]);
                if (!File.Exists(signaturePath))
                    return (null, "The approved signatory's private seal/signature file is not configured on this API server.");
                signature = await File.ReadAllBytesAsync(signaturePath, cancellationToken);
            }
            try { bytes = brandedOfferPdf.Create(text, Convert.FromBase64String(logo[(logo.IndexOf(',') + 1)..]), signature); renderError = ""; }
            catch (Exception exception) when (exception is not OperationCanceledException)
            {
                logger.LogError(exception, "Branded offer PDF generation failed for offer {OfferId}.", offerId);
                return (null, "The branded offer could not be rendered. Check the organization logo and private signing asset.");
            }
        }
        else
        {
            byte[]? layoutLogo = null;
            if (LayoutDocumentPdfService.IsLayout(context.BodyTemplate) && organization?.LogoDataUrl is { } logo && logo.StartsWith("data:image/", StringComparison.OrdinalIgnoreCase) && logo.Contains(";base64,"))
            { try { layoutLogo = Convert.FromBase64String(logo[(logo.IndexOf(',') + 1)..]); } catch (FormatException) { } }
            (bytes, renderError) = templatePdf.Create(context.SubjectTemplate, context.BodyTemplate, values, layoutLogo);
        }
        if (bytes is null) return (null, renderError);

        var fieldConfigurationId = await db.ExecuteScalarAsync<long?>(@"SELECT field.id
FROM attachment_field_configurations field
JOIN attachment_attributes attribute ON attribute.id=field.attachment_attribute_id
WHERE field.is_active=TRUE AND attribute.is_active=TRUE
AND attribute.attribute_code='OFFER_LETTER' AND field.module_code='RECRUITMENT' AND field.form_code='PRE_ONBOARDING'
AND (@PreserveHistory=FALSE OR field.allow_multiple=TRUE)
AND field.client_id IN (0,@ClientId)
AND (field.effective_from_utc IS NULL OR field.effective_from_utc<=UTC_TIMESTAMP(6))
AND (field.effective_until_utc IS NULL OR field.effective_until_utc>=UTC_TIMESTAMP(6))
ORDER BY CASE WHEN field.client_id=@ClientId THEN 0 ELSE 1 END,field.display_order,field.id DESC LIMIT 1", new { context.ClientId, PreserveHistory = finalApproval is not null });
        if (fieldConfigurationId is null or <= 0)
            return (null, "No active global Offer Letter attachment field is configured for this client.");

        await using var source = new MemoryStream(bytes, writable: false);
        var safeOfferNumber = Regex.Replace(context.OfferNumber, @"[^A-Za-z0-9_-]+", "-").Trim('-');
        if (safeOfferNumber.Length == 0) safeOfferNumber = $"offer-{context.Id}";
        var file = new FormFile(source, 0, bytes.Length, "file", $"{safeOfferNumber}{(finalApproval is null ? "" : $"-final-{finalApproval.Id}")}.pdf")
        {
            Headers = new HeaderDictionary(),
            ContentType = "application/pdf"
        };
        // A departmental approver need not have general attachment-management rights.
        // Only this server-rendered, approval-validated PDF gets a scoped upload context;
        // preserve the real actor for audit and never change their session/permissions.
        var uploadActor = finalApproval is null ? user : new AuthUser
        {
            Id = user.Id, ClientId = context.ClientId, IsActive = true,
            DisplayName = user.DisplayName, Permissions = ["attachment.recruitment.upload"]
        };
        var upload = await attachments.UploadAsync(new AttachmentUploadMetadata
        {
            FieldConfigurationId = fieldConfigurationId.Value,
            EntityType = "CANDIDATE",
            EntityId = context.CandidateId,
            DocumentNumber = context.OfferNumber,
            IssueDate = DateTime.Today,
            ExpiryDate = context.ExpiryDate
        }, file, uploadActor, ipAddress, userAgent, cancellationToken);
        if (upload.Attachment is null) return (null, upload.Error ?? "Offer letter could not be stored.");

        if (finalApproval is not null)
        {
            // Immutable receipt. Original attachment and Accepted status stay exactly as issued.
            var recorded = await db.ExecuteAsync(@"INSERT INTO workflowhistory(InstanceId,Action,ActorUserId,Comment)
SELECT i.Id,@Event,@UserId,@PublicId FROM workflowinstances i JOIN recruitment_offers o ON i.ResourceId=CAST(o.Id AS CHAR)
WHERE i.Id=@Id AND i.ResourceType=@Type AND i.Status='Approved' AND o.Status='Accepted'
AND o.OfferedCtc=@Ctc AND o.Currency=@Currency AND o.ProposedJoiningDate=@Joining
AND NOT EXISTS(SELECT 1 FROM workflowinstances newer WHERE newer.ResourceType=i.ResourceType AND newer.ResourceId=i.ResourceId AND newer.Id>i.Id)
",
                new { Id = finalApproval.Id, Type = FinalOfferResource, Event = FinalDocumentEvent, UserId = user.Id,
                    PublicId = upload.Attachment.PublicId.ToString(), Ctc = context.OfferedCtc, context.Currency, Joining = context.ProposedJoiningDate });
            if (recorded != 1) return (null, "Offer changed during final generation. The uploaded document is retained for audit; review before retrying.");
            return ((await OfferRowsAsync(db, user, context.ApplicationId, null)).First(row => row.Id == offerId), "");
        }

        var linked = await db.ExecuteAsync(@"UPDATE recruitment_offers
SET OfferLetterAttachmentPublicId=@PublicId,UpdatedAt=UTC_TIMESTAMP()
WHERE Id=@Id AND Status=@ExpectedStatus AND WorkflowInstanceId <=> @WorkflowInstanceId", new { Id = context.Id, PublicId = upload.Attachment.PublicId.ToString(), ExpectedStatus = context.Status, context.WorkflowInstanceId });
        if (linked == 0)
        {
            await attachments.DeleteAsync(upload.Attachment.PublicId, user, ipAddress, userAgent);
            return (null, "Offer status changed while the letter was being generated. Review the offer and retry from Draft status.");
        }
        if (context.OfferLetterAttachmentPublicId.HasValue
            && context.OfferLetterAttachmentPublicId.Value != upload.Attachment.PublicId)
            await attachments.DeleteAsync(context.OfferLetterAttachmentPublicId.Value, user, ipAddress, userAgent);

        await WriteActivityAsync(db, context.ClientId, context.CandidateId, null, "RECRUITMENT", "OFFER_LETTER_GENERATED",
            "Offer letter generated", $"{context.OfferNumber} / {context.TemplateType}", "RecruitmentOffer", context.Id.ToString(CultureInfo.InvariantCulture), user);
        return ((await OfferRowsAsync(db, user, context.ApplicationId, null)).FirstOrDefault(row => row.Id == context.Id), "");
    }

    public async Task<(RecruitmentOffer? Row, string Error)> SaveOfferAsync(SaveRecruitmentOffer request, AuthUser user)
    {
        if (request.ApplicationId <= 0 || request.OfferedCtc <= 0) return (null, "Application and offered CTC are required.");
        if (!OfferStatuses.Contains(request.Status, StringComparer.OrdinalIgnoreCase)) return (null, "Select a valid offer status.");
        if (!Regex.IsMatch(request.Currency?.Trim() ?? "", "^[A-Za-z]{3}$")) return (null, "Currency must be a three-letter code such as INR.");
        request.Currency = (request.Currency ?? "").Trim().ToUpperInvariant();
        if (request.Id <= 0 && !request.Status.Equals("Draft", StringComparison.OrdinalIgnoreCase)) return (null, "A new offer must be saved as Draft before release or approval.");
        await using var db = Db();
        await db.OpenAsync();
        var application = await ApplicationByIdAsync(db, request.ApplicationId, user);
        if (application is null) return (null, "Application was not found.");
        if (application.CurrentStage is "Rejected" or "Withdrawn" or "Joined") return (null, $"An offer cannot be saved for an application in {application.CurrentStage} stage.");
        if (request.PipelineNegotiation)
        {
            var negotiationError = await NegotiationCandidateErrorAsync(db, application, user);
            if (negotiationError.Length > 0) return (null, negotiationError);
        }
        var governedNegotiation = await db.ExecuteScalarAsync<bool>(@"SELECT EXISTS(
SELECT 1 FROM recruitment_position_pipeline_instances hiringCase
JOIN recruitment_pipeline_stages stage ON stage.PipelineVersionId=hiringCase.PipelineVersionId
WHERE hiringCase.PositionId=@PositionId AND hiringCase.ClientId=@ClientId AND hiringCase.Status IN ('Active','Candidate Flow')
 AND stage.IsActive=TRUE AND stage.CardScope='Position' AND stage.StageCode='SIGNING_MOM')", application);
        if (governedNegotiation)
        {
            var prerequisiteError = await RecruitmentOfferReleaseGate.ValidateAsync(db, application.Id, submittingForApproval: true);
            if (prerequisiteError.Length > 0) return (null, prerequisiteError);
            var candidate = (await RecruitmentHiringProgress.ReadCandidatesAsync(db, [application.PositionId], user))
                .FirstOrDefault(row => row.ApplicationId == application.Id);
            if (candidate is null || !RecruitmentHiringProgress.MoMReady(candidate))
                return (null, "Only an interview-selected candidate can proceed to negotiation after MoM signing.");
            var expectedCtc = await db.ExecuteScalarAsync<decimal?>(
                "SELECT ExpectedCtc FROM recruitment_candidates WHERE Id=@CandidateId", application);
            if (expectedCtc is null or <= 0)
                return (null, "Complete the candidate's expected annual CTC before recording the negotiated offer terms.");
        }
        RecruitmentOffer? existingOffer = null;
        if (request.Id > 0)
        {
            existingOffer = await db.QueryFirstOrDefaultAsync<RecruitmentOffer>("SELECT * FROM recruitment_offers WHERE Id=@Id AND (@ClientId IS NULL OR ClientId=@ClientId)", new { request.Id, ClientId = user.ClientId });
            if (existingOffer is null) return (null, "Offer was not found.");
            if (existingOffer.ApplicationId != request.ApplicationId) return (null, "An offer cannot be moved to another application.");
            if (!existingOffer.Status.Equals("Draft", StringComparison.OrdinalIgnoreCase)) return (null, "Only a Draft offer can be edited. Use the approval or offer-status action for further processing.");
        }
        var (pipelineOfferPolicy, policyError) = await PipelineOfferPolicyAsync(db, request.ApplicationId, request.OfferedCtc, request.Currency, request.Id > 0 ? request.Id : null, existingOffer?.StageOfferConfigurationId, existingOffer?.PipelineStageInstanceId);
        if (!string.IsNullOrWhiteSpace(policyError)) return (null, policyError);
        if (existingOffer?.StageOfferConfigurationId is > 0 && pipelineOfferPolicy is null)
            return (null, "The pipeline offer configuration used by this offer is no longer available. Restore the published pipeline configuration before editing it.");
        if (request.ProposedJoiningDate.Date < DateTime.Today) return (null, "Proposed joining date cannot be in the past.");
        request.ExpiryDate = ResolveOfferExpiry(request.ProposedJoiningDate, request.ExpiryDate, pipelineOfferPolicy?.CandidateResponseValidityDays, DateTime.Today);
        if (request.ExpiryDate.HasValue && request.ExpiryDate.Value.Date < DateTime.Today) return (null, "Offer expiry date cannot be in the past.");
        if (request.ExpiryDate.HasValue && request.ExpiryDate.Value.Date > request.ProposedJoiningDate.Date) return (null, "Offer expiry date cannot be after the proposed joining date.");
        if (request.OfferLetterAttachmentPublicId.HasValue)
        {
            var validOfferLetter = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM entity_attachments ea JOIN attachment_attributes aa ON aa.id=ea.attachment_attribute_id WHERE ea.public_id=@PublicId AND ea.entity_type='CANDIDATE' AND ea.entity_id=@CandidateId AND ea.is_current=TRUE AND ea.is_deleted=FALSE AND aa.attribute_code='OFFER_LETTER'", new { PublicId = request.OfferLetterAttachmentPublicId.Value.ToString(), application.CandidateId });
            if (validOfferLetter == 0) return (null, "Select a current global Offer Letter document linked to this candidate.");
        }
        long id;
        if (request.Id <= 0)
        {
            var activeOffer = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_offers WHERE ApplicationId=@ApplicationId AND Status NOT IN ('Rejected','Expired','Withdrawn')", new { request.ApplicationId });
            if (activeOffer > 0) return (null, "An active offer already exists for this application. Complete or withdraw it before creating another offer.");
            var number = await NextNumberAsync(db, application.ClientId, "OFF", "OFF");
            id = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_offers
(OfferNumber,ApplicationId,ClientId,OfferedCtc,Currency,ProposedJoiningDate,ExpiryDate,Status,
 PipelineStageInstanceId,StageOfferConfigurationId,OfferTemplateId,BudgetBasis,ApprovedBudgetAmount,BudgetExposureAmount,
 MaximumVariancePercent,VariancePercent,VarianceExceeded,CandidateResponseValidityDays,
 OfferLetterAttachmentPublicId,Remarks,CreatedByUserId)
VALUES (@Number,@ApplicationId,@ClientId,@OfferedCtc,@Currency,@ProposedJoiningDate,@ExpiryDate,'Draft',
 @PipelineStageInstanceId,@StageOfferConfigurationId,@OfferTemplateId,@BudgetBasis,@ApprovedBudgetAmount,@BudgetExposureAmount,
 @MaximumVariancePercent,@VariancePercent,@VarianceExceeded,@CandidateResponseValidityDays,
 @Attachment,@Remarks,@UserId);SELECT LAST_INSERT_ID();", new
            {
                Number = number,
                request.ApplicationId,
                application.ClientId,
                request.OfferedCtc,
                request.Currency,
                request.ProposedJoiningDate,
                request.ExpiryDate,
                PipelineStageInstanceId = pipelineOfferPolicy?.PipelineStageInstanceId,
                StageOfferConfigurationId = pipelineOfferPolicy?.StageOfferConfigurationId,
                OfferTemplateId = pipelineOfferPolicy?.OfferTemplateId,
                BudgetBasis = pipelineOfferPolicy?.BudgetBasis ?? "",
                ApprovedBudgetAmount = pipelineOfferPolicy?.ApprovedBudgetAmount ?? 0,
                BudgetExposureAmount = pipelineOfferPolicy?.BudgetExposureAmount ?? request.OfferedCtc,
                MaximumVariancePercent = pipelineOfferPolicy?.MaximumVariancePercent ?? 0,
                VariancePercent = pipelineOfferPolicy?.VariancePercent ?? 0,
                VarianceExceeded = pipelineOfferPolicy?.VarianceExceeded ?? false,
                CandidateResponseValidityDays = pipelineOfferPolicy?.CandidateResponseValidityDays ?? 0,
                Attachment = request.OfferLetterAttachmentPublicId?.ToString(),
                request.Remarks,
                UserId = user.Id
            });
        }
        else
        {
            id = request.Id;
            await db.ExecuteAsync(@"UPDATE recruitment_offers SET OfferedCtc=@OfferedCtc,Currency=@Currency,
ProposedJoiningDate=@ProposedJoiningDate,ExpiryDate=@ExpiryDate,
PipelineStageInstanceId=@PipelineStageInstanceId,StageOfferConfigurationId=@StageOfferConfigurationId,
OfferTemplateId=@OfferTemplateId,BudgetBasis=@BudgetBasis,ApprovedBudgetAmount=@ApprovedBudgetAmount,
BudgetExposureAmount=@BudgetExposureAmount,
MaximumVariancePercent=@MaximumVariancePercent,VariancePercent=@VariancePercent,VarianceExceeded=@VarianceExceeded,
CandidateResponseValidityDays=@CandidateResponseValidityDays,AppliedApprovalWorkflowId=NULL,ApprovalPolicy='',
OfferLetterAttachmentPublicId=@Attachment,Remarks=@Remarks,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new
            {
                request.Id,
                request.OfferedCtc,
                request.Currency,
                request.ProposedJoiningDate,
                request.ExpiryDate,
                PipelineStageInstanceId = pipelineOfferPolicy?.PipelineStageInstanceId,
                StageOfferConfigurationId = pipelineOfferPolicy?.StageOfferConfigurationId,
                OfferTemplateId = pipelineOfferPolicy?.OfferTemplateId,
                BudgetBasis = pipelineOfferPolicy?.BudgetBasis ?? "",
                ApprovedBudgetAmount = pipelineOfferPolicy?.ApprovedBudgetAmount ?? 0,
                BudgetExposureAmount = pipelineOfferPolicy?.BudgetExposureAmount ?? request.OfferedCtc,
                MaximumVariancePercent = pipelineOfferPolicy?.MaximumVariancePercent ?? 0,
                VariancePercent = pipelineOfferPolicy?.VariancePercent ?? 0,
                VarianceExceeded = pipelineOfferPolicy?.VarianceExceeded ?? false,
                CandidateResponseValidityDays = pipelineOfferPolicy?.CandidateResponseValidityDays ?? 0,
                Attachment = request.OfferLetterAttachmentPublicId?.ToString(),
                request.Remarks
            });
        }
        await AddPositionTimelineAsync(db, application.PositionId, "Offer", $"Offer saved: {application.CandidateName}", request.Remarks, user.Id);
        var offerSummary = pipelineOfferPolicy is null
            ? $"{application.PositionTitle} / {request.Currency} {request.OfferedCtc:0.##}"
            : $"{application.PositionTitle} / {request.Currency} {request.OfferedCtc:0.##}; {pipelineOfferPolicy.BudgetBasis} budget {pipelineOfferPolicy.ApprovedBudgetAmount:0.##}; exposure {pipelineOfferPolicy.BudgetExposureAmount:0.##}; variance {pipelineOfferPolicy.VariancePercent:0.##}%";
        await WriteActivityAsync(db, application.ClientId, application.CandidateId, null, "RECRUITMENT", "OFFER_UPDATED", "Offer saved", offerSummary, "RecruitmentOffer", id.ToString(), user);
        await RefreshPositionCountersAsync(db, application.PositionId);
        return ((await OfferRowsAsync(db, user, application.Id, null)).FirstOrDefault(row => row.Id == id), "");
    }

    public async Task<(RecruitmentOffer? Row, string Error)> UpdateOfferStatusAsync(long id, string status, string remarks, AuthUser user, bool? expectedApprovalRequired = null)
    {
        status = status?.Trim() ?? "";
        remarks = remarks?.Trim() ?? "";
        if (!OfferStatuses.Contains(status, StringComparer.OrdinalIgnoreCase)) return (null, "Select a valid offer status.");
        status = OfferStatuses.First(value => value.Equals(status, StringComparison.OrdinalIgnoreCase));
        if (status is ("Rejected" or "Withdrawn" or "Negotiation") && string.IsNullOrWhiteSpace(remarks)) return (null, $"Reason is required when an offer is marked {status}.");
        await using var db = Db();
        await db.OpenAsync();
        var offer = (await OfferRowsAsync(db, user, null, null)).FirstOrDefault(row => row.Id == id);
        if (offer is null) return (null, "Offer was not found.");
        if (offer.Status.Equals(status, StringComparison.OrdinalIgnoreCase)) return (offer, "");
        if (status is "Approved" or "Pending Approval") return (null, "Offer approval status can only be changed by the configured workflow.");
        if (status.Equals("Pending Candidate", StringComparison.OrdinalIgnoreCase) && offer.Status is not ("Draft" or "Approved")) return (null, "Only a draft or approved offer can be released.");
        if (status == "Pending Candidate" && offer.Status == "Approved" && expectedApprovalRequired == true)
            return (null, "Approval requirements changed. Close this dialog and reopen Release before continuing.");
        if (status.Equals("Pending Candidate", StringComparison.OrdinalIgnoreCase) && !offer.OfferLetterAttachmentPublicId.HasValue) return (null, "Link the current global Offer Letter document before releasing the offer.");
        if ((status.Equals("Accepted", StringComparison.OrdinalIgnoreCase) || status.Equals("Rejected", StringComparison.OrdinalIgnoreCase))
            && offer.Status is not ("Pending Candidate" or "Released" or "Negotiation")) return (null, "The candidate can respond only after the offer is released.");
        if (status.Equals("Negotiation", StringComparison.OrdinalIgnoreCase) && offer.Status is not ("Pending Candidate" or "Released")) return (null, "Negotiation can start only after the offer is released.");
        if (status.Equals("Expired", StringComparison.OrdinalIgnoreCase) && offer.Status is not ("Pending Candidate" or "Released" or "Negotiation")) return (null, "Only a released offer can expire.");
        if (status.Equals("Withdrawn", StringComparison.OrdinalIgnoreCase) && offer.Status.Equals("Pending Approval", StringComparison.OrdinalIgnoreCase)) return (null, "Complete or send back the pending approval workflow before withdrawing this offer.");
        if (status.Equals("Withdrawn", StringComparison.OrdinalIgnoreCase) && offer.Status is ("Accepted" or "Rejected" or "Expired" or "Withdrawn")) return (null, "This completed offer cannot be withdrawn.");
        if (status.Equals("Draft", StringComparison.OrdinalIgnoreCase) || status.Equals("Released", StringComparison.OrdinalIgnoreCase)) return (null, "Use the supported offer actions instead of directly assigning this status.");
        PipelineOfferPolicyContext? pipelineOfferPolicy = null;
        if (status.Equals("Pending Candidate", StringComparison.OrdinalIgnoreCase))
        {
            var prerequisiteError = await RecruitmentOfferReleaseGate.ValidateAsync(db, offer.ApplicationId, submittingForApproval: true, offerId: offer.Id);
            if (prerequisiteError.Length > 0) return (null, prerequisiteError);
            var (resolvedPolicy, policyError) = await PipelineOfferPolicyAsync(db, offer.ApplicationId, offer.OfferedCtc, offer.Currency, offer.Id, offer.StageOfferConfigurationId, offer.PipelineStageInstanceId);
            if (!string.IsNullOrWhiteSpace(policyError)) return (null, policyError);
            if (offer.StageOfferConfigurationId.HasValue && resolvedPolicy is null)
                return (null, "The pipeline offer configuration used by this offer is no longer available. Restore the published pipeline configuration before release.");
            pipelineOfferPolicy = resolvedPolicy;
            if (pipelineOfferPolicy is { VarianceExceeded: true, RequireApprovalWhenVarianceExceeded: false })
                return (null, "The offer exceeds the allowed budget. Reduce the CTC or configure a budget-variance approval workflow before release.");
            if (offer.Status == "Approved" && pipelineOfferPolicy is { VarianceExceeded: true }
                && offer.ApprovalPolicy != "BudgetVariance")
                return (null, "Budget-variance approval is required for this offer; a standard approval does not approve the excess budget.");
            if (offer.ExpiryDate.HasValue && offer.ExpiryDate.Value.Date < DateTime.Today)
                return (null, "This offer has expired. Update its expiry date before release.");

            if (pipelineOfferPolicy is not null)
            {
                await db.ExecuteAsync(@"UPDATE recruitment_offers SET
PipelineStageInstanceId=@PipelineStageInstanceId,StageOfferConfigurationId=@StageOfferConfigurationId,
OfferTemplateId=@OfferTemplateId,BudgetBasis=@BudgetBasis,ApprovedBudgetAmount=@ApprovedBudgetAmount,
BudgetExposureAmount=@BudgetExposureAmount,
MaximumVariancePercent=@MaximumVariancePercent,VariancePercent=@VariancePercent,VarianceExceeded=@VarianceExceeded,
CandidateResponseValidityDays=@CandidateResponseValidityDays,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new
                {
                    Id = id,
                    pipelineOfferPolicy.PipelineStageInstanceId,
                    pipelineOfferPolicy.StageOfferConfigurationId,
                    pipelineOfferPolicy.OfferTemplateId,
                    pipelineOfferPolicy.BudgetBasis,
                    pipelineOfferPolicy.ApprovedBudgetAmount,
                    pipelineOfferPolicy.BudgetExposureAmount,
                    pipelineOfferPolicy.MaximumVariancePercent,
                    pipelineOfferPolicy.VariancePercent,
                    pipelineOfferPolicy.VarianceExceeded,
                    pipelineOfferPolicy.CandidateResponseValidityDays
                });
                offer = (await OfferRowsAsync(db, user, offer.ApplicationId, null)).First(row => row.Id == id);
            }

            var brandedTemplate = await db.ExecuteScalarAsync<string?>(@"SELECT template.BodyTemplate FROM recruitment_offers offer
JOIN recruitment_templates template ON template.Id=offer.OfferTemplateId WHERE offer.Id=@Id", new { Id = id });
            if (brandedTemplate?.Contains(BrandedOfferPdfService.Marker, StringComparison.Ordinal) == true && offer.Status == "Approved")
            {
                var signed = await GenerateOfferLetterAsync(id, user, "", "Offer release", CancellationToken.None);
                if (signed.Row is null) return (null, signed.Error);
                offer = signed.Row;
            }
            if (!offer.Status.Equals("Approved", StringComparison.OrdinalIgnoreCase))
            {
                long? workflowId = null;
                var approvalPolicy = "";
                if (pipelineOfferPolicy is not null)
                {
                    if (pipelineOfferPolicy.VarianceExceeded && pipelineOfferPolicy.RequireApprovalWhenVarianceExceeded)
                    {
                        workflowId = pipelineOfferPolicy.VarianceApprovalWorkflowId;
                        approvalPolicy = "BudgetVariance";
                        if (workflowId is null or <= 0)
                            return (null, "The offer exceeds the configured budget variance but no variance approval workflow is available.");
                    }
                    else if (pipelineOfferPolicy.ApprovalWorkflowId is > 0)
                    {
                        workflowId = pipelineOfferPolicy.ApprovalWorkflowId;
                        approvalPolicy = "Standard";
                    }
                }
                else
                {
                    var features = await FeatureSettingsAsync(db, offer.ClientId);
                    if (features.EnableOfferApproval)
                    {
                        var centralWorkflowId = await workflows.GetDefaultIdAsync("RecruitmentOffer", offer.ClientId);
                        workflowId = centralWorkflowId
                            ?? await db.ExecuteScalarAsync<int?>("SELECT WorkflowId FROM recruitment_approval_mappings WHERE ClientId=@ClientId AND ProcessCode='OFFER_APPROVAL' AND IsActive=TRUE AND WorkflowId>0 LIMIT 1", new { offer.ClientId });
                        approvalPolicy = centralWorkflowId.HasValue ? "WorkflowSetup" : "LegacyFallback";
                        if (!workflowId.HasValue) return (null, "Offer approval is enabled but no active RecruitmentOffer workflow is configured in Workflow Setup for this client.");
                    }
                }

                if (expectedApprovalRequired.HasValue && expectedApprovalRequired.Value != (workflowId is > 0))
                    return (null, "Approval requirements changed. Close this dialog and reopen Release before continuing. No candidate email was sent.");
                if (brandedTemplate?.Contains(BrandedOfferPdfService.Marker, StringComparison.Ordinal) == true && workflowId is not > 0)
                    return (null, "A final signatory approval workflow is required before releasing this branded offer.");
                if (workflowId is > 0)
                {
                    if (workflowId > int.MaxValue) return (null, "The configured offer approval workflow identifier is invalid.");
                    var workflowRequestorUserId = await ResolveOfferWorkflowRequestorAsync(db, offer.ApplicationId, user.Id);
                    if (workflowRequestorUserId <= 0)
                        return (null, "Offer approval could not start because no active hiring requestor, recruiter, or fallback user is available.");
                    var approvalPayload = JsonSerializer.SerializeToNode(offer)!.AsObject();
                    if (brandedTemplate?.Contains(BrandedOfferPdfService.Marker, StringComparison.Ordinal) == true)
                        approvalPayload["OfferLetterTemplateHash"] = BrandedOfferPdfService.TemplateHash(brandedTemplate);
                    var instance = await workflows.StartAsync(new StartWorkflowRequest
                    {
                        WorkflowId = checked((int)workflowId.Value),
                        ResourceType = "RecruitmentOffer",
                        ResourceId = id.ToString(CultureInfo.InvariantCulture),
                        PayloadJson = approvalPayload.ToJsonString()
                    }, workflowRequestorUserId);
                    if (instance is null)
                        return (null, approvalPolicy == "BudgetVariance"
                            ? "Variance approval could not start. Check the configured workflow stages and approvers."
                            : "Offer approval could not start. Check workflow stages and approver setup.");
                    await db.ExecuteAsync(@"UPDATE recruitment_offers SET Status='Pending Approval',WorkflowInstanceId=@WorkflowInstanceId,
AppliedApprovalWorkflowId=@WorkflowId,ApprovalPolicy=@ApprovalPolicy,Remarks=@Remarks,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id",
                        new { Id = id, WorkflowInstanceId = instance.Id, WorkflowId = workflowId, ApprovalPolicy = approvalPolicy, Remarks = remarks });
                    await WriteActivityAsync(db, offer.ClientId, (await ApplicationByIdAsync(db, offer.ApplicationId, user))?.CandidateId, null,
                        "RECRUITMENT", "OFFER_APPROVAL_STARTED",
                        approvalPolicy == "BudgetVariance" ? "Offer variance approval started" : "Offer approval started",
                        remarks, "RecruitmentOffer", id.ToString(CultureInfo.InvariantCulture), user);
                    return ((await OfferRowsAsync(db, user, offer.ApplicationId, null)).FirstOrDefault(row => row.Id == id), "");
                }
            }
        }
        if (status is "Pending Candidate" or "Accepted")
        {
            var releaseError = await RecruitmentOfferReleaseGate.ValidateAsync(db, offer.ApplicationId, offerId: offer.Id);
            if (releaseError.Length > 0) return (null, releaseError);
        }
        var responseExpiry = ResolveOfferExpiry(offer.ProposedJoiningDate, offer.ExpiryDate,
            status.Equals("Pending Candidate", StringComparison.OrdinalIgnoreCase) ? pipelineOfferPolicy?.CandidateResponseValidityDays : null, DateTime.Today);
        await db.ExecuteAsync(@"UPDATE recruitment_offers SET Status=@Status,ExpiryDate=@ExpiryDate,
ApprovalPolicy=CASE WHEN @Status='Pending Candidate' AND ApprovalPolicy='' THEN 'Direct' ELSE ApprovalPolicy END,
Remarks=@Remarks,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { Id = id, Status = status, ExpiryDate = responseExpiry, Remarks = remarks });
        var application = await ApplicationByIdAsync(db, offer.ApplicationId, user);
        if (application is not null)
        {
            var linkedEmployeeId = await db.ExecuteScalarAsync<int?>("SELECT e.Id FROM recruitment_candidates c JOIN employees e ON e.Id=COALESCE(@EmployeeId,c.EmployeeId) AND e.ClientId=@ClientId WHERE c.Id=@Id AND c.ClientId=@ClientId", new { Id = application.CandidateId, application.ClientId, EmployeeId = application.JoinedEmployeeId });
            var preserveEmployeeApplication = RecruitmentEmployeeApplicationState.PreserveOfferResponse(linkedEmployeeId, application.CurrentStage, application.CurrentStatus);
            if (!preserveEmployeeApplication && status.Equals("Negotiation", StringComparison.OrdinalIgnoreCase))
                await ApplyNegotiationSlaExtensionAsync(db, offer, application, remarks, user);
            var stage = status switch
            {
                "Accepted" => "Offer Accepted",
                "Rejected" => "Rejected",
                "Pending Candidate" => "Offer Released",
                "Negotiation" => "Offer Negotiation",
                "Expired" => "Offer Expired",
                "Withdrawn" => "Offer Withdrawn",
                _ => ""
            };
            var pipelineManagedOffer = offer.PipelineStageInstanceId.HasValue;
            if (!preserveEmployeeApplication && !string.IsNullOrWhiteSpace(stage) && pipelineManagedOffer)
            {
                // The application pipeline is the source of truth for CurrentStage.
                // Offer lifecycle remains visible through CurrentStatus and the
                // offer/timeline records until the configured transition is moved.
                await db.ExecuteAsync("UPDATE recruitment_candidate_applications SET CurrentStatus=@Stage,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id AND " + RecruitmentEmployeeApplicationState.MutableApplicationSql, new { Id = application.Id, Stage = stage });
            }
            else if (!preserveEmployeeApplication && !string.IsNullOrWhiteSpace(stage) && !application.CurrentStage.Equals(stage, StringComparison.OrdinalIgnoreCase))
            {
                var changed = await db.ExecuteAsync("UPDATE recruitment_candidate_applications SET CurrentStage=@Stage,CurrentStatus=@Stage,LastStageChangedAt=UTC_TIMESTAMP(),UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id AND " + RecruitmentEmployeeApplicationState.MutableApplicationSql, new { Id = application.Id, Stage = stage });
                if (changed > 0) await db.ExecuteAsync("INSERT INTO recruitment_application_stage_history (ApplicationId,FromStage,ToStage,Reason,ChangedByUserId) VALUES (@Id,@From,@To,@Reason,@UserId)", new { Id = application.Id, From = application.CurrentStage, To = stage, Reason = $"Offer {status}: {remarks}".Trim(), UserId = user.Id });
            }
            if (!preserveEmployeeApplication && stage == "Offer Accepted") await CreateCandidateChecklistSnapshotAsync(db, application);
            await AddPositionTimelineAsync(db, application.PositionId, "Offer Status", $"{application.CandidateName}: {stage}", remarks, user.Id);
            await WriteActivityAsync(db, application.ClientId, application.CandidateId, null, "RECRUITMENT", "OFFER_STATUS_CHANGED", $"Offer {status}", remarks, "RecruitmentOffer", id.ToString(), user);
            await RefreshPositionCountersAsync(db, application.PositionId);
        }
        return ((await OfferRowsAsync(db, user, offer.ApplicationId, null)).FirstOrDefault(row => row.Id == id), "");
    }

    public async Task SyncOfferWorkflowStatusAsync(string resourceId, string workflowStatus, AuthUser actor, long? workflowInstanceId = null)
    {
        if (!long.TryParse(resourceId, CultureInfo.InvariantCulture, out var offerId)) return;
        var offerStatus = workflowStatus switch { "Approved" => "Approved", "Rejected" => "Rejected", "Sent Back" => "Draft", _ => "Pending Approval" };
        await using var db = Db();
        await db.OpenAsync();
        var offer = await db.QueryFirstOrDefaultAsync<RecruitmentOffer>("SELECT * FROM recruitment_offers WHERE Id=@Id", new { Id = offerId });
        if (offer is null) return;
        if (workflowInstanceId.HasValue && offer.WorkflowInstanceId != workflowInstanceId) return;
        await db.ExecuteAsync("UPDATE recruitment_offers SET Status=@Status,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { Id = offerId, Status = offerStatus });
        if (offerStatus == "Approved")
        {
            var body = await db.ExecuteScalarAsync<string?>("SELECT BodyTemplate FROM recruitment_templates WHERE Id=@Id", new { Id = offer.OfferTemplateId });
            if (body?.Contains(BrandedOfferPdfService.Marker, StringComparison.Ordinal) == true)
            {
                var generated = await GenerateOfferLetterAsync(offerId, actor, "", "Final offer approval", CancellationToken.None);
                if (generated.Row is null)
                    logger.LogWarning("Approved offer {OfferId} needs signed-letter generation before release: {Reason}", offerId, generated.Error);
            }
        }
        var application = await ApplicationByIdAsync(db, offer.ApplicationId, actor);
        if (application is not null)
            await WriteActivityAsync(db, offer.ClientId, application.CandidateId, null, "RECRUITMENT", "OFFER_APPROVAL_UPDATED", $"Offer approval {workflowStatus}", "", "RecruitmentOffer", offerId.ToString(CultureInfo.InvariantCulture), actor);
    }

    public async Task<(RecruitmentCandidateChecklistItem? Row, string Error)> CompleteChecklistItemAsync(long applicationId, long itemId, Guid? attachmentPublicId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var application = await ApplicationByIdAsync(db, applicationId, user);
        if (application is null) return (null, "Application was not found.");
        var item = await db.QueryFirstOrDefaultAsync<RecruitmentCandidateChecklistItem>("SELECT * FROM recruitment_candidate_checklist_items WHERE Id=@ItemId AND ApplicationId=@ApplicationId", new { ItemId = itemId, ApplicationId = applicationId });
        if (item is null) return (null, "Checklist item was not found.");
        if (attachmentPublicId.HasValue)
        {
            var valid = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM entity_attachments WHERE public_id=@PublicId AND entity_type='CANDIDATE' AND entity_id=@CandidateId AND is_current=TRUE AND is_deleted=FALSE AND (@AttributeId IS NULL OR attachment_attribute_id=@AttributeId) AND (@RequiresVerification=FALSE OR verification_status='Verified')", new { PublicId = attachmentPublicId.Value.ToString(), application.CandidateId, AttributeId = item.AttachmentAttributeId, item.RequiresVerification });
            if (valid == 0) return (null, "Selected document is not linked to the candidate through the global document system.");
        }
        if (item.Mandatory && item.AttachmentAttributeId.HasValue && !attachmentPublicId.HasValue) return (null, "A global candidate document is required to complete this item.");
        await db.ExecuteAsync("UPDATE recruitment_candidate_checklist_items SET Status='Completed',AttachmentPublicId=@AttachmentPublicId,CompletedByUserId=@UserId,CompletedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { Id = itemId, AttachmentPublicId = attachmentPublicId?.ToString(), UserId = user.Id });
        await WriteActivityAsync(db, application.ClientId, application.CandidateId, null, "RECRUITMENT", "PREBOARDING_ITEM_COMPLETED", $"Pre-onboarding completed: {item.ChecklistName}", "", "RecruitmentChecklist", itemId.ToString(), user);
        return (await db.QueryFirstAsync<RecruitmentCandidateChecklistItem>("SELECT * FROM recruitment_candidate_checklist_items WHERE Id=@Id", new { Id = itemId }), "");
    }

    public Task<(Employee? Employee, string Error)> ConvertToEmployeeAsync(long applicationId, ConvertCandidateToEmployeeRequest request, AuthUser user) =>
        ConvertToEmployeeAsync(applicationId, request, user, false, null);

    private async Task<(Employee? Employee, string Error)> ConvertToEmployeeAsync(long applicationId, ConvertCandidateToEmployeeRequest request, AuthUser user, bool importReleasedForEss, long? selectedOfferId)
    {
        if (importReleasedForEss && !RecruitmentJoiningEndpoints.CanImport(user)) throw new UnauthorizedAccessException();
        if (string.IsNullOrWhiteSpace(request.EmployeeCode)) return (null, "Employee code is required.");
        if (string.IsNullOrWhiteSpace(request.DateOfJoining)) return (null, "Date of joining is required.");
        if (!DateOnly.TryParse(request.DateOfJoining, CultureInfo.InvariantCulture, DateTimeStyles.None, out _)) return (null, "Enter a valid date of joining.");
        await using var db = Db();
        await db.OpenAsync();
        var application = await ApplicationByIdAsync(db, applicationId, user);
        if (application is null) return (null, "Application was not found.");
        var candidate = await CandidateByIdAsync(db, application.CandidateId);
        if (candidate is null) return (null, "Candidate was not found.");
        if (candidate.EmployeeId.HasValue)
        {
            var existing = await db.QueryFirstOrDefaultAsync<Employee>("SELECT * FROM employees WHERE Id=@Id", new { Id = candidate.EmployeeId });
            return existing?.ClientId == application.ClientId ? (existing, "") : (null, "Candidate is linked to a missing employee or a different client.");
        }
        var acceptedOffer = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_offers WHERE ApplicationId=@Id AND Status='Accepted'", new { Id = applicationId });
        if (!importReleasedForEss && acceptedOffer == 0) return (null, "Accept the candidate offer before converting the profile to an employee.");
        if (!importReleasedForEss && (await ResolveSigningSettingsAsync(db, application.ClientId)).Enabled)
        {
            var joiningError = await RecruitmentCandidateJourneyGate.JoiningAsync(db, applicationId);
            if (joiningError.Length > 0) return (null, joiningError);
        }
        var pendingMandatory = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_checklist_items WHERE ApplicationId=@Id AND Mandatory=TRUE AND Status<>'Completed'", new { Id = applicationId });
        if (!importReleasedForEss && pendingMandatory > 0) return (null, $"Complete {pendingMandatory} mandatory pre-onboarding checklist item(s) before employee creation.");
        var employee = await BuildConversionEmployeeAsync(db, application, candidate, request);
        if (importReleasedForEss) employee.AnnualCtc = request.AnnualCtc;
        if (request.WorkLocationId > 0 && await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM worklocations WHERE Id=@Id AND ClientId=@ClientId AND IsActive=TRUE", new { Id = request.WorkLocationId, application.ClientId }) == 0)
            return (null, "Work location does not belong to this client.");
        await EmployeeRepository.PrepareRecruitmentSaveAsync(db);
        await using var tx = await db.BeginTransactionAsync();
        await db.ExecuteScalarAsync<int>("SELECT Id FROM clients WHERE Id=@ClientId FOR UPDATE", new { application.ClientId }, tx);
        if (importReleasedForEss)
        {
            var latest = await db.QueryFirstOrDefaultAsync<RecruitmentOffer>("SELECT * FROM recruitment_offers WHERE ApplicationId=@Id AND ClientId=@ClientId ORDER BY Id DESC LIMIT 1 FOR UPDATE", new { Id = applicationId, application.ClientId }, tx);
            if (latest?.Id != selectedOfferId || latest.Status is not ("Accepted" or "Released" or "Pending Candidate"))
                return (null, "The released offer changed or was superseded. Refresh the list before importing.");
            if (latest.ProposedJoiningDate.Date != DateTime.Parse(request.DateOfJoining, CultureInfo.InvariantCulture).Date || latest.OfferedCtc != request.AnnualCtc)
                return (null, "The released offer details changed. Refresh the list before importing.");
            if (!await db.ExecuteScalarAsync<bool>("SELECT IsActive FROM clients WHERE Id=@Id", new { Id = application.ClientId }, tx))
                return (null, "Select an active client before importing employees.");
            var status = await db.ExecuteScalarAsync<string>("SELECT CurrentStatus FROM recruitment_candidate_applications WHERE Id=@Id FOR UPDATE", new { Id = applicationId }, tx);
            if (status is "Rejected" or "Withdrawn" or "Offer Rejected" or "Offer Withdrawn")
                return (null, "This application is no longer joining.");
        }
        var linkedId = await db.ExecuteScalarAsync<int?>("SELECT EmployeeId FROM recruitment_candidates WHERE Id=@Id FOR UPDATE", new { candidate.Id }, tx);
        if (linkedId.HasValue)
        {
            var linked = await EmployeeRepository.LoadRecruitmentEmployeeAsync(db, linkedId.Value, tx);
            return linked?.ClientId == application.ClientId ? (linked, "") : (null, "Candidate employee link does not belong to this client.");
        }
        var identity = (await employees.PreviewRecruitmentAsync(employee, db, tx)).Rows.Single();
        if (identity.BlockingReasons.Count > 0) return (null, string.Join(" ", identity.BlockingReasons));
        if (importReleasedForEss && identity.MatchStatus == "ProbableDuplicate") return (null, "The employee identity needs review before importing this candidate.");
        if (importReleasedForEss && identity.MatchedEmployeeId.HasValue) request.ExistingEmployeeId = identity.MatchedEmployeeId;
        if (identity.MatchedEmployeeId.HasValue && request.ExistingEmployeeId != identity.MatchedEmployeeId)
            return (null, "This candidate matches an existing employee. Review the match and choose Link existing employee.");
        if (request.ExistingEmployeeId.HasValue)
        {
            if (identity.MatchedEmployeeId != request.ExistingEmployeeId) return (null, "The selected employee does not match this candidate in this client.");
            var existing = await EmployeeRepository.LoadRecruitmentEmployeeAsync(db, request.ExistingEmployeeId.Value, tx);
            if (existing is null || existing.ClientId != application.ClientId) return (null, "Employee was not found in this client.");
            if (!existing.IsActive) return (null, "Rehire the inactive employee from Employee Master before linking this candidate.");
            if (importReleasedForEss && (!SameIntakeName(existing.FirstName + existing.LastName, employee.FirstName + employee.LastName)
                || existing.WorkLocationId > 0 && employee.WorkLocationId > 0 && existing.WorkLocationId != employee.WorkLocationId))
                return (null, "This candidate's identity or posting differs from the matched Employee Master record.");
            employee = FillEmployeeBlanks(existing, employee);
        }
        var forms = await EmployeeAttributeRepository.ExchangeFormsAsync(db, application.ClientId, tx);
        List<EmployeeFieldInput> values;
        try { values = await EmployeeAttributeRepository.CandidateValuesAsync(db, application.ClientId, candidate.Id, application.Id, forms, tx); }
        catch (InvalidOperationException exception) { return (null, exception.Message); }
        employee.Id = await EmployeeRepository.SaveRecruitmentEmployeeAsync(db, tx, employee, user, application.ApplicationCode);
        var error = await EmployeeAttributeRepository.SaveExchangeAsync(db, tx, employee.Id, application.ClientId, forms, values, "RECRUITMENT", application.ApplicationCode, user.Id, allowIncomplete: true, fillBlanksOnly: true);
        if (error.Length > 0) return (null, error);
        await db.ExecuteAsync("UPDATE recruitment_candidates SET EmployeeId=@EmployeeId,ProfileStatus='Joined',UpdatedAt=UTC_TIMESTAMP() WHERE Id=@CandidateId; UPDATE recruitment_candidate_applications SET CurrentStage='Joined',CurrentStatus='Joined',JoinedEmployeeId=@EmployeeId,LastStageChangedAt=UTC_TIMESTAMP(),UpdatedAt=UTC_TIMESTAMP() WHERE Id=@ApplicationId; UPDATE person_activity_events SET EmployeeId=@EmployeeId WHERE CandidateId=@CandidateId AND EmployeeId IS NULL;", new { EmployeeId = employee.Id, CandidateId = candidate.Id, ApplicationId = applicationId }, tx);
        await db.ExecuteAsync("INSERT INTO recruitment_application_stage_history (ApplicationId,FromStage,ToStage,Reason,ChangedByUserId) VALUES (@Id,@From,'Joined','Converted to employee',@UserId)", new { Id = applicationId, From = application.CurrentStage, UserId = user.Id }, tx);
        await AddPositionTimelineAsync(db, application.PositionId, "Joined", $"{candidate.FirstName} {candidate.LastName} joined", employee.EmployeeCode, user.Id, tx);
        await WriteActivityAsync(db, application.ClientId, candidate.Id, employee.Id, "RECRUITMENT", "CANDIDATE_CONVERTED", "Candidate converted to employee", $"{employee.EmployeeCode} - {employee.FirstName} {employee.LastName}", "Employee", employee.Id.ToString(), user, transaction: tx);
        await RefreshPositionCountersAsync(db, application.PositionId, tx);
        await tx.CommitAsync();
        return (employee, "");
    }

    private static async Task<Employee> BuildConversionEmployeeAsync(MySqlConnection db, RecruitmentCandidateApplication application, RecruitmentCandidate candidate, ConvertCandidateToEmployeeRequest request)
    {
        var position = await db.QueryFirstAsync<RecruitmentOpenPosition>("SELECT * FROM recruitment_open_positions WHERE Id=@Id", new { Id = application.PositionId });
        var personal = new EmployeePersonalDetails { Mobile = candidate.Phone, Source = "Recruitment", SourceLocation = candidate.CurrentLocation };
        return new Employee
        {
            ClientId = application.ClientId,
            EmployeeCode = request.EmployeeCode.Trim(),
            FirstName = candidate.FirstName,
            LastName = candidate.LastName,
            Gender = request.Gender,
            DateOfJoining = request.DateOfJoining,
            WorkEmail = string.IsNullOrWhiteSpace(request.WorkEmail) ? candidate.Email : request.WorkEmail.Trim(),
            Department = string.IsNullOrWhiteSpace(request.Department) ? position.Department : request.Department,
            Designation = string.IsNullOrWhiteSpace(request.Designation) ? position.PositionTitle : request.Designation,
            Grade = request.Grade,
            WorkLocationId = request.WorkLocationId,
            ReportingManagerId = request.ReportingManagerId,
            ReportingManagerUserId = request.ReportingManagerUserId,
            PortalAccess = request.PortalAccess,
            SalaryStructureId = request.SalaryStructureId,
            AnnualCtc = request.AnnualCtc > 0 ? request.AnnualCtc : await LatestOfferCtcAsync(db, application.Id),
            SalaryJson = "{}",
            PersonalDetails = personal,
            PersonalJson = JsonSerializer.Serialize(personal),
            PaymentJson = "{}",
            IsActive = true
        };
    }

    public async Task<IEnumerable<PersonActivityEvent>> GetEmployee360Async(int employeeId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var clientId = await db.ExecuteScalarAsync<int?>("SELECT ClientId FROM employees WHERE Id=@Id", new { Id = employeeId });
        if (!clientId.HasValue || !CanAccessClient(user, clientId.Value)) return [];
        var selfServiceOnly = user.EmployeeId == employeeId
            && !user.Permissions.Contains("employees.view", StringComparer.OrdinalIgnoreCase)
            && !user.Permissions.Contains("employees.manage", StringComparer.OrdinalIgnoreCase)
            && !user.Permissions.Contains("settings.manage", StringComparer.OrdinalIgnoreCase);
        var events = (await db.QueryAsync<PersonActivityEvent>(@"SELECT p.*,COALESCE(u.DisplayName,u.Email,'System') ActorName FROM person_activity_events p LEFT JOIN authusers u ON u.Id=p.ActorUserId WHERE p.EmployeeId=@EmployeeId OR p.CandidateId IN (SELECT Id FROM recruitment_candidates WHERE EmployeeId=@EmployeeId) ORDER BY p.OccurredAt DESC,p.Id DESC", new { EmployeeId = employeeId })).ToList();
        events.AddRange(await db.QueryAsync<PersonActivityEvent>(@"SELECT id Id,client_id ClientId,NULL CandidateId,employee_id EmployeeId,'ATTENDANCE' ModuleCode,CONCAT('ATTENDANCE_',UPPER(action)) EventType,CONCAT('Attendance ',action) EventTitle,CONCAT(decision,' / ',validation_status,CASE WHEN reason='' THEN '' ELSE CONCAT(' / ',reason) END) EventSummary,'AttendancePunch' ResourceType,CAST(id AS CHAR) ResourceId,NULL ActorUserId,'Employee' ActorName,'Employee' Visibility,FALSE IsSensitive,'{}' MetadataJson,captured_at OccurredAt,created_at CreatedAt FROM employee_attendance_punches WHERE employee_id=@EmployeeId ORDER BY captured_at DESC LIMIT 250", new { EmployeeId = employeeId }));
        events.AddRange(await db.QueryAsync<PersonActivityEvent>(@"SELECT r.Id,r.ClientId,NULL CandidateId,r.EmployeeId,'LEAVE' ModuleCode,'LEAVE_REQUEST' EventType,CONCAT('Leave request - ',COALESCE(lt.Name,lt.Code,'Leave')) EventTitle,CONCAT(DATE_FORMAT(r.FromDate,'%d-%b-%Y'),' to ',DATE_FORMAT(r.ToDate,'%d-%b-%Y'),' / ',r.Status) EventSummary,'LeaveRequest' ResourceType,CAST(r.Id AS CHAR) ResourceId,NULL ActorUserId,'Employee' ActorName,'Employee' Visibility,FALSE IsSensitive,'{}' MetadataJson,r.CreatedAt OccurredAt,r.CreatedAt FROM essleaverequests r LEFT JOIN leave_types lt ON lt.Id=r.LeaveTypeId WHERE r.EmployeeId=@EmployeeId ORDER BY r.CreatedAt DESC LIMIT 250", new { EmployeeId = employeeId }));
        events.AddRange(await db.QueryAsync<PersonActivityEvent>(@"SELECT pe.Id,pe.ClientId,NULL CandidateId,pe.EmployeeId,'PAYROLL' ModuleCode,'PAYSLIP_GENERATED' EventType,CONCAT('Payroll - ',pr.PayPeriod) EventTitle,CONCAT('Net pay ',ROUND(pe.NetPay,2),' / ',pr.Status,' / ',pe.PaymentStatus) EventSummary,'PayRun' ResourceType,CAST(pe.PayRunId AS CHAR) ResourceId,NULL ActorUserId,'System' ActorName,'Employee' Visibility,FALSE IsSensitive,'{}' MetadataJson,pr.UpdatedAt OccurredAt,pr.UpdatedAt CreatedAt FROM payrunemployees pe JOIN payruns pr ON pr.Id=pe.PayRunId WHERE pe.EmployeeId=@EmployeeId AND pe.IsSkipped=FALSE ORDER BY pr.PayPeriod DESC,pr.Id DESC LIMIT 120", new { EmployeeId = employeeId }));
        if (selfServiceOnly)
            return events.Where(row => !row.IsSensitive && row.Visibility.Equals("Employee", StringComparison.OrdinalIgnoreCase)).OrderByDescending(row => row.OccurredAt).Take(1000);
        var audit = await db.QueryAsync<PersonActivityEvent>(@"SELECT Id,@ClientId ClientId,NULL CandidateId,@EmployeeId EmployeeId,'EMPLOYEE' ModuleCode,CONCAT('INFOTYPE_',InfotypeCode) EventType,CONCAT(ActionType,' - ',FieldName) EventTitle,CONCAT(COALESCE(OldValue,''),' -> ',COALESCE(NewValue,'')) EventSummary,'EmployeeAudit' ResourceType,CAST(Id AS CHAR) ResourceId,NULL ActorUserId,ChangedBy ActorName,'HR' Visibility,TRUE IsSensitive,'{}' MetadataJson,ChangedAt OccurredAt,ChangedAt CreatedAt FROM employee_audit_trail WHERE EmployeeId=@EmployeeId", new { ClientId = clientId.Value, EmployeeId = employeeId });
        events.AddRange(audit);
        var documentEvents = await db.QueryAsync<PersonActivityEvent>(@"SELECT l.id Id,l.client_id ClientId,NULL CandidateId,@EmployeeId EmployeeId,'DOCUMENTS' ModuleCode,CONCAT('DOCUMENT_',l.action) EventType,CONCAT('Document ',LOWER(l.action)) EventTitle,COALESCE(JSON_UNQUOTE(JSON_EXTRACT(l.metadata_json,'$.publicId')),'') EventSummary,'Attachment' ResourceType,COALESCE(CAST(l.attachment_id AS CHAR),'') ResourceId,l.actor_user_id ActorUserId,COALESCE(u.DisplayName,u.Email,'System') ActorName,'HR' Visibility,TRUE IsSensitive,l.metadata_json MetadataJson,l.created_at_utc OccurredAt,l.created_at_utc CreatedAt FROM attachment_audit_logs l LEFT JOIN authusers u ON u.Id=l.actor_user_id WHERE ((l.entity_type='EMPLOYEE' AND l.entity_id=@EmployeeId) OR (l.entity_type='CANDIDATE' AND l.entity_id IN (SELECT Id FROM recruitment_candidates WHERE EmployeeId=@EmployeeId))) AND l.success=TRUE", new { EmployeeId = employeeId });
        events.AddRange(documentEvents);
        return events.OrderByDescending(row => row.OccurredAt).ThenByDescending(row => row.Id).Take(1000);
    }

    public async Task<IEnumerable<RecruitmentAtsScoringProfile>> GetScoringProfilesAsync(AuthUser user, int? clientId)
    {
        await using var db = Db();
        await db.OpenAsync();
        var scope = user.ClientId ?? clientId;
        var rows = (await db.QueryAsync<RecruitmentAtsScoringProfile>(@"SELECT p.*,COALESCE(c.Name,'Global') ClientName FROM recruitment_ats_scoring_profiles p LEFT JOIN clients c ON c.Id=p.ClientId WHERE (@ClientId IS NULL OR p.ClientId=@ClientId OR p.ClientId=0) ORDER BY p.ClientId,p.IsDefault DESC,p.ProfileName", new { ClientId = scope })).ToList();
        await HydrateScoringProfilesAsync(db, rows);
        return rows;
    }

    public IReadOnlyList<RecruitmentAtsScoringCriterion> GetScoringCriterionCatalog() => DefaultScoringCriteria();

    public async Task<(RecruitmentAtsScoringProfile? Row, string Error)> SaveScoringProfileAsync(RecruitmentAtsScoringProfile row, AuthUser user)
    {
        row.ClientId = user.ClientId ?? row.ClientId;
        row.ProfileName = (row.ProfileName ?? "").Trim();
        row.PositionCategory = (row.PositionCategory ?? "").Trim();
        row.ScoringMethod = (row.ScoringMethod ?? "").Trim();
        row.ParserProvider = (row.ParserProvider ?? "").Trim();
        row.ScoringProvider = (row.ScoringProvider ?? "").Trim();
        row.ModelName = (row.ModelName ?? "").Trim();
        if (row.ClientId <= 0 || string.IsNullOrWhiteSpace(row.ProfileName)) return (null, "Client and profile name are required.");
        if (!CanAccessClient(user, row.ClientId)) return (null, "Scoring profile is outside your client scope.");
        if (row.ProfileName.Length > 180 || row.PositionCategory.Length > 120) return (null, "Profile name or position category is too long.");
        if (!row.ScoringMethod.Equals("RuleBased", StringComparison.OrdinalIgnoreCase) && !row.ScoringMethod.Equals("Hybrid", StringComparison.OrdinalIgnoreCase))
            return (null, "Only explainable rule-based or hybrid semantic scoring is supported.");
        if (!row.ParserProvider.Equals("BuiltIn", StringComparison.OrdinalIgnoreCase))
            return (null, "Only the secured built-in resume parser is currently supported.");
        row.ScoringMethod = row.EnableSemanticMatching || row.EnableAiScoring ? "Hybrid" : "RuleBased";
        row.ParserProvider = "BuiltIn";
        row.ScoringProvider = row.EnableAiScoring ? "BuiltInLocalGemini" : row.EnableSemanticMatching ? "BuiltInLocal" : "BuiltIn";
        row.ModelName = string.IsNullOrWhiteSpace(row.ModelName)
            ? row.EnableSemanticMatching ? "Deterministic-v2 + bge-micro-v2" : "Deterministic-v2"
            : row.ModelName;
        if (row.ModelName.Length > 120) return (null, "Model name cannot exceed 120 characters.");
        if (row.SemanticMinimumSimilarity is < .5m or > .95m)
            return (null, "Semantic matching threshold must be between 0.50 and 0.95.");
        var (criteria, criteriaError) = NormalizeScoringCriteria(row);
        if (!string.IsNullOrWhiteSpace(criteriaError)) return (null, criteriaError);
        if (row.MinimumShortlistScore is < 0 or > 100) return (null, "Minimum shortlist score must be between 0 and 100.");
        await using var db = Db();
        await db.OpenAsync();
        if (row.Id > 0)
        {
            var existingClientId = await db.ExecuteScalarAsync<int?>("SELECT ClientId FROM recruitment_ats_scoring_profiles WHERE Id=@Id", row);
            if (!existingClientId.HasValue || !CanAccessClient(user, existingClientId.Value)) return (null, "Scoring profile was not found.");
            if (existingClientId.Value != row.ClientId) return (null, "A scoring profile's client cannot be changed after creation.");
        }
        var duplicate = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_ats_scoring_profiles WHERE Id<>@Id AND ClientId=@ClientId AND ProfileName=@ProfileName AND PositionCategory=@PositionCategory", row);
        if (duplicate > 0) return (null, "A scoring profile with the same name and position category already exists for this client.");
        await using var transaction = await db.BeginTransactionAsync();
        if (row.IsDefault) await db.ExecuteAsync("UPDATE recruitment_ats_scoring_profiles SET IsDefault=FALSE WHERE ClientId=@ClientId", row, transaction);
        if (row.Id <= 0)
            row.Id = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_ats_scoring_profiles (ClientId,ProfileName,PositionCategory,ScoringMethod,MinimumShortlistScore,AutoScoreOnResumeUpload,AllowManualOverride,ParserProvider,ScoringProvider,ModelName,EnableSemanticMatching,SemanticMinimumSimilarity,EnableAiScoring,VersionNumber,IsDefault,IsActive) VALUES (@ClientId,@ProfileName,@PositionCategory,@ScoringMethod,@MinimumShortlistScore,@AutoScoreOnResumeUpload,@AllowManualOverride,@ParserProvider,@ScoringProvider,@ModelName,@EnableSemanticMatching,@SemanticMinimumSimilarity,@EnableAiScoring,1,@IsDefault,@IsActive);SELECT LAST_INSERT_ID();", new { row.ClientId, ProfileName = row.ProfileName.Trim(), PositionCategory = row.PositionCategory.Trim(), row.ScoringMethod, row.MinimumShortlistScore, row.AutoScoreOnResumeUpload, row.AllowManualOverride, row.ParserProvider, row.ScoringProvider, row.ModelName, row.EnableSemanticMatching, row.SemanticMinimumSimilarity, row.EnableAiScoring, row.IsDefault, row.IsActive }, transaction);
        else
            await db.ExecuteAsync(@"UPDATE recruitment_ats_scoring_profiles SET ProfileName=@ProfileName,PositionCategory=@PositionCategory,ScoringMethod=@ScoringMethod,MinimumShortlistScore=@MinimumShortlistScore,AutoScoreOnResumeUpload=@AutoScoreOnResumeUpload,AllowManualOverride=@AllowManualOverride,ParserProvider=@ParserProvider,ScoringProvider=@ScoringProvider,ModelName=@ModelName,EnableSemanticMatching=@EnableSemanticMatching,SemanticMinimumSimilarity=@SemanticMinimumSimilarity,EnableAiScoring=@EnableAiScoring,VersionNumber=VersionNumber+1,IsDefault=@IsDefault,IsActive=@IsActive,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id AND ClientId=@ClientId", new { row.Id, row.ClientId, ProfileName = row.ProfileName.Trim(), PositionCategory = row.PositionCategory.Trim(), row.ScoringMethod, row.MinimumShortlistScore, row.AutoScoreOnResumeUpload, row.AllowManualOverride, row.ParserProvider, row.ScoringProvider, row.ModelName, row.EnableSemanticMatching, row.SemanticMinimumSimilarity, row.EnableAiScoring, row.IsDefault, row.IsActive }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_ats_profile_criteria WHERE ScoringProfileId=@Id", new { row.Id }, transaction);
        foreach (var criterion in criteria)
            await db.ExecuteAsync(@"INSERT INTO recruitment_ats_profile_criteria (ScoringProfileId,CriterionCode,CriterionLabel,EvaluationType,Weight,DisplayOrder,IsActive) VALUES (@ScoringProfileId,@CriterionCode,@CriterionLabel,@EvaluationType,@Weight,@DisplayOrder,@IsActive)", new { ScoringProfileId = row.Id, criterion.CriterionCode, criterion.CriterionLabel, criterion.EvaluationType, criterion.Weight, criterion.DisplayOrder, criterion.IsActive }, transaction);
        await transaction.CommitAsync();
        var saved = await db.QueryFirstAsync<RecruitmentAtsScoringProfile>("SELECT * FROM recruitment_ats_scoring_profiles WHERE Id=@Id", new { row.Id });
        await HydrateScoringProfilesAsync(db, [saved]);
        return (saved, "");
    }

    public async Task<(bool Ok, string Error)> DeleteScoringProfileAsync(long id, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var row = await db.QueryFirstOrDefaultAsync<RecruitmentAtsScoringProfile>("SELECT * FROM recruitment_ats_scoring_profiles WHERE Id=@Id", new { Id = id });
        if (row is null || !CanAccessClient(user, row.ClientId)) return (false, "ATS scoring profile was not found.");
        var pipelineReferences = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_stage_ats_configurations WHERE ScoringProfileId=@Id", new { Id = id });
        if (pipelineReferences > 0)
            return (false, $"This profile is used by {pipelineReferences} pipeline stage(s). Select another ATS profile on those stages before deleting it.");

        await using var transaction = await db.BeginTransactionAsync();
        await db.ExecuteAsync("UPDATE recruitment_settings SET DefaultAtsScoringProfileId=NULL WHERE DefaultAtsScoringProfileId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("UPDATE recruitment_requisitions SET AtsScoringProfileId=NULL WHERE AtsScoringProfileId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("UPDATE recruitment_open_positions SET AtsScoringProfileId=NULL WHERE AtsScoringProfileId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("UPDATE recruitment_application_scores SET ScoringProfileId=NULL WHERE ScoringProfileId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_ats_profile_criteria WHERE ScoringProfileId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_ats_scoring_profiles WHERE Id=@Id", new { Id = id }, transaction);
        await transaction.CommitAsync();
        await WriteRecruitmentAuditAsync(db, "RecruitmentAtsScoringProfile", id, "Delete", user.Id, new { row.ProfileName, row.ClientId });
        return (true, "");
    }

    public async Task<IEnumerable<RecruitmentSkill>> GetSkillsAsync(AuthUser user, int? clientId)
    {
        await using var db = Db();
        await db.OpenAsync();
        var scope = user.ClientId ?? clientId;
        var rows = (await db.QueryAsync<RecruitmentSkill>(@"SELECT s.*,COALESCE(c.Name,'Global') ClientName FROM recruitment_skills s LEFT JOIN clients c ON c.Id=s.ClientId WHERE (@ClientId IS NULL OR s.ClientId IN (0,@ClientId)) ORDER BY s.Category,s.SkillName", new { ClientId = scope })).ToList();
        if (rows.Count == 0) return rows;
        var aliases = (await db.QueryAsync<SkillAliasListRow>("SELECT SkillId,AliasName FROM recruitment_skill_aliases WHERE SkillId IN @Ids ORDER BY SkillId,AliasName", new { Ids = rows.Select(row => row.Id).ToArray() }))
            .ToLookup(row => row.SkillId, row => row.AliasName);
        foreach (var item in rows) item.Aliases = aliases[item.Id].ToList();
        return rows;
    }

    public async Task<(RecruitmentSkill? Row, string Error)> SaveSkillAsync(RecruitmentSkill row, AuthUser user)
    {
        row.ClientId = user.ClientId ?? row.ClientId;
        if (string.IsNullOrWhiteSpace(row.SkillName)) return (null, "Skill name is required.");
        if (!CanAccessClient(user, row.ClientId) && row.ClientId != 0) return (null, "Skill is outside your client scope.");
        row.SkillCode = string.IsNullOrWhiteSpace(row.SkillCode) ? NormalizeCode(row.SkillName) : NormalizeCode(row.SkillCode);
        row.SkillName = row.SkillName.Trim();
        row.Category = (row.Category ?? "").Trim();
        var aliases = (row.Aliases ?? [])
            .Select(value => (value ?? "").Trim())
            .Where(value => value.Length > 0)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
        if (row.SkillName.Length > 180 || row.Category.Length > 120 || aliases.Any(alias => alias.Length > 180))
            return (null, "Skill name, category or alias exceeds the supported length.");
        var aliasRows = aliases
            .Select(alias => new { Alias = alias, Normalized = NormalizeSearch(alias) })
            .Where(alias => alias.Normalized.Length > 0)
            .GroupBy(alias => alias.Normalized, StringComparer.OrdinalIgnoreCase)
            .Select(group => group.First())
            .ToList();
        if (aliasRows.Count > 100) return (null, "A skill can have at most 100 aliases.");
        if (string.IsNullOrWhiteSpace(row.SkillCode) || row.SkillCode.Length > 100)
            return (null, "Skill code could not be normalized or exceeds 100 characters.");
        await using var db = Db();
        await db.OpenAsync();
        await using var transaction = await db.BeginTransactionAsync();
        if (row.Id <= 0)
            row.Id = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_skills (ClientId,SkillCode,SkillName,Category,IsActive) VALUES (@ClientId,@SkillCode,@SkillName,@Category,@IsActive) ON DUPLICATE KEY UPDATE Id=LAST_INSERT_ID(Id),SkillName=VALUES(SkillName),Category=VALUES(Category),IsActive=VALUES(IsActive);SELECT LAST_INSERT_ID();", row, transaction);
        else
        {
            var allowed = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_skills WHERE Id=@Id AND ClientId=@ClientId", row, transaction);
            if (allowed == 0)
            {
                await transaction.RollbackAsync();
                return (null, "Skill was not found in your permitted client scope.");
            }
            await db.ExecuteAsync("UPDATE recruitment_skills SET SkillCode=@SkillCode,SkillName=@SkillName,Category=@Category,IsActive=@IsActive,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id AND ClientId=@ClientId", row, transaction);
        }
        await db.ExecuteAsync("DELETE FROM recruitment_skill_aliases WHERE SkillId=@Id", row, transaction);
        foreach (var alias in aliasRows)
            await db.ExecuteAsync("INSERT INTO recruitment_skill_aliases (SkillId,AliasName,NormalizedAlias) VALUES (@SkillId,@Alias,@Normalized)", new { SkillId = row.Id, alias.Alias, alias.Normalized }, transaction);
        await transaction.CommitAsync();
        return ((await GetSkillsAsync(user, row.ClientId)).FirstOrDefault(value => value.Id == row.Id), "");
    }

    public async Task<(bool Ok, string Error)> DeleteSkillAsync(long id, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var row = await db.QueryFirstOrDefaultAsync<RecruitmentSkill>("SELECT * FROM recruitment_skills WHERE Id=@Id", new { Id = id });
        if (row is null || (!CanAccessClient(user, row.ClientId) && row.ClientId != 0))
            return (false, "Recruitment skill was not found.");
        if (row.ClientId == 0 && user.ClientId.HasValue)
            return (false, "Only an organization administrator can delete a global skill.");

        await using var transaction = await db.BeginTransactionAsync();
        // Historical JD and resume evidence keeps its denormalized skill name while the dictionary link is removed.
        await db.ExecuteAsync("UPDATE recruitment_jd_skill_requirements SET SkillId=NULL WHERE SkillId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("UPDATE recruitment_resume_skills SET SkillId=NULL WHERE SkillId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("UPDATE recruitment_candidate_skills SET SkillId=NULL WHERE SkillId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_skill_aliases WHERE SkillId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_skills WHERE Id=@Id", new { Id = id }, transaction);
        await transaction.CommitAsync();
        await WriteRecruitmentAuditAsync(db, "RecruitmentSkill", id, "Delete", user.Id, new { row.SkillName, row.ClientId });
        return (true, "");
    }

    public async Task<(bool Ok, string Error)> DeleteApplicationAsync(long applicationId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var application = await db.QueryFirstOrDefaultAsync<RecruitmentCandidateApplication>(
            "SELECT * FROM recruitment_candidate_applications WHERE Id=@Id", new { Id = applicationId });
        if (application is null || !CanAccessClient(user, application.ClientId))
            return (false, "Application was not found in your permitted scope.");
        var guardError = await ValidateApplicationDeletionAsync(db, [applicationId]);
        if (guardError.Length > 0) return (false, guardError);

        await using var transaction = await db.BeginTransactionAsync();
        await DeleteApplicationsAsync(db, transaction, [applicationId]);
        await transaction.CommitAsync();
        await RefreshPositionCountersAsync(db, application.PositionId);
        await WriteRecruitmentAuditAsync(db, "RecruitmentApplication", applicationId, "Delete", user.Id, new
        {
            application.ApplicationCode,
            application.CandidateId,
            application.PositionId,
            application.ClientId
        });
        return (true, "");
    }

    public async Task<(bool Ok, string Error)> DeleteApplicationCompletelyAsync(
        long applicationId,
        AuthUser user,
        string ipAddress,
        string userAgent,
        CancellationToken cancellationToken = default)
    {
        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var application = await db.QueryFirstOrDefaultAsync<RecruitmentCandidateApplication>(
            "SELECT * FROM recruitment_candidate_applications WHERE Id=@Id", new { Id = applicationId });
        if (application is null || !CanAccessClient(user, application.ClientId))
            return (false, "Application was not found in your permitted scope.");

        var candidateApplicationCount = await db.ExecuteScalarAsync<int>(
            "SELECT COUNT(*) FROM recruitment_candidate_applications WHERE CandidateId=@CandidateId",
            new { application.CandidateId });
        if (candidateApplicationCount == 1)
            return await DeleteCandidateAsync(application.CandidateId, user, ipAddress, userAgent, cancellationToken);

        return await DeleteApplicationAsync(applicationId, user);
    }

    public async Task<(bool Ok, string Error)> DeleteCandidateAsync(
        long candidateId,
        AuthUser user,
        string ipAddress,
        string userAgent,
        CancellationToken cancellationToken = default)
    {
        await using var db = Db();
        await db.OpenAsync();
        var candidate = await CandidateByIdAsync(db, candidateId);
        if (candidate is null || !await CanAccessCandidateAsync(db, user, candidate))
            return (false, "Candidate was not found in your permitted scope.");
        if (candidate.EmployeeId.HasValue || candidate.ProfileStatus.Equals("Joined", StringComparison.OrdinalIgnoreCase))
            return (false, "An employee-converted candidate cannot be deleted. Retain the recruitment audit and use the employee lifecycle controls.");
        if (await RecruitmentDocumentRepository.ReferenceCountAsync(db, "CandidateId", candidateId) > 0)
            return (false, "This profile has employee-list source data and draft-letter inputs. Archive it to retain that audit instead of deleting it.");

        var applications = (await db.QueryAsync<RecruitmentCandidateApplication>(
            "SELECT * FROM recruitment_candidate_applications WHERE CandidateId=@CandidateId ORDER BY Id",
            new { CandidateId = candidateId })).ToList();
        var applicationIds = applications.Select(row => row.Id).ToArray();
        var guardError = await ValidateApplicationDeletionAsync(db, applicationIds);
        if (guardError.Length > 0) return (false, guardError);

        var candidateReferences = await db.ExecuteScalarAsync<int>(@"SELECT
(SELECT COUNT(*) FROM recruitment_profile_submission_batch_items WHERE CandidateId=@CandidateId)", new { CandidateId = candidateId });
        if (candidateReferences > 0)
            return (false, "This candidate is part of a profile-forwarding batch and must be retained for audit.");

        var attachmentIds = (await db.QueryAsync<string>(@"SELECT CAST(public_id AS CHAR) FROM entity_attachments
WHERE entity_type='CANDIDATE' AND entity_id=@CandidateId AND is_deleted=FALSE", new { CandidateId = candidateId })).ToList();
        foreach (var value in attachmentIds)
        {
            if (!Guid.TryParse(value, out var publicId)) continue;
            var (deleted, attachmentError) = await attachments.PurgeAsync(publicId, user, ipAddress, userAgent, cancellationToken);
            if (!deleted) return (false, attachmentError ?? "A candidate document could not be safely deleted.");
        }

        await using var transaction = await db.BeginTransactionAsync();
        if (applicationIds.Length > 0) await DeleteApplicationsAsync(db, transaction, applicationIds);
        await db.ExecuteAsync("DELETE FROM form_submissions WHERE CandidateId=@CandidateId", new { CandidateId = candidateId }, transaction);
        await db.ExecuteAsync("UPDATE recruitment_employee_referrals SET CandidateId=NULL,ApplicationId=NULL WHERE CandidateId=@CandidateId", new { CandidateId = candidateId }, transaction);
        await db.ExecuteAsync("UPDATE external_portal_subjects SET CandidateId=NULL WHERE CandidateId=@CandidateId", new { CandidateId = candidateId }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_resume_skills WHERE ResumeId IN (SELECT Id FROM recruitment_candidate_resumes WHERE CandidateId=@CandidateId)", new { CandidateId = candidateId }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_resume_sections WHERE ResumeId IN (SELECT Id FROM recruitment_candidate_resumes WHERE CandidateId=@CandidateId)", new { CandidateId = candidateId }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_resume_parse_facts WHERE ResumeId IN (SELECT Id FROM recruitment_candidate_resumes WHERE CandidateId=@CandidateId)", new { CandidateId = candidateId }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_resume_parser_runs WHERE ResumeId IN (SELECT Id FROM recruitment_candidate_resumes WHERE CandidateId=@CandidateId)", new { CandidateId = candidateId }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_candidate_resumes WHERE CandidateId=@CandidateId", new { CandidateId = candidateId }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_candidate_skills WHERE CandidateId=@CandidateId", new { CandidateId = candidateId }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_candidate_experience WHERE CandidateId=@CandidateId", new { CandidateId = candidateId }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_candidate_education WHERE CandidateId=@CandidateId", new { CandidateId = candidateId }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_candidate_certifications WHERE CandidateId=@CandidateId", new { CandidateId = candidateId }, transaction);
        await db.ExecuteAsync("DELETE FROM person_activity_events WHERE CandidateId=@CandidateId", new { CandidateId = candidateId }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_candidates WHERE Id=@CandidateId", new { CandidateId = candidateId }, transaction);
        await transaction.CommitAsync();

        foreach (var positionId in applications.Select(row => row.PositionId).Distinct())
            await RefreshPositionCountersAsync(db, positionId);
        await WriteRecruitmentAuditAsync(db, "RecruitmentCandidate", candidateId, "Delete", user.Id, new
        {
            candidate.CandidateCode,
            candidate.ClientId,
            ApplicationsDeleted = applications.Count,
            DocumentsPurged = attachmentIds.Count
        });
        resumeParser.ForgetLearning(candidate.ClientId, candidateId);
        return (true, "");
    }

    private static async Task<string> ValidateApplicationDeletionAsync(MySqlConnection db, long[] applicationIds)
    {
        if (applicationIds.Length == 0) return "";
        var converted = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_candidate_applications
WHERE Id IN @Ids AND (JoinedEmployeeId IS NOT NULL OR CurrentStage='Joined')", new { Ids = applicationIds });
        if (converted > 0) return "Joined or employee-converted applications cannot be deleted.";

        var businessRecords = await db.QueryFirstAsync<(int Interviews, int Offers, int ProcessDocuments, int ProfileBatches)>(@"SELECT
(SELECT COUNT(*) FROM recruitment_interviews WHERE ApplicationId IN @Ids) Interviews,
(SELECT COUNT(*) FROM recruitment_offers WHERE ApplicationId IN @Ids) Offers,
(SELECT COUNT(*) FROM recruitment_process_documents WHERE ApplicationId IN @Ids) ProcessDocuments,
(SELECT COUNT(*) FROM recruitment_profile_submission_batch_items WHERE ApplicationId IN @Ids) ProfileBatches", new { Ids = applicationIds });
        var blockers = new List<string>();
        if (businessRecords.Interviews > 0) blockers.Add($"{businessRecords.Interviews} linked interview(s)");
        if (businessRecords.Offers > 0) blockers.Add($"{businessRecords.Offers} linked offer/pre-onboarding record(s)");
        if (businessRecords.ProcessDocuments > 0) blockers.Add($"{businessRecords.ProcessDocuments} linked signed/process document(s)");
        if (businessRecords.ProfileBatches > 0) blockers.Add($"{businessRecords.ProfileBatches} linked profile-forwarding batch item(s)");
        if (blockers.Count > 0)
            return $"Delete blocking records first: {string.Join("; ", blockers)}.";

        return "";
    }

    private static async Task DeleteApplicationsAsync(
        MySqlConnection db,
        MySqlTransaction transaction,
        long[] applicationIds)
    {
        if (applicationIds.Length == 0) return;
        var scoreIds = (await db.QueryAsync<long>(
            "SELECT Id FROM recruitment_application_scores WHERE ApplicationId IN @Ids",
            new { Ids = applicationIds }, transaction)).ToArray();
        var stageIds = (await db.QueryAsync<long>(
            "SELECT Id FROM recruitment_application_stage_instances WHERE ApplicationId IN @Ids",
            new { Ids = applicationIds }, transaction)).ToArray();
        var executionIds = stageIds.Length == 0
            ? []
            : (await db.QueryAsync<long>(
                "SELECT Id FROM recruitment_stage_action_executions WHERE StageInstanceId IN @Ids",
                new { Ids = stageIds }, transaction)).ToArray();
        var workflowInstanceIds = (await db.QueryAsync<long>(@"SELECT WorkflowInstanceId FROM recruitment_stage_action_executions
WHERE ApplicationId IN @Ids AND WorkflowInstanceId IS NOT NULL
UNION
SELECT WorkflowInstanceId FROM recruitment_pipeline_transition_requests
WHERE ApplicationId IN @Ids AND WorkflowInstanceId IS NOT NULL",
            new { Ids = applicationIds }, transaction)).Distinct().ToArray();

        if (executionIds.Length > 0)
            await db.ExecuteAsync("DELETE FROM recruitment_stage_action_notification_deliveries WHERE StageActionExecutionId IN @Ids", new { Ids = executionIds }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_candidate_action_sessions WHERE ApplicationId IN @Ids", new { Ids = applicationIds }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_pipeline_transition_requests WHERE ApplicationId IN @Ids", new { Ids = applicationIds }, transaction);
        if (stageIds.Length > 0)
        {
            await db.ExecuteAsync("DELETE FROM recruitment_stage_action_executions WHERE StageInstanceId IN @Ids", new { Ids = stageIds }, transaction);
            await db.ExecuteAsync("DELETE FROM recruitment_stage_pause_periods WHERE StageInstanceId IN @Ids", new { Ids = stageIds }, transaction);
            await db.ExecuteAsync("DELETE FROM recruitment_stage_events WHERE StageInstanceId IN @Ids", new { Ids = stageIds }, transaction);
        }
        await db.ExecuteAsync("UPDATE recruitment_candidate_applications SET PipelineInstanceId=NULL,CurrentPipelineStageInstanceId=NULL WHERE Id IN @Ids", new { Ids = applicationIds }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_application_stage_instances WHERE ApplicationId IN @Ids", new { Ids = applicationIds }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_application_pipeline_instances WHERE ApplicationId IN @Ids", new { Ids = applicationIds }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_ats_scoring_jobs WHERE ApplicationId IN @Ids", new { Ids = applicationIds }, transaction);
        if (scoreIds.Length > 0)
        {
            await db.ExecuteAsync("DELETE FROM recruitment_application_score_components WHERE ApplicationScoreId IN @Ids", new { Ids = scoreIds }, transaction);
            await db.ExecuteAsync("DELETE FROM recruitment_application_score_skill_matches WHERE ApplicationScoreId IN @Ids", new { Ids = scoreIds }, transaction);
            await db.ExecuteAsync("DELETE FROM recruitment_application_score_evidence WHERE ApplicationScoreId IN @Ids", new { Ids = scoreIds }, transaction);
            await db.ExecuteAsync("DELETE FROM recruitment_application_score_position_snapshots WHERE ApplicationScoreId IN @Ids", new { Ids = scoreIds }, transaction);
        }
        await db.ExecuteAsync("DELETE FROM recruitment_application_scores WHERE ApplicationId IN @Ids", new { Ids = applicationIds }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_candidate_checklist_items WHERE ApplicationId IN @Ids", new { Ids = applicationIds }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_application_stage_history WHERE ApplicationId IN @Ids", new { Ids = applicationIds }, transaction);
        // Public application-form submissions are owned by the application intake. Their child values,
        // selected options, lookup values, events and links cascade from form_submissions. Uploaded
        // resumes remain safe because completed intake promotes the attachment itself to CANDIDATE ownership.
        await db.ExecuteAsync("DELETE FROM form_submissions WHERE ApplicationId IN @Ids", new { Ids = applicationIds }, transaction);
        await db.ExecuteAsync("UPDATE recruitment_employee_referrals SET ApplicationId=NULL WHERE ApplicationId IN @Ids", new { Ids = applicationIds }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_candidate_applications WHERE Id IN @Ids", new { Ids = applicationIds }, transaction);
        if (workflowInstanceIds.Length > 0)
        {
            // These instances were created exclusively for the deleted application's stage actions
            // or transition requests. Workflow masters/stages remain untouched for future transactions.
            await db.ExecuteAsync("DELETE FROM ResourceStates WHERE WorkflowInstanceId IN @Ids", new { Ids = workflowInstanceIds }, transaction);
            await db.ExecuteAsync("DELETE FROM workflowhistory WHERE InstanceId IN @Ids", new { Ids = workflowInstanceIds }, transaction);
            await db.ExecuteAsync("DELETE FROM workflowtasks WHERE InstanceId IN @Ids", new { Ids = workflowInstanceIds }, transaction);
            await db.ExecuteAsync("DELETE FROM workflowinstances WHERE Id IN @Ids", new { Ids = workflowInstanceIds }, transaction);
        }
    }

    public async Task<RecruitmentEmployeeReferral> LinkReferralAsync(RecruitmentEmployeeReferral referral, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var position = await db.QueryFirstAsync<RecruitmentOpenPosition>("SELECT * FROM recruitment_open_positions WHERE Id=@Id", new { Id = referral.PositionId });
        var normalizedEmail = NormalizeEmail(referral.CandidateEmail);
        var normalizedPhone = NormalizePhone(referral.CandidatePhone);
        var candidateId = await db.ExecuteScalarAsync<long?>(@"SELECT Id FROM recruitment_candidates WHERE ProfileStatus<>'Archived'
AND ((@Email<>'' AND NormalizedEmail=@Email)
 OR (@Phone<>'' AND (NormalizedPhone=@Phone OR (LENGTH(@Phone)>=10 AND RIGHT(NormalizedPhone,10)=RIGHT(@Phone,10)))))
ORDER BY ClientId=@ClientId DESC,Id LIMIT 1", new { Email = normalizedEmail, Phone = normalizedPhone, position.ClientId });
        if (!candidateId.HasValue)
        {
            var names = SplitName(referral.CandidateName);
            var saved = await SaveCandidateAsync(new SaveRecruitmentCandidate
            {
                ClientId = position.ClientId,
                FirstName = names.FirstName,
                LastName = names.LastName,
                Email = referral.CandidateEmail,
                Phone = referral.CandidatePhone,
                SourceType = "Employee Referral",
                SourceReferenceId = referral.Id,
                ConsentStatus = "Pending"
            }, user);
            candidateId = saved.Row?.Id;
        }
        if (!candidateId.HasValue) return referral;
        await db.ExecuteAsync("UPDATE recruitment_employee_referrals SET CandidateId=@CandidateId,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { CandidateId = candidateId, referral.Id });
        var features = await FeatureSettingsAsync(db, position.ClientId);
        (RecruitmentCandidateApplication? Row, string Error) application = (null, "");
        if (features.AutoCreateApplicationFromReferral)
            application = await CreateApplicationAsync(new SaveCandidateApplication { CandidateId = candidateId.Value, PositionId = referral.PositionId, SourceType = "Employee Referral", SourceReferenceId = referral.Id }, user);
        await db.ExecuteAsync("UPDATE recruitment_employee_referrals SET CandidateId=@CandidateId,ApplicationId=@ApplicationId,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { CandidateId = candidateId, ApplicationId = application.Row?.Id, referral.Id });
        referral.CandidateId = candidateId.Value;
        referral.ApplicationId = application.Row?.Id;
        return referral;
    }

    private async Task<RecruitmentCandidateResume> RegisterResumeAsync(
        MySqlConnection db,
        RecruitmentCandidate candidate,
        EntityAttachment attachment,
        ResumeParseResult parse,
        AuthUser user,
        bool suppressAutoScoring = false,
        long? recoveryApplicationId = null,
        long? expectedResumeId = null,
        long? replacementApplicationId = null)
    {
        await using var transaction = await db.BeginTransactionAsync();
        if (recoveryApplicationId.HasValue)
        {
            var current = await db.QuerySingleOrDefaultAsync<long?>(@"SELECT ResumeId FROM recruitment_candidate_applications
WHERE Id=@Id AND CandidateId=@CandidateId FOR UPDATE", new { Id = recoveryApplicationId.Value, CandidateId = candidate.Id }, transaction);
            if (current != expectedResumeId) throw new InvalidOperationException("The application's resume changed during recovery.");
        }
        var id = await RegisterResumeAttachmentAsync(db, transaction, candidate.Id, attachment.PublicId, attachment.VersionNumber, parse);
        await db.ExecuteAsync(@"INSERT INTO recruitment_resume_parser_runs (ResumeId,ParserName,ParserVersion,ParseStatus,ExtractedCharacterCount,ExtractedLineCount,ErrorMessage,StartedAt,CompletedAt) VALUES (@ResumeId,@ParserName,@ParserVersion,@Status,@CharacterCount,@LineCount,@Error,UTC_TIMESTAMP(),UTC_TIMESTAMP())", new { ResumeId = id, ParserName = parse.ParserName, ParserVersion = parse.ParserVersion, Status = parse.Status, CharacterCount = parse.Facts.CharacterCount, LineCount = parse.Facts.LineCount, Error = parse.Error }, transaction);
        await db.ExecuteAsync(@"INSERT INTO recruitment_resume_parse_facts (ResumeId,ExtractedEmail,ExtractedPhone,CharacterCount,LineCount,LanguageCode,SummaryText,TotalExperienceMonths) VALUES (@ResumeId,@Email,@Phone,@CharacterCount,@LineCount,@LanguageCode,@SummaryText,@TotalExperienceMonths) ON DUPLICATE KEY UPDATE ExtractedEmail=VALUES(ExtractedEmail),ExtractedPhone=VALUES(ExtractedPhone),CharacterCount=VALUES(CharacterCount),LineCount=VALUES(LineCount),LanguageCode=VALUES(LanguageCode),SummaryText=VALUES(SummaryText),TotalExperienceMonths=VALUES(TotalExperienceMonths),UpdatedAt=UTC_TIMESTAMP()", new { ResumeId = id, Email = parse.Facts.Email, Phone = parse.Facts.Phone, CharacterCount = parse.Facts.CharacterCount, LineCount = parse.Facts.LineCount, LanguageCode = parse.Facts.LanguageCode, SummaryText = parse.Facts.SummaryText, parse.Facts.TotalExperienceMonths }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_resume_sections WHERE ResumeId=@ResumeId;DELETE FROM recruitment_resume_skills WHERE ResumeId=@ResumeId;", new { ResumeId = id }, transaction);
        await InsertResumeSectionsAsync(db, transaction, id, parse.Sections);
        if (parse.Status == "Parsed")
        {
            await db.ExecuteAsync("DELETE FROM recruitment_candidate_skills WHERE CandidateId=@CandidateId AND Source='Resume'", new { CandidateId = candidate.Id }, transaction);
            await ExtractCandidateSkillsAsync(db, candidate, id, parse.Text, transaction, parse.Facts.Skills);
            var profileReviewed = await db.ExecuteScalarAsync<bool>(@"SELECT EXISTS(SELECT 1 FROM recruitment_audit
WHERE EntityType='RecruitmentCandidate' AND EntityId=@Id AND Action IN ('Updated','Resume reviewed'))", new { Id = candidate.Id }, transaction);
            if (!profileReviewed || parse.ParserName.Contains("HumanReviewed", StringComparison.OrdinalIgnoreCase))
            {
                await ApplyParsedContactAsync(db, candidate, parse.Facts, transaction);
                await ApplyParsedProfileSectionsAsync(db, candidate.Id, parse.Facts, transaction);
            }
        }
        var linkedApplicationId = recoveryApplicationId ?? replacementApplicationId;
        if (linkedApplicationId.HasValue)
        {
            await db.ExecuteAsync(@"UPDATE recruitment_candidate_applications SET ResumeId=@ResumeId,UpdatedAt=UTC_TIMESTAMP()
WHERE Id=@Id AND CandidateId=@CandidateId", new { ResumeId = id, Id = linkedApplicationId.Value, CandidateId = candidate.Id }, transaction);
            await db.ExecuteAsync("UPDATE recruitment_application_scores SET IsCurrent=FALSE WHERE ApplicationId=@Id AND IsCurrent=TRUE",
                new { Id = linkedApplicationId.Value }, transaction);
            await db.ExecuteAsync(@"UPDATE recruitment_ats_scoring_jobs SET Status='Cancelled',LastError='Resume replaced; reassessment required.',UpdatedAt=UTC_TIMESTAMP()
WHERE ApplicationId=@Id AND Status IN ('Queued','Retry','Processing')", new { Id = linkedApplicationId.Value }, transaction);
        }
        await transaction.CommitAsync();
        await WriteActivityAsync(db, candidate.ClientId, candidate.Id, candidate.EmployeeId, "RECRUITMENT", "RESUME_UPLOADED", parse.Status == "Disabled" ? "Resume uploaded" : "Resume uploaded and parsed", $"{attachment.OriginalFileName} / {parse.Status}", "CandidateResume", id.ToString(), user);
        if (parse.Status == "Parsed" && !suppressAutoScoring)
        {
            var applications = await db.QueryAsync<long>("SELECT Id FROM recruitment_candidate_applications WHERE CandidateId=@CandidateId AND CurrentStage NOT IN ('Rejected','Withdrawn','Joined')", new { CandidateId = candidate.Id });
            foreach (var applicationId in applications) await QueueApplicationScoreAsync(db, applicationId, user, false);
        }
        var result = await db.QueryFirstAsync<RecruitmentCandidateResume>($"{ResumeSummarySelect} WHERE r.Id=@Id", new { Id = id });
        await HydrateResumeIntelligenceAsync(db, [result]);
        return result;
    }

    private async Task PurgeSupersededResumeFilesAsync(
        long candidateId,
        Guid retainedPublicId,
        AuthUser user,
        string ipAddress,
        string userAgent,
        CancellationToken cancellationToken)
    {
        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var publicIds = (await db.QueryAsync<string>(@"SELECT DISTINCT CAST(attachment.public_id AS CHAR)
FROM recruitment_candidate_resumes resume
JOIN entity_attachments attachment ON attachment.public_id=CAST(resume.AttachmentPublicId AS CHAR(36))
WHERE resume.CandidateId=@CandidateId AND attachment.is_deleted=FALSE
  AND attachment.public_id<>@RetainedPublicId
  AND NOT EXISTS(SELECT 1 FROM recruitment_candidate_applications applicationRow WHERE applicationRow.ResumeId=resume.Id)",
            new { CandidateId = candidateId, RetainedPublicId = retainedPublicId.ToString() })).ToList();
        foreach (var value in publicIds)
        {
            if (!Guid.TryParse(value, out var publicId)) continue;
            var (purged, error) = await attachments.PurgeAsync(publicId, user, ipAddress, userAgent, cancellationToken);
            if (!purged)
                logger.LogWarning("Superseded resume {PublicId} for candidate {CandidateId} could not be purged: {Error}", publicId, candidateId, error);
        }
    }

    private static async Task<long?> QueueApplicationScoreAsync(MySqlConnection db, long applicationId, AuthUser user, bool force, MySqlTransaction? transaction = null)
    {
        var existing = await db.ExecuteScalarAsync<long?>(@"SELECT Id FROM recruitment_ats_scoring_jobs
WHERE ApplicationId=@ApplicationId AND Status IN ('Queued','Retry','Processing')
ORDER BY Id DESC LIMIT 1", new { ApplicationId = applicationId }, transaction);
        if (existing.HasValue)
        {
            if (force)
                await db.ExecuteAsync("UPDATE recruitment_ats_scoring_jobs SET ForceScore=TRUE,AvailableAt=IF(Status='Retry',UTC_TIMESTAMP(),AvailableAt),UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { Id = existing.Value }, transaction);
            return existing;
        }
        return await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_ats_scoring_jobs
(ApplicationId,RequestedByUserId,RequestedByClientId,ForceScore,Status,AvailableAt)
VALUES (@ApplicationId,@UserId,@ClientId,@Force,'Queued',UTC_TIMESTAMP());SELECT LAST_INSERT_ID();",
            new { ApplicationId = applicationId, UserId = user.Id, user.ClientId, Force = force }, transaction);
    }

    public async Task<(bool Processed, long? ApplicationId, AuthUser? User, bool HumanConfirmed)> ProcessNextAtsScoringJobAsync(CancellationToken cancellationToken)
    {
        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        await db.ExecuteAsync(new CommandDefinition(RecruitmentAtsJobGuard.RecoverySql,
            new { LockPrefix = RecruitmentAtsJobGuard.LockPrefix(db.Database) }, commandTimeout: 5, cancellationToken: cancellationToken));
        var jobId = await db.ExecuteScalarAsync<long?>(@"SELECT Id FROM recruitment_ats_scoring_jobs
WHERE Status IN ('Queued','Retry') AND AvailableAt<=UTC_TIMESTAMP()
ORDER BY AvailableAt,Id LIMIT 1");
        if (!jobId.HasValue) return (false, null, null, false);
        var job = await db.QueryFirstOrDefaultAsync<AtsScoringJobRow>("SELECT * FROM recruitment_ats_scoring_jobs WHERE Id=@Id", new { Id = jobId.Value });
        var scored = await ProcessAtsScoringJobAsync(jobId.Value, cancellationToken);
        var manualActor = scored ? await db.ExecuteScalarAsync<int?>(@"SELECT ActorUserId FROM person_activity_events
WHERE ResourceType='RecruitmentAtsJob' AND ResourceId=@JobId AND EventType='ATS_MANUAL_REQUESTED' ORDER BY Id DESC LIMIT 1",
            new { JobId = jobId.Value.ToString(CultureInfo.InvariantCulture) }) : null;
        return scored && job is not null
            ? (true, job.ApplicationId, new AuthUser { Id = manualActor ?? job.RequestedByUserId, ClientId = job.RequestedByClientId, IsActive = true }, manualActor.HasValue)
            : (true, null, null, false);
    }

    private async Task<bool> ProcessAtsScoringJobAsync(long jobId, CancellationToken cancellationToken)
    {
        // A dedicated session owns the advisory lock for the entire claim/score/save.
        // Non-pooled disposal physically closes the session even if explicit release
        // fails, so a held lock can never leak into an idle connection-pool entry.
        var connection = new MySqlConnectionStringBuilder(configuration.GetConnectionString("Default")
            ?? throw new InvalidOperationException("The recruitment database connection is not configured.")) { Pooling = false };
        await using var db = new MySqlConnection(connection.ConnectionString);
        await db.OpenAsync(cancellationToken);
        var lockName = RecruitmentAtsJobGuard.LockName(db.Database, jobId);
        return await RecruitmentAtsJobGuard.WithLockAsync(
            async token => await db.ExecuteScalarAsync<int?>(new CommandDefinition("SELECT GET_LOCK(@LockName,0)",
                new { LockName = lockName }, commandTimeout: 5, cancellationToken: token)) == 1,
            async () =>
            {
                try
                {
                    await db.ExecuteScalarAsync<int?>(new CommandDefinition("SELECT RELEASE_LOCK(@LockName)",
                        new { LockName = lockName }, commandTimeout: 5));
                }
                catch (Exception exception)
                {
                    logger.LogWarning("ATS job {JobId} lock release failed ({Type}); its dedicated database session will close.", jobId, exception.GetType().Name);
                }
            },
            () => ProcessLockedAtsScoringJobAsync(db, jobId, cancellationToken), cancellationToken);
    }

    private async Task<bool> ProcessLockedAtsScoringJobAsync(MySqlConnection db, long jobId, CancellationToken cancellationToken)
    {
        var claimed = await db.ExecuteAsync(new CommandDefinition(@"UPDATE recruitment_ats_scoring_jobs SET Status='Processing',
AttemptCount=AttemptCount+1,StartedAt=UTC_TIMESTAMP(),LastError='',UpdatedAt=UTC_TIMESTAMP()
WHERE Id=@Id AND Status IN ('Queued','Retry') AND AvailableAt<=UTC_TIMESTAMP()", new { Id = jobId }, commandTimeout: 5, cancellationToken: cancellationToken));
        if (claimed == 0)
        {
            var status = await db.ExecuteScalarAsync<string>("SELECT Status FROM recruitment_ats_scoring_jobs WHERE Id=@Id", new { Id = jobId });
            return status?.Equals("Completed", StringComparison.OrdinalIgnoreCase) == true;
        }

        var job = await db.QueryFirstOrDefaultAsync<AtsScoringJobRow>("SELECT * FROM recruitment_ats_scoring_jobs WHERE Id=@Id", new { Id = jobId });
        if (job is null) return false;
        using var observation = engineMonitor.Observe("ats-scoring", new EngineActivityContext("Score candidate against job", "ATS job", job.Id.ToString(CultureInfo.InvariantCulture),
            ApplicationId: job.ApplicationId, QueueWaitMs: job.StartedAt.HasValue ? Math.Max(0,(job.StartedAt.Value-job.AvailableAt).TotalMilliseconds) : null, Attempt: job.AttemptCount));
        try
        {
            var user = new AuthUser { Id = job.RequestedByUserId, ClientId = job.RequestedByClientId, IsActive = true };
            var (score, error) = await ScoreApplicationInternalAsync(db, job.ApplicationId, user, job.ForceScore, observation);
            if (score is not null)
            {
                await db.ExecuteAsync(@"UPDATE recruitment_ats_scoring_jobs SET Status='Completed',CompletedAt=UTC_TIMESTAMP(),
LastError='',UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { Id = jobId });
                observation.Succeeded = true;
                return true;
            }

            var terminal = error.Contains("Resume parsing status", StringComparison.OrdinalIgnoreCase)
                || error.Contains("is required", StringComparison.OrdinalIgnoreCase)
                || error.Contains("Upload or select a resume", StringComparison.OrdinalIgnoreCase)
                || error.Contains("disabled", StringComparison.OrdinalIgnoreCase)
                || error.Contains("not found", StringComparison.OrdinalIgnoreCase)
                || error.Contains("requires", StringComparison.OrdinalIgnoreCase)
                || error.Contains("cannot be recalculated", StringComparison.OrdinalIgnoreCase);
            await CompleteFailedAtsJobAsync(db, job, error, terminal);
            observation.Outcome = terminal || job.AttemptCount>=3 ? null : "Retry";
            return false;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            observation.Outcome = "Cancelled";
            await db.ExecuteAsync(@"UPDATE recruitment_ats_scoring_jobs SET Status='Retry',
AvailableAt=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 1 MINUTE),LastError='Worker cancellation interrupted scoring.',
UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { Id = jobId });
            throw;
        }
        catch (Exception exception)
        {
            logger.LogError(exception, "ATS scoring job {JobId} failed for application {ApplicationId}.", job.Id, job.ApplicationId);
            await CompleteFailedAtsJobAsync(db, job, "ATS scoring failed unexpectedly; the queued job will retry.", false);
            observation.Outcome = job.AttemptCount>=3 ? null : "Retry";
            return false;
        }
    }

    private static Task CompleteFailedAtsJobAsync(MySqlConnection db, AtsScoringJobRow job, string error, bool terminal)
    {
        var exhausted = job.AttemptCount >= 3;
        var status = terminal || exhausted ? "Failed" : "Retry";
        var delayMinutes = Math.Min(15, Math.Max(1, job.AttemptCount * job.AttemptCount));
        return db.ExecuteAsync(@"UPDATE recruitment_ats_scoring_jobs SET Status=@Status,
AvailableAt=DATE_ADD(UTC_TIMESTAMP(),INTERVAL @Delay MINUTE),CompletedAt=IF(@Status='Failed',UTC_TIMESTAMP(),NULL),
LastError=@Error,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id AND Status='Processing'", new
        {
            job.Id,
            Status = status,
            Delay = delayMinutes,
            Error = Truncate(string.IsNullOrWhiteSpace(error) ? "ATS scoring did not produce a score." : error, 1000)
        });
    }

    private async Task<(RecruitmentApplicationScore? Row, string Error)> ScoreApplicationInternalAsync(MySqlConnection db, long applicationId, AuthUser user, bool force, EngineRuntimeMonitor.Observation observation)
    {
        if (await RecruitmentApplicationResumeGuard.AcquireAsync(db, applicationId, CancellationToken.None) != 1)
            return (null, "The application's resume is being updated. ATS will retry after it finishes.");
        try { return await ScoreApplicationWithResumeLockAsync(db, applicationId, user, force, observation); }
        finally
        {
            try { await RecruitmentApplicationResumeGuard.ReleaseAsync(db, applicationId); }
            catch (Exception exception) { logger.LogWarning("ATS resume lock release failed ({Type}); its dedicated session will close.", exception.GetType().Name); }
        }
    }

    private async Task<(RecruitmentApplicationScore? Row, string Error)> ScoreApplicationWithResumeLockAsync(MySqlConnection db, long applicationId, AuthUser user, bool force, EngineRuntimeMonitor.Observation observation)
    {
        var data = await db.QueryFirstOrDefaultAsync<ScoringRow>(@"SELECT a.Id ApplicationId,a.CandidateId,a.PositionId,a.ClientId,a.ApplicationType,
a.ResumeId ApplicationResumeId,a.CurrentStage,c.CurrentTitle,
COALESCE(resumeFacts.TotalExperienceMonths,NULLIF(c.TotalExperienceMonths,0),0) TotalExperienceMonths,
(resumeFacts.TotalExperienceMonths IS NOT NULL OR c.TotalExperienceMonths>0) HasExperienceEvidence,c.CurrentLocation,c.NoticePeriodDays,
c.HighestQualification,p.PositionCode,p.PositionTitle,p.PositionCategory,p.RequiredSkills,p.PreferredSkills,p.ExperienceRange,
p.JobLocation,r.Qualification,r.Certifications,jd.Id JobDescriptionVersionId,COALESCE(jd.VersionNumber,0) JobDescriptionVersionNumber,
COALESCE(NULLIF(jd.Title,''),p.PositionTitle) ScoringPositionTitle,cr.Id EffectiveResumeId,COALESCE(cr.ParsedText,'') ResumeText,
COALESCE(cr.ParsingStatus,'Pending') ParsingStatus,COALESCE(cr.ParsingError,'') ParsingError
FROM recruitment_candidate_applications a
JOIN recruitment_candidates c ON c.Id=a.CandidateId
JOIN recruitment_open_positions p ON p.Id=a.PositionId
JOIN recruitment_requisitions r ON r.Id=p.RequisitionId
LEFT JOIN recruitment_job_postings posting ON posting.Id=COALESCE(a.JobPostingId,CASE WHEN a.SourceType='Public Job' THEN a.SourceReferenceId END) AND posting.PositionId=a.PositionId
LEFT JOIN recruitment_job_description_versions jd ON jd.Id=COALESCE(posting.JobDescriptionVersionId,p.ApprovedJobDescriptionVersionId)
LEFT JOIN recruitment_candidate_resumes cr ON cr.CandidateId=a.CandidateId AND cr.Id=COALESCE(a.ResumeId,
 (SELECT x.Id FROM recruitment_candidate_resumes x WHERE x.CandidateId=a.CandidateId AND x.IsPrimary=TRUE ORDER BY x.CreatedAt DESC,x.Id DESC LIMIT 1))
LEFT JOIN recruitment_resume_parse_facts resumeFacts ON resumeFacts.ResumeId=cr.Id
WHERE a.Id=@Id", new { Id = applicationId });
        if (data is null || !CanAccessClient(user, data.ClientId)) return (null, "Application was not found.");
        if ((data.CurrentStage is "Rejected" or "Withdrawn" or "Joined") || data.CurrentStage.StartsWith("Offer", StringComparison.OrdinalIgnoreCase)) return (null, $"ATS score cannot be recalculated after the application reaches {data.CurrentStage} stage.");
        var features = await FeatureSettingsAsync(db, data.ClientId);
        if (!features.EnableAtsScoring) return (null, "ATS scoring is disabled in Recruitment Administration.");
        var resumeError = AtsResumePreconditionError(data.EffectiveResumeId <= 0 ? null : data.ParsingStatus, data.ParsingError);
        if (resumeError.Length > 0) return (null, resumeError);
        var pipelineSelection = await db.QueryFirstOrDefaultAsync<PipelineAtsScoringSelection>(@"SELECT configuration.ScoringProfileId,configuration.RequireHumanConfirmation
FROM recruitment_application_pipeline_instances pipelineInstance
JOIN recruitment_application_stage_instances stageInstance ON stageInstance.Id=pipelineInstance.CurrentStageInstanceId
 AND stageInstance.Status IN ('Active','Paused')
JOIN recruitment_stage_ats_configurations configuration ON configuration.PipelineStageId=stageInstance.PipelineStageId
WHERE pipelineInstance.ApplicationId=@ApplicationId LIMIT 1", new { ApplicationId = applicationId });
        if (pipelineSelection is null && data.ApplicationType.Equals(TalentPoolMatchApplicationType, StringComparison.OrdinalIgnoreCase))
            pipelineSelection = await db.QueryFirstOrDefaultAsync<PipelineAtsScoringSelection>(@"SELECT configuration.ScoringProfileId,configuration.RequireHumanConfirmation
FROM recruitment_candidate_applications applicationRow
JOIN recruitment_position_pipeline_assignments assignment ON assignment.PositionId=applicationRow.PositionId AND assignment.IsActive=TRUE
 AND (assignment.JobPostingId=applicationRow.JobPostingId OR assignment.JobPostingId IS NULL)
JOIN recruitment_pipeline_stages stageRow ON stageRow.PipelineVersionId=assignment.PipelineVersionId
 AND stageRow.CardScope='Application' AND stageRow.IsActive=TRUE
JOIN recruitment_stage_ats_configurations configuration ON configuration.PipelineStageId=stageRow.Id
WHERE applicationRow.Id=@ApplicationId
ORDER BY (assignment.JobPostingId=applicationRow.JobPostingId) DESC,stageRow.DisplayOrder,stageRow.Id LIMIT 1", new { ApplicationId = applicationId });
        var pipelineProfileId = pipelineSelection?.ScoringProfileId;
        var preferredProfileId = pipelineProfileId ?? features.DefaultAtsScoringProfileId;
        RecruitmentAtsScoringProfile? profile = null;
        if (preferredProfileId.HasValue)
            profile = await db.QueryFirstOrDefaultAsync<RecruitmentAtsScoringProfile>(@"SELECT * FROM recruitment_ats_scoring_profiles
WHERE Id=@ProfileId AND IsActive=TRUE AND ClientId IN (0,@ClientId)
 AND (PositionCategory='' OR PositionCategory=@PositionCategory) LIMIT 1", new { ProfileId = preferredProfileId.Value, data.ClientId, data.PositionCategory });
        if (pipelineProfileId.HasValue && profile is null)
            return (null, "The ATS profile configured for the current pipeline stage is inactive or outside this client/position category.");
        profile ??= await db.QueryFirstOrDefaultAsync<RecruitmentAtsScoringProfile>(@"SELECT * FROM recruitment_ats_scoring_profiles
WHERE IsActive=TRUE AND ClientId IN (0,@ClientId) AND (PositionCategory='' OR PositionCategory=@PositionCategory)
ORDER BY ClientId=@ClientId DESC,PositionCategory=@PositionCategory DESC,IsDefault DESC,Id LIMIT 1", new { data.ClientId, data.PositionCategory });
        if (profile is null)
            profile = new RecruitmentAtsScoringProfile { ProfileName = "Built-in default", IsDefault = true, Criteria = DefaultScoringCriteria() };
        else
            await HydrateScoringProfilesAsync(db, [profile]);
        if (!force && !profile.AutoScoreOnResumeUpload) return (null, "Automatic ATS scoring is disabled for the selected profile.");
        var criteria = profile.Criteria.Where(row => row.IsActive).OrderBy(row => row.DisplayOrder).ToList();
        if (criteria.Count == 0) criteria = DefaultScoringCriteria();
        var jdSkills = data.JobDescriptionVersionId.HasValue
            ? (await db.QueryAsync<JdSkillScoringRow>(@"SELECT SkillId,SkillName,IsRequired,MinimumYears,MinimumProficiency,WeightPercent
FROM recruitment_jd_skill_requirements WHERE JobDescriptionVersionId=@Id ORDER BY IsRequired DESC,DisplayOrder,Id", new { Id = data.JobDescriptionVersionId.Value })).ToList()
            : [];
        var jdQualifications = data.JobDescriptionVersionId.HasValue
            ? (await db.QueryAsync<string>(@"SELECT TRIM(CONCAT_WS(' ',QualificationName,NULLIF(Specialization,'')))
FROM recruitment_jd_qualification_requirements WHERE JobDescriptionVersionId=@Id ORDER BY IsMandatory DESC,DisplayOrder,Id", new { Id = data.JobDescriptionVersionId.Value })).Where(value => !string.IsNullOrWhiteSpace(value)).ToList()
            : [];
        var jdCertifications = data.JobDescriptionVersionId.HasValue
            ? (await db.QueryAsync<string>(@"SELECT CertificationName FROM recruitment_jd_certification_requirements
WHERE JobDescriptionVersionId=@Id AND IsMandatory=TRUE ORDER BY DisplayOrder,Id", new { Id = data.JobDescriptionVersionId.Value })).Where(value => !string.IsNullOrWhiteSpace(value)).ToList()
            : [];
        var requiredRequirements = jdSkills.Where(row => row.IsRequired && !string.IsNullOrWhiteSpace(row.SkillName)).ToList();
        var preferredRequirements = jdSkills.Where(row => !row.IsRequired && !string.IsNullOrWhiteSpace(row.SkillName)).ToList();
        var required = requiredRequirements.Count > 0 ? requiredRequirements.Select(row => row.SkillName).Distinct(StringComparer.OrdinalIgnoreCase).ToList() : SplitTerms(data.RequiredSkills);
        var preferred = preferredRequirements.Count > 0 ? preferredRequirements.Select(row => row.SkillName).Distinct(StringComparer.OrdinalIgnoreCase).ToList() : SplitTerms(data.PreferredSkills);
        var requiredSkillsSnapshot = string.Join(", ", required);
        var preferredSkillsSnapshot = string.Join(", ", preferred);
        var qualificationRequirement = jdQualifications.Count > 0 ? string.Join(", ", jdQualifications) : data.Qualification;
        // An approved JD is authoritative. Optional certification rows are useful recruiter context,
        // but they must not reduce ATS score or become an eligibility requirement.
        var certificationRequirement = data.JobDescriptionVersionId.HasValue
            ? string.Join(", ", jdCertifications)
            : data.Certifications;
        var experienceRange = data.ExperienceRange;
        var scoringPositionTitle = string.IsNullOrWhiteSpace(data.ScoringPositionTitle) ? data.PositionTitle : data.ScoringPositionTitle;
        var resumeSearch = NormalizeSearch(string.Join(' ', data.ResumeText, data.CurrentTitle, data.HighestQualification, data.CurrentLocation));
        var skillAliases = (await db.QueryAsync<SkillAliasRow>(@"SELECT s.SkillName,COALESCE(a.AliasName,'') AliasName FROM recruitment_skills s LEFT JOIN recruitment_skill_aliases a ON a.SkillId=s.Id WHERE s.IsActive=TRUE AND s.ClientId IN (0,@ClientId)", new { data.ClientId }))
            .GroupBy(row => row.SkillName, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(group => group.Key, group => group.Select(row => row.AliasName).Where(value => !string.IsNullOrWhiteSpace(value)).Append(group.Key).Distinct(StringComparer.OrdinalIgnoreCase).ToArray(), StringComparer.OrdinalIgnoreCase);
        var requiredMatches = requiredRequirements.Count > 0
            ? requiredRequirements.Select(requirement => ResolveSkillMatch(data.ResumeText, resumeSearch, requirement.SkillName, "Required", skillAliases, requirement)).ToList()
            : required.Select(term => ResolveSkillMatch(data.ResumeText, resumeSearch, term, "Required", skillAliases)).ToList();
        var preferredMatches = preferredRequirements.Count > 0
            ? preferredRequirements.Select(requirement => ResolveSkillMatch(data.ResumeText, resumeSearch, requirement.SkillName, "Preferred", skillAliases, requirement)).ToList()
            : preferred.Select(term => ResolveSkillMatch(data.ResumeText, resumeSearch, term, "Preferred", skillAliases)).ToList();
        var semanticDocument = semanticScoring.CreateDocument(data.ResumeText, data.CurrentTitle, data.HighestQualification, data.CurrentLocation);
        var semanticSections = profile.EnableSemanticMatching ? (await db.QueryAsync<RecruitmentResumeSection>(
            "SELECT SectionCode,Content FROM recruitment_resume_sections WHERE ResumeId=@ResumeId ORDER BY DisplayOrder,Id", new { ResumeId = data.EffectiveResumeId })).ToList() : [];
        if (profile.EnableSemanticMatching)
        {
            requiredMatches = ApplySemanticSkillMatches(requiredMatches, semanticDocument, profile.SemanticMinimumSimilarity);
            preferredMatches = ApplySemanticSkillMatches(preferredMatches, semanticDocument, profile.SemanticMinimumSimilarity);
        }
        requiredMatches = requiredMatches.Select(match => EvaluateSkillRequirement(data.ResumeText, match)).ToList();
        preferredMatches = preferredMatches.Select(match => EvaluateSkillRequirement(data.ResumeText, match)).ToList();
        var mandatoryReviews = await MandatoryReviewAsync(db, [new MandatoryEvidenceContext
        {
            Id = applicationId, JobDescriptionVersionId = data.JobDescriptionVersionId,
            ResumeText = data.ResumeText, QualificationEvidence = data.HighestQualification
        }]);
        var reviewSnapshotHash = await db.ExecuteScalarAsync<string>(@"SELECT SHA2(CONCAT_WS('|',@JobDescriptionVersionId,@PositionCode,@PositionTitle,@PositionCategory,@RequiredSkills,@PreferredSkills,@ExperienceRange,@Qualification,@Certifications,@JobLocation),256)",
            new { data.JobDescriptionVersionId, data.PositionCode, PositionTitle = scoringPositionTitle, data.PositionCategory,
                RequiredSkills = requiredSkillsSnapshot, PreferredSkills = preferredSkillsSnapshot, ExperienceRange = experienceRange,
                Qualification = qualificationRequirement, Certifications = certificationRequirement, data.JobLocation });
        var reviewSkills = requiredMatches.Select(ToReviewSkill).ToArray();
        var reviewHash = RecruitmentEligibilityReviewPolicy.ContextHash(data.EffectiveResumeId, reviewSnapshotHash ?? "", reviewSkills);
        var manualReviews = ValidManualReviews(await ReadManualEligibilityEvidenceAsync(db, [applicationId]), applicationId, data.EffectiveResumeId, reviewHash);
        var reviewedExperience = RecruitmentEligibilityReviewPolicy.Experience(manualReviews, data.HasExperienceEvidence ? data.TotalExperienceMonths : null);
        if (reviewedExperience.HasValue) { data.TotalExperienceMonths = reviewedExperience.Value; data.HasExperienceEvidence = true; }
        requiredMatches = requiredMatches.Select(skill =>
        {
            var status = RecruitmentEligibilityReviewPolicy.SkillStatus(ToReviewSkill(skill), manualReviews);
            if (manualReviews.TryGetValue(RecruitmentEligibilityReviewPolicy.SkillKey(ToReviewSkill(skill)), out var review)
                && review.Decision is "Verified" or "NotMet" && skill.MatchStatus != "InsufficientExperience")
                return skill with { MatchStatus = status, MatchMethod = RecruitmentEligibilityReviewPolicy.EvidenceType,
                    HasSkillEvidence = review.Decision == "Verified", IsRequirementMet = review.Decision == "Verified",
                    EvidenceExcerpt = review.Note, Confidence = 1m, MatchedTerm = review.Decision == "Verified" ? skill.SkillName : "" };
            return skill;
        }).ToList();
        var mandatoryReasons = mandatoryReviews.GetValueOrDefault(applicationId) ?? [];
        // Exceptions clear only the eligibility gate. Original skill evidence and
        // its calculated score remain intact; only verified facts change ratios.
        var reviewedStatuses = requiredMatches.Select(match => RecruitmentEligibilityReviewPolicy.SkillStatus(ToReviewSkill(match), manualReviews)).ToList();
        if (mandatoryReasons.Any(reason => manualReviews.GetValueOrDefault(RecruitmentEligibilityReviewPolicy.RequirementKey("requirement", reason))?.Decision == "NotMet"))
            reviewedStatuses.Add(RecruitmentEligibilityReviewPolicy.ConfirmedNotMet);
        var eligibility = RecruitmentEligibility.Assess(data.HasExperienceEvidence ? data.TotalExperienceMonths : null,
            experienceRange, reviewedStatuses, additionalReviewReasons: RecruitmentEligibilityReviewPolicy.PendingReasons(reviewSkills, mandatoryReasons, manualReviews),
            minimumExperienceWaived: RecruitmentEligibilityReviewPolicy.ExperienceMinimumWaived(manualReviews));
        var eligibilityStatus = eligibility.Status == "Ineligible" ? RecruitmentAtsEligibilityStatus.Ineligible
            : eligibility.Status == "NeedsReview" ? RecruitmentAtsEligibilityStatus.NeedsReview : RecruitmentAtsEligibilityStatus.Eligible;
        var requiredRatio = SkillRequirementRatio(requiredMatches);
        var preferredRatio = SkillRequirementRatio(preferredMatches);
        var experienceRatio = ExperienceRatio(data.TotalExperienceMonths, experienceRange);
        var qualificationRatio = TextCriterionScore(resumeSearch, qualificationRequirement, data.HighestQualification);
        var certificationRatio = TextCriterionScore(resumeSearch, certificationRequirement, "");
        var reviewedRequirements = mandatoryReasons.Where(reason => manualReviews.GetValueOrDefault(RecruitmentEligibilityReviewPolicy.RequirementKey("requirement", reason))?.Decision == "Verified").ToArray();
        if (reviewedRequirements.Any(reason => !reason.StartsWith("Mandatory certification")) && !mandatoryReasons.Except(reviewedRequirements).Any(reason => !reason.StartsWith("Mandatory certification"))) qualificationRatio = 1m;
        if (reviewedRequirements.Any(reason => reason.StartsWith("Mandatory certification")) && !mandatoryReasons.Except(reviewedRequirements).Any(reason => reason.StartsWith("Mandatory certification"))) certificationRatio = 1m;
        var roleRatio = TokenSimilarity(data.CurrentTitle, scoringPositionTitle);
        var roleSemantic = SemanticComparison.Empty;
        var qualificationSemantic = SemanticComparison.Empty;
        var certificationSemantic = SemanticComparison.Empty;
        if (profile.EnableSemanticMatching)
        {
            roleSemantic = semanticScoring.FindBest(scoringPositionTitle, semanticScoring.CreateCriterionDocument("roleSimilarity", semanticSections, data.CurrentTitle));
            roleRatio = Math.Max(roleRatio, roleSemantic.CalibratedRatio);
            if (qualificationRatio < 1m && !string.IsNullOrWhiteSpace(qualificationRequirement))
            {
                qualificationSemantic = semanticScoring.FindBest(qualificationRequirement, semanticScoring.CreateCriterionDocument("qualification", semanticSections, data.HighestQualification));
                qualificationRatio = Math.Max(qualificationRatio, qualificationSemantic.CalibratedRatio);
            }
            if (certificationRatio < 1m && !string.IsNullOrWhiteSpace(certificationRequirement))
            {
                certificationSemantic = semanticScoring.FindBest(certificationRequirement, semanticScoring.CreateCriterionDocument("certifications", semanticSections, ""));
                certificationRatio = Math.Max(certificationRatio, certificationSemantic.CalibratedRatio);
            }
        }
        var locationRatio = LocationCriterionRatio(data.JobLocation, data.CurrentLocation, resumeSearch);
        var noticeRatio = !data.NoticePeriodDays.HasValue ? 0m : data.NoticePeriodDays <= 30 ? 1m : data.NoticePeriodDays <= 60 ? .6m : data.NoticePeriodDays <= 90 ? .3m : 0m;
        var localRatios = new Dictionary<string, decimal>(StringComparer.OrdinalIgnoreCase)
        {
            ["requiredSkills"] = requiredRatio,
            ["preferredSkills"] = preferredRatio,
            ["experience"] = experienceRatio,
            ["qualification"] = qualificationRatio,
            ["certifications"] = certificationRatio,
            ["roleSimilarity"] = roleRatio,
            ["location"] = locationRatio,
            ["noticePeriod"] = noticeRatio
        };
        var ratios = new Dictionary<string, decimal>(localRatios, StringComparer.OrdinalIgnoreCase);
        var aiSettings = profile.EnableAiScoring ? await aiScoring.GetAsync(user, data.ClientId) : new RecruitmentAiScoringSettings();
        var aiStarted = System.Diagnostics.Stopwatch.GetTimestamp();
        var roleRequirements = profile.EnableAiScoring && data.JobDescriptionVersionId.HasValue
            ? (await db.QueryAsync<string>(@"SELECT COALESCE(Summary,'') FROM recruitment_job_description_versions WHERE Id=@Id
UNION ALL SELECT COALESCE(RolePurpose,'') FROM recruitment_job_description_versions WHERE Id=@Id
UNION ALL SELECT ResponsibilityText FROM recruitment_jd_responsibilities WHERE JobDescriptionVersionId=@Id", new { Id = data.JobDescriptionVersionId.Value }))
                .Where(value => !string.IsNullOrWhiteSpace(value) && RecruitmentDocumentTextQuality.IsReadable(value)).Distinct().ToList() : [];
        var aiAnalysis = profile.EnableAiScoring
            ? await aiScoring.AnalyzeAsync(data.ClientId, new RecruitmentAiAnalysisRequest
            {
                PositionTitle = scoringPositionTitle,
                PositionCategory = data.PositionCategory,
                RequiredSkills = required,
                PreferredSkills = preferred,
                RoleRequirements = roleRequirements,
                ExperienceRange = experienceRange,
                Qualification = qualificationRequirement,
                Certifications = certificationRequirement,
                Location = data.JobLocation,
                ResumeText = data.ResumeText
            })
            : new RecruitmentAiAnalysis { Status = "NotEnabled" };
        if(profile.EnableAiScoring) observation.RecordAiPhase(System.Diagnostics.Stopwatch.GetElapsedTime(aiStarted).TotalMilliseconds,aiAnalysis.Status);
        var aiBlendWeight = aiAnalysis.Applied && aiSettings.EnableAiScoring ? Math.Clamp(aiSettings.AiBlendWeight, 0m, 30m) : 0m;
        var aiBlendRatio = aiBlendWeight / 100m;
        if (aiBlendRatio > 0)
            foreach (var (criterion, aiRatio) in aiAnalysis.Criteria)
                if (ratios.ContainsKey(criterion))
                    ratios[criterion] = Math.Clamp((localRatios[criterion] * (1m - aiBlendRatio)) + (aiRatio * aiBlendRatio), 0m, 1m);
        // Generative analysis cannot override deterministic must-have or skill-duration evidence.
        // It may lower confidence, but it cannot award more skill credit than the verified bucket ratio.
        ratios["requiredSkills"] = Math.Min(ratios.GetValueOrDefault("requiredSkills"), requiredRatio);
        ratios["experience"] = Math.Min(ratios.GetValueOrDefault("experience"), experienceRatio);
        if (preferredMatches.Any(match => match.MinimumYears > 0))
            ratios["preferredSkills"] = Math.Min(ratios.GetValueOrDefault("preferredSkills"), preferredRatio);
        var evidenceSummaries = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["requiredSkills"] = $"{SkillEvidenceSummary(requiredMatches)}; mandatory gaps require verified evidence or an explicit administrator-approved eligibility exception, independently of the ATS cutoff",
            ["preferredSkills"] = SkillEvidenceSummary(preferredMatches),
            ["experience"] = $"{data.TotalExperienceMonths} months against requirement '{experienceRange}'",
            ["qualification"] = $"Candidate '{data.HighestQualification}' against '{qualificationRequirement}'",
            ["certifications"] = string.IsNullOrWhiteSpace(certificationRequirement) ? "No certification requirement" : $"Required: {certificationRequirement}",
            ["roleSimilarity"] = profile.EnableSemanticMatching
                ? $"Current title '{data.CurrentTitle}' against '{scoringPositionTitle}'; semantic similarity {roleSemantic.Similarity:P0}"
                : $"Current title '{data.CurrentTitle}' against '{scoringPositionTitle}'",
            ["location"] = $"Candidate '{data.CurrentLocation}' against '{data.JobLocation}'",
            ["noticePeriod"] = data.NoticePeriodDays.HasValue ? $"Candidate notice period: {data.NoticePeriodDays} days" : "Candidate notice period: not provided"
        };
        if (aiBlendRatio > 0)
            foreach (var criterion in aiAnalysis.Criteria.Keys.Where(evidenceSummaries.ContainsKey))
                evidenceSummaries[criterion] = $"{evidenceSummaries[criterion]}; Gemini validation blended at {aiBlendWeight:0.##}%";
        var localComponents = criteria.Select(criterion => new CalculatedScoreComponent(
            criterion.CriterionCode,
            criterion.CriterionLabel,
            criterion.Weight,
            Round(localRatios.GetValueOrDefault(criterion.CriterionCode)),
            Round(localRatios.GetValueOrDefault(criterion.CriterionCode) * criterion.Weight),
            evidenceSummaries.GetValueOrDefault(criterion.CriterionCode, ""),
            criterion.DisplayOrder)).ToList();
        var components = criteria.Select(criterion => new CalculatedScoreComponent(
            criterion.CriterionCode,
            criterion.CriterionLabel,
            criterion.Weight,
            Round(ratios.GetValueOrDefault(criterion.CriterionCode)),
            Round(ratios.GetValueOrDefault(criterion.CriterionCode) * criterion.Weight),
            evidenceSummaries.GetValueOrDefault(criterion.CriterionCode, ""),
            criterion.DisplayOrder)).ToList();
        var localTotal = Math.Clamp(Round(localComponents.Sum(row => row.AwardedScore)), 0, 100);
        decimal? aiTotal = aiAnalysis.Applied
            ? Math.Clamp(Round(criteria.Sum(criterion => aiAnalysis.Criteria.GetValueOrDefault(criterion.CriterionCode, localRatios.GetValueOrDefault(criterion.CriterionCode)) * criterion.Weight)), 0, 100)
            : null;
        var total = Math.Clamp(Round(components.Sum(row => row.AwardedScore)), 0, 100);
        var recommendation = eligibilityStatus switch
        {
            RecruitmentAtsEligibilityStatus.Ineligible => "Not eligible - mandatory requirements not met",
            RecruitmentAtsEligibilityStatus.NeedsReview => "Needs review - mandatory eligibility evidence is incomplete",
            _ => total >= profile.MinimumShortlistScore ? "Eligible - ATS cutoff met" : "Below shortlist threshold"
        };
        var humanReviewRequired = (pipelineSelection?.RequireHumanConfirmation ?? true)
            || eligibilityStatus == RecruitmentAtsEligibilityStatus.NeedsReview;
        var methodLabel = aiBlendRatio > 0
            ? $"Hybrid ATS used deterministic rules, local semantic vectors and {aiAnalysis.Model} at a bounded {aiBlendWeight:0.##}% contribution"
            : profile.EnableSemanticMatching
                ? "Hybrid ATS used deterministic rules and local semantic vectors"
                : "Deterministic ATS rules were used";
        var fallbackNote = profile.EnableAiScoring && !aiAnalysis.Applied ? $" External AI was not applied ({aiAnalysis.Status}); local scoring was retained." : "";
        var gateSummary = string.Join(". ", eligibility.Reasons.Append(RequiredSkillSummary(requiredMatches)).Where(value => !string.IsNullOrWhiteSpace(value)));
        var explanationText = Truncate(eligibilityStatus switch
        {
            RecruitmentAtsEligibilityStatus.Ineligible => $"{recommendation}. {gateSummary}. {methodLabel}.{fallbackNote}",
            RecruitmentAtsEligibilityStatus.NeedsReview => $"{recommendation}. {gateSummary}; total career experience was not substituted for skill-specific duration. {methodLabel}.{fallbackNote}",
            _ when humanReviewRequired => $"{recommendation}. {gateSummary}. {methodLabel}; the current pipeline stage requires human confirmation.{fallbackNote}",
            _ => $"{recommendation}. {gateSummary}. {methodLabel}; any configured pipeline automation remains audit logged.{fallbackNote}"
        }, 1000);
        var evidence = new[]
        {
            new CalculatedScoreEvidence("experience", "Experience", experienceRange, $"{data.TotalExperienceMonths} months", experienceRatio),
            new CalculatedScoreEvidence("qualification", "Qualification", qualificationRequirement, data.HighestQualification, qualificationRatio),
            new CalculatedScoreEvidence("certifications", "Certification", certificationRequirement, certificationRatio > 0 ? "Resume match found" : "No match found", certificationRatio),
            new CalculatedScoreEvidence("roleSimilarity", "Role", scoringPositionTitle, data.CurrentTitle, roleRatio),
            new CalculatedScoreEvidence("location", "Location", data.JobLocation, data.CurrentLocation, locationRatio),
            new CalculatedScoreEvidence("noticePeriod", "NoticePeriod", "30 days preferred", data.NoticePeriodDays.HasValue ? $"{data.NoticePeriodDays} days" : "Not provided", noticeRatio)
        };
        var resumeSectionReferences = (await db.QueryAsync<ResumeSectionReference>("SELECT Id,SectionCode FROM recruitment_resume_sections WHERE ResumeId=@ResumeId ORDER BY DisplayOrder,Id", new { ResumeId = data.EffectiveResumeId }))
            .GroupBy(row => row.SectionCode, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(group => group.Key, group => group.First().Id, StringComparer.OrdinalIgnoreCase);

        await using var transaction = await db.BeginTransactionAsync();
        // A replacement can finish while an external ATS calculation is in
        // flight. Lock and compare the application source before archiving scores
        // or writing ResumeId, so that calculation cannot restore the old CV.
        var currentApplicationResume = await db.ExecuteScalarAsync<long?>(
            "SELECT COALESCE(ResumeId,0) FROM recruitment_candidate_applications WHERE Id=@Id FOR UPDATE",
            new { Id = applicationId }, transaction);
        if (currentApplicationResume != (data.ApplicationResumeId ?? 0))
            return (null, "The application's resume changed while ATS was calculating. Run ATS again for the current resume.");
        await db.ExecuteAsync("UPDATE recruitment_application_scores SET IsCurrent=FALSE WHERE ApplicationId=@Id AND IsCurrent=TRUE", new { Id = applicationId }, transaction);
        var scoreStatus = eligibilityStatus switch
        {
            RecruitmentAtsEligibilityStatus.Ineligible => RecruitmentAtsDomainRules.Ineligible,
            RecruitmentAtsEligibilityStatus.NeedsReview => RecruitmentAtsDomainRules.NeedsReview,
            _ => profile.EnableAiScoring && !aiAnalysis.Applied ? "CompletedWithAiFallback" : "Completed"
        };
        var scoreId = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_application_scores (ApplicationId,ResumeId,ScoringProfileId,PositionSnapshotJson,PositionSnapshotHash,TotalScore,LocalScore,AiScore,AiBlendWeight,AiAnalysisStatus,AiProvider,AiModel,AiConfidence,ComponentScoresJson,MatchedSkillsJson,MissingSkillsJson,ExplanationJson,ScoringMethod,ModelName,ModelVersion,ScoreStatus,IsCurrent,ShortlistThreshold,Recommendation,ExplanationText,ProfileVersionNumber,HumanReviewRequired,ScoredAt) VALUES (@ApplicationId,@ResumeId,@ProfileId,NULL,SHA2(CONCAT_WS('|',@JobDescriptionVersionId,@PositionCode,@PositionTitle,@PositionCategory,@RequiredSkills,@PreferredSkills,@ExperienceRange,@Qualification,@Certifications,@JobLocation),256),@Total,@LocalScore,@AiScore,@AiBlendWeight,@AiAnalysisStatus,@AiProvider,@AiModel,@AiConfidence,JSON_OBJECT(),JSON_ARRAY(),JSON_ARRAY(),JSON_OBJECT(),@Method,@Model,@Version,@ScoreStatus,TRUE,@Threshold,@Recommendation,@ExplanationText,@ProfileVersion,@HumanReviewRequired,UTC_TIMESTAMP());SELECT LAST_INSERT_ID();", new { ApplicationId = applicationId, ResumeId = data.EffectiveResumeId, ProfileId = profile.Id > 0 ? (long?)profile.Id : null, Total = total, LocalScore = localTotal, AiScore = aiTotal, AiBlendWeight = aiBlendWeight, AiAnalysisStatus = aiAnalysis.Status, AiProvider = aiAnalysis.Provider, AiModel = aiAnalysis.Model, AiConfidence = aiAnalysis.Confidence, Method = profile.ScoringMethod, Model = profile.ModelName, Version = profile.VersionNumber.ToString(CultureInfo.InvariantCulture), ScoreStatus = scoreStatus, Threshold = profile.MinimumShortlistScore, Recommendation = recommendation, ExplanationText = explanationText, ProfileVersion = profile.VersionNumber, HumanReviewRequired = humanReviewRequired, data.JobDescriptionVersionId, data.PositionCode, PositionTitle = scoringPositionTitle, data.PositionCategory, RequiredSkills = requiredSkillsSnapshot, PreferredSkills = preferredSkillsSnapshot, ExperienceRange = experienceRange, Qualification = qualificationRequirement, Certifications = certificationRequirement, data.JobLocation }, transaction);
        await db.ExecuteAsync(@"INSERT INTO recruitment_application_score_position_snapshots (ApplicationScoreId,PositionId,JobDescriptionVersionId,JobDescriptionVersionNumber,PositionCode,PositionTitle,PositionCategory,RequiredSkills,PreferredSkills,ExperienceRange,Qualification,Certifications,JobLocation) VALUES (@ScoreId,@PositionId,@JobDescriptionVersionId,@JobDescriptionVersionNumber,@PositionCode,@PositionTitle,@PositionCategory,@RequiredSkills,@PreferredSkills,@ExperienceRange,@Qualification,@Certifications,@JobLocation)", new { ScoreId = scoreId, data.PositionId, data.JobDescriptionVersionId, data.JobDescriptionVersionNumber, data.PositionCode, PositionTitle = scoringPositionTitle, data.PositionCategory, RequiredSkills = requiredSkillsSnapshot, PreferredSkills = preferredSkillsSnapshot, ExperienceRange = experienceRange, Qualification = qualificationRequirement, Certifications = certificationRequirement, data.JobLocation }, transaction);
        foreach (var component in components)
            await db.ExecuteAsync(@"INSERT INTO recruitment_application_score_components (ApplicationScoreId,CriterionCode,CriterionLabel,Weight,RawRatio,AwardedScore,MaximumScore,EvidenceSummary,DisplayOrder) VALUES (@ScoreId,@CriterionCode,@CriterionLabel,@Weight,@RawRatio,@AwardedScore,@Weight,@EvidenceSummary,@DisplayOrder)", new { ScoreId = scoreId, component.CriterionCode, component.CriterionLabel, component.Weight, component.RawRatio, component.AwardedScore, component.EvidenceSummary, component.DisplayOrder }, transaction);
        foreach (var skill in requiredMatches.Concat(preferredMatches))
            await db.ExecuteAsync(@"INSERT INTO recruitment_application_score_skill_matches (ApplicationScoreId,SkillType,SkillName,MatchStatus,MatchMethod,MatchedTerm,EvidenceExcerpt,RequirementWeight,MinimumYears,MinimumProficiency,Confidence,SemanticSimilarity) VALUES (@ScoreId,@SkillType,@SkillName,@MatchStatus,@MatchMethod,@MatchedTerm,@EvidenceExcerpt,@RequirementWeight,@MinimumYears,@MinimumProficiency,@Confidence,@SemanticSimilarity)", new { ScoreId = scoreId, skill.SkillType, skill.SkillName, skill.MatchStatus, skill.MatchMethod, skill.MatchedTerm, skill.EvidenceExcerpt, skill.RequirementWeight, skill.MinimumYears, skill.MinimumProficiency, skill.Confidence, skill.SemanticSimilarity }, transaction);
        foreach (var skill in requiredMatches.Concat(preferredMatches).Where(match => match.SkillType == "Required" || match.MinimumYears > 0))
            await db.ExecuteAsync(@"INSERT INTO recruitment_application_score_evidence (ApplicationScoreId,CriterionCode,EvidenceType,ExpectedValue,ActualValue,MatchStatus,Confidence,ResumeSectionId) VALUES (@ScoreId,@CriterionCode,@EvidenceType,@ExpectedValue,@ActualValue,@MatchStatus,@Confidence,@ResumeSectionId)", new
            {
                ScoreId = scoreId,
                CriterionCode = skill.SkillType == "Required" ? "requiredSkills" : "preferredSkills",
                EvidenceType = skill.SkillType == "Required" ? "MustHaveSkillGate" : "PreferredSkillRequirement",
                ExpectedValue = SkillRequirementExpected(skill),
                ActualValue = SkillRequirementActual(skill),
                skill.MatchStatus,
                skill.Confidence,
                ResumeSectionId = EvidenceSectionId("requiredSkills", resumeSectionReferences)
            }, transaction);
        foreach (var item in evidence)
            await db.ExecuteAsync(@"INSERT INTO recruitment_application_score_evidence (ApplicationScoreId,CriterionCode,EvidenceType,ExpectedValue,ActualValue,MatchStatus,Confidence,ResumeSectionId) VALUES (@ScoreId,@CriterionCode,@EvidenceType,@ExpectedValue,@ActualValue,@MatchStatus,@Confidence,@ResumeSectionId)", new { ScoreId = scoreId, item.CriterionCode, item.EvidenceType, item.ExpectedValue, item.ActualValue, MatchStatus = item.Ratio >= 1m ? "Matched" : item.Ratio > 0 ? "Partial" : "NotMatched", Confidence = Round(item.Ratio), ResumeSectionId = EvidenceSectionId(item.CriterionCode, resumeSectionReferences) }, transaction);
        if (profile.EnableSemanticMatching)
        {
            await InsertSemanticEvidenceAsync(db, transaction, scoreId, "roleSimilarity", scoringPositionTitle, roleSemantic, EvidenceSectionId("roleSimilarity", resumeSectionReferences));
            await InsertSemanticEvidenceAsync(db, transaction, scoreId, "qualification", qualificationRequirement, qualificationSemantic, EvidenceSectionId("qualification", resumeSectionReferences));
            await InsertSemanticEvidenceAsync(db, transaction, scoreId, "certifications", certificationRequirement, certificationSemantic, EvidenceSectionId("certifications", resumeSectionReferences));
        }
        if (profile.EnableAiScoring)
        {
            await db.ExecuteAsync(@"INSERT INTO recruitment_application_score_evidence (ApplicationScoreId,CriterionCode,EvidenceType,ExpectedValue,ActualValue,MatchStatus,Confidence,ResumeSectionId) VALUES (@ScoreId,'aiAnalysis','GenerativeAiSummary',@Expected,@Actual,@Status,@Confidence,NULL)", new { ScoreId = scoreId, Expected = "Job-relevant evidence only; no protected attributes", Actual = Truncate(aiAnalysis.Summary.Length > 0 ? aiAnalysis.Summary : aiAnalysis.Error, 1000), Status = aiAnalysis.Applied ? "Applied" : aiAnalysis.Status, Confidence = aiAnalysis.Confidence }, transaction);
            foreach (var flag in aiAnalysis.ReviewFlags)
                await db.ExecuteAsync(@"INSERT INTO recruitment_application_score_evidence (ApplicationScoreId,CriterionCode,EvidenceType,ExpectedValue,ActualValue,MatchStatus,Confidence,ResumeSectionId) VALUES (@ScoreId,'aiAnalysis','HumanReviewFlag','',@Flag,'ReviewRequired',@Confidence,NULL)", new { ScoreId = scoreId, Flag = Truncate(flag, 1000), Confidence = aiAnalysis.Confidence }, transaction);
        }
        await db.ExecuteAsync("UPDATE recruitment_candidate_applications SET ResumeId=@ResumeId,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { Id = applicationId, ResumeId = data.EffectiveResumeId }, transaction);
        await transaction.CommitAsync();
        await WriteActivityAsync(db, data.ClientId, data.CandidateId, null, "RECRUITMENT", "ATS_SCORE_GENERATED", "ATS score generated", $"Score {total:0.##}/100 for {data.PositionTitle}; status {scoreStatus}; {recommendation}", "RecruitmentApplicationScore", scoreId.ToString(), user);
        var result = await db.QueryFirstAsync<RecruitmentApplicationScore>("SELECT * FROM recruitment_application_scores WHERE Id=@Id", new { Id = scoreId });
        await HydrateScoresAsync(db, [result]);
        return (result, "");
    }

    internal const string GlobalPoolEligibilitySql = @"(a.JoinedEmployeeId IS NULL AND (
 EXISTS(SELECT 1 FROM recruitment_application_pipeline_instances pi
 JOIN recruitment_application_stage_instances si ON si.Id=pi.CurrentStageInstanceId
 JOIN recruitment_pipeline_stages stage ON stage.Id=si.PipelineStageId
 WHERE pi.ApplicationId=a.Id AND stage.StageType IN ('Rejected','Withdrawn'))
 OR a.CurrentStage IN ('Rejected','Withdrawn','No Show','Offer Rejected')
 OR (SELECT i.Status FROM recruitment_interviews i WHERE i.ApplicationId=a.Id ORDER BY i.Id DESC LIMIT 1)='No Show'
 OR (SELECT o.Status FROM recruitment_offers o WHERE o.ApplicationId=a.Id ORDER BY o.Id DESC LIMIT 1) IN ('Rejected','Withdrawn','Expired')
 OR (a.CurrentStage NOT IN ('Joined','Hired','Joined / Hired','Interview Scheduled','Interview Completed')
 AND a.CurrentStage NOT LIKE 'Offer%'
 AND NOT EXISTS(SELECT 1 FROM recruitment_application_stage_instances si
 JOIN recruitment_pipeline_stages stage ON stage.Id=si.PipelineStageId
 WHERE si.ApplicationId=a.Id AND (stage.StageType IN ('Interview','HR','Approval','Offer','Documents','PreOnboarding','Joining','Completed')
 OR (stage.StageCode IN ('PROFILE_REVIEW_SHORTLISTING','PROFILE_REVIEW_AND_SHORTLISTING','SHARING_PROFILES','PROFILE_SHARING') AND si.Status='Completed'))))))";

    internal static readonly string InterviewReadySql = @"CASE WHEN EXISTS(SELECT 1 FROM recruitment_application_pipeline_instances pi WHERE pi.ApplicationId=a.Id)
THEN EXISTS(SELECT 1 FROM recruitment_application_pipeline_instances pi
 JOIN recruitment_application_stage_instances si ON si.Id=pi.CurrentStageInstanceId AND si.Status='Active'
 JOIN recruitment_pipeline_stages stage ON stage.Id=si.PipelineStageId AND stage.StageType='Interview'

 WHERE pi.ApplicationId=a.Id AND pi.Status='Active' AND NOT EXISTS(SELECT 1 FROM recruitment_interviews scheduled
 WHERE scheduled.ApplicationId=a.Id AND scheduled.PipelineStageInstanceId=si.Id AND scheduled.Status IN ('Scheduled','Rescheduled'))
 AND (NOT EXISTS(SELECT 1 FROM recruitment_interviews finished WHERE finished.ApplicationId=a.Id AND finished.PipelineStageInstanceId=si.Id AND finished.Status='Completed')
 OR NOT " + RecruitmentInterviewRounds.CompleteFor("a","si.Id") + @"))
ELSE a.CurrentStage IN ('Shortlisted','Interview') AND NOT EXISTS(SELECT 1 FROM recruitment_interviews scheduled
 WHERE scheduled.ApplicationId=a.Id AND scheduled.Status IN ('Scheduled','Rescheduled','Completed')) END";

    private static async Task<IEnumerable<RecruitmentCandidateApplication>> ApplicationsAsync(MySqlConnection db, AuthUser user, long? positionId = null, long? candidateId = null, string stage = "", long? applicationId = null)
    {
        var rows = await db.QueryAsync<RecruitmentCandidateApplication>(@"SELECT a.*,c.CandidateCode,TRIM(CONCAT(COALESCE(c.FirstName,''),' ',COALESCE(c.LastName,''))) CandidateName,c.Email CandidateEmail,c.Phone CandidatePhone,p.PositionCode,p.PositionTitle,p.JobLocation,p.ExperienceRange RequiredExperienceRange,COALESCE(applicationFacts.TotalExperienceMonths,NULLIF(c.TotalExperienceMonths,0)) CandidateExperienceMonths,cl.Name ClientName,COALESCE(u.DisplayName,u.Email,'') RecruiterName,COALESCE(s.OverrideScore,s.TotalScore) AtsScore,COALESCE(s.ShortlistThreshold,60) AtsShortlistThreshold,COALESCE(s.ScoreStatus,'Not Scored') ScoreStatus,(s.OverrideScore IS NOT NULL) AtsOverridden,COALESCE(posting.AutoRunAts,FALSE) AutoRunAts,(c.ClientId=@GlobalClientId) IsInGlobalTalentPool,EXISTS(SELECT 1 FROM recruitment_candidate_resumes availableResume JOIN entity_attachments availableAttachment ON availableAttachment.public_id=CAST(availableResume.AttachmentPublicId AS CHAR(36)) AND availableAttachment.is_deleted=FALSE WHERE availableResume.Id=a.ResumeId AND availableResume.CandidateId=a.CandidateId) ResumeAvailable,
(SELECT job.Status FROM recruitment_ats_scoring_jobs job WHERE job.ApplicationId=a.Id ORDER BY job.Id DESC LIMIT 1) AtsJobStatus,
(SELECT job.LastError FROM recruitment_ats_scoring_jobs job WHERE job.ApplicationId=a.Id ORDER BY job.Id DESC LIMIT 1) AtsJobError,
" + GlobalPoolEligibilitySql + @" CanMoveToGlobalTalentPool,
" + InterviewReadySql + @" IsInterviewReady,
EXISTS(SELECT 1 FROM recruitment_application_pipeline_instances flow JOIN recruitment_application_stage_instances stage ON stage.Id=flow.CurrentStageInstanceId JOIN recruitment_pipeline_stages definition ON definition.Id=stage.PipelineStageId AND definition.StageType='Interview' WHERE flow.ApplicationId=a.Id AND NOT EXISTS(SELECT 1 FROM recruitment_interview_stage_configurations config WHERE config.PipelineStageId=definition.Id)) InterviewSettingsMissing
FROM recruitment_candidate_applications a JOIN recruitment_candidates c ON c.Id=a.CandidateId JOIN recruitment_open_positions p ON p.Id=a.PositionId LEFT JOIN clients cl ON cl.Id=a.ClientId LEFT JOIN authusers u ON u.Id=a.RecruiterUserId LEFT JOIN recruitment_candidate_resumes applicationResume ON applicationResume.Id=a.ResumeId AND applicationResume.CandidateId=c.Id LEFT JOIN recruitment_resume_parse_facts applicationFacts ON applicationFacts.ResumeId=applicationResume.Id LEFT JOIN recruitment_application_scores s ON s.ApplicationId=a.Id AND s.IsCurrent=TRUE AND (a.ResumeId IS NULL OR s.ResumeId=a.ResumeId) LEFT JOIN recruitment_job_postings posting ON posting.Id=a.JobPostingId
WHERE a.ApplicationType='Application' AND (@ApplicationId IS NULL OR a.Id=@ApplicationId) AND (@ClientId IS NULL OR a.ClientId=@ClientId) AND (@PositionId IS NULL OR a.PositionId=@PositionId) AND (@CandidateId IS NULL OR a.CandidateId=@CandidateId) AND (@Stage='' OR a.CurrentStage=@Stage) ORDER BY a.UpdatedAt DESC", new { ClientId = user.ClientId, PositionId = positionId, CandidateId = candidateId, Stage = stage ?? "", ApplicationId = applicationId, GlobalClientId = GlobalTalentPoolClientId });
        foreach (var row in rows)
            row.ScoreStatus = RecruitmentAtsDomainRules.EffectiveScoreStatus(row.AtsScore, row.AtsShortlistThreshold, row.ScoreStatus);
        await ApplyApplicationEligibilityAsync(db, rows.ToList());
        var stageVisible = await RecruitmentPipelineStageAccess.AllowedApplicationIdsAsync(db, rows.Select(r => r.Id), user);
        return await RecruitmentAccessScope.FilterAsync(db, user, rows.Where(r => stageVisible.Contains(r.Id)), row => row.ClientId, row => row.JobLocation);
    }

    private static async Task<RecruitmentCandidateApplication?> ApplicationByIdAsync(MySqlConnection db, long id, AuthUser user) =>
        (await ApplicationsAsync(db, user, applicationId: id)).FirstOrDefault();

    private static async Task<IEnumerable<RecruitmentInterview>> InterviewRowsAsync(MySqlConnection db, AuthUser user, long? applicationId, long[]? applicationIds, int? panelUserId = null)
    {
        var rows = (await db.QueryAsync<RecruitmentInterview>(@"SELECT i.*,COALESCE(a.ClientId,i.DirectClientId) ClientId,p.JobLocation,COALESCE(c.Id,0) CandidateId,COALESCE(c.Email,i.DirectEmail) CandidateEmail,COALESCE(NULLIF(TRIM(CONCAT(COALESCE(c.FirstName,''),' ',COALESCE(c.LastName,''))),''),NULLIF(i.DirectName,''),i.DirectEmail) CandidateName,COALESCE(p.PositionTitle,'Unlinked interview') PositionTitle,
COALESCE(ps.StageName,'') PipelineStageName,(i.PipelineStageInstanceId IS NOT NULL) IsPipelineManaged,
COALESCE((SELECT COALESCE(approver.DisplayName,approver.Email) FROM authusers approver WHERE approver.Id=i.DecisionApproverUserId),'') DecisionApproverName,
COALESCE(rc.DefaultDurationMinutes,0) DefaultDurationMinutes,COALESCE(rc.MinimumPanelCount,0) MinimumPanelCount,
COALESCE(rc.MinimumPassingScore,0) MinimumPassingScore,COALESCE(rc.FeedbackRequired,TRUE) FeedbackRequired,
COALESCE(rc.ScoreInputMode,'PercentageWeighted') ScoreInputMode,COALESCE(rc.PanelAggregationMethod,'Average') PanelAggregationMethod,
COALESCE(rc.CalendarEnabled,FALSE) CalendarEnabled,COALESCE(rc.AllowReschedule,TRUE) AllowReschedule,
COALESCE((SELECT JSON_ARRAYAGG(pm.PanelUserId) FROM recruitment_interview_panel_members pm WHERE pm.InterviewId=i.Id),'[]') PanelUserIdsJson
FROM recruitment_interviews i LEFT JOIN recruitment_candidate_applications a ON a.Id=i.ApplicationId
LEFT JOIN recruitment_candidates c ON c.Id=a.CandidateId LEFT JOIN recruitment_open_positions p ON p.Id=a.PositionId
LEFT JOIN recruitment_application_stage_instances si ON si.Id=i.PipelineStageInstanceId
LEFT JOIN recruitment_pipeline_stages ps ON ps.Id=si.PipelineStageId
LEFT JOIN recruitment_interview_stage_configurations rc ON rc.Id=i.RoundConfigurationId
WHERE (@ClientId IS NULL OR COALESCE(a.ClientId,i.DirectClientId)=@ClientId) AND (@ApplicationId IS NULL OR i.ApplicationId=@ApplicationId)
AND (@UseIds=FALSE OR i.ApplicationId IN @Ids)
AND (@PanelUserId IS NULL OR i.DecisionApproverUserId=@PanelUserId OR EXISTS (SELECT 1 FROM recruitment_interview_panel_members scopedPanel WHERE scopedPanel.InterviewId=i.Id AND scopedPanel.PanelUserId=@PanelUserId))
ORDER BY i.ScheduledStart DESC", new { ClientId = user.ClientId, ApplicationId = applicationId, UseIds = applicationIds is { Length: > 0 }, Ids = applicationIds ?? [0L], PanelUserId = panelUserId })).ToList();
        if (rows.Count == 0) return rows;
        var directRows = rows.Where(row => row.ApplicationId == 0 && (row.CreatedByUserId == user.Id || RecruitmentPermissions.IsAdmin(user) || row.DecisionApproverUserId == user.Id || JsonSerializer.Deserialize<int[]>(row.PanelUserIdsJson)!.Contains(user.Id))).ToList();
        rows = (await RecruitmentAccessScope.FilterAsync(db, user, rows.Where(row => row.ApplicationId > 0), row => row.ClientId, row => row.JobLocation)).Concat(directRows).ToList();
        var permittedApps = await RecruitmentPipelineStageAccess.AllowedApplicationIdsAsync(db, rows.Select(r => r.ApplicationId), user);
        rows = rows.Where(r => r.ApplicationId == 0 || permittedApps.Contains(r.ApplicationId)).ToList();
        if (rows.Count == 0) return rows;
        var ids = rows.Select(row => row.Id).ToArray();
        var panelStatus = (await db.QueryAsync<RecruitmentInterviewPanelStatus>(@"SELECT pm.InterviewId,pm.PanelUserId UserId,COALESCE(NULLIF(u.DisplayName,''),u.Email,'Panel member') DisplayName,
EXISTS(SELECT 1 FROM recruitment_interview_feedback f WHERE f.InterviewId=pm.InterviewId AND f.PanelUserId=pm.PanelUserId) Submitted
FROM recruitment_interview_panel_members pm LEFT JOIN authusers u ON u.Id=pm.PanelUserId WHERE pm.InterviewId IN @Ids ORDER BY pm.Id", new { Ids = ids })).ToLookup(row => row.InterviewId);
        var panels = panelStatus.SelectMany(group => group).ToLookup(row => row.InterviewId, row => row.UserId);
        var submitted = (await db.QueryAsync<(long InterviewId, int PanelUserId)>("SELECT InterviewId,PanelUserId FROM recruitment_interview_feedback WHERE InterviewId IN @Ids", new { Ids = ids })).ToLookup(row => row.InterviewId, row => row.PanelUserId);
        var configurationIds = rows.Where(row => row.RoundConfigurationId is > 0).Select(row => row.RoundConfigurationId!.Value).Distinct().ToArray();
        var competencies = configurationIds.Length == 0 ? [] : (await db.QueryAsync<InterviewCompetencyConfigRow>(InterviewCompetencySelect + " WHERE sc.InterviewStageConfigurationId IN @Ids ORDER BY sc.InterviewStageConfigurationId,sc.DisplayOrder,sc.Id", new { Ids = configurationIds })).ToList();
        var competencyLookup = competencies.ToLookup(row => row.InterviewStageConfigurationId);
        foreach (var row in rows)
        {
            row.PanelUserIds = panels[row.Id].ToList();
            row.PanelFeedbackStatus = panelStatus[row.Id].ToList();
            row.SubmittedPanelUserIds = submitted[row.Id].ToList();
            row.IsCurrentUserAssignedPanel = row.PanelUserIds.Contains(user.Id);
            row.IsCurrentUserFeedbackPending = row.IsCurrentUserAssignedPanel
                && row.Status is ("Scheduled" or "Rescheduled")
                && !row.SubmittedPanelUserIds.Contains(user.Id);
            row.CanRecordDecision = CanRecordInterviewDecision(user, row.DecisionApproverUserId) && row.Status is ("Scheduled" or "Rescheduled")
                && row.PanelUserIds.Count > 0
                && ((row.IsPipelineManaged && !row.FeedbackRequired) || !row.PanelUserIds.Except(row.SubmittedPanelUserIds).Any());
            row.Competencies = row.RoundConfigurationId is > 0 ? competencyLookup[row.RoundConfigurationId.Value].Select(ToStageCompetency).ToList() : [];
        }
        return rows;
    }

    private static bool IsPanelScoped(AuthUser user) =>
        !CanRecordOtherPanelFeedback(user)
        && !user.Permissions.Any(permission => permission.Equals("recruitment.manage", StringComparison.OrdinalIgnoreCase)
            || permission.Equals("settings.manage", StringComparison.OrdinalIgnoreCase)
            || permission.Equals("recruitment.interview.schedule", StringComparison.OrdinalIgnoreCase));

    internal static bool CanRecordInterviewDecision(AuthUser user, int? approverId) =>
        RecruitmentPermissions.IsAdmin(user) || (approverId is > 0 ? approverId == user.Id
            && user.Permissions.Any(permission => permission is "recruitment.interview.panel" or "recruitment.interview.schedule" or "recruitment.manage" or "settings.manage")
            : user.Permissions.Any(permission => permission is "recruitment.interview.schedule" or "recruitment.manage" or "settings.manage"));

    internal static bool CanRecordOtherPanelFeedback(AuthUser user) =>
        user.ClientId is null && user.Roles.Contains("super_admin", StringComparer.OrdinalIgnoreCase);

    private static decimal AggregatePanelScore(IReadOnlyList<PanelAggregateScore> rows, string method)
    {
        if (rows.Count == 0) return 0;
        if (method.Equals("Chairperson", StringComparison.OrdinalIgnoreCase))
        {
            var chairperson = rows.FirstOrDefault(row => row.PanelRole.Contains("chair", StringComparison.OrdinalIgnoreCase));
            if (chairperson is not null) return Math.Round(chairperson.OverallScore, 2);
        }
        if (method.Equals("Median", StringComparison.OrdinalIgnoreCase))
        {
            var scores = rows.Select(row => row.OverallScore).OrderBy(value => value).ToArray();
            var middle = scores.Length / 2;
            return Math.Round(scores.Length % 2 == 1 ? scores[middle] : (scores[middle - 1] + scores[middle]) / 2m, 2);
        }
        return Math.Round(rows.Average(row => row.OverallScore), 2);
    }

    private static async Task<InterviewPipelineContextRow?> InterviewPipelineContextAsync(MySqlConnection db, long applicationId, long? interviewId)
    {
        if (interviewId is > 0)
            return await db.QueryFirstOrDefaultAsync<InterviewPipelineContextRow>(@"SELECT a.ClientId,(i.PipelineStageInstanceId IS NOT NULL) HasPipelineInstance,i.PipelineStageInstanceId,
i.RoundConfigurationId,ps.Id PipelineStageId,COALESCE(ps.StageType,'') StageType,COALESCE(ps.StageName,i.RoundCode) PipelineStageName,
COALESCE(rc.InterviewType,i.InterviewType) InterviewType,COALESCE(rc.DefaultDurationMinutes,60) DefaultDurationMinutes,
COALESCE(rc.MinimumPanelCount,1) MinimumPanelCount,COALESCE(rc.MinimumPassingScore,60) MinimumPassingScore,
COALESCE(rc.ScoreInputMode,'PercentageWeighted') ScoreInputMode,COALESCE(rc.PanelAggregationMethod,'Average') PanelAggregationMethod,
COALESCE(rc.FeedbackRequired,TRUE) FeedbackRequired,COALESCE(rc.CalendarEnabled,TRUE) CalendarEnabled,
COALESCE(rc.AllowReschedule,TRUE) AllowReschedule
FROM recruitment_interviews i JOIN recruitment_candidate_applications a ON a.Id=i.ApplicationId
LEFT JOIN recruitment_application_stage_instances si ON si.Id=i.PipelineStageInstanceId
LEFT JOIN recruitment_pipeline_stages ps ON ps.Id=si.PipelineStageId
LEFT JOIN recruitment_interview_stage_configurations rc ON rc.Id=i.RoundConfigurationId
WHERE i.Id=@InterviewId AND i.ApplicationId=@ApplicationId", new { InterviewId = interviewId, ApplicationId = applicationId });
        return await db.QueryFirstOrDefaultAsync<InterviewPipelineContextRow>(@"SELECT a.ClientId,(pi.Id IS NOT NULL) HasPipelineInstance,si.Id PipelineStageInstanceId,
rc.Id RoundConfigurationId,ps.Id PipelineStageId,COALESCE(ps.StageType,'') StageType,COALESCE(ps.StageName,a.CurrentStage) PipelineStageName,
COALESCE(rc.InterviewType,'Technical') InterviewType,COALESCE(rc.DefaultDurationMinutes,60) DefaultDurationMinutes,
COALESCE(rc.MinimumPanelCount,1) MinimumPanelCount,COALESCE(rc.MinimumPassingScore,60) MinimumPassingScore,
COALESCE(rc.ScoreInputMode,'PercentageWeighted') ScoreInputMode,COALESCE(rc.PanelAggregationMethod,'Average') PanelAggregationMethod,
COALESCE(rc.FeedbackRequired,TRUE) FeedbackRequired,COALESCE(rc.CalendarEnabled,TRUE) CalendarEnabled,
COALESCE(rc.AllowReschedule,TRUE) AllowReschedule
FROM recruitment_candidate_applications a LEFT JOIN recruitment_application_pipeline_instances pi ON pi.ApplicationId=a.Id
LEFT JOIN recruitment_application_stage_instances si ON si.Id=pi.CurrentStageInstanceId AND si.Status IN ('Active','Paused')
LEFT JOIN recruitment_pipeline_stages ps ON ps.Id=si.PipelineStageId
LEFT JOIN recruitment_interview_stage_configurations rc ON rc.PipelineStageId=ps.Id
WHERE a.Id=@ApplicationId", new { ApplicationId = applicationId });
    }

    private static async Task<IEnumerable<InterviewCompetencyConfigRow>> InterviewCompetenciesAsync(MySqlConnection db, long roundConfigurationId) =>
        await db.QueryAsync<InterviewCompetencyConfigRow>(InterviewCompetencySelect + " WHERE sc.InterviewStageConfigurationId=@Id ORDER BY sc.DisplayOrder,sc.Id", new { Id = roundConfigurationId });

    private static RecruitmentInterviewStageCompetency ToStageCompetency(InterviewCompetencyConfigRow row) => new()
    {
        Id = row.Id,
        InterviewStageConfigurationId = row.InterviewStageConfigurationId,
        CompetencyId = row.CompetencyId,
        CompetencyName = row.CompetencyName ?? "",
        WeightPercent = row.WeightPercent,
        MinimumScore = row.MinimumScore,
        DisplayOrder = row.DisplayOrder
    };

    private static async Task<List<RecruitmentInterviewFeedback>> InterviewFeedbackRowsAsync(MySqlConnection db, long interviewId, int? panelUserId = null)
    {
        var rows = (await db.QueryAsync<RecruitmentInterviewFeedback>(@"SELECT f.Id,f.InterviewId,f.PanelUserId,COALESCE(u.DisplayName,u.Email,'') PanelUserName,f.OverallScore,f.Recommendation,f.CompetencyScoresJson,f.WeightedScore,f.ScoreSource,COALESCE(f.Comments,'') Comments,f.SubmittedAt FROM recruitment_interview_feedback f LEFT JOIN authusers u ON u.Id=f.PanelUserId WHERE f.InterviewId=@InterviewId AND (@PanelUserId IS NULL OR f.PanelUserId=@PanelUserId) ORDER BY f.SubmittedAt,f.Id", new { InterviewId = interviewId, PanelUserId = panelUserId })).ToList();
        if (rows.Count == 0) return rows;
        var ids = rows.Select(row => row.Id).ToArray();
        var scores = (await db.QueryAsync<RecruitmentInterviewFeedbackCompetencyScore>(@"SELECT s.*,d.CompetencyCode,COALESCE(NULLIF(s.CompetencyName,''),d.CompetencyName) CompetencyName,(s.Score>=s.MinimumScore) MeetsMinimum FROM recruitment_interview_feedback_competency_scores s LEFT JOIN recruitment_interview_competency_definitions d ON d.Id=s.CompetencyId WHERE s.InterviewFeedbackId IN @Ids ORDER BY s.InterviewFeedbackId,s.Id", new { Ids = ids })).ToLookup(row => row.InterviewFeedbackId);
        foreach (var row in rows) row.CompetencyScores = scores[row.Id].ToList();
        return rows;
    }

    private static List<SaveRecruitmentInterviewFeedbackCompetencyScore> LegacyCompetencyScores(string json, IReadOnlyCollection<InterviewCompetencyConfigRow> configured)
    {
        try
        {
            using var document = JsonDocument.Parse(json);
            if (document.RootElement.ValueKind != JsonValueKind.Object) return [];
            var result = new List<SaveRecruitmentInterviewFeedbackCompetencyScore>();
            foreach (var property in document.RootElement.EnumerateObject())
            {
                if (!property.Value.TryGetDecimal(out var score)) continue;
                var config = configured.FirstOrDefault(row => string.Equals(row.CompetencyCode, property.Name, StringComparison.OrdinalIgnoreCase) || string.Equals(row.CompetencyName, property.Name, StringComparison.OrdinalIgnoreCase));
                if (config is not null) result.Add(new SaveRecruitmentInterviewFeedbackCompetencyScore { InterviewStageCompetencyId = config.Id, Score = score });
            }
            return result;
        }
        catch { return []; }
    }

    private static async Task<(PipelineOfferPolicyContext? Policy, string Error)> PipelineOfferPolicyAsync(
        MySqlConnection db,
        long applicationId,
        decimal offeredCtc,
        string currency,
        long? offerId = null,
        long? savedConfigurationId = null,
        long? savedStageInstanceId = null)
    {
        const string select = @"SELECT a.ClientId,a.PositionId,si.Id PipelineStageInstanceId,oc.Id StageOfferConfigurationId,
oc.OfferTemplateId,oc.ApprovalWorkflowId,oc.BudgetBasis,oc.MaximumVariancePercent,
oc.RequireApprovalWhenVarianceExceeded,oc.VarianceApprovalWorkflowId,oc.CandidateResponseValidityDays,
p.BudgetAvailable,p.BudgetAmount,p.SalaryMax,p.Currency PositionCurrency,p.ApprovedPositions
FROM recruitment_candidate_applications a
JOIN recruitment_open_positions p ON p.Id=a.PositionId
JOIN recruitment_application_pipeline_instances pi ON pi.ApplicationId=a.Id AND pi.Status='Active'
JOIN recruitment_application_stage_instances si ON si.Id=pi.CurrentStageInstanceId AND si.ApplicationId=a.Id AND si.Status IN ('Active','Paused')
JOIN recruitment_pipeline_stages ps ON ps.Id=si.PipelineStageId AND ps.PipelineVersionId=pi.PipelineVersionId AND ps.StageType='Offer'
JOIN recruitment_stage_offer_configurations oc ON oc.PipelineStageId=ps.Id
WHERE a.Id=@ApplicationId";
        var policy = await db.QueryFirstOrDefaultAsync<PipelineOfferPolicyContext>(select, new { ApplicationId = applicationId });
        if (policy is null && savedConfigurationId is > 0)
        {
            policy = await db.QueryFirstOrDefaultAsync<PipelineOfferPolicyContext>(@"SELECT a.ClientId,a.PositionId,si.Id PipelineStageInstanceId,
oc.Id StageOfferConfigurationId,oc.OfferTemplateId,oc.ApprovalWorkflowId,oc.BudgetBasis,
oc.MaximumVariancePercent,oc.RequireApprovalWhenVarianceExceeded,oc.VarianceApprovalWorkflowId,
oc.CandidateResponseValidityDays,p.BudgetAvailable,p.BudgetAmount,p.SalaryMax,p.Currency PositionCurrency,p.ApprovedPositions
FROM recruitment_candidate_applications a
JOIN recruitment_open_positions p ON p.Id=a.PositionId
JOIN recruitment_application_pipeline_instances pi ON pi.ApplicationId=a.Id
JOIN recruitment_stage_offer_configurations oc ON oc.Id=@ConfigurationId
JOIN recruitment_pipeline_stages ps ON ps.Id=oc.PipelineStageId AND ps.PipelineVersionId=pi.PipelineVersionId AND ps.StageType='Offer'
LEFT JOIN recruitment_application_stage_instances si ON si.Id=@StageInstanceId AND si.ApplicationId=a.Id AND si.PipelineStageId=ps.Id
WHERE a.Id=@ApplicationId", new { ApplicationId = applicationId, ConfigurationId = savedConfigurationId, StageInstanceId = savedStageInstanceId });
        }
        if (policy is null)
        {
            if (savedConfigurationId is > 0) return (null, "");
            var hasActivePipeline = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*)
FROM recruitment_application_pipeline_instances pi
JOIN recruitment_application_stage_instances si ON si.Id=pi.CurrentStageInstanceId AND si.Status IN ('Active','Paused')
WHERE pi.ApplicationId=@ApplicationId AND pi.Status='Active'", new { ApplicationId = applicationId });
            return hasActivePipeline > 0
                ? (null, "Move the candidate to the configured Offer stage before creating or releasing an offer.")
                : (null, "");
        }

        policy.BudgetBasis = NormalizeOfferBudgetBasis(policy.BudgetBasis);
        if (policy.BudgetBasis != "SalaryRangeMaximum" && !policy.BudgetAvailable)
            return (null, "The offer stage uses an approved-budget basis, but budget availability is not approved for this open position.");
        policy.ApprovedBudgetAmount = EffectiveOfferBudgetCeiling(policy.BudgetBasis, policy.BudgetAvailable,
            policy.BudgetAmount, policy.ApprovedPositions, policy.SalaryMax);
        if (policy.ApprovedBudgetAmount <= 0)
            return (null, policy.BudgetBasis == "SalaryRangeMaximum"
                ? "The offer stage uses salary-range maximum, but the open position has no approved maximum salary."
                : "The offer stage uses approved budget, but the open position has no positive approved budget amount.");
        if (!string.IsNullOrWhiteSpace(policy.PositionCurrency)
            && !policy.PositionCurrency.Equals(currency, StringComparison.OrdinalIgnoreCase))
            return (null, $"Offer currency must match the approved position currency ({policy.PositionCurrency.ToUpperInvariant()}).");
        if (policy.OfferTemplateId is > 0)
        {
            var validTemplate = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_templates
WHERE Id=@Id AND IsActive=TRUE AND ClientId IN (0,@ClientId)
AND LOWER(TemplateType) LIKE '%offer%'", new { Id = policy.OfferTemplateId.Value, policy.ClientId });
            if (validTemplate == 0) return (null, "The offer template configured for the current pipeline stage is inactive, is not an offer template, or belongs to another client.");
        }
        policy.BudgetExposureAmount = offeredCtc;
        if (policy.BudgetBasis == "ApprovedTotal")
        {
            var mismatchedCurrencies = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_offers existingOffer
JOIN recruitment_candidate_applications existingApplication ON existingApplication.Id=existingOffer.ApplicationId
WHERE existingApplication.PositionId=@PositionId AND existingOffer.Id<>COALESCE(@OfferId,0)
AND existingOffer.Status NOT IN ('Rejected','Expired','Withdrawn')
AND UPPER(existingOffer.Currency)<>UPPER(@Currency)", new { policy.PositionId, OfferId = offerId, Currency = policy.PositionCurrency });
            if (mismatchedCurrencies > 0)
                return (null, "The total approved budget cannot be evaluated because another active offer for this position uses a different currency.");
            var committed = await db.ExecuteScalarAsync<decimal?>(@"SELECT COALESCE(SUM(existingOffer.OfferedCtc),0)
FROM recruitment_offers existingOffer
JOIN recruitment_candidate_applications existingApplication ON existingApplication.Id=existingOffer.ApplicationId
WHERE existingApplication.PositionId=@PositionId AND existingOffer.Id<>COALESCE(@OfferId,0)
AND existingOffer.Status NOT IN ('Rejected','Expired','Withdrawn')", new { policy.PositionId, OfferId = offerId }) ?? 0;
            policy.BudgetExposureAmount = committed + offeredCtc;
        }
        policy.VariancePercent = Math.Round(
            (policy.BudgetExposureAmount - policy.ApprovedBudgetAmount) * 100m / policy.ApprovedBudgetAmount,
            2,
            MidpointRounding.AwayFromZero);
        policy.VarianceExceeded = policy.VariancePercent > policy.MaximumVariancePercent;
        policy.CandidateResponseValidityDays = Math.Clamp(policy.CandidateResponseValidityDays, 1, 365);
        return (policy, "");
    }

    private static async Task<int> ResolveOfferWorkflowRequestorAsync(MySqlConnection db, long applicationId, int fallbackUserId) =>
        await db.ExecuteScalarAsync<int?>(@"SELECT COALESCE(requesterUser.Id,applicationRecruiter.Id,positionRecruiter.Id,fallbackUser.Id)
FROM recruitment_candidate_applications applicationRow
JOIN recruitment_open_positions positionRow ON positionRow.Id=applicationRow.PositionId
LEFT JOIN recruitment_requisitions requisition ON requisition.Id=positionRow.RequisitionId AND requisition.Status='Approved'
LEFT JOIN authusers requesterUser ON requesterUser.Id=requisition.RequestedByUserId AND requesterUser.IsActive=TRUE
LEFT JOIN authusers applicationRecruiter ON applicationRecruiter.Id=applicationRow.RecruiterUserId AND applicationRecruiter.IsActive=TRUE
LEFT JOIN authusers positionRecruiter ON positionRecruiter.Id=positionRow.RecruiterUserId AND positionRecruiter.IsActive=TRUE
LEFT JOIN authusers fallbackUser ON fallbackUser.Id=@FallbackUserId AND fallbackUser.IsActive=TRUE
WHERE applicationRow.Id=@ApplicationId LIMIT 1", new { ApplicationId = applicationId, FallbackUserId = fallbackUserId }) ?? 0;

    private static DateTime CandidateResponseExpiry(DateTime proposedJoiningDate, int validityDays)
        => ResolveOfferExpiry(proposedJoiningDate, null, validityDays, DateTime.Today)!.Value;

    internal static DateTime? ResolveOfferExpiry(DateTime proposedJoiningDate, DateTime? reviewedExpiry, int? validityDays, DateTime today)
    {
        if (reviewedExpiry.HasValue) return reviewedExpiry.Value.Date;
        if (!validityDays.HasValue) return null;
        var configuredExpiry = today.Date.AddDays(Math.Clamp(validityDays.Value, 1, 365));
        return proposedJoiningDate.Date < configuredExpiry ? proposedJoiningDate.Date : configuredExpiry;
    }

    internal static decimal EffectiveOfferBudgetCeiling(string basis, bool available, decimal budget, int openings, decimal salaryMax)
    {
        var perOpening = budget > 0 ? Math.Round(budget / Math.Max(1, openings), 2, MidpointRounding.AwayFromZero) : salaryMax;
        return basis == "ApprovedTotal" ? budget
            : basis == "SalaryRangeMaximum" ? available && budget > 0 ? Math.Min(salaryMax, perOpening) : salaryMax
            : perOpening;
    }

    private static string NormalizeOfferBudgetBasis(string value) => (value ?? "").Trim().ToUpperInvariant() switch
    {
        "APPROVEDTOTAL" => "ApprovedTotal",
        "SALARYRANGEMAXIMUM" => "SalaryRangeMaximum",
        _ => "ApprovedMaximum"
    };

    private async Task<IEnumerable<RecruitmentOffer>> OfferRowsAsync(MySqlConnection db, AuthUser user, long? applicationId, long[]? applicationIds)
    {
        var rows = await db.QueryAsync<RecruitmentOffer>(@"SELECT o.*,TRIM(CONCAT(COALESCE(c.FirstName,''),' ',COALESCE(c.LastName,''))) CandidateName,p.PositionTitle,
COALESCE(t.TemplateName,'') OfferTemplateName,
final.Id FinalApprovalWorkflowInstanceId,COALESCE(final.Status,'Not requested') FinalApprovalStatus,
((CASE WHEN signing.Id IS NULL THEN (@FinalEnabled=TRUE AND o.ClientId=@FinalClientId)
 ELSE signing.IsEnabled=TRUE AND CAST(JSON_UNQUOTE(JSON_EXTRACT(signing.SettingsJson,'$.FinalApproverUserId')) AS UNSIGNED)>0 END)
 AND o.Status='Accepted') CanRequestFinalOffer,
(SELECT h.Comment FROM workflowhistory h WHERE h.InstanceId=final.Id AND h.Action='FinalDocumentGenerated' ORDER BY h.Id DESC LIMIT 1) FinalOfferLetterAttachmentPublicId,
(SELECT h.Comment FROM workflowhistory h WHERE h.InstanceId=final.Id AND h.Action='FinalDocumentFailed' ORDER BY h.Id DESC LIMIT 1) FinalOfferError
FROM recruitment_offers o
JOIN recruitment_candidate_applications a ON a.Id=o.ApplicationId
JOIN recruitment_candidates c ON c.Id=a.CandidateId
JOIN recruitment_open_positions p ON p.Id=a.PositionId
LEFT JOIN recruitment_templates t ON t.Id=o.OfferTemplateId
LEFT JOIN workflowinstances final ON final.Id=(SELECT MAX(w.Id) FROM workflowinstances w WHERE w.ResourceType='RecruitmentFinalOffer' AND w.ResourceId=CAST(o.Id AS CHAR))
LEFT JOIN modulesettings signing ON signing.client_id=o.ClientId AND signing.ModuleCode=CONCAT('recruitment_final_offer_signing:',o.ClientId)
WHERE (@ClientId IS NULL OR o.ClientId=@ClientId) AND (@ApplicationId IS NULL OR o.ApplicationId=@ApplicationId)
AND (@UseIds=FALSE OR o.ApplicationId IN @Ids) ORDER BY o.UpdatedAt DESC", new { ClientId = user.ClientId, ApplicationId = applicationId, UseIds = applicationIds is { Length: > 0 }, Ids = applicationIds ?? [0L],
    FinalEnabled = configuration.GetValue<bool>("OfferSigning:Uidai:PostAcceptanceEnabled"), FinalClientId = configuration.GetValue<int>("OfferSigning:Uidai:ClientId") });
        var permitted = await RecruitmentPipelineStageAccess.AllowedApplicationIdsAsync(db, rows.Select(r => r.ApplicationId), user);
        return rows.Where(r => permitted.Contains(r.ApplicationId)).ToList();
    }

    private static Task<ResumeJobContextRow?> ResumeJobContextAsync(MySqlConnection db, long positionId, int clientId) =>
        db.QueryFirstOrDefaultAsync<ResumeJobContextRow>(@"SELECT p.Id PositionId,p.Status,p.PositionTitle,p.PositionCategory,p.Department,
COALESCE(p.RequiredSkills,'') RequiredSkills,COALESCE(p.PreferredSkills,'') PreferredSkills,
COALESCE(p.ExperienceRange,'') ExperienceRange,COALESCE(p.JobLocation,'') JobLocation,
COALESCE(r.Qualification,'') Qualification,COALESCE(r.Certifications,'') Certifications,
COALESCE(jd.Title,'') JobDescriptionTitle,COALESCE(jd.Summary,'') JobDescriptionSummary,
COALESCE(jd.RolePurpose,'') JobDescriptionRolePurpose
FROM recruitment_open_positions p
LEFT JOIN recruitment_requisitions r ON r.Id=p.RequisitionId AND r.ClientId=p.ClientId
LEFT JOIN recruitment_job_description_versions jd ON jd.Id=p.ApprovedJobDescriptionVersionId AND jd.ClientId=p.ClientId
WHERE p.Id=@PositionId AND p.ClientId=@ClientId LIMIT 1", new { PositionId = positionId, ClientId = clientId });

    private static IReadOnlyList<string> ResumeJobContextParts(ResumeJobContextRow? row) => row is null
        ? []
        : new[]
        {
            row.JobDescriptionTitle, row.PositionTitle, row.PositionCategory, row.Department,
            row.RequiredSkills, row.PreferredSkills, row.ExperienceRange, row.Qualification,
            row.Certifications, row.JobLocation, row.JobDescriptionSummary, row.JobDescriptionRolePurpose
        }.Where(value => !string.IsNullOrWhiteSpace(value)).ToArray();

    private static async Task<RecruitmentCandidate?> CandidateByIdAsync(MySqlConnection db, long id) => await db.QueryFirstOrDefaultAsync<RecruitmentCandidate>($"{CandidateSelect} WHERE c.Id=@Id", new { Id = id, ScopeClientId = (int?)null });

    private static async Task<IEnumerable<PersonActivityEvent>> ActivityForCandidateAsync(MySqlConnection db, long candidateId, AuthUser user)
    {
        var events = (await db.QueryAsync<PersonActivityEvent>(@"SELECT p.*,COALESCE(u.DisplayName,u.Email,'System') ActorName FROM person_activity_events p LEFT JOIN authusers u ON u.Id=p.ActorUserId WHERE p.CandidateId=@CandidateId AND (@ClientId IS NULL OR p.ClientId=@ClientId)", new { CandidateId = candidateId, ClientId = user.ClientId })).ToList();
        events.AddRange(await db.QueryAsync<PersonActivityEvent>(@"SELECT history.Id,applicationRow.ClientId,@CandidateId CandidateId,NULL EmployeeId,'PIPELINE' ModuleCode,
'APPLICATION_STAGE_CHANGED' EventType,CONCAT('Moved to ',history.ToStage) EventTitle,
CONCAT(history.FromStage,' to ',history.ToStage,CASE WHEN history.Reason='' THEN '' ELSE CONCAT(' / ',history.Reason) END) EventSummary,
'RecruitmentApplication' ResourceType,CAST(history.ApplicationId AS CHAR) ResourceId,history.ChangedByUserId ActorUserId,
COALESCE(actor.DisplayName,actor.Email,'System') ActorName,'HR' Visibility,FALSE IsSensitive,'{}' MetadataJson,
history.ChangedAt OccurredAt,history.ChangedAt CreatedAt
FROM recruitment_application_stage_history history
JOIN recruitment_candidate_applications applicationRow ON applicationRow.Id=history.ApplicationId
LEFT JOIN authusers actor ON actor.Id=history.ChangedByUserId
WHERE applicationRow.CandidateId=@CandidateId AND (@ClientId IS NULL OR applicationRow.ClientId=@ClientId)", new { CandidateId = candidateId, ClientId = user.ClientId }));
        events.AddRange(await db.QueryAsync<PersonActivityEvent>(@"SELECT l.id Id,l.client_id ClientId,@CandidateId CandidateId,NULL EmployeeId,'DOCUMENTS' ModuleCode,CONCAT('DOCUMENT_',l.action) EventType,CONCAT('Candidate document ',LOWER(l.action)) EventTitle,COALESCE(JSON_UNQUOTE(JSON_EXTRACT(l.metadata_json,'$.publicId')),'') EventSummary,'Attachment' ResourceType,COALESCE(CAST(l.attachment_id AS CHAR),'') ResourceId,l.actor_user_id ActorUserId,COALESCE(u.DisplayName,u.Email,'System') ActorName,'HR' Visibility,TRUE IsSensitive,l.metadata_json MetadataJson,l.created_at_utc OccurredAt,l.created_at_utc CreatedAt FROM attachment_audit_logs l LEFT JOIN authusers u ON u.Id=l.actor_user_id WHERE l.entity_type='CANDIDATE' AND l.entity_id=@CandidateId AND l.success=TRUE", new { CandidateId = candidateId }));
        return events.OrderByDescending(row => row.OccurredAt).ThenByDescending(row => row.Id).Take(1000);
    }

    private static async Task HydrateScoringProfilesAsync(MySqlConnection db, IReadOnlyCollection<RecruitmentAtsScoringProfile> profiles)
    {
        if (profiles.Count == 0) return;
        var ids = profiles.Select(row => row.Id).Where(id => id > 0).ToArray();
        var criteria = ids.Length == 0
            ? new List<RecruitmentAtsScoringCriterion>()
            : (await db.QueryAsync<RecruitmentAtsScoringCriterion>(@"SELECT Id,ScoringProfileId,CriterionCode,CriterionLabel,EvaluationType,Weight,DisplayOrder,IsActive FROM recruitment_ats_profile_criteria WHERE ScoringProfileId IN @Ids ORDER BY ScoringProfileId,DisplayOrder,Id", new { Ids = ids })).ToList();
        var lookup = criteria.GroupBy(row => row.ScoringProfileId).ToDictionary(group => group.Key, group => group.ToList());
        foreach (var profile in profiles)
            profile.Criteria = lookup.GetValueOrDefault(profile.Id) ?? DefaultScoringCriteria();
    }

    private static async Task HydrateResumeIntelligenceAsync(MySqlConnection db, IReadOnlyCollection<RecruitmentCandidateResume> resumes)
    {
        if (resumes.Count == 0) return;
        var ids = resumes.Select(row => row.Id).ToArray();
        var facts = (await db.QueryAsync<RecruitmentResumeParseFacts>("SELECT * FROM recruitment_resume_parse_facts WHERE ResumeId IN @Ids", new { Ids = ids })).ToDictionary(row => row.ResumeId);
        var runs = (await db.QueryAsync<RecruitmentResumeParserRun>("SELECT * FROM recruitment_resume_parser_runs WHERE ResumeId IN @Ids ORDER BY ResumeId,StartedAt DESC,Id DESC", new { Ids = ids })).GroupBy(row => row.ResumeId).ToDictionary(group => group.Key, group => group.ToList());
        var sections = (await db.QueryAsync<RecruitmentResumeSection>("SELECT * FROM recruitment_resume_sections WHERE ResumeId IN @Ids ORDER BY ResumeId,DisplayOrder,Id", new { Ids = ids })).GroupBy(row => row.ResumeId).ToDictionary(group => group.Key, group => group.ToList());
        var skills = (await db.QueryAsync<RecruitmentResumeParsedSkill>("SELECT Id,ResumeId,SkillId,SkillName,MatchedTerm,EvidenceExcerpt,Confidence FROM recruitment_resume_skills WHERE ResumeId IN @Ids ORDER BY ResumeId,Confidence DESC,SkillName", new { Ids = ids })).GroupBy(row => row.ResumeId).ToDictionary(group => group.Key, group => group.ToList());
        foreach (var resume in resumes)
        {
            resume.ParseFacts = facts.GetValueOrDefault(resume.Id);
            resume.ParserRuns = runs.GetValueOrDefault(resume.Id) ?? [];
            resume.Sections = sections.GetValueOrDefault(resume.Id) ?? [];
            resume.ParsedSkills = skills.GetValueOrDefault(resume.Id) ?? [];
            resume.ParsedJson = "{}";
        }
    }

    private static async Task HydrateScoresAsync(MySqlConnection db, IReadOnlyCollection<RecruitmentApplicationScore> scores)
    {
        if (scores.Count == 0) return;
        var ids = scores.Select(row => row.Id).ToArray();
        var components = (await db.QueryAsync<RecruitmentApplicationScoreComponent>("SELECT * FROM recruitment_application_score_components WHERE ApplicationScoreId IN @Ids ORDER BY ApplicationScoreId,DisplayOrder,Id", new { Ids = ids })).GroupBy(row => row.ApplicationScoreId).ToDictionary(group => group.Key, group => group.ToList());
        var skills = (await db.QueryAsync<RecruitmentApplicationScoreSkillMatch>("SELECT * FROM recruitment_application_score_skill_matches WHERE ApplicationScoreId IN @Ids ORDER BY ApplicationScoreId,SkillType,SkillName", new { Ids = ids })).GroupBy(row => row.ApplicationScoreId).ToDictionary(group => group.Key, group => group.ToList());
        var evidence = (await db.QueryAsync<RecruitmentApplicationScoreEvidence>("SELECT * FROM recruitment_application_score_evidence WHERE ApplicationScoreId IN @Ids ORDER BY ApplicationScoreId,CriterionCode,Id", new { Ids = ids })).GroupBy(row => row.ApplicationScoreId).ToDictionary(group => group.Key, group => group.ToList());
        var snapshots = (await db.QueryAsync<RecruitmentApplicationScorePositionSnapshot>("SELECT * FROM recruitment_application_score_position_snapshots WHERE ApplicationScoreId IN @Ids", new { Ids = ids })).ToDictionary(row => row.ApplicationScoreId);
        foreach (var score in scores)
        {
            var status = RecruitmentAtsDomainRules.EffectiveScoreStatus(score.OverrideScore ?? score.TotalScore, score.ShortlistThreshold, score.ScoreStatus);
            if (score.IsCurrent && status != score.ScoreStatus)
            {
                score.ScoreStatus = status;
                score.Recommendation = "Eligible - ATS cutoff met";
                score.ExplanationText = "The ATS cutoff is met. Missing or unverified skills remain available below as advisory evidence.";
            }
            score.Components = components.GetValueOrDefault(score.Id) ?? [];
            score.SkillMatches = skills.GetValueOrDefault(score.Id) ?? [];
            score.Evidence = evidence.GetValueOrDefault(score.Id) ?? [];
            score.PositionSnapshot = snapshots.GetValueOrDefault(score.Id);
            score.ComponentScoresJson = JsonSerializer.Serialize(score.Components.ToDictionary(row => row.CriterionCode, row => row.AwardedScore, StringComparer.OrdinalIgnoreCase));
            score.MatchedSkillsJson = JsonSerializer.Serialize(score.SkillMatches.Where(row => row.MatchStatus == "Matched").Select(row => row.SkillName).Distinct(StringComparer.OrdinalIgnoreCase));
            score.MissingSkillsJson = JsonSerializer.Serialize(score.SkillMatches.Where(row => row.MatchStatus == "Missing").Select(row => row.SkillName).Distinct(StringComparer.OrdinalIgnoreCase));
            score.ExplanationJson = JsonSerializer.Serialize(new { summary = score.Recommendation, threshold = score.ShortlistThreshold, note = score.ExplanationText });
        }
        await ApplyScoreEligibilityAsync(db, scores);
    }

    private static (List<RecruitmentAtsScoringCriterion> Criteria, string Error) NormalizeScoringCriteria(RecruitmentAtsScoringProfile profile)
    {
        var criteria = (profile.Criteria ?? []).Select(row => new RecruitmentAtsScoringCriterion
        {
            CriterionCode = (row.CriterionCode ?? "").Trim(),
            CriterionLabel = (row.CriterionLabel ?? "").Trim(),
            EvaluationType = (row.EvaluationType ?? "").Trim(),
            Weight = row.Weight,
            DisplayOrder = row.DisplayOrder,
            IsActive = row.IsActive
        }).ToList();
        if (criteria.Count == 0) return ([], "At least one ATS scoring criterion is required.");
        var duplicate = criteria.GroupBy(row => row.CriterionCode, StringComparer.OrdinalIgnoreCase).FirstOrDefault(group => group.Count() > 1);
        if (duplicate is not null) return ([], $"ATS criterion '{duplicate.Key}' is duplicated.");
        var unknown = criteria.Where(row => !AtsWeightKeys.Contains(row.CriterionCode, StringComparer.OrdinalIgnoreCase)).Select(row => row.CriterionCode).ToArray();
        if (unknown.Length > 0) return ([], $"Unsupported ATS criteria: {string.Join(", ", unknown)}.");
        if (criteria.Any(row => row.Weight is < 0 or > 100)) return ([], "Every ATS criterion weight must be between 0 and 100.");
        if (criteria.Where(row => row.IsActive).Sum(row => row.Weight) != 100) return ([], "Active ATS criterion weights must total exactly 100.");
        foreach (var criterion in criteria)
        {
            var definition = AtsCriterionDefinitions.First(row => row.Code.Equals(criterion.CriterionCode, StringComparison.OrdinalIgnoreCase));
            criterion.CriterionCode = definition.Code;
            criterion.CriterionLabel = definition.Label;
            criterion.EvaluationType = definition.EvaluationType;
            criterion.DisplayOrder = criterion.DisplayOrder <= 0 ? definition.DisplayOrder : criterion.DisplayOrder;
        }
        return (criteria.OrderBy(row => row.DisplayOrder).ToList(), "");
    }

    private static List<RecruitmentAtsScoringCriterion> DefaultScoringCriteria() => AtsCriterionDefinitions.Select(definition => new RecruitmentAtsScoringCriterion
    {
        CriterionCode = definition.Code,
        CriterionLabel = definition.Label,
        EvaluationType = definition.EvaluationType,
        Weight = definition.DefaultWeight,
        DisplayOrder = definition.DisplayOrder,
        IsActive = true
    }).ToList();

    private static CalculatedSkillMatch ResolveSkillMatch(string originalResumeText, string normalizedResumeText, string skillName, string skillType, IReadOnlyDictionary<string, string[]> aliases, JdSkillScoringRow? requirement = null)
    {
        var normalizedTerm = NormalizeSearch(skillName);
        var group = aliases.FirstOrDefault(pair => NormalizeSearch(pair.Key) == normalizedTerm || pair.Value.Any(alias => NormalizeSearch(alias) == normalizedTerm));
        var candidates = string.IsNullOrWhiteSpace(group.Key) ? new[] { skillName } : group.Value.Append(group.Key).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        var matched = candidates.FirstOrDefault(term => ContainsTerm(normalizedResumeText, term)) ?? "";
        var hasSkillEvidence = !string.IsNullOrWhiteSpace(matched);
        var method = !hasSkillEvidence ? "Missing" : matched.Equals(skillName, StringComparison.OrdinalIgnoreCase) ? "Exact" : "Alias";
        return new CalculatedSkillMatch(
            skillType,
            skillName,
            hasSkillEvidence,
            false,
            hasSkillEvidence ? RecruitmentAtsDomainRules.Matched : RecruitmentAtsDomainRules.Missing,
            matched,
            hasSkillEvidence ? ExtractEvidenceExcerpt(originalResumeText, matched) : "",
            requirement?.WeightPercent ?? 0,
            requirement?.MinimumYears ?? 0,
            requirement?.MinimumProficiency ?? "",
            method,
            hasSkillEvidence ? .95m : 0m,
            0m,
            candidates,
            null);
    }

    private List<CalculatedSkillMatch> ApplySemanticSkillMatches(IEnumerable<CalculatedSkillMatch> matches, SemanticDocument document, decimal minimumSimilarity)
    {
        return matches.Select(skill =>
        {
            if (skill.HasSkillEvidence) return skill;
            var semantic = semanticScoring.FindBest(skill.SkillName, document);
            if (semantic.Similarity < minimumSimilarity) return skill with { SemanticSimilarity = semantic.Similarity };
            return skill with
            {
                HasSkillEvidence = true,
                MatchStatus = RecruitmentAtsDomainRules.Matched,
                MatchMethod = "Semantic",
                MatchedTerm = Truncate(semantic.Evidence, 180),
                EvidenceExcerpt = Truncate(semantic.Evidence, 500),
                Confidence = semantic.Similarity,
                SemanticSimilarity = semantic.Similarity
            };
        }).ToList();
    }

    private static CalculatedSkillMatch EvaluateSkillRequirement(string resumeText, CalculatedSkillMatch skill)
    {
        if (!skill.HasSkillEvidence)
            return skill with
            {
                IsRequirementMet = false,
                MatchStatus = RecruitmentAtsDomainRules.Missing,
                EvidenceExcerpt = $"No resume evidence was found for the {skill.SkillType.ToLowerInvariant()} skill '{skill.SkillName}'."
            };
        if (skill.MinimumYears <= 0)
            return skill with { IsRequirementMet = true, MatchStatus = RecruitmentAtsDomainRules.Matched };

        var duration = RecruitmentAtsDomainRules.FindSkillSpecificDuration(resumeText, skill.DurationTerms);
        if (!duration.IsEstablished)
            return skill with
            {
                IsRequirementMet = false,
                MatchStatus = RecruitmentAtsDomainRules.NeedsReview,
                SkillSpecificYears = null,
                Confidence = Math.Min(skill.Confidence, .5m),
                EvidenceExcerpt = AppendSkillEvidence(skill.EvidenceExcerpt, $"Skill was found, but the resume does not establish skill-specific duration against the {skill.MinimumYears:0.##}-year requirement. Human review is required.")
            };

        var requirementMet = duration.Years >= skill.MinimumYears;
        return skill with
        {
            IsRequirementMet = requirementMet,
            MatchStatus = requirementMet ? RecruitmentAtsDomainRules.Matched : RecruitmentAtsDomainRules.InsufficientExperience,
            SkillSpecificYears = duration.Years,
            EvidenceExcerpt = AppendSkillEvidence(skill.EvidenceExcerpt, $"Skill-specific duration evidence: '{duration.Evidence}' ({duration.Years:0.##} years); requirement {skill.MinimumYears:0.##} years.")
        };
    }

    private static string SkillEvidenceSummary(IReadOnlyCollection<CalculatedSkillMatch> matches)
    {
        var matched = matches.Count(row => row.IsRequirementMet);
        var needsReview = matches.Count(row => row.MatchStatus == RecruitmentAtsDomainRules.NeedsReview);
        var insufficient = matches.Count(row => row.MatchStatus == RecruitmentAtsDomainRules.InsufficientExperience);
        var missing = matches.Count(row => row.MatchStatus == RecruitmentAtsDomainRules.Missing);
        var semantic = matches.Count(row => row.HasSkillEvidence && row.MatchMethod == "Semantic");
        return $"{matched} of {matches.Count} requirements met; {missing} missing, {insufficient} below minimum experience, {needsReview} need review{(semantic > 0 ? $", {semantic} semantic" : "")}";
    }

    private static Task InsertSemanticEvidenceAsync(MySqlConnection db, MySqlTransaction transaction, long scoreId, string criterionCode, string expected, SemanticComparison comparison, long? sectionId)
    {
        if (string.IsNullOrWhiteSpace(expected) || comparison.Similarity <= 0) return Task.CompletedTask;
        return db.ExecuteAsync(@"INSERT INTO recruitment_application_score_evidence (ApplicationScoreId,CriterionCode,EvidenceType,ExpectedValue,ActualValue,MatchStatus,Confidence,ResumeSectionId) VALUES (@ScoreId,@CriterionCode,'LocalSemanticVector',@Expected,@Actual,@Status,@Confidence,@ResumeSectionId)", new
        {
            ScoreId = scoreId,
            CriterionCode = criterionCode,
            Expected = Truncate(expected, 1000),
            Actual = Truncate(comparison.Evidence, 1000),
            Status = comparison.CalibratedRatio >= .75m ? "Matched" : comparison.CalibratedRatio > 0 ? "Partial" : "NotMatched",
            Confidence = comparison.Similarity,
            ResumeSectionId = sectionId
        }, transaction);
    }

    private static decimal SkillRequirementRatio(IReadOnlyCollection<CalculatedSkillMatch> matches)
    {
        if (matches.Count == 0) return 1m;
        var rows = matches.ToArray();
        var normalizedWeights = RecruitmentAtsDomainRules.NormalizeBucketWeights(rows.Select(row => row.RequirementWeight));
        return Math.Clamp(rows.Select((row, index) => row.IsRequirementMet ? normalizedWeights[index] : 0m).Sum(), 0, 1);
    }

    private static string RequiredSkillSummary(IReadOnlyCollection<CalculatedSkillMatch> requiredMatches)
    {
        if (requiredMatches.Count == 0) return "No must-have skills were configured";
        var exceptions = requiredMatches.Where(match => !match.IsRequirementMet).Select(match => match.MatchStatus switch
        {
            RecruitmentAtsDomainRules.Missing => $"{match.SkillName}: missing",
            RecruitmentAtsDomainRules.InsufficientExperience => $"{match.SkillName}: {match.SkillSpecificYears:0.##} of {match.MinimumYears:0.##} years evidenced",
            RecruitmentAtsDomainRules.NeedsReview => $"{match.SkillName}: {match.MinimumYears:0.##}-year duration unverified",
            _ => $"{match.SkillName}: {match.MatchStatus}"
        }).ToArray();
        return exceptions.Length == 0
            ? $"All {requiredMatches.Count} required skills evidenced"
            : $"Required-skill evidence: {string.Join("; ", exceptions)}";
    }

    private static string SkillRequirementExpected(CalculatedSkillMatch skill) => skill.MinimumYears > 0
        ? $"{skill.SkillName}; at least {skill.MinimumYears:0.##} years of skill-specific experience"
        : $"{skill.SkillName}; resume evidence required";

    private static string SkillRequirementActual(CalculatedSkillMatch skill) => skill.MatchStatus switch
    {
        RecruitmentAtsDomainRules.Missing => "No skill evidence found in the resume.",
        RecruitmentAtsDomainRules.NeedsReview => "Skill evidence found; skill-specific duration could not be established from the resume.",
        RecruitmentAtsDomainRules.InsufficientExperience => $"Resume establishes {skill.SkillSpecificYears:0.##} years of skill-specific experience.",
        _ when skill.SkillSpecificYears.HasValue => $"Resume establishes {skill.SkillSpecificYears:0.##} years of skill-specific experience.",
        _ => $"Skill evidence found using {skill.MatchMethod.ToLowerInvariant()} matching."
    };

    private static string AppendSkillEvidence(string existing, string detail) => Truncate(string.Join(" ", new[] { existing, detail }.Where(value => !string.IsNullOrWhiteSpace(value))), 500);

    private static string ExtractEvidenceExcerpt(string text, string term)
    {
        if (string.IsNullOrWhiteSpace(text) || string.IsNullOrWhiteSpace(term)) return "";
        var index = text.IndexOf(term, StringComparison.OrdinalIgnoreCase);
        if (index < 0) return "";
        var start = Math.Max(0, index - 120);
        var length = Math.Min(text.Length - start, term.Length + 240);
        var excerpt = Regex.Replace(text.Substring(start, length), @"\s+", " ").Trim();
        return excerpt.Length <= 500 ? excerpt : excerpt[..500];
    }

    private static long? EvidenceSectionId(string criterionCode, IReadOnlyDictionary<string, long> sectionIds)
    {
        var preferredCodes = criterionCode switch
        {
            "experience" => new[] { "EXPERIENCE", "SUMMARY" },
            "qualification" => new[] { "EDUCATION", "SUMMARY" },
            "certifications" => new[] { "CERTIFICATIONS", "SKILLS" },
            "roleSimilarity" => new[] { "EXPERIENCE", "SUMMARY" },
            "location" or "noticePeriod" => new[] { "CONTACT", "SUMMARY" },
            _ => new[] { "SKILLS", "SUMMARY" }
        };
        foreach (var code in preferredCodes)
            if (sectionIds.TryGetValue(code, out var id)) return id;
        var fallback = sectionIds.Values.FirstOrDefault();
        return fallback > 0 ? fallback : null;
    }

    private static async Task ExtractCandidateSkillsAsync(MySqlConnection db, RecruitmentCandidate candidate, long resumeId, string text, MySqlTransaction transaction, IReadOnlyList<string>? parsedSkills = null)
    {
        if (string.IsNullOrWhiteSpace(text) && (parsedSkills is null || parsedSkills.Count == 0)) return;
        var search = NormalizeSearch(text);
        var terms = await db.QueryAsync<SkillDictionaryTermRow>(@"SELECT s.Id SkillId,s.SkillName,s.SkillName MatchTerm FROM recruitment_skills s WHERE s.IsActive=TRUE AND s.ClientId IN (0,@ClientId)
UNION ALL SELECT s.Id SkillId,s.SkillName,a.AliasName MatchTerm FROM recruitment_skills s JOIN recruitment_skill_aliases a ON a.SkillId=s.Id WHERE s.IsActive=TRUE AND s.ClientId IN (0,@ClientId)", new { candidate.ClientId }, transaction);
        var matches = terms.GroupBy(row => new { row.SkillId, row.SkillName }).Select(skill =>
        {
            var matchedTerm = skill.Select(row => row.MatchTerm).FirstOrDefault(term => ContainsTerm(search, term));
            return string.IsNullOrWhiteSpace(matchedTerm) ? null : new
            {
                skill.Key.SkillId,
                skill.Key.SkillName,
                MatchedTerm = matchedTerm,
                Evidence = ExtractEvidenceExcerpt(text, matchedTerm)
            };
        }).Where(match => match is not null).ToList();
        if (matches.Count > 0)
        {
            var matchesJson = JsonSerializer.Serialize(matches);
            await db.ExecuteAsync(@"INSERT INTO recruitment_resume_skills (ResumeId,SkillId,SkillName,MatchedTerm,EvidenceExcerpt,Confidence)
SELECT @ResumeId,rowData.SkillId,rowData.SkillName,rowData.MatchedTerm,rowData.Evidence,0.85
FROM JSON_TABLE(@MatchesJson,'$[*]' COLUMNS(
 SkillId BIGINT PATH '$.SkillId',SkillName VARCHAR(180) PATH '$.SkillName',
 MatchedTerm VARCHAR(180) PATH '$.MatchedTerm',Evidence VARCHAR(1000) PATH '$.Evidence')) rowData
ON DUPLICATE KEY UPDATE MatchedTerm=VALUES(MatchedTerm),EvidenceExcerpt=VALUES(EvidenceExcerpt),Confidence=GREATEST(Confidence,VALUES(Confidence))",
                new { ResumeId = resumeId, MatchesJson = matchesJson }, transaction);
            await db.ExecuteAsync(@"INSERT INTO recruitment_candidate_skills (CandidateId,SkillId,SkillName,Source,Confidence)
SELECT @CandidateId,rowData.SkillId,rowData.SkillName,'Resume',0.85
FROM JSON_TABLE(@MatchesJson,'$[*]' COLUMNS(SkillId BIGINT PATH '$.SkillId',SkillName VARCHAR(180) PATH '$.SkillName')) rowData
ON DUPLICATE KEY UPDATE SkillName=VALUES(SkillName),Confidence=GREATEST(Confidence,VALUES(Confidence)),UpdatedAt=UTC_TIMESTAMP()",
                new { CandidateId = candidate.Id, MatchesJson = matchesJson }, transaction);
        }
        var configuredNames = matches.Where(row => row is not null).Select(row => row!.SkillName).ToHashSet(StringComparer.OrdinalIgnoreCase);
        foreach (var skill in (parsedSkills ?? []).Where(value => !string.IsNullOrWhiteSpace(value)).Distinct(StringComparer.OrdinalIgnoreCase).Take(100))
        {
            var name = Truncate(skill.Trim(), 180);
            if (name.Length == 0 || configuredNames.Contains(name)) continue;
            await db.ExecuteAsync(@"INSERT INTO recruitment_resume_skills (ResumeId,SkillId,SkillName,MatchedTerm,EvidenceExcerpt,Confidence)
SELECT @ResumeId,NULL,@SkillName,@SkillName,@Evidence,0.72
WHERE NOT EXISTS (SELECT 1 FROM recruitment_resume_skills WHERE ResumeId=@ResumeId AND LOWER(SkillName)=LOWER(@SkillName))",
                new { ResumeId = resumeId, SkillName = name, Evidence = ExtractEvidenceExcerpt(text, name) }, transaction);
            await db.ExecuteAsync(@"INSERT INTO recruitment_candidate_skills (CandidateId,SkillId,SkillName,Source,Confidence)
SELECT @CandidateId,NULL,@SkillName,'Resume',0.72
WHERE NOT EXISTS (SELECT 1 FROM recruitment_candidate_skills WHERE CandidateId=@CandidateId AND Source='Resume' AND LOWER(SkillName)=LOWER(@SkillName))",
                new { CandidateId = candidate.Id, SkillName = name }, transaction);
        }
    }

    private static Task InsertResumeSectionsAsync(MySqlConnection db, MySqlTransaction transaction, long resumeId, IReadOnlyList<ResumeParsedSection> sections)
    {
        if (sections.Count == 0) return Task.CompletedTask;
        return db.ExecuteAsync(@"INSERT INTO recruitment_resume_sections (ResumeId,SectionCode,Heading,Content,DisplayOrder,Confidence)
SELECT @ResumeId,rowData.SectionCode,rowData.Heading,rowData.Content,rowData.DisplayOrder,rowData.Confidence
FROM JSON_TABLE(@SectionsJson,'$[*]' COLUMNS(
 SectionCode VARCHAR(80) PATH '$.SectionCode',Heading VARCHAR(180) PATH '$.Heading',
 Content LONGTEXT PATH '$.Content',DisplayOrder INT PATH '$.DisplayOrder',Confidence DECIMAL(5,4) PATH '$.Confidence')) rowData",
            new { ResumeId = resumeId, SectionsJson = JsonSerializer.Serialize(sections) }, transaction);
    }

    private static Task ApplyParsedContactAsync(MySqlConnection db, RecruitmentCandidate candidate, ResumeParsedFacts facts, MySqlTransaction transaction)
    {
        var names = SplitName(facts.FullName);
        return db.ExecuteAsync(@"UPDATE recruitment_candidates SET
FirstName=CASE WHEN (FirstName='' OR FirstName='Candidate') AND @FirstName<>'' THEN @FirstName ELSE FirstName END,
LastName=CASE WHEN LastName='' AND @LastName<>'' THEN @LastName ELSE LastName END,
Email=CASE WHEN Email='' THEN @Email ELSE Email END,
NormalizedEmail=CASE WHEN NormalizedEmail='' THEN @NormalizedEmail ELSE NormalizedEmail END,
Phone=CASE WHEN Phone='' THEN @Phone ELSE Phone END,
NormalizedPhone=CASE WHEN NormalizedPhone='' THEN @NormalizedPhone ELSE NormalizedPhone END,
CurrentLocation=CASE WHEN CurrentLocation='' THEN @ResidentialAddress ELSE CurrentLocation END,
TotalExperienceMonths=CASE WHEN TotalExperienceMonths=0 AND @TotalExperienceMonths IS NOT NULL THEN @TotalExperienceMonths ELSE TotalExperienceMonths END,
CurrentCompany=CASE WHEN @ReplaceCurrentCompany=TRUE AND @CurrentCompany<>'' THEN @CurrentCompany ELSE CurrentCompany END,
CurrentTitle=CASE WHEN CurrentTitle='' THEN @CurrentTitle ELSE CurrentTitle END,
HighestQualification=CASE WHEN HighestQualification='' THEN @HighestQualification ELSE HighestQualification END,
UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new
        {
            candidate.Id,
            names.FirstName,
            names.LastName,
            Email = facts.Email,
            NormalizedEmail = NormalizeEmail(facts.Email),
            Phone = facts.Phone,
            NormalizedPhone = NormalizePhone(facts.Phone),
            ResidentialAddress = Truncate(string.IsNullOrWhiteSpace(facts.CurrentLocation) ? facts.ResidentialAddress : facts.CurrentLocation, 180),
            facts.TotalExperienceMonths,
            ReplaceCurrentCompany = string.IsNullOrWhiteSpace(candidate.CurrentCompany)
                || Regex.IsMatch(candidate.CurrentCompany, @"(?i)\b(?:19|20)\d{2}\b.*(?:present|current|now|\b(?:19|20)\d{2}\b)"),
            CurrentCompany = Truncate(facts.CurrentCompany, 180),
            CurrentTitle = Truncate(facts.CurrentTitle, 180),
            HighestQualification = Truncate(facts.HighestQualification, 250)
        }, transaction);
    }

    private static async Task ApplyParsedProfileSectionsAsync(MySqlConnection db, long candidateId, ResumeParsedFacts facts, MySqlTransaction transaction)
    {
        if (facts.Experience.Count > 0)
        {
            var existingExperienceCount = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_experience WHERE CandidateId=@CandidateId", new { CandidateId = candidateId }, transaction);
            var order = 10;
            foreach (var row in facts.Experience.Take(30))
            {
                var startDate = row.StartDate?.ToDateTime(TimeOnly.MinValue);
                var endDate = row.EndDate?.ToDateTime(TimeOnly.MinValue);
                if (existingExperienceCount > 0)
                {
                    await db.ExecuteAsync(@"UPDATE recruitment_candidate_experience SET
Employer=CASE WHEN Employer='' THEN @Employer ELSE Employer END
WHERE CandidateId=@CandidateId AND JobTitle=@JobTitle AND StartDate<=>@StartDate", new
                    {
                        CandidateId = candidateId,
                        Employer = Truncate(row.Company, 180),
                        JobTitle = Truncate(row.JobTitle, 180),
                        StartDate = startDate
                    }, transaction);
                    continue;
                }
                await db.ExecuteAsync(@"INSERT INTO recruitment_candidate_experience
(CandidateId,Employer,JobTitle,StartDate,EndDate,IsCurrent,Description,DisplayOrder)
VALUES (@CandidateId,@Employer,@JobTitle,@StartDate,@EndDate,@IsCurrent,@Description,@DisplayOrder)", new
                {
                    CandidateId = candidateId,
                    Employer = Truncate(row.Company, 180),
                    JobTitle = Truncate(row.JobTitle, 180),
                    StartDate = startDate,
                    EndDate = endDate,
                    row.IsCurrent,
                    Description = Truncate(row.Evidence, 2000),
                    DisplayOrder = order
                }, transaction);
                order += 10;
            }
        }
        if (facts.Education.Count > 0 && await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_education WHERE CandidateId=@CandidateId", new { CandidateId = candidateId }, transaction) == 0)
        {
            var order = 10;
            foreach (var row in facts.Education.Take(20))
            {
                await db.ExecuteAsync(@"INSERT INTO recruitment_candidate_education
(CandidateId,Qualification,Institution,Specialization,CompletionYear,Score,DisplayOrder)
VALUES (@CandidateId,@Qualification,@Institution,'',@CompletionYear,'',@DisplayOrder)", new
                {
                    CandidateId = candidateId,
                    Qualification = Truncate(row.Qualification, 180),
                    Institution = Truncate(row.Institution, 250),
                    row.CompletionYear,
                    DisplayOrder = order
                }, transaction);
                order += 10;
            }
        }
        if (facts.Certifications.Count > 0 && await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_certifications WHERE CandidateId=@CandidateId", new { CandidateId = candidateId }, transaction) == 0)
        {
            foreach (var certification in facts.Certifications.Take(50))
                await db.ExecuteAsync(@"INSERT INTO recruitment_candidate_certifications
(CandidateId,CertificationName,Issuer,CredentialId) VALUES (@CandidateId,@CertificationName,'','')",
                    new { CandidateId = candidateId, CertificationName = Truncate(certification, 180) }, transaction);
        }
    }

    private static ResumeParseResult ApplyReviewedDraft(ResumeParseResult parse, RecruitmentResumeIntakeRequest request)
    {
        var fullName = string.Join(' ', new[] { request.DraftFirstName.Trim(), request.DraftLastName.Trim() }.Where(value => value.Length > 0));
        var skills = SplitReviewedList(request.DraftSkills);
        var reviewerCompletedAtsMinimum = !parse.Status.Equals("Disabled", StringComparison.OrdinalIgnoreCase)
            && fullName.Length > 0
            && (!string.IsNullOrWhiteSpace(request.DraftEmail) || !string.IsNullOrWhiteSpace(request.DraftPhone))
            && !string.IsNullOrWhiteSpace(request.DraftCurrentTitle)
            && skills.Count > 0;
        return parse with
        {
            Status = reviewerCompletedAtsMinimum ? "Parsed" : parse.Status,
            Error = reviewerCompletedAtsMinimum ? "" : parse.Error,
            ParserName = Truncate(string.Join(" + ", new[] { parse.ParserName, "HumanReviewed" }.Where(value => !string.IsNullOrWhiteSpace(value)).Distinct(StringComparer.OrdinalIgnoreCase)), 100),
            Facts = parse.Facts with
            {
                FullName = fullName,
                Email = request.DraftEmail.Trim(),
                Phone = request.DraftPhone.Trim(),
                ResidentialAddress = request.DraftAddress.Trim(),
                CurrentLocation = request.DraftAddress.Trim(),
                TotalExperienceMonths = Math.Max(0, request.DraftTotalExperienceMonths ?? 0),
                CurrentCompany = request.DraftCurrentCompany.Trim(),
                CurrentTitle = request.DraftCurrentTitle.Trim(),
                HighestQualification = request.DraftHighestQualification.Trim(),
                Skills = skills,
                Certifications = SplitReviewedList(request.DraftCertifications)
            }
        };
    }

    private static IReadOnlyList<string> SplitReviewedList(string value) =>
        Regex.Split(value ?? "", @"\s*(?:\r?\n|,|;|\|)\s*")
            .Select(item => item.Trim())
            .Where(item => item.Length > 0)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .Take(100)
            .ToList();

    private static async Task CreateCandidateChecklistSnapshotAsync(MySqlConnection db, RecruitmentCandidateApplication application)
    {
        var rows = await db.QueryAsync<ChecklistConfigurationRow>(@"SELECT d.Id,d.DocumentName,d.Stage,d.Mandatory,d.AttachmentAttributeId,d.RequiresVerification,d.DueOffsetDays,d.DisplayOrder FROM recruitment_document_checklist d JOIN recruitment_open_positions p ON p.Id=@PositionId WHERE d.IsActive=TRUE AND d.ClientId IN (0,@ClientId) AND (d.HiringType='' OR d.HiringType=p.HiringType) ORDER BY d.ClientId DESC,d.Mandatory DESC,d.DisplayOrder,d.DocumentName", new { application.PositionId, application.ClientId });
        foreach (var row in rows.GroupBy(value => $"{value.Stage}|{value.DocumentName}", StringComparer.OrdinalIgnoreCase).Select(group => group.First()))
            await db.ExecuteAsync(@"INSERT INTO recruitment_candidate_checklist_items (ApplicationId,CandidateId,ChecklistConfigurationId,ChecklistName,Stage,Mandatory,AttachmentAttributeId,RequiresVerification,DueDate,Status,DisplayOrder) VALUES (@ApplicationId,@CandidateId,@Id,@DocumentName,@Stage,@Mandatory,@AttachmentAttributeId,@RequiresVerification,DATE_ADD(UTC_DATE(),INTERVAL @DueOffsetDays DAY),'Pending',@DisplayOrder) ON DUPLICATE KEY UPDATE Mandatory=VALUES(Mandatory),AttachmentAttributeId=VALUES(AttachmentAttributeId),RequiresVerification=VALUES(RequiresVerification),DueDate=VALUES(DueDate),DisplayOrder=VALUES(DisplayOrder)", new { ApplicationId = application.Id, application.CandidateId, row.Id, row.DocumentName, row.Stage, row.Mandatory, row.AttachmentAttributeId, row.RequiresVerification, row.DueOffsetDays, row.DisplayOrder });
    }

    private static async Task RefreshPositionCountersAsync(MySqlConnection db, long positionId, MySqlTransaction? tx = null)
    {
        await db.ExecuteAsync(@"UPDATE recruitment_open_positions p SET CandidateCount=(SELECT COUNT(*) FROM recruitment_candidate_applications a WHERE a.PositionId=p.Id AND a.ApplicationType='Application'),InterviewCount=(SELECT COUNT(*) FROM recruitment_interviews i JOIN recruitment_candidate_applications a ON a.Id=i.ApplicationId WHERE a.PositionId=p.Id AND a.ApplicationType='Application'),OfferCount=(SELECT COUNT(*) FROM recruitment_offers o JOIN recruitment_candidate_applications a ON a.Id=o.ApplicationId WHERE a.PositionId=p.Id AND a.ApplicationType='Application'),JoinedCount=(SELECT COUNT(*) FROM recruitment_candidate_applications a WHERE a.PositionId=p.Id AND a.ApplicationType='Application' AND a.CurrentStage='Joined'),FilledPositions=LEAST(ApprovedPositions,(SELECT COUNT(*) FROM recruitment_candidate_applications a WHERE a.PositionId=p.Id AND a.ApplicationType='Application' AND a.CurrentStage='Joined')),RemainingPositions=GREATEST(0,ApprovedPositions-CancelledPositions-OnHoldPositions-(SELECT COUNT(*) FROM recruitment_candidate_applications a WHERE a.PositionId=p.Id AND a.ApplicationType='Application' AND a.CurrentStage='Joined')),Status=CASE WHEN (SELECT COUNT(*) FROM recruitment_candidate_applications a WHERE a.PositionId=p.Id AND a.ApplicationType='Application' AND a.CurrentStage='Joined')>=ApprovedPositions THEN 'Filled' WHEN (SELECT COUNT(*) FROM recruitment_candidate_applications a WHERE a.PositionId=p.Id AND a.ApplicationType='Application' AND a.CurrentStage='Joined')>0 THEN 'Partially Filled' ELSE Status END,UpdatedAt=UTC_TIMESTAMP() WHERE p.Id=@Id", new { Id = positionId }, tx);
    }

    private static async Task<decimal> LatestOfferCtcAsync(MySqlConnection db, long applicationId) => await db.ExecuteScalarAsync<decimal?>("SELECT OfferedCtc FROM recruitment_offers WHERE ApplicationId=@Id AND Status IN ('Accepted','Released','Pending Candidate') ORDER BY UpdatedAt DESC LIMIT 1", new { Id = applicationId }) ?? 0;

    private static async Task<bool> IsConfiguredCandidateStatusAsync(MySqlConnection db, int clientId, string status) =>
        await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM dropdownmasters WHERE Type='Candidate Status' AND Value=@Status AND IsActive=TRUE AND ClientId IN (0,@ClientId)", new { ClientId = clientId, Status = status }) > 0
        || await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_master_values WHERE MasterType='Candidate Status' AND Name=@Status AND IsActive=TRUE AND ClientId IN (0,@ClientId)", new { ClientId = clientId, Status = status }) > 0;

    private static async Task<bool> HasResumeAsync(MySqlConnection db, long candidateId, long? applicationResumeId) =>
        await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*)
FROM recruitment_candidate_resumes resume
JOIN entity_attachments attachment ON attachment.public_id=resume.AttachmentPublicId
 AND attachment.entity_type='CANDIDATE' AND attachment.entity_id=resume.CandidateId
 AND attachment.is_deleted=FALSE
WHERE resume.CandidateId=@CandidateId AND (@ResumeId IS NULL OR resume.Id=@ResumeId)
 AND (@ResumeId IS NOT NULL OR attachment.is_current=TRUE)", new { CandidateId = candidateId, ResumeId = applicationResumeId }) > 0;

    private static async Task<RecruitmentFeatureSettings> FeatureSettingsAsync(MySqlConnection db, int clientId) =>
        await db.QueryFirstOrDefaultAsync<RecruitmentFeatureSettings>(@"SELECT
CASE WHEN RecruitmentEnabled AND IsActive THEN EnableTalentPool ELSE FALSE END EnableTalentPool,
CASE WHEN RecruitmentEnabled AND IsActive THEN EnableResumeParsing ELSE FALSE END EnableResumeParsing,
CASE WHEN RecruitmentEnabled AND IsActive THEN EnableAtsScoring ELSE FALSE END EnableAtsScoring,
CASE WHEN RecruitmentEnabled AND IsActive THEN EnableOfferApproval ELSE FALSE END EnableOfferApproval,
CASE WHEN RecruitmentEnabled AND IsActive THEN RequireResumeForApplication ELSE FALSE END RequireResumeForApplication,
CASE WHEN RecruitmentEnabled AND IsActive THEN AllowManualScoreOverride ELSE FALSE END AllowManualScoreOverride,
CASE WHEN RecruitmentEnabled AND IsActive THEN AutoCreateApplicationFromReferral ELSE FALSE END AutoCreateApplicationFromReferral,
DefaultAtsScoringProfileId
FROM recruitment_settings
WHERE ClientId IN (0,@ClientId)
ORDER BY (ClientId=@ClientId) DESC,Id DESC LIMIT 1", new { ClientId = clientId })
        ?? new RecruitmentFeatureSettings();

    private static Task AddPositionTimelineAsync(MySqlConnection db, long positionId, string eventType, string title, string details, int? userId, MySqlTransaction? tx = null) =>
        db.ExecuteAsync("INSERT INTO recruitment_position_timeline (PositionId,EventType,EventTitle,EventDetails,ActorUserId) VALUES (@PositionId,@EventType,@Title,@Details,@UserId)", new { PositionId = positionId, EventType = eventType, Title = title, Details = details ?? "", UserId = userId }, tx);

    public async Task ApplyNegotiationSlaExtensionForApplicationAsync(long applicationId, string reason, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var application = await db.QueryFirstOrDefaultAsync<RecruitmentCandidateApplication>(@"SELECT *
FROM recruitment_candidate_applications
WHERE Id=@ApplicationId AND ApplicationType='Application'", new { ApplicationId = applicationId });
        if (application is null || !CanAccessClient(user, application.ClientId)) return;
        var offer = await db.QueryFirstOrDefaultAsync<RecruitmentOffer>(@"SELECT *
FROM recruitment_offers
WHERE ApplicationId=@ApplicationId AND Status='Negotiation'
ORDER BY Id DESC LIMIT 1", new { ApplicationId = applicationId });
        if (offer is null) return;
        await ApplyNegotiationSlaExtensionAsync(db, offer, application, reason, user);
    }

    private static async Task ApplyNegotiationSlaExtensionAsync(MySqlConnection db, RecruitmentOffer offer, RecruitmentCandidateApplication application, string reason, AuthUser user)
    {
        if (offer.StageOfferConfigurationId is null or <= 0) return;
        var rule = await db.QueryFirstOrDefaultAsync<NegotiationSlaRuleContext>(@"SELECT
CASE WHEN requisition.NegotiationSlaExtensionMinutes IS NULL THEN configuration.NegotiationSlaExtensionEnabled ELSE requisition.NegotiationSlaExtensionMinutes>0 END NegotiationSlaExtensionEnabled,
CASE WHEN requisition.NegotiationSlaExtensionMinutes IS NULL THEN configuration.NegotiationThresholdPercent ELSE 0 END NegotiationThresholdPercent,
COALESCE(requisition.NegotiationSlaExtensionMinutes,configuration.NegotiationSlaExtensionMinutes) NegotiationSlaExtensionMinutes,configuration.NegotiationSlaStageCodes,
COALESCE(requisition.CtcFlexibilityPercent,0) ActualPercent,
positionPipeline.Id PositionPipelineInstanceId
FROM recruitment_stage_offer_configurations configuration
JOIN recruitment_candidate_applications applicationRow ON applicationRow.Id=@ApplicationId
JOIN recruitment_open_positions positionRow ON positionRow.Id=applicationRow.PositionId
LEFT JOIN recruitment_requisitions requisition ON requisition.Id=positionRow.RequisitionId
LEFT JOIN recruitment_position_pipeline_instances positionPipeline ON positionPipeline.PositionId=positionRow.Id
WHERE configuration.Id=@ConfigurationId
ORDER BY positionPipeline.Id DESC LIMIT 1", new { ApplicationId = application.Id, ConfigurationId = offer.StageOfferConfigurationId.Value });
        if (rule is null || !rule.NegotiationSlaExtensionEnabled || rule.NegotiationSlaExtensionMinutes <= 0
            || rule.ActualPercent < rule.NegotiationThresholdPercent) return;

        var stageCodes = string.Join(',', (rule.NegotiationSlaStageCodes ?? "")
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(value => value.ToUpperInvariant()).Distinct(StringComparer.OrdinalIgnoreCase));
        await using var transaction = await db.BeginTransactionAsync();
        var inserted = await db.ExecuteAsync(@"INSERT IGNORE INTO recruitment_sla_adjustments
(ClientId,OfferId,ApplicationId,PositionId,PositionPipelineInstanceId,StageOfferConfigurationId,RuleCode,
 ThresholdPercent,ActualPercent,ExtensionMinutes,ExtendedStageCodes,Reason,AppliedByUserId)
VALUES (@ClientId,@OfferId,@ApplicationId,@PositionId,@PositionPipelineInstanceId,@ConfigurationId,'OFFER_NEGOTIATION',
 @Threshold,@Actual,@Minutes,@StageCodes,@Reason,@UserId)", new
        {
            ClientId = application.ClientId, OfferId = offer.Id, ApplicationId = application.Id, PositionId = application.PositionId,
            rule.PositionPipelineInstanceId, ConfigurationId = offer.StageOfferConfigurationId.Value,
            Threshold = rule.NegotiationThresholdPercent, Actual = rule.ActualPercent, Minutes = rule.NegotiationSlaExtensionMinutes,
            StageCodes = stageCodes, Reason = reason, UserId = user.Id
        }, transaction);
        if (inserted == 0)
        {
            await transaction.RollbackAsync();
            return;
        }

        if (rule.PositionPipelineInstanceId is > 0)
        {
            await db.ExecuteAsync(@"UPDATE recruitment_position_pipeline_instances
SET OverallDueAtUtc=CASE WHEN OverallDueAtUtc IS NULL THEN NULL ELSE TIMESTAMPADD(MINUTE,@Minutes,OverallDueAtUtc) END
WHERE Id=@CaseId;
UPDATE recruitment_position_stage_instances instance
JOIN recruitment_pipeline_stages stageRow ON stageRow.Id=instance.PipelineStageId
SET instance.DueAtUtc=CASE WHEN instance.DueAtUtc IS NULL THEN NULL ELSE TIMESTAMPADD(MINUTE,@Minutes,instance.DueAtUtc) END
WHERE instance.PositionPipelineInstanceId=@CaseId AND @StageCodes<>''
  AND FIND_IN_SET(UPPER(stageRow.StageCode),@StageCodes)>0;
INSERT INTO recruitment_position_stage_events
(PositionPipelineInstanceId,PositionStageInstanceId,EventType,EventTitle,EventDetails,ActorUserId)
VALUES (@CaseId,NULL,'SlaExtended','Negotiation SLA extended',@Details,@UserId);", new
            {
                Minutes = rule.NegotiationSlaExtensionMinutes, CaseId = rule.PositionPipelineInstanceId.Value, StageCodes = stageCodes,
                Details = $"{rule.ActualPercent:0.##}% met configured {rule.NegotiationThresholdPercent:0.##}% threshold; +{rule.NegotiationSlaExtensionMinutes / 1440m:0.##} day(s). {reason}".Trim(),
                UserId = user.Id
            }, transaction);
        }

        await db.ExecuteAsync(@"UPDATE recruitment_application_stage_instances instance
JOIN recruitment_pipeline_stages stageRow ON stageRow.Id=instance.PipelineStageId
SET instance.DueAtUtc=CASE WHEN instance.DueAtUtc IS NULL THEN NULL ELSE TIMESTAMPADD(MINUTE,@Minutes,instance.DueAtUtc) END
WHERE instance.ApplicationId=@ApplicationId AND instance.Status IN ('Active','Paused') AND @StageCodes<>''
  AND FIND_IN_SET(UPPER(stageRow.StageCode),@StageCodes)>0", new { Minutes = rule.NegotiationSlaExtensionMinutes, ApplicationId = application.Id, StageCodes = stageCodes }, transaction);
        await transaction.CommitAsync();
    }

    private static Task WriteRecruitmentAuditAsync(MySqlConnection db, string entityType, long entityId, string action, int userId, object payload) =>
        db.ExecuteAsync("INSERT INTO recruitment_audit (EntityType,EntityId,Action,NewValueJson,ChangedByUserId) VALUES (@EntityType,@EntityId,@Action,@Json,@UserId)", new { EntityType = entityType, EntityId = entityId, Action = action, Json = JsonSerializer.Serialize(payload), UserId = userId });

    private static Task WriteActivityAsync(MySqlConnection db, int clientId, long? candidateId, int? employeeId, string module, string eventType, string title, string summary, string resourceType, string resourceId, AuthUser user, string metadataJson = "{}", MySqlTransaction? transaction = null) =>
        db.ExecuteAsync(@"INSERT INTO person_activity_events (ClientId,CandidateId,EmployeeId,ModuleCode,EventType,EventTitle,EventSummary,ResourceType,ResourceId,ActorUserId,Visibility,IsSensitive,MetadataJson,OccurredAt) VALUES (@ClientId,@CandidateId,@EmployeeId,@Module,@EventType,@Title,@Summary,@ResourceType,@ResourceId,@UserId,'HR',FALSE,@MetadataJson,UTC_TIMESTAMP())", new { ClientId = clientId, CandidateId = candidateId, EmployeeId = employeeId, Module = module, EventType = eventType, Title = title, Summary = summary ?? "", ResourceType = resourceType, ResourceId = resourceId, UserId = user.Id, MetadataJson = ValidJson(metadataJson, "{}") }, transaction);

    private static bool CanAccessClient(AuthUser user, int clientId) => user.ClientId is null || user.ClientId == clientId;
    internal static string CandidateConflictMessage(RecruitmentCandidate duplicate, AuthUser user, int clientId) =>
        SelectedClientAccess.IsSelected(user) && duplicate.ClientId != clientId
            ? "The supplied contact details conflict with an existing talent profile. Ask an administrator to review the identity before creating a duplicate."
            : $"A talent profile already exists: {duplicate.CandidateCode} - {duplicate.FirstName} {duplicate.LastName}. Open the existing profile instead of creating a duplicate.";
    private static async Task<bool> CanAccessCandidateAsync(MySqlConnection db, AuthUser user, RecruitmentCandidate candidate)
    {
        if (!await RecruitmentPipelineStageAccess.AllowsCandidateAsync(db, candidate.Id, user)) return false;
        if (user.ClientId is null || user.ClientId == candidate.ClientId) return true;
        return await db.ExecuteScalarAsync<int>(@"SELECT CASE WHEN EXISTS (
    SELECT 1 FROM recruitment_candidate_applications a WHERE a.CandidateId=@CandidateId AND a.ClientId=@ClientId AND a.ApplicationType='Application'
) OR EXISTS (
    SELECT 1 FROM recruitment_employee_referrals r JOIN recruitment_open_positions p ON p.Id=r.PositionId
    WHERE r.CandidateId=@CandidateId AND p.ClientId=@ClientId
) THEN 1 ELSE 0 END", new { CandidateId = candidate.Id, ClientId = user.ClientId.Value }) == 1;
    }

    private static string NormalizeEmail(string value) => value?.Trim().ToLowerInvariant() ?? "";
    private static string NormalizePhone(string value)
    {
        var digits = new string((value ?? "").Where(char.IsDigit).ToArray());
        if (digits.Length == 12 && digits.StartsWith("91", StringComparison.Ordinal)) return digits[2..];
        if (digits.Length == 11 && digits.StartsWith('0')) return digits[1..];
        return digits;
    }
    private static string Truncate(string value, int maximumLength)
    {
        var safe = value ?? "";
        return safe.Length <= maximumLength ? safe : safe[..maximumLength];
    }
    private static string NormalizeCode(string value) => Regex.Replace((value ?? "").Trim().ToUpperInvariant(), @"[^A-Z0-9]+", "_").Trim('_');
    internal static decimal LocationCriterionRatio(string expected, string currentLocation, string resumeSearch)
    {
        if (string.IsNullOrWhiteSpace(expected)) return 1m;
        var search = !string.IsNullOrWhiteSpace(currentLocation) ? NormalizeSearch(currentLocation) : NormalizeSearch(resumeSearch);
        var alternatives = Regex.Split(expected, @"\s*(?:[/;|]|\bor\b)\s*", RegexOptions.IgnoreCase)
            .Select(value => value.Trim()).Where(value => value.Length > 0).ToArray();
        return alternatives.Any(location => ContainsTerm(search, location)) ? 1m : 0m;
    }

    private static string NormalizeSearch(string value) => Regex.Replace((value ?? "").ToLowerInvariant(), @"[^a-z0-9+#.]+", " ").Trim();
    private static bool ContainsTerm(string normalizedText, string term)
    {
        var normalized = NormalizeSearch(term);
        return !string.IsNullOrWhiteSpace(normalized) && $" {normalizedText} ".Contains($" {normalized} ", StringComparison.OrdinalIgnoreCase);
    }
    private static List<string> SplitTerms(string value) => (value ?? "").Split([',', ';', '\n', '|'], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Where(item => item.Length > 1).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    private static decimal Ratio(int value, int total) => total <= 0 ? 1m : Math.Clamp((decimal)value / total, 0, 1);
    private static decimal Round(decimal value) => Math.Round(value, 2, MidpointRounding.AwayFromZero);
    private static decimal TextCriterionScore(string text, string expected, string candidateValue)
    {
        var terms = SplitTerms(expected);
        if (terms.Count == 0) return 1;
        var candidateText = $"{text} {NormalizeSearch(candidateValue)}";
        return Ratio(terms.Count(term => ContainsTerm(candidateText, term)), terms.Count);
    }
    private static decimal ExperienceRatio(int months, string range)
    {
        var minimumMonths = RecruitmentEligibility.MinimumExperienceMonths(range);
        if (!minimumMonths.HasValue) return 0;
        return minimumMonths <= 0 ? 1 : Math.Clamp((decimal)months / minimumMonths.Value, 0, 1);
    }
    private static decimal TokenSimilarity(string left, string right)
    {
        var a = NormalizeSearch(left).Split(' ', StringSplitOptions.RemoveEmptyEntries).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var b = NormalizeSearch(right).Split(' ', StringSplitOptions.RemoveEmptyEntries).ToHashSet(StringComparer.OrdinalIgnoreCase);
        return a.Count == 0 || b.Count == 0 ? 0 : (decimal)a.Intersect(b, StringComparer.OrdinalIgnoreCase).Count() / a.Union(b, StringComparer.OrdinalIgnoreCase).Count();
    }
    private static Dictionary<string, decimal> ReadLegacyWeights(string json)
    {
        try
        {
            var values = JsonSerializer.Deserialize<Dictionary<string, decimal>>(json, new JsonSerializerOptions { PropertyNameCaseInsensitive = true });
            return values is null ? new Dictionary<string, decimal>(StringComparer.OrdinalIgnoreCase) : new Dictionary<string, decimal>(values, StringComparer.OrdinalIgnoreCase);
        }
        catch { return DefaultScoringCriteria().ToDictionary(row => row.CriterionCode, row => row.Weight, StringComparer.OrdinalIgnoreCase); }
    }
    private static List<string> ReadStringList(string json)
    {
        try { return JsonSerializer.Deserialize<List<string>>(json) ?? []; }
        catch { return []; }
    }
    private static string ValidJson(string value, string fallback)
    {
        try { using var _ = JsonDocument.Parse(string.IsNullOrWhiteSpace(value) ? fallback : value); return string.IsNullOrWhiteSpace(value) ? fallback : value; }
        catch { return fallback; }
    }
    private static (string FirstName, string LastName) SplitName(string value)
    {
        var parts = (value ?? "").Trim().Split(' ', StringSplitOptions.RemoveEmptyEntries);
        return parts.Length == 0 ? ("Candidate", "") : (parts[0], string.Join(' ', parts.Skip(1)));
    }

    private static async Task<string> NextNumberAsync(MySqlConnection db, int clientId, string series, string prefix)
    {
        var next = await db.ExecuteScalarAsync<int>(@"INSERT INTO recruitment_number_sequences (ClientId,SeriesCode,LastNumber) VALUES (@ClientId,@Series,0) ON DUPLICATE KEY UPDATE LastNumber=LastNumber; UPDATE recruitment_number_sequences SET LastNumber=LAST_INSERT_ID(LastNumber+1) WHERE ClientId=@ClientId AND SeriesCode=@Series; SELECT LAST_INSERT_ID();", new { ClientId = clientId, Series = series });
        var code = await db.ExecuteScalarAsync<string>("SELECT COALESCE(NULLIF(Code,''),CONCAT('C',Id)) FROM clients WHERE Id=@Id", new { Id = clientId }) ?? $"C{clientId}";
        return $"{prefix}-{code}-{next:D6}";
    }

    private static async Task SeedAttachmentConfigurationsAsync(MySqlConnection db)
    {
        var attachmentTable = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='attachment_attributes'");
        if (attachmentTable == 0) return;
        var resumeAttributeId = await db.ExecuteScalarAsync<long>(@"INSERT INTO attachment_attributes (client_id,attribute_code,attribute_name,description,data_classification,is_active) VALUES (0,'RESUME','Resume','Candidate resume/CV stored through the global document system.','Restricted',TRUE) ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id),attribute_name=VALUES(attribute_name),description=VALUES(description),data_classification=VALUES(data_classification),is_active=TRUE;SELECT LAST_INSERT_ID();");
        foreach (var form in new[] { "CANDIDATE_APPLICATION", "EMPLOYEE_REFERRAL" })
            await db.ExecuteAsync(@"INSERT INTO attachment_field_configurations (client_id,attachment_attribute_id,module_code,form_code,section_code,field_key,field_label,help_text,is_required,allow_multiple,minimum_file_count,maximum_file_count,allowed_extensions_json,allowed_mime_types_json,maximum_file_size_bytes,owner_can_view,owner_can_upload,owner_can_replace,owner_can_delete,requires_verification,versioning_enabled,requirement_scope,display_order,is_active) VALUES (0,@AttributeId,'RECRUITMENT',@FormCode,'DOCUMENTS','RESUME','Resume / CV','PDF, DOC, DOCX, ODT, RTF or TXT. The file is stored privately and parsed for ATS matching.',TRUE,FALSE,1,1,@Extensions,@Mimes,10485760,TRUE,TRUE,TRUE,FALSE,FALSE,TRUE,'AllEntities',10,TRUE) ON DUPLICATE KEY UPDATE attachment_attribute_id=VALUES(attachment_attribute_id),field_label=VALUES(field_label),help_text=VALUES(help_text),allowed_extensions_json=VALUES(allowed_extensions_json),allowed_mime_types_json=VALUES(allowed_mime_types_json),maximum_file_size_bytes=VALUES(maximum_file_size_bytes),owner_can_view=TRUE,owner_can_upload=TRUE,owner_can_replace=TRUE,is_active=TRUE", new { AttributeId = resumeAttributeId, FormCode = form, Extensions = "[\"pdf\",\"doc\",\"docx\",\"odt\",\"rtf\",\"txt\"]", Mimes = "[\"application/pdf\",\"application/msword\",\"application/vnd.openxmlformats-officedocument.wordprocessingml.document\",\"application/vnd.oasis.opendocument.text\",\"application/rtf\",\"text/rtf\",\"text/plain\"]" });
        var offerAttributeId = await db.ExecuteScalarAsync<long>(@"INSERT INTO attachment_attributes (client_id,attribute_code,attribute_name,description,data_classification,is_active) VALUES (0,'OFFER_LETTER','Offer letter','Generated or signed offer letter.','Restricted',TRUE) ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id),is_active=TRUE;SELECT LAST_INSERT_ID();");
        await db.ExecuteAsync(@"INSERT INTO attachment_field_configurations (client_id,attachment_attribute_id,module_code,form_code,section_code,field_key,field_label,help_text,is_required,allow_multiple,minimum_file_count,maximum_file_count,allowed_extensions_json,allowed_mime_types_json,maximum_file_size_bytes,owner_can_view,owner_can_upload,owner_can_replace,owner_can_delete,requires_verification,versioning_enabled,requirement_scope,display_order,is_active) VALUES (0,@AttributeId,'RECRUITMENT','PRE_ONBOARDING','DOCUMENTS','OFFER_LETTER','Offer letter','Offer letter managed through the global document system.',FALSE,TRUE,0,50,'[""pdf""]','[""application/pdf""]',10485760,FALSE,FALSE,FALSE,FALSE,FALSE,TRUE,'AllEntities',10,TRUE) ON DUPLICATE KEY UPDATE attachment_attribute_id=VALUES(attachment_attribute_id),allow_multiple=TRUE,maximum_file_count=50,owner_can_view=FALSE,owner_can_upload=FALSE,owner_can_replace=FALSE,owner_can_delete=FALSE,versioning_enabled=TRUE,is_active=TRUE", new { AttributeId = offerAttributeId });
    }

    private static async Task SeedScoringProfilesAsync(MySqlConnection db) => await db.ExecuteAsync(@"INSERT INTO recruitment_ats_scoring_profiles (ClientId,ProfileName,PositionCategory,ScoringMethod,MinimumShortlistScore,AutoScoreOnResumeUpload,AllowManualOverride,ParserProvider,ScoringProvider,ModelName,EnableSemanticMatching,SemanticMinimumSimilarity,EnableAiScoring,VersionNumber,IsDefault,IsActive) SELECT c.Id,'Default ATS profile','','Hybrid',60,TRUE,TRUE,'BuiltIn','BuiltInLocal','Deterministic-v2 + bge-micro-v2',TRUE,0.7200,FALSE,1,TRUE,TRUE FROM clients c WHERE c.IsActive=TRUE AND NOT EXISTS (SELECT 1 FROM recruitment_ats_scoring_profiles p WHERE p.ClientId=c.Id) ");

    private static async Task SeedMissingScoringProfileCriteriaAsync(MySqlConnection db)
    {
        await using var transaction = await db.BeginTransactionAsync();
        var profileIds = await db.QueryAsync<long>(@"SELECT p.Id FROM recruitment_ats_scoring_profiles p
WHERE NOT EXISTS (SELECT 1 FROM recruitment_ats_profile_criteria c WHERE c.ScoringProfileId=p.Id)", transaction: transaction);
        foreach (var profileId in profileIds)
        foreach (var definition in AtsCriterionDefinitions)
            await db.ExecuteAsync(@"INSERT INTO recruitment_ats_profile_criteria
(ScoringProfileId,CriterionCode,CriterionLabel,EvaluationType,Weight,DisplayOrder,IsActive)
VALUES (@ProfileId,@Code,@Label,@EvaluationType,@Weight,@DisplayOrder,TRUE)", new
            {
                ProfileId = profileId,
                definition.Code,
                definition.Label,
                definition.EvaluationType,
                Weight = definition.DefaultWeight,
                definition.DisplayOrder
            }, transaction);
        await transaction.CommitAsync();
    }

    private static async Task MigrateLegacyRecruitmentIntelligenceAsync(MySqlConnection db)
    {
        var hasLegacyWeights = await ColumnExistsAsync(db, "recruitment_ats_scoring_profiles", "WeightsJson");
        await using var profileTransaction = await db.BeginTransactionAsync();
        var profiles = hasLegacyWeights
            ? await db.QueryAsync<LegacyAtsProfileRow>(@"SELECT Id,CAST(WeightsJson AS CHAR) WeightsJson FROM recruitment_ats_scoring_profiles p WHERE NOT EXISTS (SELECT 1 FROM recruitment_ats_profile_criteria c WHERE c.ScoringProfileId=p.Id)", transaction: profileTransaction)
            : await db.QueryAsync<LegacyAtsProfileRow>(@"SELECT Id,'' WeightsJson FROM recruitment_ats_scoring_profiles p WHERE NOT EXISTS (SELECT 1 FROM recruitment_ats_profile_criteria c WHERE c.ScoringProfileId=p.Id)", transaction: profileTransaction);
        foreach (var profile in profiles)
        {
            var weights = hasLegacyWeights ? ReadLegacyWeights(profile.WeightsJson) : DefaultScoringCriteria().ToDictionary(row => row.CriterionCode, row => row.Weight, StringComparer.OrdinalIgnoreCase);
            if (AtsWeightKeys.Any(key => !weights.ContainsKey(key)) || weights.Values.Sum() != 100)
                weights = DefaultScoringCriteria().ToDictionary(row => row.CriterionCode, row => row.Weight, StringComparer.OrdinalIgnoreCase);
            foreach (var definition in AtsCriterionDefinitions)
                await db.ExecuteAsync(@"INSERT INTO recruitment_ats_profile_criteria (ScoringProfileId,CriterionCode,CriterionLabel,EvaluationType,Weight,DisplayOrder,IsActive) VALUES (@ProfileId,@Code,@Label,@EvaluationType,@Weight,@DisplayOrder,TRUE) ON DUPLICATE KEY UPDATE CriterionLabel=VALUES(CriterionLabel),EvaluationType=VALUES(EvaluationType),Weight=VALUES(Weight),DisplayOrder=VALUES(DisplayOrder),IsActive=TRUE", new { ProfileId = profile.Id, definition.Code, definition.Label, definition.EvaluationType, Weight = weights.GetValueOrDefault(definition.Code, definition.DefaultWeight), definition.DisplayOrder }, profileTransaction);
        }
        await profileTransaction.CommitAsync();
        var resumes = await db.QueryAsync<LegacyResumeMigrationRow>(@"SELECT r.Id,r.CandidateId,COALESCE(r.ParsedText,'') ParsedText,CAST(COALESCE(r.ParsedJson,JSON_OBJECT()) AS CHAR) ParsedJson,r.ParserName,r.ParserVersion,r.ParsingStatus,COALESCE(r.ParsingError,'') ParsingError,r.ParsedAt FROM recruitment_candidate_resumes r WHERE NOT EXISTS (SELECT 1 FROM recruitment_resume_parse_facts f WHERE f.ResumeId=r.Id) OR (r.ParsedText<>'' AND NOT EXISTS (SELECT 1 FROM recruitment_resume_sections s WHERE s.ResumeId=r.Id))");
        foreach (var resume in resumes)
        {
            var contact = ReadLegacyResumeContact(resume.ParsedJson);
            var characterCount = resume.ParsedText.Length;
            var lineCount = resume.ParsedText.Split('\n', StringSplitOptions.RemoveEmptyEntries).Length;
            var summary = Regex.Replace(resume.ParsedText, @"\s+", " ").Trim();
            if (summary.Length > 1000) summary = summary[..1000];
            await db.ExecuteAsync(@"INSERT INTO recruitment_resume_parse_facts (ResumeId,ExtractedEmail,ExtractedPhone,CharacterCount,LineCount,LanguageCode,SummaryText) VALUES (@ResumeId,@Email,@Phone,@CharacterCount,@LineCount,'und',@Summary) ON DUPLICATE KEY UPDATE ExtractedEmail=VALUES(ExtractedEmail),ExtractedPhone=VALUES(ExtractedPhone),CharacterCount=VALUES(CharacterCount),LineCount=VALUES(LineCount),SummaryText=VALUES(SummaryText),UpdatedAt=UTC_TIMESTAMP()", new { ResumeId = resume.Id, contact.Email, contact.Phone, CharacterCount = characterCount, LineCount = lineCount, Summary = summary });
            if (!string.IsNullOrWhiteSpace(resume.ParsedText))
                await db.ExecuteAsync(@"INSERT INTO recruitment_resume_sections (ResumeId,SectionCode,Heading,Content,DisplayOrder,Confidence) SELECT @ResumeId,'GENERAL','Imported resume text',@Content,10,0.40 WHERE NOT EXISTS (SELECT 1 FROM recruitment_resume_sections WHERE ResumeId=@ResumeId)", new { ResumeId = resume.Id, Content = resume.ParsedText });
            await db.ExecuteAsync(@"INSERT INTO recruitment_resume_parser_runs (ResumeId,ParserName,ParserVersion,ParseStatus,ExtractedCharacterCount,ExtractedLineCount,ErrorMessage,StartedAt,CompletedAt) SELECT @ResumeId,@ParserName,@ParserVersion,@Status,@CharacterCount,@LineCount,@Error,COALESCE(@ParsedAt,UTC_TIMESTAMP()),COALESCE(@ParsedAt,UTC_TIMESTAMP()) WHERE NOT EXISTS (SELECT 1 FROM recruitment_resume_parser_runs WHERE ResumeId=@ResumeId)", new { ResumeId = resume.Id, resume.ParserName, resume.ParserVersion, Status = resume.ParsingStatus, CharacterCount = characterCount, LineCount = lineCount, Error = resume.ParsingError, resume.ParsedAt });
        }
        await db.ExecuteAsync(@"INSERT INTO recruitment_resume_skills (ResumeId,SkillId,SkillName,MatchedTerm,EvidenceExcerpt,Confidence)
SELECT r.Id,cs.SkillId,cs.SkillName,cs.SkillName,'',cs.Confidence FROM recruitment_candidate_resumes r JOIN recruitment_candidate_skills cs ON cs.CandidateId=r.CandidateId AND cs.Source='Resume' WHERE r.IsPrimary=TRUE AND cs.SkillId IS NOT NULL AND NOT EXISTS (SELECT 1 FROM recruitment_resume_skills rs WHERE rs.ResumeId=r.Id AND rs.SkillId=cs.SkillId)");
        await db.ExecuteAsync(@"UPDATE recruitment_candidate_resumes r SET ParsedJson=JSON_OBJECT() WHERE EXISTS (SELECT 1 FROM recruitment_resume_parse_facts f WHERE f.ResumeId=r.Id)");

        var legacyScores = await db.QueryAsync<LegacyScoreMigrationRow>(@"SELECT s.Id,s.ApplicationId,s.ResumeId,s.ScoringProfileId,s.TotalScore,s.ModelVersion,CAST(COALESCE(s.ComponentScoresJson,JSON_OBJECT()) AS CHAR) ComponentScoresJson,CAST(COALESCE(s.MatchedSkillsJson,JSON_ARRAY()) AS CHAR) MatchedSkillsJson,CAST(COALESCE(s.MissingSkillsJson,JSON_ARRAY()) AS CHAR) MissingSkillsJson,CAST(COALESCE(s.ExplanationJson,JSON_OBJECT()) AS CHAR) ExplanationJson FROM recruitment_application_scores s WHERE NOT EXISTS (SELECT 1 FROM recruitment_application_score_components c WHERE c.ApplicationScoreId=s.Id)");
        foreach (var score in legacyScores)
        {
            var profileCriteria = score.ScoringProfileId.HasValue
                ? (await db.QueryAsync<RecruitmentAtsScoringCriterion>("SELECT * FROM recruitment_ats_profile_criteria WHERE ScoringProfileId=@Id AND IsActive=TRUE ORDER BY DisplayOrder", new { Id = score.ScoringProfileId.Value })).ToList()
                : DefaultScoringCriteria();
            if (profileCriteria.Count == 0) profileCriteria = DefaultScoringCriteria();
            var componentScores = ReadLegacyComponentScores(score.ComponentScoresJson);
            foreach (var criterion in profileCriteria)
            {
                var awarded = componentScores.GetValueOrDefault(criterion.CriterionCode, Round(score.TotalScore * criterion.Weight / 100m));
                var ratio = criterion.Weight <= 0 ? 0 : Math.Clamp(awarded / criterion.Weight, 0, 1);
                await db.ExecuteAsync(@"INSERT INTO recruitment_application_score_components (ApplicationScoreId,CriterionCode,CriterionLabel,Weight,RawRatio,AwardedScore,MaximumScore,EvidenceSummary,DisplayOrder) VALUES (@ScoreId,@Code,@Label,@Weight,@Ratio,@Awarded,@Weight,'Migrated from legacy ATS score',@DisplayOrder) ON DUPLICATE KEY UPDATE CriterionLabel=VALUES(CriterionLabel),Weight=VALUES(Weight),RawRatio=VALUES(RawRatio),AwardedScore=VALUES(AwardedScore),MaximumScore=VALUES(MaximumScore),EvidenceSummary=VALUES(EvidenceSummary),DisplayOrder=VALUES(DisplayOrder)", new { ScoreId = score.Id, Code = criterion.CriterionCode, Label = criterion.CriterionLabel, criterion.Weight, Ratio = Round(ratio), Awarded = Round(awarded), criterion.DisplayOrder });
            }
            foreach (var skill in ReadStringList(score.MatchedSkillsJson).Distinct(StringComparer.OrdinalIgnoreCase))
                await db.ExecuteAsync(@"INSERT IGNORE INTO recruitment_application_score_skill_matches (ApplicationScoreId,SkillType,SkillName,MatchStatus,MatchedTerm,EvidenceExcerpt,Confidence) VALUES (@ScoreId,'Required',@Skill,'Matched',@Skill,'',0.75)", new { ScoreId = score.Id, Skill = skill });
            foreach (var skill in ReadStringList(score.MissingSkillsJson).Distinct(StringComparer.OrdinalIgnoreCase))
                await db.ExecuteAsync(@"INSERT IGNORE INTO recruitment_application_score_skill_matches (ApplicationScoreId,SkillType,SkillName,MatchStatus,MatchedTerm,EvidenceExcerpt,Confidence) VALUES (@ScoreId,'Required',@Skill,'Missing','','',0)", new { ScoreId = score.Id, Skill = skill });
            var explanation = ReadLegacyScoreExplanation(score.ExplanationJson);
            var threshold = explanation.Threshold > 0 ? explanation.Threshold : await db.ExecuteScalarAsync<decimal?>("SELECT MinimumShortlistScore FROM recruitment_ats_scoring_profiles WHERE Id=@Id", new { Id = score.ScoringProfileId }) ?? 60m;
            var recommendation = string.IsNullOrWhiteSpace(explanation.Summary) ? (score.TotalScore >= threshold ? "Review for shortlist" : "Below shortlist threshold") : explanation.Summary;
            await db.ExecuteAsync(@"UPDATE recruitment_application_scores SET ShortlistThreshold=@Threshold,Recommendation=@Recommendation,ExplanationText='Migrated to normalized ATS evidence. Human recruiter review remains mandatory.',ProfileVersionNumber=CASE WHEN ProfileVersionNumber=0 THEN @ProfileVersion ELSE ProfileVersionNumber END,HumanReviewRequired=TRUE WHERE Id=@Id", new { score.Id, Threshold = threshold, Recommendation = recommendation, ProfileVersion = int.TryParse(score.ModelVersion, out var version) ? version : 1 });
            await db.ExecuteAsync(@"INSERT INTO recruitment_application_score_position_snapshots (ApplicationScoreId,PositionId,PositionCode,PositionTitle,PositionCategory,RequiredSkills,PreferredSkills,ExperienceRange,Qualification,Certifications,JobLocation)
SELECT @ScoreId,p.Id,p.PositionCode,p.PositionTitle,p.PositionCategory,p.RequiredSkills,p.PreferredSkills,p.ExperienceRange,r.Qualification,r.Certifications,p.JobLocation FROM recruitment_candidate_applications a JOIN recruitment_open_positions p ON p.Id=a.PositionId JOIN recruitment_requisitions r ON r.Id=p.RequisitionId WHERE a.Id=@ApplicationId ON DUPLICATE KEY UPDATE ApplicationScoreId=VALUES(ApplicationScoreId)", new { ScoreId = score.Id, score.ApplicationId });
            await db.ExecuteAsync(@"INSERT INTO recruitment_application_score_evidence (ApplicationScoreId,CriterionCode,EvidenceType,ExpectedValue,ActualValue,MatchStatus,Confidence) SELECT @ScoreId,'legacyMigration','LegacyScore','','Score migrated from legacy ATS snapshot','ReviewRequired',0 WHERE NOT EXISTS (SELECT 1 FROM recruitment_application_score_evidence WHERE ApplicationScoreId=@ScoreId)", new { ScoreId = score.Id });
        }
        await db.ExecuteAsync(@"UPDATE recruitment_application_scores s SET PositionSnapshotJson=NULL,ComponentScoresJson=JSON_OBJECT(),MatchedSkillsJson=JSON_ARRAY(),MissingSkillsJson=JSON_ARRAY(),ExplanationJson=JSON_OBJECT() WHERE EXISTS (SELECT 1 FROM recruitment_application_score_components c WHERE c.ApplicationScoreId=s.Id)");
    }

    private static Dictionary<string, decimal> ReadLegacyComponentScores(string json)
    {
        try
        {
            var values = JsonSerializer.Deserialize<Dictionary<string, decimal>>(json, new JsonSerializerOptions { PropertyNameCaseInsensitive = true });
            return values is null ? new Dictionary<string, decimal>(StringComparer.OrdinalIgnoreCase) : new Dictionary<string, decimal>(values, StringComparer.OrdinalIgnoreCase);
        }
        catch { return new Dictionary<string, decimal>(StringComparer.OrdinalIgnoreCase); }
    }

    private static (string Email, string Phone) ReadLegacyResumeContact(string json)
    {
        try
        {
            using var document = JsonDocument.Parse(string.IsNullOrWhiteSpace(json) ? "{}" : json);
            var email = document.RootElement.TryGetProperty("email", out var emailNode) ? emailNode.GetString() ?? "" : "";
            var phone = document.RootElement.TryGetProperty("phone", out var phoneNode) ? phoneNode.GetString() ?? "" : "";
            return (email, phone);
        }
        catch { return ("", ""); }
    }

    private static (string Summary, decimal Threshold) ReadLegacyScoreExplanation(string json)
    {
        try
        {
            using var document = JsonDocument.Parse(string.IsNullOrWhiteSpace(json) ? "{}" : json);
            var summary = document.RootElement.TryGetProperty("summary", out var summaryNode) ? summaryNode.GetString() ?? "" : "";
            var threshold = document.RootElement.TryGetProperty("threshold", out var thresholdNode) && thresholdNode.TryGetDecimal(out var value) ? value : 0;
            return (summary, threshold);
        }
        catch { return ("", 0); }
    }

    private static async Task EnsureNormalizedAtsForeignKeysAsync(MySqlConnection db)
    {
        var keys = new (string Table, string Name, string Column, string Parent, string ParentColumn, string DeleteRule)[]
        {
            ("recruitment_candidate_resumes","FK_resume_candidate","CandidateId","recruitment_candidates","Id","CASCADE"),
            ("recruitment_resume_parser_runs","FK_resume_parser_run_resume","ResumeId","recruitment_candidate_resumes","Id","CASCADE"),
            ("recruitment_resume_parse_facts","FK_resume_parse_facts_resume","ResumeId","recruitment_candidate_resumes","Id","CASCADE"),
            ("recruitment_resume_sections","FK_resume_section_resume","ResumeId","recruitment_candidate_resumes","Id","CASCADE"),
            ("recruitment_resume_skills","FK_resume_skill_resume","ResumeId","recruitment_candidate_resumes","Id","CASCADE"),
            ("recruitment_resume_skills","FK_resume_skill_master","SkillId","recruitment_skills","Id","SET NULL"),
            ("recruitment_skill_aliases","FK_recruitment_skill_alias_skill","SkillId","recruitment_skills","Id","CASCADE"),
            ("recruitment_candidate_skills","FK_recruitment_candidate_skill_candidate","CandidateId","recruitment_candidates","Id","CASCADE"),
            ("recruitment_candidate_skills","FK_recruitment_candidate_skill_master","SkillId","recruitment_skills","Id","SET NULL"),
            ("recruitment_candidate_applications","FK_recruitment_application_candidate","CandidateId","recruitment_candidates","Id","RESTRICT"),
            ("recruitment_ats_profile_criteria","FK_ats_criterion_profile","ScoringProfileId","recruitment_ats_scoring_profiles","Id","CASCADE"),
            ("recruitment_application_scores","FK_ats_score_application","ApplicationId","recruitment_candidate_applications","Id","CASCADE"),
            ("recruitment_application_scores","FK_ats_score_resume","ResumeId","recruitment_candidate_resumes","Id","RESTRICT"),
            ("recruitment_application_scores","FK_ats_score_profile","ScoringProfileId","recruitment_ats_scoring_profiles","Id","SET NULL"),
            ("recruitment_application_score_components","FK_ats_component_score","ApplicationScoreId","recruitment_application_scores","Id","CASCADE"),
            ("recruitment_application_score_skill_matches","FK_ats_skill_score","ApplicationScoreId","recruitment_application_scores","Id","CASCADE"),
            ("recruitment_application_score_evidence","FK_ats_evidence_score","ApplicationScoreId","recruitment_application_scores","Id","CASCADE"),
            ("recruitment_application_score_evidence","FK_ats_evidence_resume_section","ResumeSectionId","recruitment_resume_sections","Id","SET NULL"),
            ("recruitment_application_score_position_snapshots","FK_ats_snapshot_score","ApplicationScoreId","recruitment_application_scores","Id","CASCADE"),
            ("recruitment_application_score_position_snapshots","FK_ats_snapshot_position","PositionId","recruitment_open_positions","Id","RESTRICT")
        };
        foreach (var key in keys)
            await EnsureNormalizedAtsForeignKeyAsync(db, key.Table, key.Name, key.Column, key.Parent, key.ParentColumn, key.DeleteRule);
    }

    private static async Task EnsureApplicationResumeIntegrityAsync(MySqlConnection db)
    {
        await db.ExecuteAsync(@"UPDATE recruitment_candidate_applications applicationRow
LEFT JOIN recruitment_candidate_resumes resume ON resume.Id=applicationRow.ResumeId AND resume.CandidateId=applicationRow.CandidateId
SET applicationRow.ResumeId=NULL
WHERE applicationRow.ResumeId IS NOT NULL AND resume.Id IS NULL");

        var indexExists = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM information_schema.statistics
WHERE table_schema=DATABASE() AND table_name='recruitment_candidate_resumes' AND index_name='UX_recruitment_resume_candidate_link'");
        if (indexExists == 0)
            await db.ExecuteAsync("ALTER TABLE recruitment_candidate_resumes ADD UNIQUE KEY UX_recruitment_resume_candidate_link (Id,CandidateId)");

        var constraintExists = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM information_schema.table_constraints
WHERE constraint_schema=DATABASE() AND table_name='recruitment_candidate_applications'
 AND constraint_name='FK_recruitment_application_resume_candidate' AND constraint_type='FOREIGN KEY'");
        if (constraintExists == 0)
            await db.ExecuteAsync(@"ALTER TABLE recruitment_candidate_applications
ADD CONSTRAINT FK_recruitment_application_resume_candidate FOREIGN KEY (ResumeId,CandidateId)
REFERENCES recruitment_candidate_resumes (Id,CandidateId) ON DELETE RESTRICT");
    }

    private static async Task DropObsoleteAtsConfigurationColumnsAsync(MySqlConnection db)
    {
        var invalidProfiles = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*)
FROM recruitment_ats_scoring_profiles profile
LEFT JOIN (
    SELECT ScoringProfileId,COUNT(*) CriterionCount,
           SUM(CASE WHEN IsActive=TRUE THEN Weight ELSE 0 END) ActiveWeight
    FROM recruitment_ats_profile_criteria GROUP BY ScoringProfileId
) criteria ON criteria.ScoringProfileId=profile.Id
WHERE COALESCE(criteria.CriterionCount,0)=0 OR ABS(COALESCE(criteria.ActiveWeight,0)-100)>0.001");
        if (invalidProfiles > 0)
            throw new InvalidOperationException("Legacy ATS configuration was not removed because one or more scoring profiles could not be normalized to relational criteria totaling 100%.");
        foreach (var column in new[] { "WeightsJson", "ConfigurationJson" })
        {
            if (await ColumnExistsAsync(db, "recruitment_ats_scoring_profiles", column))
                await db.ExecuteAsync($"ALTER TABLE recruitment_ats_scoring_profiles DROP COLUMN `{column}`");
        }
    }

    private static async Task<bool> ColumnExistsAsync(MySqlConnection db, string table, string column) =>
        await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM information_schema.columns
WHERE table_schema=DATABASE() AND table_name=@Table AND LOWER(column_name)=LOWER(@Column)", new { Table = table, Column = column }) > 0;

    private static async Task<bool> JobPostingParsingColumnsAvailableAsync(MySqlConnection db) =>
        await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM information_schema.columns
WHERE table_schema=DATABASE() AND table_name='recruitment_job_postings'
AND column_name IN ('EnableResumeParsing','EnableAiParsing')") == 2;

    private static async Task EnsureNormalizedAtsForeignKeyAsync(MySqlConnection db, string table, string constraint, string column, string parentTable, string parentColumn, string deleteRule)
    {
        var tablesExist = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN (@Table,@Parent)", new { Table = table, Parent = parentTable });
        if (tablesExist != 2) return;
        var exists = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM information_schema.table_constraints WHERE constraint_schema=DATABASE() AND table_name=@Table AND constraint_name=@Constraint AND constraint_type='FOREIGN KEY'", new { Table = table, Constraint = constraint });
        if (exists > 0) return;
        var orphanCount = await db.ExecuteScalarAsync<long>($@"SELECT COUNT(*) FROM `{table}` child LEFT JOIN `{parentTable}` parent ON parent.`{parentColumn}`=child.`{column}` WHERE child.`{column}` IS NOT NULL AND parent.`{parentColumn}` IS NULL");
        if (orphanCount > 0) return;
        await db.ExecuteAsync($"ALTER TABLE `{table}` ADD CONSTRAINT `{constraint}` FOREIGN KEY (`{column}`) REFERENCES `{parentTable}` (`{parentColumn}`) ON DELETE {deleteRule}");
    }

    private static async Task EnsureExistingColumnsAsync(MySqlConnection db)
    {
        var columns = new (string Table, string Column, string Definition)[]
        {
            ("recruitment_settings","enabletalentpool","BOOLEAN NOT NULL DEFAULT TRUE"),
            ("recruitment_settings","enableresumeparsing","BOOLEAN NOT NULL DEFAULT TRUE"),
            ("recruitment_settings","enableatsscoring","BOOLEAN NOT NULL DEFAULT TRUE"),
            ("recruitment_settings","requireresumeforapplication","BOOLEAN NOT NULL DEFAULT TRUE"),
            ("recruitment_settings","allowmanualscoreoverride","BOOLEAN NOT NULL DEFAULT TRUE"),
            ("recruitment_settings","allowduplicatecandidate","BOOLEAN NOT NULL DEFAULT FALSE"),
            ("recruitment_settings","autocreateapplicationfromreferral","BOOLEAN NOT NULL DEFAULT TRUE"),
            ("recruitment_settings","defaultatsscoringprofileid","BIGINT NULL"),
            ("recruitment_settings","candidateretentionmonths","INT NOT NULL DEFAULT 24"),
            ("recruitment_candidate_applications","applicationtype","VARCHAR(40) NOT NULL DEFAULT 'Application'"),
            ("recruitment_ats_scoring_profiles","enablesemanticmatching","BOOLEAN NOT NULL DEFAULT TRUE"),
            ("recruitment_ats_scoring_profiles","semanticminimumsimilarity","DECIMAL(5,4) NOT NULL DEFAULT 0.7200"),
            ("recruitment_ats_scoring_profiles","enableaiscoring","BOOLEAN NOT NULL DEFAULT FALSE"),
            ("recruitment_ai_scoring_settings","endpointurl","VARCHAR(500) NOT NULL DEFAULT ''"),
            ("recruitment_ai_scoring_settings","isprimary","BOOLEAN NOT NULL DEFAULT FALSE"),
            ("recruitment_ai_scoring_settings","priority","INT NOT NULL DEFAULT 100"),
            ("recruitment_ai_scoring_settings","monthlyrequestlimit","INT NOT NULL DEFAULT 1000"),
            ("recruitment_ai_scoring_settings","usageperiod","CHAR(7) NOT NULL DEFAULT ''"),
            ("recruitment_ai_scoring_settings","usagerequestcount","INT NOT NULL DEFAULT 0"),
            ("recruitment_ai_scoring_settings","usageinputtokens","BIGINT NOT NULL DEFAULT 0"),
            ("recruitment_ai_scoring_settings","usageoutputtokens","BIGINT NOT NULL DEFAULT 0"),
            ("recruitment_ai_scoring_settings","lastusedat","DATETIME NULL"),
            ("recruitment_ai_scoring_settings","consecutivefailurecount","INT NOT NULL DEFAULT 0"),
            ("recruitment_ai_scoring_settings","lastfailureat","DATETIME NULL"),
            ("recruitment_ai_scoring_settings","accountemail","VARCHAR(254) NOT NULL DEFAULT '' AFTER ClientId"),
            ("recruitment_requisitions","jobdescriptiontemplateid","BIGINT NULL"),
            ("recruitment_requisitions","jobdescriptiontext","LONGTEXT NULL"),
            ("recruitment_requisitions","atsscoringprofileid","BIGINT NULL"),
            ("recruitment_open_positions","jobdescriptiontext","LONGTEXT NULL"),
            ("recruitment_open_positions","jobdescriptionversion","INT NOT NULL DEFAULT 1"),
            ("recruitment_open_positions","atsscoringprofileid","BIGINT NULL"),
            ("recruitment_resume_parse_facts","totalexperiencemonths","INT NULL"),
            ("recruitment_application_scores","shortlistthreshold","DECIMAL(5,2) NOT NULL DEFAULT 0"),
            ("recruitment_application_scores","recommendation","VARCHAR(120) NOT NULL DEFAULT ''"),
            ("recruitment_application_scores","explanationtext","VARCHAR(1000) NOT NULL DEFAULT ''"),
            ("recruitment_application_scores","profileversionnumber","INT NOT NULL DEFAULT 0"),
            ("recruitment_application_scores","humanreviewrequired","BOOLEAN NOT NULL DEFAULT TRUE"),
            ("recruitment_application_scores","localscore","DECIMAL(5,2) NOT NULL DEFAULT 0"),
            ("recruitment_application_scores","aiscore","DECIMAL(5,2) NULL"),
            ("recruitment_application_scores","aiblendweight","DECIMAL(5,2) NOT NULL DEFAULT 0"),
            ("recruitment_application_scores","aianalysisstatus","VARCHAR(40) NOT NULL DEFAULT 'NotEnabled'"),
            ("recruitment_application_scores","aiprovider","VARCHAR(80) NOT NULL DEFAULT ''"),
            ("recruitment_application_scores","aimodel","VARCHAR(120) NOT NULL DEFAULT ''"),
            ("recruitment_application_scores","aiconfidence","DECIMAL(5,4) NOT NULL DEFAULT 0"),
            ("recruitment_application_score_skill_matches","requirementweight","DECIMAL(5,2) NOT NULL DEFAULT 0"),
            ("recruitment_application_score_skill_matches","minimumyears","DECIMAL(5,2) NOT NULL DEFAULT 0"),
            ("recruitment_application_score_skill_matches","minimumproficiency","VARCHAR(80) NOT NULL DEFAULT ''"),
            ("recruitment_application_score_skill_matches","matchmethod","VARCHAR(40) NOT NULL DEFAULT 'ExactOrAlias'"),
            ("recruitment_application_score_skill_matches","semanticsimilarity","DECIMAL(5,4) NOT NULL DEFAULT 0"),
            ("recruitment_application_score_position_snapshots","jobdescriptionversionid","BIGINT NULL"),
            ("recruitment_application_score_position_snapshots","jobdescriptionversionnumber","INT NOT NULL DEFAULT 0"),
            ("recruitment_employee_referrals","candidateid","BIGINT NULL"),
            ("recruitment_employee_referrals","applicationid","BIGINT NULL"),
            ("recruitment_document_checklist","attachmentattributeid","BIGINT NULL"),
            ("recruitment_document_checklist","requiresverification","BOOLEAN NOT NULL DEFAULT FALSE"),
            ("recruitment_document_checklist","dueoffsetdays","INT NOT NULL DEFAULT 0"),
            ("recruitment_document_checklist","displayorder","INT NOT NULL DEFAULT 100"),
            ("recruitment_candidate_checklist_items","duedate","DATE NULL"),
            ("recruitment_requisition_documents","attachmentpublicid","CHAR(36) NULL"),
            ("recruitment_interviews","pipelinestageinstanceid","BIGINT NULL"),
            ("recruitment_interviews","roundconfigurationid","BIGINT NULL"),
            ("recruitment_interviews","decisionapproveruserid","INT NULL"),
            ("recruitment_interviews","isstandalone","BOOLEAN NOT NULL DEFAULT FALSE"),
            ("recruitment_interviews","timezoneid","VARCHAR(80) NOT NULL DEFAULT 'Asia/Kolkata'"),
            ("recruitment_interviews","attemptnumber","INT NOT NULL DEFAULT 1"),
            ("recruitment_interviews","reschedulecount","INT NOT NULL DEFAULT 0"),
            ("recruitment_interview_feedback","weightedscore","DECIMAL(5,2) NOT NULL DEFAULT 0"),
            ("recruitment_interview_feedback","scoresource","VARCHAR(40) NOT NULL DEFAULT 'LegacyOverall'"),
            ("recruitment_offers","pipelinestageinstanceid","BIGINT NULL"),
            ("recruitment_offers","stageofferconfigurationid","BIGINT NULL"),
            ("recruitment_offers","offertemplateid","BIGINT NULL"),
            ("recruitment_offers","budgetbasis","VARCHAR(40) NOT NULL DEFAULT ''"),
            ("recruitment_offers","approvedbudgetamount","DECIMAL(18,2) NOT NULL DEFAULT 0"),
            ("recruitment_offers","budgetexposureamount","DECIMAL(18,2) NOT NULL DEFAULT 0"),
            ("recruitment_offers","maximumvariancepercent","DECIMAL(7,2) NOT NULL DEFAULT 0"),
            ("recruitment_offers","variancepercent","DECIMAL(9,2) NOT NULL DEFAULT 0"),
            ("recruitment_offers","varianceexceeded","BOOLEAN NOT NULL DEFAULT FALSE"),
            ("recruitment_offers","appliedapprovalworkflowid","BIGINT NULL"),
            ("recruitment_offers","approvalpolicy","VARCHAR(40) NOT NULL DEFAULT ''"),
            ("recruitment_offers","candidateresponsevaliditydays","INT NOT NULL DEFAULT 0")
        };
        foreach (var column in columns) await EnsureColumnAsync(db, column.Table, column.Column, column.Definition);
    }

    private static async Task EnsureColumnAsync(MySqlConnection db, string table, string column, string definition)
    {
        var exists = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name=@Table AND LOWER(column_name)=@Column", new { Table = table, Column = column.ToLowerInvariant() });
        if (exists == 0) await db.ExecuteAsync($"ALTER TABLE `{table}` ADD COLUMN `{column}` {definition}");
    }

    private static async Task EnsureAiProviderPoolSchemaAsync(MySqlConnection db)
    {
        await db.ExecuteAsync(@"CREATE TABLE IF NOT EXISTS recruitment_ai_runtime_settings (
 ScopeClientId INT PRIMARY KEY,AutoSwitchEnabled BOOLEAN NOT NULL DEFAULT FALSE,UpdatedByUserId INT NULL,
 CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);
INSERT IGNORE INTO recruitment_ai_runtime_settings (ScopeClientId,AutoSwitchEnabled) VALUES (0,FALSE);");

        var legacyUnique = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM information_schema.statistics
WHERE table_schema=DATABASE() AND table_name='recruitment_ai_scoring_settings' AND index_name='UX_recruitment_ai_scoring_client'");
        if (legacyUnique > 0)
            await db.ExecuteAsync("ALTER TABLE recruitment_ai_scoring_settings DROP INDEX UX_recruitment_ai_scoring_client");
        var accountPoolUnique = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM information_schema.statistics
WHERE table_schema=DATABASE() AND table_name='recruitment_ai_scoring_settings' AND index_name='UX_recruitment_ai_provider_model_account'");
        if (accountPoolUnique == 0)
            await db.ExecuteAsync("ALTER TABLE recruitment_ai_scoring_settings ADD UNIQUE INDEX UX_recruitment_ai_provider_model_account (ClientId,ProviderCode,ModelName,AccountEmail)");
        var poolUnique = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM information_schema.statistics
WHERE table_schema=DATABASE() AND table_name='recruitment_ai_scoring_settings' AND index_name='UX_recruitment_ai_provider_model'");
        if (poolUnique > 0)
            await db.ExecuteAsync("ALTER TABLE recruitment_ai_scoring_settings DROP INDEX UX_recruitment_ai_provider_model");
        var orderIndex = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM information_schema.statistics
WHERE table_schema=DATABASE() AND table_name='recruitment_ai_scoring_settings' AND index_name='IX_recruitment_ai_provider_order'");
        if (orderIndex == 0)
            await db.ExecuteAsync("ALTER TABLE recruitment_ai_scoring_settings ADD INDEX IX_recruitment_ai_provider_order (ClientId,IsPrimary,IsActive,Priority)");
        await db.ExecuteAsync(@"UPDATE recruitment_ai_scoring_settings sourceModel
LEFT JOIN recruitment_ai_scoring_settings groqModel
 ON groqModel.ClientId=sourceModel.ClientId AND groqModel.ProviderCode='Groq' AND groqModel.ModelName=sourceModel.ModelName AND groqModel.Id<>sourceModel.Id
SET sourceModel.ProviderCode='Groq',sourceModel.EndpointUrl='',sourceModel.HealthStatus='NotTested',
 sourceModel.LastHealthMessage='Provider corrected from xAI Grok to Groq Cloud.',sourceModel.LastTestedAt=NULL
WHERE sourceModel.ProviderCode='Grok' AND sourceModel.ModelName LIKE 'groq/%' AND groqModel.Id IS NULL;");
        await db.ExecuteAsync(@"UPDATE recruitment_ai_scoring_settings settingRow
JOIN (SELECT ClientId,MIN(Id) Id FROM recruitment_ai_scoring_settings GROUP BY ClientId) firstRow ON firstRow.Id=settingRow.Id
LEFT JOIN (
 SELECT ClientId FROM (SELECT DISTINCT ClientId FROM recruitment_ai_scoring_settings WHERE IsPrimary=TRUE) primaryScopes
) existingPrimary ON existingPrimary.ClientId=settingRow.ClientId
SET settingRow.IsPrimary=TRUE
WHERE existingPrimary.ClientId IS NULL;");
    }

    private static async Task EnsureOfferIndexesAsync(MySqlConnection db)
    {
        foreach (var (name, column) in new[]
        {
            ("IX_recruitment_offer_pipeline_stage", "PipelineStageInstanceId"),
            ("IX_recruitment_offer_stage_config", "StageOfferConfigurationId")
        })
        {
            var exists = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM information_schema.statistics
WHERE table_schema=DATABASE() AND table_name='recruitment_offers' AND index_name=@Name", new { Name = name });
            if (exists == 0) await db.ExecuteAsync($"ALTER TABLE recruitment_offers ADD INDEX `{name}` (`{column}`)");
        }
    }

    private static async Task EnsureTalentPoolMatchIndexAsync(MySqlConnection db)
    {
        const string indexName = "IX_recruitment_application_type_position";
        var exists = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM information_schema.statistics
WHERE table_schema=DATABASE() AND table_name='recruitment_candidate_applications' AND index_name=@Name", new { Name = indexName });
        if (exists == 0)
            await db.ExecuteAsync($"ALTER TABLE recruitment_candidate_applications ADD INDEX `{indexName}` (`ApplicationType`,`PositionId`,`CurrentStatus`)");
    }

    private static Task EnsureTablesAsync(MySqlConnection db) => db.ExecuteAsync(@"
CREATE TABLE IF NOT EXISTS recruitment_candidates (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,CandidateCode VARCHAR(80) NOT NULL,ClientId INT NOT NULL,EmployeeId INT NULL,FirstName VARCHAR(120) NOT NULL,LastName VARCHAR(120) NOT NULL DEFAULT '',Email VARCHAR(190) NOT NULL DEFAULT '',NormalizedEmail VARCHAR(190) NOT NULL DEFAULT '',Phone VARCHAR(50) NOT NULL DEFAULT '',NormalizedPhone VARCHAR(50) NOT NULL DEFAULT '',CurrentCompany VARCHAR(180) NOT NULL DEFAULT '',CurrentTitle VARCHAR(180) NOT NULL DEFAULT '',TotalExperienceMonths INT NOT NULL DEFAULT 0,CurrentLocation VARCHAR(180) NOT NULL DEFAULT '',PreferredLocationsJson JSON NOT NULL,NoticePeriodDays INT NOT NULL DEFAULT 0,CurrentCtc DECIMAL(18,2) NOT NULL DEFAULT 0,ExpectedCtc DECIMAL(18,2) NOT NULL DEFAULT 0,HighestQualification VARCHAR(250) NOT NULL DEFAULT '',SourceType VARCHAR(80) NOT NULL DEFAULT 'Direct',SourceReferenceId BIGINT NULL,ProfileStatus VARCHAR(40) NOT NULL DEFAULT 'Active',ConsentStatus VARCHAR(40) NOT NULL DEFAULT 'Pending',ConsentCapturedAt DATETIME NULL,RetentionUntil DATETIME NULL,DuplicateOfCandidateId BIGINT NULL,CreatedByUserId INT NOT NULL,CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,UNIQUE KEY UX_recruitment_candidate_code (CandidateCode),UNIQUE KEY UX_recruitment_candidate_employee (EmployeeId),INDEX IX_recruitment_candidate_client_status (ClientId,ProfileStatus),INDEX IX_recruitment_candidate_email (NormalizedEmail),INDEX IX_recruitment_candidate_phone (NormalizedPhone));
CREATE TABLE IF NOT EXISTS recruitment_candidate_resumes (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,CandidateId BIGINT NOT NULL,AttachmentPublicId CHAR(36) NOT NULL,VersionNumber INT NOT NULL DEFAULT 1,IsPrimary BOOLEAN NOT NULL DEFAULT TRUE,ParsingStatus VARCHAR(40) NOT NULL DEFAULT 'Pending',ParsedText LONGTEXT NULL,ParsedJson JSON NOT NULL,ParserName VARCHAR(100) NOT NULL DEFAULT '',ParserVersion VARCHAR(50) NOT NULL DEFAULT '',ParsedAt DATETIME NULL,ParsingError VARCHAR(1000) NOT NULL DEFAULT '',CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE KEY UX_recruitment_candidate_resume_attachment (AttachmentPublicId),INDEX IX_recruitment_candidate_resume (CandidateId,IsPrimary,CreatedAt));
CREATE TABLE IF NOT EXISTS recruitment_resume_parser_runs (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,ResumeId BIGINT NOT NULL,ParserName VARCHAR(100) NOT NULL DEFAULT '',ParserVersion VARCHAR(50) NOT NULL DEFAULT '',ParseStatus VARCHAR(40) NOT NULL,ExtractedCharacterCount INT NOT NULL DEFAULT 0,ExtractedLineCount INT NOT NULL DEFAULT 0,ErrorMessage VARCHAR(1000) NOT NULL DEFAULT '',StartedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,CompletedAt DATETIME NULL,INDEX IX_recruitment_resume_parser_run (ResumeId,StartedAt));
CREATE TABLE IF NOT EXISTS recruitment_resume_parse_facts (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,ResumeId BIGINT NOT NULL,ExtractedEmail VARCHAR(190) NOT NULL DEFAULT '',ExtractedPhone VARCHAR(50) NOT NULL DEFAULT '',CharacterCount INT NOT NULL DEFAULT 0,LineCount INT NOT NULL DEFAULT 0,LanguageCode VARCHAR(20) NOT NULL DEFAULT 'und',SummaryText VARCHAR(1000) NOT NULL DEFAULT '',TotalExperienceMonths INT NULL,CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,UNIQUE KEY UX_recruitment_resume_parse_facts (ResumeId));
CREATE TABLE IF NOT EXISTS recruitment_resume_sections (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,ResumeId BIGINT NOT NULL,SectionCode VARCHAR(80) NOT NULL,Heading VARCHAR(180) NOT NULL DEFAULT '',Content LONGTEXT NOT NULL,DisplayOrder INT NOT NULL DEFAULT 100,Confidence DECIMAL(5,4) NOT NULL DEFAULT 0,INDEX IX_recruitment_resume_section (ResumeId,DisplayOrder),INDEX IX_recruitment_resume_section_code (ResumeId,SectionCode));
CREATE TABLE IF NOT EXISTS recruitment_resume_skills (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,ResumeId BIGINT NOT NULL,SkillId BIGINT NULL,SkillName VARCHAR(180) NOT NULL,MatchedTerm VARCHAR(180) NOT NULL DEFAULT '',EvidenceExcerpt VARCHAR(500) NOT NULL DEFAULT '',Confidence DECIMAL(5,4) NOT NULL DEFAULT 0,UNIQUE KEY UX_recruitment_resume_skill (ResumeId,SkillId),INDEX IX_recruitment_resume_skill_name (ResumeId,SkillName));
CREATE TABLE IF NOT EXISTS recruitment_candidate_applications (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,ApplicationCode VARCHAR(80) NOT NULL,CandidateId BIGINT NOT NULL,PositionId BIGINT NOT NULL,ClientId INT NOT NULL,ApplicationType VARCHAR(40) NOT NULL DEFAULT 'Application',SourceType VARCHAR(80) NOT NULL DEFAULT 'Direct',SourceReferenceId BIGINT NULL,ResumeId BIGINT NULL,CurrentStatus VARCHAR(80) NOT NULL DEFAULT 'New',CurrentStage VARCHAR(80) NOT NULL DEFAULT 'New',RecruiterUserId INT NULL,AppliedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,LastStageChangedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,DispositionReason VARCHAR(500) NOT NULL DEFAULT '',RejectedAt DATETIME NULL,WithdrawnAt DATETIME NULL,JoinedEmployeeId INT NULL,CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,UNIQUE KEY UX_recruitment_application_code (ApplicationCode),UNIQUE KEY UX_recruitment_application_candidate_position (CandidateId,PositionId),INDEX IX_recruitment_application_client_stage (ClientId,CurrentStage),INDEX IX_recruitment_application_type_position (ApplicationType,PositionId,CurrentStatus),INDEX IX_recruitment_application_position_status (PositionId,CurrentStatus));
CREATE TABLE IF NOT EXISTS recruitment_application_stage_history (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,ApplicationId BIGINT NOT NULL,FromStage VARCHAR(80) NOT NULL DEFAULT '',ToStage VARCHAR(80) NOT NULL,Reason VARCHAR(1000) NOT NULL DEFAULT '',ChangedByUserId INT NOT NULL,MetadataJson JSON NULL,ChangedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,INDEX IX_recruitment_application_stage (ApplicationId,ChangedAt));
CREATE TABLE IF NOT EXISTS recruitment_skills (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,ClientId INT NOT NULL DEFAULT 0,SkillCode VARCHAR(100) NOT NULL,SkillName VARCHAR(180) NOT NULL,Category VARCHAR(120) NOT NULL DEFAULT '',IsActive BOOLEAN NOT NULL DEFAULT TRUE,CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,UNIQUE KEY UX_recruitment_skill (ClientId,SkillCode));
CREATE TABLE IF NOT EXISTS recruitment_skill_aliases (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,SkillId BIGINT NOT NULL,AliasName VARCHAR(180) NOT NULL,NormalizedAlias VARCHAR(180) NOT NULL,UNIQUE KEY UX_recruitment_skill_alias (SkillId,NormalizedAlias),INDEX IX_recruitment_skill_alias_search (NormalizedAlias));
CREATE TABLE IF NOT EXISTS recruitment_candidate_skills (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,CandidateId BIGINT NOT NULL,SkillId BIGINT NULL,SkillName VARCHAR(180) NOT NULL,YearsExperience DECIMAL(5,2) NOT NULL DEFAULT 0,Proficiency VARCHAR(80) NOT NULL DEFAULT '',Source VARCHAR(40) NOT NULL DEFAULT 'Resume',Confidence DECIMAL(5,4) NOT NULL DEFAULT 0,CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,UNIQUE KEY UX_recruitment_candidate_skill (CandidateId,SkillId),INDEX IX_recruitment_candidate_skill_name (SkillName));
CREATE TABLE IF NOT EXISTS recruitment_candidate_experience (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,CandidateId BIGINT NOT NULL,Employer VARCHAR(180) NOT NULL DEFAULT '',JobTitle VARCHAR(180) NOT NULL DEFAULT '',StartDate DATE NULL,EndDate DATE NULL,IsCurrent BOOLEAN NOT NULL DEFAULT FALSE,Description TEXT NULL,DisplayOrder INT NOT NULL DEFAULT 100,INDEX IX_recruitment_candidate_experience (CandidateId,DisplayOrder));
CREATE TABLE IF NOT EXISTS recruitment_candidate_education (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,CandidateId BIGINT NOT NULL,Qualification VARCHAR(180) NOT NULL DEFAULT '',Institution VARCHAR(250) NOT NULL DEFAULT '',Specialization VARCHAR(180) NOT NULL DEFAULT '',CompletionYear INT NULL,Score VARCHAR(80) NOT NULL DEFAULT '',DisplayOrder INT NOT NULL DEFAULT 100,INDEX IX_recruitment_candidate_education (CandidateId,DisplayOrder));
CREATE TABLE IF NOT EXISTS recruitment_candidate_certifications (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,CandidateId BIGINT NOT NULL,CertificationName VARCHAR(180) NOT NULL,Issuer VARCHAR(180) NOT NULL DEFAULT '',IssueDate DATE NULL,ExpiryDate DATE NULL,CredentialId VARCHAR(180) NOT NULL DEFAULT '',INDEX IX_recruitment_candidate_certification (CandidateId,CertificationName));
CREATE TABLE IF NOT EXISTS recruitment_ats_scoring_profiles (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,ClientId INT NOT NULL,ProfileName VARCHAR(180) NOT NULL,PositionCategory VARCHAR(120) NOT NULL DEFAULT '',ScoringMethod VARCHAR(40) NOT NULL DEFAULT 'Hybrid',MinimumShortlistScore DECIMAL(5,2) NOT NULL DEFAULT 60,AutoScoreOnResumeUpload BOOLEAN NOT NULL DEFAULT TRUE,AllowManualOverride BOOLEAN NOT NULL DEFAULT TRUE,ParserProvider VARCHAR(80) NOT NULL DEFAULT 'BuiltIn',ScoringProvider VARCHAR(80) NOT NULL DEFAULT 'BuiltInLocal',ModelName VARCHAR(120) NOT NULL DEFAULT 'Deterministic-v2 + bge-micro-v2',EnableSemanticMatching BOOLEAN NOT NULL DEFAULT TRUE,SemanticMinimumSimilarity DECIMAL(5,4) NOT NULL DEFAULT 0.7200,EnableAiScoring BOOLEAN NOT NULL DEFAULT FALSE,VersionNumber INT NOT NULL DEFAULT 1,IsDefault BOOLEAN NOT NULL DEFAULT FALSE,IsActive BOOLEAN NOT NULL DEFAULT TRUE,CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,INDEX IX_recruitment_ats_profile (ClientId,PositionCategory,IsDefault,IsActive));
CREATE TABLE IF NOT EXISTS recruitment_ats_profile_criteria (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,ScoringProfileId BIGINT NOT NULL,CriterionCode VARCHAR(80) NOT NULL,CriterionLabel VARCHAR(180) NOT NULL,EvaluationType VARCHAR(80) NOT NULL DEFAULT 'TextMatch',Weight DECIMAL(5,2) NOT NULL DEFAULT 0,DisplayOrder INT NOT NULL DEFAULT 100,IsActive BOOLEAN NOT NULL DEFAULT TRUE,UNIQUE KEY UX_recruitment_ats_profile_criterion (ScoringProfileId,CriterionCode),INDEX IX_recruitment_ats_profile_criterion_order (ScoringProfileId,DisplayOrder));
CREATE TABLE IF NOT EXISTS recruitment_application_scores (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,ApplicationId BIGINT NOT NULL,ResumeId BIGINT NOT NULL,ScoringProfileId BIGINT NULL,PositionSnapshotJson JSON NULL,PositionSnapshotHash CHAR(64) NOT NULL DEFAULT '',TotalScore DECIMAL(5,2) NOT NULL,LocalScore DECIMAL(5,2) NOT NULL DEFAULT 0,AiScore DECIMAL(5,2) NULL,AiBlendWeight DECIMAL(5,2) NOT NULL DEFAULT 0,AiAnalysisStatus VARCHAR(40) NOT NULL DEFAULT 'NotEnabled',AiProvider VARCHAR(80) NOT NULL DEFAULT '',AiModel VARCHAR(120) NOT NULL DEFAULT '',AiConfidence DECIMAL(5,4) NOT NULL DEFAULT 0,ComponentScoresJson JSON NOT NULL,MatchedSkillsJson JSON NOT NULL,MissingSkillsJson JSON NOT NULL,ExplanationJson JSON NOT NULL,ScoringMethod VARCHAR(40) NOT NULL,ModelName VARCHAR(120) NOT NULL DEFAULT '',ModelVersion VARCHAR(80) NOT NULL DEFAULT '',ScoreStatus VARCHAR(40) NOT NULL DEFAULT 'Completed',IsCurrent BOOLEAN NOT NULL DEFAULT TRUE,OverrideScore DECIMAL(5,2) NULL,OverrideReason VARCHAR(500) NOT NULL DEFAULT '',OverriddenByUserId INT NULL,OverriddenAt DATETIME NULL,ScoredAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,INDEX IX_recruitment_application_score (ApplicationId,IsCurrent,ScoredAt));
CREATE TABLE IF NOT EXISTS recruitment_application_score_components (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,ApplicationScoreId BIGINT NOT NULL,CriterionCode VARCHAR(80) NOT NULL,CriterionLabel VARCHAR(180) NOT NULL,Weight DECIMAL(5,2) NOT NULL,RawRatio DECIMAL(7,4) NOT NULL DEFAULT 0,AwardedScore DECIMAL(5,2) NOT NULL DEFAULT 0,MaximumScore DECIMAL(5,2) NOT NULL DEFAULT 0,EvidenceSummary VARCHAR(1000) NOT NULL DEFAULT '',DisplayOrder INT NOT NULL DEFAULT 100,UNIQUE KEY UX_recruitment_score_component (ApplicationScoreId,CriterionCode),INDEX IX_recruitment_score_component_order (ApplicationScoreId,DisplayOrder));
CREATE TABLE IF NOT EXISTS recruitment_application_score_skill_matches (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,ApplicationScoreId BIGINT NOT NULL,SkillType VARCHAR(40) NOT NULL,SkillName VARCHAR(180) NOT NULL,MatchStatus VARCHAR(40) NOT NULL,MatchMethod VARCHAR(40) NOT NULL DEFAULT 'ExactOrAlias',MatchedTerm VARCHAR(180) NOT NULL DEFAULT '',EvidenceExcerpt VARCHAR(500) NOT NULL DEFAULT '',RequirementWeight DECIMAL(5,2) NOT NULL DEFAULT 0,MinimumYears DECIMAL(5,2) NOT NULL DEFAULT 0,MinimumProficiency VARCHAR(80) NOT NULL DEFAULT '',Confidence DECIMAL(5,4) NOT NULL DEFAULT 0,SemanticSimilarity DECIMAL(5,4) NOT NULL DEFAULT 0,UNIQUE KEY UX_recruitment_score_skill (ApplicationScoreId,SkillType,SkillName),INDEX IX_recruitment_score_skill_status (ApplicationScoreId,MatchStatus));
CREATE TABLE IF NOT EXISTS recruitment_ai_scoring_settings (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,ClientId INT NOT NULL,AccountEmail VARCHAR(254) NOT NULL DEFAULT '',EnableAiScoring BOOLEAN NOT NULL DEFAULT FALSE,ProviderCode VARCHAR(40) NOT NULL DEFAULT 'Gemini',ModelName VARCHAR(120) NOT NULL DEFAULT 'gemini-3.5-flash',EndpointUrl VARCHAR(500) NOT NULL DEFAULT '',AiBlendWeight DECIMAL(5,2) NOT NULL DEFAULT 20,MinimumConfidence DECIMAL(5,4) NOT NULL DEFAULT 0.6500,MaximumResumeCharacters INT NOT NULL DEFAULT 40000,RequestTimeoutSeconds INT NOT NULL DEFAULT 45,ApiKeyCipherText MEDIUMTEXT NULL,HealthStatus VARCHAR(40) NOT NULL DEFAULT 'NotTested',LastHealthMessage VARCHAR(500) NOT NULL DEFAULT '',LastTestedAt DATETIME NULL,IsActive BOOLEAN NOT NULL DEFAULT TRUE,IsPrimary BOOLEAN NOT NULL DEFAULT FALSE,Priority INT NOT NULL DEFAULT 100,MonthlyRequestLimit INT NOT NULL DEFAULT 1000,UsagePeriod CHAR(7) NOT NULL DEFAULT '',UsageRequestCount INT NOT NULL DEFAULT 0,UsageInputTokens BIGINT NOT NULL DEFAULT 0,UsageOutputTokens BIGINT NOT NULL DEFAULT 0,LastUsedAt DATETIME NULL,ConsecutiveFailureCount INT NOT NULL DEFAULT 0,LastFailureAt DATETIME NULL,CreatedByUserId INT NULL,UpdatedByUserId INT NULL,CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,UNIQUE KEY UX_recruitment_ai_provider_model_account (ClientId,ProviderCode,ModelName,AccountEmail),INDEX IX_recruitment_ai_provider_order (ClientId,IsPrimary,IsActive,Priority));
CREATE TABLE IF NOT EXISTS recruitment_ai_runtime_settings (
 ScopeClientId INT PRIMARY KEY,AutoSwitchEnabled BOOLEAN NOT NULL DEFAULT FALSE,UpdatedByUserId INT NULL,CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS recruitment_ats_scoring_jobs (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,ApplicationId BIGINT NOT NULL,RequestedByUserId INT NOT NULL,RequestedByClientId INT NULL,ForceScore BOOLEAN NOT NULL DEFAULT FALSE,Status VARCHAR(30) NOT NULL DEFAULT 'Queued',AttemptCount INT NOT NULL DEFAULT 0,AvailableAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,StartedAt DATETIME NULL,CompletedAt DATETIME NULL,LastError VARCHAR(1000) NOT NULL DEFAULT '',CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,INDEX IX_recruitment_ats_job_queue (Status,AvailableAt,Id),INDEX IX_recruitment_ats_job_application (ApplicationId,CreatedAt));
CREATE TABLE IF NOT EXISTS recruitment_application_score_evidence (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,ApplicationScoreId BIGINT NOT NULL,CriterionCode VARCHAR(80) NOT NULL,EvidenceType VARCHAR(80) NOT NULL,ExpectedValue VARCHAR(1000) NOT NULL DEFAULT '',ActualValue VARCHAR(1000) NOT NULL DEFAULT '',MatchStatus VARCHAR(40) NOT NULL,Confidence DECIMAL(5,4) NOT NULL DEFAULT 0,ResumeSectionId BIGINT NULL,INDEX IX_recruitment_score_evidence (ApplicationScoreId,CriterionCode));
CREATE TABLE IF NOT EXISTS recruitment_application_score_position_snapshots (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,ApplicationScoreId BIGINT NOT NULL,PositionId BIGINT NOT NULL,JobDescriptionVersionId BIGINT NULL,JobDescriptionVersionNumber INT NOT NULL DEFAULT 0,PositionCode VARCHAR(80) NOT NULL DEFAULT '',PositionTitle VARCHAR(180) NOT NULL DEFAULT '',PositionCategory VARCHAR(120) NOT NULL DEFAULT '',RequiredSkills TEXT NULL,PreferredSkills TEXT NULL,ExperienceRange VARCHAR(120) NOT NULL DEFAULT '',Qualification TEXT NULL,Certifications TEXT NULL,JobLocation VARCHAR(180) NOT NULL DEFAULT '',CapturedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE KEY UX_recruitment_score_position_snapshot (ApplicationScoreId));
CREATE TABLE IF NOT EXISTS recruitment_interviews (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,ApplicationId BIGINT NOT NULL,RoundCode VARCHAR(80) NOT NULL,InterviewType VARCHAR(80) NOT NULL,ScheduledStart DATETIME NOT NULL,ScheduledEnd DATETIME NOT NULL,Mode VARCHAR(40) NOT NULL DEFAULT 'Virtual',LocationOrLink VARCHAR(500) NOT NULL DEFAULT '',Status VARCHAR(40) NOT NULL DEFAULT 'Scheduled',Result VARCHAR(80) NOT NULL DEFAULT 'Pending',OverallFeedback TEXT NULL,OverallScore DECIMAL(5,2) NOT NULL DEFAULT 0,PipelineStageInstanceId BIGINT NULL,RoundConfigurationId BIGINT NULL,TimeZoneId VARCHAR(80) NOT NULL DEFAULT 'Asia/Kolkata',AttemptNumber INT NOT NULL DEFAULT 1,RescheduleCount INT NOT NULL DEFAULT 0,CreatedByUserId INT NOT NULL,CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,INDEX IX_recruitment_interview_application (ApplicationId,ScheduledStart),INDEX IX_recruitment_interview_status (Status,ScheduledStart),INDEX IX_recruitment_interview_pipeline_round (PipelineStageInstanceId,RoundConfigurationId,AttemptNumber));
CREATE TABLE IF NOT EXISTS recruitment_interview_panel_members (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,InterviewId BIGINT NOT NULL,PanelUserId INT NOT NULL,PanelRole VARCHAR(80) NOT NULL DEFAULT 'Panelist',AttendanceStatus VARCHAR(40) NOT NULL DEFAULT 'Pending',UNIQUE KEY UX_recruitment_interview_panel (InterviewId,PanelUserId));
CREATE TABLE IF NOT EXISTS recruitment_interview_feedback (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,InterviewId BIGINT NOT NULL,PanelUserId INT NOT NULL,OverallScore DECIMAL(5,2) NOT NULL DEFAULT 0,Recommendation VARCHAR(80) NOT NULL DEFAULT '',CompetencyScoresJson JSON NOT NULL,WeightedScore DECIMAL(5,2) NOT NULL DEFAULT 0,ScoreSource VARCHAR(40) NOT NULL DEFAULT 'LegacyOverall',Comments TEXT NULL,SubmittedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE KEY UX_recruitment_interview_feedback (InterviewId,PanelUserId));
CREATE TABLE IF NOT EXISTS recruitment_interview_feedback_competency_scores (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,InterviewFeedbackId BIGINT NOT NULL,InterviewStageCompetencyId BIGINT NOT NULL,CompetencyId BIGINT NOT NULL,CompetencyCode VARCHAR(80) NOT NULL DEFAULT '',CompetencyName VARCHAR(180) NOT NULL DEFAULT '',WeightPercent DECIMAL(5,2) NOT NULL DEFAULT 0,MinimumScore DECIMAL(5,2) NOT NULL DEFAULT 0,Score DECIMAL(5,2) NOT NULL DEFAULT 0,WeightedScore DECIMAL(5,2) NOT NULL DEFAULT 0,Comments VARCHAR(1000) NOT NULL DEFAULT '',CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,UNIQUE KEY UX_recruitment_interview_feedback_competency (InterviewFeedbackId,InterviewStageCompetencyId),INDEX IX_recruitment_interview_feedback_competency_master (CompetencyId));
CREATE TABLE IF NOT EXISTS recruitment_offers (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,OfferNumber VARCHAR(80) NOT NULL,ApplicationId BIGINT NOT NULL,ClientId INT NOT NULL,OfferedCtc DECIMAL(18,2) NOT NULL,Currency VARCHAR(10) NOT NULL DEFAULT 'INR',ProposedJoiningDate DATE NOT NULL,ExpiryDate DATE NULL,Status VARCHAR(80) NOT NULL DEFAULT 'Draft',WorkflowInstanceId BIGINT NULL,PipelineStageInstanceId BIGINT NULL,StageOfferConfigurationId BIGINT NULL,OfferTemplateId BIGINT NULL,BudgetBasis VARCHAR(40) NOT NULL DEFAULT '',ApprovedBudgetAmount DECIMAL(18,2) NOT NULL DEFAULT 0,BudgetExposureAmount DECIMAL(18,2) NOT NULL DEFAULT 0,MaximumVariancePercent DECIMAL(7,2) NOT NULL DEFAULT 0,VariancePercent DECIMAL(9,2) NOT NULL DEFAULT 0,VarianceExceeded BOOLEAN NOT NULL DEFAULT FALSE,AppliedApprovalWorkflowId BIGINT NULL,ApprovalPolicy VARCHAR(40) NOT NULL DEFAULT '',CandidateResponseValidityDays INT NOT NULL DEFAULT 0,OfferLetterAttachmentPublicId CHAR(36) NULL,Remarks VARCHAR(1000) NOT NULL DEFAULT '',CreatedByUserId INT NOT NULL,CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,UNIQUE KEY UX_recruitment_offer_number (OfferNumber),INDEX IX_recruitment_offer_application (ApplicationId,Status),INDEX IX_recruitment_offer_client (ClientId,Status),INDEX IX_recruitment_offer_pipeline_stage (PipelineStageInstanceId),INDEX IX_recruitment_offer_stage_config (StageOfferConfigurationId));
CREATE TABLE IF NOT EXISTS recruitment_candidate_checklist_items (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,ApplicationId BIGINT NOT NULL,CandidateId BIGINT NOT NULL,ChecklistConfigurationId INT NOT NULL,ChecklistName VARCHAR(180) NOT NULL,Stage VARCHAR(120) NOT NULL DEFAULT 'Pre-Onboarding',Mandatory BOOLEAN NOT NULL DEFAULT TRUE,AttachmentAttributeId BIGINT NULL,RequiresVerification BOOLEAN NOT NULL DEFAULT FALSE,DueDate DATE NULL,Status VARCHAR(40) NOT NULL DEFAULT 'Pending',AttachmentPublicId CHAR(36) NULL,CompletedByUserId INT NULL,CompletedAt DATETIME NULL,DisplayOrder INT NOT NULL DEFAULT 100,CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE KEY UX_recruitment_candidate_checklist (ApplicationId,ChecklistConfigurationId),INDEX IX_recruitment_candidate_checklist_status (CandidateId,Status));
CREATE TABLE IF NOT EXISTS person_activity_events (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,ClientId INT NOT NULL,CandidateId BIGINT NULL,EmployeeId INT NULL,ModuleCode VARCHAR(80) NOT NULL,EventType VARCHAR(100) NOT NULL,EventTitle VARCHAR(200) NOT NULL,EventSummary VARCHAR(1000) NOT NULL DEFAULT '',ResourceType VARCHAR(80) NOT NULL DEFAULT '',ResourceId VARCHAR(100) NOT NULL DEFAULT '',ActorUserId INT NULL,Visibility VARCHAR(40) NOT NULL DEFAULT 'HR',IsSensitive BOOLEAN NOT NULL DEFAULT FALSE,MetadataJson JSON NOT NULL,OccurredAt DATETIME NOT NULL,CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,INDEX IX_person_activity_employee (EmployeeId,OccurredAt),INDEX IX_person_activity_candidate (CandidateId,OccurredAt),INDEX IX_person_activity_client (ClientId,OccurredAt));
");

    private const string CandidateSelect = @"SELECT c.*,TRIM(CONCAT(COALESCE(c.FirstName,''),' ',COALESCE(c.LastName,''))) CandidateName,COALESCE(cl.Name,CASE WHEN c.ClientId=0 THEN 'Global Talent Pool' ELSE '' END) ClientName,COALESCE(e.EmployeeCode,'') EmployeeCode,(SELECT COUNT(*) FROM recruitment_candidate_applications a WHERE a.CandidateId=c.Id AND a.ApplicationType='Application' AND (@ScopeClientId IS NULL OR a.ClientId=@ScopeClientId)) ApplicationCount,(SELECT COALESCE(s.OverrideScore,s.TotalScore) FROM recruitment_application_scores s JOIN recruitment_candidate_applications a ON a.Id=s.ApplicationId WHERE a.CandidateId=c.Id AND a.ApplicationType='Application' AND s.IsCurrent=TRUE AND (@ScopeClientId IS NULL OR a.ClientId=@ScopeClientId) ORDER BY s.ScoredAt DESC LIMIT 1) LatestScore FROM recruitment_candidates c LEFT JOIN clients cl ON cl.Id=c.ClientId LEFT JOIN employees e ON e.Id=c.EmployeeId";
    private const string ResumeSummarySelect = @"SELECT r.Id,r.CandidateId,r.AttachmentPublicId,(a.id IS NOT NULL AND a.is_current=TRUE AND a.is_deleted=FALSE) AttachmentAvailable,r.VersionNumber,r.IsPrimary,r.ParsingStatus,r.ParsedText,r.ParsedJson,r.ParserName,r.ParserVersion,r.ParsedAt,r.ParsingError,r.CreatedAt,COALESCE(a.original_file_name,'') OriginalFileName FROM recruitment_candidate_resumes r LEFT JOIN entity_attachments a ON a.public_id=CAST(r.AttachmentPublicId AS CHAR(36))";
    private const string InterviewCompetencySelect = @"SELECT sc.*,d.CompetencyCode,d.CompetencyName FROM recruitment_interview_stage_competencies sc JOIN recruitment_interview_competency_definitions d ON d.Id=sc.CompetencyId";

    private sealed record AtsCriterionDefinition(string Code, string Label, string EvaluationType, decimal DefaultWeight, int DisplayOrder);
    private sealed record CalculatedScoreComponent(string CriterionCode, string CriterionLabel, decimal Weight, decimal RawRatio, decimal AwardedScore, string EvidenceSummary, int DisplayOrder);
    private sealed record CalculatedScoreEvidence(string CriterionCode, string EvidenceType, string ExpectedValue, string ActualValue, decimal Ratio);
    private sealed record CalculatedSkillMatch(
        string SkillType,
        string SkillName,
        bool HasSkillEvidence,
        bool IsRequirementMet,
        string MatchStatus,
        string MatchedTerm,
        string EvidenceExcerpt,
        decimal RequirementWeight,
        decimal MinimumYears,
        string MinimumProficiency,
        string MatchMethod,
        decimal Confidence,
        decimal SemanticSimilarity,
        string[] DurationTerms,
        decimal? SkillSpecificYears);

    private static RecruitmentApplicationScoreSkillMatch ToReviewSkill(CalculatedSkillMatch skill) => new()
    {
        SkillType = skill.SkillType, SkillName = skill.SkillName, MatchStatus = skill.MatchStatus,
        MatchMethod = skill.MatchMethod, MinimumYears = skill.MinimumYears, MinimumProficiency = skill.MinimumProficiency,
        EvidenceExcerpt = skill.EvidenceExcerpt
    };

    private sealed class InterviewPipelineContextRow
    {
        public int ClientId { get; set; }
        public bool HasPipelineInstance { get; set; }
        public long? PipelineStageInstanceId { get; set; }
        public long PipelineStageId { get; set; }
        public long? RoundConfigurationId { get; set; }
        public string StageType { get; set; } = "";
        public string PipelineStageName { get; set; } = "";
        public string InterviewType { get; set; } = "Technical";
        public int DefaultDurationMinutes { get; set; } = 60;
        public int MinimumPanelCount { get; set; } = 1;
        public decimal MinimumPassingScore { get; set; } = 60;
        public string ScoreInputMode { get; set; } = "PercentageWeighted";
        public string PanelAggregationMethod { get; set; } = "Average";
        public bool FeedbackRequired { get; set; }
        public bool CalendarEnabled { get; set; } = true;
        public bool AllowReschedule { get; set; } = true;
    }

    private sealed class PanelAggregateScore
    {
        public decimal OverallScore { get; set; }
        public string PanelRole { get; set; } = "Panelist";
    }

    private sealed class PipelineOfferPolicyContext
    {
        public int ClientId { get; set; }
        public long PositionId { get; set; }
        public long? PipelineStageInstanceId { get; set; }
        public long StageOfferConfigurationId { get; set; }
        public long? OfferTemplateId { get; set; }
        public long? ApprovalWorkflowId { get; set; }
        public string BudgetBasis { get; set; } = "ApprovedMaximum";
        public decimal MaximumVariancePercent { get; set; }
        public bool RequireApprovalWhenVarianceExceeded { get; set; } = true;
        public long? VarianceApprovalWorkflowId { get; set; }
        public int CandidateResponseValidityDays { get; set; } = 7;
        public bool BudgetAvailable { get; set; }
        public decimal BudgetAmount { get; set; }
        public decimal SalaryMax { get; set; }
        public string PositionCurrency { get; set; } = "INR";
        public int ApprovedPositions { get; set; } = 1;
        public decimal ApprovedBudgetAmount { get; set; }
        public decimal BudgetExposureAmount { get; set; }
        public decimal VariancePercent { get; set; }
        public bool VarianceExceeded { get; set; }
    }

    private sealed class NegotiationSlaRuleContext
    {
        public bool NegotiationSlaExtensionEnabled { get; set; }
        public decimal NegotiationThresholdPercent { get; set; }
        public int NegotiationSlaExtensionMinutes { get; set; }
        public string NegotiationSlaStageCodes { get; set; } = "";
        public decimal ActualPercent { get; set; }
        public long? PositionPipelineInstanceId { get; set; }
    }

    private sealed class OfferLetterContext
    {
        public long Id { get; set; }
        public long ApplicationId { get; set; }
        public int ClientId { get; set; }
        public long CandidateId { get; set; }
        public string OfferNumber { get; set; } = "";
        public decimal OfferedCtc { get; set; }
        public string Currency { get; set; } = "INR";
        public DateTime ProposedJoiningDate { get; set; }
        public DateTime? ExpiryDate { get; set; }
        public string Status { get; set; } = "";
        public Guid? OfferLetterAttachmentPublicId { get; set; }
        public string Remarks { get; set; } = "";
        public string CandidateFirstName { get; set; } = "";
        public string CandidateLastName { get; set; } = "";
        public string CandidateEmail { get; set; } = "";
        public string CandidatePhone { get; set; } = "";
        public string JobLocation { get; set; } = "";
        public long? WorkflowInstanceId { get; set; }
        public string CandidateName { get; set; } = "";
        public string PositionTitle { get; set; } = "";
        public string ClientName { get; set; } = "";
        public long? TemplateId { get; set; }
        public int TemplateClientId { get; set; }
        public string TemplateType { get; set; } = "";
        public string SubjectTemplate { get; set; } = "";
        public string BodyTemplate { get; set; } = "";
        public bool TemplateIsActive { get; set; }
    }

    private sealed class InterviewCompetencyConfigRow
    {
        public long Id { get; set; }
        public long InterviewStageConfigurationId { get; set; }
        public long CompetencyId { get; set; }
        public string CompetencyCode { get; set; } = "";
        public string CompetencyName { get; set; } = "";
        public decimal WeightPercent { get; set; }
        public decimal MinimumScore { get; set; }
        public int DisplayOrder { get; set; }
    }

    private sealed class ExistingInterviewRow
    {
        public long ApplicationId { get; set; }
        public string Status { get; set; } = "";
        public DateTime ScheduledStart { get; set; }
        public DateTime ScheduledEnd { get; set; }
        public int RescheduleCount { get; set; }
        public long? PipelineStageInstanceId { get; set; }
        public long? RoundConfigurationId { get; set; }
        public string TimeZoneId { get; set; } = "Asia/Kolkata";
        public int AttemptNumber { get; set; }
    }

    private sealed class InterviewScheduleConflictRow
    {
        public long Id { get; set; }
        public string RoundCode { get; set; } = "";
        public DateTime ScheduledStart { get; set; }
        public DateTime ScheduledEnd { get; set; }
        public string PanelUserName { get; set; } = "";
    }

    private sealed class LegacyAtsProfileRow
    {
        public long Id { get; set; }
        public string WeightsJson { get; set; } = "{}";
    }

    private sealed class LegacyResumeMigrationRow
    {
        public long Id { get; set; }
        public long CandidateId { get; set; }
        public string ParsedText { get; set; } = "";
        public string ParsedJson { get; set; } = "{}";
        public string ParserName { get; set; } = "";
        public string ParserVersion { get; set; } = "";
        public string ParsingStatus { get; set; } = "Pending";
        public string ParsingError { get; set; } = "";
        public DateTime? ParsedAt { get; set; }
    }

    private sealed class LegacyScoreMigrationRow
    {
        public long Id { get; set; }
        public long ApplicationId { get; set; }
        public long ResumeId { get; set; }
        public long? ScoringProfileId { get; set; }
        public decimal TotalScore { get; set; }
        public string ModelVersion { get; set; } = "";
        public string ComponentScoresJson { get; set; } = "{}";
        public string MatchedSkillsJson { get; set; } = "[]";
        public string MissingSkillsJson { get; set; } = "[]";
        public string ExplanationJson { get; set; } = "{}";
    }

    private sealed class SkillDictionaryTermRow
    {
        public long SkillId { get; set; }
        public string SkillName { get; set; } = "";
        public string MatchTerm { get; set; } = "";
    }

    private sealed class ResumeSectionReference
    {
        public long Id { get; set; }
        public string SectionCode { get; set; } = "";
    }

    private sealed class ResumeJobContextRow
    {
        public long PositionId { get; set; }
        public string Status { get; set; } = "";
        public string PositionTitle { get; set; } = "";
        public string PositionCategory { get; set; } = "";
        public string Department { get; set; } = "";
        public string RequiredSkills { get; set; } = "";
        public string PreferredSkills { get; set; } = "";
        public string ExperienceRange { get; set; } = "";
        public string JobLocation { get; set; } = "";
        public string Qualification { get; set; } = "";
        public string Certifications { get; set; } = "";
        public string JobDescriptionTitle { get; set; } = "";
        public string JobDescriptionSummary { get; set; } = "";
        public string JobDescriptionRolePurpose { get; set; } = "";
    }

    private sealed class ScoringRow
    {
        public long ApplicationId { get; set; }
        public long CandidateId { get; set; }
        public long PositionId { get; set; }
        public int ClientId { get; set; }
        public string ApplicationType { get; set; } = StandardApplicationType;
        public long? ApplicationResumeId { get; set; }
        public long EffectiveResumeId { get; set; }
        public string CurrentStage { get; set; } = "";
        public string ResumeText { get; set; } = "";
        public string ParsingStatus { get; set; } = "Pending";
        public string ParsingError { get; set; } = "";
        public string CurrentTitle { get; set; } = "";
        public int TotalExperienceMonths { get; set; }
        public bool HasExperienceEvidence { get; set; }
        public string CurrentLocation { get; set; } = "";
        public int? NoticePeriodDays { get; set; }
        public string HighestQualification { get; set; } = "";
        public string PositionCode { get; set; } = "";
        public string PositionTitle { get; set; } = "";
        public string PositionCategory { get; set; } = "";
        public string RequiredSkills { get; set; } = "";
        public string PreferredSkills { get; set; } = "";
        public string ExperienceRange { get; set; } = "";
        public string JobLocation { get; set; } = "";
        public string Qualification { get; set; } = "";
        public string Certifications { get; set; } = "";
        public long? JobDescriptionVersionId { get; set; }
        public int JobDescriptionVersionNumber { get; set; }
        public string ScoringPositionTitle { get; set; } = "";
    }
    private sealed class JdSkillScoringRow
    {
        public long? SkillId { get; set; }
        public string SkillName { get; set; } = "";
        public bool IsRequired { get; set; }
        public decimal MinimumYears { get; set; }
        public string MinimumProficiency { get; set; } = "";
        public decimal WeightPercent { get; set; }
    }
    private sealed class PublicApplicationResumeRow
    {
        public long ApplicationId { get; set; }
        public long CandidateId { get; set; }
        public long PositionId { get; set; }
        public int ClientId { get; set; }
        public long? RequestedResumeId { get; set; }
        public long ResumeId { get; set; }
        public Guid? AttachmentPublicId { get; set; }
        public string ParsingStatus { get; set; } = "Pending";
        public bool AutoRunAts { get; set; }
        public bool EnableResumeParsing { get; set; } = true;
        public bool EnableAiParsing { get; set; } = true;
    }
    private sealed class JobPostingAtsRow
    {
        public long Id { get; set; }
        public bool AutoRunAts { get; set; }
        public bool EnableResumeParsing { get; set; } = true;
        public bool EnableAiParsing { get; set; } = true;
    }
    private sealed class GlobalTalentPoolMoveRow
    {
        public long CandidateId { get; set; }
        public int ApplicationClientId { get; set; }
        public string NormalizedEmail { get; set; } = "";
        public string NormalizedPhone { get; set; } = "";
    }
    private sealed class PipelineAtsScoringSelection
    {
        public long? ScoringProfileId { get; set; }
        public bool RequireHumanConfirmation { get; set; } = true;
    }
    private sealed class SkillAliasRow
    {
        public string SkillName { get; set; } = "";
        public string AliasName { get; set; } = "";
    }
    private sealed class SkillAliasListRow
    {
        public long SkillId { get; set; }
        public string AliasName { get; set; } = "";
    }
    private sealed class ChecklistConfigurationRow
    {
        public int Id { get; set; }
        public string DocumentName { get; set; } = "";
        public string Stage { get; set; } = "";
        public bool Mandatory { get; set; }
        public long? AttachmentAttributeId { get; set; }
        public bool RequiresVerification { get; set; }
        public int DueOffsetDays { get; set; }
        public int DisplayOrder { get; set; }
    }
    private sealed class RecruitmentFeatureSettings
    {
        public bool EnableTalentPool { get; set; } = true;
        public bool EnableResumeParsing { get; set; } = true;
        public bool EnableAtsScoring { get; set; } = true;
        public bool EnableOfferApproval { get; set; } = true;
        public bool RequireResumeForApplication { get; set; } = true;
        public bool AllowManualScoreOverride { get; set; } = true;
        public bool AutoCreateApplicationFromReferral { get; set; } = true;
        public long? DefaultAtsScoringProfileId { get; set; }
    }
    private sealed class AtsScoringJobRow
    {
        public long Id { get; set; }
        public long ApplicationId { get; set; }
        public int RequestedByUserId { get; set; }
        public int? RequestedByClientId { get; set; }
        public bool ForceScore { get; set; }
        public int AttemptCount { get; set; }
        public DateTime AvailableAt { get; set; }
        public DateTime? StartedAt { get; set; }
    }

    private sealed class IntakeCandidateMatchRow
    {
        public long Id { get; set; }
        public int ClientId { get; set; }
        public bool EmailMatch { get; set; }
        public bool PhoneMatch { get; set; }
    }

    private sealed class TalentPoolPositionRow
    {
        public long Id { get; set; }
        public int ClientId { get; set; }
        public string PositionCode { get; set; } = "";
        public string PositionTitle { get; set; } = "";
        public string Status { get; set; } = "";
        public int RecruiterUserId { get; set; }
        public long? ApprovedJobDescriptionVersionId { get; set; }
    }

    private sealed class TalentPoolResumeRow
    {
        public long CandidateId { get; set; }
        public long ResumeId { get; set; }
    }
}
