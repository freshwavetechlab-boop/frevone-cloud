using System.Globalization;
using System.Text;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentRepository
{
    private const string RosterSetupSource = "Bulk offer setup";
    private static readonly string[] RosterSetupTables = ["clients", "worklocations", "recruitment_candidates",
        "recruitment_document_roster", "recruitment_document_roster_audit", "recruitment_simple_job_descriptions",
        "recruitment_document_roster_jds", "recruitment_work_orders", "recruitment_work_order_lines",
        "recruitment_requisitions", "recruitment_open_positions", "recruitment_job_description_versions",
        "recruitment_pipeline_definitions", "recruitment_pipeline_versions", "recruitment_pipeline_stages",
        "recruitment_pipeline_transitions", "recruitment_position_pipeline_assignments", "recruitment_candidate_applications", "recruitment_audit"];

    private static bool CanPrepareRosterSetup(AuthUser user) => RecruitmentPermissions.CanCreateRequisitions(user)
        && RecruitmentPermissions.Has(user, "recruitment.manage");

    private static void RequireRosterSetupAccess(int clientId, AuthUser user, bool write = false)
    {
        Access(user, clientId);
        if (clientId <= 0 || write && !CanPrepareRosterSetup(user)) throw new UnauthorizedAccessException("Recruitment management and hiring-request creation access are required for hiring setup.");
    }

    private static string SetupValue(IReadOnlyDictionary<string, string> values, params string[] keys) => keys
        .Select(key => values.FirstOrDefault(pair => pair.Key.Equals(key, StringComparison.OrdinalIgnoreCase)).Value ?? "")
        .FirstOrDefault(value => !string.IsNullOrWhiteSpace(value))?.Trim() ?? "";

    internal static string RosterSetupGroupKey(int clientId, string role, string project, string location) => Hash(JsonSerializer.Serialize(new
    { clientId, role = ImportLocationKey(role), project = ImportLocationKey(project), location = ImportLocationKey(location) }, Json));

    internal static string RosterSetupReference(int clientId, string workOrderNumber, string role, string project, int? locationId) => "bulk-offer-setup:" + Hash(JsonSerializer.Serialize(new
    { clientId, workOrder = ImportLocationKey(workOrderNumber), role = ImportLocationKey(role), project = ImportLocationKey(project), locationId }, Json));

    internal static int RosterSetupOpenings(int? requested, int candidateCount)
    {
        var openings = requested ?? candidateCount;
        if (openings <= 0 || openings > 1000000)
            throw new InvalidOperationException("Openings must be between 1 and 1,000,000.");
        return openings;
    }

    // Legacy display columns are short; full project identity stays in source metadata and the durable reference.
    internal static string RosterSetupProjectDisplay(string project) => string.Concat(project.Trim().EnumerateRunes().Take(160).Select(rune => rune.ToString()));

    internal static bool RosterSetupProjectMatches(string savedDisplay, string? sourceJson, string fullProject)
    {
        if (ImportLocationKey(savedDisplay) != ImportLocationKey(RosterSetupProjectDisplay(fullProject))) return false;
        if (fullProject.Trim().EnumerateRunes().Count() <= 160) return true;
        try
        {
            using var document = JsonDocument.Parse(sourceJson ?? "{}");
            return document.RootElement.ValueKind == JsonValueKind.Object
                && document.RootElement.TryGetProperty("project", out var project) && project.ValueKind == JsonValueKind.String
                && ImportLocationKey(project.GetString() ?? "") == ImportLocationKey(fullProject);
        }
        catch (JsonException) { return false; }
    }

    private static string SetupText(string? text, int maximum, string label)
    {
        var result = (text ?? "").Trim();
        if (result.EnumerateRunes().Count() > maximum || result.Any(character => char.IsControl(character) && character is not ('\r' or '\n' or '\t')))
            throw new InvalidOperationException($"{label} must be {maximum} characters or fewer without control characters.");
        return result;
    }

    private static void ValidateRosterSetupSelection(IReadOnlyCollection<long>? ids, bool required = true)
    {
        if (ids is null || required && ids.Count == 0 || ids.Count > 5000 || ids.Any(id => id <= 0) || ids.Distinct().Count() != ids.Count)
            throw new InvalidOperationException("Select up to 5,000 distinct saved employee-list rows.");
    }

    private static async Task<HashSet<string>> ReadRosterSetupTablesAsync(MySqlConnection db, MySqlTransaction? tx = null) =>
        (await db.QueryAsync<string>("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN @Names",
            new { Names = RosterSetupTables }, tx)).ToHashSet(StringComparer.OrdinalIgnoreCase);

    private static async Task RequireRosterSetupTablesAsync(MySqlConnection db, MySqlTransaction? tx = null)
    {
        var found = await ReadRosterSetupTablesAsync(db, tx);
        if (RosterSetupTables.Any(name => !found.Contains(name)))
            throw new InvalidOperationException("Existing recruitment setup is not initialized. The imported employee list is safe; initialize the existing recruitment schema and retry setup. No new setup table is required.");
    }

    private static async Task<List<SetupRosterRow>> ReadRosterSetupRowsAsync(MySqlConnection db, int clientId, IReadOnlyCollection<long> ids, AuthUser user, MySqlTransaction? tx = null)
    {
        if (ids.Count == 0) return [];
        var rows = (await db.QueryAsync<SetupRosterRow>("""
SELECT r.Id,r.CandidateId,r.SourceRow,r.WorkLocationId,COALESCE(location.Name,'') WorkLocation,
CAST(r.ValuesJson AS CHAR) ValuesJson,c.ProfileStatus,c.ConsentStatus,c.RetentionUntil
FROM recruitment_document_roster r JOIN recruitment_candidates c ON c.Id=r.CandidateId AND c.ClientId=r.ClientId
LEFT JOIN worklocations location ON location.Id=r.WorkLocationId AND location.ClientId=r.ClientId
WHERE r.ClientId=@ClientId AND r.Id IN @Ids ORDER BY r.Id
""" + (tx is null ? "" : " FOR UPDATE"), new { ClientId = clientId, Ids = ids }, tx)).ToList();
        var locations = await RecruitmentAccessScope.WorkLocationsAsync(db, user, clientId, tx);
        if (rows.Count != ids.Count || rows.Any(row => !CanSeeLocation(user, row.WorkLocationId, locations)))
            throw new UnauthorizedAccessException("A selected employee-list row is unavailable or outside your permitted work locations.");
        return rows;
    }

    private static List<RecruitmentRosterSetupGroup> BuildRosterSetupGroups(int clientId, IEnumerable<SetupRosterRow> rows)
    {
        var source = rows.Select(row =>
        {
            var values = ReadValues(row.ValuesJson);
            var role = SetupValue(values, "positionTitle", "designation");
            var project = SetupValue(values, "projectName", "project");
            var location = row.WorkLocation.Length > 0 ? row.WorkLocation : SetupValue(values, "workLocation", "jobLocation", "instituteName");
            return (Row: row, Role: role, Project: project, Location: location, Key: RosterSetupGroupKey(clientId, role, project, location));
        });
        return source.GroupBy(item => item.Key).Select(group =>
        {
            var first = group.First();
            var candidates = group.Where(item => item.Row.CandidateId > 0).Select(item => item.Row.CandidateId).Distinct().Count();
            var result = new RecruitmentRosterSetupGroup
            {
                Key = group.Key, RoleTitle = first.Role, SuggestedJdName = first.Role, Project = first.Project,
                WorkLocationId = first.Row.WorkLocationId, WorkLocation = first.Location,
                CandidateCount = candidates > 0 ? candidates : group.Count(),
                SourceRows = group.Select(item => item.Row.SourceRow).Distinct().Order().ToList(),
                RosterIds = group.Where(item => item.Row.Id > 0).Select(item => item.Row.Id).Order().ToList()
            };
            result.Openings = result.CandidateCount;
            if (first.Role.Length == 0) { result.Status = "Review"; result.Message = "Add the role/designation before preparing its hiring records."; }
            else if (group.Select(item => item.Row.WorkLocationId).Distinct().Count() > 1)
            { result.Status = "Review"; result.Message = "Different work-location IDs share this name. Review their location mapping before setup."; }
            return result;
        }).OrderBy(group => group.RoleTitle).ThenBy(group => group.Project).ThenBy(group => group.WorkLocation).ToList();
    }

    public async Task<RecruitmentRosterSetupOptions> RosterSetupOptionsAsync(RecruitmentRosterSetupOptionsRequest request, AuthUser user)
    {
        RequireRosterSetupAccess(request.ClientId, user);
        ValidateRosterSetupSelection(request.RosterIds, required: false);
        if (request.Rows is null || request.Rows.Count > 5000 || request.Rows.Any(row => row is null || row.Values is null || row.SourceRow <= 0))
            throw new InvalidOperationException("Provide up to 5,000 valid source rows for suggestions.");
        await using var db = Db(); await db.OpenAsync();
        var tables = await ReadRosterSetupTablesAsync(db);
        var clientName = await db.ExecuteScalarAsync<string>("SELECT Name FROM clients WHERE Id=@Id AND IsActive=TRUE", new { Id = request.ClientId });
        if (string.IsNullOrWhiteSpace(clientName)) throw new InvalidOperationException("Select an active client.");
        var locations = await RecruitmentAccessScope.WorkLocationsAsync(db, user, request.ClientId);
        var rows = request.RosterIds.Count > 0 ? await ReadRosterSetupRowsAsync(db, request.ClientId, request.RosterIds, user) : request.Rows.Select(row =>
        {
            var label = SetupValue(row.Values, "workLocation", "jobLocation", "instituteName");
            var matches = locations.Where(location => ImportLocationKey(location.Name) == ImportLocationKey(label)).ToArray();
            return new SetupRosterRow { SourceRow = row.SourceRow, WorkLocationId = matches.Length == 1 ? matches[0].Id : null,
                WorkLocation = matches.Length == 1 ? matches[0].Name : label, ValuesJson = SerializeValues(row.Values) };
        }).ToList();
        var result = new RecruitmentRosterSetupOptions { ClientName = clientName, CanCreateHiring = CanPrepareRosterSetup(user), CanConfigurePipelines = RecruitmentPermissions.CanConfigure(user), Groups = BuildRosterSetupGroups(request.ClientId, rows) };
        if (tables.Contains("recruitment_pipeline_definitions") && tables.Contains("recruitment_pipeline_versions"))
            result.Pipelines = (await db.QueryAsync<RecruitmentRosterSetupPipeline>("""
SELECT definition.Id,definition.PipelineName Name,version.Id VersionId,definition.ClientId,client.Name ClientName,version.ScopeType
FROM recruitment_pipeline_definitions definition JOIN clients client ON client.Id=definition.ClientId AND client.IsActive=TRUE
JOIN recruitment_pipeline_versions version ON version.Id=definition.CurrentPublishedVersionId AND version.Status='Published'
WHERE definition.IsActive=TRUE AND version.ScopeType IN ('Application','Hybrid') ORDER BY client.Name,definition.PipelineName
""")).Where(pipeline => SelectedClientAccess.Allows(user, pipeline.ClientId) && (!user.ClientId.HasValue || user.ClientId == pipeline.ClientId)).ToList();
        if (tables.Contains("recruitment_work_orders"))
        {
            var workOrders = await db.QueryAsync<SetupWorkOrder>("SELECT Id,WorkOrderNumber,Subject Name,Status FROM recruitment_work_orders WHERE ClientId=@ClientId AND Status NOT IN ('Cancelled','Closed') ORDER BY Id DESC", new { ClientId = request.ClientId });
            if (RecruitmentAccessScope.IsRestricted(user) && tables.Contains("recruitment_requisitions"))
            {
                var visibleIds = (await db.QueryAsync<long>("SELECT DISTINCT WorkOrderId FROM recruitment_requisitions WHERE ClientId=@ClientId AND BranchId IN @Ids AND WorkOrderId IS NOT NULL", new { ClientId = request.ClientId, Ids = locations.Select(location => location.Id).DefaultIfEmpty(-1).ToArray() })).ToHashSet();
                workOrders = workOrders.Where(order => visibleIds.Contains(order.Id));
            }
            else if (RecruitmentAccessScope.IsRestricted(user)) workOrders = [];
            result.WorkOrders = workOrders.Select(order => new RecruitmentRosterSetupWorkOrder(order.Id, $"{order.WorkOrderNumber} · {order.Name}")).ToList();
        }
        if (tables.Contains("recruitment_job_description_versions") && tables.Contains("recruitment_requisitions") && tables.Contains("recruitment_open_positions"))
            await AddRosterSetupJdOptionsAsync(db, request.ClientId, result.Groups, user, locations);
        if (RosterSetupTables.Any(name => !tables.Contains(name))) result.Warnings.Add("Some existing recruitment setup tables are unavailable. Employee import can finish; hiring setup can be retried after existing schema initialization.");
        result.Warnings.Add("Source file and upload batch names are provenance only. They are never treated as a client's legal work-order number.");
        return result;
    }

    private static async Task AddRosterSetupJdOptionsAsync(MySqlConnection db, int clientId, List<RecruitmentRosterSetupGroup> groups, AuthUser user, List<WorkLocation> locations, MySqlTransaction? tx = null)
    {
        if (!RecruitmentPermissions.CanViewJobDescriptions(user)) return;
        var descriptions = (await db.QueryAsync<SetupNativeJd>("""
SELECT jd.Id,jd.Title,jd.Status,jd.Summary Description,jd.RequisitionId,NULLIF(request.BranchId,0) WorkLocationId,
request.Project,request.WorkOrderId,position.Id PositionId,position.PositionTitle,COALESCE(position.Status,'') PositionStatus
FROM recruitment_job_description_versions jd JOIN recruitment_requisitions request ON request.Id=jd.RequisitionId AND request.ClientId=jd.ClientId
LEFT JOIN recruitment_open_positions position ON position.RequisitionId=request.Id AND position.ClientId=request.ClientId
WHERE jd.ClientId=@ClientId AND jd.Status IN ('Draft','Sent Back','Approved') ORDER BY jd.VersionNumber DESC,jd.Id DESC
""", new { ClientId = clientId }, tx)).Where(jd => CanSeeLocation(user, jd.WorkLocationId, locations)).ToArray();
        foreach (var group in groups)
            group.ExistingJds = descriptions.Where(jd => ImportLocationKey(jd.PositionTitle.Length > 0 ? jd.PositionTitle : jd.Title) == ImportLocationKey(group.RoleTitle))
                .Select(jd => new RecruitmentRosterSetupJd(jd.Id, jd.Title, jd.Status, jd.WorkLocationId, jd.Description, jd.Project, jd.WorkOrderId)).ToList();
    }

    public async Task<RecruitmentRosterSetupPreview> PreviewRosterSetupAsync(RecruitmentRosterSetupRequest request, AuthUser user)
    {
        RequireRosterSetupAccess(request.ClientId, user, write: true); ValidateRosterSetupRequest(request);
        await using var db = Db(); await db.OpenAsync(); await RequireRosterSetupTablesAsync(db);
        return (await ReadRosterSetupPlanAsync(db, null, request, user)).Preview;
    }

    private static void ValidateRosterSetupRequest(RecruitmentRosterSetupRequest request)
    {
        ValidateRosterSetupSelection(request.RosterIds);
        if (request.Groups is null || request.Groups.Count > 5000 || request.Groups.Any(group => group is null || string.IsNullOrWhiteSpace(group.Key))
            || request.Groups.Select(group => group.Key).Distinct().Count() != request.Groups.Count || request.WorkOrderId is <= 0 || request.PipelineVersionId is <= 0)
            throw new InvalidOperationException("Choose valid, distinct hiring groups, work order and pipeline.");
        SetupText(request.WorkOrderName, 300, "Hiring intake name"); SetupText(request.WorkOrderNumber, 120, "Work-order number");
        foreach (var choice in request.Groups)
        {
            SetupText(choice.Title, 180, "JD title"); SetupText(choice.Description, 16000, "JD description");
            if (choice.Mode is not ("Historical" or "Active") || choice.ExistingJdId is <= 0 || choice.Mode == "Historical" && choice.Publish)
                throw new InvalidOperationException("Choose Historical or Active hiring; historical imports cannot publish a job.");
        }
    }

    private async Task<SetupPlan> ReadRosterSetupPlanAsync(MySqlConnection db, MySqlTransaction? tx, RecruitmentRosterSetupRequest request, AuthUser user)
    {
        var clientName = await db.ExecuteScalarAsync<string>("SELECT Name FROM clients WHERE Id=@Id AND IsActive=TRUE", new { Id = request.ClientId }, tx);
        if (string.IsNullOrWhiteSpace(clientName)) throw new InvalidOperationException("Select an active client.");
        var rows = await ReadRosterSetupRowsAsync(db, request.ClientId, request.RosterIds, user, tx);
        var groups = BuildRosterSetupGroups(request.ClientId, rows);
        var locations = await RecruitmentAccessScope.WorkLocationsAsync(db, user, request.ClientId, tx);
        await AddRosterSetupJdOptionsAsync(db, request.ClientId, groups, user, locations, tx);
        var name = SetupText(request.WorkOrderName, 300, "Hiring intake name"); if (name.Length == 0) name = clientName + " · Imported hiring";
        var number = SetupText(request.WorkOrderNumber, 120, "Work-order number"); var internalOrder = !request.WorkOrderId.HasValue && number.Length == 0;
        if (internalOrder) number = $"INT-IMPORT-{request.ClientId}-{Hash(ImportLocationKey(name))[..16]}";
        var workOrder = request.WorkOrderId.HasValue
            ? await db.QuerySingleOrDefaultAsync<SetupWorkOrder>("SELECT Id,WorkOrderNumber,Subject Name,Status FROM recruitment_work_orders WHERE Id=@Id AND ClientId=@ClientId" + (tx is null ? "" : " FOR UPDATE"), new { Id = request.WorkOrderId.Value, request.ClientId }, tx)
            : await db.QuerySingleOrDefaultAsync<SetupWorkOrder>("SELECT Id,WorkOrderNumber,Subject Name,Status FROM recruitment_work_orders WHERE WorkOrderNumber=@Number AND ClientId=@ClientId" + (tx is null ? "" : " FOR UPDATE"), new { Number = number, request.ClientId }, tx);
        if (request.WorkOrderId.HasValue && workOrder is null) throw new UnauthorizedAccessException("The work order is outside this client.");
        if (workOrder?.Status is "Cancelled" or "Closed") throw new InvalidOperationException("Choose an open work order for this hiring setup.");
        if (workOrder is not null) { number = workOrder.WorkOrderNumber; name = workOrder.Name; internalOrder = number.StartsWith("INT-IMPORT-", StringComparison.Ordinal); }
        var plan = new SetupPlan { Rows = rows, WorkOrder = workOrder, WorkOrderNumber = number, WorkOrderName = name,
            Preview = new() { WorkOrderName = name, InternalWorkOrder = internalOrder, Groups = groups } };
        var pipeline = request.PipelineVersionId.HasValue ? await db.QuerySingleOrDefaultAsync<SetupPipeline>("""
SELECT version.Id,version.ScopeType,version.Status,definition.Id DefinitionId,definition.CurrentPublishedVersionId
FROM recruitment_pipeline_versions version JOIN recruitment_pipeline_definitions definition ON definition.Id=version.PipelineDefinitionId
WHERE version.Id=@Id AND definition.ClientId=@ClientId AND definition.IsActive=TRUE
""" + (tx is null ? "" : " FOR UPDATE"), new { Id = request.PipelineVersionId.Value, request.ClientId }, tx) : null;
        if (pipeline is not null && pipeline.Status == "Published" && pipeline.CurrentPublishedVersionId == pipeline.Id && pipeline.ScopeType is "Application" or "Hybrid")
        {
            var stages = (await db.QueryAsync<RecruitmentPipelineStage>("SELECT * FROM recruitment_pipeline_stages WHERE PipelineVersionId=@Id AND IsActive=TRUE ORDER BY DisplayOrder,Id" + (tx is null ? "" : " FOR UPDATE"), new { pipeline.Id }, tx)).ToArray();
            var transitions = (await db.QueryAsync<RecruitmentPipelineTransition>("SELECT * FROM recruitment_pipeline_transitions WHERE PipelineVersionId=@Id AND IsActive=TRUE" + (tx is null ? "" : " FOR UPDATE"), new { pipeline.Id }, tx)).ToArray();
            var (_, error) = RecruitmentPipelineRepository.ImportedJourneyPath(stages, transitions);
            if (error.Length > 0) plan.PipelineError = error;
            else
            {
                var permitted = await RecruitmentPipelineStageAccess.AllowedStageIdsAsync(db, stages.Select(stage => stage.Id), user, tx);
                if (stages.Any(stage => !permitted.Contains(stage.Id))) plan.PipelineError = "A pipeline stage is outside your permitted configuration scope.";
                else { plan.Pipeline = pipeline; plan.PipelineEvidence = new { pipeline, stages, transitions }; }
            }
        }
        else if (request.PipelineVersionId.HasValue) plan.PipelineError = "Choose a published candidate hiring pipeline belonging to this client.";
        else plan.Preview.Warnings.Add("No ready pipeline was selected. Hiring records and candidate applications can be prepared now; pipeline assignment and earlier-stage completion remain pending.");
        var links = (await db.QueryAsync<SetupSavedLink>("""
SELECT link.RosterId,link.SimpleJdId,link.ExistingJobDescriptionId,jd.RequisitionId,position.Id PositionId,
position.PositionTitle,NULLIF(position.BranchId,0) WorkLocationId,position.Project,position.Status PositionStatus,request.WorkOrderId,CAST(request.SourceParsedJson AS CHAR) SourceParsedJson
FROM recruitment_document_roster_jds link
LEFT JOIN recruitment_job_description_versions jd ON jd.Id=link.ExistingJobDescriptionId AND jd.ClientId=link.ClientId
LEFT JOIN recruitment_requisitions request ON request.Id=jd.RequisitionId AND request.ClientId=link.ClientId
LEFT JOIN recruitment_open_positions position ON position.RequisitionId=request.Id AND position.ClientId=link.ClientId
WHERE link.ClientId=@ClientId AND link.RosterId IN @Ids
""" + (tx is null ? "" : " FOR UPDATE"), new { request.ClientId, Ids = request.RosterIds }, tx)).ToArray();
        var usedChoices = new HashSet<RecruitmentRosterSetupChoice>();
        foreach (var group in groups)
        {
            var choice = request.Groups.FirstOrDefault(candidate => candidate.Key == group.Key)
                ?? request.Groups.FirstOrDefault(candidate => candidate.SourceRows is { Count: > 0 } && candidate.SourceRows.Order().SequenceEqual(group.SourceRows));
            choice ??= new() { Key = group.Key };
            group.SuggestedJdName = string.IsNullOrWhiteSpace(choice.Title) ? group.RoleTitle : choice.Title.Trim();
            if (request.Groups.Contains(choice)) usedChoices.Add(choice);
            var reference = RosterSetupReference(request.ClientId, number, group.RoleTitle, group.Project, group.WorkLocationId);
            var groupPlan = new SetupGroupPlan { Group = group, Choice = choice, Reference = reference,
                Rows = rows.Where(row => group.RosterIds.Contains(row.Id)).ToList() };
            plan.Groups.Add(groupPlan);
            if (group.Status == "Review") continue;
            try
            {
                RecruitmentSimpleJobDescription.Generate(group.RoleTitle); SetupText(group.Project, 16000, "Project");
                group.Openings = RosterSetupOpenings(choice.Openings, group.CandidateCount);
                if (plan.PipelineError.Length > 0) throw new InvalidOperationException(plan.PipelineError);
                if (groupPlan.Rows.Any(row => row.ProfileStatus == "Archived" || row.ConsentStatus == "Revoked" || row.RetentionUntil < DateTime.UtcNow))
                    throw new InvalidOperationException("Review the archived profile, revoked consent or expired retention before linking these candidates.");
                var nativeLinks = links.Where(link => group.RosterIds.Contains(link.RosterId) && link.ExistingJobDescriptionId.HasValue).ToArray();
                if (nativeLinks.Any(link => !link.PositionId.HasValue)) throw new InvalidOperationException("A saved JD link has no corresponding job. Review that existing link before setup.");
                var saved = (await db.QueryAsync<SetupSavedRequest>("""
SELECT request.Id,request.SourceReference,request.SourceParsedJson,request.WorkOrderId,request.WorkOrderLineNumber,request.Project,
request.NumberOfOpenings Openings,
NULLIF(request.BranchId,0) WorkLocationId,position.Id PositionId,position.PositionTitle,position.Status PositionStatus,
(SELECT jd.Id FROM recruitment_job_description_versions jd WHERE jd.RequisitionId=request.Id AND jd.ClientId=request.ClientId ORDER BY jd.VersionNumber DESC,jd.Id DESC LIMIT 1) JobDescriptionId
FROM recruitment_requisitions request LEFT JOIN recruitment_open_positions position ON position.RequisitionId=request.Id AND position.ClientId=request.ClientId
WHERE request.ClientId=@ClientId AND request.SourceType=@Source AND request.SourceReference=@Reference
""" + (tx is null ? "" : " FOR UPDATE"), new { request.ClientId, Source = RosterSetupSource, Reference = reference }, tx)).ToArray();
                if (saved.Length > 1) throw new InvalidOperationException("More than one saved hiring request matches this group. Review the existing mappings.");
                groupPlan.Saved = saved.SingleOrDefault();
                var mappedPositionIds = nativeLinks.Select(link => link.PositionId!.Value).Distinct().ToArray();
                if (mappedPositionIds.Length > 1 || groupPlan.Saved?.PositionId is { } savedPosition && mappedPositionIds.Any(id => id != savedPosition))
                    throw new InvalidOperationException("Selected rows already point to different jobs. Existing application history was retained; review their grouping first.");
                if (groupPlan.Saved is null && nativeLinks.FirstOrDefault() is { } existingLink)
                {
                    if (existingLink.WorkLocationId != group.WorkLocationId || !RosterSetupProjectMatches(existingLink.Project, existingLink.SourceParsedJson, group.Project)
                        || ImportLocationKey(existingLink.PositionTitle) != ImportLocationKey(group.RoleTitle)
                        || workOrder is null || existingLink.WorkOrderId != workOrder.Id)
                        throw new InvalidOperationException("This row already has a hiring link under another work order/project/location. Select that existing work order or review its mapping.");
                    groupPlan.Saved = new() { Id = existingLink.RequisitionId!.Value, PositionId = existingLink.PositionId, JobDescriptionId = existingLink.ExistingJobDescriptionId,
                        WorkOrderId = existingLink.WorkOrderId, WorkLocationId = existingLink.WorkLocationId, Project = existingLink.Project, SourceParsedJson = existingLink.SourceParsedJson,
                        PositionTitle = existingLink.PositionTitle, PositionStatus = existingLink.PositionStatus };
                }
                if (choice.ExistingJdId.HasValue && !group.ExistingJds.Any(jd => jd.Id == choice.ExistingJdId))
                    throw new InvalidOperationException("The selected role JD is unavailable or outside your permitted work locations.");
                if (choice.ExistingJdId.HasValue)
                {
                    if (tx is not null) await db.ExecuteScalarAsync<long>("SELECT Id FROM recruitment_job_description_versions WHERE Id=@Id AND ClientId=@ClientId FOR UPDATE", new { Id = choice.ExistingJdId.Value, request.ClientId }, tx);
                    groupPlan.SourceJd = await LoadSimpleJdAsync(db, request.ClientId, choice.ExistingJdId.Value, "Existing", tx)
                        ?? throw new InvalidOperationException("The selected role JD is no longer available.");
                    groupPlan.SourceCriteria = await ReadRosterSetupJdCriteriaAsync(db, tx, choice.ExistingJdId.Value);
                    if (groupPlan.Saved is null && workOrder is not null)
                    {
                        var native = await db.QuerySingleOrDefaultAsync<SetupSavedRequest>("""
SELECT request.Id,request.WorkOrderId,request.Project,CAST(request.SourceParsedJson AS CHAR) SourceParsedJson,NULLIF(request.BranchId,0) WorkLocationId,request.NumberOfOpenings Openings,
position.Id PositionId,position.PositionTitle,position.Status PositionStatus,jd.Id JobDescriptionId
FROM recruitment_job_description_versions jd JOIN recruitment_requisitions request ON request.Id=jd.RequisitionId AND request.ClientId=jd.ClientId
JOIN recruitment_open_positions position ON position.RequisitionId=request.Id AND position.ClientId=request.ClientId
WHERE jd.Id=@Id AND jd.ClientId=@ClientId AND jd.Status IN ('Draft','Sent Back','Approved')
""" + (tx is null ? "" : " FOR UPDATE"), new { Id = choice.ExistingJdId.Value, request.ClientId }, tx);
                        if (native is not null && native.WorkOrderId == workOrder.Id && native.WorkLocationId == group.WorkLocationId
                            && RosterSetupProjectMatches(native.Project, native.SourceParsedJson, group.Project) && ImportLocationKey(native.PositionTitle) == ImportLocationKey(group.RoleTitle))
                            groupPlan.Saved = native;
                    }
                }
                if (groupPlan.Saved is { } existing)
                {
                    if (existing.WorkLocationId != group.WorkLocationId || !RosterSetupProjectMatches(existing.Project, existing.SourceParsedJson, group.Project) || existing.PositionStatus is "Closed" or "Cancelled")
                        throw new InvalidOperationException("The saved job changed location, project or availability. Review it before setup.");
                    if (!existing.PositionId.HasValue || !existing.JobDescriptionId.HasValue)
                        throw new InvalidOperationException("The saved hiring request has an incomplete job or JD link. Review that existing request before setup.");
                    group.RequisitionId = existing.Id; group.JobDescriptionId = existing.JobDescriptionId; group.PositionId = existing.PositionId;
                    group.SuggestedJdName = await db.ExecuteScalarAsync<string>("SELECT Title FROM recruitment_job_description_versions WHERE Id=@Id AND ClientId=@ClientId", new { Id = existing.JobDescriptionId.Value, request.ClientId }, tx) ?? group.SuggestedJdName;
                    if (existing.PositionId.HasValue)
                    {
                        var assignments = (await db.QueryAsync<long>("SELECT PipelineVersionId FROM recruitment_position_pipeline_assignments WHERE PositionId=@Id AND JobPostingId IS NULL AND IsActive=TRUE" + (tx is null ? "" : " FOR UPDATE"), new { Id = existing.PositionId.Value }, tx)).ToArray();
                        if (request.PipelineVersionId.HasValue && assignments.Any(id => id != request.PipelineVersionId)) throw new InvalidOperationException("This job already uses another pipeline. Review its running applications before changing the configuration.");
                    }
                    group.Status = "Already prepared"; group.Message = "Reuse the existing hiring records; prior edits and decisions remain intact.";
                    var currentOpenings = existing.Openings > 0 ? existing.Openings : await db.ExecuteScalarAsync<int>("SELECT NumberOfOpenings FROM recruitment_requisitions WHERE Id=@Id AND ClientId=@ClientId", new { existing.Id, request.ClientId }, tx);
                    if (choice.Openings.HasValue && choice.Openings.Value != currentOpenings)
                        group.Message += $" Existing openings ({currentOpenings}) are retained; change staffing from that job's normal edit screen.";
                    group.Openings = currentOpenings;
                }
                else group.Message = "Create shared role content and one location hiring record; no interview, score, signature or approval is inferred.";
                if (choice.Publish)
                {
                    group.PublicationStatus = "Needs details";
                    group.PublicationMessage = RecruitmentPermissions.CanPublishJobs(user) ? "Publish through normal validation if the hiring request/JD and candidate form are ready; setup does not approve them." : "Publishing permission is required. The internal hiring records can still be prepared.";
                }
            }
            catch (ArgumentException error) { group.Status = "Review"; group.Message = error.Message; }
            catch (InvalidOperationException error) { group.Status = "Review"; group.Message = error.Message; }
        }
        if (usedChoices.Count != request.Groups.Count) throw new InvalidOperationException("The saved role/location groups changed after import. Refresh setup choices; the employee import is retained.");
        plan.Preview.PreviewToken = Hash(JsonSerializer.Serialize(new { request.ClientId, Rows = rows, Pipeline = plan.PipelineEvidence,
            workOrder, number, name, Choices = plan.Groups.Select(group => new { group.Group.Key, group.Choice, group.Reference, group.Saved, group.SourceJd, group.SourceCriteria, group.Group.Status, group.Group.Message }) }, Json));
        plan.Preview.Warnings.Add("Hiring records are source-linked drafts, not evidence of a completed approval. Historical setup creates no public job unless Active hiring and Publish are explicitly selected and normal prerequisites pass.");
        return plan;
    }

    public async Task<RecruitmentRosterSetupResult> ApplyRosterSetupAsync(RecruitmentRosterSetupRequest request, AuthUser user, RecruitmentPipelineRepository pipelines)
    {
        RequireRosterSetupAccess(request.ClientId, user, write: true); ValidateRosterSetupRequest(request);
        if (request.PreviewToken.Length != 64) throw new InvalidOperationException("Review the saved-row setup preview before applying.");
        await using var db = Db(); await db.OpenAsync(); await RequireRosterSetupTablesAsync(db);
        SetupPlan plan; var result = new RecruitmentRosterSetupResult();
        await using (var tx = await db.BeginTransactionAsync(System.Data.IsolationLevel.ReadCommitted))
        {
            await db.ExecuteScalarAsync<int?>("SELECT Id FROM clients WHERE Id=@Id AND IsActive=TRUE FOR UPDATE", new { Id = request.ClientId }, tx);
            plan = await ReadRosterSetupPlanAsync(db, tx, request, user);
            if (plan.Preview.PreviewToken != request.PreviewToken) throw new InvalidOperationException("Source rows, hiring records or pipeline changed. Refresh setup preview before applying; the employee list remains saved.");
            var eligible = plan.Groups.Where(group => group.Group.Status is "Ready" or "Already prepared").ToArray();
            if (eligible.Length > 0) result.WorkOrderId = await EnsureRosterSetupWorkOrderAsync(db, tx, request.ClientId, plan, user.Id);
            foreach (var groupPlan in eligible)
            {
                var created = await WriteRosterSetupGroupAsync(db, tx, request.ClientId, result.WorkOrderId!.Value, plan.Pipeline?.Id, groupPlan, user.Id);
                if (created) result.CreatedGroups++; else result.ReusedGroups++;
                result.CreatedApplications += groupPlan.CreatedApplications;
                result.LinkedRows += groupPlan.Rows.Count;
            }
            await tx.CommitAsync();
        }
        result.Groups = plan.Preview.Groups; result.Warnings = plan.Preview.Warnings;
        if (plan.Preview.Review > 0) result.Warnings.Add($"{plan.Preview.Review} group(s) still need review. Other eligible groups were saved; all imported employees remain available.");
        foreach (var group in plan.Groups.Where(group => group.Choice.Publish && group.Group.PositionId.HasValue && group.Group.Status != "Review"))
            await PublishRosterSetupGroupAsync(db, group, user, pipelines);
        // The adapter uses only released offer evidence and records imported provenance,
        // never fabricated interviews, ATS scores, signatures or workflow decisions.
        if (plan.Pipeline is not null && RecruitmentPermissions.Has(user, "recruitment.manage"))
        {
            try
            {
                var completedRosterIds = plan.Groups.Where(group => group.Group.Status != "Review").SelectMany(group => group.Group.RosterIds).ToHashSet();
                var preview = await pipelines.PreviewImportedJourneysAsync(new() { ClientId = request.ClientId }, user);
                var selected = preview.Items.Where(item => item.SourceType == "Roster" && completedRosterIds.Contains(item.SourceId) && item.Status == "Ready").ToList();
                if (selected.Count > 0)
                {
                    var restored = await pipelines.ApplyImportedJourneysAsync(new() { ClientId = request.ClientId, PreviewToken = preview.PreviewToken,
                        Items = selected.Select(item => new RecruitmentImportedJourneySource { SourceType = item.SourceType, SourceId = item.SourceId, Revision = item.Revision }).ToList() }, user);
                    result.CompletedJourneys = restored.Completed;
                }
                var review = preview.Items.Count(item => item.SourceType == "Roster" && completedRosterIds.Contains(item.SourceId) && item.Status == "Review");
                if (review > 0) result.Warnings.Add($"{review} released offer journey(s) still need review; hiring setup is saved and can be retried.");
            }
            catch (Exception error) when (error is InvalidOperationException or UnauthorizedAccessException or MySqlException)
            { result.Warnings.Add("Hiring setup is saved. Earlier offer-journey completion needs a retry from Complete imported journeys; no employee data was removed."); }
        }
        return result;
    }

    private static async Task<long> EnsureRosterSetupWorkOrderAsync(MySqlConnection db, MySqlTransaction tx, int clientId, SetupPlan plan, int actor)
    {
        if (plan.WorkOrder is not null) return plan.WorkOrder.Id;
        var remarks = JsonSerializer.Serialize(new { source = RosterSetupSource, internalIntake = plan.Preview.InternalWorkOrder,
            notice = plan.Preview.InternalWorkOrder ? "Internal historical hiring intake; not a client/government work-order number or approval." : "Work-order reference entered explicitly by HR; no historic approval is inferred." }, Json);
        var id = await db.ExecuteScalarAsync<long>("""
INSERT INTO recruitment_work_orders(ClientId,WorkOrderNumber,ReceivedAtUtc,Subject,Remarks,Status,OverallSlaMinutes,CreatedByUserId)
VALUES(@ClientId,@Number,UTC_TIMESTAMP(6),@Name,@Remarks,'Draft',0,@Actor);SELECT LAST_INSERT_ID();
""", new { ClientId = clientId, Number = plan.WorkOrderNumber, Name = plan.WorkOrderName, Remarks = remarks, Actor = actor }, tx);
        await db.ExecuteAsync("INSERT INTO recruitment_audit(EntityType,EntityId,Action,NewValueJson,ChangedByUserId) VALUES('RecruitmentWorkOrder',@Id,'Imported intake created',@Json,@Actor)", new { Id = id, Json = remarks, Actor = actor }, tx);
        return id;
    }

    private async Task<bool> WriteRosterSetupGroupAsync(MySqlConnection db, MySqlTransaction tx, int clientId, long workOrderId, long? pipelineVersionId, SetupGroupPlan plan, int actor)
    {
        var group = plan.Group; var choice = plan.Choice; var roleKey = Hash(RecruitmentSimpleJobDescription.NormalizeTitleKey(group.RoleTitle));
        var projectDisplay = RosterSetupProjectDisplay(group.Project);
        var simple = await db.QuerySingleOrDefaultAsync<SimpleJdStoredRole>("SELECT Id,Title,CAST(ContentJson AS CHAR) ContentJson FROM recruitment_simple_job_descriptions WHERE ClientId=@ClientId AND TitleKey=@Key FOR UPDATE", new { ClientId = clientId, Key = roleKey }, tx);
        var content = simple is null ? RecruitmentSimpleJobDescription.Generate(group.RoleTitle)
            : JsonSerializer.Deserialize<SimpleJobDescriptionContent>(simple.ContentJson, Json) ?? throw new InvalidOperationException("The saved shared role content is unavailable.");
        if (simple is null)
        {
            var simpleId = await db.ExecuteScalarAsync<long>("INSERT INTO recruitment_simple_job_descriptions(ClientId,TitleKey,Title,ContentJson,CreatedByUserId) VALUES(@ClientId,@Key,@Title,@Json,@Actor);SELECT LAST_INSERT_ID();",
                new { ClientId = clientId, Key = roleKey, Title = group.RoleTitle, Json = JsonSerializer.Serialize(content, Json), Actor = actor }, tx);
            simple = new() { Id = simpleId, Title = group.RoleTitle, ContentJson = JsonSerializer.Serialize(content, Json) };
        }
        var title = string.IsNullOrWhiteSpace(choice.Title) ? group.RoleTitle : choice.Title.Trim();
        var description = choice.Description?.Trim() ?? "";
        if (plan.SourceJd is { } existing)
        {
            content = new(title, description.Length > 0 ? description : existing.Summary, existing.RolePurpose, existing.Responsibilities, existing.Skills);
        }
        else content = content with { Title = title, Summary = description.Length > 0 ? description : content.Summary };
        var created = plan.Saved is null;
        long requestId, descriptionId, positionId;
        if (plan.Saved is null)
        {
            var suffix = plan.Reference.Substring("bulk-offer-setup:".Length, 16);
            var locationText = group.WorkLocation;
            if (locationText.EnumerateRunes().Count() > 160 && group.WorkLocationId.HasValue)
                locationText = await db.ExecuteScalarAsync<string>("SELECT TRIM(CONCAT_WS(', ',NULLIF(City,''),NULLIF(State,''))) FROM worklocations WHERE Id=@Id AND ClientId=@ClientId", new { Id = group.WorkLocationId.Value, ClientId = clientId }, tx) ?? "";
            if (locationText.EnumerateRunes().Count() > 160) locationText = "";
            requestId = await RecruitmentRepository.InsertRosterHiringDraftAsync(db, tx, clientId, group.WorkLocationId, locationText,
                plan.Reference, $"RFR-IMP-{clientId}-{suffix}", content with { Title = group.RoleTitle }, actor);
            var metadata = JsonSerializer.Serialize(new { version = 1, groupKey = group.Key, roleKey, mode = choice.Mode, workOrderId,
                group.Project, group.WorkLocationId, group.WorkLocation, sharedRoleId = simple.Id, sourceRosterIds = group.RosterIds,
                provenance = "HR confirmed bulk setup; no actual meeting, score, signature or approval is asserted." }, Json);
            await db.ExecuteAsync("""
UPDATE recruitment_requisitions SET NumberOfOpenings=@Openings,Project=@Project,WorkOrderId=@WorkOrderId,SourceType=@Source,
SourceReference=@Reference,SourceParsedJson=@Metadata,SourceNotes='Imported hiring setup; original approval evidence was not inferred.',Status='Draft'
WHERE Id=@Id AND ClientId=@ClientId
""", new { Id = requestId, ClientId = clientId, group.Openings, Project = projectDisplay, WorkOrderId = workOrderId, Source = RosterSetupSource, plan.Reference, Metadata = metadata }, tx);
            descriptionId = await RecruitmentPipelineRepository.InsertRosterDescriptionDraftAsync(db, tx, clientId, requestId, content, actor);
            if (plan.SourceJd is not null)
                await CopyRosterSetupJdCriteriaAsync(db, tx, plan.SourceJd.Id, descriptionId);
            positionId = await db.ExecuteScalarAsync<long>("""
INSERT INTO recruitment_open_positions(RequisitionId,PositionCode,ClientId,BranchId,PositionTitle,NumberOfPositions,ApprovedPositions,
RemainingPositions,JobLocation,Project,Status,SnapshotJson)
VALUES(@RequestId,@Code,@ClientId,@LocationId,@Title,@Openings,0,@Openings,@Location,@Project,'Open',@Snapshot);SELECT LAST_INSERT_ID();
""", new { RequestId = requestId, Code = $"POS-IMP-{clientId}-{suffix}", ClientId = clientId, LocationId = group.WorkLocationId ?? 0,
                Title = group.RoleTitle, group.Openings, Location = locationText, Project = projectDisplay, Snapshot = metadata }, tx);
            await db.ExecuteAsync("UPDATE recruitment_requisitions SET OpenPositionId=@PositionId WHERE Id=@RequestId", new { PositionId = positionId, RequestId = requestId }, tx);
            var line = await db.ExecuteScalarAsync<int>("SELECT COALESCE(MAX(LineNumber),0)+1 FROM recruitment_work_order_lines WHERE WorkOrderId=@Id", new { Id = workOrderId }, tx);
            await db.ExecuteAsync("""
INSERT INTO recruitment_work_order_lines(WorkOrderId,LineNumber,PositionName,NumberOfPositions,Location,Division,RequisitionId,PositionId,Status)
VALUES(@WorkOrderId,@Line,@Title,@Openings,@Location,@Project,@RequestId,@PositionId,'Open');
UPDATE recruitment_requisitions SET WorkOrderLineNumber=@Line WHERE Id=@RequestId
""", new { WorkOrderId = workOrderId, Line = line, Title = group.RoleTitle, group.Openings, Location = locationText, Project = projectDisplay, RequestId = requestId, PositionId = positionId }, tx);
            await db.ExecuteAsync("INSERT INTO recruitment_audit(EntityType,EntityId,Action,NewValueJson,ChangedByUserId) VALUES('RecruitmentRequisition',@Id,'Imported hiring setup',@Metadata,@Actor)", new { Id = requestId, Metadata = metadata, Actor = actor }, tx);
        }
        else
        {
            requestId = plan.Saved.Id;
            descriptionId = plan.Saved.JobDescriptionId ?? throw new InvalidOperationException("The saved group JD is missing. Review the existing hiring request.");
            positionId = plan.Saved.PositionId ?? throw new InvalidOperationException("The saved group job is missing. Review the existing hiring request.");
        }
        if (pipelineVersionId.HasValue)
        {
            var assignment = await db.ExecuteScalarAsync<long?>("SELECT Id FROM recruitment_position_pipeline_assignments WHERE PositionId=@PositionId AND JobPostingId IS NULL AND IsActive=TRUE AND PipelineVersionId=@VersionId ORDER BY Id DESC LIMIT 1 FOR UPDATE", new { PositionId = positionId, VersionId = pipelineVersionId }, tx);
            if (!assignment.HasValue) await db.ExecuteAsync("INSERT INTO recruitment_position_pipeline_assignments(PositionId,PipelineVersionId,IsActive,AssignedByUserId) VALUES(@PositionId,@VersionId,TRUE,@Actor)", new { PositionId = positionId, VersionId = pipelineVersionId, Actor = actor }, tx);
        }
        foreach (var candidateRows in plan.Rows.GroupBy(row => row.CandidateId))
        {
            var row = candidateRows.OrderBy(row => row.Id).First();
            var application = await db.ExecuteScalarAsync<long?>("SELECT Id FROM recruitment_candidate_applications WHERE CandidateId=@CandidateId AND PositionId=@PositionId FOR UPDATE", new { row.CandidateId, PositionId = positionId }, tx);
            if (application.HasValue) continue;
            var code = $"APP-IMP-{clientId}-{Hash(plan.Reference + ":" + row.CandidateId.ToString(CultureInfo.InvariantCulture))[..20]}";
            var applicationId = await db.ExecuteScalarAsync<long>("""
INSERT INTO recruitment_candidate_applications(ApplicationCode,CandidateId,PositionId,ClientId,SourceType,SourceReferenceId,CurrentStatus,CurrentStage,AppliedAt,LastStageChangedAt)
VALUES(@Code,@CandidateId,@PositionId,@ClientId,'ImportedOffer',@RosterId,'New','New',UTC_TIMESTAMP(),UTC_TIMESTAMP());SELECT LAST_INSERT_ID();
""", new { Code = code, row.CandidateId, PositionId = positionId, ClientId = clientId, RosterId = row.Id }, tx);
            await db.ExecuteAsync("INSERT INTO recruitment_audit(EntityType,EntityId,Action,NewValueJson,ChangedByUserId) VALUES('RecruitmentApplication',@Id,'Imported application scaffold',@Json,@Actor)",
                new { Id = applicationId, Json = JsonSerializer.Serialize(new { row.CandidateId, positionId, rosterId = row.Id, source = RosterSetupSource, noHistoricalDecisionInferred = true }, Json), Actor = actor }, tx);
            plan.CreatedApplications++;
        }
        if (plan.CreatedApplications > 0)
            await db.ExecuteAsync("UPDATE recruitment_open_positions SET CandidateCount=(SELECT COUNT(*) FROM recruitment_candidate_applications WHERE PositionId=@Id AND ApplicationType='Application'),UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { Id = positionId }, tx);
        foreach (var row in plan.Rows)
        {
            var prior = await db.QuerySingleOrDefaultAsync<SimpleJdStoredLink>("SELECT RosterId,ClientId,TitleKey,SimpleJdId,ExistingJobDescriptionId FROM recruitment_document_roster_jds WHERE RosterId=@Id FOR UPDATE", new { row.Id }, tx);
            if (prior is not null && prior.ClientId == clientId && prior.TitleKey == roleKey && prior.SimpleJdId == simple.Id && prior.ExistingJobDescriptionId == descriptionId) continue;
            await db.ExecuteAsync("""
INSERT INTO recruitment_document_roster_jds(RosterId,ClientId,TitleKey,SimpleJdId,ExistingJobDescriptionId,LinkedByUserId)
VALUES(@Id,@ClientId,@Key,@SimpleId,@JdId,@Actor)
ON DUPLICATE KEY UPDATE TitleKey=VALUES(TitleKey),SimpleJdId=VALUES(SimpleJdId),ExistingJobDescriptionId=VALUES(ExistingJobDescriptionId),LinkedByUserId=VALUES(LinkedByUserId),LinkedAtUtc=UTC_TIMESTAMP(6)
""", new { row.Id, ClientId = clientId, Key = roleKey, SimpleId = simple.Id, JdId = descriptionId, Actor = actor }, tx);
            await db.ExecuteAsync("INSERT INTO recruitment_document_roster_audit(RosterId,ClientId,Action,OldValuesJson,NewValuesJson,ActorUserId) VALUES(@Id,@ClientId,'Hiring setup linked',@Old,@New,@Actor)",
                new { row.Id, ClientId = clientId, Old = prior is null ? null : JsonSerializer.Serialize(prior, Json), New = JsonSerializer.Serialize(new { simpleId = simple.Id, requestId, descriptionId, positionId, group.Key, choice.Mode }, Json), Actor = actor }, tx);
        }
        group.RequisitionId = requestId; group.JobDescriptionId = descriptionId; group.PositionId = positionId;
        group.Status = "Already prepared"; group.Message = created ? "Hiring records prepared and linked; original approvals were not inferred." : "Existing hiring records and edits retained; selected employees linked.";
        return created;
    }

    private static async Task CopyRosterSetupJdCriteriaAsync(MySqlConnection db, MySqlTransaction tx, long sourceId, long targetId)
    {
        // Copy actual role criteria, including weights and mandatory proof bindings; approval identities are not copied.
        foreach (var (table, columns) in new[]
        {
            ("recruitment_jd_responsibilities", "ResponsibilityText,DisplayOrder"),
            ("recruitment_jd_skill_requirements", "SkillId,SkillName,IsRequired,MinimumYears,MinimumProficiency,WeightPercent,DisplayOrder"),
            ("recruitment_jd_qualification_requirements", "QualificationName,Specialization,IsMandatory,DisplayOrder"),
            ("recruitment_jd_certification_requirements", "CertificationName,IsMandatory,CandidateProofAttachmentFieldConfigurationId,DisplayOrder"),
            ("recruitment_jd_language_requirements", "LanguageName,Proficiency,IsMandatory,DisplayOrder"),
            ("recruitment_jd_benefits", "BenefitName,Description,DisplayOrder")
        })
            await db.ExecuteAsync($"DELETE FROM {table} WHERE JobDescriptionVersionId=@Target;INSERT INTO {table}(JobDescriptionVersionId,{columns}) SELECT @Target,{columns} FROM {table} WHERE JobDescriptionVersionId=@Source ORDER BY DisplayOrder,Id",
                new { Target = targetId, Source = sourceId }, tx);
    }

    private static async Task<object> ReadRosterSetupJdCriteriaAsync(MySqlConnection db, MySqlTransaction? tx, long id)
    {
        var snapshot = new Dictionary<string, object>();
        foreach (var table in new[] { "recruitment_jd_responsibilities", "recruitment_jd_skill_requirements", "recruitment_jd_qualification_requirements",
            "recruitment_jd_certification_requirements", "recruitment_jd_language_requirements", "recruitment_jd_benefits" })
            snapshot[table] = (await db.QueryAsync($"SELECT * FROM {table} WHERE JobDescriptionVersionId=@Id ORDER BY DisplayOrder,Id", new { Id = id }, tx))
                .Select(row => ((IDictionary<string, object>)row).OrderBy(pair => pair.Key, StringComparer.Ordinal).ToDictionary(pair => pair.Key, pair => pair.Value)).ToArray();
        return snapshot;
    }

    private static async Task PublishRosterSetupGroupAsync(MySqlConnection db, SetupGroupPlan plan, AuthUser user, RecruitmentPipelineRepository pipelines)
    {
        var group = plan.Group;
        try
        {
            if (plan.Choice.Mode != "Active" || !RecruitmentPermissions.CanPublishJobs(user)) throw new InvalidOperationException("Publishing permission and Active hiring are required; internal setup is saved.");
            var approved = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_job_description_versions jd JOIN recruitment_requisitions request ON request.Id=jd.RequisitionId AND request.ClientId=jd.ClientId WHERE jd.Id=@Id AND jd.Status='Approved' AND request.Status='Approved'", new { Id = group.JobDescriptionId });
            if (approved != 1) throw new InvalidOperationException("Approve the actual hiring request and JD, then publish the job through normal setup. The internal records are saved.");
            var existing = await db.QueryFirstOrDefaultAsync<RecruitmentJobPosting>("SELECT * FROM recruitment_job_postings WHERE PositionId=@PositionId AND Status IN ('Draft','Published') ORDER BY Id DESC LIMIT 1", new { group.PositionId });
            if (existing?.Status == "Published")
            {
                if (existing.JobDescriptionVersionId != group.JobDescriptionId) throw new InvalidOperationException("An existing published job uses another JD; open that job before changing publication.");
                group.JobPostingId = existing.Id; group.PublicationStatus = "Published";
                group.PublicUrl = (await pipelines.GetJobPostingAsync(existing.Id, user))?.PublicUrl ?? "";
                return;
            }
            if (existing is not null && existing.JobDescriptionVersionId != group.JobDescriptionId) throw new InvalidOperationException("An existing job draft uses another JD; review it before publishing.");
            if (existing is null)
            {
                var saved = await pipelines.SaveJobPostingAsync(new() { PositionId = group.PositionId!.Value, JobDescriptionVersionId = group.JobDescriptionId!.Value, PublicTitle = group.SuggestedJdName }, user);
                if (saved.Row is null) throw new InvalidOperationException(saved.Error);
                existing = saved.Row;
            }
            group.JobPostingId = existing.Id;
            var published = await pipelines.PublishJobPostingAsync(existing.Id, user);
            if (published.Row is null) throw new InvalidOperationException(published.Error);
            group.PublicationStatus = "Published"; group.PublicationMessage = "Published through the normal job validation flow."; group.PublicUrl = published.Row.PublicUrl;
        }
        catch (Exception error) when (error is InvalidOperationException or UnauthorizedAccessException or MySqlException)
        { group.PublicationStatus = "Needs details"; group.PublicationMessage = error is MySqlException ? "The job could not be published; internal hiring setup is saved. Open the job and retry publishing." : error.Message; }
    }

    private sealed class SetupRosterRow
    {
        public long Id { get; set; } public long CandidateId { get; set; } public int SourceRow { get; set; }
        public int? WorkLocationId { get; set; } public string WorkLocation { get; set; } = ""; public string ValuesJson { get; set; } = "{}";
        public string ProfileStatus { get; set; } = ""; public string ConsentStatus { get; set; } = ""; public DateTime? RetentionUntil { get; set; }
    }
    private sealed class SetupWorkOrder { public long Id { get; set; } public string WorkOrderNumber { get; set; } = ""; public string Name { get; set; } = ""; public string Status { get; set; } = ""; }
    private sealed class SetupPipeline { public long Id { get; set; } public long DefinitionId { get; set; } public long CurrentPublishedVersionId { get; set; } public string ScopeType { get; set; } = ""; public string Status { get; set; } = ""; }
    private sealed class SetupNativeJd
    {
        public long Id { get; set; } public string Title { get; set; } = ""; public string Description { get; set; } = ""; public string Status { get; set; } = "";
        public long RequisitionId { get; set; } public int? WorkLocationId { get; set; } public string Project { get; set; } = "";
        public long? WorkOrderId { get; set; } public long? PositionId { get; set; } public string PositionTitle { get; set; } = ""; public string PositionStatus { get; set; } = "";
    }
    private sealed class SetupSavedLink
    {
        public long RosterId { get; set; } public long? SimpleJdId { get; set; } public long? ExistingJobDescriptionId { get; set; }
        public long? RequisitionId { get; set; } public long? PositionId { get; set; } public int? WorkLocationId { get; set; }
        public string PositionTitle { get; set; } = ""; public string Project { get; set; } = ""; public string PositionStatus { get; set; } = ""; public long? WorkOrderId { get; set; }
        public string SourceParsedJson { get; set; } = "";
    }
    private sealed class SetupSavedRequest
    {
        public long Id { get; set; } public string SourceReference { get; set; } = ""; public string SourceParsedJson { get; set; } = "";
        public long? WorkOrderId { get; set; } public int? WorkOrderLineNumber { get; set; } public string Project { get; set; } = "";
        public int? WorkLocationId { get; set; } public long? PositionId { get; set; } public string PositionTitle { get; set; } = "";
        public string PositionStatus { get; set; } = ""; public long? JobDescriptionId { get; set; }
        public int Openings { get; set; }
    }
    private sealed class SetupGroupPlan
    {
        public RecruitmentRosterSetupGroup Group { get; set; } = new(); public RecruitmentRosterSetupChoice Choice { get; set; } = new();
        public List<SetupRosterRow> Rows { get; set; } = []; public string Reference { get; set; } = ""; public SetupSavedRequest? Saved { get; set; }
        public RecruitmentRosterSimpleJd? SourceJd { get; set; }
        public object? SourceCriteria { get; set; }
        public int CreatedApplications { get; set; }
    }
    private sealed class SetupPlan
    {
        public RecruitmentRosterSetupPreview Preview { get; set; } = new(); public List<SetupRosterRow> Rows { get; set; } = [];
        public SetupWorkOrder? WorkOrder { get; set; } public string WorkOrderNumber { get; set; } = ""; public string WorkOrderName { get; set; } = "";
        public SetupPipeline? Pipeline { get; set; } public object? PipelineEvidence { get; set; } public string PipelineError { get; set; } = "";
        public List<SetupGroupPlan> Groups { get; set; } = [];
    }
}
