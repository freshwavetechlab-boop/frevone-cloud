using Dapper;
using MySqlConnector;

namespace Payroll.API.Services;

public sealed record RecruitmentRequisitionEditImpact(bool HasPublishedJobs);

public static class RecruitmentRequisitionEditPolicy
{
    public static string ValidateConfirmation(RecruitmentRequisitionEditImpact impact, bool confirmed) =>
        impact.HasPublishedJobs && !confirmed
            ? "This hiring request has published jobs. Review the impact warning and confirm before saving changes."
            : "";

    public static async Task<RecruitmentRequisitionEditImpact> GetImpactAsync(MySqlConnection db, long requisitionId, MySqlTransaction? transaction = null)
    {
        // PublishedAt retains the publication history even after closing/unpublishing.
        var published = await db.ExecuteScalarAsync<bool>(@"SELECT EXISTS(SELECT 1 FROM recruitment_open_positions
WHERE RequisitionId=@Id AND (PublishedAt IS NOT NULL OR Status='Published'))", new { Id = requisitionId }, transaction);
        if (!published)
        {
            // Job-posting setup is optional. A read must never create its tables.
            var postingsExist = await db.ExecuteScalarAsync<bool>(@"SELECT EXISTS(SELECT 1 FROM information_schema.TABLES
WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='recruitment_job_postings')", transaction: transaction);
            if (postingsExist)
                published = await db.ExecuteScalarAsync<bool>(@"SELECT EXISTS(SELECT 1 FROM recruitment_job_postings j
JOIN recruitment_open_positions p ON p.Id=j.PositionId
WHERE p.RequisitionId=@Id AND (j.PublishedAtUtc IS NOT NULL OR j.Status='Published'))", new { Id = requisitionId }, transaction);
        }
        return new(published);
    }
}
