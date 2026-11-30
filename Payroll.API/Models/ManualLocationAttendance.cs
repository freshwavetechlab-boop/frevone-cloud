namespace Payroll.API.Models;

// Manual entries are separate from immutable imported Excel/source proofs.
public class ManualLocationAttendanceDocument
{
    public int Version { get; set; } = 1;
    public string Origin { get; set; } = "ManualLocationGrid";
    public int ClientId { get; set; }
    public string Month { get; set; } = "";
    public long Revision { get; set; }
    public string PolicyVersion { get; set; } = "";
    public Dictionary<int, string> EmployeePolicyVersions { get; set; } = [];
    public int UpdatedBy { get; set; }
    public DateTime? UpdatedAt { get; set; }
    public List<ManualLocationAttendanceRow> Rows { get; set; } = [];
}

public class ManualLocationAttendanceRow
{
    public int EmployeeId { get; set; }
    public int WorkLocationId { get; set; }
    public int PayrollDivisor { get; set; }
    public List<int>? ApplicableDays { get; set; }
    // One value per calendar date: P, A, HD, PL, WO, H, N/A or blank (Pending).
    public Dictionary<int, string> Days { get; set; } = [];
    // Filled only by the API from the existing policy-aware saved daily calendar.
    public Dictionary<int, ManualLocationAttendancePolicyDay> ResolvedDays { get; set; } = [];
}

public class ManualLocationAttendancePolicyDay
{
    public int EmployeeId { get; set; }
    public int Day { get; set; }
    public string Status { get; set; } = "";
    public decimal Present { get; set; }
    public decimal Payable { get; set; }
    public bool Pending { get; set; }
    public string Reason { get; set; } = "";
    public string? RuleVersionId { get; set; }
    // H only: omitted/null keeps the existing employee-wide saved-calendar
    // meaning. A non-empty list limits a derived holiday to these locations.
    public List<int>? HolidayWorkLocationIds { get; set; }
}

public class ManualLocationAttendanceEmployee
{
    public int EmployeeId { get; set; }
    public string EmployeeCode { get; set; } = "";
    public string EmployeeName { get; set; } = "";
    public int WorkLocationId { get; set; }
    public int PayrollDivisor { get; set; }
    public List<int>? ApplicableDays { get; set; }
    public int? LockedPayRunId { get; set; }
}

public class ManualLocationAttendanceContext
{
    public ManualLocationAttendanceDocument Document { get; set; } = new();
    public List<ManualLocationAttendanceEmployee> Employees { get; set; } = [];
    public List<WorkLocation> Locations { get; set; } = [];
    public int CalendarDays { get; set; }
    public bool HasLocationRules { get; set; }
    public string PolicyVersion { get; set; } = "";
    public Dictionary<int, string> EmployeePolicyVersions { get; set; } = [];
    public bool NeedsPolicyReview { get; set; }
    public List<int> NeedsPolicyReviewEmployeeIds { get; set; } = [];
    public List<ManualLocationAttendancePolicyDay> PolicyDays { get; set; } = [];
    public List<ManualLocationAttendancePolicyDay> RecordedWorkingDays { get; set; } = [];
}

public class SaveManualLocationAttendanceRequest
{
    public int ClientId { get; set; }
    public string Month { get; set; } = "";
    public long Revision { get; set; }
    public string PolicyVersion { get; set; } = "";
    public Dictionary<int, string> EmployeePolicyVersions { get; set; } = [];
    public string ReviewHash { get; set; } = "";
    // All location rows for each submitted employee; omitted employees are retained.
    public List<ManualLocationAttendanceRow> Rows { get; set; } = [];
}

public class ManualLocationAttendanceReview
{
    public string ReviewHash { get; set; } = "";
    public List<ManualLocationAttendanceRow> Rows { get; set; } = [];
    public List<ManualLocationAttendanceTotal> Totals { get; set; } = [];
    public List<ManualLocationAttendancePolicyDay> PolicyDays { get; set; } = [];
}

public sealed record ManualLocationAttendanceTotal(int EmployeeId, int PayrollDivisor, decimal PresentDays,
    decimal PayableDays, bool Complete);
