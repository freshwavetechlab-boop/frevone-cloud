namespace Payroll.API.Models;

public sealed class RecruitmentRosterSetupInputRow
{
    public int SourceRow { get; set; }
    public Dictionary<string, string> Values { get; set; } = new(StringComparer.OrdinalIgnoreCase);
}

public sealed class RecruitmentRosterSetupOptionsRequest
{
    public int ClientId { get; set; }
    public List<RecruitmentRosterSetupInputRow> Rows { get; set; } = [];
    public List<long> RosterIds { get; set; } = [];
}

public sealed class RecruitmentRosterSetupChoice
{
    public string Key { get; set; } = "";
    public List<int> SourceRows { get; set; } = [];
    public string? Title { get; set; }
    public string? Description { get; set; }
    public int? Openings { get; set; }
    public long? ExistingJdId { get; set; }
    public string Mode { get; set; } = "Historical";
    public bool Publish { get; set; }
}

public sealed class RecruitmentRosterSetupRequest
{
    public int ClientId { get; set; }
    public List<long> RosterIds { get; set; } = [];
    public long? PipelineVersionId { get; set; }
    public long? WorkOrderId { get; set; }
    public string WorkOrderName { get; set; } = "";
    public string WorkOrderNumber { get; set; } = "";
    public List<RecruitmentRosterSetupChoice> Groups { get; set; } = [];
    public string PreviewToken { get; set; } = "";
}

public sealed record RecruitmentRosterSetupPipeline(long Id, string Name, long VersionId, int ClientId, string ClientName, string ScopeType);
public sealed record RecruitmentRosterSetupWorkOrder(long Id, string Label);
public sealed record RecruitmentRosterSetupJd(long Id, string Title, string Status, int? WorkLocationId, string Description = "", string Project = "", long? WorkOrderId = null);

public sealed class RecruitmentRosterSetupGroup
{
    public string Key { get; set; } = "";
    public List<int> SourceRows { get; set; } = [];
    public List<long> RosterIds { get; set; } = [];
    public string RoleTitle { get; set; } = "";
    public int? WorkLocationId { get; set; }
    public string WorkLocation { get; set; } = "";
    public string Project { get; set; } = "";
    public int CandidateCount { get; set; }
    public string SuggestedJdName { get; set; } = "";
    public List<RecruitmentRosterSetupJd> ExistingJds { get; set; } = [];
    public int Openings { get; set; }
    public string Status { get; set; } = "Ready";
    public string Message { get; set; } = "";
    public long? RequisitionId { get; set; }
    public long? JobDescriptionId { get; set; }
    public long? PositionId { get; set; }
    public string PublicationStatus { get; set; } = "Not requested";
    public string PublicationMessage { get; set; } = "";
    public long? JobPostingId { get; set; }
    public string PublicUrl { get; set; } = "";
}

public sealed class RecruitmentRosterSetupOptions
{
    public string ClientName { get; set; } = "";
    public List<RecruitmentRosterSetupPipeline> Pipelines { get; set; } = [];
    public List<RecruitmentRosterSetupWorkOrder> WorkOrders { get; set; } = [];
    public List<RecruitmentRosterSetupGroup> Groups { get; set; } = [];
    public bool CanCreateHiring { get; set; }
    public bool CanConfigurePipelines { get; set; }
    public List<string> Warnings { get; set; } = [];
}

public sealed class RecruitmentRosterSetupPreview
{
    public string PreviewToken { get; set; } = "";
    public string WorkOrderName { get; set; } = "";
    public bool InternalWorkOrder { get; set; }
    public List<RecruitmentRosterSetupGroup> Groups { get; set; } = [];
    public List<string> Warnings { get; set; } = [];
    public int Ready => Groups.Count(group => group.Status == "Ready");
    public int AlreadyPrepared => Groups.Count(group => group.Status == "Already prepared");
    public int Review => Groups.Count(group => group.Status == "Review");
}

public sealed class RecruitmentRosterSetupResult
{
    public long? WorkOrderId { get; set; }
    public int CreatedGroups { get; set; }
    public int ReusedGroups { get; set; }
    public int LinkedRows { get; set; }
    public int CreatedApplications { get; set; }
    public int CompletedJourneys { get; set; }
    public List<RecruitmentRosterSetupGroup> Groups { get; set; } = [];
    public List<string> Warnings { get; set; } = [];
}
