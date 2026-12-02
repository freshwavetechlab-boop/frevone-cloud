using System.Text.Json;
using Dapper;
using MimeKit;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class NotificationRepository
{
    private static async Task AttachMailboxFilesAsync(MySqlConnection db,NotificationQueueItem row,BodyBuilder builder)
    {
        var saved=await db.QuerySingleOrDefaultAsync<MailboxEnvelope>("SELECT m.Subject,m.Body BodyHtml,m.ToJson,m.CcJson,m.BccJson,m.Id FROM employee_communication_messages m JOIN communication_mailbox_drafts d ON d.SentQueueId=m.EmailQueueId AND CAST(d.Id AS CHAR)=@Resource WHERE m.EmailQueueId=@Queue AND m.Direction='Outbound'",new{Resource=row.ResourceId,Queue=row.Id})??throw new InvalidOperationException("The saved mailbox message is unavailable.");
        if(saved.Subject!=row.Subject||saved.BodyHtml!=row.BodyHtml||!MailboxAddressesMatch(saved.ToJson,row.ToJson)||!MailboxAddressesMatch(saved.CcJson,row.CcJson)||!MailboxAddressesMatch(saved.BccJson,row.BccJson))throw new InvalidOperationException("The queued mailbox recipients or content changed after send. Delivery stopped.");
        var expected=(await db.QueryAsync<long>("SELECT EntityAttachmentId FROM employee_communication_message_attachments WHERE MessageId=@Id ORDER BY EntityAttachmentId",new{saved.Id})).ToArray();
        var actual=(await db.QueryAsync<long>("SELECT EntityAttachmentId FROM notification_queue_attachments WHERE QueueId=@Id ORDER BY EntityAttachmentId",new{row.Id})).ToArray();
        if(!expected.SequenceEqual(actual))throw new InvalidOperationException("The queued mailbox attachment list changed after send. Delivery stopped.");
        var expectedPdfs=(await db.QueryAsync<(long ReleaseId,long SourceQueueId)>("SELECT CAST(SUBSTRING(file.ContentKey,9) AS SIGNED) ReleaseId,file.SourceId SourceQueueId FROM communication_mailbox_draft_files file JOIN communication_mailbox_drafts draft ON draft.Id=file.DraftId WHERE draft.SentQueueId=@Id AND file.ContentKey LIKE 'release:%' ORDER BY ReleaseId",new{row.Id})).ToArray();
        var copiedPdfs=(await db.QueryAsync<(long ReleaseId,long SourceQueueId)>("SELECT ReleaseId,SourceQueueId FROM communication_mailbox_queue_releases WHERE QueueId=@Id ORDER BY ReleaseId",new{row.Id})).ToArray();
        if(!expectedPdfs.SequenceEqual(copiedPdfs))throw new InvalidOperationException("The original forwarded PDF attachment list changed after send. Delivery stopped.");
        if(expectedPdfs.Length==0)return;
        var releases=(await db.QueryAsync<MailboxPdfCopy>("SELECT r.Id,r.ClientId,r.PdfBytes,r.PdfHash,r.FileName,c.PdfHash SavedHash FROM communication_mailbox_queue_releases c JOIN recruitment_document_roster_releases r ON r.Id=c.ReleaseId WHERE c.QueueId=@Id ORDER BY c.ReleaseId",new{row.Id})).ToArray();
        if(releases.Length!=expectedPdfs.Length)throw new InvalidOperationException("An original forwarded PDF is unavailable. Delivery stopped.");
        foreach(var release in releases)
        {
            if(release.PdfHash!=release.SavedHash)throw new InvalidOperationException("An original forwarded PDF failed its integrity check. Delivery stopped.");
            var bytes = await RecruitmentDocumentRepository.MaterializeOfferPdfAsync(db, release.Id, release.ClientId, release.PdfBytes, release.PdfHash);
            builder.Attachments.Add(RecruitmentDocumentRepository.SafeFileName(release.FileName),bytes,new ContentType("application","pdf"));
        }
    }
    private static bool MailboxAddressesMatch(string expected,string actual)=>CommunicationRepository.MailAddressJson(expected).SequenceEqual(CommunicationRepository.MailAddressJson(actual),StringComparer.OrdinalIgnoreCase);

    private static async Task<bool> ApplyMailboxReplyHeadersAsync(MySqlConnection db,NotificationQueueItem row,MimeMessage message)
    {
        if(row.EventCode!=CommunicationRepository.MailboxSendEvent)return false;
        var source=await db.QuerySingleOrDefaultAsync<MailboxSource>("SELECT Mode,SourceKind,SourceId FROM communication_mailbox_drafts WHERE SentQueueId=@Id",new{row.Id});
        if(source is null||source.Mode is not("Reply" or "ReplyAll"))return true;
        string? original=null;List<string> references=[];
        if(source.SourceKind=="Incoming")
        {
            var incoming=await db.QuerySingleOrDefaultAsync<MailboxReplySource>("SELECT MessageId,ReferencesJson FROM notification_incoming_mail WHERE Id=@Id",new{Id=source.SourceId});
            original=incoming?.MessageId;if(incoming is not null)references=CommunicationRepository.MailAddressJson(incoming.ReferencesJson);
        }
        else original=await db.ExecuteScalarAsync<string>("SELECT ProviderMessageId FROM notification_logs WHERE QueueId=@Id AND Status='Sent' AND ProviderMessageId<>'' ORDER BY Id DESC LIMIT 1",new{Id=source.SourceId});
        if(string.IsNullOrWhiteSpace(original)||original.IndexOfAny(['\r','\n'])>=0)return true;
        message.InReplyTo=original.Trim('<','>');foreach(var value in references.Append(original).Distinct(StringComparer.Ordinal))if(value.Length<=998&&value.IndexOfAny(['\r','\n'])<0)message.References.Add(value.Trim('<','>'));return true;
    }
    private sealed class MailboxEnvelope{public long Id{get;set;}public string Subject{get;set;}="";public string BodyHtml{get;set;}="";public string ToJson{get;set;}="[]";public string CcJson{get;set;}="[]";public string BccJson{get;set;}="[]";}
    private sealed class MailboxPdfCopy{public long Id{get;set;}public int ClientId{get;set;}public byte[] PdfBytes{get;set;}=[];public string PdfHash{get;set;}="";public string SavedHash{get;set;}="";public string FileName{get;set;}="";}
    private sealed class MailboxSource{public string Mode{get;set;}="";public string? SourceKind{get;set;}public long? SourceId{get;set;}}
    private sealed class MailboxReplySource{public string MessageId{get;set;}="";public string? ReferencesJson{get;set;}}
}
