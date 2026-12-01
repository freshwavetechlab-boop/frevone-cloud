namespace Payroll.API.Models;

public class Employee
{
    public string EmploymentStatus { get; set; } = "";
    public string? LastWorkingDate { get; set; }
    public int Id { get; set; }
    public int ClientId { get; set; }
    public string EmployeeCode { get; set; } = string.Empty;
    public string FirstName { get; set; } = string.Empty;
    public string LastName { get; set; } = string.Empty;
    public string Gender { get; set; } = string.Empty;
    public string DateOfJoining { get; set; } = string.Empty;
    public string WorkEmail { get; set; } = string.Empty;
    public string Department { get; set; } = string.Empty;
    public string Designation { get; set; } = string.Empty;
    public string Grade { get; set; } = string.Empty;
    public int WorkLocationId { get; set; }
    public int ReportingManagerId { get; set; }
    public int? ReportingManagerUserId { get; set; }
    public bool PortalAccess { get; set; }
    public string SalaryStructureId { get; set; } = string.Empty;
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public string? SalaryTemplatePolicyId { get; set; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public string? SalaryTemplateName { get; internal set; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingDefault)]
    public bool UsesDatedSalaryInputs { get; internal set; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public long? RecurringSalaryRevision { get; set; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public EmployeeBulkTemplateAssignment? LatestBulkSalaryAssignment { get; internal set; }
    public decimal AnnualCtc { get; set; }
    public string SalaryJson { get; set; } = "{}";
    public string PersonalJson { get; set; } = "{}";
    public string PaymentJson { get; set; } = "{}";
    public Dictionary<string, decimal> SalaryComponents { get; set; } = [];
    public EmployeePersonalDetails PersonalDetails { get; set; } = new();
    public EmployeePaymentDetails PaymentDetails { get; set; } = new();
    public bool IsActive { get; set; } = true;
}

public sealed record EmployeeBulkTemplateAssignment(string SalaryTemplateId, string? SalaryTemplateName, DateTime EffectiveFrom, DateTime? EffectiveTo);

public class EmployeePersonalDetails
{
    public string EmploymentType { get; set; } = string.Empty;
    public string SkillCategory { get; set; } = string.Empty;
    public string DateOfBirth { get; set; } = string.Empty;
    public string Mobile { get; set; } = string.Empty;
    public string PanNumber { get; set; } = string.Empty;
    public string AadhaarNumber { get; set; } = string.Empty;
    public string UanNumber { get; set; } = string.Empty;
    public string EsicNumber { get; set; } = string.Empty;
    public string Address { get; set; } = string.Empty;
    public string CorrespondenceAddress { get; set; } = string.Empty;
    public string PermanentAddress { get; set; } = string.Empty;
    public string Source { get; set; } = string.Empty;
    public string SourceLocation { get; set; } = string.Empty;
    public string City { get; set; } = string.Empty;
    public string District { get; set; } = string.Empty;
    public string State { get; set; } = string.Empty;
    public string RawDesignation { get; set; } = string.Empty;
    public string OriginalEmployeeCode { get; set; } = string.Empty;
    public string DuplicateResolution { get; set; } = string.Empty;
    public int ExcelRow { get; set; }
    public decimal EsicEmployee { get; set; }
    public decimal PtLwfWorkmenComp { get; set; }
    public decimal Tds { get; set; }
    public decimal Recovery { get; set; }
}

public class EmployeePaymentDetails
{
    public string BankName { get; set; } = string.Empty;
    public string BankAccountNo { get; set; } = string.Empty;
    public string IfscCode { get; set; } = string.Empty;
    public string PaymentMode { get; set; } = string.Empty;
}

public class EmployeeInfotypeRecord
{
    public long Id { get; set; }
    public int EmployeeId { get; set; }
    public int ClientId { get; set; }
    public string EmployeeCode { get; set; } = string.Empty;
    public string EmployeeName { get; set; } = string.Empty;
    public string InfotypeCode { get; set; } = string.Empty;
    public string InfotypeName { get; set; } = string.Empty;
    public string ActionType { get; set; } = string.Empty;
    public DateTime EffectiveFrom { get; set; } = DateTime.Today;
    public DateTime? EffectiveTo { get; set; }
    public string Status { get; set; } = "Active";
    public string DataJson { get; set; } = "{}";
    public string ChangeReason { get; set; } = string.Empty;
    public string CreatedBy { get; set; } = string.Empty;
    public DateTime CreatedAt { get; set; }
}

public class EmployeeAuditTrail
{
    public long Id { get; set; }
    public int EmployeeId { get; set; }
    public string EmployeeCode { get; set; } = string.Empty;
    public string ActionType { get; set; } = string.Empty;
    public string InfotypeCode { get; set; } = string.Empty;
    public string FieldName { get; set; } = string.Empty;
    public string OldValue { get; set; } = string.Empty;
    public string NewValue { get; set; } = string.Empty;
    public DateTime EffectiveFrom { get; set; } = DateTime.Today;
    public string ChangedBy { get; set; } = string.Empty;
    public DateTime ChangedAt { get; set; }
}

public class EmployeeActionRequest
{
    public int EmployeeId { get; set; }
    public string ActionType { get; set; } = "Salary Change";
    public DateTime EffectiveDate { get; set; } = DateTime.Today;
    public string Reason { get; set; } = string.Empty;
    public string Department { get; set; } = string.Empty;
    public string Designation { get; set; } = string.Empty;
    public string Grade { get; set; } = string.Empty;
    public int WorkLocationId { get; set; }
    public string SalaryStructureId { get; set; } = string.Empty;
    public decimal AnnualCtc { get; set; }
    public string SalaryJson { get; set; } = "{}";
}
