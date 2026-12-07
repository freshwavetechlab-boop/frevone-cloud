using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Services;

public sealed record RecruitmentDeletionBlocker(string Label, int Count, string Remedy, string Href);
public sealed record RecruitmentDeletionReviewResult(bool CanDelete, string Warning, IReadOnlyList<RecruitmentDeletionBlocker> Blockers)
{
    public string Error => string.Join(" ", Blockers.Select(b => $"{b.Count} {b.Label}: {b.Remedy}"));
}

// A review is read-only. The same checks run again immediately before DELETE;
// a successful preview is never authority to bypass a later dependency check.
public static class RecruitmentDeletionReview
{
    private sealed record Target(string ScopeSql, string Warning, Rule[] Rules);
    private sealed record Rule(string Sql, string Label, string Remedy, string Href);
    private sealed class ScopeRow
    {
        public int ClientId { get; set; }
        public string? JobLocation { get; set; }
        public long? ApplicationId { get; set; }
    }
    private static Rule Count(string table, string condition, string label, string remedy, string href) =>
        new($"SELECT COUNT(*) FROM {table} WHERE {condition}", label, remedy, href);
    private static readonly Dictionary<string, Target> Targets = new(StringComparer.Ordinal)
    {
        ["requisitions"] = new("SELECT ClientId,JobLocation FROM recruitment_requisitions WHERE Id=@Id",
            "This permanently deletes the hiring request and its draft attachments. It cannot be undone.",
            [Count("recruitment_open_positions", "RequisitionId=@Id", "linked open position(s)", "Review Open positions first. Delete only unused vacancies; otherwise retain this request.", "/recruitment/open-positions"),
             Count("recruitment_job_description_versions", "RequisitionId=@Id", "linked job-description version(s)", "Open this request's JD history and remove unused versions. Retain versions used for ATS evidence.", "/recruitment/requisitions"),
             Count("recruitment_position_pipeline_instances", "RequisitionId=@Id", "linked hiring journey(s)", "Review the journey in Work Orders. Retain requests with business history.", "/recruitment/work-orders-and-sla"),
             Count("workflowinstances", "ResourceType='RecruitmentRequisition' AND ResourceId=CAST(@Id AS CHAR)", "approval record(s)", "Review approval tasks. Withdraw the request or retain it for audit instead of deleting approval history.", "/tasks")]),
        ["open-positions"] = new("SELECT ClientId,JobLocation FROM recruitment_open_positions WHERE Id=@Id",
            "This permanently deletes the vacancy, assignments and notes. The approved hiring request is retained.",
            [Count("recruitment_candidate_applications", "PositionId=@Id", "linked application(s)", "Review Applications first. Remove only unused applications; otherwise close or cancel the vacancy.", "/recruitment/applications"),
             Count("recruitment_job_postings", "PositionId=@Id", "linked job posting(s)", "Close published jobs, then delete unused postings in Jobs. Closing alone does not remove the dependency.", "/recruitment/job-postings"),
             Count("recruitment_position_pipeline_instances", "PositionId=@Id", "linked hiring journey(s)", "Review Work Orders; remove only unused journeys, or retain this vacancy and its history.", "/recruitment/work-orders-and-sla"),
             Count("recruitment_employee_referrals", "PositionId=@Id", "employee referral(s)", "Retain the vacancy for referral audit. Close or cancel it instead.", "/recruitment/open-positions"),
             Count("recruitment_open_positions", "Id=@Id AND FilledPositions>0", "position with filled vacancies", "Retain hired-employee history; close the vacancy instead.", "/recruitment/open-positions")]),
        ["job-postings"] = new("SELECT j.ClientId,p.JobLocation FROM recruitment_job_postings j JOIN recruitment_open_positions p ON p.Id=j.PositionId WHERE j.Id=@Id",
            "This permanently deletes the job posting and revokes its public application links. The position and JD are retained.",
            [Count("recruitment_candidate_applications", "JobPostingId=@Id", "linked application(s)", "Review Applications for this job. Delete only unused applications; otherwise close the job and retain its history.", "/recruitment/applications"),
             Count("recruitment_job_postings", "Id=@Id AND Status='Published'", "published job", "Close this job in Jobs before deleting it. Existing application dependencies must still be resolved.", "/recruitment/job-postings")]),
        ["job-descriptions"] = new("SELECT j.ClientId,r.JobLocation FROM recruitment_job_description_versions j LEFT JOIN recruitment_requisitions r ON r.Id=j.RequisitionId WHERE j.Id=@Id",
            "This permanently deletes this JD version and its scoring criteria. Other JD versions are retained.",
            [Count("recruitment_job_postings", "JobDescriptionVersionId=@Id", "linked job posting(s)", "Review Jobs and remove only unused postings, or retain the JD version.", "/recruitment/job-postings"),
             Count("recruitment_application_score_position_snapshots", "JobDescriptionVersionId=@Id", "ATS evidence snapshot(s)", "Retain this JD version to explain historical ATS scores. Create a new version for future changes.", "/recruitment/requisitions")]),
        ["candidates"] = new("SELECT ClientId FROM recruitment_candidates WHERE Id=@Id",
            "This permanently deletes the candidate profile, stored resumes and parsed profile data. It cannot be undone.",
            [Count("recruitment_candidate_applications", "CandidateId=@Id", "linked application(s)", "Review this candidate's Applications. Delete only unused applications individually; archive the profile when history must remain.", "/recruitment/applications"),
             Count("recruitment_candidates", "Id=@Id AND (EmployeeId IS NOT NULL OR ProfileStatus='Joined')", "employee-converted candidate", "Retain recruitment history and use Employee Master lifecycle controls.", "/employees/master"),
             Count("recruitment_profile_submission_batch_items", "CandidateId=@Id", "profile-forwarding batch item(s)", "Retain the candidate for submission audit. Archive the profile instead.", "/recruitment/work-orders-and-sla"),
             Count("recruitment_document_roster", "CandidateId=@Id", "employee-list source record(s)", "Review Offers & Pre-boarding. Retain the candidate while source or letter records exist.", "/recruitment/offers-and-pre-onboarding"),
             Count("form_submissions", "CandidateId=@Id", "candidate form submission(s)", "Retain submitted candidate information for audit; archive the profile instead of deleting it.", "/recruitment/talent-pool"),
             Count("external_portal_subjects", "CandidateId=@Id", "external portal account link(s)", "Review candidate portal access and retain the profile for account audit.", "/recruitment/talent-pool"),
             Count("recruitment_candidate_resumes", "CandidateId=@Id AND ParsingStatus='Processing'", "resume parsing job in progress", "Wait for resume parsing to finish, then retry the dependency review.", "/recruitment/talent-pool"),
             Count("recruitment_employee_referrals", "CandidateId=@Id", "employee referral(s)", "Retain referral history and archive the profile instead.", "/recruitment/talent-pool")]),
        ["applications"] = new("SELECT a.ClientId,p.JobLocation,a.Id ApplicationId FROM recruitment_candidate_applications a JOIN recruitment_open_positions p ON p.Id=a.PositionId WHERE a.Id=@Id",
            "This permanently deletes the application, intake form values, ATS results and unused pipeline data. The candidate profile and resumes are retained.",
            [Count("recruitment_candidate_applications", "Id=@Id AND (JoinedEmployeeId IS NOT NULL OR CurrentStage='Joined')", "joined application", "Retain hiring history and use Employee Master lifecycle controls.", "/employees/master"),
             Count("recruitment_interviews", "ApplicationId=@Id", "linked interview(s)", "Review Interview Tracker. Remove only unused interviews; cancel and retain interviews with feedback or signed documents.", "/recruitment/interviews"),
             Count("recruitment_offers", "ApplicationId=@Id", "linked offer(s)", "Review Offers & Pre-boarding. Retain accepted, approved or joined records instead of deleting them.", "/recruitment/offers-and-pre-onboarding"),
             Count("recruitment_process_documents", "ApplicationId=@Id", "process document(s)", "Review MoM & stage documents. Signed or approved documents must be retained.", "/recruitment/mom-and-negotiation"),
             Count("recruitment_profile_submission_batch_items", "ApplicationId=@Id", "profile-forwarding batch item(s)", "Retain the application for profile-submission audit.", "/recruitment/work-orders-and-sla"),
             Count("recruitment_candidate_checklist_items", "ApplicationId=@Id AND (AttachmentPublicId IS NOT NULL OR CompletedAt IS NOT NULL)", "completed/documented checklist item(s)", "Review Offers & Pre-boarding and retain the application with verified or submitted documents.", "/recruitment/offers-and-pre-onboarding"),
             Count("recruitment_employee_referrals", "ApplicationId=@Id", "employee referral(s)", "Retain the application for referral audit. Use the candidate/application lifecycle instead.", "/recruitment/applications"),
             Count("recruitment_stage_action_executions", "ApplicationId=@Id AND WorkflowInstanceId IS NOT NULL", "pipeline workflow approval(s)", "Review approval tasks and retain workflow-linked applications.", "/tasks"),
             Count("recruitment_pipeline_transition_requests", "ApplicationId=@Id AND WorkflowInstanceId IS NOT NULL", "stage transition approval(s)", "Review approval tasks and retain the application for audit.", "/tasks"),
             Count("recruitment_ats_scoring_jobs", "ApplicationId=@Id AND Status='Processing'", "ATS scoring job in progress", "Wait for ATS scoring to finish, refresh the application, then retry the dependency review.", "/recruitment/applications")]),
        ["interviews"] = new("SELECT COALESCE(a.ClientId,i.DirectClientId) ClientId,p.JobLocation,a.Id ApplicationId FROM recruitment_interviews i LEFT JOIN recruitment_candidate_applications a ON a.Id=i.ApplicationId LEFT JOIN recruitment_open_positions p ON p.Id=a.PositionId WHERE i.Id=@Id",
            "This permanently deletes the unused interview and panel assignments. Cancel the interview instead if its history is needed.",
            [Count("recruitment_interview_feedback", "InterviewId=@Id", "panel feedback record(s)", "Retain feedback for audit. Cancel the interview rather than deleting it.", "/recruitment/interviews"),
             Count("recruitment_process_documents", "InterviewId=@Id", "interview/MoM document(s)", "Review MoM & stage documents. Retain interviews with signed or approval-linked documents.", "/recruitment/mom-and-negotiation"),
             new("SELECT COUNT(*) FROM recruitment_interviews i JOIN recruitment_candidate_applications a ON a.Id=i.ApplicationId WHERE i.Id=@Id AND (a.JoinedEmployeeId IS NOT NULL OR a.CurrentStage='Joined')", "joined application", "Retain interview history for the joined employee.", "/employees/master")]),
        ["offers"] = new("SELECT o.ClientId,p.JobLocation,a.Id ApplicationId FROM recruitment_offers o JOIN recruitment_candidate_applications a ON a.Id=o.ApplicationId JOIN recruitment_open_positions p ON p.Id=a.PositionId WHERE o.Id=@Id",
            "This permanently deletes the unused offer and its generated letter. The candidate and application are retained.",
            [Count("recruitment_offers", "Id=@Id AND WorkflowInstanceId IS NOT NULL", "offer approval(s)", "Retain the offer and its approval history. Use the offer lifecycle instead of permanent deletion.", "/recruitment/offers-and-pre-onboarding"),
             Count("workflowinstances", "ResourceType='RecruitmentFinalOffer' AND ResourceId=CAST(@Id AS CHAR)", "final-offer approval(s)", "Retain the offer and its approval history. Use the offer lifecycle instead of permanent deletion.", "/recruitment/offers-and-pre-onboarding"),
             Count("recruitment_offers", "Id=@Id AND Status<>'Draft'", "submitted, released or accepted offer", "Retain the offer for audit. Use the available offer lifecycle instead of permanent deletion.", "/recruitment/offers-and-pre-onboarding"),
             new("SELECT COUNT(*) FROM recruitment_offers o JOIN recruitment_candidate_applications a ON a.Id=o.ApplicationId WHERE o.Id=@Id AND (a.JoinedEmployeeId IS NOT NULL OR a.CurrentStage='Joined')", "joined application", "Retain the offer for the joined employee.", "/employees/master")]),
        ["work-orders"] = new("SELECT ClientId FROM recruitment_work_orders WHERE Id=@Id",
            "This permanently deletes the work order and its intake lines. It cannot be undone.",
            [Count("recruitment_position_pipeline_instances", "WorkOrderId=@Id", "linked hiring journey(s)", "Review Work Orders and remove only unused journeys. Retain orders with business history.", "/recruitment/work-orders-and-sla"),
             Count("recruitment_requisitions", "WorkOrderId=@Id", "linked hiring request(s)", "Review Requests first. Remove only unused requests or retain the work order.", "/recruitment/requisitions")]),
        ["roster-offers"] = new("SELECT ClientId FROM recruitment_document_roster WHERE Id=@Id",
            "This permanently deletes the unused employee-list offer input. Candidate, Employee Master and payroll records are retained.",
            [Count("recruitment_document_roster_releases", "RosterId=@Id", "released offer document(s)", "Retain released PDFs for audit. Use corrected offer inputs or the offer lifecycle instead of deleting the source.", "/recruitment/offers-and-pre-onboarding"),
             Count("recruitment_document_collection_requests", "RosterId=@Id", "candidate document request(s)", "Retain the offer source while collection requests or submitted documents exist. Review the candidate's document status.", "/recruitment/offers-and-pre-onboarding")]),
        ["hiring-cases"] = new("SELECT h.ClientId,l.Location JobLocation FROM recruitment_position_pipeline_instances h JOIN recruitment_work_order_lines l ON l.Id=h.WorkOrderLineId WHERE h.Id=@Id",
            "This permanently deletes the unused hiring journey and its SLA history. The work order is retained.",
            [Count("recruitment_process_documents", "HiringCaseId=@Id", "stage document(s)", "Review MoM & stage documents. Retain the journey while process documents exist.", "/recruitment/mom-and-negotiation"),
             Count("recruitment_profile_submission_batches", "HiringCaseId=@Id", "profile-forwarding batch(es)", "Retain the journey for submission audit.", "/recruitment/work-orders-and-sla"),
             Count("recruitment_hiring_case_advance_requests", "HiringCaseId=@Id", "stage approval request(s)", "Review approval tasks and retain journey history.", "/tasks"),
             new("SELECT COUNT(*) FROM recruitment_candidate_applications a JOIN recruitment_position_pipeline_instances h ON h.PositionId=a.PositionId WHERE h.Id=@Id", "linked candidate application(s)", "Review Applications. Retain journeys that already have candidates.", "/recruitment/applications")])
    };

    public static bool Supports(string kind) => Targets.ContainsKey(kind);
    internal static IEnumerable<string> SupportedKinds => Targets.Keys;
    internal static string ScopeQuery(string kind) => Targets[kind].ScopeSql;
    public static bool CanReview(AuthUser user, string kind) => user.Id > 0 && user.IsActive && !user.MustChangePassword
        && (kind is "offers" or "roster-offers" ? RecruitmentPermissions.CanHardDeleteOffers(user) : user.Permissions.Contains("settings.manage", StringComparer.OrdinalIgnoreCase));

    public static RecruitmentDeletionReviewResult Evaluate(string warning, IEnumerable<RecruitmentDeletionBlocker> blockers)
    {
        var actual = blockers.Where(b => b.Count > 0).ToArray();
        return new(actual.Length == 0, warning, actual);
    }

    public static async Task<RecruitmentDeletionReviewResult?> CheckAsync(IConfiguration config, string kind, long id, AuthUser user)
    {
        if (id <= 0 || !Targets.TryGetValue(kind, out var target) || !CanReview(user, kind)) return null;
        await using var db = new MySqlConnection(config.GetConnectionString("Default"));
        await db.OpenAsync();
        var row = await db.QuerySingleOrDefaultAsync<ScopeRow>(target.ScopeSql, new { Id = id });
        if (row is null || !SelectedClientAccess.Allows(user, row.ClientId)) return null;
        if (row.ApplicationId is > 0 && !await RecruitmentPipelineStageAccess.AllowsApplicationAsync(db, row.ApplicationId.Value, user)) return null;
        if (RecruitmentAccessScope.IsRestricted(user) && (string.IsNullOrWhiteSpace(row.JobLocation)
            || !await RecruitmentAccessScope.CanAccessLocationAsync(db, user, row.ClientId, row.JobLocation))) return null;
        return await ReadDependenciesAsync(kind, id, row.ClientId, async sql =>
        {
            // The document-roster module provisions its optional tables lazily.
            // A missing optional table means no references; do not provision it in a review.
            if (sql.Contains("FROM recruitment_document_roster WHERE", StringComparison.Ordinal)
                && await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='recruitment_document_roster'") == 0) return 0;
            if (kind == "roster-offers" && sql.Contains("recruitment_document_collection_requests", StringComparison.Ordinal)
                && await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='recruitment_document_collection_requests'") == 0) return 0;
            return await db.ExecuteScalarAsync<int>(sql, new { Id = id });
        });
    }

    internal static async Task<RecruitmentDeletionReviewResult> ReadDependenciesAsync(string kind, long id, int clientId, Func<string, Task<int>> countReferences)
    {
        var target = Targets[kind];
        var blockers = new List<RecruitmentDeletionBlocker>();
        foreach (var rule in target.Rules)
        {
            var count = await countReferences(rule.Sql);
            if (count > 0) blockers.Add(new(rule.Label, count, rule.Remedy,
                kind == "requisitions" && rule.Label.Contains("job-description")
                    ? $"/recruitment/requisitions?clientId={clientId}&requisitionId={id}&jdHistory=1"
                    : $"{rule.Href}?clientId={clientId}"));
        }
        return Evaluate(target.Warning, blockers);
    }
}

public static class RecruitmentDeletionEndpoints
{
    public static void MapRecruitmentDeletionReview(this WebApplication app, Func<HttpContext, AuthUser> currentUser)
    {
        app.MapGet("/api/recruitment/deletion-check/{kind}/{id:long}", async (string kind, long id, IConfiguration config, HttpContext context) =>
        {
            context.Response.Headers.CacheControl = "private, no-store";
            var user = currentUser(context);
            if (!RecruitmentDeletionReview.Supports(kind)) return Results.NotFound();
            if (!RecruitmentDeletionReview.CanReview(user, kind)) return Results.StatusCode(403);
            var review = await RecruitmentDeletionReview.CheckAsync(config, kind, id, user);
            return review is null ? Results.NotFound(new { error = "Record was not found in your permitted scope." }) : Results.Ok(review);
        });
    }

    public static RouteHandlerBuilder WithRecruitmentDeletionReview(this RouteHandlerBuilder builder, string kind, Func<HttpContext, AuthUser> currentUser) =>
        builder.AddEndpointFilter(async (invocation, next) =>
        {
            var context = invocation.HttpContext;
            var user = currentUser(context);
            if (!RecruitmentDeletionReview.CanReview(user, kind)) return Results.StatusCode(403);
            if (!long.TryParse(context.Request.RouteValues["id"]?.ToString(), out var id)) return Results.BadRequest();
            var config = context.RequestServices.GetRequiredService<IConfiguration>();
            var review = await RecruitmentDeletionReview.CheckAsync(config, kind, id, user);
            if (review is null) return Results.NotFound(new { error = "Record was not found in your permitted scope." });
            if (!review.CanDelete) return Results.Conflict(new { error = review.Error, review.Blockers });
            try { return await next(invocation); }
            catch (MySqlException error) when (error.Number == 1451)
            {
                return Results.Conflict(new { error = "A linked record prevents deletion. Refresh the dependency review and resolve the linked records first. Retain this record if its history is required." });
            }
        });
}
