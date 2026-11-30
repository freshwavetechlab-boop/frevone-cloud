namespace Payroll.API.Models;

public sealed class RecruitmentAssistantPipelineChoice
{
    public string Mode { get; set; } = "Skip";
    public long? PipelineVersionId { get; set; }
    public long? SourcePipelineId { get; set; }
    public long? SourceVersionId { get; set; }
    public string Name { get; set; } = "";
}

public sealed class RecruitmentAssistantPipelineResult
{
    public long? PipelineId { get; set; }
    // Only a published, assignable version is returned here. A copied draft stays unassigned.
    public long? VersionId { get; set; }
    public string Name { get; set; } = "";
    public List<string> Warnings { get; set; } = [];
}
