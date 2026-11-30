namespace Payroll.API.Models;

public sealed record PayrollValueDefinition(string Token, string Meaning, string Source, string Unit, string Example, string Availability, bool Legacy = false, string? ComponentId = null);
public sealed record PayrollCatalogueComponent(string Id, string Code, string Name, bool Active);
public sealed record PayrollCatalogueRequest(List<PayrollCatalogueComponent> Components, List<string>? IncludedComponentIds = null, string? ExcludeComponentId = null,
    int? ClientId = null, string? TemplateId = null);
public sealed class PayrollSimulationRequest
{
    public string Mode { get; set; } = "Template";
    public int ClientId { get; set; }
    public int? EmployeeId { get; set; }
    public string TemplateId { get; set; } = "";
    public string PayPeriod { get; set; } = "";
    public PayrollReviewSnapshot? Snapshot { get; set; }
    public int? PayrollDays { get; set; }
    public decimal? PresentDays { get; set; }
    public decimal? PayableDays { get; set; }
    public decimal? AnnualCtc { get; set; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingDefault)]
    public bool ReviewedExtraDutyUnits { get; set; }
    public Dictionary<string, decimal> AmountOverrides { get; set; } = [];
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public NamedFormulaInputContext? NamedInputs { get; set; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public List<string>? ClearedComponentIds { get; set; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingDefault)]
    public bool ClearAnnualCtc { get; set; }
    public int? WorkLocationId { get; set; }
    public List<PayrollSimulationLocationInput>? LocationInputs { get; set; }
    // Unsaved source/scope choices are what-if inputs only, never persisted here.
    public List<LocationSalaryBinding>? LocationBindings { get; set; }
    [System.Text.Json.Serialization.JsonIgnore]
    public IReadOnlySet<string>? LocationOperandTokens { get; set; }
}
public sealed record PayrollSimulationLocationInput(int WorkLocationId, decimal PresentDays, decimal PayableDays);
public sealed record PayrollSimulationLocationState(int WorkLocationId, decimal? PresentDays, decimal? PayableDays);
public sealed record PayrollSimulationEmployeeOption(int Id, string Code, string Name, bool IsActive);
public sealed record PayrollSimulationEmployeeRoster(IReadOnlyList<PayrollSimulationEmployeeOption> Items, int Total);
public sealed record PayrollSimulationInput(string Name, decimal? Value, string Source, string Unit);
public sealed record PayrollAttendanceInputEvidence(string SourceKind, string PayPeriod, decimal? WorkingDays,
    decimal? PresentDays, decimal? PayableDays, decimal? WeeklyOffPayableUnits, decimal? HolidayPayableUnits,
    string? CycleStart, string? CycleEnd, bool TemporaryDayOverrides, string PolicyValidationError, string Explanation)
{
    public bool ActualPresenceKnown => PresentDays.HasValue;
}
public sealed record PayrollSimulationIssue(string Severity, string Component, string Message, string Action);
public sealed record PayrollSimulationLocation(int WorkLocationId, string WorkLocationName, string TemplateId);
public sealed record PayrollSimulationLine(string Code, string Name, string Category, string Formula, string Substituted, decimal Raw, decimal Monthly, decimal Earned, bool ProRata, string Source, string Rounding, Dictionary<string, decimal> Inputs)
{
    [System.Text.Json.Serialization.JsonIgnore(Condition=System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<PayrollLocationComponentPart>? LocationParts { get; init; }
    public decimal? UnroundedEarned { get; init; }
    public string ComponentId { get; init; } = "";
    public string CalculationType { get; init; } = "";
    public string BaseComponent { get; init; } = "";
    public string PayType { get; init; } = "";
    public decimal? DailyRate { get; init; }
    public bool AmountOverride { get; init; }
    public decimal? MonthlyTarget { get; init; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public NamedFormulaInputContext? NamedOperands { get; init; }
    [System.Text.Json.Serialization.JsonIgnore(Condition=System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public Dictionary<string,NamedFormulaInputContext>? NamedOperandParts {get;init;}
}
public sealed record PayrollFormulaWorkbookRequest(int ClientId, string PayPeriod, List<int> EmployeeIds)
{
    public bool IncludeLocationParts { get; init; }
    public int WorkLocationId { get; init; }
    public string AttendanceContextVersion { get; init; } = "";
    public string AttendancePolicyBatchId {get;init;}="";
    public List<int> AttendanceGroupIds {get;init;}=[];
}
public sealed record PayrollFormulaWorkbookEmployee(int EmployeeId,string EmployeeCode,string EmployeeName,PayrollSimulationResult Calculation,bool ReviewedExtraDutyUnits=false)
{
    public PayrollFormulaWorkbookLocation? Location { get; init; }
    [System.Text.Json.Serialization.JsonIgnore(Condition=System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public NamedFormulaInputContext? NamedInputs { get; init; }
}
public sealed record PayrollFormulaWorkbookLocation(string Key, string AssignmentId, int WorkLocationId, string WorkLocationName,
    string RulesHash, string ContextVersion, string InputVersion);
public sealed class PayrollSimulationResult
{
    public int ClientId { get; set; }
    public int? EmployeeId { get; set; }
    public string PayPeriod { get; set; } = "";
    public PayrollLocationPartPeriod? LocationAllocations { get; set; }
    public string Mode { get; set; } = "";
    public PayrollAttendanceInputEvidence? AttendanceEvidence { get; set; }
    public string TemplateId { get; set; } = "";
    public string Employee { get; set; } = "";
    public string EmployeeCode { get; set; } = "";
    public string EmployeeName { get; set; } = "";
    public int WorkLocationId { get; set; }
    public string WorkLocationName { get; set; } = "";
    public List<PayrollSimulationLocation> Locations { get; set; } = [];
    public bool Complete => Issues.All(i => i.Severity != "Error");
    public List<PayrollSimulationIssue> Issues { get; set; } = [];
    public List<PayrollSimulationInput> Inputs { get; set; } = [];
    public List<PayrollSimulationLine> Lines { get; set; } = [];
    public decimal? Gross { get; set; }
    public decimal? Deductions { get; set; }
    public decimal? Benefits { get; set; }
    public decimal? Net { get; set; }
    public string Coverage { get; set; } = "";
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public Dictionary<string, decimal?>? ComponentInputs { get; set; }
    public List<string> LocationComponentIds { get; set; } = [];
    public List<PayrollSimulationLocationState> LocationInputs { get; set; } = [];
}
