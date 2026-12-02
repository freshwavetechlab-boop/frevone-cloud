namespace Payroll.API.Models;

// Constructed by an authenticated module adapter, never bound from a mailbox request.
public sealed record CommunicationMailboxScope(string Type,long Id,int ClientId,long CandidateId,string CandidateEmail);
public sealed record EmployeeEssLinkDelivery(string Status, DateTime? SentAtUtc);
public sealed record CommunicationMailboxFolder(string Name,int Total,int Unread);
public sealed record CommunicationMailboxRecipient(string Email,string DisplayName,string Source);
public sealed class CommunicationMailboxSetup
{
    public string FromAddress{get;set;}="";public string FromName{get;set;}="";
    public bool DeliveryEnabled{get;set;}public bool DeliveryPaused{get;set;}public bool ImapEnabled{get;set;}public bool SettingsConfigured{get;set;}
    public bool CanCompose{get;set;}public bool CanSync{get;set;}
    public DateTime? LastSyncAtUtc{get;set;}public string? SyncError{get;set;}public long? AttachmentFieldConfigurationId{get;set;}
    public List<CommunicationMailboxFolder> Folders{get;set;}=[];
}
public sealed class CommunicationMailboxQuery
{
    public string Folder{get;set;}="Inbox";public int Page{get;set;}=1;public int PageSize{get;set;}=25;public string? Search{get;set;}
    public bool UnreadOnly{get;set;}public bool StarredOnly{get;set;}public string? FromDate{get;set;}public string? ToDate{get;set;}public string? Status{get;set;}
}
public sealed class CommunicationMailboxMessage
{
    public long Id{get;set;}public string Source{get;set;}="";public string ThreadKey{get;set;}="";public string MessageId{get;set;}="";
    public string Subject{get;set;}="";public string Preview{get;set;}="";public string FromAddress{get;set;}="";public string FromName{get;set;}="";
    public List<string> ToAddresses{get;set;}=[];public List<string> CcAddresses{get;set;}=[];public List<string> BccAddresses{get;set;}=[];
    public string Status{get;set;}="";public DateTime DateUtc{get;set;}public bool IsRead{get;set;}public bool IsStarred{get;set;}public bool IsArchived{get;set;}
    public string Direction{get;set;}="Inbound";public string? AttachmentStatus{get;set;}public string? AttachmentError{get;set;}public string? BodyStatus{get;set;}public int ExpectedAttachmentCount{get;set;}
    public bool HasAttachments{get;set;}public int AttachmentCount{get;set;}public string Body{get;set;}="";public string BodyText{get;set;}="";
    public Dictionary<string,string> Headers{get;set;}=[];public string InReplyTo{get;set;}="";public List<string> References{get;set;}=[];
    public List<CommunicationMailboxAttachment> Attachments{get;set;}=[];
}
public sealed class CommunicationMailboxAttachment:CommunicationMessageAttachment
{
    public string ContentKey{get;set;}="";public string MessageSource{get;set;}="";
    public bool IsOriginal{get;set;}
    public string Status{get;set;}="Saved";public string? Error{get;set;}
}
public sealed record CommunicationMailboxPage(List<CommunicationMailboxMessage> Items,int Total,int Page,int PageSize);
public sealed record CommunicationMailboxThread(string ThreadKey,List<CommunicationMailboxMessage> Messages);
public sealed class CommunicationMailboxStateRequest{public bool? IsRead{get;set;}public bool? IsStarred{get;set;}public bool? IsArchived{get;set;}}
public sealed record CommunicationMailboxSource(string Kind,long Id);
public sealed class CreateCommunicationMailboxDraft
{
    public string Mode{get;set;}="New";public CommunicationMailboxSource? Source{get;set;}
    public List<string>? To{get;set;}public List<string>? Cc{get;set;}public List<string>? Bcc{get;set;}public string? Subject{get;set;}public string? Body{get;set;}
}
public class SaveCommunicationMailboxDraft
{
    public List<string> To{get;set;}=[];public List<string> Cc{get;set;}=[];public List<string> Bcc{get;set;}=[];
    public string Subject{get;set;}="";public string Body{get;set;}="";public int Revision{get;set;}
}
public sealed class CommunicationMailboxDraft:SaveCommunicationMailboxDraft
{
    public long Id{get;set;}public string Mode{get;set;}="New";public CommunicationMailboxSource? Source{get;set;}
    public string Status{get;set;}="Draft";public DateTime UpdatedAtUtc{get;set;}public long? AttachmentFieldConfigurationId{get;set;}
    public List<CommunicationMailboxAttachment> Attachments{get;set;}=[];
}
public sealed record SendCommunicationMailboxDraft(string RequestId,int Revision);
public sealed record CommunicationMailboxSendResult(long QueueId,long ConversationId,long DraftId,string Status);
