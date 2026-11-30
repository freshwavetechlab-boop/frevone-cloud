namespace Payroll.API.Models;

public class WorkLocation
{
    public int Id { get; set; }
    public int ClientId { get; set; }
    public string ClientName { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string Address { get; set; } = string.Empty;
    public string City { get; set; } = string.Empty;
    public string State { get; set; } = string.Empty;
    // Stored in the existing client location-rule document, not a new column.
    // Null on an older write preserves the current master classification.
    public string? SalaryCityCategory { get; set; }
    public string? SalaryCityCategoryError { get; set; }
    public string PostalCode { get; set; } = string.Empty;
    public string Gstin { get; set; } = string.Empty;
    public bool IsPrimary { get; set; }
    public bool IsActive { get; set; } = true;
}
