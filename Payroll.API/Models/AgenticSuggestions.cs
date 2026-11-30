namespace Payroll.API.Models;

public sealed class AgenticSuggestionRequest
{
    public int ClientId { get; set; }
    public string Module { get; set; } = "";
    public string ClientName { get; set; } = "";
    public List<AgenticSuggestionGroup> Groups { get; set; } = [];
}

public sealed class AgenticSuggestionGroup
{
    public string Key { get; set; } = "";
    public string RoleTitle { get; set; } = "";
    public string WorkLocation { get; set; } = "";
    public string Project { get; set; } = "";
    public int CandidateCount { get; set; }
}

public sealed record AgenticGroupSuggestion(string Key, IReadOnlyList<string> JdNames, string Description, string Reason);
public sealed record AgenticSuggestionResult(string Source, string Model, string Message,
    IReadOnlyList<string> PipelineNames, IReadOnlyList<string> WorkOrderNames, IReadOnlyList<AgenticGroupSuggestion> Groups);
