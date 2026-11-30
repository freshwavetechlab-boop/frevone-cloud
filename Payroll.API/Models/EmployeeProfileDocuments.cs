namespace Payroll.API.Models;

public sealed class EmployeeProfileDocuments
{
    public IReadOnlyList<AttachmentFieldConfiguration> Configurations { get; init; } = [];
    public IReadOnlyList<EmployeeProfileDocumentAttachment> Attachments { get; init; } = [];
}

public class EmployeeProfileDocumentAttachment : EntityAttachment
{
    // Display grouping never changes the attachment's original field, entity or public ID.
    public long DisplayFieldConfigurationId { get; set; }
    public bool FromOfferDocuments { get; set; }
    public bool ReadOnly { get; set; }
}
