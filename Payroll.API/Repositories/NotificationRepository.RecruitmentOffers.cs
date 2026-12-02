using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using Dapper;
using MimeKit;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class NotificationRepository
{
    internal const string RosterOfferEvent="RECRUITMENT_ROSTER.OFFER_SEND";
    // An older worker must not send an offer while silently omitting its PDF.
    internal const string RosterOfferPending="RosterOfferPending";
    internal const string RosterOfferRetry="RosterOfferRetry";

    internal static (string Subject,string BodyHtml) PrepareReleasedOfferEmail(NotificationTemplate template,
        RecruitmentOfferMailItem item,string client,string location,string organization,string offerNumber,string joiningDate,string positionTitle="",string candidateFirstName="")
    {
        if(!template.IsActive || !ExcelPayslipRepository.TryEmail(item.Email,out _))throw new InvalidOperationException("An active offer email template and one valid recipient are required.");
        var values=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase){["candidateName"]=item.CandidateName,["candidateFirstName"]=candidateFirstName,["candidateCode"]=item.CandidateCode,["clientName"]=client,["workLocation"]=location,["organizationName"]=organization,["offerNumber"]=offerNumber,["joiningDate"]=joiningDate,["recipientEmail"]=item.Email,["positionTitle"]=positionTitle,["employeeName"]=item.CandidateName,["employeeFirstName"]=candidateFirstName,["designation"]=positionTitle};
        var subject=Regex.Replace(WebUtility.HtmlDecode(Render(template.SubjectTemplate,values)),@"[\r\n\t]+"," ").Trim();
        if(subject.Length is <1 or >500)throw new InvalidOperationException("The rendered offer email subject must contain 1 to 500 characters. Shorten the subject or its inserted fields.");
        var body=template.IsHtml?Render(template.BodyTemplate,values):"<p>"+Render(WebUtility.HtmlEncode(template.BodyTemplate),values).Replace("\r\n","\n").Replace("\n","<br />")+"</p>";
        return(subject,body);
    }

    private static async Task ConfigureCommunicationEmailThreadAsync(MySqlConnection db,NotificationQueueItem row,MimeMessage message)
    {
        if(await ApplyMailboxReplyHeadersAsync(db,row,message))return;
        if(!await CommunicationRepository.MailTableExistsAsync(db,"employee_communication_messages"))return;
        var previous=await db.ExecuteScalarAsync<string>("""
SELECT log.ProviderMessageId FROM employee_communication_messages currentMessage
JOIN employee_communication_messages previousMessage ON previousMessage.ConversationId=currentMessage.ConversationId AND previousMessage.Id<currentMessage.Id AND previousMessage.Direction='Outbound'
JOIN notification_logs log ON log.QueueId=previousMessage.EmailQueueId AND log.Status='Sent' AND log.ProviderMessageId<>''
WHERE currentMessage.EmailQueueId=@Id ORDER BY previousMessage.Id DESC,log.Id DESC LIMIT 1
""",new{row.Id});
        if(string.IsNullOrWhiteSpace(previous)||previous.IndexOfAny(['\r','\n'])>=0)return;
        message.InReplyTo=previous.Trim('<','>');message.References.Add(previous.Trim('<','>'));
    }

    private static async Task AttachReleasedOfferAsync(MySqlConnection db,NotificationQueueItem row,BodyBuilder builder)
    {
        if(!long.TryParse(row.ResourceId,out var id))throw new InvalidOperationException("The queued offer source is invalid.");
        var stored=await db.QuerySingleOrDefaultAsync<ReleasedOfferAttachment>("""
SELECT d.Id,d.ClientId,d.RosterId,d.ReleaseId,d.QueueId,d.Recipient,d.PdfHash,d.FileName,d.CcJson,d.BccJson,d.AttachmentIdsJson,
 r.PdfHash ReleasePdfHash,r.PdfBytes,r.ClientId ReleaseClientId,r.RosterId ReleaseRosterId
FROM recruitment_document_mail_deliveries d JOIN recruitment_document_roster_releases r ON r.Id=d.ReleaseId
WHERE d.Id=@Id AND d.QueueId=@QueueId AND d.ClientId=@ClientId
""",new{Id=id,QueueId=row.Id,row.ClientId});
        if(stored is null)throw new InvalidOperationException("The queued released offer is unavailable.");
        var actualAttachments=(await db.QueryAsync<long>("SELECT EntityAttachmentId FROM notification_queue_attachments WHERE QueueId=@Id ORDER BY EntityAttachmentId",new{row.Id})).ToArray();
        var expectedAttachments=string.IsNullOrWhiteSpace(stored.AttachmentIdsJson)?[]:JsonSerializer.Deserialize<long[]>(stored.AttachmentIdsJson)??[];
        if(!actualAttachments.SequenceEqual(expectedAttachments.Order()))throw new InvalidOperationException("The queued offer attachment list failed its integrity check.");
        var generated = stored.PdfBytes.Length == 0
            ? await RecruitmentDocumentRepository.MaterializeOfferPdfAsync(db, stored.ReleaseId, stored.ReleaseClientId, stored.PdfBytes, stored.ReleasePdfHash)
            : null;
        AttachVerifiedReleasedOffer(builder,row,stored,generated);
    }

    internal static void AttachVerifiedReleasedOffer(BodyBuilder builder,NotificationQueueItem row,ReleasedOfferAttachment stored, byte[]? generated = null)
    {
        var recipients=ReadEmailArray(row.ToJson);
        var bytes = generated ?? stored.PdfBytes;
        if(row.EventCode!=RosterOfferEvent || row.ResourceType!="RecruitmentRosterOffer" || row.ResourceId!=stored.Id.ToString()
            || stored.QueueId!=row.Id || stored.ClientId!=row.ClientId || stored.ReleaseClientId!=stored.ClientId || stored.ReleaseRosterId!=stored.RosterId
            || recipients.Count!=1 || !recipients[0].Equals(stored.Recipient,StringComparison.OrdinalIgnoreCase)
            || !ExcelPayslipRepository.TryEmail(stored.Recipient,out _) || !SameOfferAddresses(row.CcJson,stored.CcJson) || !SameOfferAddresses(row.BccJson,stored.BccJson)
            || bytes.Length is <8 or >10*1024*1024 || !bytes.AsSpan(0,5).SequenceEqual("%PDF-"u8)
            || stored.PdfHash!=stored.ReleasePdfHash || generated is null && Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant()!=stored.PdfHash)
            throw new InvalidOperationException("The queued offer recipient or released PDF failed its integrity check.");
        builder.Attachments.Add(RecruitmentDocumentRepository.SafeFileName(stored.FileName),bytes,new ContentType("application","pdf"));
        EmbedExcelPayslipImages(builder);
    }

    private static bool SameOfferAddresses(string? actual,string? expected)
    {
        try{return CommunicationRepository.MailAddressJson(actual).Order(StringComparer.OrdinalIgnoreCase).SequenceEqual(CommunicationRepository.MailAddressJson(expected).Order(StringComparer.OrdinalIgnoreCase),StringComparer.OrdinalIgnoreCase);}
        catch(JsonException){return false;}
    }

    internal sealed class ReleasedOfferAttachment
    {
        public long Id{get;set;}public int ClientId{get;set;}public long RosterId{get;set;}public long ReleaseId{get;set;}public long QueueId{get;set;}
        public string Recipient{get;set;}="";public string PdfHash{get;set;}="";public string ReleasePdfHash{get;set;}="";public string FileName{get;set;}="";public byte[] PdfBytes{get;set;}=[];public int ReleaseClientId{get;set;}public long ReleaseRosterId{get;set;}
        public string? CcJson{get;set;}public string? BccJson{get;set;}public string? AttachmentIdsJson{get;set;}
    }
}
