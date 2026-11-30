using System.Text.Json.Serialization;

namespace Payroll.API.Models;

// Mapping suggestions accept structure only. Employee values and workbook rows
// have no place in this contract and cannot enter a provider prompt.
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed class EmployeeBulkMappingRequest
{
    // Selected-client middleware supplies this scope after validating the query.
    public int? ClientId { get; set; }
    public string? SalaryTemplateId { get; set; }
    public List<EmployeeBulkMappingColumn> Columns { get; set; } = [];
    public List<EmployeeBulkMappingPair> CurrentMappings { get; set; } = [];
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed class EmployeeBulkMappingColumn
{
    public int ColumnIndex { get; set; }
    public string SourceHeader { get; set; } = "";
    public bool HasNumbers { get; set; }
    public bool HasText { get; set; }
    public bool HasFormula { get; set; }
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed class EmployeeBulkMappingPair
{
    public string TargetCode { get; set; } = "";
    public int ColumnIndex { get; set; }
}

public sealed record EmployeeBulkMappingSuggestion(string TargetCode, int ColumnIndex, double Confidence, string Reason);
public sealed record EmployeeBulkMappingResult(IReadOnlyList<EmployeeBulkMappingSuggestion> Suggestions, string Method, string Model, string Message);
internal sealed record EmployeeBulkMappingTarget(string Code, string Label, string Type, IReadOnlyList<string> Aliases, bool SalaryInput = false);
