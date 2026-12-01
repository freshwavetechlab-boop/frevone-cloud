using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentRepository
{
    // Populate the existing authorized roster in batches. No per-employee mail
    // previews, full message bodies, schema changes or sending occur on this read.
    private static async Task ApplyRosterMailStatusesAsync(MySqlConnection db,int clientId,List<RecruitmentDocumentRosterRow> rows)
    {
        if(rows.Count==0)return;
        var tables=await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('recruitment_document_mail_deliveries','notification_queue','notification_logs')");
        if(tables!=3)return;
        var releases=(await db.QueryAsync<RosterMailRelease>("""
SELECT ReleaseId,RosterId FROM (
 SELECT Id ReleaseId,RosterId,ROW_NUMBER() OVER(PARTITION BY RosterId ORDER BY ReleasedAt DESC,Id DESC) RowNumber
 FROM recruitment_document_roster_releases WHERE ClientId=@ClientId AND RosterId IN @Ids
) latest WHERE RowNumber=1
""",new{ClientId=clientId,Ids=rows.Select(row=>row.Id).ToArray()})).ToDictionary(row=>row.RosterId);
        var keys=new Dictionary<long,string>();
        foreach(var row in rows)
            if(releases.TryGetValue(row.Id,out var release)&&ExcelPayslipRepository.TryEmail(row.Email,out var email))keys[row.Id]=OfferDeliveryKey(release.ReleaseId,email);
        var previous=new Dictionary<string,RosterMailStatusDelivery>();
        if(keys.Count>0)
        {
            var deliveries=await db.QueryAsync<RosterMailStatusDelivery>("""
SELECT d.DeliveryKey,q.Id,q.Status,q.SentAt,q.ErrorMessage,
 (SELECT MAX(log.CreatedAt) FROM notification_logs log WHERE log.QueueId=q.Id AND log.Status='Sent') LastSentAt,
 (SELECT log.Status FROM notification_logs log WHERE log.QueueId=q.Id AND log.Recipient=d.Recipient AND log.Status IN('Bounced','Deferred','Delivered') ORDER BY log.CreatedAt DESC,log.Id DESC LIMIT 1) DeliveryReport
FROM recruitment_document_mail_deliveries d LEFT JOIN notification_queue q ON q.Id=d.QueueId AND q.ClientId=d.ClientId
WHERE d.ClientId=@ClientId AND d.DeliveryKey IN @Keys ORDER BY d.Id DESC
""",new{ClientId=clientId,Keys=keys.Values.Distinct().ToArray()});
            foreach(var delivery in deliveries)previous.TryAdd(delivery.DeliveryKey,delivery);
        }
        foreach(var row in rows)
            ApplyRosterMailStatus(row,keys.TryGetValue(row.Id,out var key)?previous.GetValueOrDefault(key):null);
    }

    internal static void ApplyRosterMailStatus(RecruitmentDocumentRosterRow row,RosterMailStatusDelivery? previous)
    {
        row.CanEmailOffer=false;row.OfferMailSentAtUtc=null;
        if(previous is not null)
        {
            if(previous.SentAt.HasValue||previous.LastSentAt.HasValue||previous.Status=="Sent")
            {
                var sent=previous.SentAt??previous.LastSentAt;
                row.OfferMailSentAtUtc=sent.HasValue?DateTime.SpecifyKind(sent.Value,DateTimeKind.Utc):null;
                row.OfferMailStatus=previous.DeliveryReport=="Bounced"?"Failed":"Sent";
                row.OfferMailMessage=previous.DeliveryReport=="Bounced"?"The email bounced. Review the recipient address before sending a corrected letter."
                    :row.HasUnreleasedChanges?"Already emailed. Use Release only to review and explicitly release a corrected version before emailing it again.":"This offer has already been emailed. It will not be sent again.";
                return;
            }
            if(IsOfferPending(previous.Status))
            {row.OfferMailStatus="Queued";row.OfferMailMessage="Email is already queued or sending. It will not be queued again.";return;}
            if(previous.Status!="Failed")
            {row.OfferMailStatus="Unknown";row.OfferMailMessage="Check the email history; previous delivery cannot be verified.";return;}
        }
        row.OfferMailStatus=previous is null?"Not sent":"Failed";
        if(row.ProfileStatus=="Archived")row.OfferMailMessage="The profile is archived.";
        else if(!ExcelPayslipRepository.TryEmail(row.Email,out _))row.OfferMailMessage="Add a valid email address.";
        else if(row.WorkLocationId is null or <=0)row.OfferMailMessage="Set a work location before emailing.";
        else if(row.DocumentIssues.Count>0)row.OfferMailMessage=string.Join("; ",row.DocumentIssues);
        else
        {
            row.CanEmailOffer=true;
            row.OfferMailMessage=previous is not null?"The previous attempt failed. Email selected will retry it."
                :row.ReleasedAt.HasValue&&!row.HasUnreleasedChanges?"Ready to email the released offer.":"Email selected will release this offer and email it together with the document upload link.";
        }
    }

    internal sealed class RosterMailStatusDelivery: RosterMailQueue
    {
        public string DeliveryKey{get;set;}="";
        public string DeliveryReport{get;set;}="";
    }
}
