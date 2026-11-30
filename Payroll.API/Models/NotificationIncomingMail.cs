namespace Payroll.API.Models;

public sealed partial class NotificationIncomingMail
{
    public string FromName { get; set; } = "";
    public string Direction { get; set; } = "Inbound";
    public string FolderName { get; set; } = "INBOX";
    public string BodyHtml { get; set; } = "";
    public string ToJson { get; set; } = "[]";
    public string CcJson { get; set; } = "[]";
    public string BccJson { get; set; } = "[]";
    public string ReferencesJson { get; set; } = "[]";
    public string InReplyTo { get; set; } = "";
    public uint UidValidity { get; set; }
    public uint ImapUid { get; set; }
    public string BodyStatus { get; set; } = "Legacy";
    public string AttachmentStatus { get; set; } = "Legacy";
    public string AttachmentError { get; set; } = "";
    public int ExpectedAttachmentCount { get; set; }
    public int ImportAttempts { get; set; }
    public List<NotificationIncomingAttachment> Attachments { get; set; } = [];
}

public sealed class NotificationIncomingAttachment
{
    public long Id { get; set; }
    public long IncomingMailId { get; set; }
    public string PartKey { get; set; } = "";
    public long? EntityAttachmentId { get; set; }
    public Guid? PublicId { get; set; }
    public string FileName { get; set; } = "";
    public string MimeType { get; set; } = "";
    public long SizeBytes { get; set; }
    public string ContentId { get; set; } = "";
    public string Status { get; set; } = "Pending";
    public string Error { get; set; } = "";
}
