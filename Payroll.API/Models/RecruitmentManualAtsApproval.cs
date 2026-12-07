using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Payroll.API.Models;

public sealed class RecruitmentManualAtsApproval
{
    public string ContextKey { get; set; } = "";
    public bool Approved { get; set; }
    public bool CanApprove { get; set; }
    public string Reason { get; set; } = "";
    public string Reviewer { get; set; } = "";
    public DateTime? ReviewedAtUtc { get; set; }
}
public sealed class SaveRecruitmentManualAtsApproval
{
    public string ContextKey { get; set; } = "";
    public bool Approve { get; set; }
    public bool RequirementsReviewed { get; set; }
    public string Reason { get; set; } = "";
}
public static class RecruitmentManualAtsPolicy
{
    public static string ContextKey(long applicationId, long resumeId, long positionId, long? jdId, string roleFingerprint, DateTime candidateUpdated) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { applicationId, resumeId, positionId, jdId, roleFingerprint, candidateUpdated }))));
    public static string Validate(AuthUser user, SaveRecruitmentManualAtsApproval request, string contextKey, bool hasScore, long resumeId)
    {
        if (!RecruitmentEligibilityReviewPolicy.CanApproveExceptions(user)) return "Recruitment administration permission is required.";
        if (request.ContextKey != contextKey) return "The resume or role changed. Reopen the manual review.";
        if ((request.Reason ?? "").Trim().Length is < 15 or > 800) return "Enter a reason of 15 to 800 characters, including the evidence reviewed and any eligibility exceptions.";
        if (request.Approve && (hasScore || resumeId <= 0)) return "This option requires a resume and no current ATS score. Use eligibility review and score override when a score exists.";
        if (request.Approve && !request.RequirementsReviewed) return "Confirm that you reviewed the resume and mandatory requirements, including any explicit exceptions.";
        return "";
    }
}
