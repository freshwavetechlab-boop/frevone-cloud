using Dapper;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class CommunicationRepository
{
    public async Task<(byte[]? Bytes,AttachmentFileHandle? Handle,string FileName,string ContentType)> MailboxContentAsync(AuthUser user,string source,long id,string contentKey,AttachmentRepository attachments,CancellationToken token,CommunicationMailboxScope? scope=null)
    {
        var message=await MailboxMessageAsync(user,source,id,scope);
        var file=message.Attachments.FirstOrDefault(file=>file.ContentKey==contentKey)??throw new UnauthorizedAccessException();
        if(contentKey.StartsWith("entity:",StringComparison.Ordinal))
        {
            var opened=await attachments.OpenMailboxAttachmentAsync(file.EntityAttachmentId,source,id,token);
            if(opened.Attachment is null||opened.Handle is null)throw new InvalidOperationException("This saved attachment is deleted or unavailable from secure storage.");
            return(null,opened.Handle,opened.Attachment.OriginalFileName,opened.Attachment.DetectedMimeType);
        }
        if(contentKey.StartsWith("release:",StringComparison.Ordinal)&&source=="Outgoing")
        {
            await using var db=Db();await db.OpenAsync(token);
            var release=await db.QuerySingleOrDefaultAsync<MailboxPdf>("SELECT r.ClientId,r.PdfBytes,r.PdfHash,r.FileName FROM recruitment_document_roster_releases r WHERE r.Id=@Release AND (EXISTS(SELECT 1 FROM recruitment_document_mail_deliveries d WHERE d.QueueId=@Queue AND d.ReleaseId=r.Id AND d.ClientId=r.ClientId AND d.RosterId=r.RosterId) OR EXISTS(SELECT 1 FROM communication_mailbox_queue_releases q WHERE q.QueueId=@Queue AND q.ReleaseId=r.Id AND q.PdfHash=r.PdfHash))",new{Release=file.Id,Queue=id})??throw new UnauthorizedAccessException();
            var bytes = await RecruitmentDocumentRepository.MaterializeOfferPdfAsync(db, file.Id, release.ClientId, release.PdfBytes, release.PdfHash);
            return(bytes,null,RecruitmentDocumentRepository.SafeFileName(release.FileName),"application/pdf");
        }
        throw new InvalidOperationException("This attachment cannot be opened.");
    }
    private sealed class MailboxPdf{public int ClientId{get;set;}public byte[] PdfBytes{get;set;}=[];public string PdfHash{get;set;}="";public string FileName{get;set;}="";}
}
