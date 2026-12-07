using System.Text.Json.Serialization;

namespace Payroll.API.Models;

public class RecruitmentJobDescriptionVersion
{
    public long Id { get; set; }
    public long RequisitionId { get; set; }
    public int ClientId { get; set; }
    [JsonIgnore]
    public string JobLocation { get; set; } = "";
    public int VersionNumber { get; set; }
    public string Title { get; set; } = "";
    public string Summary { get; set; } = "";
    public string RolePurpose { get; set; } = "";
    public string Status { get; set; } = "Draft";
    public long? WorkflowInstanceId { get; set; }
    public int CreatedByUserId { get; set; }
    public int? ApprovedByUserId { get; set; }
    public DateTime? ApprovedAtUtc { get; set; }
    public DateTime CreatedAtUtc { get; set; }
    public DateTime UpdatedAtUtc { get; set; }
    public List<RecruitmentJdResponsibility> Responsibilities { get; set; } = [];
    public List<RecruitmentJdSkillRequirement> Skills { get; set; } = [];
    public List<RecruitmentJdQualificationRequirement> Qualifications { get; set; } = [];
    public List<RecruitmentJdCertificationRequirement> Certifications { get; set; } = [];
    public List<RecruitmentJdLanguageRequirement> Languages { get; set; } = [];
    public List<RecruitmentJdBenefit> Benefits { get; set; } = [];
}

public class SaveRecruitmentJobDescriptionVersion
{
    public long Id { get; set; }
    public long RequisitionId { get; set; }
    public string Title { get; set; } = "";
    public string Summary { get; set; } = "";
    public string RolePurpose { get; set; } = "";
    public List<RecruitmentJdResponsibility> Responsibilities { get; set; } = [];
    public List<RecruitmentJdSkillRequirement> Skills { get; set; } = [];
    public List<RecruitmentJdQualificationRequirement> Qualifications { get; set; } = [];
    public List<RecruitmentJdCertificationRequirement> Certifications { get; set; } = [];
    public List<RecruitmentJdLanguageRequirement> Languages { get; set; } = [];
    public List<RecruitmentJdBenefit> Benefits { get; set; } = [];
}

public class RecruitmentJdResponsibility
{
    public long Id { get; set; }
    public long JobDescriptionVersionId { get; set; }
    public string ResponsibilityText { get; set; } = "";
    public int DisplayOrder { get; set; } = 100;
}

public class RecruitmentJdSkillRequirement
{
    public long Id { get; set; }
    public long JobDescriptionVersionId { get; set; }
    public long? SkillId { get; set; }
    public string SkillName { get; set; } = "";
    public bool IsRequired { get; set; } = true;
    public decimal MinimumYears { get; set; }
    public string MinimumProficiency { get; set; } = "";
    public decimal WeightPercent { get; set; }
    public int DisplayOrder { get; set; } = 100;
}

public class RecruitmentJdQualificationRequirement
{
    public long Id { get; set; }
    public long JobDescriptionVersionId { get; set; }
    public string QualificationName { get; set; } = "";
    public string Specialization { get; set; } = "";
    public bool IsMandatory { get; set; } = true;
    public int DisplayOrder { get; set; } = 100;
}

public class RecruitmentJdCertificationRequirement
{
    public long Id { get; set; }
    public long JobDescriptionVersionId { get; set; }
    public string CertificationName { get; set; } = "";
    public bool IsMandatory { get; set; }
    public long? CandidateProofAttachmentFieldConfigurationId { get; set; }
    public int DisplayOrder { get; set; } = 100;
}

public class RecruitmentJdLanguageRequirement
{
    public long Id { get; set; }
    public long JobDescriptionVersionId { get; set; }
    public string LanguageName { get; set; } = "";
    public string Proficiency { get; set; } = "";
    public bool IsMandatory { get; set; }
    public int DisplayOrder { get; set; } = 100;
}

public class RecruitmentJdBenefit
{
    public long Id { get; set; }
    public long JobDescriptionVersionId { get; set; }
    public string BenefitName { get; set; } = "";
    public string Description { get; set; } = "";
    public int DisplayOrder { get; set; } = 100;
}

public class RecruitmentJobPosting
{
    [System.Text.Json.Serialization.JsonIgnore]
    public string JobLocation { get; set; } = "";
    [System.Text.Json.Serialization.JsonIgnore]
    public bool AtsCatchUpRequired { get; set; }
    public long Id { get; set; }
    public int ClientId { get; set; }
    public long PositionId { get; set; }
    public long JobDescriptionVersionId { get; set; }
    public long? ApplicationFormVersionId { get; set; }
    public string PublicSlug { get; set; } = "";
    public string PublicTitle { get; set; } = "";
    public string Status { get; set; } = "Draft";
    public DateTime? OpensAtUtc { get; set; }
    public DateTime? ClosesAtUtc { get; set; }
    public int? MaximumApplications { get; set; }
    public int ApplicationCount { get; set; }
    public bool AutoRunAts { get; set; }
    public bool EnableResumeParsing { get; set; } = true;
    public bool EnableAiParsing { get; set; } = true;
    public bool RequireEmailOtp { get; set; } = true;
    public bool SearchEngineVisible { get; set; }
    public int CreatedByUserId { get; set; }
    public DateTime? PublishedAtUtc { get; set; }
    public DateTime CreatedAtUtc { get; set; }
    public DateTime UpdatedAtUtc { get; set; }
    public string PositionCode { get; set; } = "";
    public string PositionTitle { get; set; } = "";
    public string ClientName { get; set; } = "";
    [JsonIgnore]
    public string PublicPortalBaseUrl { get; set; } = "";
    public bool CandidatePortalReady { get; set; }
    public bool CandidateProofReady { get; set; } = true;
    public string CandidateProofValidationMessage { get; set; } = "";
    public string PublicUrl => CandidatePortalReady
        ? RecruitmentPublicUrls.BuildCareerUrl(PublicPortalBaseUrl, PublicSlug)
        : "";
}

public static class RecruitmentPublicUrls
{
    public static string BuildCareerUrl(string publicPortalBaseUrl, string publicSlug)
    {
        if (string.IsNullOrWhiteSpace(publicPortalBaseUrl) || string.IsNullOrWhiteSpace(publicSlug)) return "";
        if (!Uri.TryCreate(publicPortalBaseUrl.Trim(), UriKind.Absolute, out var baseUri)
            || (baseUri.Scheme != Uri.UriSchemeHttp && baseUri.Scheme != Uri.UriSchemeHttps)) return "";

        var builder = new UriBuilder(baseUri) { Query = "", Fragment = "" };
        var basePath = builder.Path.TrimEnd('/');
        var careersPath = basePath.EndsWith("/careers", StringComparison.OrdinalIgnoreCase)
            ? basePath
            : $"{basePath}/careers";
        builder.Path = $"{careersPath}/{Uri.EscapeDataString(publicSlug.Trim())}";
        return builder.Uri.AbsoluteUri;
    }
}

public class SaveRecruitmentJobPosting
{
    public long Id { get; set; }
    public long PositionId { get; set; }
    public long JobDescriptionVersionId { get; set; }
    public long? ApplicationFormVersionId { get; set; }
    public string PublicTitle { get; set; } = "";
    public DateTime? OpensAtUtc { get; set; }
    public DateTime? ClosesAtUtc { get; set; }
    public int? MaximumApplications { get; set; }
    public bool AutoRunAts { get; set; } = true;
    public bool EnableResumeParsing { get; set; } = true;
    public bool EnableAiParsing { get; set; } = true;
    public bool RequireEmailOtp { get; set; } = true;
    public bool SearchEngineVisible { get; set; }
}

public class UpdateRecruitmentJobPostingAtsRequest
{
    public bool AutoRunAts { get; set; }
    public bool EnableResumeParsing { get; set; } = true;
    public bool EnableAiParsing { get; set; } = true;
    public bool RequireEmailOtp { get; set; } = true;
}

public class RecruitmentPublicJobPosting
{
    public RecruitmentJobPosting Posting { get; set; } = new();
    public RecruitmentJobDescriptionVersion JobDescription { get; set; } = new();
}

public class RecruitmentPipelineDefinition
{
    public long Id { get; set; }
    public int ClientId { get; set; }
    public string PipelineCode { get; set; } = "";
    public string PipelineName { get; set; } = "";
    public string Description { get; set; } = "";
    public long? CurrentPublishedVersionId { get; set; }
    public bool IsActive { get; set; } = true;
    public int CreatedByUserId { get; set; }
    public DateTime CreatedAtUtc { get; set; }
    public DateTime UpdatedAtUtc { get; set; }
    public string ClientName { get; set; } = "";
}

public class SaveRecruitmentPipelineDefinition
{
    public long Id { get; set; }
    public int ClientId { get; set; }
    public string PipelineCode { get; set; } = "";
    public string PipelineName { get; set; } = "";
    public string Description { get; set; } = "";
    public bool IsActive { get; set; } = true;
}

public class RecruitmentPipelineVersion
{
    public string ConfigurationHash { get; set; } = "";
    public List<string> CloneWarnings { get; set; } = [];
    public RecruitmentAllRejectedRollback AllRejectedRollback { get; set; } = new();
    public RecruitmentPipelineRevisionSync? RuntimeUpdate { get; set; }
    public long Id { get; set; }
    public long PipelineDefinitionId { get; set; }
    public int VersionNumber { get; set; }
    public string Status { get; set; } = "Draft";
    public string ScopeType { get; set; } = "Application";
    public string SlaMode { get; set; } = "StageEntry";
    public int OverallSlaMinutes { get; set; }
    public int CreatedByUserId { get; set; }
    public int? PublishedByUserId { get; set; }
    public DateTime? PublishedAtUtc { get; set; }
    public DateTime CreatedAtUtc { get; set; }
    public List<RecruitmentPipelineStage> Stages { get; set; } = [];
    public List<RecruitmentPipelineTransition> Transitions { get; set; } = [];
}

public sealed record RecruitmentPipelineRevisionSync(int ApplicationsUpdated, int HiringJourneysUpdated, IReadOnlyList<string> Waiting);

public class SaveRecruitmentPipelineVersion
{
    public bool AcknowledgeCloneWarnings { get; set; }
    public RecruitmentAllRejectedRollback AllRejectedRollback { get; set; } = new();
    public long Id { get; set; }
    public long PipelineDefinitionId { get; set; }
    public string ScopeType { get; set; } = "Application";
    public string SlaMode { get; set; } = "StageEntry";
    public int OverallSlaMinutes { get; set; }
    public List<RecruitmentPipelineStage> Stages { get; set; } = [];
    public List<RecruitmentPipelineTransition> Transitions { get; set; } = [];
}

public class RecruitmentPipelineStage
{
    public RecruitmentStageAccessPolicy? AccessPolicy { get; set; }
    public long Id { get; set; }
    public long PipelineVersionId { get; set; }
    public string StageCode { get; set; } = "";
    public string StageName { get; set; } = "";
    public string StageType { get; set; } = "Screening";
    public string CardScope { get; set; } = "Application";
    public int StageNumber { get; set; }
    public int DisplayOrder { get; set; }
    public int SlaDurationMinutes { get; set; }
    public int SlaWarningMinutes { get; set; }
    public int? TargetOffsetMinutes { get; set; }
    public string StakeholderCode { get; set; } = "";
    public bool AllowPause { get; set; } = true;
    public string PauseBehavior { get; set; } = "ShiftStageAndOverall";
    public long? ApprovalWorkflowId { get; set; }
    public bool RequiresApproval { get; set; }
    public bool CalendarEnabled { get; set; }
    public bool AllowSkip { get; set; }
    public bool IsInitial { get; set; }
    public bool IsTerminal { get; set; }
    public bool IsActive { get; set; } = true;
    public List<RecruitmentPipelineStageAction> Actions { get; set; } = [];
    public RecruitmentStageAtsConfiguration? AtsConfiguration { get; set; }
    public RecruitmentStageExternalFormConfiguration? ExternalFormConfiguration { get; set; }
    public List<RecruitmentStageAttachmentRequirement> AttachmentRequirements { get; set; } = [];
    public List<RecruitmentStageProcessDocumentRequirement> ProcessDocumentRequirements { get; set; } = [];
    public RecruitmentStageOfferConfiguration? OfferConfiguration { get; set; }
    public RecruitmentInterviewStageConfiguration? InterviewConfiguration { get; set; }
    public List<RecruitmentStageDefaultPanelMember> DefaultPanelMembers { get; set; } = [];
}

public class RecruitmentPipelineStageAction
{
    public long Id { get; set; }
    public long PipelineStageId { get; set; }
    public string TriggerEvent { get; set; } = "OnEntry";
    public string ActionCode { get; set; } = "";
    public int ExecutionOrder { get; set; } = 100;
    public bool IsBlocking { get; set; }
    public long? WorkflowId { get; set; }
    public long? TemplateId { get; set; }
    public bool IsActive { get; set; } = true;
    public List<RecruitmentStageActionRecipient> Recipients { get; set; } = [];
}

public class RecruitmentStageActionExecution
{
    public long Id { get; set; }
    public long ApplicationId { get; set; }
    public long StageInstanceId { get; set; }
    public long StageActionId { get; set; }
    public string TriggerEvent { get; set; } = "";
    public string ActionCode { get; set; } = "";
    public string Status { get; set; } = "Pending";
    public bool IsBlocking { get; set; }
    public long? WorkflowInstanceId { get; set; }
    public long? NotificationQueueId { get; set; }
    public long? CandidateActionSessionId { get; set; }
    public long? ApplicationScoreId { get; set; }
    public string ErrorMessage { get; set; } = "";
    public DateTime StartedAtUtc { get; set; }
    public DateTime? CompletedAtUtc { get; set; }
}

public class RecruitmentStageActionExecutionResult
{
    public long ApplicationId { get; set; }
    public long StageInstanceId { get; set; }
    public string TriggerEvent { get; set; } = "";
    public bool HasBlockingFailure { get; set; }
    public List<RecruitmentStageActionExecution> Executions { get; set; } = [];
}

public class RecruitmentStageAtsConfiguration
{
    public long Id { get; set; }
    public long PipelineStageId { get; set; }
    public long? ScoringProfileId { get; set; }
    public decimal MinimumAdvanceScore { get; set; } = 60;
    public decimal MaximumRejectScore { get; set; }
    public bool AutoScoreOnEntry { get; set; } = true;
    public bool AutoAdvance { get; set; }
    public bool AutoReject { get; set; }
    public bool RequireHumanConfirmation { get; set; } = true;
    public string AdvanceOutcomeCode { get; set; } = "SHORTLIST";
    public string RejectOutcomeCode { get; set; } = "REJECT";
}

public class RecruitmentStageExternalFormConfiguration
{
    public long Id { get; set; }
    public long PipelineStageId { get; set; }
    public long FormVersionId { get; set; }
    public bool SubmissionRequired { get; set; } = true;
    public bool AllowSaveDraft { get; set; } = true;
    public int ActionTokenValidityMinutes { get; set; } = 10080;
    public int ActionTokenMaximumUses { get; set; } = 20;
}

public class RecruitmentStageAttachmentRequirement
{
    public long Id { get; set; }
    public long PipelineStageId { get; set; }
    public long AttachmentFieldConfigurationId { get; set; }
    public bool IsRequired { get; set; } = true;
    public int MinimumFileCount { get; set; } = 1;
    public int MaximumFileCount { get; set; } = 1;
    public bool RequiresVerification { get; set; }
    public int DisplayOrder { get; set; } = 100;
}

public class RecruitmentStageProcessDocumentRequirement
{
    public long Id { get; set; }
    public long PipelineStageId { get; set; }
    public string DocumentType { get; set; } = "";
    public long? TemplateId { get; set; }
    public bool IsRequired { get; set; } = true;
    public bool RequiresSignature { get; set; }
    public int DisplayOrder { get; set; } = 100;
}

public class RecruitmentStageOfferConfiguration
{
    public long Id { get; set; }
    public long PipelineStageId { get; set; }
    public long? OfferTemplateId { get; set; }
    public long? ApprovalWorkflowId { get; set; }
    public string BudgetBasis { get; set; } = "ApprovedMaximum";
    public decimal MaximumVariancePercent { get; set; }
    public bool RequireApprovalWhenVarianceExceeded { get; set; } = true;
    public long? VarianceApprovalWorkflowId { get; set; }
    public int CandidateResponseValidityDays { get; set; } = 7;
    public bool RequireAcceptedOfferToAdvance { get; set; } = true;
    public bool NegotiationSlaExtensionEnabled { get; set; }
    public decimal NegotiationThresholdPercent { get; set; } = 30;
    public int NegotiationSlaExtensionMinutes { get; set; }
    public string NegotiationSlaStageCodes { get; set; } = "";
}

public class RecruitmentPipelineTransition
{
    public long Id { get; set; }
    public long PipelineVersionId { get; set; }
    public long FromStageId { get; set; }
    public long ToStageId { get; set; }
    public string FromStageCode { get; set; } = "";
    public string ToStageCode { get; set; } = "";
    public string OutcomeCode { get; set; } = "ADVANCE";
    public string ActionLabel { get; set; } = "Move";
    public long? ApprovalWorkflowId { get; set; }
    public bool RequiresReason { get; set; }
    public bool IsActive { get; set; } = true;
    public int DisplayOrder { get; set; } = 100;
    public List<RecruitmentPipelineTransitionRule> Rules { get; set; } = [];
}

public class RecruitmentPipelineTransitionRule
{
    public long Id { get; set; }
    public long TransitionId { get; set; }
    public string RuleType { get; set; } = "";
    public string ComparisonOperator { get; set; } = "EQ";
    public string? TextValue { get; set; }
    public long? IntegerValue { get; set; }
    public decimal? DecimalValue { get; set; }
    public bool? BooleanValue { get; set; }
    public bool IsMandatory { get; set; } = true;
    public string ErrorMessage { get; set; } = "";
    public int DisplayOrder { get; set; } = 100;
}

public class RecruitmentInterviewStageConfiguration
{
    public long Id { get; set; }
    public long PipelineStageId { get; set; }
    public int RoundNumber { get; set; }
    public string InterviewType { get; set; } = "Technical";
    public int DefaultDurationMinutes { get; set; } = 60;
    public int MinimumPanelCount { get; set; } = 1;
    public decimal MinimumPassingScore { get; set; } = 60;
    public string ScoreInputMode { get; set; } = "PercentageWeighted";
    public string PanelAggregationMethod { get; set; } = "Average";
    public bool FeedbackRequired { get; set; } = true;
    public bool CalendarEnabled { get; set; } = true;
    public bool AllowReschedule { get; set; } = true;
    public List<RecruitmentInterviewStageCompetency> Competencies { get; set; } = [];
}

public class RecruitmentInterviewCompetencyDefinition
{
    public long Id { get; set; }
    public int ClientId { get; set; }
    public string CompetencyCode { get; set; } = "";
    public string CompetencyName { get; set; } = "";
    public string Description { get; set; } = "";
    public bool IsActive { get; set; } = true;
}

public class RecruitmentInterviewStageCompetency
{
    public long Id { get; set; }
    public long InterviewStageConfigurationId { get; set; }
    public long CompetencyId { get; set; }
    public string CompetencyName { get; set; } = "";
    public decimal WeightPercent { get; set; }
    public decimal MinimumScore { get; set; }
    public int DisplayOrder { get; set; } = 100;
}

public class RecruitmentPositionPipelineAssignment
{
    public long Id { get; set; }
    public long PositionId { get; set; }
    public long? JobPostingId { get; set; }
    public long PipelineVersionId { get; set; }
    public bool IsActive { get; set; } = true;
    public int AssignedByUserId { get; set; }
    public DateTime AssignedAtUtc { get; set; }
}

public class AssignRecruitmentPipelineRequest
{
    public long PositionId { get; set; }
    public long? JobPostingId { get; set; }
    public long PipelineVersionId { get; set; }
}

public class RecruitmentApplicationStageInstance
{
    public long Id { get; set; }
    public long ApplicationPipelineInstanceId { get; set; }
    public long ApplicationId { get; set; }
    public long PipelineStageId { get; set; }
    public string StageCode { get; set; } = "";
    public string StageName { get; set; } = "";
    public string Status { get; set; } = "Active";
    public string OutcomeCode { get; set; } = "";
    public DateTime EnteredAtUtc { get; set; }
    public DateTime? DueAtUtc { get; set; }
    public DateTime? ExitedAtUtc { get; set; }
    public long ActiveDurationSeconds { get; set; }
    public long PausedDurationSeconds { get; set; }
    public bool IsSlaBreached { get; set; }
    public bool AllowPause { get; set; } = true;
    public string PauseBehavior { get; set; } = "ShiftStageAndOverall";
}

public class RecruitmentApplicationStageTimelineItem : RecruitmentApplicationStageInstance
{
    public int DisplayOrder { get; set; }
    public string StageType { get; set; } = "";
    public string Reason { get; set; } = "";
    public string ChangedByName { get; set; } = "";
}

public sealed class RecruitmentAllRejectedRollback
{
    public bool Enabled { get; set; }
    public string TargetStageCode { get; set; } = "";
}

public class RecruitmentPipelineBoard
{
    public int ClientId { get; set; }
    public int? WorkLocationId { get; set; }
    public string WorkLocationName { get; set; } = "";
    public long PositionId { get; set; }
    public long? JobPostingId { get; set; }
    public string PositionCode { get; set; } = "";
    public string PositionTitle { get; set; } = "";
    public long PipelineVersionId { get; set; }
    public List<RecruitmentPipelineBoardLane> Lanes { get; set; } = [];
}

public class RecruitmentPipelineBoardLane
{
    public RecruitmentStageAccessPolicy? AccessPolicy { get; set; }
    public long StageId { get; set; }
    public string StageCode { get; set; } = "";
    public string StageName { get; set; } = "";
    public string StageType { get; set; } = "";
    public string CardScope { get; set; } = "Application";
    public int DisplayOrder { get; set; }
    public int SlaDurationMinutes { get; set; }
    public int SlaWarningMinutes { get; set; }
    public bool AllowPause { get; set; } = true;
    public string PauseBehavior { get; set; } = "ShiftStageAndOverall";
    public bool IsTerminal { get; set; }
    public List<RecruitmentStageProcessDocumentRequirement> ProcessDocumentRequirements { get; set; } = [];
    public List<RecruitmentPipelineBoardCard> Applications { get; set; } = [];
}

public class RecruitmentPipelineWorkspace
{
    public bool StageAccessRestricted { get; set; }
    public int? ClientId { get; set; }
    public List<RecruitmentPipelineWorkspaceLane> Lanes { get; set; } = [];
    public List<RecruitmentPipelineDemandCard> UnassignedDemandCards { get; set; } = [];
}

public class RecruitmentPipelineWorkspaceLane
{
    public RecruitmentStageAccessPolicy? AccessPolicy { get; set; }
    public long PipelineDefinitionId { get; set; }
    public long PipelineVersionId { get; set; }
    public int PipelineVersionNumber { get; set; }
    public string PipelineName { get; set; } = "";
    public string ClientName { get; set; } = "";
    public long StageId { get; set; }
    public string StageCode { get; set; } = "";
    public string StageName { get; set; } = "";
    public string StageType { get; set; } = "";
    public string CardScope { get; set; } = "Application";
    public int DisplayOrder { get; set; }
    public string SlaMode { get; set; } = "StageEntry";
    public int OverallSlaMinutes { get; set; }
    public int SlaDurationMinutes { get; set; }
    public int SlaWarningMinutes { get; set; }
    public int? TargetOffsetMinutes { get; set; }
    public List<RecruitmentPipelineDemandCard> DemandCards { get; set; } = [];
    public List<RecruitmentPipelineBoardCard> Applications { get; set; } = [];
}

public class RecruitmentPipelineDemandCard
{
    public int? WorkLocationId { get; set; }
    public string WorkLocationName { get; set; } = "";
    public long? InterviewRoundsApplicationId { get; set; }
    public DateTime? CompletedAtUtc { get; set; }
    public bool OverallSlaPaused { get; set; }
    public RecruitmentHiringProgressView? HiringProgress { get; set; }
    public int RequiredCandidateCount { get; set; }
    public int InPanelCount { get; set; }
    public int SelectedCandidateCount { get; set; }
    public string CardType { get; set; } = "Demand";
    public int ClientId { get; set; }
    public long? HiringCaseId { get; set; }
    public long WorkOrderId { get; set; }
    public long WorkOrderLineId { get; set; }
    public bool HasWorkOrder { get; set; } = true;
    public string WorkOrderNumber { get; set; } = "";
    public string WorkOrderStatus { get; set; } = "";
    public string PositionName { get; set; } = "";
    public string PayBandLevelCode { get; set; } = "";
    public string Division { get; set; } = "";
    public long? RequisitionId { get; set; }
    public string RequisitionNumber { get; set; } = "";
    public string RequisitionStatus { get; set; } = "Not Started";
    public long? PositionId { get; set; }
    public string PositionCode { get; set; } = "";
    public string PositionStatus { get; set; } = "Not Started";
    public long? JobDescriptionId { get; set; }
    public string JobDescriptionStatus { get; set; } = "Not Started";
    public long? JobPostingId { get; set; }
    public string JobPostingStatus { get; set; } = "Not Started";
    public int CandidateCount { get; set; }
    public long? PipelineVersionId { get; set; }
    public long? CurrentStageId { get; set; }
    public long? CurrentStageInstanceId { get; set; }
    public string CurrentStageName { get; set; } = "";
    public string Status { get; set; } = "Not Started";
    public DateTime? EnteredAtUtc { get; set; }
    public DateTime? DueAtUtc { get; set; }
    public DateTime? OverallDueAtUtc { get; set; }
    public long ActiveDurationSeconds { get; set; }
    public long PausedDurationSeconds { get; set; }
    public bool IsPaused { get; set; }
    public bool AllowPause { get; set; }
    public bool IsTerminal { get; set; }
    public string AdvanceStatus { get; set; } = "";
    public bool IsSlaBreached { get; set; }
    public bool NeedsPipelineSelection { get; set; }
}

public class RecruitmentPipelineBoardCard
{
    public int ClientId { get; set; }
    public int? WorkLocationId { get; set; }
    public string WorkLocationName { get; set; } = "";
    public long PositionId { get; set; }
    public string PositionTitle { get; set; } = "";
    public string PositionCode { get; set; } = "";
    public long ApplicationId { get; set; }
    public string ApplicationCode { get; set; } = "";
    public long CandidateId { get; set; }
    public string CandidateName { get; set; } = "";
    public string CandidateEmail { get; set; } = "";
    public string RejectedFromStageName { get; set; } = "";
    public DateTime? RejectedAtUtc { get; set; }
    public bool ManualAtsApproved { get; set; }
    public string ManualAtsApprovalReason { get; set; } = "";
    public decimal? AtsScore { get; set; }
    public decimal AtsShortlistThreshold { get; set; } = 60;
    public string EligibilityStatus { get; set; } = "";
    public List<string> EligibilityReasons { get; set; } = [];
    public decimal? InterviewScore { get; set; }
    public DateTime EnteredAtUtc { get; set; }
    public DateTime? DueAtUtc { get; set; }
    public long ElapsedSeconds { get; set; }
    public long RemainingSeconds { get; set; }
    public long PausedDurationSeconds { get; set; }
    public bool IsSlaWarning { get; set; }
    public bool IsSlaBreached { get; set; }
    public string StageStatus { get; set; } = "Active";
    public int PendingBlockingActionCount { get; set; }
    public int FailedActionCount { get; set; }
}

public class RecruitmentPipelineTransitionRequest
{
    public long TransitionId { get; set; }
    public string Reason { get; set; } = "";
}

public class RecruitmentPipelineTransitionResult
{
    public long RequestId { get; set; }
    public long ApplicationId { get; set; }
    public string Status { get; set; } = "";
    public long? WorkflowInstanceId { get; set; }
    public long? CurrentStageInstanceId { get; set; }
    public string Message { get; set; } = "";
}

public class RecruitmentStagePauseRequest
{
    public string Reason { get; set; } = "";
}
