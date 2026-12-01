namespace Payroll.API.Models;

public sealed class RecruitmentRosterImport
{
    public int ClientId { get; set; }
    public int TemplateId { get; set; }
    public int? WorkLocationId { get; set; }
    public string SourceGroup { get; set; } = "";
    public string SheetName { get; set; } = "";
    public int HeaderRow { get; set; } = 4;
    public Dictionary<string, int> Mapping { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    public Dictionary<string, string> Defaults { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    public List<int> SourceRows { get; set; } = [];
    public string PreviewToken { get; set; } = "";
}
public sealed class RecruitmentRosterPreview
{
    public string FileName { get; set; } = "";
    public string FileHash { get; set; } = "";
    public string PreviewToken { get; set; } = "";
    public List<string> Sheets { get; set; } = [];
    public string SheetName { get; set; } = "";
    public List<string> Headers { get; set; } = [];
    public Dictionary<string, int> Mapping { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    public List<DocumentInput> Fields { get; set; } = [];
    public List<RecruitmentRosterPreviewRow> Rows { get; set; } = [];
}
public sealed class RecruitmentRosterPreviewRow
{
    public int SourceRow { get; set; }
    public string CandidateName { get; set; } = "";
    public string Email { get; set; } = "";
    public string Phone { get; set; } = "";
    public string PositionTitle { get; set; } = "";
    public string WorkLocation { get; set; } = "";
    public string WorkLocationStatus { get; set; } = "Unassigned";
    public string MatchStatus { get; set; } = "New profile";
    public long? CandidateId { get; set; }
    public int? WorkLocationId { get; set; }
    public string ExistingRevision { get; set; } = "";
    public List<string> ImportIssues { get; set; } = [];
    public List<string> DocumentIssues { get; set; } = [];
    public Dictionary<string, string> Values { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    public Dictionary<string, string> SourceValues { get; set; } = [];
    internal WorkLocation? ProposedWorkLocation { get; set; }
}
public sealed class RecruitmentDocumentRosterRow
{
    public long Id { get; set; }
    public int ClientId { get; set; }
    public long CandidateId { get; set; }
    public int TemplateId { get; set; }
    public string TemplateName { get; set; } = "";
    public string CandidateCode { get; set; } = "";
    public string CandidateName { get; set; } = "";
    public string Email { get; set; } = "";
    public string Phone { get; set; } = "";
    public string SourceGroup { get; set; } = "";
    public string ProfileStatus { get; set; } = "";
    public string WorkLocation { get; set; } = "";
    public int? WorkLocationId { get; set; }
    public string OfferNumber { get; set; } = "";
    public bool HasUnreleasedChanges { get; set; }
    public string OfferMailStatus { get; set; } = "Unknown";
    public string OfferMailMessage { get; set; } = "Email history has not been checked.";
    public bool CanEmailOffer { get; set; }
    public DateTime? OfferMailSentAtUtc { get; set; }
    [System.Text.Json.Serialization.JsonIgnore] public string ReleasedInputsHash { get; set; } = "";
    [System.Text.Json.Serialization.JsonIgnore] public string ReleasedTemplateHash { get; set; } = "";
    [System.Text.Json.Serialization.JsonIgnore] public string ReleasedLocationHash { get; set; } = "";
    public DateTime? ReleasedAt { get; set; }
    public string SourceFileName { get; set; } = "";
    public string SourceSheetName { get; set; } = "";
    public int SourceRow { get; set; }
    public string ValuesJson { get; set; } = "{}";
    public Dictionary<string, string> Values { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    public List<string> DocumentIssues { get; set; } = [];
    public string Revision { get; set; } = "";
    public string SourceRevision { get; set; } = "";
    public int? EmployeeId { get; set; }
    public string EmployeeCode { get; set; } = "";
    public int? SyncedEmployeeId { get; set; }
    public List<string> EmployeeManagedFields { get; set; } = [];
}
public sealed class RecruitmentRosterImportResult
{
    public int CreatedProfiles { get; set; }
    public int CreatedWorkLocations { get; set; }
    public int ReusedProfiles { get; set; }
    public int SavedRows { get; set; }
    public List<string> Errors { get; set; } = [];
}
public sealed record RecruitmentRosterEdit(Dictionary<string, string> Values, string Revision);
public sealed record RecruitmentRosterWorkLocationSelection(List<long> Ids, int WorkLocationId, Dictionary<string, string> Revisions);
public sealed class RecruitmentRosterReleaseSelection
{
    public List<long> Ids { get; set; } = [];
    public bool ApplySignature { get; set; } = true;
    public Dictionary<string, string>? Revisions { get; set; }
}
public sealed class RecruitmentSigningAssetMetadata
{
    public bool Available { get; set; }
    public string FileName { get; set; } = "";
    public string ContentType { get; set; } = "";
    public int Width { get; set; }
    public int Height { get; set; }
    public string Sha256 { get; set; } = "";
    public DateTime? UpdatedAt { get; set; }
}
