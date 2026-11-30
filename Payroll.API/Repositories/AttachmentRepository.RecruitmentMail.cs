using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class AttachmentRepository
{
    private static bool CanUseRecruitmentMailDraft(AuthUser user,int clientId)=>
        user.Id>0&&user.IsActive&&!user.MustChangePassword&&SelectedClientAccess.Allows(user,clientId)
        &&(!user.ClientId.HasValue||user.ClientId==clientId)&&RecruitmentPermissions.Has(user,"recruitment.offer.issue");

    private async Task<bool> IsRecruitmentMailDraftAsync(long id)
    {
        await using var db=Connection();await db.OpenAsync();
        if(!await CommunicationRepository.MailTableExistsAsync(db,"recruitment_offer_mail_drafts"))return false;
        return await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM recruitment_offer_mail_drafts WHERE DraftId=@Id)",new{Id=id});
    }

    private async Task<bool> CanReadRecruitmentMailDraftAsync(AuthUser user,long id,int clientId)
    {
        if(!CanUseRecruitmentMailDraft(user,clientId))return false;
        await using var db=Connection();await db.OpenAsync();
        var own=await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_offer_mail_drafts r JOIN employee_communication_drafts d ON d.Id=r.DraftId AND d.ClientId=r.ClientId WHERE r.DraftId=@Id AND r.ClientId=@Client AND r.ActorUserId=@Actor AND d.Status='Draft'",new{Id=id,Client=clientId,Actor=user.Id});
        if(own>0)return true;
        var contexts=await db.QueryAsync<RecruitmentDraftContext>("""
SELECT DISTINCT cv.RosterId,cv.OfferId FROM entity_attachments a
JOIN employee_communication_message_attachments ma ON ma.EntityAttachmentId=a.id
JOIN employee_communication_messages m ON m.Id=ma.MessageId
JOIN employee_communication_conversations cv ON cv.Id=m.ConversationId AND cv.ClientId=a.client_id
WHERE a.entity_type='EMPLOYEE_COMMUNICATION_DRAFT' AND a.entity_id=@Id AND a.client_id=@Client AND cv.EmployeeId IS NULL
""",new{Id=id,Client=clientId});
        return await CanReadRecruitmentMailContextsAsync(db,user,clientId,contexts);
    }

    private static async Task<bool> CanReadRecruitmentMailContextsAsync(MySqlConnection db,AuthUser user,int clientId,IEnumerable<RecruitmentDraftContext> contexts)
    {
        foreach(var context in contexts)
        {
            if(context.RosterId.HasValue)
            {
                var row=await db.QuerySingleOrDefaultAsync<RecruitmentDraftLocation>("SELECT WorkLocationId FROM recruitment_document_roster WHERE Id=@Id AND ClientId=@Client",new{Id=context.RosterId,Client=clientId});
                if(row is not null&&await RecruitmentAccessScope.CanAccessWorkLocationIdAsync(db,user,clientId,row.WorkLocationId))return true;
            }
            else if(context.OfferId.HasValue)
            {
                var row=await db.QuerySingleOrDefaultAsync<RecruitmentDraftLocation>("""
SELECT NULLIF(p.BranchId,0) WorkLocationId,a.Id ApplicationId FROM recruitment_offers o JOIN recruitment_candidate_applications a ON a.Id=o.ApplicationId
JOIN recruitment_open_positions p ON p.Id=a.PositionId WHERE o.Id=@Id AND a.ClientId=@Client
""",new{Id=context.OfferId,Client=clientId});
                if(row is not null&&await RecruitmentAccessScope.CanAccessWorkLocationIdAsync(db,user,clientId,row.WorkLocationId)
                    &&(await RecruitmentPipelineStageAccess.AllowedApplicationIdsAsync(db,[row.ApplicationId],user)).Contains(row.ApplicationId))return true;
            }
        }
        return false;
    }

    private async Task<bool> CanReadHistoricalRecruitmentMailAttachmentAsync(AuthUser user,long attachmentId,int clientId)
    {
        if(!CanUseRecruitmentMailDraft(user,clientId))return false;
        await using var db=Connection();await db.OpenAsync();
        if(!await IsFrozenRecruitmentMailAttachmentAsync(db,attachmentId))return false;
        var contexts=await db.QueryAsync<RecruitmentDraftContext>("""
SELECT DISTINCT cv.RosterId,cv.OfferId FROM employee_communication_message_attachments ma
JOIN employee_communication_messages m ON m.Id=ma.MessageId JOIN employee_communication_conversations cv ON cv.Id=m.ConversationId
WHERE ma.EntityAttachmentId=@Id AND cv.ClientId=@Client AND cv.EmployeeId IS NULL
""",new{Id=attachmentId,Client=clientId});
        return await CanReadRecruitmentMailContextsAsync(db,user,clientId,contexts);
    }

    private static async Task<bool> IsFrozenRecruitmentMailAttachmentAsync(MySqlConnection db,long attachmentId,long? queueId=null,MySqlTransaction? transaction=null)
    {
        if(!await CommunicationRepository.MailTableExistsAsync(db,"recruitment_offer_mail_drafts",transaction))return false;
        return await db.ExecuteScalarAsync<bool>("""
SELECT EXISTS(SELECT 1 FROM entity_attachments a
JOIN employee_communication_message_attachments ma ON ma.EntityAttachmentId=a.id
JOIN employee_communication_messages m ON m.Id=ma.MessageId AND m.Direction='Outbound'
JOIN employee_communication_conversations cv ON cv.Id=m.ConversationId AND cv.EmployeeId IS NULL AND cv.ClientId=a.client_id
WHERE a.id=@Id AND a.is_deleted=FALSE AND (@Queue IS NULL OR m.EmailQueueId=@Queue)
AND ((a.entity_type='EMPLOYEE_COMMUNICATION_DRAFT' AND EXISTS(SELECT 1 FROM recruitment_offer_mail_drafts d WHERE d.DraftId=a.entity_id AND d.ClientId=cv.ClientId))
OR (a.entity_type='CANDIDATE' AND a.entity_id=cv.CandidateId AND cv.OfferId IS NOT NULL
AND EXISTS(SELECT 1 FROM recruitment_offers o JOIN recruitment_candidate_applications app ON app.Id=o.ApplicationId
WHERE o.Id=cv.OfferId AND app.ClientId=cv.ClientId AND app.CandidateId=cv.CandidateId))))
""",new{Id=attachmentId,Queue=queueId},transaction);
    }
    private sealed class RecruitmentDraftContext{public long? RosterId{get;set;}public long? OfferId{get;set;}}
    private sealed class RecruitmentDraftLocation{public int? WorkLocationId{get;set;}public long ApplicationId{get;set;}}
}
