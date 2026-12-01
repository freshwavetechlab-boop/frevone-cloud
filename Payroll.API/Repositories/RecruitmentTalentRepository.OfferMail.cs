using Dapper;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentTalentRepository
{
    public async Task<RecruitmentOfferReleaseIntent?> GetOfferReleaseIntentAsync(long offerId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var offer = (await OfferRowsAsync(db, user, null, null)).FirstOrDefault(row => row.Id == offerId);
        if (offer is null) return null;
        var alreadyReleased = offer.Status == "Pending Candidate";
        if (offer.Status is not ("Draft" or "Approved" or "Pending Candidate"))
            throw new InvalidOperationException("Only a draft or approved offer can be submitted or released.");
        var (policy, error) = alreadyReleased ? ((PipelineOfferPolicyContext?)null, "") : await PipelineOfferPolicyAsync(db, offer.ApplicationId, offer.OfferedCtc,
            offer.Currency, offer.Id, offer.StageOfferConfigurationId, offer.PipelineStageInstanceId);
        if (!string.IsNullOrWhiteSpace(error)) throw new InvalidOperationException(error);
        if (!alreadyReleased && offer.StageOfferConfigurationId.HasValue && policy is null)
            throw new InvalidOperationException("The pipeline offer configuration used by this offer is no longer available. Restore the published pipeline configuration before release.");
        if (policy is { VarianceExceeded: true, RequireApprovalWhenVarianceExceeded: false })
            throw new InvalidOperationException("The offer exceeds the allowed budget. Reduce the CTC or configure a budget-variance approval workflow before release.");
        var globalApprovalEnabled = !alreadyReleased && policy is null && (await FeatureSettingsAsync(db, offer.ClientId)).EnableOfferApproval;
        var requiresApproval = !alreadyReleased && OfferMailRequiresApproval(offer.Status, policy is not null,
            policy?.ApprovalWorkflowId, policy?.VarianceExceeded ?? false,
            policy?.RequireApprovalWhenVarianceExceeded ?? false, globalApprovalEnabled);
        var recipient = await db.QuerySingleAsync<OfferMailIntentRecipient>(@"SELECT candidate.Email CandidateEmail,
COALESCE(attachment.original_file_name,'') FileName,COALESCE(attachment.file_size_bytes,0) FileSizeBytes
FROM recruitment_candidate_applications applicationRow
JOIN recruitment_candidates candidate ON candidate.Id=applicationRow.CandidateId
LEFT JOIN entity_attachments attachment ON attachment.public_id=@PublicId AND attachment.is_current=TRUE AND attachment.is_deleted=FALSE
WHERE applicationRow.Id=@ApplicationId AND applicationRow.ClientId=@ClientId",
            new { offer.ApplicationId, offer.ClientId, PublicId = offer.OfferLetterAttachmentPublicId?.ToString() });
        return new(requiresApproval, recipient.CandidateEmail, recipient.FileName, recipient.FileSizeBytes);
    }

    internal static bool OfferMailRequiresApproval(string status, bool hasPipelinePolicy, long? approvalWorkflowId,
        bool varianceExceeded, bool requireVarianceApproval, bool globalApprovalEnabled) =>
        status != "Approved" && (hasPipelinePolicy
            ? (varianceExceeded && requireVarianceApproval) || approvalWorkflowId is > 0
            : globalApprovalEnabled);

    private sealed class OfferMailIntentRecipient
    {
        public string CandidateEmail { get; set; } = "";
        public string FileName { get; set; } = "";
        public long FileSizeBytes { get; set; }
    }
}
