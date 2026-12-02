using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentRepository
{
    private static Task<RosterMailQueue?> PreviousRosterMailAsync(MySqlConnection db,MySqlTransaction tx,int clientId,string key)=>
        db.QueryFirstOrDefaultAsync<RosterMailQueue>("""
SELECT q.*,(SELECT MAX(l.CreatedAt) FROM notification_logs l WHERE l.QueueId=q.Id AND l.Status='Sent') LastSentAt
FROM recruitment_document_mail_deliveries d LEFT JOIN notification_queue q ON q.Id=d.QueueId AND q.ClientId=d.ClientId
WHERE d.ClientId=@ClientId AND d.DeliveryKey=@Key ORDER BY d.Id DESC LIMIT 1
""",new{ClientId=clientId,Key=key},tx);

    internal static bool ApplyPreviousRosterMail(RecruitmentOfferMailItem item,RosterMailQueue? previous,bool retryFailed)
    {
        if(previous is null)return false;
        if(previous.SentAt.HasValue||previous.LastSentAt.HasValue||previous.Status=="Sent")
        {item.Status="Skipped";item.DeliveryStatus="Sent";item.Message="This offer has already been emailed. It will not be sent again.";return true;}
        if(IsOfferPending(previous.Status))
        {item.Status="Skipped";item.DeliveryStatus="Queued";item.Message="This offer is already queued. It will not be queued again.";return true;}
        if(previous.Status=="Failed"&&retryFailed)return false;
        item.Status=previous.Status=="Failed"?"Failed":"Unknown";
        item.Message=previous.Status=="Failed"?"The previous email failed. Select this row to retry it.":"Previous delivery cannot be verified. Check the email history before retrying.";
        return true;
    }

    private async Task<List<RecruitmentOfferMailItem>> ReviewReleaseAndEmailAsync(MySqlConnection db,MySqlTransaction tx,int clientId,RecruitmentOfferMailRequest request,AuthUser user)
    {
        var items=await ReviewOfferMailAsync(db,tx,clientId,request,user);
        if(!request.ReleaseBeforeSend)return items;
        var signature=request.ApplySignature?await db.ExecuteScalarAsync<string>("SELECT Sha256 FROM recruitment_document_signing_assets WHERE ClientId=@ClientId",new{ClientId=clientId},tx):"";
        var candidates=items.Where(item=>item.Status=="Not released"||item.Status=="Ready"&&(request.ApplySignature&&string.IsNullOrWhiteSpace(signature)||item.ReleasedSignatureHash!=(signature??""))).ToList();
        if(candidates.Count==0)return items;
        var check=await PreflightReleaseInTransactionAsync(db,tx,clientId,new(){Ids=candidates.Select(item=>item.RosterId).ToList(),ApplySignature=request.ApplySignature,Revisions=request.Revisions},user);
        foreach(var item in candidates)
        {
            var row=check.Items.Single(result=>result.RosterId==item.RosterId);
            item.Revision=row.Revision;
            if(row.Ready&&check.Issues.Count==0)
            {item.Status="Ready";item.NeedsRelease=true;item.Message="The PDF will be generated from these details and attached to the email.";}
            else
            {item.Status="Needs details";item.Message=string.Join(" ",check.Issues.Concat(row.Issues));}
        }
        return items;
    }
}
