namespace Payroll.API.Models;

public sealed class CommunicationMailboxNotification
{
    public long Id { get; set; }
    public string Subject { get; set; } = "";
    public string FromAddress { get; set; } = "";
    public string FromName { get; set; } = "";
    public DateTime ReceivedAtUtc { get; set; }
    public string? ContextType { get; set; }
    public long? ContextId { get; set; }
    public int? ClientId { get; set; }
}

public sealed record CommunicationMailboxNotificationPage(List<CommunicationMailboxNotification> Items, int Total, int Offset, int Limit);
