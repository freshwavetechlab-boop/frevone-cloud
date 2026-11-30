namespace Payroll.API.Models;

// Client salary entitlement rules. These are separate from tax HRA exemption
// classification and statutory rule versions.
public sealed class LocationSalaryRulesDocument
{
    public int SchemaVersion { get; set; } = 1;
    public int ClientId { get; set; }
    public long Revision { get; set; }
    public bool FormulaRulesEnabled { get; set; }
    public List<LocationSalaryLocation> Locations { get; set; } = [];
    public List<LocationSalaryRule> Rules { get; set; } = [];
    public List<LocationSalaryBinding> Bindings { get; set; } = [];
    public DateTime? UpdatedAtUtc { get; set; }
    public string UpdatedBy { get; set; } = "";
}

public sealed class LocationSalaryLocation
{
    public int WorkLocationId { get; set; }
    public string CityCategory { get; set; } = "";
}

public sealed class LocationSalaryRule
{
    public string Id { get; set; } = "";
    public string ComponentId { get; set; } = "";
    public int? WorkLocationId { get; set; }
    public string? CityCategory { get; set; }
    public string CalculationType { get; set; } = "MonthlyAmount";
    public decimal? Value { get; set; }
    public string? Formula { get; set; }
    public string? BaseComponentCode { get; set; }
    public bool Active { get; set; } = true;
}

public sealed class LocationSalaryBinding
{
    public string TemplateId { get; set; } = "";
    public string ComponentId { get; set; } = "";
    public string Source { get; set; } = "Template";
    public string Scope { get; set; } = "PerLocation";
}

public sealed class SaveLocationSalaryRulesRequest
{
    public long ExpectedRevision { get; set; }
    public bool FormulaRulesEnabled { get; set; }
    public List<LocationSalaryLocation> Locations { get; set; } = [];
    public List<LocationSalaryRule> Rules { get; set; } = [];
    public List<LocationSalaryBinding> Bindings { get; set; } = [];
}

public sealed record ResolvedLocationSalaryRule(LocationSalaryRule Rule, string CityCategory);
