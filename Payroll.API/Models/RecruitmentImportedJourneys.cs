namespace Payroll.API.Models;

public sealed class RecruitmentImportedJourneySelection
{
    public int ClientId { get; set; }
    public int? WorkLocationId { get; set; }
    public string PreviewToken { get; set; } = "";
    public List<RecruitmentImportedJourneySource>? Items { get; set; }
}
public class RecruitmentImportedJourneySource
{
    public string SourceType { get; set; } = "";
    public long SourceId { get; set; }
    public string Revision { get; set; } = "";
}
public sealed class RecruitmentImportedJourneyStage
{
    public long Id { get; set; }
    public string Name { get; set; } = "";
}
public sealed class RecruitmentImportedJourneyItem : RecruitmentImportedJourneySource
{
    public long CandidateId { get; set; }
    public string CandidateName { get; set; } = "";
    public string CandidateCode { get; set; } = "";
    public string OfferNumber { get; set; } = "";
    public long? ApplicationId { get; set; }
    public string PositionTitle { get; set; } = "";
    public List<RecruitmentImportedJourneyStage> MissingStages { get; set; } = [];
    public string Status { get; set; } = "Review";
    public string Message { get; set; } = "";
    [System.Text.Json.Serialization.JsonIgnore] internal object? Plan { get; set; }
}
public sealed class RecruitmentImportedJourneyPreview
{
    public string PreviewToken { get; set; } = "";
    public int Ready => Items.Count(item => item.Status == "Ready");
    public int AlreadyCompleted => Items.Count(item => item.Status == "Already completed");
    public int Review => Items.Count(item => item.Status == "Review");
    public List<RecruitmentImportedJourneyItem> Items { get; set; } = [];
}
public sealed class RecruitmentImportedJourneyResult
{
    public int Completed { get; set; }
    public int AlreadyCompleted { get; set; }
    public int Review { get; set; }
    public List<RecruitmentImportedJourneyItem> Items { get; set; } = [];
}
