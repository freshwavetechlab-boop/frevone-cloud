using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentCollectionRepository
{
    private static int DocumentMaximum(AttachmentFieldConfiguration field) =>
        AttachmentRepository.JoiningDocumentKind(field) == "RESUME" ? 1 : field.AllowMultiple ? field.MaximumFileCount : 1;

    // Old open links gain an optional CV without changing their frozen mandatory
    // requirements. Completed/expired links retain the existing one-time behavior.
    private static List<RequirementSnapshot> WithOptionalResume(List<RequirementSnapshot> requirements,
        IReadOnlyList<AttachmentFieldConfiguration> fields, int clientId)
    {
        var resumeFields = fields.Where(field => AttachmentRepository.JoiningDocumentKind(field) == "RESUME").ToArray();
        if (requirements.Any(requirement => resumeFields.Any(field => field.Id == requirement.FieldConfigurationId))) return requirements;
        var resume = resumeFields.OrderByDescending(field => field.ClientId == clientId)
            .ThenByDescending(field => field.FormCode == "CANDIDATE_APPLICATION").ThenBy(field => field.Id).FirstOrDefault();
        return resume is null ? requirements : [..requirements, new RequirementSnapshot
        { FieldConfigurationId = resume.Id, Required = false, Label = AttachmentRepository.JoiningDocumentDisplayLabel(resume) }];
    }

    private static bool PreservesRequestedDocuments(IReadOnlyList<RequirementSnapshot> previous,
        IReadOnlyList<RecruitmentRequestedDocument> selections, IReadOnlyList<AttachmentFieldConfiguration> available)
    {
        var previousIds = previous.Select(requirement => requirement.FieldConfigurationId).ToHashSet();
        return previous.All(requirement => selections.Any(selection => selection.FieldConfigurationId == requirement.FieldConfigurationId
                && selection.Required == requirement.Required))
            && selections.Where(selection => !previousIds.Contains(selection.FieldConfigurationId)).All(selection => !selection.Required
                && available.Any(field => field.Id == selection.FieldConfigurationId && AttachmentRepository.JoiningDocumentKind(field) == "RESUME"));
    }

    private static async Task ValidateCollectedResumeCandidateAsync(MySqlConnection db, MySqlTransaction tx, long candidateId)
    {
        var candidate = await db.QuerySingleAsync<CollectedResumeCandidate>(
            "SELECT ConsentStatus,RetentionUntil FROM recruitment_candidates WHERE Id=@Id", new { Id = candidateId }, tx);
        if (candidate.ConsentStatus.Equals("Revoked", StringComparison.OrdinalIgnoreCase))
            throw new RecruitmentDocumentCollectionValidationException("Resume upload is unavailable because candidate consent is revoked. Please contact HR.");
        if (candidate.RetentionUntil.HasValue && candidate.RetentionUntil.Value < DateTime.UtcNow)
            throw new RecruitmentDocumentCollectionValidationException("The candidate retention period has expired. Please contact HR before uploading a resume.");
    }

    private sealed class CollectedResumeCandidate
    {
        public string ConsentStatus { get; set; } = "";
        public DateTime? RetentionUntil { get; set; }
    }
}
