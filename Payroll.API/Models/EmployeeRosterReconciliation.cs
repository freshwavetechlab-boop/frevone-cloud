using Payroll.API.Repositories;

namespace Payroll.API.Models;

public sealed class EmployeeRosterPreviewRequest
{
    public int ClientId { get; set; }
    public IFormFile File { get; set; } = null!;
    public string AsOfDate { get; set; } = "";
    public bool CompleteRoster { get; set; }
    public string? CodePrefix { get; set; }
}

public sealed record EmployeeRosterReconciliationRow(string Sheet, int RowNumber, string Classification, int? EmployeeId,
    string EmployeeCode, string EmployeeName, List<string> Reasons);
public sealed record EmployeeRosterMissingEmployee(int Id, string EmployeeCode, string Name);
public sealed record EmployeeRosterReconciliationCounts(int Existing, int New, int Returning, int Conflicts, int Missing);
public sealed record EmployeeRosterCodeResolution(string Sheet, int RowNumber, string EmployeeCode, string Kind);
public sealed record EmployeeRosterPreviewResult(int ClientId, string AsOfDate, bool CompleteRoster, Guid PreviewToken,
    DateTime ExpiresAtUtc, string RosterHash, EmployeeImportPreflightResult ImportReview,
    IReadOnlyList<EmployeeRosterReconciliationRow> Rows, IReadOnlyList<EmployeeRosterMissingEmployee> MissingEmployees,
    EmployeeRosterReconciliationCounts Counts, IReadOnlyList<EmployeeRosterCodeResolution> CodeResolutions,
    bool CanResign, IReadOnlyList<string> Errors);

public sealed class EmployeeRosterResignationRequest
{
    public int ClientId { get; set; }
    public Guid PreviewToken { get; set; }
    public List<int> EmployeeIds { get; set; } = [];
    public string LastWorkingDate { get; set; } = "";
    public Dictionary<int, string> LastWorkingDates { get; set; } = [];
    public string Reason { get; set; } = "";
}
