using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class RecruitmentPipelineRepository
{
    internal const string ImportedOfferOutcome = "IMPORTED_OFFER";
    internal static void RequireImportedJourneyAccess(RecruitmentImportedJourneySelection request, AuthUser user, bool apply)
    {
        if (request.WorkLocationId == 0) request.WorkLocationId = null;
        if (user.Id <= 0 || !user.IsActive || user.MustChangePassword || !RecruitmentPermissions.Has(user, "recruitment.manage")
            || request.ClientId <= 0 || !SelectedClientAccess.Allows(user, request.ClientId)
            || user.ClientId.HasValue && user.ClientId != request.ClientId) throw new UnauthorizedAccessException();
        if (request.WorkLocationId is < 0) throw new InvalidOperationException("Choose an existing work location or all locations.");
        if (request.Items is { Count: > 5000 } || request.Items?.Any(item => item.SourceId <= 0 || item.SourceType is not ("Offer" or "Roster")) == true
            || request.Items?.Select(item => $"{item.SourceType}:{item.SourceId}").Distinct().Count() != request.Items?.Count)
            throw new InvalidOperationException("Select distinct, valid offer rows (at most 5,000).");
        if (apply && (request.Items is not { Count: > 0 } || request.PreviewToken is not { Length: 64 }
            || request.Items.Any(item => item.Revision is not { Length: 64 })))
            throw new InvalidOperationException("Preview the imported journeys and select ready rows before applying.");
    }

    public async Task<RecruitmentImportedJourneyPreview> PreviewImportedJourneysAsync(RecruitmentImportedJourneySelection request, AuthUser user)
    {
        RequireImportedJourneyAccess(request, user, false);
        await using var db = Db(); await db.OpenAsync();
        return await ReadImportedJourneysAsync(db, null, request, user);
    }

    public async Task<RecruitmentImportedJourneyResult> ApplyImportedJourneysAsync(RecruitmentImportedJourneySelection request, AuthUser user)
    {
        RequireImportedJourneyAccess(request, user, true);
        await using var db = Db(); await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(System.Data.IsolationLevel.ReadCommitted);
        // One existing client row serializes competing bulk repairs, including missing applications.
        if (await db.ExecuteScalarAsync<int?>("SELECT Id FROM clients WHERE Id=@Id FOR UPDATE", new { Id = request.ClientId }, tx) is null)
            throw new InvalidOperationException("The selected client is unavailable.");
        await LockImportedJourneySelectionAsync(db, tx, request);
        var preview = await ReadImportedJourneysAsync(db, tx, request, user);
        var selectedPlans = preview.Items.Where(item => request.Items!.Any(source => source.SourceId == item.SourceId && source.SourceType == item.SourceType))
            .Select(item => item.Plan).OfType<ImportedJourneyPlan>().ToArray();
        var positions = selectedPlans.Select(plan => plan.PositionId).Distinct().Order().ToArray();
        if (positions.Length > 0) await db.QueryAsync<long>("SELECT Id FROM recruitment_open_positions WHERE Id IN @Ids ORDER BY Id FOR UPDATE", new { Ids = positions }, tx);
        var versions = selectedPlans.Select(plan => plan.Configuration.VersionId).Distinct().ToArray();
        if (versions.Length > 0)
        {
            await db.QueryAsync<long>("SELECT Id FROM recruitment_pipeline_stages WHERE PipelineVersionId IN @Ids FOR UPDATE", new { Ids = versions }, tx);
            await db.QueryAsync<long>("SELECT Id FROM recruitment_pipeline_transitions WHERE PipelineVersionId IN @Ids FOR UPDATE", new { Ids = versions }, tx);
            preview = await ReadImportedJourneysAsync(db, tx, request, user);
        }
        if (!string.Equals(preview.PreviewToken, request.PreviewToken, StringComparison.Ordinal))
            throw new InvalidOperationException("Offer, job or pipeline data changed after preview. Refresh the preview before applying.");
        var lookup = preview.Items.ToDictionary(item => $"{item.SourceType}:{item.SourceId}");
        var selected = new List<RecruitmentImportedJourneyItem>();
        foreach (var source in request.Items!)
        {
            if (!lookup.TryGetValue($"{source.SourceType}:{source.SourceId}", out var item) || item.Revision != source.Revision)
                throw new InvalidOperationException("A selected offer changed or is outside the current preview. Refresh before applying.");
            selected.Add(item);
        }
        var result = new RecruitmentImportedJourneyResult { Items = selected };
        foreach (var item in selected)
        {
            if (item.Status == "Already completed") { result.AlreadyCompleted++; continue; }
            if (item.Status != "Ready" || item.Plan is not ImportedJourneyPlan plan) { result.Review++; continue; }
            await WriteImportedJourneyAsync(db, tx, item, plan, user);
            item.Status = "Already completed"; item.Message = "Missing earlier stages recorded as imported completion; original decisions and documents retained.";
            result.Completed++;
        }
        await tx.CommitAsync();
        return result;
    }

    private static async Task LockImportedJourneySelectionAsync(MySqlConnection db, MySqlTransaction tx, RecruitmentImportedJourneySelection request)
    {
        var offers = request.Items!.Where(item => item.SourceType == "Offer").Select(item => item.SourceId).Order().ToArray();
        var rosters = request.Items!.Where(item => item.SourceType == "Roster").Select(item => item.SourceId).Order().ToArray();
        var applicationIds = offers.Length == 0 ? new List<long>() : (await db.QueryAsync<long>("SELECT ApplicationId FROM recruitment_offers WHERE ClientId=@ClientId AND Id IN @Ids", new { request.ClientId, Ids = offers }, tx)).ToList();
        var candidates = rosters.Length == 0 ? [] : (await db.QueryAsync<long>("SELECT CandidateId FROM recruitment_document_roster WHERE ClientId=@ClientId AND Id IN @Ids", new { request.ClientId, Ids = rosters }, tx)).ToArray();
        if (candidates.Length > 0) applicationIds.AddRange(await db.QueryAsync<long>("SELECT Id FROM recruitment_candidate_applications WHERE ClientId=@ClientId AND CandidateId IN @Ids", new { request.ClientId, Ids = candidates }, tx));
        if (applicationIds.Count > 0)
        {
            var ids = applicationIds.Distinct().Order().ToArray();
            // Same flow -> application order as normal pipeline transitions.
            await db.QueryAsync<long>("SELECT Id FROM recruitment_application_pipeline_instances WHERE ApplicationId IN @Ids ORDER BY Id FOR UPDATE", new { Ids = ids }, tx);
            await db.QueryAsync<long>("SELECT Id FROM recruitment_candidate_applications WHERE Id IN @Ids ORDER BY Id FOR UPDATE", new { Ids = ids }, tx);
            await db.QueryAsync<long>("SELECT Id FROM recruitment_application_stage_instances WHERE ApplicationId IN @Ids ORDER BY Id FOR UPDATE", new { Ids = ids }, tx);
        }
        if (offers.Length > 0) await db.QueryAsync<long>("SELECT Id FROM recruitment_offers WHERE ClientId=@ClientId AND Id IN @Ids ORDER BY Id FOR UPDATE", new { request.ClientId, Ids = offers }, tx);
        if (rosters.Length > 0) await db.QueryAsync<long>("SELECT Id FROM recruitment_document_roster WHERE ClientId=@ClientId AND Id IN @Ids ORDER BY Id FOR UPDATE", new { request.ClientId, Ids = rosters }, tx);
        if (candidates.Length > 0) await db.QueryAsync<long>("SELECT Id FROM recruitment_candidates WHERE Id IN @Ids ORDER BY Id FOR UPDATE", new { Ids = candidates }, tx);
    }

    private static async Task<ImportedJourneyRosterPosition[]> ReadImportedRosterPositionsAsync(MySqlConnection db, MySqlTransaction? tx, int clientId)
    {
        var tables = (await db.QueryAsync<string>("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('recruitment_document_roster_jds','recruitment_roster_jd_hiring_drafts')", transaction: tx)).ToHashSet(StringComparer.OrdinalIgnoreCase);
        if (!tables.Contains("recruitment_document_roster_jds")) return [];
        var drafts = tables.Contains("recruitment_roster_jd_hiring_drafts");
        var draftJoin = drafts ? "LEFT JOIN recruitment_roster_jd_hiring_drafts draft ON draft.ClientId=link.ClientId AND draft.TitleKey=link.TitleKey AND draft.SimpleJdId=link.SimpleJdId AND draft.WorkLocationKey=COALESCE(r.WorkLocationId,0)" : "";
        var requisition = drafts ? "COALESCE(native.RequisitionId,draft.RequisitionId)" : "native.RequisitionId";
        var rows = (await db.QueryAsync<ImportedJourneyRosterPosition>($"""
SELECT r.Id RosterId,p.Id PositionId,NULLIF(p.BranchId,0) WorkLocationId,link.TitleKey,
COALESCE(JSON_UNQUOTE(JSON_EXTRACT(r.ValuesJson,'$.positionTitle')),'') RosterTitle
FROM recruitment_document_roster r JOIN recruitment_document_roster_jds link ON link.RosterId=r.Id AND link.ClientId=r.ClientId
LEFT JOIN recruitment_job_description_versions native ON native.Id=link.ExistingJobDescriptionId AND native.ClientId=r.ClientId
{draftJoin}
JOIN recruitment_open_positions p ON p.RequisitionId={requisition} AND p.ClientId=r.ClientId
WHERE r.ClientId=@ClientId
""", new { ClientId = clientId }, tx)).ToArray();
        return rows.Where(row => !string.IsNullOrWhiteSpace(row.RosterTitle)
            && row.TitleKey == RecruitmentDocumentRepository.Hash(RecruitmentSimpleJobDescription.NormalizeTitleKey(row.RosterTitle))).ToArray();
    }

    private static async Task<ImportedJourneyConfiguration?> ReadImportedJourneyConfigurationAsync(MySqlConnection db, MySqlTransaction? tx,
        int clientId, long positionId, long? postingId, ImportedJourneyFlow? flow, AuthUser user)
    {
        var assignment = flow is null ? await db.QueryFirstOrDefaultAsync<RecruitmentPositionPipelineAssignment>("""
SELECT assignment.* FROM recruitment_position_pipeline_assignments assignment
JOIN recruitment_pipeline_versions version ON version.Id=assignment.PipelineVersionId AND version.Status='Published' AND version.ScopeType IN ('Application','Hybrid')
JOIN recruitment_pipeline_definitions definition ON definition.Id=version.PipelineDefinitionId AND definition.ClientId=@ClientId AND definition.IsActive=TRUE AND definition.CurrentPublishedVersionId=version.Id
WHERE assignment.PositionId=@PositionId AND assignment.IsActive=TRUE AND (assignment.JobPostingId IS NULL OR assignment.JobPostingId=@PostingId)
ORDER BY (assignment.JobPostingId=@PostingId) DESC,assignment.AssignedAtUtc DESC,assignment.Id DESC LIMIT 1
""", new { ClientId = clientId, PositionId = positionId, PostingId = postingId }, tx)
            : await db.QuerySingleOrDefaultAsync<RecruitmentPositionPipelineAssignment>("SELECT * FROM recruitment_position_pipeline_assignments WHERE Id=@Id AND PositionId=@PositionId AND PipelineVersionId=@VersionId",
                new { Id = flow.PositionPipelineAssignmentId, PositionId = positionId, VersionId = flow.PipelineVersionId }, tx);
        long versionId;
        if (assignment is null)
        {
            if (flow is not null) return null;
            var versions = (await db.QueryAsync<long>("""
SELECT version.Id FROM recruitment_pipeline_versions version JOIN recruitment_pipeline_definitions definition ON definition.Id=version.PipelineDefinitionId
WHERE definition.ClientId=@ClientId AND definition.IsActive=TRUE AND definition.CurrentPublishedVersionId=version.Id
AND version.Status='Published' AND version.ScopeType IN ('Application','Hybrid')
""", new { ClientId = clientId }, tx)).ToArray();
            if (versions.Length != 1) return null;
            versionId = versions[0];
        }
        else versionId = assignment.PipelineVersionId;
        var stages = (await db.QueryAsync<RecruitmentPipelineStage>("SELECT * FROM recruitment_pipeline_stages WHERE PipelineVersionId=@Id AND IsActive=TRUE ORDER BY DisplayOrder,Id", new { Id = versionId }, tx)).ToArray();
        var transitions = (await db.QueryAsync<RecruitmentPipelineTransition>("SELECT * FROM recruitment_pipeline_transitions WHERE PipelineVersionId=@Id AND IsActive=TRUE", new { Id = versionId }, tx)).ToArray();
        var (path, error) = ImportedJourneyPath(stages, transitions);
        if (error.Length == 0)
        {
            var allowed = await RecruitmentPipelineStageAccess.AllowedStageIdsAsync(db, path.Select(stage => stage.Id), user, tx);
            if (path.Any(stage => !allowed.Contains(stage.Id))) error = "One or more earlier stages are outside your assigned roles or login. Ask a permitted recruitment manager to complete this journey.";
        }
        return new() { AssignmentId = assignment?.Id ?? 0, VersionId = versionId, Path = path.ToList(), Error = error };
    }

    internal static (IReadOnlyList<RecruitmentPipelineStage> Path, string Error) ImportedJourneyPath(
        IEnumerable<RecruitmentPipelineStage> definitions, IEnumerable<RecruitmentPipelineTransition> routes)
    {
        var allStages = definitions.Where(stage => stage.IsActive && stage.StageType is not ("Rejected" or "Withdrawn")).ToArray();
        var allRoutes = routes.Where(route => route.IsActive).ToArray();
        var stages = allStages.Where(stage => stage.CardScope == "Application"
            && stage.StageType is not ("Rejected" or "Withdrawn")).ToArray();
        var offers = stages.Where(stage => stage.StageType == "Offer").ToArray();
        if (offers.Length != 1) return ([], "Configure one unambiguous Offer boundary in the candidate pipeline.");
        var initial = stages.Where(stage => stage.IsInitial).ToArray();
        if (initial.Length == 0)
        {
            // A Hybrid pipeline starts in shared demand stages. Follow its real
            // Position-only path to the first candidate handoff; never backfill
            // or approve those shared demand stages for an individual candidate.
            var demandInitial = allStages.Where(stage => stage.CardScope == "Position" && stage.IsInitial).ToArray();
            if (demandInitial.Length == 1)
            {
                var allById = allStages.ToDictionary(stage => stage.Id);
                var seen = new HashSet<long>(); var entries = new HashSet<long>();
                void Handoff(long id)
                {
                    if (!allById.TryGetValue(id, out var stage) || !seen.Add(id)) return;
                    if (stage.CardScope == "Application") { entries.Add(id); return; }
                    foreach (var route in allRoutes.Where(route => route.FromStageId == id)) Handoff(route.ToStageId);
                }
                Handoff(demandInitial[0].Id);
                initial = stages.Where(stage => entries.Contains(stage.Id)).ToArray();
            }
        }
        if (initial.Length != 1) return ([], "Configure one initial candidate stage before completing imported history.");
        var byId = stages.ToDictionary(stage => stage.Id);
        var edges = allRoutes.Where(route => byId.ContainsKey(route.FromStageId) && byId.ContainsKey(route.ToStageId))
            .GroupBy(route => route.FromStageId).ToDictionary(group => group.Key, group => group.Select(route => route.ToStageId).Distinct().ToArray());
        var found = new List<List<RecruitmentPipelineStage>>();
        void Visit(long id, List<RecruitmentPipelineStage> path)
        {
            if (found.Count > 1 || path.Count >= 100 || path.Any(stage => stage.Id == id)) return;
            var next = new List<RecruitmentPipelineStage>(path) { byId[id] };
            if (id == offers[0].Id) { found.Add(next); return; }
            if (edges.TryGetValue(id, out var targets)) foreach (var target in targets) Visit(target, next);
        }
        Visit(initial[0].Id, []);
        return found.Count == 1 ? (found[0], "") : ([], found.Count == 0
            ? "No configured route reaches the Offer stage. Review this pipeline first."
            : "Multiple routes reach Offer. Review the candidate's real route before completing history.");
    }

    private static async Task WriteImportedJourneyAsync(MySqlConnection db, MySqlTransaction tx, RecruitmentImportedJourneyItem item,
        ImportedJourneyPlan plan, AuthUser user)
    {
        var source = plan.Source;
        var sourceTable = source.SourceType == "Roster" ? "recruitment_document_roster" : "recruitment_offers";
        await db.ExecuteScalarAsync<long>($"SELECT Id FROM {sourceTable} WHERE Id=@Id AND ClientId=@ClientId FOR UPDATE", new { Id = source.SourceId, ClientId = user.ClientId ?? source.ClientId }, tx);
        await db.ExecuteScalarAsync<long>("SELECT Id FROM recruitment_candidates WHERE Id=@Id FOR UPDATE", new { Id = source.CandidateId }, tx);
        await db.ExecuteScalarAsync<long>("SELECT Id FROM recruitment_open_positions WHERE Id=@Id FOR UPDATE", new { Id = plan.PositionId }, tx);
        var reason = $"Imported completion from released {source.SourceType} offer #{source.SourceId} ({source.OfferNumber}). Earlier stages are recorded as imported completion based on this offer; no interview, ATS score, signature or workflow approval is asserted. Recorded by user #{user.Id} now.";
        var applicationId = plan.Application?.Id ?? 0;
        // A candidate may have joined another application. Only a new roster-
        // linked application or this application's own exact link is preserved.
        var joinedEmployeeId = plan.Application is null ? source.EmployeeId : plan.Application.JoinedEmployeeId;
        var target = plan.Configuration.Path[^1];
        if (applicationId == 0)
        {
            var next = await db.ExecuteScalarAsync<long>("INSERT INTO recruitment_number_sequences(ClientId,SeriesCode,LastNumber) VALUES(@ClientId,'APP',0) ON DUPLICATE KEY UPDATE LastNumber=LastNumber;UPDATE recruitment_number_sequences SET LastNumber=LAST_INSERT_ID(LastNumber+1) WHERE ClientId=@ClientId AND SeriesCode='APP';SELECT LAST_INSERT_ID();", new { source.ClientId }, tx);
            var clientCode = await db.ExecuteScalarAsync<string>("SELECT COALESCE(NULLIF(Code,''),CONCAT('C',Id)) FROM clients WHERE Id=@Id", new { Id = source.ClientId }, tx);
            applicationId = await db.ExecuteScalarAsync<long>("""
INSERT INTO recruitment_candidate_applications(ApplicationCode,CandidateId,PositionId,ClientId,SourceType,SourceReferenceId,CurrentStatus,CurrentStage,JoinedEmployeeId,AppliedAt,LastStageChangedAt)
VALUES(@Code,@CandidateId,@PositionId,@ClientId,'ImportedOffer',@SourceId,@Status,@Stage,@EmployeeId,UTC_TIMESTAMP(),UTC_TIMESTAMP());SELECT LAST_INSERT_ID();
""", new { Code = $"APP-{clientCode}-{next:D6}", source.CandidateId, plan.PositionId, source.ClientId, source.SourceId,
                Stage = joinedEmployeeId.HasValue ? "Joined" : target.StageName, Status = joinedEmployeeId.HasValue ? "Joined" : "Offer released", EmployeeId = joinedEmployeeId }, tx);
            item.ApplicationId = applicationId;
        }
        else await db.ExecuteScalarAsync<long>("SELECT Id FROM recruitment_candidate_applications WHERE Id=@Id FOR UPDATE", new { Id = applicationId }, tx);
        var assignmentId = plan.Configuration.AssignmentId;
        if (assignmentId == 0)
        {
            assignmentId = await db.ExecuteScalarAsync<long?>("SELECT Id FROM recruitment_position_pipeline_assignments WHERE PositionId=@PositionId AND JobPostingId IS NULL AND PipelineVersionId=@VersionId AND IsActive=TRUE ORDER BY Id DESC LIMIT 1 FOR UPDATE", new { plan.PositionId, plan.Configuration.VersionId }, tx) ?? 0;
            if (assignmentId == 0) assignmentId = await db.ExecuteScalarAsync<long>("""
INSERT INTO recruitment_position_pipeline_assignments(PositionId,JobPostingId,PipelineVersionId,IsActive,AssignedByUserId)
VALUES(@PositionId,NULL,@VersionId,TRUE,@Actor);SELECT LAST_INSERT_ID();
""", new { plan.PositionId, plan.Configuration.VersionId, Actor = user.Id }, tx);
            plan.Configuration.AssignmentId = assignmentId;
        }
        var flowId = plan.Flow?.Id ?? await db.ExecuteScalarAsync<long>("""
INSERT INTO recruitment_application_pipeline_instances(ApplicationId,PipelineVersionId,PositionPipelineAssignmentId,Status,CompletedAtUtc)
VALUES(@ApplicationId,@VersionId,@AssignmentId,@Status,IF(@Joined,UTC_TIMESTAMP(),NULL));SELECT LAST_INSERT_ID();
""", new { ApplicationId = applicationId, plan.Configuration.VersionId, AssignmentId = assignmentId, Status = joinedEmployeeId.HasValue ? "Completed" : "Active", Joined = joinedEmployeeId.HasValue }, tx);
        foreach (var stage in plan.Configuration.Path.Take(plan.Configuration.Path.Count - 1))
        {
            if (plan.Visits.Any(visit => visit.PipelineStageId == stage.Id && visit.Status == "Completed")) continue;
            var active = plan.Visits.SingleOrDefault(visit => visit.PipelineStageId == stage.Id && visit.Status == "Active");
            long visitId;
            if (active is null)
                visitId = await db.ExecuteScalarAsync<long>("""
INSERT INTO recruitment_application_stage_instances(ApplicationPipelineInstanceId,ApplicationId,PipelineStageId,Status,OutcomeCode,EnteredAtUtc,ExitedAtUtc,EnteredByUserId,ExitedByUserId)
VALUES(@Flow,@ApplicationId,@Stage,'Completed',@Outcome,UTC_TIMESTAMP(),UTC_TIMESTAMP(),@Actor,@Actor);SELECT LAST_INSERT_ID();
""", new { Flow = flowId, ApplicationId = applicationId, Stage = stage.Id, Outcome = ImportedOfferOutcome, Actor = user.Id }, tx);
            else
            {
                visitId = active.Id;
                await db.ExecuteAsync("UPDATE recruitment_application_stage_instances SET Status='Completed',OutcomeCode=@Outcome,ExitedAtUtc=UTC_TIMESTAMP(),ExitedByUserId=@Actor,ActiveDurationSeconds=GREATEST(0,TIMESTAMPDIFF(SECOND,EnteredAtUtc,UTC_TIMESTAMP())-PausedDurationSeconds) WHERE Id=@Id", new { Id = visitId, Outcome = ImportedOfferOutcome, Actor = user.Id }, tx);
            }
            if (active is null) await AddStageEventAsync(db, tx, visitId, "Entered", "Imported completion", reason, user.Id);
            await AddStageEventAsync(db, tx, visitId, "ImportedCompletion", "Completed outside system before released offer", reason, user.Id);
            await db.ExecuteAsync("INSERT INTO recruitment_application_stage_history(ApplicationId,FromStage,ToStage,Reason,ChangedByUserId,ChangedAt) VALUES(@ApplicationId,'Imported offer',@Stage,@Reason,@Actor,UTC_TIMESTAMP())", new { ApplicationId = applicationId, Stage = stage.StageName, Reason = reason, Actor = user.Id }, tx);
        }
        var current = plan.Visits.FirstOrDefault(visit => visit.Id == plan.Flow?.CurrentStageInstanceId);
        var earlierIds = plan.Configuration.Path.Take(plan.Configuration.Path.Count - 1).Select(stage => stage.Id).ToHashSet();
        // Keep a later/joined current stage in place; backfill never rewinds it to Offer.
        if (plan.Flow is null || current is not null && earlierIds.Contains(current.PipelineStageId))
        {
            var targetVisit = plan.Visits.LastOrDefault(visit => visit.PipelineStageId == target.Id && visit.Status == (joinedEmployeeId.HasValue ? "Completed" : "Active"));
            var targetId = targetVisit?.Id ?? await db.ExecuteScalarAsync<long>("""
INSERT INTO recruitment_application_stage_instances(ApplicationPipelineInstanceId,ApplicationId,PipelineStageId,Status,OutcomeCode,EnteredAtUtc,EnteredByUserId,ExitedAtUtc,ExitedByUserId)
VALUES(@Flow,@ApplicationId,@Stage,@Status,@Outcome,UTC_TIMESTAMP(),@Actor,IF(@Joined,UTC_TIMESTAMP(),NULL),IF(@Joined,@Actor,NULL));SELECT LAST_INSERT_ID();
""", new { Flow = flowId, ApplicationId = applicationId, Stage = target.Id, Outcome = ImportedOfferOutcome, Actor = user.Id, Status = joinedEmployeeId.HasValue ? "Completed" : "Active", Joined = joinedEmployeeId.HasValue }, tx);
            if (targetVisit is null) await AddStageEventAsync(db, tx, targetId, "Entered", "Released offer imported", reason, user.Id);
            await db.ExecuteAsync("UPDATE recruitment_application_pipeline_instances SET CurrentStageInstanceId=@Stage WHERE Id=@Flow;UPDATE recruitment_candidate_applications SET PipelineInstanceId=@Flow,CurrentPipelineStageInstanceId=@Stage,CurrentStage=IF(CurrentStage='Joined',CurrentStage,@Name),LastStageChangedAt=UTC_TIMESTAMP(),UpdatedAt=UTC_TIMESTAMP() WHERE Id=@ApplicationId", new { Flow = flowId, Stage = targetId, Name = target.StageName, ApplicationId = applicationId }, tx);
            if (joinedEmployeeId.HasValue)
                await db.ExecuteAsync("UPDATE recruitment_application_pipeline_instances SET Status='Completed',CompletedAtUtc=COALESCE(CompletedAtUtc,UTC_TIMESTAMP()) WHERE Id=@Flow;UPDATE recruitment_candidate_applications SET JoinedEmployeeId=@EmployeeId,CurrentStage='Joined',CurrentStatus='Joined' WHERE Id=@ApplicationId", new { Flow = flowId, ApplicationId = applicationId, EmployeeId = joinedEmployeeId }, tx);
        }
        if (source.SourceType == "Roster")
            await db.ExecuteAsync("INSERT INTO recruitment_document_roster_audit(RosterId,ClientId,Action,NewValuesJson,ActorUserId) VALUES(@Id,@Client,'Imported journey completed',@Json,@Actor)", new { Id = source.SourceId, Client = source.ClientId, Json = JsonSerializer.Serialize(new { applicationId, positionId = plan.PositionId, outcome = ImportedOfferOutcome, reason }), Actor = user.Id }, tx);
    }

    private sealed class ImportedJourneySourceRow
    {
        public string SourceType { get; set; } = ""; public long SourceId { get; set; } public int ClientId { get; set; }
        public long CandidateId { get; set; } public string CandidateName { get; set; } = ""; public string CandidateCode { get; set; } = "";
        public string OfferNumber { get; set; } = ""; public string OfferStatus { get; set; } = ""; public long? ApplicationId { get; set; }
        public int? WorkLocationId { get; set; } public long? PositionId { get; set; } public string PositionTitle { get; set; } = "";
        public string SourceRevision { get; set; } = ""; public string ProfileStatus { get; set; } = ""; public string ConsentStatus { get; set; } = ""; public DateTime? RetentionUntil { get; set; }
        public int? CandidateEmployeeId { get; set; } public int? RosterEmployeeId { get; set; } public int? EmployeeId { get; set; }
    }
    private sealed class ImportedJourneyApplication
    {
        public long Id { get; set; } public long CandidateId { get; set; } public long PositionId { get; set; } public long? JobPostingId { get; set; }
        public string CurrentStage { get; set; } = ""; public string CurrentStatus { get; set; } = ""; public DateTime UpdatedAt { get; set; }
        public string SourceType { get; set; } = ""; public long? SourceReferenceId { get; set; } public string PositionTitle { get; set; } = ""; public int? WorkLocationId { get; set; } public string PositionStatus { get; set; } = "";
        public int? JoinedEmployeeId { get; set; }
    }
    private sealed class ImportedJourneyPosition { public long Id { get; set; } public string PositionTitle { get; set; } = ""; public int? WorkLocationId { get; set; } public string Status { get; set; } = ""; }
    private sealed class ImportedJourneyRosterPosition { public long RosterId { get; set; } public long PositionId { get; set; } public int? WorkLocationId { get; set; } public string TitleKey { get; set; } = ""; public string RosterTitle { get; set; } = ""; }
    private sealed class ImportedJourneyFlow { public long Id { get; set; } public long ApplicationId { get; set; } public long PipelineVersionId { get; set; } public long PositionPipelineAssignmentId { get; set; } public long? CurrentStageInstanceId { get; set; } public string Status { get; set; } = ""; }
    private sealed class ImportedJourneyVisit { public long Id { get; set; } public long ApplicationId { get; set; } public long PipelineStageId { get; set; } public string Status { get; set; } = ""; public string OutcomeCode { get; set; } = ""; public DateTime EnteredAtUtc { get; set; } public DateTime? ExitedAtUtc { get; set; } }
    private sealed class ImportedJourneyConfiguration { public long AssignmentId { get; set; } public long VersionId { get; set; } public List<RecruitmentPipelineStage> Path { get; set; } = []; public string Error { get; set; } = ""; }
    private sealed class ImportedJourneyPlan { public ImportedJourneySourceRow Source { get; set; } = new(); public ImportedJourneyApplication? Application { get; set; } public long PositionId { get; set; } public ImportedJourneyConfiguration Configuration { get; set; } = new(); public ImportedJourneyFlow? Flow { get; set; } public ImportedJourneyVisit[] Visits { get; set; } = []; }
    private static string ImportedJourneyHash(object value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(value)))).ToLowerInvariant();
    internal static int? ResolveImportedJourneyEmployee(IEnumerable<int?> links, IReadOnlySet<int> clientEmployeeIds)
    {
        var ids = links.Where(id => id > 0).Select(id => id!.Value).Distinct().ToArray();
        if (ids.Length > 1 || ids.Any(id => !clientEmployeeIds.Contains(id)))
            throw new InvalidOperationException("The offer/candidate employee links conflict or point outside this client. Review their existing Employee Master links first.");
        return ids.Length == 1 ? ids[0] : null;
    }
    internal static void DeduplicateImportedJourneyTargets(IEnumerable<(RecruitmentImportedJourneyItem Item, long PositionId)> targets)
    {
        var seen = new HashSet<(long CandidateId, long PositionId)>();
        foreach (var (item, positionId) in targets)
            if (!seen.Add((item.CandidateId, positionId)))
            {
                item.Status = "Review";
                item.Message = "Another offer row in this preview points to the same application. Complete its first listed offer row.";
            }
    }
    internal static string ImportedJourneyPreviewToken(IEnumerable<RecruitmentImportedJourneyItem> items, int clientId, int? locationId) =>
        ImportedJourneyHash(new { clientId, locationId, rows = items.OrderBy(item => item.SourceType).ThenBy(item => item.SourceId).Select(item => new { item.SourceType, item.SourceId, item.Revision }) });

    private static async Task<RecruitmentImportedJourneyPreview> ReadImportedJourneysAsync(MySqlConnection db, MySqlTransaction? tx,
        RecruitmentImportedJourneySelection request, AuthUser user)
    {
        var sources = (await db.QueryAsync<ImportedJourneySourceRow>("""
SELECT 'Offer' SourceType,o.Id SourceId,a.CandidateId,TRIM(CONCAT_WS(' ',c.FirstName,c.LastName)) CandidateName,c.CandidateCode,
o.OfferNumber,o.Status OfferStatus,o.ApplicationId,NULLIF(p.BranchId,0) WorkLocationId,a.PositionId,p.PositionTitle,
CONCAT(o.Status,':',o.OfferNumber,':',COALESCE(o.OfferLetterAttachmentPublicId,'')) SourceRevision,c.ProfileStatus,c.ConsentStatus,c.RetentionUntil,c.EmployeeId CandidateEmployeeId,a.JoinedEmployeeId RosterEmployeeId
FROM recruitment_offers o JOIN recruitment_candidate_applications a ON a.Id=o.ApplicationId AND a.ClientId=o.ClientId
JOIN recruitment_candidates c ON c.Id=a.CandidateId JOIN recruitment_open_positions p ON p.Id=a.PositionId AND p.ClientId=a.ClientId
WHERE o.ClientId=@ClientId AND o.Status IN ('Released','Pending Candidate','Accepted')
UNION ALL
SELECT 'Roster',r.Id,r.CandidateId,TRIM(CONCAT_WS(' ',c.FirstName,c.LastName)),c.CandidateCode,
releaseRow.OfferNumber,'Released',NULL,r.WorkLocationId,NULL,COALESCE(JSON_UNQUOTE(JSON_EXTRACT(r.ValuesJson,'$.positionTitle')),''),
CONCAT(releaseRow.Id,':',releaseRow.PdfHash,':',CAST(r.ValuesJson AS CHAR),':',COALESCE(r.WorkLocationId,0)),c.ProfileStatus,c.ConsentStatus,c.RetentionUntil,c.EmployeeId,r.EmployeeId
FROM recruitment_document_roster r JOIN recruitment_candidates c ON c.Id=r.CandidateId AND c.ClientId=r.ClientId
JOIN recruitment_document_roster_releases releaseRow ON releaseRow.Id=(SELECT MAX(saved.Id) FROM recruitment_document_roster_releases saved WHERE saved.RosterId=r.Id AND saved.ClientId=r.ClientId)
WHERE r.ClientId=@ClientId
ORDER BY SourceType,SourceId
""", new { request.ClientId }, tx)).ToList();
        sources = sources.Where(source => (!request.WorkLocationId.HasValue || source.WorkLocationId == request.WorkLocationId)).ToList();
        var visible = new List<ImportedJourneySourceRow>();
        foreach (var group in sources.GroupBy(source => source.WorkLocationId))
            if (await RecruitmentAccessScope.CanAccessWorkLocationIdAsync(db, user, request.ClientId, group.Key, tx)) visible.AddRange(group);
        if (visible.Count > 5000) throw new InvalidOperationException("Select one work location to preview at most 5,000 released offers.");
        if (visible.Count == 0) return new() { PreviewToken = ImportedJourneyPreviewToken([], request.ClientId, request.WorkLocationId) };
        var candidateIds = visible.Select(source => source.CandidateId).Distinct().ToArray();
        var apps = (await db.QueryAsync<ImportedJourneyApplication>("""
SELECT a.Id,a.CandidateId,a.PositionId,a.JobPostingId,a.CurrentStage,a.CurrentStatus,a.UpdatedAt,a.SourceType,a.SourceReferenceId,a.JoinedEmployeeId,
p.PositionTitle,NULLIF(p.BranchId,0) WorkLocationId,p.Status PositionStatus
FROM recruitment_candidate_applications a JOIN recruitment_open_positions p ON p.Id=a.PositionId AND p.ClientId=a.ClientId
WHERE a.ClientId=@ClientId AND a.CandidateId IN @CandidateIds AND a.ApplicationType='Application'
""", new { request.ClientId, CandidateIds = candidateIds }, tx)).ToList();
        var employeeIds = visible.SelectMany(source => new[] { source.CandidateEmployeeId, source.RosterEmployeeId })
            .Concat(apps.Select(app => app.JoinedEmployeeId)).Where(id => id > 0).Select(id => id!.Value).Distinct().ToArray();
        var ownEmployees = employeeIds.Length == 0 ? [] : (await db.QueryAsync<int>("SELECT Id FROM employees WHERE ClientId=@ClientId AND Id IN @Ids", new { request.ClientId, Ids = employeeIds }, tx)).ToHashSet();
        var positionMappings = await ReadImportedRosterPositionsAsync(db, tx, request.ClientId);
        var applicationIds = apps.Select(app => app.Id).Distinct().ToArray();
        var flows = applicationIds.Length == 0 ? new Dictionary<long, ImportedJourneyFlow>() : (await db.QueryAsync<ImportedJourneyFlow>(
            "SELECT * FROM recruitment_application_pipeline_instances WHERE ApplicationId IN @Ids", new { Ids = applicationIds }, tx)).ToDictionary(flow => flow.ApplicationId);
        var visits = applicationIds.Length == 0 ? Array.Empty<ImportedJourneyVisit>() : (await db.QueryAsync<ImportedJourneyVisit>(
            "SELECT Id,ApplicationId,PipelineStageId,Status,OutcomeCode,EnteredAtUtc,ExitedAtUtc FROM recruitment_application_stage_instances WHERE ApplicationId IN @Ids ORDER BY Id", new { Ids = applicationIds }, tx)).ToArray();
        var historyByApplication = visits.ToLookup(visit => visit.ApplicationId);
        var allowedApplications = await RecruitmentPipelineStageAccess.AllowedApplicationIdsAsync(db, applicationIds, user, tx);
        var pendingApprovals = applicationIds.Length == 0 ? new HashSet<long>() : (await db.QueryAsync<long>($"""
SELECT DISTINCT ApplicationId FROM recruitment_pipeline_transition_requests WHERE ApplicationId IN @Ids AND Status IN ('Requested','Pending Approval')
UNION SELECT DISTINCT ApplicationId FROM recruitment_stage_action_executions WHERE ApplicationId IN @Ids AND WorkflowInstanceId IS NOT NULL AND Status NOT IN ('Completed','Cancelled','Skipped')
UNION SELECT DISTINCT application.Id FROM recruitment_candidate_applications application
JOIN recruitment_process_documents document ON (document.ApplicationId=application.Id OR ({RecruitmentJobMom.CoversApplication("document", "application")} AND {RecruitmentJobMom.CurrentFor("document")}))
JOIN workflowinstances workflow ON workflow.Id=document.WorkflowInstanceId
WHERE application.Id IN @Ids AND workflow.Status NOT IN ('Approved','Completed','Cancelled','Rejected')
""", new { Ids = applicationIds }, tx)).ToHashSet();
        var mappedPositionIds = positionMappings.Select(mapping => mapping.PositionId).Distinct().ToArray();
        var mappedPositions = mappedPositionIds.Length == 0 ? new Dictionary<long, ImportedJourneyPosition>() : (await db.QueryAsync<ImportedJourneyPosition>(
            "SELECT Id,PositionTitle,NULLIF(BranchId,0) WorkLocationId,Status FROM recruitment_open_positions WHERE Id IN @Ids AND ClientId=@ClientId", new { Ids = mappedPositionIds, request.ClientId }, tx)).ToDictionary(position => position.Id);
        var plans = new Dictionary<(long PositionId, long? PostingId, long? VersionId), ImportedJourneyConfiguration?>();
        var result = new RecruitmentImportedJourneyPreview();
        foreach (var source in visible.OrderBy(source => source.SourceType).ThenBy(source => source.SourceId))
        {
            source.ClientId = request.ClientId;
            string employeeLinkError = "";
            try { source.EmployeeId = ResolveImportedJourneyEmployee([source.CandidateEmployeeId, source.RosterEmployeeId], ownEmployees); }
            catch (InvalidOperationException error) { employeeLinkError = error.Message; }
            var item = new RecruitmentImportedJourneyItem { SourceType = source.SourceType, SourceId = source.SourceId, CandidateId = source.CandidateId,
                CandidateName = source.CandidateName, CandidateCode = source.CandidateCode, OfferNumber = source.OfferNumber, PositionTitle = source.PositionTitle };
            result.Items.Add(item);
            var mapped = source.SourceType == "Roster" ? positionMappings.Where(mapping => mapping.RosterId == source.SourceId
                && mapping.WorkLocationId == source.WorkLocationId).Select(mapping => mapping.PositionId).Distinct().ToArray() : [];
            var candidates = apps.Where(app => app.CandidateId == source.CandidateId && (source.ApplicationId.HasValue ? app.Id == source.ApplicationId
                : mapped.Length == 1 ? app.PositionId == mapped[0] : app.SourceType == "ImportedOffer" && app.SourceReferenceId == source.SourceId)).ToArray();
            ImportedJourneyApplication? application = candidates.Length == 1 ? candidates[0] : null;
            ImportedJourneyPosition? position = null;
            if (application is null && source.SourceType == "Roster" && mapped.Length == 1 && candidates.Length == 0)
                position = mappedPositions.GetValueOrDefault(mapped[0]);
            if (employeeLinkError.Length > 0)
                item.Message = employeeLinkError;
            else if (source.ProfileStatus is "Archived" || source.ConsentStatus == "Revoked" || source.RetentionUntil < DateTime.UtcNow)
                item.Message = "Review the candidate's archived profile, consent or retention before restoring journey links.";
            else if (candidates.Length > 1 || source.SourceType == "Roster" && mapped.Length > 1)
                item.Message = "More than one real job/application is linked. Resolve the job mapping before completing its journey.";
            else if (application is null && position is null)
                item.Message = "No unambiguous existing job/application link. Link this employee-list JD to its real hiring request and open position first.";
            else if ((application?.WorkLocationId ?? position?.WorkLocationId) != source.WorkLocationId)
                item.Message = "Offer and linked job work locations differ. Review the mapping first.";
            else if (application is not null && !allowedApplications.Contains(application.Id))
                item.Message = "This candidate application is outside your assigned pipeline stages.";
            else if (application?.JoinedEmployeeId is > 0 && (!ownEmployees.Contains(application.JoinedEmployeeId.Value)
                || source.EmployeeId.HasValue && source.EmployeeId != application.JoinedEmployeeId))
                item.Message = "This application's joined employee link conflicts with the offer's existing employee link. Review it first.";
            else if (application?.CurrentStage is "Rejected" or "Withdrawn" || application?.CurrentStatus is "Rejected" or "Withdrawn")
                item.Message = "A rejected or withdrawn application must be reviewed through its normal pipeline.";
            else if (application is null && position?.Status is "Closed" or "Cancelled" or "Filled")
                item.Message = "The linked job is closed, cancelled or filled; review it before adding an imported application.";
            else
            {
                var flow = application is null ? null : flows.GetValueOrDefault(application.Id);
                var positionId = application?.PositionId ?? position!.Id;
                var key = (positionId, application?.JobPostingId, flow?.PipelineVersionId);
                if (!plans.TryGetValue(key, out var config))
                {
                    config = await ReadImportedJourneyConfigurationAsync(db, tx, request.ClientId, positionId, application?.JobPostingId, flow, user);
                    plans[key] = config;
                }
                var history = application is null ? [] : historyByApplication[application.Id].ToArray();
                item.ApplicationId = application?.Id; item.PositionTitle = application?.PositionTitle ?? position!.PositionTitle;
                if (config is null) item.Message = "Assign one published candidate pipeline with a clear route to Offer to this job first.";
                else if (config.Error.Length > 0) item.Message = config.Error;
                else if (history.Any(visit => visit.Status == "Paused") || flow?.Status is "Paused" or "Cancelled")
                    item.Message = "Resume or review the existing paused/cancelled pipeline before completing imported stages.";
                else if (history.Count(visit => visit.Status == "Active") > 1 || flow is { Status: "Active" }
                    && !history.Any(visit => visit.Id == flow.CurrentStageInstanceId))
                    item.Message = "The existing active pipeline visits are inconsistent. Review its current stage before completing imported history.";
                else if (application is not null && pendingApprovals.Contains(application.Id))
                    item.Message = "An existing approval workflow is pending. Resolve it before completing imported history.";
                else
                {
                    var missing = config.Path.Take(config.Path.Count - 1).Where(stage => !history.Any(visit => visit.PipelineStageId == stage.Id && visit.Status == "Completed")).ToArray();
                    item.MissingStages = missing.Select(stage => new RecruitmentImportedJourneyStage { Id = stage.Id, Name = stage.StageName }).ToList();
                    item.Status = missing.Length == 0 && flow is not null ? "Already completed" : "Ready";
                    item.Message = item.Status == "Ready" ? "Record missing stages as imported completion. No interview, score, signature or approval evidence is generated."
                        : "The earlier configured stages already have completed history.";
                    item.Plan = new ImportedJourneyPlan { Source = source, Application = application, PositionId = positionId, Configuration = config, Flow = flow, Visits = history };
                    item.Revision = ImportedJourneyHash(new { source.SourceRevision, source.ProfileStatus, source.ConsentStatus, source.RetentionUntil,
                        source.CandidateEmployeeId, source.RosterEmployeeId, source.EmployeeId, positionId, position,
                        application, config.AssignmentId, config.VersionId, stages = config.Path.Select(stage => new { stage.Id, stage.StageName }), flow, history });
                }
            }
            if (item.Revision.Length == 0) item.Revision = ImportedJourneyHash(new { source.SourceRevision, item.Message, item.ApplicationId, mapped, candidates });
        }
        // Never repair the same application twice through duplicate roster/native source aliases in one preview.
        DeduplicateImportedJourneyTargets(result.Items.Where(item => item.Status == "Ready" && item.Plan is ImportedJourneyPlan)
            .Select(item => (item, ((ImportedJourneyPlan)item.Plan!).PositionId)));
        result.PreviewToken = ImportedJourneyPreviewToken(result.Items, request.ClientId, request.WorkLocationId);
        return result;
    }
}
