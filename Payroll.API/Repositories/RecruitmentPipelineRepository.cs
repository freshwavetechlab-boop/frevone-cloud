using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class RecruitmentPipelineRepository(IConfiguration configuration, WorkflowRepository workflows)
{
    private static readonly HashSet<string> StageTypes = new(StringComparer.OrdinalIgnoreCase) { "Screening", "ATS", "ExternalForm", "Documents", "Interview", "HR", "Approval", "PreOnboarding", "Offer", "Joining", "Rejected", "Withdrawn", "Completed" };
    private static readonly HashSet<string> CandidateUploadFormCodes = new(StringComparer.OrdinalIgnoreCase) { "CANDIDATE_APPLICATION", "PUBLIC_CANDIDATE_APPLICATION", "PRE_ONBOARDING" };
    private static readonly JsonSerializerOptions ApprovalSnapshotJson = new(JsonSerializerDefaults.Web);
    private MySqlConnection Db() => new(configuration.GetConnectionString("Default"));

    public async Task<bool> IsCardScopeSchemaReadyAsync()
    {
        await using var db = Db();
        await db.OpenAsync();
        return await db.ExecuteScalarAsync<int>(@"
SELECT COUNT(*)
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'recruitment_pipeline_stages'
  AND COLUMN_NAME = 'CardScope';") == 1;
    }

    public async Task InitializeAsync()
    {
        await using var db = Db();
        await db.OpenAsync();
        await db.ExecuteAsync(@"
CREATE TABLE IF NOT EXISTS recruitment_job_description_versions (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    RequisitionId BIGINT NOT NULL,
    ClientId INT NOT NULL,
    VersionNumber INT NOT NULL,
    Title VARCHAR(180) NOT NULL,
    Summary TEXT NOT NULL,
    RolePurpose TEXT NOT NULL,
    Status VARCHAR(40) NOT NULL DEFAULT 'Draft',
    WorkflowInstanceId BIGINT NULL,
    CreatedByUserId INT NOT NULL,
    ApprovedByUserId INT NULL,
    ApprovedAtUtc DATETIME NULL,
    CreatedAtUtc DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UpdatedAtUtc DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY UX_recruitment_jd_version (RequisitionId,VersionNumber),
    INDEX IX_recruitment_jd_client_status (ClientId,Status)
);
CREATE TABLE IF NOT EXISTS recruitment_jd_responsibilities (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    JobDescriptionVersionId BIGINT NOT NULL,
    ResponsibilityText TEXT NOT NULL,
    DisplayOrder INT NOT NULL DEFAULT 100,
    INDEX IX_recruitment_jd_responsibility (JobDescriptionVersionId,DisplayOrder),
    CONSTRAINT FK_recruitment_jd_resp_version FOREIGN KEY (JobDescriptionVersionId) REFERENCES recruitment_job_description_versions(Id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS recruitment_jd_skill_requirements (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    JobDescriptionVersionId BIGINT NOT NULL,
    SkillId BIGINT NULL,
    SkillName VARCHAR(180) NOT NULL,
    IsRequired BOOLEAN NOT NULL DEFAULT TRUE,
    MinimumYears DECIMAL(5,2) NOT NULL DEFAULT 0,
    MinimumProficiency VARCHAR(80) NOT NULL DEFAULT '',
    WeightPercent DECIMAL(5,2) NOT NULL DEFAULT 0,
    DisplayOrder INT NOT NULL DEFAULT 100,
    INDEX IX_recruitment_jd_skill (JobDescriptionVersionId,IsRequired,DisplayOrder),
    CONSTRAINT FK_recruitment_jd_skill_version FOREIGN KEY (JobDescriptionVersionId) REFERENCES recruitment_job_description_versions(Id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS recruitment_jd_qualification_requirements (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    JobDescriptionVersionId BIGINT NOT NULL,
    QualificationName TEXT NOT NULL,
    Specialization VARCHAR(180) NOT NULL DEFAULT '',
    IsMandatory BOOLEAN NOT NULL DEFAULT TRUE,
    DisplayOrder INT NOT NULL DEFAULT 100,
    INDEX IX_recruitment_jd_qualification (JobDescriptionVersionId,DisplayOrder),
    CONSTRAINT FK_recruitment_jd_qualification_version FOREIGN KEY (JobDescriptionVersionId) REFERENCES recruitment_job_description_versions(Id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS recruitment_jd_certification_requirements (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    JobDescriptionVersionId BIGINT NOT NULL,
    CertificationName TEXT NOT NULL,
    IsMandatory BOOLEAN NOT NULL DEFAULT FALSE,
    CandidateProofAttachmentFieldConfigurationId BIGINT NULL,
    DisplayOrder INT NOT NULL DEFAULT 100,
    INDEX IX_recruitment_jd_certification (JobDescriptionVersionId,DisplayOrder),
    CONSTRAINT FK_recruitment_jd_certification_version FOREIGN KEY (JobDescriptionVersionId) REFERENCES recruitment_job_description_versions(Id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS recruitment_jd_language_requirements (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    JobDescriptionVersionId BIGINT NOT NULL,
    LanguageName VARCHAR(120) NOT NULL,
    Proficiency VARCHAR(80) NOT NULL DEFAULT '',
    IsMandatory BOOLEAN NOT NULL DEFAULT FALSE,
    DisplayOrder INT NOT NULL DEFAULT 100,
    INDEX IX_recruitment_jd_language (JobDescriptionVersionId,DisplayOrder),
    CONSTRAINT FK_recruitment_jd_language_version FOREIGN KEY (JobDescriptionVersionId) REFERENCES recruitment_job_description_versions(Id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS recruitment_jd_benefits (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    JobDescriptionVersionId BIGINT NOT NULL,
    BenefitName VARCHAR(180) NOT NULL,
    Description VARCHAR(1000) NOT NULL DEFAULT '',
    DisplayOrder INT NOT NULL DEFAULT 100,
    INDEX IX_recruitment_jd_benefit (JobDescriptionVersionId,DisplayOrder),
    CONSTRAINT FK_recruitment_jd_benefit_version FOREIGN KEY (JobDescriptionVersionId) REFERENCES recruitment_job_description_versions(Id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS recruitment_job_postings (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    ClientId INT NOT NULL,
    PositionId BIGINT NOT NULL,
    JobDescriptionVersionId BIGINT NOT NULL,
    ApplicationFormVersionId BIGINT NULL,
    PublicSlug CHAR(32) NOT NULL,
    PublicTitle VARCHAR(180) NOT NULL,
    Status VARCHAR(40) NOT NULL DEFAULT 'Draft',
    OpensAtUtc DATETIME NULL,
    ClosesAtUtc DATETIME NULL,
    MaximumApplications INT NULL,
    ApplicationCount INT NOT NULL DEFAULT 0,
    AutoRunAts BOOLEAN NOT NULL DEFAULT TRUE,
    EnableResumeParsing BOOLEAN NOT NULL DEFAULT TRUE,
    EnableAiParsing BOOLEAN NOT NULL DEFAULT TRUE,
    RequireEmailOtp BOOLEAN NOT NULL DEFAULT TRUE,
    SearchEngineVisible BOOLEAN NOT NULL DEFAULT FALSE,
    CreatedByUserId INT NOT NULL,
    PublishedAtUtc DATETIME NULL,
    CreatedAtUtc DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UpdatedAtUtc DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY UX_recruitment_job_posting_slug (PublicSlug),
    INDEX IX_recruitment_job_posting_position (PositionId,Status),
    INDEX IX_recruitment_job_posting_client (ClientId,Status,OpensAtUtc,ClosesAtUtc),
    CONSTRAINT FK_recruitment_job_posting_jd FOREIGN KEY (JobDescriptionVersionId) REFERENCES recruitment_job_description_versions(Id)
);
CREATE TABLE IF NOT EXISTS recruitment_pipeline_definitions (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    ClientId INT NOT NULL,
    PipelineCode VARCHAR(80) NOT NULL,
    PipelineName VARCHAR(180) NOT NULL,
    Description VARCHAR(1000) NOT NULL DEFAULT '',
    CurrentPublishedVersionId BIGINT NULL,
    IsActive BOOLEAN NOT NULL DEFAULT TRUE,
    CreatedByUserId INT NOT NULL,
    CreatedAtUtc DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UpdatedAtUtc DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY UX_recruitment_pipeline_code (ClientId,PipelineCode),
    INDEX IX_recruitment_pipeline_client (ClientId,IsActive)
);
CREATE TABLE IF NOT EXISTS recruitment_pipeline_versions (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    PipelineDefinitionId BIGINT NOT NULL,
    VersionNumber INT NOT NULL,
    Status VARCHAR(40) NOT NULL DEFAULT 'Draft',
    CreatedByUserId INT NOT NULL,
    PublishedByUserId INT NULL,
    PublishedAtUtc DATETIME NULL,
    CreatedAtUtc DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY UX_recruitment_pipeline_version (PipelineDefinitionId,VersionNumber),
    INDEX IX_recruitment_pipeline_version_status (PipelineDefinitionId,Status),
    CONSTRAINT FK_recruitment_pipeline_version_definition FOREIGN KEY (PipelineDefinitionId) REFERENCES recruitment_pipeline_definitions(Id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS recruitment_pipeline_stages (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    PipelineVersionId BIGINT NOT NULL,
    StageCode VARCHAR(80) NOT NULL,
    StageName VARCHAR(180) NOT NULL,
    StageType VARCHAR(40) NOT NULL DEFAULT 'Screening',
    CardScope VARCHAR(40) NOT NULL DEFAULT 'Application',
    StageNumber INT NOT NULL,
    DisplayOrder INT NOT NULL,
    SlaDurationMinutes INT NOT NULL DEFAULT 0,
    SlaWarningMinutes INT NOT NULL DEFAULT 0,
    ApprovalWorkflowId BIGINT NULL,
    RequiresApproval BOOLEAN NOT NULL DEFAULT FALSE,
    CalendarEnabled BOOLEAN NOT NULL DEFAULT FALSE,
    AllowSkip BOOLEAN NOT NULL DEFAULT FALSE,
    IsInitial BOOLEAN NOT NULL DEFAULT FALSE,
    IsTerminal BOOLEAN NOT NULL DEFAULT FALSE,
    IsActive BOOLEAN NOT NULL DEFAULT TRUE,
    UNIQUE KEY UX_recruitment_pipeline_stage_code (PipelineVersionId,StageCode),
    UNIQUE KEY UX_recruitment_pipeline_stage_order (PipelineVersionId,DisplayOrder),
    INDEX IX_recruitment_pipeline_stage_number (PipelineVersionId,StageNumber),
    CONSTRAINT FK_recruitment_pipeline_stage_version FOREIGN KEY (PipelineVersionId) REFERENCES recruitment_pipeline_versions(Id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS recruitment_pipeline_stage_actions (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    PipelineStageId BIGINT NOT NULL,
    TriggerEvent VARCHAR(40) NOT NULL DEFAULT 'OnEntry',
    ActionCode VARCHAR(80) NOT NULL,
    ExecutionOrder INT NOT NULL DEFAULT 100,
    IsBlocking BOOLEAN NOT NULL DEFAULT FALSE,
    WorkflowId BIGINT NULL,
    TemplateId BIGINT NULL,
    IsActive BOOLEAN NOT NULL DEFAULT TRUE,
    UNIQUE KEY UX_recruitment_stage_action (PipelineStageId,TriggerEvent,ActionCode,ExecutionOrder),
    INDEX IX_recruitment_stage_action_trigger (PipelineStageId,TriggerEvent,IsActive),
    CONSTRAINT FK_recruitment_stage_action_stage FOREIGN KEY (PipelineStageId) REFERENCES recruitment_pipeline_stages(Id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS recruitment_stage_ats_configurations (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    PipelineStageId BIGINT NOT NULL,
    ScoringProfileId BIGINT NULL,
    MinimumAdvanceScore DECIMAL(5,2) NOT NULL DEFAULT 60,
    MaximumRejectScore DECIMAL(5,2) NOT NULL DEFAULT 0,
    AutoScoreOnEntry BOOLEAN NOT NULL DEFAULT TRUE,
    AutoAdvance BOOLEAN NOT NULL DEFAULT FALSE,
    AutoReject BOOLEAN NOT NULL DEFAULT FALSE,
    RequireHumanConfirmation BOOLEAN NOT NULL DEFAULT TRUE,
    AdvanceOutcomeCode VARCHAR(80) NOT NULL DEFAULT 'SHORTLIST',
    RejectOutcomeCode VARCHAR(80) NOT NULL DEFAULT 'REJECT',
    UNIQUE KEY UX_recruitment_stage_ats_config (PipelineStageId),
    CONSTRAINT FK_recruitment_stage_ats_stage FOREIGN KEY (PipelineStageId) REFERENCES recruitment_pipeline_stages(Id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS recruitment_stage_external_form_configurations (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    PipelineStageId BIGINT NOT NULL,
    FormVersionId BIGINT NOT NULL,
    SubmissionRequired BOOLEAN NOT NULL DEFAULT TRUE,
    AllowSaveDraft BOOLEAN NOT NULL DEFAULT TRUE,
    ActionTokenValidityMinutes INT NOT NULL DEFAULT 10080,
    ActionTokenMaximumUses INT NOT NULL DEFAULT 20,
    UNIQUE KEY UX_recruitment_stage_external_form (PipelineStageId),
    INDEX IX_recruitment_stage_external_form_version (FormVersionId),
    CONSTRAINT FK_recruitment_stage_external_form_stage FOREIGN KEY (PipelineStageId) REFERENCES recruitment_pipeline_stages(Id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS recruitment_stage_attachment_requirements (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    PipelineStageId BIGINT NOT NULL,
    AttachmentFieldConfigurationId BIGINT NOT NULL,
    IsRequired BOOLEAN NOT NULL DEFAULT TRUE,
    MinimumFileCount INT NOT NULL DEFAULT 1,
    MaximumFileCount INT NOT NULL DEFAULT 1,
    RequiresVerification BOOLEAN NOT NULL DEFAULT FALSE,
    DisplayOrder INT NOT NULL DEFAULT 100,
    UNIQUE KEY UX_recruitment_stage_attachment (PipelineStageId,AttachmentFieldConfigurationId),
    INDEX IX_recruitment_stage_attachment_order (PipelineStageId,DisplayOrder),
    CONSTRAINT FK_recruitment_stage_attachment_stage FOREIGN KEY (PipelineStageId) REFERENCES recruitment_pipeline_stages(Id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS recruitment_stage_offer_configurations (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    PipelineStageId BIGINT NOT NULL,
    OfferTemplateId BIGINT NULL,
    ApprovalWorkflowId BIGINT NULL,
    BudgetBasis VARCHAR(40) NOT NULL DEFAULT 'ApprovedMaximum',
    MaximumVariancePercent DECIMAL(7,2) NOT NULL DEFAULT 0,
    RequireApprovalWhenVarianceExceeded BOOLEAN NOT NULL DEFAULT TRUE,
    VarianceApprovalWorkflowId BIGINT NULL,
    CandidateResponseValidityDays INT NOT NULL DEFAULT 7,
    RequireAcceptedOfferToAdvance BOOLEAN NOT NULL DEFAULT TRUE,
    NegotiationSlaExtensionEnabled BOOLEAN NOT NULL DEFAULT FALSE,
    NegotiationThresholdPercent DECIMAL(7,2) NOT NULL DEFAULT 30,
    NegotiationSlaExtensionMinutes INT NOT NULL DEFAULT 0,
    NegotiationSlaStageCodes VARCHAR(1000) NOT NULL DEFAULT '',
    UNIQUE KEY UX_recruitment_stage_offer_config (PipelineStageId),
    CONSTRAINT FK_recruitment_stage_offer_stage FOREIGN KEY (PipelineStageId) REFERENCES recruitment_pipeline_stages(Id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS recruitment_pipeline_transitions (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    PipelineVersionId BIGINT NOT NULL,
    FromStageId BIGINT NOT NULL,
    ToStageId BIGINT NOT NULL,
    OutcomeCode VARCHAR(80) NOT NULL DEFAULT 'ADVANCE',
    ActionLabel VARCHAR(120) NOT NULL DEFAULT 'Move',
    ApprovalWorkflowId BIGINT NULL,
    RequiresReason BOOLEAN NOT NULL DEFAULT FALSE,
    IsActive BOOLEAN NOT NULL DEFAULT TRUE,
    DisplayOrder INT NOT NULL DEFAULT 100,
    UNIQUE KEY UX_recruitment_pipeline_transition (PipelineVersionId,FromStageId,ToStageId,OutcomeCode),
    INDEX IX_recruitment_pipeline_transition_from (FromStageId,IsActive,DisplayOrder),
    CONSTRAINT FK_recruitment_pipeline_transition_version FOREIGN KEY (PipelineVersionId) REFERENCES recruitment_pipeline_versions(Id) ON DELETE CASCADE,
    CONSTRAINT FK_recruitment_pipeline_transition_from FOREIGN KEY (FromStageId) REFERENCES recruitment_pipeline_stages(Id) ON DELETE CASCADE,
    CONSTRAINT FK_recruitment_pipeline_transition_to FOREIGN KEY (ToStageId) REFERENCES recruitment_pipeline_stages(Id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS recruitment_sla_adjustments (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    ClientId INT NOT NULL,
    OfferId BIGINT NOT NULL,
    ApplicationId BIGINT NOT NULL,
    PositionId BIGINT NOT NULL,
    PositionPipelineInstanceId BIGINT NULL,
    StageOfferConfigurationId BIGINT NOT NULL,
    RuleCode VARCHAR(100) NOT NULL,
    ThresholdPercent DECIMAL(7,2) NOT NULL,
    ActualPercent DECIMAL(7,2) NOT NULL,
    ExtensionMinutes INT NOT NULL,
    ExtendedStageCodes VARCHAR(1000) NOT NULL DEFAULT '',
    Reason VARCHAR(1000) NOT NULL DEFAULT '',
    AppliedByUserId INT NOT NULL,
    AppliedAtUtc DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    UNIQUE KEY UX_recruitment_sla_adjustment_offer_rule (OfferId,RuleCode),
    UNIQUE KEY UX_recruitment_sla_adjustment_position_rule (PositionPipelineInstanceId,RuleCode),
    INDEX IX_recruitment_sla_adjustment_application (ApplicationId,AppliedAtUtc),
    INDEX IX_recruitment_sla_adjustment_position (PositionId,AppliedAtUtc)
);
CREATE TABLE IF NOT EXISTS recruitment_pipeline_transition_rules (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    TransitionId BIGINT NOT NULL,
    RuleType VARCHAR(80) NOT NULL,
    ComparisonOperator VARCHAR(20) NOT NULL DEFAULT 'EQ',
    TextValue VARCHAR(500) NULL,
    IntegerValue BIGINT NULL,
    DecimalValue DECIMAL(18,4) NULL,
    BooleanValue BOOLEAN NULL,
    IsMandatory BOOLEAN NOT NULL DEFAULT TRUE,
    ErrorMessage VARCHAR(500) NOT NULL DEFAULT '',
    DisplayOrder INT NOT NULL DEFAULT 100,
    INDEX IX_recruitment_pipeline_transition_rule (TransitionId,DisplayOrder),
    CONSTRAINT FK_recruitment_transition_rule_transition FOREIGN KEY (TransitionId) REFERENCES recruitment_pipeline_transitions(Id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS recruitment_interview_competency_definitions (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    ClientId INT NOT NULL,
    CompetencyCode VARCHAR(80) NOT NULL,
    CompetencyName VARCHAR(180) NOT NULL,
    Description VARCHAR(1000) NOT NULL DEFAULT '',
    IsActive BOOLEAN NOT NULL DEFAULT TRUE,
    CreatedAtUtc DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UpdatedAtUtc DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY UX_recruitment_interview_competency (ClientId,CompetencyCode)
);
CREATE TABLE IF NOT EXISTS recruitment_interview_stage_configurations (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    PipelineStageId BIGINT NOT NULL,
    RoundNumber INT NOT NULL,
    InterviewType VARCHAR(80) NOT NULL DEFAULT 'Technical',
    DefaultDurationMinutes INT NOT NULL DEFAULT 60,
    MinimumPanelCount INT NOT NULL DEFAULT 1,
    MinimumPassingScore DECIMAL(5,2) NOT NULL DEFAULT 60,
    ScoreInputMode VARCHAR(40) NOT NULL DEFAULT 'PercentageWeighted',
    PanelAggregationMethod VARCHAR(40) NOT NULL DEFAULT 'Average',
    FeedbackRequired BOOLEAN NOT NULL DEFAULT TRUE,
    CalendarEnabled BOOLEAN NOT NULL DEFAULT TRUE,
    AllowReschedule BOOLEAN NOT NULL DEFAULT TRUE,
    UNIQUE KEY UX_recruitment_interview_stage_config (PipelineStageId),
    CONSTRAINT FK_recruitment_interview_config_stage FOREIGN KEY (PipelineStageId) REFERENCES recruitment_pipeline_stages(Id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS recruitment_interview_stage_competencies (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    InterviewStageConfigurationId BIGINT NOT NULL,
    CompetencyId BIGINT NOT NULL,
    WeightPercent DECIMAL(5,2) NOT NULL DEFAULT 0,
    MinimumScore DECIMAL(5,2) NOT NULL DEFAULT 0,
    DisplayOrder INT NOT NULL DEFAULT 100,
    UNIQUE KEY UX_recruitment_interview_stage_competency (InterviewStageConfigurationId,CompetencyId),
    CONSTRAINT FK_recruitment_interview_stage_comp_config FOREIGN KEY (InterviewStageConfigurationId) REFERENCES recruitment_interview_stage_configurations(Id) ON DELETE CASCADE,
    CONSTRAINT FK_recruitment_interview_stage_comp_master FOREIGN KEY (CompetencyId) REFERENCES recruitment_interview_competency_definitions(Id)
);
CREATE TABLE IF NOT EXISTS recruitment_position_pipeline_assignments (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    PositionId BIGINT NOT NULL,
    JobPostingId BIGINT NULL,
    PipelineVersionId BIGINT NOT NULL,
    IsActive BOOLEAN NOT NULL DEFAULT TRUE,
    AssignedByUserId INT NOT NULL,
    AssignedAtUtc DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX IX_recruitment_position_pipeline (PositionId,IsActive,AssignedAtUtc),
    INDEX IX_recruitment_posting_pipeline (JobPostingId,IsActive),
    CONSTRAINT FK_recruitment_assignment_pipeline_version FOREIGN KEY (PipelineVersionId) REFERENCES recruitment_pipeline_versions(Id),
    CONSTRAINT FK_recruitment_assignment_job_posting FOREIGN KEY (JobPostingId) REFERENCES recruitment_job_postings(Id)
);
CREATE TABLE IF NOT EXISTS recruitment_application_pipeline_instances (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    ApplicationId BIGINT NOT NULL,
    PipelineVersionId BIGINT NOT NULL,
    PositionPipelineAssignmentId BIGINT NOT NULL,
    CurrentStageInstanceId BIGINT NULL,
    Status VARCHAR(40) NOT NULL DEFAULT 'Active',
    StartedAtUtc DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CompletedAtUtc DATETIME NULL,
    UNIQUE KEY UX_recruitment_application_pipeline (ApplicationId),
    INDEX IX_recruitment_application_pipeline_status (PipelineVersionId,Status),
    CONSTRAINT FK_recruitment_application_pipeline_version FOREIGN KEY (PipelineVersionId) REFERENCES recruitment_pipeline_versions(Id),
    CONSTRAINT FK_recruitment_application_pipeline_assignment FOREIGN KEY (PositionPipelineAssignmentId) REFERENCES recruitment_position_pipeline_assignments(Id)
);
CREATE TABLE IF NOT EXISTS recruitment_application_stage_instances (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    ApplicationPipelineInstanceId BIGINT NOT NULL,
    ApplicationId BIGINT NOT NULL,
    PipelineStageId BIGINT NOT NULL,
    Status VARCHAR(40) NOT NULL DEFAULT 'Active',
    OutcomeCode VARCHAR(80) NOT NULL DEFAULT '',
    EnteredAtUtc DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    DueAtUtc DATETIME NULL,
    ExitedAtUtc DATETIME NULL,
    ActiveDurationSeconds BIGINT NOT NULL DEFAULT 0,
    PausedDurationSeconds BIGINT NOT NULL DEFAULT 0,
    EnteredByUserId INT NOT NULL,
    ExitedByUserId INT NULL,
    INDEX IX_recruitment_application_stage_active (ApplicationId,Status,EnteredAtUtc),
    INDEX IX_recruitment_application_stage_sla (Status,DueAtUtc),
    CONSTRAINT FK_recruitment_app_stage_pipeline FOREIGN KEY (ApplicationPipelineInstanceId) REFERENCES recruitment_application_pipeline_instances(Id) ON DELETE CASCADE,
    CONSTRAINT FK_recruitment_app_stage_definition FOREIGN KEY (PipelineStageId) REFERENCES recruitment_pipeline_stages(Id)
);
CREATE TABLE IF NOT EXISTS recruitment_stage_action_executions (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    ApplicationId BIGINT NOT NULL,
    StageInstanceId BIGINT NOT NULL,
    StageActionId BIGINT NOT NULL,
    TriggerEvent VARCHAR(40) NOT NULL,
    ActionCode VARCHAR(80) NOT NULL,
    Status VARCHAR(40) NOT NULL DEFAULT 'Pending',
    IsBlocking BOOLEAN NOT NULL DEFAULT FALSE,
    WorkflowInstanceId BIGINT NULL,
    NotificationQueueId BIGINT NULL,
    CandidateActionSessionId BIGINT NULL,
    ApplicationScoreId BIGINT NULL,
    ErrorMessage VARCHAR(1000) NOT NULL DEFAULT '',
    StartedAtUtc DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    CompletedAtUtc DATETIME(6) NULL,
    UNIQUE KEY UX_recruitment_stage_action_execution (StageInstanceId,StageActionId,TriggerEvent),
    INDEX IX_recruitment_stage_action_execution_application (ApplicationId,Status,StartedAtUtc),
    INDEX IX_recruitment_stage_action_execution_workflow (WorkflowInstanceId),
    CONSTRAINT FK_recruitment_stage_action_execution_stage FOREIGN KEY (StageInstanceId) REFERENCES recruitment_application_stage_instances(Id) ON DELETE CASCADE,
    CONSTRAINT FK_recruitment_stage_action_execution_action FOREIGN KEY (StageActionId) REFERENCES recruitment_pipeline_stage_actions(Id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS recruitment_stage_pause_periods (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    StageInstanceId BIGINT NOT NULL,
    Reason VARCHAR(500) NOT NULL,
    PausedByUserId INT NOT NULL,
    PausedAtUtc DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ResumedByUserId INT NULL,
    ResumedAtUtc DATETIME NULL,
    DurationSeconds BIGINT NOT NULL DEFAULT 0,
    INDEX IX_recruitment_stage_pause_open (StageInstanceId,ResumedAtUtc),
    CONSTRAINT FK_recruitment_stage_pause_instance FOREIGN KEY (StageInstanceId) REFERENCES recruitment_application_stage_instances(Id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS recruitment_stage_events (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    StageInstanceId BIGINT NOT NULL,
    EventType VARCHAR(80) NOT NULL,
    EventTitle VARCHAR(180) NOT NULL,
    EventDetails VARCHAR(1000) NOT NULL DEFAULT '',
    ActorUserId INT NULL,
    OccurredAtUtc DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX IX_recruitment_stage_event (StageInstanceId,OccurredAtUtc),
    CONSTRAINT FK_recruitment_stage_event_instance FOREIGN KEY (StageInstanceId) REFERENCES recruitment_application_stage_instances(Id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS recruitment_pipeline_transition_requests (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    ApplicationId BIGINT NOT NULL,
    StageInstanceId BIGINT NOT NULL,
    TransitionId BIGINT NOT NULL,
    Reason VARCHAR(1000) NOT NULL DEFAULT '',
    Status VARCHAR(40) NOT NULL DEFAULT 'Requested',
    WorkflowInstanceId BIGINT NULL,
    RequestedByUserId INT NOT NULL,
    RequestedAtUtc DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    DecidedByUserId INT NULL,
    DecidedAtUtc DATETIME NULL,
    AppliedAtUtc DATETIME NULL,
    INDEX IX_recruitment_transition_request_application (ApplicationId,Status,RequestedAtUtc),
    INDEX IX_recruitment_transition_request_workflow (WorkflowInstanceId),
    CONSTRAINT FK_recruitment_transition_request_stage FOREIGN KEY (StageInstanceId) REFERENCES recruitment_application_stage_instances(Id),
    CONSTRAINT FK_recruitment_transition_request_transition FOREIGN KEY (TransitionId) REFERENCES recruitment_pipeline_transitions(Id)
);");

        await EnsureJobDescriptionQualificationCapacityAsync(db);
        await EnsureColumnAsync(db, "recruitment_pipeline_versions", "ScopeType", "VARCHAR(40) NOT NULL DEFAULT 'Application'");
        await EnsureColumnAsync(db, "recruitment_pipeline_versions", "SlaMode", "VARCHAR(40) NOT NULL DEFAULT 'StageEntry'");
        await EnsureColumnAsync(db, "recruitment_pipeline_versions", "OverallSlaMinutes", "INT NOT NULL DEFAULT 0");
        await EnsureColumnAsync(db, "recruitment_pipeline_stages", "CardScope", "VARCHAR(40) NOT NULL DEFAULT 'Application' AFTER StageType");
        await BackfillStageCardScopesAsync(db);
        await db.ExecuteAsync("UPDATE recruitment_pipeline_stages SET CardScope='Application' WHERE CardScope IS NULL OR CardScope NOT IN ('Position','Application')");

        await EnsureColumnAsync(db, "recruitment_open_positions", "ApprovedJobDescriptionVersionId", "BIGINT NULL");
        await EnsureColumnAsync(db, "recruitment_job_postings", "AutoRunAts", "BOOLEAN NOT NULL DEFAULT TRUE AFTER ApplicationCount");
        await EnsureColumnAsync(db, "recruitment_job_postings", "EnableResumeParsing", "BOOLEAN NOT NULL DEFAULT TRUE AFTER AutoRunAts");
        await EnsureColumnAsync(db, "recruitment_job_postings", "EnableAiParsing", "BOOLEAN NOT NULL DEFAULT TRUE AFTER EnableResumeParsing");
        var hadPostingEmailOtp = await ColumnExistsAsync(db, "recruitment_job_postings", "RequireEmailOtp");
        await EnsureColumnAsync(db, "recruitment_job_postings", "RequireEmailOtp", "BOOLEAN NOT NULL DEFAULT TRUE AFTER EnableAiParsing");
        if (!hadPostingEmailOtp && await ColumnExistsAsync(db, "form_definitions", "RequiresEmailVerification"))
            await db.ExecuteAsync(@"UPDATE recruitment_job_postings posting
JOIN form_versions versionRow ON versionRow.Id=posting.ApplicationFormVersionId
JOIN form_definitions definitionRow ON definitionRow.Id=versionRow.FormDefinitionId
SET posting.RequireEmailOtp=definitionRow.RequiresEmailVerification");
        await EnsureColumnAsync(db, "recruitment_jd_certification_requirements", "CandidateProofAttachmentFieldConfigurationId", "BIGINT NULL AFTER IsMandatory");
        if (await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='recruitment_jd_certification_requirements' AND column_name='CertificationName' AND data_type='varchar' AND character_maximum_length<=180") > 0)
            await db.ExecuteAsync("ALTER TABLE recruitment_jd_certification_requirements MODIFY COLUMN CertificationName TEXT NOT NULL");
        await EnsureColumnAsync(db, "recruitment_candidate_applications", "PipelineInstanceId", "BIGINT NULL");
        await EnsureColumnAsync(db, "recruitment_candidate_applications", "CurrentPipelineStageInstanceId", "BIGINT NULL");
        await EnsureColumnAsync(db, "recruitment_candidate_applications", "JobPostingId", "BIGINT NULL");
        await EnsureColumnAsync(db, "recruitment_interviews", "PipelineStageInstanceId", "BIGINT NULL");
        await EnsureColumnAsync(db, "recruitment_interviews", "RoundConfigurationId", "BIGINT NULL");
        await EnsureColumnAsync(db, "recruitment_interviews", "TimeZoneId", "VARCHAR(80) NOT NULL DEFAULT 'Asia/Kolkata'");
        await EnsureColumnAsync(db, "recruitment_interviews", "AttemptNumber", "INT NOT NULL DEFAULT 1");
        await EnsureColumnAsync(db, "recruitment_interviews", "RescheduleCount", "INT NOT NULL DEFAULT 0");
        await EnsureColumnAsync(db, "recruitment_interview_stage_configurations", "ScoreInputMode", "VARCHAR(40) NOT NULL DEFAULT 'PercentageWeighted'");
        await EnsureColumnAsync(db, "recruitment_interview_stage_configurations", "PanelAggregationMethod", "VARCHAR(40) NOT NULL DEFAULT 'Average'");
        await EnsureColumnAsync(db, "recruitment_stage_action_executions", "NotificationQueueId", "BIGINT NULL AFTER WorkflowInstanceId");
        await EnsureColumnAsync(db, "recruitment_stage_action_executions", "CandidateActionSessionId", "BIGINT NULL AFTER NotificationQueueId");
        await EnsureColumnAsync(db, "recruitment_stage_action_executions", "ApplicationScoreId", "BIGINT NULL AFTER CandidateActionSessionId");
        await EnsureColumnAsync(db, "recruitment_stage_offer_configurations", "NegotiationSlaExtensionEnabled", "BOOLEAN NOT NULL DEFAULT FALSE");
        await EnsureColumnAsync(db, "recruitment_stage_offer_configurations", "NegotiationThresholdPercent", "DECIMAL(7,2) NOT NULL DEFAULT 30");
        await EnsureColumnAsync(db, "recruitment_stage_offer_configurations", "NegotiationSlaExtensionMinutes", "INT NOT NULL DEFAULT 0");
        await EnsureColumnAsync(db, "recruitment_stage_offer_configurations", "NegotiationSlaStageCodes", "VARCHAR(1000) NOT NULL DEFAULT ''");
        await EnsureIndexAsync(db, "recruitment_sla_adjustments", "UX_recruitment_sla_adjustment_position_rule", "UNIQUE INDEX `UX_recruitment_sla_adjustment_position_rule` (`PositionPipelineInstanceId`,`RuleCode`)");
        await DropColumnIfExistsAsync(db, "recruitment_stage_external_form_configurations", "RequireEmailVerification");
        await DropColumnIfExistsAsync(db, "recruitment_pipeline_stage_actions", "TargetOutcomeCode");
    }

    public async Task<IEnumerable<RecruitmentJobDescriptionVersion>> GetJobDescriptionVersionsAsync(long requisitionId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var rows = await db.QueryAsync<RecruitmentJobDescriptionVersion>(@"SELECT j.*,r.JobLocation FROM recruitment_job_description_versions j
JOIN recruitment_requisitions r ON r.Id=j.RequisitionId
WHERE j.RequisitionId=@RequisitionId AND (@ClientId IS NULL OR r.ClientId=@ClientId)
ORDER BY j.VersionNumber DESC", new { RequisitionId = requisitionId, user.ClientId });
        return await RecruitmentAccessScope.FilterAsync(db, user, rows, row => row.ClientId, row => row.JobLocation);
    }

    public async Task<RecruitmentJobDescriptionVersion?> GetJobDescriptionVersionAsync(long id, AuthUser? user = null)
    {
        await using var db = Db();
        await db.OpenAsync();
        var row = await LoadJobDescriptionAsync(db, id, user?.ClientId);
        return row is not null && (user is null || await RecruitmentAccessScope.CanAccessLocationAsync(db, user, row.ClientId, row.JobLocation)) ? row : null;
    }

    public async Task<(RecruitmentJobDescriptionVersion? Row, string Error)> EnsureApprovedRequisitionLaunchAsync(long requisitionId, AuthUser user, bool approveDraft)
    {
        await using var db = Db();
        await db.OpenAsync();
        var requisition = await db.QueryFirstOrDefaultAsync<RecruitmentRequisition>(
            "SELECT * FROM recruitment_requisitions WHERE Id=@Id AND Status='Approved'", new { Id = requisitionId });
        if (requisition is null || (user.ClientId is not null && user.ClientId != requisition.ClientId))
            return (null, "Approved hiring request was not found in your permitted client scope.");

        var positionExists = await db.ExecuteScalarAsync<int>(
            "SELECT COUNT(*) FROM recruitment_open_positions WHERE RequisitionId=@Id", new { Id = requisitionId });
        if (positionExists == 0) return (null, "Approve the hiring request to create its vacancy before preparing the job.");

        var currentId = await db.ExecuteScalarAsync<long?>(@"SELECT Id FROM recruitment_job_description_versions
WHERE RequisitionId=@Id ORDER BY VersionNumber DESC,Id DESC LIMIT 1", new { Id = requisitionId });
        RecruitmentJobDescriptionVersion? current = currentId is > 0
            ? await LoadJobDescriptionAsync(db, currentId.Value, user.ClientId)
            : null;

        if (current is null)
        {
            var saved = await SaveJobDescriptionVersionAsync(BuildJobDescriptionFromRequisition(requisition), user);
            if (saved.Row is null) return saved;
            current = saved.Row;
        }

        if (current.Status.Equals("Approved", StringComparison.OrdinalIgnoreCase))
        {
            await BindApprovedJobDescriptionAsync(db, current.Id, user.Id);
            return (await LoadJobDescriptionAsync(db, current.Id, user.ClientId), "");
        }

        if (approveDraft && current.Status is "Draft" or "Sent Back")
            return await ApproveJobDescriptionDirectlyAsync(current.Id, user);

        return (current, "");
    }

    public async Task<(RecruitmentJobDescriptionVersion? Row, string Error)> SaveJobDescriptionVersionAsync(SaveRecruitmentJobDescriptionVersion request, AuthUser user)
    {
        if (request.RequisitionId <= 0) return (null, "Recruitment requisition is required.");
        if (string.IsNullOrWhiteSpace(request.Title)) return (null, "Job-description title is required.");
        if (string.IsNullOrWhiteSpace(request.Summary)) return (null, "Job-description summary is required.");
        var qualificationError = ValidateJobDescriptionQualifications(request);
        if (qualificationError.Length > 0) return (null, qualificationError);
        var fieldLengthError = ValidateJobDescriptionFieldLengths(request);
        if (fieldLengthError.Length > 0) return (null, fieldLengthError);
        if (request.Responsibilities.Count == 0 || request.Responsibilities.All(x => string.IsNullOrWhiteSpace(x.ResponsibilityText))) return (null, "Add at least one responsibility.");
        if (request.Skills.Count == 0 || request.Skills.Any(skill => string.IsNullOrWhiteSpace(skill.SkillName)))
            return (null, "Add at least one skill and complete every skill name.");
        if (!request.Skills.Any(skill => skill.IsRequired))
            return (null, "Mark at least one skill as must-have. Preferred skills are optional scoring evidence.");
        if (request.Skills.Any(skill => skill.MinimumYears < 0 || skill.WeightPercent is < 0 or > 100))
            return (null, "Skill experience and relative weights must be valid non-negative values; weights cannot exceed 100.");
        foreach (var bucket in request.Skills.GroupBy(skill => skill.IsRequired))
        {
            var usesCustomWeights = bucket.Any(skill => skill.WeightPercent > 0);
            if (usesCustomWeights && bucket.Any(skill => skill.WeightPercent <= 0))
                return (null, $"Give every {(bucket.Key ? "must-have" : "preferred")} skill a relative weight, or leave the whole group at zero for equal weighting.");
        }

        await using var db = Db();
        await db.OpenAsync();
        var source = await db.QueryFirstOrDefaultAsync<RecruitmentRequisition>("SELECT ClientId,JobLocation FROM recruitment_requisitions WHERE Id=@Id", new { Id = request.RequisitionId });
        int? clientId = source?.ClientId;
        if (clientId is null || (user.ClientId is not null && user.ClientId != clientId)) return (null, "Recruitment requisition was not found.");
        if (!await RecruitmentAccessScope.CanAccessLocationAsync(db, user, clientId.Value, source!.JobLocation)) return (null, "Recruitment requisition was not found.");
        var proofConfigurationError = await ValidateJobDescriptionCandidateProofConfigurationsAsync(db, request, clientId.Value);
        if (proofConfigurationError.Length > 0) return (null, proofConfigurationError);

        await EnsureJobDescriptionQualificationCapacityAsync(db);

        await using var tx = await db.BeginTransactionAsync();
        long id = request.Id;
        if (id == 0)
        {
            var version = await db.ExecuteScalarAsync<int>("SELECT COALESCE(MAX(VersionNumber),0)+1 FROM recruitment_job_description_versions WHERE RequisitionId=@RequisitionId", request, tx);
            id = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_job_description_versions
(RequisitionId,ClientId,VersionNumber,Title,Summary,RolePurpose,Status,CreatedByUserId)
VALUES (@RequisitionId,@ClientId,@VersionNumber,@Title,@Summary,@RolePurpose,'Draft',@UserId);SELECT LAST_INSERT_ID();",
                new { request.RequisitionId, ClientId = clientId.Value, VersionNumber = version, Title = request.Title.Trim(), Summary = request.Summary.Trim(), RolePurpose = request.RolePurpose.Trim(), UserId = user.Id }, tx);
        }
        else
        {
            var editable = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_job_description_versions
WHERE Id=@Id AND RequisitionId=@RequisitionId AND ClientId=@ClientId AND Status IN ('Draft','Sent Back')", new { Id = id, request.RequisitionId, ClientId = clientId.Value }, tx);
            if (editable == 0) return (null, "Only a draft or sent-back job-description version can be edited.");
            await db.ExecuteAsync(@"UPDATE recruitment_job_description_versions SET Title=@Title,Summary=@Summary,RolePurpose=@RolePurpose,
Status='Draft',WorkflowInstanceId=NULL,ApprovedByUserId=NULL,ApprovedAtUtc=NULL,UpdatedAtUtc=UTC_TIMESTAMP() WHERE Id=@Id",
                new { Id = id, Title = request.Title.Trim(), Summary = request.Summary.Trim(), RolePurpose = request.RolePurpose.Trim() }, tx);
            await DeleteJobDescriptionChildrenAsync(db, tx, id);
        }

        await InsertJobDescriptionChildrenAsync(db, tx, id, request);
        await tx.CommitAsync();
        return (await LoadJobDescriptionAsync(db, id, user.ClientId), "");
    }

    public async Task<(RecruitmentJobDescriptionVersion? Row, string Error)> SubmitJobDescriptionForApprovalAsync(long id, long workflowId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var row = await LoadJobDescriptionAsync(db, id, user.ClientId);
        if (row is null || (user.ClientId is not null && user.ClientId != row.ClientId)) return (null, "Job description was not found.");
        if (!await RecruitmentAccessScope.CanAccessLocationAsync(db, user, row.ClientId, row.JobLocation)) return (null, "Job description was not found.");
        if (!row.Status.Equals("Draft", StringComparison.OrdinalIgnoreCase) && !row.Status.Equals("Sent Back", StringComparison.OrdinalIgnoreCase)) return (null, "Only a draft or sent-back job description can be submitted.");
        var requisitionStatus = await db.ExecuteScalarAsync<string>("SELECT Status FROM recruitment_requisitions WHERE Id=@Id", new { Id = row.RequisitionId });
        if (!string.Equals(requisitionStatus, "Approved", StringComparison.OrdinalIgnoreCase)) return (null, "Approve the hiring request before submitting its job description.");
        var completenessError = ValidateJobDescriptionCompleteness(row);
        if (completenessError.Length > 0) return (null, completenessError);
        var workflow = await db.QueryFirstOrDefaultAsync<WorkflowMaster>(@"SELECT * FROM workflowmasters
WHERE Id=@WorkflowId AND IsActive=TRUE AND (ClientId=@ClientId OR ClientId IS NULL)", new { WorkflowId = workflowId, row.ClientId });
        if (workflow is null) return (null, "Select an active approval workflow belonging to this client.");
        if (!workflow.ResourceType.Equals("RecruitmentJobDescription", StringComparison.OrdinalIgnoreCase))
            return (null, "The selected workflow is not configured for job-description approval.");
        var payloadJson = await BuildJobDescriptionApprovalSnapshotAsync(db, row, user);
        var instance = await workflows.StartAsync(new StartWorkflowRequest { WorkflowId = checked((int)workflowId), ResourceType = "RecruitmentJobDescription", ResourceId = id.ToString(), PayloadJson = payloadJson }, user.Id);
        if (instance is null) return (null, "Approval workflow could not start. Check workflow stages and approvers.");
        await db.ExecuteAsync("UPDATE recruitment_job_description_versions SET Status='Pending Approval',WorkflowInstanceId=@WorkflowInstanceId,UpdatedAtUtc=UTC_TIMESTAMP() WHERE Id=@Id", new { Id = id, WorkflowInstanceId = instance.Id });
        return (await LoadJobDescriptionAsync(db, id, user.ClientId), "");
    }

    public async Task<(RecruitmentJobDescriptionVersion? Row, string Error)> ApproveJobDescriptionDirectlyAsync(long id, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var row = await LoadJobDescriptionAsync(db, id, user.ClientId);
        if (row is null) return (null, "Job description was not found in your permitted client scope.");
        if (!row.Status.Equals("Draft", StringComparison.OrdinalIgnoreCase) && !row.Status.Equals("Sent Back", StringComparison.OrdinalIgnoreCase))
            return (null, "Only a draft or sent-back job description can be approved directly.");
        var requisitionStatus = await db.ExecuteScalarAsync<string>("SELECT Status FROM recruitment_requisitions WHERE Id=@Id", new { Id = row.RequisitionId });
        if (!string.Equals(requisitionStatus, "Approved", StringComparison.OrdinalIgnoreCase)) return (null, "Approve the hiring request before approving its job description.");
        var completenessError = ValidateJobDescriptionCompleteness(row);
        if (completenessError.Length > 0) return (null, completenessError);

        var snapshotJson = await BuildJobDescriptionApprovalSnapshotAsync(db, row, user);
        await using var transaction = await db.BeginTransactionAsync();
        var updated = await db.ExecuteAsync(@"UPDATE recruitment_job_description_versions SET Status='Approved',WorkflowInstanceId=NULL,
ApprovedByUserId=@UserId,ApprovedAtUtc=UTC_TIMESTAMP(),UpdatedAtUtc=UTC_TIMESTAMP()
WHERE Id=@Id AND Status IN ('Draft','Sent Back')", new { Id = id, UserId = user.Id }, transaction);
        if (updated == 0) return (null, "The job description changed before it could be approved. Refresh and try again.");
        await BindApprovedJobDescriptionAsync(db, id, user.Id, transaction);
        await db.ExecuteAsync(@"INSERT INTO recruitment_audit (EntityType,EntityId,Action,NewValueJson,ChangedByUserId)
VALUES ('RecruitmentJobDescription',@Id,'Direct Approval',@Json,@UserId)", new { Id = id, Json = snapshotJson, UserId = user.Id }, transaction);
        await transaction.CommitAsync();
        return (await LoadJobDescriptionAsync(db, id, user.ClientId), "");
    }

    public async Task<(RecruitmentJobDescriptionVersion? Row, string Error)> SyncJobDescriptionWorkflowStatusAsync(long id, string workflowStatus, AuthUser user)
    {
        var status = NormalizeWorkflowDecision(workflowStatus);
        if (status.Length == 0) return (null, "Unsupported job-description workflow status.");
        await using var db = Db();
        await db.OpenAsync();
        var row = await db.QueryFirstOrDefaultAsync<RecruitmentJobDescriptionVersion>("SELECT * FROM recruitment_job_description_versions WHERE Id=@Id", new { Id = id });
        if (row is null || (user.ClientId is not null && user.ClientId != row.ClientId)) return (null, "Job description was not found.");
        await db.ExecuteAsync(@"UPDATE recruitment_job_description_versions SET Status=@Status,
ApprovedByUserId=CASE WHEN @Status='Approved' THEN @UserId ELSE NULL END,
ApprovedAtUtc=CASE WHEN @Status='Approved' THEN UTC_TIMESTAMP() ELSE NULL END,UpdatedAtUtc=UTC_TIMESTAMP() WHERE Id=@Id",
            new { Id = id, Status = status, UserId = user.Id });
        if (status == "Approved")
            await BindApprovedJobDescriptionAsync(db, id, user.Id);
        return (await LoadJobDescriptionAsync(db, id, user.ClientId), "");
    }

    public async Task<IEnumerable<RecruitmentJobPosting>> GetJobPostingsAsync(int? clientId, AuthUser user)
    {
        var scope = user.ClientId ?? (clientId is > 0 ? clientId : null);
        await using var db = Db();
        await db.OpenAsync();
        var rows = await db.QueryAsync<RecruitmentJobPosting>(JobPostingSelect + " WHERE (@ClientId IS NULL OR p.ClientId=@ClientId) ORDER BY p.CreatedAtUtc DESC", new { ClientId = scope });
        return await RecruitmentAccessScope.FilterAsync(db, user, rows, row => row.ClientId, row => row.JobLocation);
    }

    public async Task<IEnumerable<RecruitmentJobPosting>> PipelinePostingsAsync(IEnumerable<long> permittedPositionIds)
    {
        var ids = permittedPositionIds.Distinct().ToArray();
        if (ids.Length == 0) return [];
        await using var db = Db(); await db.OpenAsync();
        return await db.QueryAsync<RecruitmentJobPosting>(JobPostingSelect + " WHERE p.PositionId IN @Ids AND p.Status='Published' ORDER BY p.CreatedAtUtc DESC", new { Ids = ids });
    }

    public async Task<RecruitmentJobPosting?> GetJobPostingAsync(long id, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var row = await GetJobPostingAsync(db, id, user.ClientId);
        return row is not null && await RecruitmentAccessScope.CanAccessLocationAsync(db, user, row.ClientId, row.JobLocation) ? row : null;
    }

    public async Task<string> GetCandidateProofValidationErrorAsync(long postingId)
    {
        await using var db = Db();
        await db.OpenAsync();
        var posting = await db.QueryFirstOrDefaultAsync<RecruitmentJobPosting>(JobPostingSelect + " WHERE p.Id=@Id", new { Id = postingId });
        return posting is null ? "Job posting was not found." : await ValidateCandidateProofBindingsAsync(db, posting);
    }

    public async Task<(RecruitmentJobPosting? Row, string Error)> SaveJobPostingAsync(SaveRecruitmentJobPosting request, AuthUser user)
    {
        if (!request.EnableResumeParsing)
        {
            request.AutoRunAts = false;
            request.EnableAiParsing = false;
        }
        if (request.PositionId <= 0 || request.JobDescriptionVersionId <= 0) return (null, "Position and approved job description are required.");
        if (request.ClosesAtUtc is not null && request.OpensAtUtc is not null && request.ClosesAtUtc <= request.OpensAtUtc) return (null, "Posting close time must be after its open time.");
        if (request.MaximumApplications is <= 0) return (null, "Maximum applications must be greater than zero when specified.");
        await using var db = Db();
        await db.OpenAsync();
        var source = await db.QueryFirstOrDefaultAsync<PostingSourceRow>(@"SELECT p.ClientId,p.RequisitionId,p.PositionTitle,p.JobLocation,j.Status JobDescriptionStatus,j.RequisitionId JobDescriptionRequisitionId
FROM recruitment_open_positions p JOIN recruitment_job_description_versions j ON j.Id=@JobDescriptionVersionId WHERE p.Id=@PositionId",
            new { request.PositionId, request.JobDescriptionVersionId });
        if (source is null || source.RequisitionId != source.JobDescriptionRequisitionId || !source.JobDescriptionStatus.Equals("Approved", StringComparison.OrdinalIgnoreCase)) return (null, "Select an approved job-description version for this position.");
        if (user.ClientId is not null && user.ClientId != source.ClientId) return (null, "Open position was not found.");
        if (!await RecruitmentAccessScope.CanAccessLocationAsync(db, user, source.ClientId, source.JobLocation)) return (null, "Open position was not found.");
        if (request.ApplicationFormVersionId is null)
            request.ApplicationFormVersionId = await ResolveUniquePublishedApplicationFormVersionAsync(db, source.ClientId);
        if (request.ApplicationFormVersionId is > 0)
        {
            var validForm = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM form_versions v
JOIN form_definitions d ON d.Id=v.FormDefinitionId
WHERE v.Id=@Id AND v.Status IN ('Published','Retired') AND d.ClientId IN (0,@ClientId)",
                new { Id = request.ApplicationFormVersionId.Value, source.ClientId });
            if (validForm == 0) return (null, "Select a published application-form version belonging to this client.");
        }
        await using var postingTransaction = await db.BeginTransactionAsync();
        // Serialize all creation paths on the position, not on a missing posting row.
        await db.ExecuteScalarAsync<long>("SELECT Id FROM recruitment_open_positions WHERE Id=@PositionId FOR UPDATE", new { request.PositionId }, postingTransaction);
        long id = request.Id;
        if (id == 0)
        {
            var existingPosting = await db.ExecuteScalarAsync<long?>(@"SELECT Id FROM recruitment_job_postings
WHERE PositionId=@PositionId AND Status IN ('Draft','Published') ORDER BY Id LIMIT 1", new { request.PositionId }, postingTransaction);
            if (existingPosting.HasValue)
                return (null, "This position already has a draft or published job. Open the existing job; close it before creating a replacement posting.");
            var slug = Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
            id = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_job_postings
(ClientId,PositionId,JobDescriptionVersionId,ApplicationFormVersionId,PublicSlug,PublicTitle,Status,OpensAtUtc,ClosesAtUtc,MaximumApplications,AutoRunAts,EnableResumeParsing,EnableAiParsing,RequireEmailOtp,SearchEngineVisible,CreatedByUserId)
VALUES (@ClientId,@PositionId,@JobDescriptionVersionId,@ApplicationFormVersionId,@PublicSlug,@PublicTitle,'Draft',@OpensAtUtc,@ClosesAtUtc,@MaximumApplications,@AutoRunAts,@EnableResumeParsing,@EnableAiParsing,@RequireEmailOtp,@SearchEngineVisible,@UserId);SELECT LAST_INSERT_ID();",
                new { source.ClientId, request.PositionId, request.JobDescriptionVersionId, request.ApplicationFormVersionId, PublicSlug = slug, PublicTitle = string.IsNullOrWhiteSpace(request.PublicTitle) ? source.PositionTitle : request.PublicTitle.Trim(), request.OpensAtUtc, request.ClosesAtUtc, request.MaximumApplications, request.AutoRunAts, request.EnableResumeParsing, request.EnableAiParsing, request.RequireEmailOtp, request.SearchEngineVisible, UserId = user.Id }, postingTransaction);
        }
        else
        {
            var updated = await db.ExecuteAsync(@"UPDATE recruitment_job_postings SET JobDescriptionVersionId=@JobDescriptionVersionId,
ApplicationFormVersionId=@ApplicationFormVersionId,PublicTitle=@PublicTitle,OpensAtUtc=@OpensAtUtc,ClosesAtUtc=@ClosesAtUtc,
MaximumApplications=@MaximumApplications,AutoRunAts=@AutoRunAts,EnableResumeParsing=@EnableResumeParsing,
EnableAiParsing=@EnableAiParsing,RequireEmailOtp=@RequireEmailOtp,SearchEngineVisible=@SearchEngineVisible,UpdatedAtUtc=UTC_TIMESTAMP()
WHERE Id=@Id AND ClientId=@ClientId AND PositionId=@PositionId AND Status IN ('Draft','Closed')", new { Id = id, source.ClientId, request.PositionId, request.JobDescriptionVersionId, request.ApplicationFormVersionId, PublicTitle = string.IsNullOrWhiteSpace(request.PublicTitle) ? source.PositionTitle : request.PublicTitle.Trim(), request.OpensAtUtc, request.ClosesAtUtc, request.MaximumApplications, request.AutoRunAts, request.EnableResumeParsing, request.EnableAiParsing, request.RequireEmailOtp, request.SearchEngineVisible }, postingTransaction);
            if (updated == 0) return (null, "Only a draft or archived job posting can be prepared for publishing.");
        }
        await postingTransaction.CommitAsync();
        return (await GetJobPostingAsync(db, id, user.ClientId), "");
    }

    public async Task<(RecruitmentJobPosting? Row, string Error)> PublishJobPostingAsync(long id, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var posting = await GetJobPostingAsync(db, id, user.ClientId);
        if (posting is null) return (null, "Job posting was not found.");
        if (!await RecruitmentAccessScope.CanAccessLocationAsync(db, user, posting.ClientId, posting.JobLocation)) return (null, "Job posting was not found.");
        if (posting.Status is not ("Draft" or "Closed")) return (null, "Only a draft or closed job posting can be published.");
        if (posting.ClosesAtUtc is not null && posting.ClosesAtUtc <= DateTime.UtcNow) return (null, "Posting close time must be in the future.");
        if (posting.ApplicationFormVersionId is null)
        {
            posting.ApplicationFormVersionId = await ResolveUniquePublishedApplicationFormVersionAsync(db, posting.ClientId);
            if (posting.ApplicationFormVersionId is null)
                return (null, "Select a published application form before publishing this job.");
        }
        var validForm = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM form_versions v
JOIN form_definitions d ON d.Id=v.FormDefinitionId
WHERE v.Id=@Id AND v.Status IN ('Published','Retired') AND d.ClientId IN (0,@ClientId)",
            new { Id = posting.ApplicationFormVersionId.Value, posting.ClientId });
        if (validForm == 0) return (null, "The selected application-form version is unavailable for this client.");
        var pipeline = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_position_pipeline_assignments
WHERE PositionId=@PositionId AND (JobPostingId IS NULL OR JobPostingId=@Id) AND IsActive=TRUE", new { posting.PositionId, Id = id });
        if (pipeline == 0) return (null, "Assign a published hiring pipeline before publishing this job.");
        var proofValidationError = await ValidateCandidateProofBindingsAsync(db, posting);
        if (proofValidationError.Length > 0) return (null, proofValidationError);
        await using var publishTransaction = await db.BeginTransactionAsync();
        await db.ExecuteScalarAsync<long>("SELECT Id FROM recruitment_open_positions WHERE Id=@PositionId FOR UPDATE", posting, publishTransaction);
        var otherPublished = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_job_postings
WHERE PositionId=@PositionId AND Id<>@Id AND Status='Published'", posting, publishTransaction);
        if (otherPublished > 0) return (null, "This position already has a published job. Close the existing posting before publishing a replacement.");
        await db.ExecuteAsync("UPDATE recruitment_job_postings SET ApplicationFormVersionId=@ApplicationFormVersionId,Status='Published',PublishedAtUtc=UTC_TIMESTAMP(),UpdatedAtUtc=UTC_TIMESTAMP() WHERE Id=@Id",
            new { posting.ApplicationFormVersionId, Id = id }, publishTransaction);
        await db.ExecuteAsync("UPDATE recruitment_open_positions SET Status='Published',PublishedAt=UTC_TIMESTAMP(),UpdatedAt=UTC_TIMESTAMP() WHERE Id=@PositionId", posting, publishTransaction);
        await publishTransaction.CommitAsync();
        return (await GetJobPostingAsync(db, id, user.ClientId), "");
    }

    public async Task<bool> CloseJobPostingAsync(long id, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var posting = await GetJobPostingAsync(db, id, user.ClientId);
        if (posting is null || !await RecruitmentAccessScope.CanAccessLocationAsync(db, user, posting.ClientId, posting.JobLocation)) return false;
        return await db.ExecuteAsync("UPDATE recruitment_job_postings SET Status='Closed',UpdatedAtUtc=UTC_TIMESTAMP() WHERE Id=@Id AND (@ClientId IS NULL OR ClientId=@ClientId)", new { Id = id, user.ClientId }) > 0;
    }

    public async Task<(RecruitmentJobPosting? Row, string Error)> UpdateJobPostingAtsAsync(long id, UpdateRecruitmentJobPostingAtsRequest request, AuthUser user)
    {
        if (!request.EnableResumeParsing)
        {
            request.AutoRunAts = false;
            request.EnableAiParsing = false;
        }
        await using var db = Db();
        await db.OpenAsync();
        var target = await GetJobPostingAsync(db, id, user.ClientId);
        if (target is null) return (null, "Job posting was not found.");
        if (!await RecruitmentAccessScope.CanAccessLocationAsync(db, user, target.ClientId, target.JobLocation)) return (null, "Job posting was not found.");
        await using var tx = await db.BeginTransactionAsync();
        // All published URLs for one opening share operational intake policy. Drafts
        // and closed/history rows stay independent. Serialize by opening, not by URL.
        await db.ExecuteScalarAsync<long>("SELECT Id FROM recruitment_open_positions WHERE Id=@Id FOR UPDATE", new { Id = target.PositionId }, tx);
        var before = (await db.QueryAsync<RecruitmentJobPosting>(@"SELECT * FROM recruitment_job_postings
WHERE Id=@Id OR (@Published=TRUE AND ClientId=@ClientId AND PositionId=@PositionId AND Status='Published')
ORDER BY Id FOR UPDATE", new { Id = id, Published = target.Status == "Published", target.ClientId, target.PositionId }, tx)).ToList();
        var lockedTarget = before.FirstOrDefault(row => row.Id == id);
        if (lockedTarget is null || lockedTarget.ClientId != target.ClientId || lockedTarget.PositionId != target.PositionId || lockedTarget.Status != target.Status)
            return (null, "Job posting changed while saving. Refresh and retry.");
        await db.ExecuteAsync(@"UPDATE recruitment_job_postings
SET AutoRunAts=@AutoRunAts,EnableResumeParsing=@EnableResumeParsing,EnableAiParsing=@EnableAiParsing,
RequireEmailOtp=@RequireEmailOtp,UpdatedAtUtc=UTC_TIMESTAMP()
WHERE Id IN @Ids AND ClientId=@ClientId", new { Ids = before.Select(row => row.Id).ToArray(), request.AutoRunAts, request.EnableResumeParsing, request.EnableAiParsing, request.RequireEmailOtp, target.ClientId }, tx);
        await db.ExecuteAsync(@"INSERT INTO recruitment_audit(EntityType,EntityId,Action,OldValueJson,NewValueJson,ChangedByUserId)
VALUES('RecruitmentJobPosting',@Id,'Update shared intake policy',@Before,@After,@UserId)",
            new { Id = id, Before = JsonSerializer.Serialize(before.Select(row => new { row.Id, row.AutoRunAts, row.EnableResumeParsing, row.EnableAiParsing, row.RequireEmailOtp })),
                After = JsonSerializer.Serialize(new { PostingIds = before.Select(row => row.Id), request.AutoRunAts, request.EnableResumeParsing, request.EnableAiParsing, request.RequireEmailOtp }), UserId = user.Id }, tx);
        await tx.CommitAsync();
        var result = await GetJobPostingAsync(db, id, user.ClientId);
        if (result is not null) result.AtsCatchUpRequired = request.AutoRunAts && before.Any(row => !row.AutoRunAts);
        return result is null ? (null, "Job posting was not found after saving. Refresh the jobs list.") : (result, "");
    }

    public async Task<IReadOnlyList<long>> GetJobPostingApplicationIdsAsync(long jobPostingId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        return (await db.QueryAsync<long>(@"SELECT applicationRow.Id
FROM recruitment_candidate_applications applicationRow
JOIN recruitment_job_postings posting ON posting.Id=applicationRow.JobPostingId
JOIN recruitment_job_postings target ON target.Id=@JobPostingId AND target.ClientId=posting.ClientId
LEFT JOIN recruitment_application_stage_instances currentStage ON currentStage.Id=applicationRow.CurrentPipelineStageInstanceId
LEFT JOIN recruitment_pipeline_stages stageDefinition ON stageDefinition.Id=currentStage.PipelineStageId
WHERE (posting.Id=target.Id OR (target.Status='Published' AND posting.Status='Published' AND posting.PositionId=target.PositionId))
  AND (@ClientId IS NULL OR posting.ClientId=@ClientId)
  AND applicationRow.ApplicationType='Application'
  AND applicationRow.CurrentStage NOT IN ('Rejected','Withdrawn','Joined')
  AND applicationRow.JoinedEmployeeId IS NULL
  AND (applicationRow.CurrentPipelineStageInstanceId IS NULL OR (currentStage.Status='Active' AND stageDefinition.StageType='ATS'))
  AND NOT EXISTS(SELECT 1 FROM recruitment_interviews interviewRow WHERE interviewRow.ApplicationId=applicationRow.Id)
  AND NOT EXISTS(SELECT 1 FROM recruitment_offers offerRow WHERE offerRow.ApplicationId=applicationRow.Id)
ORDER BY applicationRow.Id", new { JobPostingId = jobPostingId, user.ClientId })).ToList();
    }

    private static async Task<long?> ResolveUniquePublishedApplicationFormVersionAsync(MySqlConnection db, int clientId)
    {
        var candidates = (await db.QueryAsync<long>(@"SELECT DISTINCT d.CurrentPublishedVersionId
FROM form_definitions d
JOIN form_versions v ON v.Id=d.CurrentPublishedVersionId AND v.Status='Published'
WHERE d.Status='Active' AND d.CurrentPublishedVersionId IS NOT NULL AND d.ClientId IN (0,@ClientId)",
            new { ClientId = clientId })).ToList();
        return candidates.Count == 1 ? candidates[0] : null;
    }

    public async Task<(bool Ok, string Error)> DeleteJobDescriptionVersionAsync(long id, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var row = await db.QueryFirstOrDefaultAsync<RecruitmentJobDescriptionVersion>(
            "SELECT * FROM recruitment_job_description_versions WHERE Id=@Id AND (@ClientId IS NULL OR ClientId=@ClientId)",
            new { Id = id, user.ClientId });
        if (row is null) return (false, "Job-description version was not found in your permitted client scope.");
        var postings = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_job_postings WHERE JobDescriptionVersionId=@Id", new { Id = id });
        if (postings > 0) return (false, $"Delete the {postings} linked job posting(s) first.");
        var scoreSnapshots = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_application_score_position_snapshots WHERE JobDescriptionVersionId=@Id", new { Id = id });
        if (scoreSnapshots > 0) return (false, "This job description has ATS scoring evidence and must be retained for audit.");

        await using var transaction = await db.BeginTransactionAsync();
        await db.ExecuteAsync("UPDATE recruitment_open_positions SET ApprovedJobDescriptionVersionId=NULL WHERE ApprovedJobDescriptionVersionId=@Id", new { Id = id }, transaction);
        await DeleteJobDescriptionChildrenAsync(db, transaction, id);
        await db.ExecuteAsync("DELETE FROM recruitment_job_description_versions WHERE Id=@Id", new { Id = id }, transaction);
        await transaction.CommitAsync();
        return (true, "");
    }

    public async Task<(bool Ok, string Error)> DeleteJobPostingAsync(long id, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var row = await db.QueryFirstOrDefaultAsync<RecruitmentJobPosting>(
            "SELECT * FROM recruitment_job_postings WHERE Id=@Id AND (@ClientId IS NULL OR ClientId=@ClientId)",
            new { Id = id, user.ClientId });
        if (row is null) return (false, "Job posting was not found in your permitted client scope.");
        var applications = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_applications WHERE JobPostingId=@Id", new { Id = id });
        if (applications > 0) return (false, $"Delete the {applications} linked application(s) first.");

        await using var transaction = await db.BeginTransactionAsync();
        // Public application sessions are short-lived access tokens, not business records.
        // Once a posting has no candidate applications, revoke and remove its sessions so
        // the restrictive FK cannot turn an admin delete into an unhandled server error.
        await db.ExecuteAsync("UPDATE form_public_sessions SET RevokedAtUtc=COALESCE(RevokedAtUtc,UTC_TIMESTAMP(6)) WHERE PostingId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("DELETE FROM form_public_sessions WHERE PostingId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_position_pipeline_assignments WHERE JobPostingId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_job_postings WHERE Id=@Id", new { Id = id }, transaction);
        await transaction.CommitAsync();
        return (true, "");
    }

    public async Task<RecruitmentPublicJobPosting?> GetPublicJobPostingAsync(string publicSlug)
    {
        if (!Regex.IsMatch(publicSlug ?? "", "^[a-f0-9]{32}$", RegexOptions.CultureInvariant)) return null;
        await using var db = Db();
        await db.OpenAsync();
        var posting = await db.QueryFirstOrDefaultAsync<RecruitmentJobPosting>(JobPostingSelect + @" WHERE p.PublicSlug=@PublicSlug AND p.Status='Published'
AND (p.OpensAtUtc IS NULL OR p.OpensAtUtc<=UTC_TIMESTAMP()) AND (p.ClosesAtUtc IS NULL OR p.ClosesAtUtc>UTC_TIMESTAMP())
AND (p.MaximumApplications IS NULL OR p.ApplicationCount<p.MaximumApplications)", new { PublicSlug = publicSlug });
        if (posting is null) return null;
        var jd = await LoadJobDescriptionAsync(db, posting.JobDescriptionVersionId, null);
        return jd is null ? null : new RecruitmentPublicJobPosting { Posting = posting, JobDescription = jd };
    }

    public async Task<IEnumerable<RecruitmentPipelineDefinition>> GetPipelinesAsync(int? clientId, AuthUser user)
    {
        var scope = user.ClientId ?? clientId;
        await using var db = Db();
        await db.OpenAsync();
        var rows = await db.QueryAsync<RecruitmentPipelineDefinition>(@"SELECT d.*,COALESCE(c.Name,'') ClientName
FROM recruitment_pipeline_definitions d LEFT JOIN clients c ON c.Id=d.ClientId
WHERE (@ClientId IS NULL OR d.ClientId=@ClientId) ORDER BY d.IsActive DESC,d.PipelineName", new { ClientId = scope });
        return rows.Where(row => SelectedClientAccess.Allows(user, row.ClientId)).ToList();
    }

    public async Task<(RecruitmentPipelineDefinition? Row, string Error)> SavePipelineAsync(SaveRecruitmentPipelineDefinition request, AuthUser user)
    {
        var code = Regex.Replace((request.PipelineCode ?? "").Trim().ToUpperInvariant(), "\\s+", "_");
        if (!Regex.IsMatch(code, "^[A-Z0-9_-]{2,80}$", RegexOptions.CultureInvariant)) return (null, "Pipeline code must contain only letters, numbers, underscore or hyphen.");
        if (string.IsNullOrWhiteSpace(request.PipelineName)) return (null, "Pipeline name is required.");
        var clientId = user.ClientId ?? request.ClientId;
        if (clientId <= 0 || (user.ClientId is not null && request.ClientId > 0 && request.ClientId != user.ClientId)) return (null, "A valid client is required.");
        if (!SelectedClientAccess.Allows(user, clientId)) return (null, "A permitted client is required.");
        await using var db = Db();
        await db.OpenAsync();
        long id = request.Id;
        try
        {
            if (id == 0)
                id = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_pipeline_definitions
(ClientId,PipelineCode,PipelineName,Description,IsActive,CreatedByUserId)
VALUES (@ClientId,@PipelineCode,@PipelineName,@Description,@IsActive,@UserId);SELECT LAST_INSERT_ID();",
                    new { ClientId = clientId, PipelineCode = code, PipelineName = request.PipelineName.Trim(), Description = request.Description.Trim(), request.IsActive, UserId = user.Id });
            else
            {
                var updated = await db.ExecuteAsync(@"UPDATE recruitment_pipeline_definitions SET PipelineCode=@PipelineCode,PipelineName=@PipelineName,
Description=@Description,IsActive=@IsActive,UpdatedAtUtc=UTC_TIMESTAMP() WHERE Id=@Id AND ClientId=@ClientId",
                    new { Id = id, ClientId = clientId, PipelineCode = code, PipelineName = request.PipelineName.Trim(), Description = request.Description.Trim(), request.IsActive });
                if (updated == 0) return (null, "Pipeline was not found.");
            }
        }
        catch (MySqlException ex) when (ex.Number == 1062)
        {
            return (null, "Pipeline code already exists for this client.");
        }
        return (await db.QueryFirstOrDefaultAsync<RecruitmentPipelineDefinition>("SELECT * FROM recruitment_pipeline_definitions WHERE Id=@Id", new { Id = id }), "");
    }

    public async Task<RecruitmentPipelineVersion?> GetPipelineVersionAsync(long id, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var version = await db.QueryFirstOrDefaultAsync<RecruitmentPipelineVersion>(@"SELECT v.* FROM recruitment_pipeline_versions v
JOIN recruitment_pipeline_definitions d ON d.Id=v.PipelineDefinitionId WHERE v.Id=@Id AND (@ClientId IS NULL OR d.ClientId=@ClientId)", new { Id = id, user.ClientId });
        if (version is null) return null;
        var configurationDefinition = await db.QuerySingleAsync<RecruitmentPipelineDefinition>("SELECT * FROM recruitment_pipeline_definitions WHERE Id=@Id", new { Id = version.PipelineDefinitionId });
        var clientId = configurationDefinition.ClientId;
        if (!SelectedClientAccess.Allows(user, clientId)) return null;
        version.AllRejectedRollback = await RecruitmentRollbackRules.ReadAsync(db, clientId, version.Id);
        version.Stages = (await db.QueryAsync<RecruitmentPipelineStage>("SELECT * FROM recruitment_pipeline_stages WHERE PipelineVersionId=@Id ORDER BY DisplayOrder,Id", new { Id = id })).ToList();
        var stageAccess = await RecruitmentPipelineStageAccess.ReadAsync(db, clientId, id);
        foreach (var stage in version.Stages) stage.AccessPolicy = stageAccess.GetValueOrDefault(stage.StageCode);
        version.Transitions = (await db.QueryAsync<RecruitmentPipelineTransition>(@"SELECT t.*,f.StageCode FromStageCode,n.StageCode ToStageCode
FROM recruitment_pipeline_transitions t JOIN recruitment_pipeline_stages f ON f.Id=t.FromStageId JOIN recruitment_pipeline_stages n ON n.Id=t.ToStageId
WHERE t.PipelineVersionId=@Id ORDER BY t.DisplayOrder,t.Id", new { Id = id })).ToList();
        foreach (var transition in version.Transitions)
            transition.Rules = (await db.QueryAsync<RecruitmentPipelineTransitionRule>("SELECT * FROM recruitment_pipeline_transition_rules WHERE TransitionId=@Id ORDER BY DisplayOrder,Id", new { transition.Id })).ToList();
        foreach (var stage in version.Stages)
        {
            stage.Actions = (await db.QueryAsync<RecruitmentPipelineStageAction>("SELECT * FROM recruitment_pipeline_stage_actions WHERE PipelineStageId=@Id ORDER BY ExecutionOrder,Id", new { stage.Id })).ToList();
            foreach (var action in stage.Actions)
                action.Recipients = (await db.QueryAsync<RecruitmentStageActionRecipient>("SELECT * FROM recruitment_stage_action_recipients WHERE StageActionId=@Id ORDER BY DisplayOrder,Id", new { action.Id })).ToList();
            stage.DefaultPanelMembers = (await db.QueryAsync<RecruitmentStageDefaultPanelMember>(@"SELECT panel.*,COALESCE(userRow.DisplayName,userRow.Email,'') PanelUserName
FROM recruitment_stage_default_panel_members panel LEFT JOIN authusers userRow ON userRow.Id=panel.PanelUserId
WHERE panel.PipelineStageId=@Id ORDER BY panel.DisplayOrder,panel.Id", new { stage.Id })).ToList();
            stage.AtsConfiguration = await db.QueryFirstOrDefaultAsync<RecruitmentStageAtsConfiguration>("SELECT * FROM recruitment_stage_ats_configurations WHERE PipelineStageId=@Id", new { stage.Id });
            stage.ExternalFormConfiguration = await db.QueryFirstOrDefaultAsync<RecruitmentStageExternalFormConfiguration>("SELECT * FROM recruitment_stage_external_form_configurations WHERE PipelineStageId=@Id", new { stage.Id });
            stage.AttachmentRequirements = (await db.QueryAsync<RecruitmentStageAttachmentRequirement>("SELECT * FROM recruitment_stage_attachment_requirements WHERE PipelineStageId=@Id ORDER BY DisplayOrder,Id", new { stage.Id })).ToList();
            stage.ProcessDocumentRequirements = (await db.QueryAsync<RecruitmentStageProcessDocumentRequirement>("SELECT * FROM recruitment_stage_process_document_requirements WHERE PipelineStageId=@Id ORDER BY DisplayOrder,Id", new { stage.Id })).ToList();
            stage.OfferConfiguration = await db.QueryFirstOrDefaultAsync<RecruitmentStageOfferConfiguration>("SELECT * FROM recruitment_stage_offer_configurations WHERE PipelineStageId=@Id", new { stage.Id });
        }
        foreach (var stage in version.Stages.Where(x => x.StageType.Equals("Interview", StringComparison.OrdinalIgnoreCase)))
        {
            stage.InterviewConfiguration = await db.QueryFirstOrDefaultAsync<RecruitmentInterviewStageConfiguration>("SELECT * FROM recruitment_interview_stage_configurations WHERE PipelineStageId=@Id", new { stage.Id });
            if (stage.InterviewConfiguration is not null)
                stage.InterviewConfiguration.Competencies = (await db.QueryAsync<RecruitmentInterviewStageCompetency>(@"SELECT m.*,c.CompetencyName FROM recruitment_interview_stage_competencies m
JOIN recruitment_interview_competency_definitions c ON c.Id=m.CompetencyId WHERE m.InterviewStageConfigurationId=@Id ORDER BY m.DisplayOrder,m.Id", new { Id = stage.InterviewConfiguration.Id })).ToList();
        }
        await HydrateCloneReviewAsync(db, clientId, version);
        version.ConfigurationHash = CrudConfigurationHash(configurationDefinition, version);
        return version;
    }

    public async Task<IEnumerable<RecruitmentPipelineVersion>> GetPipelineVersionsAsync(long pipelineDefinitionId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        return await db.QueryAsync<RecruitmentPipelineVersion>(@"SELECT v.* FROM recruitment_pipeline_versions v
JOIN recruitment_pipeline_definitions d ON d.Id=v.PipelineDefinitionId
WHERE v.PipelineDefinitionId=@Id AND (@ClientId IS NULL OR d.ClientId=@ClientId)
ORDER BY v.VersionNumber DESC", new { Id = pipelineDefinitionId, user.ClientId });
    }

    public async Task<(bool Ok, string Error)> DeletePipelineDefinitionAsync(long id, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var definition = await db.QueryFirstOrDefaultAsync<(long Id, int ClientId, string PipelineName)>(@"SELECT Id,ClientId,PipelineName
FROM recruitment_pipeline_definitions WHERE Id=@Id AND (@ClientId IS NULL OR ClientId=@ClientId)", new { Id = id, user.ClientId });
        if (definition.Id <= 0) return (false, "Pipeline definition was not found in your client scope.");
        if (!SelectedClientAccess.Allows(user, definition.ClientId)) return (false, "Pipeline definition was not found in your client scope.");

        var versions = (await db.QueryAsync<long>("SELECT Id FROM recruitment_pipeline_versions WHERE PipelineDefinitionId=@Id", new { Id = id })).ToArray();
        if (versions.Length == 0)
        {
            await db.ExecuteAsync("DELETE FROM recruitment_pipeline_definitions WHERE Id=@Id", new { Id = id });
            return (true, "");
        }

        var assignments = await db.ExecuteScalarAsync<int>(
            "SELECT COUNT(*) FROM recruitment_position_pipeline_assignments WHERE PipelineVersionId IN @Ids", new { Ids = versions });
        if (assignments > 0)
            return (false, $"This pipeline is assigned to {assignments} position/posting record(s). Deactivate it to retain those mappings and their history.");

        var applicationInstances = await db.ExecuteScalarAsync<int>(
            "SELECT COUNT(*) FROM recruitment_application_pipeline_instances WHERE PipelineVersionId IN @Ids", new { Ids = versions });
        if (applicationInstances > 0)
            return (false, $"This pipeline contains {applicationInstances} candidate journey record(s). Deactivate it to retain their mappings and history.");

        var positionInstances = await db.ExecuteScalarAsync<int>(
            "SELECT COUNT(*) FROM recruitment_position_pipeline_instances WHERE PipelineVersionId IN @Ids", new { Ids = versions });
        if (positionInstances > 0)
            return (false, $"This pipeline contains {positionInstances} hiring case(s). Deactivate it to retain their mappings and history.");

        await using var tx = await db.BeginTransactionAsync();
        try
        {
            var stageIds = (await db.QueryAsync<long>(
                "SELECT Id FROM recruitment_pipeline_stages WHERE PipelineVersionId IN @Ids", new { Ids = versions }, tx)).ToArray();
            if (stageIds.Length > 0)
            {
                var actionIds = (await db.QueryAsync<long>(
                    "SELECT Id FROM recruitment_pipeline_stage_actions WHERE PipelineStageId IN @Ids", new { Ids = stageIds }, tx)).ToArray();
                if (actionIds.Length > 0)
                    await db.ExecuteAsync("DELETE FROM recruitment_stage_action_recipients WHERE StageActionId IN @Ids", new { Ids = actionIds }, tx);
                await db.ExecuteAsync("DELETE FROM recruitment_stage_default_panel_members WHERE PipelineStageId IN @Ids", new { Ids = stageIds }, tx);
            }
            await db.ExecuteAsync("UPDATE recruitment_pipeline_definitions SET CurrentPublishedVersionId=NULL WHERE Id=@Id", new { Id = id }, tx);
            await db.ExecuteAsync("DELETE FROM recruitment_pipeline_versions WHERE PipelineDefinitionId=@Id", new { Id = id }, tx);
            await db.ExecuteAsync("DELETE FROM recruitment_pipeline_definitions WHERE Id=@Id", new { Id = id }, tx);
            await tx.CommitAsync();
            return (true, "");
        }
        catch (MySqlException)
        {
            await tx.RollbackAsync();
            return (false, "This pipeline has linked records. Deactivate it to retain their mappings and history.");
        }
    }

    public async Task<(RecruitmentPipelineVersion? Row, string Error)> SavePipelineVersionAsync(SaveRecruitmentPipelineVersion request, AuthUser user)
    {
        var cloneReferenceError = CloneReferenceError(request.Stages, request.Transitions);
        if (cloneReferenceError.Length > 0) return (null, cloneReferenceError);
        request.ScopeType = Canonical(new[] { "Application", "Position", "Hybrid" }, request.ScopeType, "Application");
        request.SlaMode = Canonical(new[] { "StageEntry", "CumulativeFromAnchor" }, request.SlaMode, "StageEntry");
        request.OverallSlaMinutes = Math.Max(0, request.OverallSlaMinutes);
        NormalizeStageCardScopes(request);
        request.AllRejectedRollback ??= new();
        request.AllRejectedRollback.TargetStageCode = (request.AllRejectedRollback.TargetStageCode ?? "").Trim().ToUpperInvariant();
        var rollbackValidation = RecruitmentRollbackRules.Validate(request.AllRejectedRollback, request.Stages);
        if (rollbackValidation.Length > 0) return (null, rollbackValidation);
        var validation = ValidatePipelineDraft(request);
        if (validation.Length > 0) return (null, validation);
        await using var db = Db();
        await db.OpenAsync();
        var definition = await db.QueryFirstOrDefaultAsync<RecruitmentPipelineDefinition>("SELECT * FROM recruitment_pipeline_definitions WHERE Id=@Id", new { Id = request.PipelineDefinitionId });
        if (definition is null || (user.ClientId is not null && user.ClientId != definition.ClientId)) return (null, "Pipeline definition was not found.");
        if (!SelectedClientAccess.Allows(user, definition.ClientId)) return (null, "Pipeline definition was not found.");
        var accessError = await RecruitmentPipelineStageAccess.ValidateSaveAsync(db, definition.ClientId, request.Id > 0 ? request.Id : definition.CurrentPublishedVersionId ?? 0, request.Stages, user);
        if (accessError.Length > 0) return (null, accessError);
        var competencyIds = request.Stages.SelectMany(x => x.InterviewConfiguration?.Competencies ?? []).Select(x => x.CompetencyId).Distinct().ToArray();
        if (competencyIds.Length > 0)
        {
            var validCompetencies = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_interview_competency_definitions
WHERE Id IN @Ids AND ClientId=@ClientId AND IsActive=TRUE", new { Ids = competencyIds, definition.ClientId });
            if (validCompetencies != competencyIds.Length) return (null, "One or more interview competencies are inactive or belong to another client.");
        }
        var panelUserIds = request.Stages.SelectMany(stage => stage.DefaultPanelMembers).Select(panel => panel.PanelUserId).Where(id => id > 0).Distinct().ToArray();
        if (panelUserIds.Length > 0)
        {
            var validPanelUsers = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM authusers
WHERE Id IN @Ids AND IsActive=TRUE AND (ClientId IS NULL OR ClientId=@ClientId)", new { Ids = panelUserIds, definition.ClientId });
            if (validPanelUsers != panelUserIds.Length) return (null, "One or more default panel members are inactive or outside this client.");
        }
        var recipientUserIds = request.Stages.SelectMany(stage => stage.Actions).SelectMany(action => action.Recipients)
            .Where(recipient => recipient.RecipientType.Equals("SpecificUser", StringComparison.OrdinalIgnoreCase) && recipient.UserId is > 0)
            .Select(recipient => recipient.UserId!.Value).Distinct().ToArray();
        if (recipientUserIds.Length > 0)
        {
            var validRecipientUsers = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM authusers
WHERE Id IN @Ids AND IsActive=TRUE AND (ClientId IS NULL OR ClientId=@ClientId)", new { Ids = recipientUserIds, definition.ClientId });
            if (validRecipientUsers != recipientUserIds.Length) return (null, "One or more notification recipients are inactive or outside this client.");
        }
        var attachmentConfigurationIds = request.Stages.SelectMany(x => x.AttachmentRequirements).Select(x => x.AttachmentFieldConfigurationId).Distinct().ToArray();
        if (attachmentConfigurationIds.Length > 0)
        {
            var validAttachments = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM attachment_field_configurations
WHERE id IN @Ids AND client_id IN (0,@ClientId) AND is_active=TRUE", new { Ids = attachmentConfigurationIds, ClientId = definition.ClientId });
            if (validAttachments != attachmentConfigurationIds.Length) return (null, "One or more stage attachment configurations are inactive or belong to another client.");
        }
        var scoringProfileIds = request.Stages.Select(x => x.AtsConfiguration?.ScoringProfileId).Where(x => x is > 0).Select(x => x!.Value).Distinct().ToArray();
        if (scoringProfileIds.Length > 0)
        {
            var validProfiles = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_ats_scoring_profiles
WHERE Id IN @Ids AND ClientId IN (0,@ClientId) AND IsActive=TRUE", new { Ids = scoringProfileIds, ClientId = definition.ClientId });
            if (validProfiles != scoringProfileIds.Length) return (null, "One or more ATS scoring profiles are inactive or belong to another client.");
        }
        var formVersionIds = request.Stages.Select(x => x.ExternalFormConfiguration?.FormVersionId).Where(x => x is > 0).Select(x => x!.Value).Distinct().ToArray();
        if (formVersionIds.Length > 0)
        {
            var validForms = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM form_versions v
JOIN form_definitions d ON d.Id=v.FormDefinitionId
WHERE v.Id IN @Ids AND v.Status IN ('Published','Retired') AND d.ClientId IN (0,@ClientId)", new { Ids = formVersionIds, ClientId = definition.ClientId });
            if (validForms != formVersionIds.Length) return (null, "One or more external-form versions are unavailable or belong to another client.");
        }
        foreach (var stage in request.Stages.Where(x => x.StageType.Equals("Documents", StringComparison.OrdinalIgnoreCase)
            || x.StageType.Equals("PreOnboarding", StringComparison.OrdinalIgnoreCase)))
        {
            if (stage.ExternalFormConfiguration is null || stage.ExternalFormConfiguration.FormVersionId <= 0)
                return (null, $"Select a published candidate form for {stage.StageName}.");
            var requiredConfigurationIds = stage.AttachmentRequirements.Select(x => x.AttachmentFieldConfigurationId).Distinct().ToArray();
            if (requiredConfigurationIds.Length == 0) continue;
            var mappedConfigurationCount = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(DISTINCT f.AttachmentFieldConfigurationId)
FROM form_fields f
JOIN form_field_types t ON t.Id=f.FieldTypeId
WHERE f.FormVersionId=@FormVersionId AND f.IsActive=TRUE AND t.TypeCode='UPLOAD'
  AND f.AttachmentFieldConfigurationId IN @ConfigurationIds", new
            {
                stage.ExternalFormConfiguration.FormVersionId,
                ConfigurationIds = requiredConfigurationIds
            });
            if (mappedConfigurationCount != requiredConfigurationIds.Length)
                return (null, $"The published form selected for {stage.StageName} does not contain every requested global document field.");
        }
        var templateIds = request.Stages.SelectMany(x => x.Actions.Select(a => a.TemplateId)
            .Append(x.OfferConfiguration?.OfferTemplateId)
            .Concat(x.ProcessDocumentRequirements.Select(document => document.TemplateId)))
            .Where(x => x is > 0).Select(x => x!.Value).Distinct().ToArray();
        if (templateIds.Length > 0)
        {
            var validTemplates = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_templates
WHERE Id IN @Ids AND ClientId IN (0,@ClientId) AND IsActive=TRUE", new { Ids = templateIds, ClientId = definition.ClientId });
            if (validTemplates != templateIds.Length) return (null, "One or more stage templates are inactive or belong to another client.");
        }
        var workflowValidation = await ValidateWorkflowBindingsAsync(db, request.Stages, request.Transitions, definition.ClientId);
        if (workflowValidation.Length > 0) return (null, workflowValidation);

        await using var tx = await db.BeginTransactionAsync();
        long versionId = request.Id;
        if (versionId == 0)
        {
            var number = await db.ExecuteScalarAsync<int>("SELECT COALESCE(MAX(VersionNumber),0)+1 FROM recruitment_pipeline_versions WHERE PipelineDefinitionId=@Id", new { Id = definition.Id }, tx);
            versionId = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_pipeline_versions
(PipelineDefinitionId,VersionNumber,Status,ScopeType,SlaMode,OverallSlaMinutes,CreatedByUserId)
VALUES (@PipelineDefinitionId,@VersionNumber,'Draft',@ScopeType,@SlaMode,@OverallSlaMinutes,@UserId);SELECT LAST_INSERT_ID();",
                new { request.PipelineDefinitionId, VersionNumber = number, request.ScopeType, request.SlaMode, request.OverallSlaMinutes, UserId = user.Id }, tx);
        }
        else
        {
            var editable = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_pipeline_versions v JOIN recruitment_pipeline_definitions d ON d.Id=v.PipelineDefinitionId
WHERE v.Id=@Id AND v.PipelineDefinitionId=@DefinitionId AND v.Status='Draft' AND d.ClientId=@ClientId",
                new { Id = versionId, DefinitionId = definition.Id, definition.ClientId }, tx);
            if (editable == 0) return (null, "Only a draft pipeline version can be edited.");
            await db.ExecuteAsync(@"UPDATE recruitment_pipeline_versions SET ScopeType=@ScopeType,SlaMode=@SlaMode,
OverallSlaMinutes=@OverallSlaMinutes WHERE Id=@Id", new { Id = versionId, request.ScopeType, request.SlaMode, request.OverallSlaMinutes }, tx);
            await db.ExecuteAsync(@"DELETE recipient FROM recruitment_stage_action_recipients recipient
JOIN recruitment_pipeline_stage_actions actionRow ON actionRow.Id=recipient.StageActionId
JOIN recruitment_pipeline_stages stageRow ON stageRow.Id=actionRow.PipelineStageId
WHERE stageRow.PipelineVersionId=@Id;
DELETE panel FROM recruitment_stage_default_panel_members panel
JOIN recruitment_pipeline_stages stageRow ON stageRow.Id=panel.PipelineStageId
WHERE stageRow.PipelineVersionId=@Id", new { Id = versionId }, tx);
            await db.ExecuteAsync("DELETE FROM recruitment_pipeline_stages WHERE PipelineVersionId=@Id", new { Id = versionId }, tx);
        }

        var stageIdsByCode = new Dictionary<string, long>(StringComparer.OrdinalIgnoreCase);
        var stageIdsByRequestId = new Dictionary<long, long>();
        foreach (var stage in request.Stages.OrderBy(x => x.DisplayOrder))
        {
            var stageCode = stage.StageCode.Trim().ToUpperInvariant();
            var stageId = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_pipeline_stages
(PipelineVersionId,StageCode,StageName,StageType,CardScope,StageNumber,DisplayOrder,SlaDurationMinutes,SlaWarningMinutes,TargetOffsetMinutes,StakeholderCode,AllowPause,PauseBehavior,ApprovalWorkflowId,RequiresApproval,CalendarEnabled,AllowSkip,IsInitial,IsTerminal,IsActive)
VALUES (@PipelineVersionId,@StageCode,@StageName,@StageType,@CardScope,@StageNumber,@DisplayOrder,@SlaDurationMinutes,@SlaWarningMinutes,@TargetOffsetMinutes,@StakeholderCode,@AllowPause,@PauseBehavior,@ApprovalWorkflowId,@RequiresApproval,@CalendarEnabled,@AllowSkip,@IsInitial,@IsTerminal,@IsActive);SELECT LAST_INSERT_ID();",
                new { PipelineVersionId = versionId, StageCode = stageCode, StageName = stage.StageName.Trim(), stage.StageType, stage.CardScope, stage.StageNumber, stage.DisplayOrder, SlaDurationMinutes = Math.Max(0, stage.SlaDurationMinutes), SlaWarningMinutes = Math.Max(0, stage.SlaWarningMinutes), TargetOffsetMinutes = stage.TargetOffsetMinutes is < 0 ? null : stage.TargetOffsetMinutes, StakeholderCode = (stage.StakeholderCode ?? "").Trim().ToUpperInvariant(), stage.AllowPause, PauseBehavior = Canonical(new[] { "ShiftStageAndOverall", "ShiftStageOnly", "NoShift" }, stage.PauseBehavior, "ShiftStageAndOverall"), stage.ApprovalWorkflowId, stage.RequiresApproval, stage.CalendarEnabled, stage.AllowSkip, stage.IsInitial, stage.IsTerminal, stage.IsActive }, tx);
            stageIdsByCode[stageCode] = stageId;
            if (stage.Id != 0) stageIdsByRequestId[stage.Id] = stageId;
            await InsertStageBehaviorAsync(db, tx, stageId, stage);
            if (stage.StageType.Equals("Interview", StringComparison.OrdinalIgnoreCase))
                await InsertInterviewStageConfigurationAsync(db, tx, stageId, stage.InterviewConfiguration, definition.ClientId);
        }

        foreach (var transition in request.Transitions.OrderBy(x => x.DisplayOrder))
        {
            var fromId = ResolveStageId(transition.FromStageId, transition.FromStageCode, stageIdsByRequestId, stageIdsByCode);
            var toId = ResolveStageId(transition.ToStageId, transition.ToStageCode, stageIdsByRequestId, stageIdsByCode);
            if (fromId == 0 || toId == 0 || fromId == toId) return (null, "Every transition must reference two different stages in this pipeline version.");
            var transitionId = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_pipeline_transitions
(PipelineVersionId,FromStageId,ToStageId,OutcomeCode,ActionLabel,ApprovalWorkflowId,RequiresReason,IsActive,DisplayOrder)
VALUES (@PipelineVersionId,@FromStageId,@ToStageId,@OutcomeCode,@ActionLabel,@ApprovalWorkflowId,@RequiresReason,@IsActive,@DisplayOrder);SELECT LAST_INSERT_ID();",
                new { PipelineVersionId = versionId, FromStageId = fromId, ToStageId = toId, OutcomeCode = transition.OutcomeCode.Trim().ToUpperInvariant(), ActionLabel = transition.ActionLabel.Trim(), transition.ApprovalWorkflowId, transition.RequiresReason, transition.IsActive, transition.DisplayOrder }, tx);
            foreach (var rule in transition.Rules.OrderBy(x => x.DisplayOrder))
                await db.ExecuteAsync(@"INSERT INTO recruitment_pipeline_transition_rules
(TransitionId,RuleType,ComparisonOperator,TextValue,IntegerValue,DecimalValue,BooleanValue,IsMandatory,ErrorMessage,DisplayOrder)
VALUES (@TransitionId,@RuleType,@ComparisonOperator,@TextValue,@IntegerValue,@DecimalValue,@BooleanValue,@IsMandatory,@ErrorMessage,@DisplayOrder)",
                    new { TransitionId = transitionId, RuleType = rule.RuleType.Trim().ToUpperInvariant(), ComparisonOperator = rule.ComparisonOperator.Trim().ToUpperInvariant(), rule.TextValue, rule.IntegerValue, rule.DecimalValue, rule.BooleanValue, rule.IsMandatory, rule.ErrorMessage, rule.DisplayOrder }, tx);
        }
        await ReviewCloneWarningsOnSaveAsync(db, tx, definition.ClientId, versionId, request.AcknowledgeCloneWarnings);
        var previousRollback = await RecruitmentRollbackRules.ReadAsync(db, definition.ClientId, versionId, tx);
        await RecruitmentPipelineStageAccess.SaveAsync(db, tx, definition.ClientId, versionId, request.Stages);
        var rollbackJson = JsonSerializer.Serialize(request.AllRejectedRollback);
        await db.ExecuteAsync(@"INSERT INTO modulesettings(client_id,ModuleCode,IsEnabled,SettingsJson)
VALUES(@ClientId,@Key,TRUE,@Json)
ON DUPLICATE KEY UPDATE SettingsJson=@Json,IsEnabled=TRUE,UpdatedAt=UTC_TIMESTAMP()",
            new { definition.ClientId, Key = RecruitmentRollbackRules.Key(versionId), Json = rollbackJson }, tx);
        if (JsonSerializer.Serialize(previousRollback) != rollbackJson)
            await db.ExecuteAsync(@"INSERT INTO recruitment_audit(EntityType,EntityId,Action,OldValueJson,NewValueJson,ChangedByUserId)
VALUES('RecruitmentPipelineRollbackRule',@VersionId,'Configure all-candidate rollback',@Before,@After,@UserId)",
                new { VersionId = versionId, Before = JsonSerializer.Serialize(previousRollback), After = rollbackJson, UserId = user.Id }, tx);
        await tx.CommitAsync();
        return (await GetPipelineVersionAsync(versionId, user), "");
    }

    public async Task<(RecruitmentPipelineVersion? Row, string Error)> PublishPipelineVersionAsync(long id, AuthUser user)
    {
        var version = await GetPipelineVersionAsync(id, user);
        if (version is null) return (null, "Pipeline version was not found.");
        if (version.Stages.Any(s => s.AccessPolicy?.Restricted == true) && !RecruitmentPipelineStageAccess.IsAdministrator(user))
            return (null, "A platform administrator must publish restricted stage access.");
        if (version.CloneWarnings.Count > 0) return (null, "Review the copied client mappings and access, then acknowledge the copy review and save the draft before publishing.");
        var cloneReferenceError = CloneReferenceError(version.Stages, version.Transitions);
        if (cloneReferenceError.Length > 0) return (null, cloneReferenceError);
        if (!version.Status.Equals("Draft", StringComparison.OrdinalIgnoreCase)) return (null, "Only a draft pipeline version can be published.");
        var rollbackValidation = RecruitmentRollbackRules.Validate(version.AllRejectedRollback, version.Stages);
        if (rollbackValidation.Length > 0) return (null, rollbackValidation);
        var validation = ValidatePipelineDraft(new SaveRecruitmentPipelineVersion { Id = version.Id, PipelineDefinitionId = version.PipelineDefinitionId, ScopeType = version.ScopeType, SlaMode = version.SlaMode, OverallSlaMinutes = version.OverallSlaMinutes, Stages = version.Stages, Transitions = version.Transitions });
        if (validation.Length > 0) return (null, validation);
        await using var db = Db();
        await db.OpenAsync();
        var clientId = await db.ExecuteScalarAsync<int?>("SELECT ClientId FROM recruitment_pipeline_definitions WHERE Id=@Id", new { Id = version.PipelineDefinitionId });
        if (!clientId.HasValue) return (null, "Pipeline definition was not found.");
        var workflowValidation = await ValidateWorkflowBindingsAsync(db, version.Stages, version.Transitions, clientId.Value);
        if (workflowValidation.Length > 0) return (null, workflowValidation);
        await using var tx = await db.BeginTransactionAsync();
        await db.ExecuteScalarAsync<long>("SELECT Id FROM recruitment_pipeline_definitions WHERE Id=@Id FOR UPDATE", new { Id = version.PipelineDefinitionId }, tx);
        var latestStatus = await db.ExecuteScalarAsync<string>("SELECT Status FROM recruitment_pipeline_versions WHERE Id=@Id FOR UPDATE", new { Id = id }, tx);
        if (latestStatus != "Draft") return (null, "This version was already published. Refresh the pipeline.");
        await db.ExecuteAsync("UPDATE recruitment_pipeline_versions SET Status='Retired' WHERE PipelineDefinitionId=@DefinitionId AND Status='Published' AND Id<>@Id", new { DefinitionId = version.PipelineDefinitionId, Id = id }, tx);
        await db.ExecuteAsync("UPDATE recruitment_pipeline_versions SET Status='Published',PublishedByUserId=@UserId,PublishedAtUtc=UTC_TIMESTAMP() WHERE Id=@Id", new { Id = id, UserId = user.Id }, tx);
        await db.ExecuteAsync("UPDATE recruitment_pipeline_definitions SET CurrentPublishedVersionId=@Id,UpdatedAtUtc=UTC_TIMESTAMP() WHERE Id=@DefinitionId", new { Id = id, DefinitionId = version.PipelineDefinitionId }, tx);
        await PromotePipelineAssignmentsAsync(db, tx, version.PipelineDefinitionId, id, user.Id);
        await tx.CommitAsync();
        return (await GetPipelineVersionAsync(id, user), "");
    }

    public async Task<(RecruitmentPositionPipelineAssignment? Row, string Error)> AssignPipelineAsync(AssignRecruitmentPipelineRequest request, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var source = await db.QueryFirstOrDefaultAsync<AssignmentSourceRow>(@"SELECT p.ClientId,v.Status,v.ScopeType,d.ClientId PipelineClientId
FROM recruitment_open_positions p CROSS JOIN recruitment_pipeline_versions v JOIN recruitment_pipeline_definitions d ON d.Id=v.PipelineDefinitionId
WHERE p.Id=@PositionId AND v.Id=@PipelineVersionId", request);
        if (source is null || source.ClientId != source.PipelineClientId || !source.Status.Equals("Published", StringComparison.OrdinalIgnoreCase)) return (null, "Select a published pipeline belonging to the position's client.");
        if (user.ClientId is not null && user.ClientId != source.ClientId) return (null, "Open position was not found.");
        if (request.JobPostingId is not null)
        {
            var validPosting = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_job_postings WHERE Id=@Id AND PositionId=@PositionId AND ClientId=@ClientId", new { Id = request.JobPostingId, request.PositionId, source.ClientId });
            if (validPosting == 0) return (null, "Job posting does not belong to this open position.");
        }
        await using var tx = await db.BeginTransactionAsync();
        await db.ExecuteAsync(@"UPDATE recruitment_position_pipeline_assignments assignmentRow
JOIN recruitment_pipeline_versions assignedVersion ON assignedVersion.Id=assignmentRow.PipelineVersionId
SET assignmentRow.IsActive=FALSE
WHERE assignmentRow.PositionId=@PositionId AND assignmentRow.IsActive=TRUE
AND ((@JobPostingId IS NULL AND assignmentRow.JobPostingId IS NULL) OR assignmentRow.JobPostingId=@JobPostingId)
AND (@ScopeType='Hybrid' OR assignedVersion.ScopeType='Hybrid' OR assignedVersion.ScopeType=@ScopeType)",
            new { request.PositionId, request.JobPostingId, source.ScopeType }, tx);
        var id = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_position_pipeline_assignments
(PositionId,JobPostingId,PipelineVersionId,IsActive,AssignedByUserId) VALUES (@PositionId,@JobPostingId,@PipelineVersionId,TRUE,@UserId);SELECT LAST_INSERT_ID();",
            new { request.PositionId, request.JobPostingId, request.PipelineVersionId, UserId = user.Id }, tx);
        await tx.CommitAsync();
        return (await db.QueryFirstAsync<RecruitmentPositionPipelineAssignment>("SELECT * FROM recruitment_position_pipeline_assignments WHERE Id=@Id", new { Id = id }), "");
    }

    public async Task<RecruitmentPositionPipelineAssignment?> GetPositionPipelineAssignmentAsync(long positionId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var position = await db.QueryFirstOrDefaultAsync<RecruitmentOpenPosition>("SELECT ClientId,JobLocation FROM recruitment_open_positions WHERE Id=@Id", new { Id = positionId });
        if (position is null || !await RecruitmentAccessScope.CanAccessLocationAsync(db, user, position.ClientId, position.JobLocation)) return null;
        return await db.QueryFirstOrDefaultAsync<RecruitmentPositionPipelineAssignment>(@"SELECT a.* FROM recruitment_position_pipeline_assignments a
JOIN recruitment_open_positions p ON p.Id=a.PositionId
JOIN recruitment_pipeline_versions v ON v.Id=a.PipelineVersionId AND v.ScopeType IN ('Position','Hybrid')
WHERE a.PositionId=@PositionId AND a.JobPostingId IS NULL AND a.IsActive=TRUE AND (@ClientId IS NULL OR p.ClientId=@ClientId)
ORDER BY a.AssignedAtUtc DESC,a.Id DESC LIMIT 1", new { PositionId = positionId, user.ClientId });
    }

    public async Task<IEnumerable<RecruitmentInterviewCompetencyDefinition>> GetInterviewCompetenciesAsync(int? clientId, AuthUser user)
    {
        var scope = user.ClientId ?? clientId;
        await using var db = Db();
        await db.OpenAsync();
        return await db.QueryAsync<RecruitmentInterviewCompetencyDefinition>("SELECT * FROM recruitment_interview_competency_definitions WHERE (@ClientId IS NULL OR ClientId=@ClientId) ORDER BY IsActive DESC,CompetencyName", new { ClientId = scope });
    }

    public async Task<IEnumerable<RecruitmentPipelineStageAction>> GetStageActionsAsync(long stageId, string triggerEvent, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        if (!await RecruitmentPipelineStageAccess.AllowsStageAsync(db, stageId, user)) return [];
        return await db.QueryAsync<RecruitmentPipelineStageAction>(@"SELECT a.* FROM recruitment_pipeline_stage_actions a
JOIN recruitment_pipeline_stages s ON s.Id=a.PipelineStageId
JOIN recruitment_pipeline_versions v ON v.Id=s.PipelineVersionId
JOIN recruitment_pipeline_definitions d ON d.Id=v.PipelineDefinitionId
WHERE a.PipelineStageId=@StageId AND a.TriggerEvent=@TriggerEvent AND a.IsActive=TRUE
AND (@ClientId IS NULL OR d.ClientId=@ClientId) ORDER BY a.ExecutionOrder,a.Id",
            new { StageId = stageId, TriggerEvent = triggerEvent, user.ClientId });
    }

    public async Task<(RecruitmentInterviewCompetencyDefinition? Row, string Error)> SaveInterviewCompetencyAsync(RecruitmentInterviewCompetencyDefinition request, AuthUser user)
    {
        if (user.Id <= 0 || !user.IsActive || user.MustChangePassword || !RecruitmentPermissions.CanConfigure(user)
            || !SelectedClientAccess.Allows(user, request.ClientId)) throw new UnauthorizedAccessException();
        // The score-component editor has an explicit client. A selected-client
        // user's remembered shell client must never redirect this write.
        var clientId = request.ClientId;
        var code = Regex.Replace((request.CompetencyCode ?? "").Trim().ToUpperInvariant(), "\\s+", "_");
        if (clientId <= 0 || !Regex.IsMatch(code, "^[A-Z0-9_-]{2,80}$") || string.IsNullOrWhiteSpace(request.CompetencyName)) return (null, "Client, competency code and name are required.");
        await using var db = Db();
        await db.OpenAsync();
        if (!await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM clients WHERE Id=@Id AND IsActive=TRUE)", new { Id = clientId }))
            return (null, "Select an active client for this score component.");
        try
        {
            if (request.Id == 0)
                request.Id = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_interview_competency_definitions
(ClientId,CompetencyCode,CompetencyName,Description,IsActive) VALUES (@ClientId,@Code,@Name,@Description,@IsActive);SELECT LAST_INSERT_ID();",
                    new { ClientId = clientId, Code = code, Name = request.CompetencyName.Trim(), Description = request.Description?.Trim() ?? "", request.IsActive });
            else
            {
                var updated = await db.ExecuteAsync(@"UPDATE recruitment_interview_competency_definitions SET CompetencyCode=@Code,CompetencyName=@Name,
Description=@Description,IsActive=@IsActive WHERE Id=@Id AND ClientId=@ClientId", new { request.Id, ClientId = clientId, Code = code, Name = request.CompetencyName.Trim(), Description = request.Description?.Trim() ?? "", request.IsActive });
                if (updated == 0) return (null, "Interview competency was not found.");
            }
        }
        catch (MySqlException ex) when (ex.Number == 1062) { return (null, "Competency code already exists for this client."); }
        return (await db.QueryFirstAsync<RecruitmentInterviewCompetencyDefinition>("SELECT * FROM recruitment_interview_competency_definitions WHERE Id=@Id", new { request.Id }), "");
    }

    public async Task<(long? PipelineInstanceId, string Error)> EnsureApplicationPipelineAsync(long applicationId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var application = await db.QueryFirstOrDefaultAsync<ApplicationSourceRow>("SELECT Id,PositionId,ClientId,JobPostingId FROM recruitment_candidate_applications WHERE Id=@Id", new { Id = applicationId });
        if (application is null || (user.ClientId is not null && user.ClientId != application.ClientId)) return (null, "Candidate application was not found.");
        if (!await RecruitmentPipelineStageAccess.AllowsApplicationAsync(db, applicationId, user)) return (null, "Candidate application was not found in your assigned pipeline stages.");
        if (RecruitmentAccessScope.IsRestricted(user) && !await RecruitmentAccessScope.CanAccessApplicationWorkLocationAsync(db, user, applicationId)) return (null, "Candidate application was not found in your work location scope.");
        var existing = await db.ExecuteScalarAsync<long?>("SELECT Id FROM recruitment_application_pipeline_instances WHERE ApplicationId=@Id", new { Id = applicationId });
        if (existing is not null) return (existing, "");
        var assignment = await ResolveApplicationPipelineAssignmentAsync(db, application, user.Id);
        if (assignment is null) return (null, "No published application pipeline is available for this open position.");
        var initial = await db.QueryFirstOrDefaultAsync<RecruitmentPipelineStage>(@"SELECT * FROM recruitment_pipeline_stages
WHERE PipelineVersionId=@PipelineVersionId AND CardScope='Application' AND IsActive=TRUE
ORDER BY IsInitial DESC,DisplayOrder,Id LIMIT 1", assignment);
        if (initial is null) return (null, "Assigned pipeline does not have an active application stage.");
        if (!await RecruitmentPipelineStageAccess.AllowsStageAsync(db, initial.Id, user)) return (null, "The initial candidate stage is not assigned to your roles or login.");
        await using var tx = await db.BeginTransactionAsync();
        var pipelineId = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_application_pipeline_instances
(ApplicationId,PipelineVersionId,PositionPipelineAssignmentId,Status) VALUES (@ApplicationId,@PipelineVersionId,@AssignmentId,'Active');SELECT LAST_INSERT_ID();",
            new { ApplicationId = applicationId, assignment.PipelineVersionId, AssignmentId = assignment.Id }, tx);
        var stageId = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_application_stage_instances
(ApplicationPipelineInstanceId,ApplicationId,PipelineStageId,Status,EnteredAtUtc,DueAtUtc,EnteredByUserId)
VALUES (@PipelineId,@ApplicationId,@StageId,'Active',UTC_TIMESTAMP(),CASE WHEN @SlaMinutes>0 THEN TIMESTAMPADD(MINUTE,@SlaMinutes,UTC_TIMESTAMP()) ELSE NULL END,@UserId);SELECT LAST_INSERT_ID();",
            new { PipelineId = pipelineId, ApplicationId = applicationId, StageId = initial.Id, SlaMinutes = initial.SlaDurationMinutes, UserId = user.Id }, tx);
        await db.ExecuteAsync("UPDATE recruitment_application_pipeline_instances SET CurrentStageInstanceId=@StageId WHERE Id=@PipelineId", new { StageId = stageId, PipelineId = pipelineId }, tx);
        await db.ExecuteAsync(@"UPDATE recruitment_candidate_applications SET PipelineInstanceId=@PipelineId,CurrentPipelineStageInstanceId=@StageId,
CurrentStage=@StageName,LastStageChangedAt=UTC_TIMESTAMP(),UpdatedAt=UTC_TIMESTAMP() WHERE Id=@ApplicationId",
            new { PipelineId = pipelineId, StageId = stageId, StageName = initial.StageName, ApplicationId = applicationId }, tx);
        await AddStageEventAsync(db, tx, stageId, "Entered", $"Entered {initial.StageName}", "Pipeline started", user.Id);
        await tx.CommitAsync();
        return (pipelineId, "");
    }

    private static async Task<RecruitmentPositionPipelineAssignment?> ResolveApplicationPipelineAssignmentAsync(
        MySqlConnection db,
        ApplicationSourceRow application,
        int actorUserId)
    {
        var assignment = await db.QueryFirstOrDefaultAsync<RecruitmentPositionPipelineAssignment>(@"SELECT assignmentRow.*
FROM recruitment_position_pipeline_assignments assignmentRow
JOIN recruitment_pipeline_versions versionRow ON versionRow.Id=assignmentRow.PipelineVersionId
JOIN recruitment_pipeline_definitions definition ON definition.Id=versionRow.PipelineDefinitionId AND definition.CurrentPublishedVersionId=versionRow.Id
WHERE assignmentRow.PositionId=@PositionId AND assignmentRow.IsActive=TRUE
  AND versionRow.Status='Published'
  AND versionRow.ScopeType IN ('Application','Hybrid')
  AND (assignmentRow.JobPostingId=@JobPostingId OR assignmentRow.JobPostingId IS NULL)
  AND EXISTS (SELECT 1 FROM recruitment_pipeline_stages stageRow
              WHERE stageRow.PipelineVersionId=versionRow.Id AND stageRow.CardScope='Application' AND stageRow.IsActive=TRUE)
ORDER BY (assignmentRow.JobPostingId=@JobPostingId) DESC,assignmentRow.AssignedAtUtc DESC,assignmentRow.Id DESC LIMIT 1", application);
        if (assignment is not null) return assignment;

        var versions = (await db.QueryAsync<long>(@"SELECT versionRow.Id
FROM recruitment_pipeline_versions versionRow
JOIN recruitment_pipeline_definitions definition ON definition.Id=versionRow.PipelineDefinitionId
WHERE definition.ClientId=@ClientId AND definition.IsActive=TRUE
  AND definition.CurrentPublishedVersionId=versionRow.Id AND versionRow.Status='Published'
  AND versionRow.ScopeType IN ('Application','Hybrid')
  AND EXISTS (SELECT 1 FROM recruitment_pipeline_stages stageRow
              WHERE stageRow.PipelineVersionId=versionRow.Id AND stageRow.CardScope='Application' AND stageRow.IsActive=TRUE)",
            new { application.ClientId })).Distinct().ToList();
        if (versions.Count != 1) return null;

        await db.ExecuteAsync(@"INSERT INTO recruitment_position_pipeline_assignments
(PositionId,JobPostingId,PipelineVersionId,IsActive,AssignedByUserId)
SELECT @PositionId,NULL,@PipelineVersionId,TRUE,@ActorUserId FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM recruitment_position_pipeline_assignments assignmentRow
                  WHERE assignmentRow.PositionId=@PositionId AND assignmentRow.JobPostingId IS NULL
                    AND assignmentRow.PipelineVersionId=@PipelineVersionId AND assignmentRow.IsActive=TRUE)",
            new { application.PositionId, PipelineVersionId = versions[0], ActorUserId = Math.Max(0, actorUserId) });
        return await db.QueryFirstOrDefaultAsync<RecruitmentPositionPipelineAssignment>(@"SELECT *
FROM recruitment_position_pipeline_assignments
WHERE PositionId=@PositionId AND JobPostingId IS NULL AND PipelineVersionId=@PipelineVersionId AND IsActive=TRUE
ORDER BY Id DESC LIMIT 1", new { application.PositionId, PipelineVersionId = versions[0] });
    }

    public async Task<RecruitmentPipelineBoard?> GetPipelineBoardAsync(long positionId, AuthUser user, long? jobPostingId = null, int? workLocationId = null)
    {
        await using var db = Db();
        await db.OpenAsync();
        var position = await db.QueryFirstOrDefaultAsync<PositionBoardRow>("SELECT p.Id PositionId,p.PositionCode,p.PositionTitle,p.ClientId,NULLIF(p.BranchId,0) WorkLocationId,COALESCE(w.Name,'') WorkLocationName FROM recruitment_open_positions p LEFT JOIN worklocations w ON w.Id=p.BranchId AND w.ClientId=p.ClientId WHERE p.Id=@Id", new { Id = positionId });
        if (position is null || (user.ClientId is not null && user.ClientId != position.ClientId)) return null;
        if (workLocationId is > 0 && position.WorkLocationId != workLocationId) return null;
        if ((RecruitmentAccessScope.IsRestricted(user) || workLocationId is > 0)
            && !await RecruitmentAccessScope.CanAccessWorkLocationIdAsync(db, user, position.ClientId, position.WorkLocationId)) return null;
        await EnsureMissingApplicationPipelinesAsync(user.ClientId, positionId, jobPostingId, user);
        var assignment = await db.QueryFirstOrDefaultAsync<RecruitmentPositionPipelineAssignment>(@"SELECT assignmentRow.* FROM recruitment_position_pipeline_assignments assignmentRow
JOIN recruitment_pipeline_versions versionRow ON versionRow.Id=assignmentRow.PipelineVersionId AND versionRow.ScopeType IN ('Application','Hybrid')
WHERE assignmentRow.PositionId=@Id AND assignmentRow.IsActive=TRUE
AND ((@JobPostingId IS NULL AND assignmentRow.JobPostingId IS NULL)
 OR (@JobPostingId IS NOT NULL AND (assignmentRow.JobPostingId=@JobPostingId OR assignmentRow.JobPostingId IS NULL)))
ORDER BY CASE WHEN assignmentRow.JobPostingId=@JobPostingId THEN 0 ELSE 1 END,assignmentRow.AssignedAtUtc DESC,assignmentRow.Id DESC LIMIT 1", new { Id = positionId, JobPostingId = jobPostingId });
        if (assignment is null) return new RecruitmentPipelineBoard { ClientId = position.ClientId, WorkLocationId = position.WorkLocationId, WorkLocationName = position.WorkLocationName, PositionId = positionId, JobPostingId = jobPostingId, PositionCode = position.PositionCode, PositionTitle = position.PositionTitle };
        var board = new RecruitmentPipelineBoard { ClientId = position.ClientId, WorkLocationId = position.WorkLocationId, WorkLocationName = position.WorkLocationName, PositionId = positionId, JobPostingId = jobPostingId, PositionCode = position.PositionCode, PositionTitle = position.PositionTitle, PipelineVersionId = assignment.PipelineVersionId };
        board.Lanes = (await db.QueryAsync<RecruitmentPipelineBoardLane>(@"SELECT Id StageId,StageCode,StageName,StageType,CardScope,DisplayOrder,SlaDurationMinutes,SlaWarningMinutes,AllowPause,PauseBehavior,IsTerminal
FROM recruitment_pipeline_stages WHERE PipelineVersionId=@PipelineVersionId AND CardScope='Application' AND IsActive=TRUE ORDER BY DisplayOrder,Id", assignment)).ToList();
        if (board.Lanes.Count > 0)
        {
            var processRequirements = (await db.QueryAsync<RecruitmentStageProcessDocumentRequirement>(@"SELECT * FROM recruitment_stage_process_document_requirements
WHERE PipelineStageId IN @Ids ORDER BY DisplayOrder,Id", new { Ids = board.Lanes.Select(lane => lane.StageId).ToArray() })).ToLookup(requirement => requirement.PipelineStageId);
            foreach (var lane in board.Lanes) lane.ProcessDocumentRequirements = processRequirements[lane.StageId].ToList();
        }
        var cards = (await db.QueryAsync<BoardCardRow>(@"SELECT s.PipelineStageId StageId,a.Id ApplicationId,a.ApplicationCode,a.CandidateId,
CONCAT(c.FirstName,' ',c.LastName) CandidateName,c.Email CandidateEmail,
a.PositionId,positionContext.PositionTitle,positionContext.PositionCode,
CASE WHEN ps.StageType='Rejected' THEN COALESCE((SELECT previousStage.StageName FROM recruitment_application_stage_instances previousInstance
 JOIN recruitment_pipeline_stages previousStage ON previousStage.Id=previousInstance.PipelineStageId
 WHERE previousInstance.ApplicationId=a.Id AND previousInstance.Id<s.Id AND previousInstance.Status='Completed'
 ORDER BY previousInstance.Id DESC LIMIT 1),'') ELSE '' END RejectedFromStageName,a.RejectedAt RejectedAtUtc,
(SELECT COALESCE(sc.OverrideScore,sc.TotalScore) FROM recruitment_application_scores sc WHERE sc.ApplicationId=a.Id AND sc.IsCurrent=TRUE ORDER BY sc.ScoredAt DESC LIMIT 1) AtsScore,
(SELECT interviewRow.OverallScore FROM recruitment_interviews interviewRow
 WHERE interviewRow.ApplicationId=a.Id
 AND EXISTS (SELECT 1 FROM recruitment_interview_feedback feedbackRow WHERE feedbackRow.InterviewId=interviewRow.Id)
 ORDER BY interviewRow.ScheduledStart DESC,interviewRow.Id DESC LIMIT 1) InterviewScore,
s.EnteredAtUtc,
CASE WHEN s.DueAtUtc IS NULL THEN NULL ELSE TIMESTAMPADD(SECOND,CASE WHEN ps.PauseBehavior='NoShift' THEN 0 ELSE COALESCE((SELECT SUM(TIMESTAMPDIFF(SECOND,pp.PausedAtUtc,UTC_TIMESTAMP())) FROM recruitment_stage_pause_periods pp WHERE pp.StageInstanceId=s.Id AND pp.ResumedAtUtc IS NULL),0) END,s.DueAtUtc) END DueAtUtc,
GREATEST(0,TIMESTAMPDIFF(SECOND,s.EnteredAtUtc,UTC_TIMESTAMP())-s.PausedDurationSeconds-COALESCE((SELECT SUM(TIMESTAMPDIFF(SECOND,pp.PausedAtUtc,UTC_TIMESTAMP())) FROM recruitment_stage_pause_periods pp WHERE pp.StageInstanceId=s.Id AND pp.ResumedAtUtc IS NULL),0)) ElapsedSeconds,
CASE WHEN s.DueAtUtc IS NULL THEN 0 ELSE GREATEST(0,TIMESTAMPDIFF(SECOND,UTC_TIMESTAMP(),TIMESTAMPADD(SECOND,CASE WHEN ps.PauseBehavior='NoShift' THEN 0 ELSE COALESCE((SELECT SUM(TIMESTAMPDIFF(SECOND,pp.PausedAtUtc,UTC_TIMESTAMP())) FROM recruitment_stage_pause_periods pp WHERE pp.StageInstanceId=s.Id AND pp.ResumedAtUtc IS NULL),0) END,s.DueAtUtc))) END RemainingSeconds,
s.PausedDurationSeconds+COALESCE((SELECT SUM(TIMESTAMPDIFF(SECOND,pp.PausedAtUtc,UTC_TIMESTAMP())) FROM recruitment_stage_pause_periods pp WHERE pp.StageInstanceId=s.Id AND pp.ResumedAtUtc IS NULL),0) PausedDurationSeconds,
CASE WHEN ps.SlaWarningMinutes>0 AND s.DueAtUtc IS NOT NULL AND TIMESTAMPDIFF(SECOND,UTC_TIMESTAMP(),TIMESTAMPADD(SECOND,CASE WHEN ps.PauseBehavior='NoShift' THEN 0 ELSE COALESCE((SELECT SUM(TIMESTAMPDIFF(SECOND,pp.PausedAtUtc,UTC_TIMESTAMP())) FROM recruitment_stage_pause_periods pp WHERE pp.StageInstanceId=s.Id AND pp.ResumedAtUtc IS NULL),0) END,s.DueAtUtc)) BETWEEN 0 AND ps.SlaWarningMinutes*60 THEN TRUE ELSE FALSE END IsSlaWarning,
CASE WHEN s.DueAtUtc IS NOT NULL AND TIMESTAMPADD(SECOND,CASE WHEN ps.PauseBehavior='NoShift' THEN 0 ELSE COALESCE((SELECT SUM(TIMESTAMPDIFF(SECOND,pp.PausedAtUtc,UTC_TIMESTAMP())) FROM recruitment_stage_pause_periods pp WHERE pp.StageInstanceId=s.Id AND pp.ResumedAtUtc IS NULL),0) END,s.DueAtUtc)<UTC_TIMESTAMP() THEN TRUE ELSE FALSE END IsSlaBreached,s.Status StageStatus,
(SELECT COUNT(*) FROM recruitment_pipeline_stage_actions stageAction
 WHERE stageAction.PipelineStageId=s.PipelineStageId AND stageAction.IsActive=TRUE AND stageAction.IsBlocking=TRUE
 AND stageAction.TriggerEvent IN ('OnEntry','OnSubmission')
 AND NOT EXISTS (SELECT 1 FROM recruitment_stage_action_executions execution
  WHERE execution.StageInstanceId=s.Id AND execution.StageActionId=stageAction.Id
  AND execution.TriggerEvent=stageAction.TriggerEvent AND execution.Status='Completed')) PendingBlockingActionCount,
(SELECT COUNT(*) FROM recruitment_stage_action_executions execution
 WHERE execution.StageInstanceId=s.Id AND execution.Status='Failed') FailedActionCount
FROM recruitment_application_stage_instances s
JOIN recruitment_candidate_applications a ON a.Id=s.ApplicationId
JOIN recruitment_open_positions positionContext ON positionContext.Id=a.PositionId
JOIN recruitment_candidates c ON c.Id=a.CandidateId
JOIN recruitment_pipeline_stages ps ON ps.Id=s.PipelineStageId
JOIN recruitment_application_pipeline_instances pi ON pi.Id=s.ApplicationPipelineInstanceId AND pi.CurrentStageInstanceId=s.Id
WHERE a.PositionId=@PositionId AND pi.PipelineVersionId=@PipelineVersionId AND s.Status IN ('Active','Paused')
AND (@JobPostingId IS NULL OR a.JobPostingId=@JobPostingId)
ORDER BY s.EnteredAtUtc", new { PositionId = positionId, assignment.PipelineVersionId, JobPostingId = jobPostingId })).ToList();
        await RecruitmentTalentRepository.ApplyBoardEligibilityAsync(db, cards.Select(x => x.Card).ToList());
        foreach (var card in cards) { card.ClientId = position.ClientId; card.WorkLocationId = position.WorkLocationId; card.WorkLocationName = position.WorkLocationName; }
        foreach (var lane in board.Lanes)
            lane.Applications = cards.Where(x => x.StageId == lane.StageId
                && RecruitmentEligibility.CanEnterPipeline(x.Card.EligibilityStatus, x.Card.AtsScore, x.Card.AtsShortlistThreshold)).Select(x => x.Card).ToList();
        await ApplyBoardStageAccessAsync(db, board, user);
        return board;
    }

    public async Task<RecruitmentPipelineWorkspace?> GetPipelineWorkspaceAsync(int? clientId, long? positionId, long? jobPostingId, AuthUser user, int? workLocationId = null)
    {
        if (user.ClientId.HasValue && clientId.HasValue && user.ClientId.Value != clientId.Value) return null;
        var effectiveClientId = user.ClientId ?? (clientId is > 0 ? clientId : null);
        await using var db = Db();
        await db.OpenAsync();
        if (workLocationId is > 0 && (effectiveClientId is not > 0 || !await RecruitmentAccessScope.CanAccessWorkLocationIdAsync(db, user, effectiveClientId.Value, workLocationId))) return null;
        var locationScope = await PipelinePositionIdsAsync(db, effectiveClientId, workLocationId, user);
        var scopedPositionIds = locationScope?.PositionIds;
        await EnsureMissingApplicationPipelinesAsync(effectiveClientId, positionId, jobPostingId, user, scopedPositionIds);
        var parameters = new { ClientId = effectiveClientId, PositionId = positionId is > 0 ? positionId : null,
            JobPostingId = jobPostingId is > 0 ? jobPostingId : null, LocationScope = scopedPositionIds is not null,
            ScopedWorkLocationIds = locationScope?.WorkLocationIds is { Length: > 0 } allowedLocations ? allowedLocations : [-1],
            ScopedPositionIds = scopedPositionIds is { Length: > 0 } ? scopedPositionIds : [-1L] };

        var demandCards = (await db.QueryAsync<WorkspaceDemandRow>(@"SELECT
workOrder.ClientId,line.Id WorkOrderLineId,line.WorkOrderId,workOrder.WorkOrderNumber,
COALESCE(NULLIF(positionRow.BranchId,0),NULLIF(requisition.BranchId,0)) WorkLocationId,
COALESCE((SELECT Name FROM worklocations WHERE Id=COALESCE(NULLIF(positionRow.BranchId,0),NULLIF(requisition.BranchId,0)) AND ClientId=workOrder.ClientId),'') WorkLocationName,
TRUE HasWorkOrder,
CASE WHEN hiringCase.Id IS NOT NULL AND workOrder.Status='Draft' THEN 'Active' ELSE workOrder.Status END WorkOrderStatus,
line.PositionName,line.PayBandLevelCode,line.Division,
hiringCase.Id HiringCaseId,hiringCase.PipelineVersionId,hiringCase.CurrentStageInstanceId,
COALESCE(hiringCase.Status,line.Status,'Not Started') Status,stage.Id CurrentStageId,stage.StageName CurrentStageName,
COALESCE(stageInstance.EnteredAtUtc,workOrder.ReceivedAtUtc) EnteredAtUtc,stageInstance.DueAtUtc,
" + RecruitmentHiringSla.DueFor("hiringCase", "stageInstance", "stage", "workOrder.DueAtUtc") + @" OverallDueAtUtc,
" + RecruitmentHiringSla.PausedFor("stageInstance", "stage") + @" OverallSlaPaused,hiringCase.CompletedAtUtc,
CASE WHEN stageInstance.Id IS NULL THEN GREATEST(0,TIMESTAMPDIFF(SECOND,workOrder.ReceivedAtUtc,UTC_TIMESTAMP(6)))
 ELSE GREATEST(0,TIMESTAMPDIFF(SECOND,stageInstance.EnteredAtUtc,UTC_TIMESTAMP(6))-stageInstance.PausedDurationSeconds-
      COALESCE((SELECT SUM(TIMESTAMPDIFF(SECOND,pauseRow.PausedAtUtc,UTC_TIMESTAMP(6))) FROM recruitment_position_stage_pause_periods pauseRow WHERE pauseRow.PositionStageInstanceId=stageInstance.Id AND pauseRow.ResumedAtUtc IS NULL),0)) END ActiveDurationSeconds,
COALESCE(stageInstance.PausedDurationSeconds,0)+COALESCE((SELECT SUM(TIMESTAMPDIFF(SECOND,pauseRow.PausedAtUtc,UTC_TIMESTAMP(6))) FROM recruitment_position_stage_pause_periods pauseRow WHERE pauseRow.PositionStageInstanceId=stageInstance.Id AND pauseRow.ResumedAtUtc IS NULL),0) PausedDurationSeconds,
EXISTS(SELECT 1 FROM recruitment_position_stage_pause_periods pauseRow WHERE pauseRow.PositionStageInstanceId=stageInstance.Id AND pauseRow.ResumedAtUtc IS NULL) IsPaused,
COALESCE(stage.AllowPause,FALSE) AllowPause,COALESCE(stage.IsTerminal,FALSE) IsTerminal,
COALESCE((SELECT advanceRequest.Status FROM recruitment_hiring_case_advance_requests advanceRequest
 WHERE advanceRequest.HiringCaseId=hiringCase.Id AND advanceRequest.PositionStageInstanceId=stageInstance.Id
   AND advanceRequest.Status='Pending Approval' ORDER BY advanceRequest.Id DESC LIMIT 1),'') AdvanceStatus,
" + RecruitmentHiringSla.BreachedFor("hiringCase", RecruitmentHiringSla.DueFor("hiringCase", "stageInstance", "stage", "workOrder.DueAtUtc")) + @" IsSlaBreached,
requisition.Id RequisitionId,COALESCE(requisition.RfrNumber,'') RequisitionNumber,
COALESCE(requisition.Status,'Not Started') RequisitionStatus,
positionRow.Id PositionId,COALESCE(positionRow.PositionCode,'') PositionCode,
COALESCE(positionRow.Status,'Not Started') PositionStatus,
jobDescription.Id JobDescriptionId,COALESCE(jobDescription.Status,'Not Started') JobDescriptionStatus,
posting.Id JobPostingId,COALESCE(posting.Status,'Not Started') JobPostingStatus,
(SELECT COUNT(*) FROM recruitment_candidate_applications candidateApplication
 WHERE candidateApplication.PositionId=positionRow.Id AND candidateApplication.ApplicationType='Application') CandidateCount,
" + RecruitmentHiringProgress.SelectFor("positionRow") + @"
(SELECT assignment.PipelineVersionId FROM recruitment_position_pipeline_assignments assignment
 JOIN recruitment_pipeline_versions assignedVersion ON assignedVersion.Id=assignment.PipelineVersionId AND assignedVersion.ScopeType IN ('Position','Hybrid')
 WHERE assignment.PositionId=positionRow.Id AND assignment.IsActive=TRUE
   AND (@JobPostingId IS NULL OR assignment.JobPostingId=@JobPostingId OR assignment.JobPostingId IS NULL)
 ORDER BY CASE WHEN assignment.JobPostingId=@JobPostingId THEN 0 ELSE 1 END,assignment.AssignedAtUtc DESC,assignment.Id DESC LIMIT 1) AssignedPipelineVersionId
FROM recruitment_work_order_lines line
JOIN recruitment_work_orders workOrder ON workOrder.Id=line.WorkOrderId
LEFT JOIN recruitment_position_pipeline_instances hiringCase ON hiringCase.WorkOrderLineId=line.Id
LEFT JOIN recruitment_position_stage_instances stageInstance ON stageInstance.Id=hiringCase.CurrentStageInstanceId
LEFT JOIN recruitment_pipeline_stages stage ON stage.Id=stageInstance.PipelineStageId
LEFT JOIN recruitment_requisitions requisition ON requisition.Id=COALESCE(line.RequisitionId,hiringCase.RequisitionId)
LEFT JOIN recruitment_open_positions positionRow ON positionRow.Id=COALESCE(line.PositionId,hiringCase.PositionId,requisition.OpenPositionId)
LEFT JOIN recruitment_job_description_versions jobDescription ON jobDescription.Id=(
 SELECT jd.Id FROM recruitment_job_description_versions jd WHERE jd.RequisitionId=requisition.Id ORDER BY jd.VersionNumber DESC,jd.Id DESC LIMIT 1)
LEFT JOIN recruitment_job_postings posting ON posting.Id=(
 SELECT jp.Id FROM recruitment_job_postings jp WHERE jp.PositionId=positionRow.Id
   AND (@JobPostingId IS NULL OR jp.Id=@JobPostingId) ORDER BY jp.Id DESC LIMIT 1)
WHERE (@ClientId IS NULL OR workOrder.ClientId=@ClientId)
  AND (@LocationScope=FALSE OR COALESCE(NULLIF(positionRow.BranchId,0),NULLIF(requisition.BranchId,0)) IN @ScopedWorkLocationIds)
  AND (@PositionId IS NULL OR positionRow.Id=@PositionId)
  AND (@JobPostingId IS NULL OR posting.Id=@JobPostingId)
  AND (line.RequisitionId IS NULL OR requisition.Id IS NOT NULL)
  AND (line.PositionId IS NULL OR positionRow.Id IS NOT NULL)
  AND (requisition.Id IS NOT NULL OR positionRow.Id IS NOT NULL OR hiringCase.Id IS NOT NULL)
  AND line.Status<>'Superseded' AND (hiringCase.Id IS NULL OR NOT " + RecruitmentCaseRepository.HistoricalHiringCaseSql + @")
ORDER BY workOrder.ReceivedAtUtc DESC,workOrder.Id DESC,line.LineNumber,line.Id",
            parameters)).ToList();

        var directRequestCards = (await db.QueryAsync<WorkspaceDemandRow>(@"SELECT
positionRow.ClientId,-positionRow.Id WorkOrderLineId,0 WorkOrderId,'Direct hiring request' WorkOrderNumber,
NULLIF(positionRow.BranchId,0) WorkLocationId,COALESCE((SELECT Name FROM worklocations WHERE Id=positionRow.BranchId AND ClientId=positionRow.ClientId),'') WorkLocationName,
FALSE HasWorkOrder,'Not linked' WorkOrderStatus,
positionRow.PositionTitle PositionName,'' PayBandLevelCode,
COALESCE(NULLIF(positionRow.BusinessUnit,''),NULLIF(positionRow.Department,''),'') Division,
NULL HiringCaseId,assignment.PipelineVersionId,NULL CurrentStageInstanceId,
'Ready' Status,NULL CurrentStageId,'' CurrentStageName,
requisition.RequestDate EnteredAtUtc,NULL DueAtUtc,positionRow.TargetJoiningDate OverallDueAtUtc,
GREATEST(0,TIMESTAMPDIFF(SECOND,requisition.RequestDate,UTC_TIMESTAMP(6))) ActiveDurationSeconds,
0 PausedDurationSeconds,FALSE IsPaused,FALSE AllowPause,FALSE IsTerminal,'' AdvanceStatus,FALSE IsSlaBreached,
requisition.Id RequisitionId,requisition.RfrNumber RequisitionNumber,requisition.Status RequisitionStatus,
positionRow.Id PositionId,positionRow.PositionCode,positionRow.Status PositionStatus,
jobDescription.Id JobDescriptionId,COALESCE(jobDescription.Status,'Not Started') JobDescriptionStatus,
posting.Id JobPostingId,COALESCE(posting.Status,'Not Started') JobPostingStatus,
(SELECT COUNT(*) FROM recruitment_candidate_applications candidateApplication
 WHERE candidateApplication.PositionId=positionRow.Id AND candidateApplication.ApplicationType='Application') CandidateCount,
" + RecruitmentHiringProgress.SelectFor("positionRow") + @"
FALSE NeedsPipelineSelection,assignment.PipelineVersionId AssignedPipelineVersionId
FROM recruitment_open_positions positionRow
JOIN recruitment_requisitions requisition ON requisition.Id=positionRow.RequisitionId
JOIN recruitment_position_pipeline_assignments assignment ON assignment.Id=(
    SELECT selectedAssignment.Id FROM recruitment_position_pipeline_assignments selectedAssignment
    JOIN recruitment_pipeline_versions selectedVersion ON selectedVersion.Id=selectedAssignment.PipelineVersionId AND selectedVersion.ScopeType IN ('Position','Hybrid')
    WHERE selectedAssignment.PositionId=positionRow.Id AND selectedAssignment.IsActive=TRUE
      AND selectedAssignment.JobPostingId IS NULL
    ORDER BY selectedAssignment.AssignedAtUtc DESC,selectedAssignment.Id DESC LIMIT 1)
LEFT JOIN recruitment_job_description_versions jobDescription ON jobDescription.Id=(
    SELECT jd.Id FROM recruitment_job_description_versions jd
    WHERE jd.RequisitionId=requisition.Id ORDER BY jd.VersionNumber DESC,jd.Id DESC LIMIT 1)
LEFT JOIN recruitment_job_postings posting ON posting.Id=(
    SELECT jp.Id FROM recruitment_job_postings jp WHERE jp.PositionId=positionRow.Id
      AND (@JobPostingId IS NULL OR jp.Id=@JobPostingId) ORDER BY jp.Id DESC LIMIT 1)
WHERE (@ClientId IS NULL OR positionRow.ClientId=@ClientId)
  AND (@LocationScope=FALSE OR positionRow.Id IN @ScopedPositionIds)
  AND (@PositionId IS NULL OR positionRow.Id=@PositionId)
  AND (@JobPostingId IS NULL OR posting.Id=@JobPostingId)
  AND requisition.Status='Approved'
  AND positionRow.Status NOT IN ('Closed','Cancelled','Filled')
  AND NOT EXISTS (
      SELECT 1 FROM recruitment_work_order_lines line
      WHERE line.PositionId=positionRow.Id OR line.RequisitionId=requisition.Id
  )
ORDER BY requisition.RequestDate DESC,positionRow.Id DESC",
            parameters)).ToList();
        demandCards.AddRange(directRequestCards);
        // One approved position/requisition is one hiring demand. Older databases can
        // retain a placeholder work-order line after the real request is linked, which
        // otherwise renders the same vacancy twice. Preserve the original active case
        // so the work-order SLA anchor is never reset by the duplicate.
        demandCards = demandCards
            .GroupBy(card => card.PositionId is > 0
                ? $"position:{card.PositionId.Value}"
                : card.RequisitionId is > 0
                    ? $"request:{card.RequisitionId.Value}"
                    : $"line:{card.WorkOrderLineId}")
            .Select(group => group
                .OrderByDescending(card => card.Status.Equals("Active", StringComparison.OrdinalIgnoreCase))
                .ThenBy(card => card.EnteredAtUtc ?? DateTime.MaxValue)
                .ThenBy(card => card.HiringCaseId ?? long.MaxValue)
                .First())
            .ToList();

        var assignedTargets = (await db.QueryAsync<WorkspaceAssignmentRow>(@"SELECT DISTINCT positionRow.Id PositionId,positionRow.ClientId,assignment.PipelineVersionId
FROM recruitment_open_positions positionRow
JOIN recruitment_position_pipeline_assignments assignment ON assignment.PositionId=positionRow.Id AND assignment.IsActive=TRUE
WHERE (@ClientId IS NULL OR positionRow.ClientId=@ClientId)
  AND (@LocationScope=FALSE OR positionRow.Id IN @ScopedPositionIds)
  AND (@PositionId IS NULL OR positionRow.Id=@PositionId)
  AND (@JobPostingId IS NULL OR assignment.JobPostingId=@JobPostingId OR assignment.JobPostingId IS NULL)",
            parameters)).ToList();

        var applicationVersions = (await db.QueryAsync<long>(@"SELECT DISTINCT pipelineInstance.PipelineVersionId
FROM recruitment_application_pipeline_instances pipelineInstance
JOIN recruitment_candidate_applications applicationRow ON applicationRow.Id=pipelineInstance.ApplicationId
WHERE (@ClientId IS NULL OR applicationRow.ClientId=@ClientId)
  AND (@LocationScope=FALSE OR applicationRow.PositionId IN @ScopedPositionIds)
  AND (@PositionId IS NULL OR applicationRow.PositionId=@PositionId)
  AND (@JobPostingId IS NULL OR applicationRow.JobPostingId=@JobPostingId)",
            parameters)).ToList();

        var publishedPositionVersions = (await db.QueryAsync<WorkspacePublishedPipelineRow>(@"SELECT definition.ClientId,versionRow.Id PipelineVersionId
FROM recruitment_pipeline_versions versionRow
JOIN recruitment_pipeline_definitions definition ON definition.Id=versionRow.PipelineDefinitionId
WHERE versionRow.Status='Published' AND definition.IsActive=TRUE
  AND definition.CurrentPublishedVersionId=versionRow.Id
  AND versionRow.ScopeType IN ('Position','Hybrid')
  AND (@ClientId IS NULL OR definition.ClientId=@ClientId)", new { ClientId = effectiveClientId })).ToList();
        var publishedApplicationVersions = (await db.QueryAsync<long>(@"SELECT versionRow.Id
FROM recruitment_pipeline_versions versionRow
JOIN recruitment_pipeline_definitions definition ON definition.Id=versionRow.PipelineDefinitionId
WHERE versionRow.Status='Published' AND definition.IsActive=TRUE
  AND definition.CurrentPublishedVersionId=versionRow.Id
  AND versionRow.ScopeType IN ('Application','Hybrid')
  AND (@ClientId IS NULL OR definition.ClientId=@ClientId)", new { ClientId = effectiveClientId })).ToList();
        var uniquePublishedByClient = publishedPositionVersions.GroupBy(row => row.ClientId)
            .Where(group => group.Select(row => row.PipelineVersionId).Distinct().Count() == 1)
            .ToDictionary(group => group.Key, group => group.First().PipelineVersionId);

        foreach (var card in demandCards.Where(card => !card.PipelineVersionId.HasValue))
        {
            if (card.AssignedPipelineVersionId.HasValue)
            {
                card.PipelineVersionId = card.AssignedPipelineVersionId;
                card.NeedsPipelineSelection = false;
            }
            else
            {
                var hasSinglePublishedPipeline = uniquePublishedByClient.TryGetValue(card.ClientId, out var onlyVersion);
                card.PipelineVersionId = hasSinglePublishedPipeline ? onlyVersion : null;
                card.NeedsPipelineSelection = !hasSinglePublishedPipeline;
            }
        }

        var versionIds = demandCards.Where(card => card.PipelineVersionId.HasValue).Select(card => card.PipelineVersionId!.Value)
            .Concat(assignedTargets.Select(row => row.PipelineVersionId))
            .Concat(applicationVersions)
            .Concat(publishedPositionVersions.Select(row => row.PipelineVersionId))
            .Concat(publishedApplicationVersions)
            .Distinct().ToArray();
        var progressCandidates = await RecruitmentHiringProgress.ReadCandidatesAsync(db, demandCards.Select(card => card.PositionId ?? 0), user, authoritativeWorkLocation: true);
        var permittedProgress = await RecruitmentPipelineStageAccess.AllowedApplicationIdsAsync(db, progressCandidates.Select(c => c.ApplicationId), user);
        progressCandidates = progressCandidates.Where(c => permittedProgress.Contains(c.ApplicationId)).ToList();
        var workspace = new RecruitmentPipelineWorkspace { ClientId = effectiveClientId };
        if (versionIds.Length == 0)
        {
            foreach (var card in demandCards)
            {
                card.HiringProgress = RecruitmentHiringProgress.Describe(card.RequiredCandidateCount, progressCandidates.Where(row => row.PositionId == card.PositionId), "");
                card.HiringProgress.PendingReason = "Next: choose a published hiring pipeline.";
            }
            workspace.UnassignedDemandCards = demandCards.Cast<RecruitmentPipelineDemandCard>().ToList();
            return workspace;
        }

        workspace.Lanes = (await db.QueryAsync<RecruitmentPipelineWorkspaceLane>(@"SELECT definition.Id PipelineDefinitionId,stageRow.PipelineVersionId,versionRow.VersionNumber PipelineVersionNumber,
definition.PipelineName,COALESCE(clientRow.Name,'') ClientName,stageRow.Id StageId,stageRow.StageCode,stageRow.StageName,stageRow.StageType,stageRow.CardScope,
stageRow.DisplayOrder,versionRow.SlaMode,versionRow.OverallSlaMinutes,
stageRow.SlaDurationMinutes,stageRow.SlaWarningMinutes,stageRow.TargetOffsetMinutes
FROM recruitment_pipeline_stages stageRow
JOIN recruitment_pipeline_versions versionRow ON versionRow.Id=stageRow.PipelineVersionId
JOIN recruitment_pipeline_definitions definition ON definition.Id=versionRow.PipelineDefinitionId
LEFT JOIN clients clientRow ON clientRow.Id=definition.ClientId
WHERE stageRow.PipelineVersionId IN @VersionIds AND stageRow.IsActive=TRUE
ORDER BY stageRow.PipelineVersionId,stageRow.DisplayOrder,stageRow.Id", new { VersionIds = versionIds })).ToList();

        foreach (var card in demandCards)
        {
            if (!card.PipelineVersionId.HasValue)
            {
                card.HiringProgress = RecruitmentHiringProgress.Describe(card.RequiredCandidateCount, progressCandidates.Where(row => row.PositionId == card.PositionId), "");
                card.HiringProgress.PendingReason = "Next: choose a published hiring pipeline.";
                workspace.UnassignedDemandCards.Add(card);
                continue;
            }
            var candidateProgress = progressCandidates.Where(row => row.PositionId == card.PositionId).ToList();
            card.InterviewRoundsApplicationId = candidateProgress.FirstOrDefault()?.ApplicationId;
            if (!card.HiringCaseId.HasValue)
            {
                var initialLane = RecruitmentHiringProgress.SupportedInitialStage(workspace.Lanes
                    .Where(lane => lane.PipelineVersionId == card.PipelineVersionId && lane.CardScope == "Position")
                    .Select(lane => new RecruitmentHiringProgress.PositionStage { Id = lane.StageId, StageName = lane.StageName, StageCode = lane.StageCode, StageType = lane.StageType, DisplayOrder = lane.DisplayOrder }), card.RequiredCandidateCount, candidateProgress);
                if (initialLane is not null)
                {
                    card.CurrentStageId = initialLane.Id;
                    card.CurrentStageName = initialLane.StageName;
                    card.Status = string.IsNullOrWhiteSpace(card.Status) ? "Not Started" : card.Status;
                }
            }
            card.HiringProgress = RecruitmentHiringProgress.Describe(card.RequiredCandidateCount, candidateProgress, card.CurrentStageName);
            var lane = workspace.Lanes.FirstOrDefault(row => row.PipelineVersionId == card.PipelineVersionId && row.StageId == card.CurrentStageId);
            if (lane is null) workspace.UnassignedDemandCards.Add(card);
            else lane.DemandCards.Add(card);
        }

        var candidateCards = (await db.QueryAsync<WorkspaceBoardCardRow>(@"SELECT pipelineInstance.PipelineVersionId,stageInstance.PipelineStageId StageId,
applicationRow.Id ApplicationId,applicationRow.ApplicationCode,applicationRow.CandidateId,
CONCAT(candidate.FirstName,' ',candidate.LastName) CandidateName,candidate.Email CandidateEmail,
applicationRow.ClientId,applicationRow.PositionId,positionContext.PositionTitle,positionContext.PositionCode,
NULLIF(positionContext.BranchId,0) WorkLocationId,COALESCE((SELECT Name FROM worklocations WHERE Id=positionContext.BranchId AND ClientId=positionContext.ClientId),'') WorkLocationName,
CASE WHEN stageDefinition.StageType='Rejected' THEN COALESCE((SELECT previousStage.StageName FROM recruitment_application_stage_instances previousInstance
 JOIN recruitment_pipeline_stages previousStage ON previousStage.Id=previousInstance.PipelineStageId
 WHERE previousInstance.ApplicationId=applicationRow.Id AND previousInstance.Id<stageInstance.Id AND previousInstance.Status='Completed'
 ORDER BY previousInstance.Id DESC LIMIT 1),'') ELSE '' END RejectedFromStageName,applicationRow.RejectedAt RejectedAtUtc,
(SELECT COALESCE(score.OverrideScore,score.TotalScore) FROM recruitment_application_scores score WHERE score.ApplicationId=applicationRow.Id AND score.IsCurrent=TRUE ORDER BY score.ScoredAt DESC LIMIT 1) AtsScore,
(SELECT interviewRow.OverallScore FROM recruitment_interviews interviewRow
 WHERE interviewRow.ApplicationId=applicationRow.Id
 AND EXISTS (SELECT 1 FROM recruitment_interview_feedback feedbackRow WHERE feedbackRow.InterviewId=interviewRow.Id)
 ORDER BY interviewRow.ScheduledStart DESC,interviewRow.Id DESC LIMIT 1) InterviewScore,
stageInstance.EnteredAtUtc,stageInstance.DueAtUtc,
GREATEST(0,TIMESTAMPDIFF(SECOND,stageInstance.EnteredAtUtc,UTC_TIMESTAMP())-stageInstance.PausedDurationSeconds) ElapsedSeconds,
CASE WHEN stageInstance.DueAtUtc IS NULL THEN 0 ELSE GREATEST(0,TIMESTAMPDIFF(SECOND,UTC_TIMESTAMP(),stageInstance.DueAtUtc)) END RemainingSeconds,
stageInstance.PausedDurationSeconds,
CASE WHEN stageDefinition.SlaWarningMinutes>0 AND stageInstance.DueAtUtc IS NOT NULL AND TIMESTAMPDIFF(SECOND,UTC_TIMESTAMP(),stageInstance.DueAtUtc) BETWEEN 0 AND stageDefinition.SlaWarningMinutes*60 THEN TRUE ELSE FALSE END IsSlaWarning,
CASE WHEN stageInstance.DueAtUtc IS NOT NULL AND stageInstance.DueAtUtc<UTC_TIMESTAMP() THEN TRUE ELSE FALSE END IsSlaBreached,
stageInstance.Status StageStatus,
(SELECT COUNT(*) FROM recruitment_pipeline_stage_actions stageAction
 WHERE stageAction.PipelineStageId=stageInstance.PipelineStageId AND stageAction.IsActive=TRUE AND stageAction.IsBlocking=TRUE
 AND stageAction.TriggerEvent IN ('OnEntry','OnSubmission')
 AND NOT EXISTS (SELECT 1 FROM recruitment_stage_action_executions execution
  WHERE execution.StageInstanceId=stageInstance.Id AND execution.StageActionId=stageAction.Id
  AND execution.TriggerEvent=stageAction.TriggerEvent AND execution.Status='Completed')) PendingBlockingActionCount,
(SELECT COUNT(*) FROM recruitment_stage_action_executions execution
 WHERE execution.StageInstanceId=stageInstance.Id AND execution.Status='Failed') FailedActionCount
FROM recruitment_application_stage_instances stageInstance
JOIN recruitment_application_pipeline_instances pipelineInstance ON pipelineInstance.Id=stageInstance.ApplicationPipelineInstanceId AND pipelineInstance.CurrentStageInstanceId=stageInstance.Id
JOIN recruitment_candidate_applications applicationRow ON applicationRow.Id=stageInstance.ApplicationId
JOIN recruitment_open_positions positionContext ON positionContext.Id=applicationRow.PositionId
JOIN recruitment_candidates candidate ON candidate.Id=applicationRow.CandidateId
JOIN recruitment_pipeline_stages stageDefinition ON stageDefinition.Id=stageInstance.PipelineStageId AND stageDefinition.CardScope='Application'
WHERE stageInstance.Status IN ('Active','Paused')
  AND (@LocationScope=FALSE OR applicationRow.PositionId IN @ScopedPositionIds)
  AND (@ClientId IS NULL OR applicationRow.ClientId=@ClientId)
  AND (@PositionId IS NULL OR applicationRow.PositionId=@PositionId)
  AND (@JobPostingId IS NULL OR applicationRow.JobPostingId=@JobPostingId)
ORDER BY stageInstance.EnteredAtUtc",
            parameters)).ToList();
        await RecruitmentTalentRepository.ApplyBoardEligibilityAsync(db, candidateCards.Cast<RecruitmentPipelineBoardCard>().ToList());
        foreach (var candidate in candidateCards.Where(x => RecruitmentEligibility.CanEnterPipeline(x.EligibilityStatus, x.AtsScore, x.AtsShortlistThreshold)))
        {
            var lane = workspace.Lanes.FirstOrDefault(row => row.PipelineVersionId == candidate.PipelineVersionId && row.StageId == candidate.StageId);
            if (lane is not null) lane.Applications.Add(candidate);
        }
        await ApplyWorkspaceStageAccessAsync(db, workspace, user);
        return workspace;
    }

    private sealed record PipelineWorkLocationScope(long[] PositionIds, int[] WorkLocationIds);
    private static async Task<PipelineWorkLocationScope?> PipelinePositionIdsAsync(MySqlConnection db, int? clientId, int? workLocationId, AuthUser user)
    {
        if (!RecruitmentAccessScope.IsRestricted(user) && workLocationId is not > 0) return null;
        if (clientId is not > 0) return new([], []);
        var locations = (await RecruitmentAccessScope.WorkLocationsAsync(db, user, clientId.Value)).Select(row => row.Id)
            .Where(id => workLocationId is not > 0 || id == workLocationId).ToArray();
        if (locations.Length == 0) return new([], []);
        var positions = (await db.QueryAsync<long>("SELECT Id FROM recruitment_open_positions WHERE ClientId=@ClientId AND BranchId IN @LocationIds", new { ClientId = clientId.Value, LocationIds = locations })).ToArray();
        return new(positions, locations);
    }

    private async Task EnsureMissingApplicationPipelinesAsync(int? clientId, long? positionId, long? jobPostingId, AuthUser user, long[]? scopedPositionIds = null)
    {
        // An aggregate overview is a read. It must not start journeys across
        // multiple clients merely because their combined pipeline was opened.
        if (clientId is not > 0 && positionId is not > 0 && jobPostingId is not > 0) return;
        await using var db = Db();
        await db.OpenAsync();
        var applicationIds = (await db.QueryAsync<long>(@"SELECT applicationRow.Id
FROM recruitment_candidate_applications applicationRow
LEFT JOIN recruitment_application_pipeline_instances pipelineInstance ON pipelineInstance.ApplicationId=applicationRow.Id
WHERE pipelineInstance.Id IS NULL
  AND (@LocationScope=FALSE OR applicationRow.PositionId IN @ScopedPositionIds)
  AND (@ClientId IS NULL OR applicationRow.ClientId=@ClientId)
  AND (@PositionId IS NULL OR applicationRow.PositionId=@PositionId)
  AND (@JobPostingId IS NULL OR applicationRow.JobPostingId=@JobPostingId)
ORDER BY applicationRow.Id LIMIT 200", new
        {
            ClientId = clientId,
            LocationScope = scopedPositionIds is not null,
            ScopedPositionIds = scopedPositionIds is { Length: > 0 } ? scopedPositionIds : [-1L],
            PositionId = positionId is > 0 ? positionId : null,
            JobPostingId = jobPostingId is > 0 ? jobPostingId : null
        })).ToList();
        foreach (var applicationId in applicationIds)
        {
            try { await EnsureApplicationPipelineAsync(applicationId, user); }
            catch (MySqlException exception) when (exception.Number == 1062) { }
        }
    }

    public async Task<(RecruitmentPipelineTransitionResult? Result, string Error)> RequestTransitionAsync(long applicationId, RecruitmentPipelineTransitionRequest request, AuthUser user)
    {
        var (_, ensureError) = await EnsureApplicationPipelineAsync(applicationId, user);
        if (ensureError.Length > 0) return (null, ensureError);
        await using var db = Db();
        await db.OpenAsync();
        var context = await db.QueryFirstOrDefaultAsync<TransitionContextRow>(@"SELECT a.ClientId,pi.Id PipelineInstanceId,pi.CurrentStageInstanceId,
s.PipelineStageId CurrentStageId,t.Id TransitionId,t.ToStageId,t.OutcomeCode,t.RequiresReason,ts.StageType TargetStageType,
COALESCE(t.ApprovalWorkflowId,CASE WHEN fs.RequiresApproval THEN fs.ApprovalWorkflowId ELSE NULL END) ApprovalWorkflowId
FROM recruitment_candidate_applications a
JOIN recruitment_application_pipeline_instances pi ON pi.ApplicationId=a.Id
JOIN recruitment_application_stage_instances s ON s.Id=pi.CurrentStageInstanceId AND s.Status IN ('Active','Paused')
JOIN recruitment_pipeline_transitions t ON t.Id=@TransitionId AND t.FromStageId=s.PipelineStageId AND t.PipelineVersionId=pi.PipelineVersionId AND t.IsActive=TRUE
JOIN recruitment_pipeline_stages fs ON fs.Id=t.FromStageId AND fs.CardScope='Application' AND fs.IsActive=TRUE
JOIN recruitment_pipeline_stages ts ON ts.Id=t.ToStageId AND ts.CardScope='Application' AND ts.IsActive=TRUE
WHERE a.Id=@ApplicationId", new { ApplicationId = applicationId, request.TransitionId });
        if (context is null || (user.ClientId is not null && user.ClientId != context.ClientId)) return (null, "Transition is not available from the application's current stage.");
        if (!await RecruitmentPipelineStageAccess.AllowsStageAsync(db, context.CurrentStageId, user)) return (null, "This candidate stage is not assigned to your roles or login.");
        if (context.RequiresReason && string.IsNullOrWhiteSpace(request.Reason)) return (null, "A transition reason is required.");
        var dispositionTransition = context.TargetStageType.Equals("Rejected", StringComparison.OrdinalIgnoreCase)
            || context.TargetStageType.Equals("Withdrawn", StringComparison.OrdinalIgnoreCase)
            || context.OutcomeCode.Contains("REJECT", StringComparison.OrdinalIgnoreCase)
            || context.OutcomeCode.Contains("WITHDRAW", StringComparison.OrdinalIgnoreCase);
        if (!dispositionTransition)
        {
            var eligibility = (await RecruitmentTalentRepository.ApplicationEligibilityByIdAsync(db, [applicationId])).GetValueOrDefault(applicationId);
            if (eligibility is null || !RecruitmentEligibility.CanEnterPipeline(eligibility.EligibilityStatus, eligibility.AtsScore, eligibility.AtsShortlistThreshold))
                return (null, "Review mandatory eligibility requirements or approve explicit exceptions, and meet the ATS cutoff before moving this candidate forward.");
            var stageRequirementError = await ValidateStageExitRequirementsAsync(db, applicationId, context.CurrentStageId, request.TransitionId);
            if (stageRequirementError.Length > 0) return (null, stageRequirementError);
            var ruleError = await ValidateTransitionRulesAsync(db, applicationId, request.TransitionId);
            if (ruleError.Length > 0) return (null, ruleError);
        }
        var duplicate = await db.ExecuteScalarAsync<long?>(@"SELECT Id FROM recruitment_pipeline_transition_requests
WHERE ApplicationId=@ApplicationId AND StageInstanceId=@StageId AND TransitionId=@TransitionId AND Status IN ('Requested','Pending Approval') LIMIT 1",
            new { ApplicationId = applicationId, StageId = context.CurrentStageInstanceId, TransitionId = request.TransitionId });
        if (duplicate is not null) return (null, "This transition is already pending.");
        var pendingApproval = context.ApprovalWorkflowId is > 0;
        if (pendingApproval && context.TargetStageType == "Offer"
            && await RecruitmentCandidateJourneyGate.TermsApprovalAsync(db, applicationId, configuredWorkflowId: context.ApprovalWorkflowId) == "")
            pendingApproval = false; // Reuse the approval of these exact signed terms by the configured HR workflow.
        var requestId = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_pipeline_transition_requests
(ApplicationId,StageInstanceId,TransitionId,Reason,Status,RequestedByUserId)
VALUES (@ApplicationId,@StageInstanceId,@TransitionId,@Reason,@Status,@UserId);SELECT LAST_INSERT_ID();",
            new { ApplicationId = applicationId, StageInstanceId = context.CurrentStageInstanceId, TransitionId = request.TransitionId, Reason = request.Reason.Trim(), Status = pendingApproval ? "Pending Approval" : "Approved", UserId = user.Id });
        if (pendingApproval)
        {
            var workflowRequestorId = await ResolveWorkflowRequestorAsync(db, applicationId, user.Id);
            if (workflowRequestorId <= 0)
            {
                await db.ExecuteAsync("UPDATE recruitment_pipeline_transition_requests SET Status='Workflow Failed',DecidedAtUtc=UTC_TIMESTAMP() WHERE Id=@Id", new { Id = requestId });
                return (null, "A valid hiring requester or recruiter is required before starting transition approval.");
            }
            var workflow = await workflows.StartAsync(new StartWorkflowRequest { WorkflowId = checked((int)context.ApprovalWorkflowId!.Value), ResourceType = "RecruitmentPipelineTransition", ResourceId = requestId.ToString(), PayloadJson = "{}" }, workflowRequestorId);
            if (workflow is null)
            {
                await db.ExecuteAsync("UPDATE recruitment_pipeline_transition_requests SET Status='Workflow Failed',DecidedAtUtc=UTC_TIMESTAMP() WHERE Id=@Id", new { Id = requestId });
                return (null, "Transition approval workflow could not start. Check stages and approvers.");
            }
            await db.ExecuteAsync("UPDATE recruitment_pipeline_transition_requests SET WorkflowInstanceId=@WorkflowId WHERE Id=@Id", new { Id = requestId, WorkflowId = workflow.Id });
            return (new RecruitmentPipelineTransitionResult { RequestId = requestId, ApplicationId = applicationId, Status = "Pending Approval", WorkflowInstanceId = workflow.Id, CurrentStageInstanceId = context.CurrentStageInstanceId, Message = "Transition sent for approval." }, "");
        }
        var applied = await ApplyTransitionAsync(requestId, user.Id);
        return applied.Result is null ? (null, applied.Error) : (applied.Result, "");
    }

    public async Task<IEnumerable<RecruitmentPipelineTransition>> GetAvailableTransitionsAsync(long applicationId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        if (!await RecruitmentPipelineStageAccess.AllowsApplicationAsync(db, applicationId, user)) return [];
        if (RecruitmentAccessScope.IsRestricted(user) && !await RecruitmentAccessScope.CanAccessApplicationWorkLocationAsync(db, user, applicationId)) return [];
        var rows = (await db.QueryAsync<RecruitmentPipelineTransition>(@"SELECT t.*,f.StageCode FromStageCode,n.StageCode ToStageCode
FROM recruitment_candidate_applications a
JOIN recruitment_application_pipeline_instances pi ON pi.ApplicationId=a.Id
JOIN recruitment_application_stage_instances si ON si.Id=pi.CurrentStageInstanceId AND si.Status IN ('Active','Paused')
JOIN recruitment_pipeline_transitions t ON t.FromStageId=si.PipelineStageId AND t.PipelineVersionId=pi.PipelineVersionId AND t.IsActive=TRUE
JOIN recruitment_pipeline_stages f ON f.Id=t.FromStageId AND f.CardScope='Application' AND f.IsActive=TRUE
JOIN recruitment_pipeline_stages n ON n.Id=t.ToStageId AND n.CardScope='Application' AND n.IsActive=TRUE
WHERE a.Id=@ApplicationId AND (@ClientId IS NULL OR a.ClientId=@ClientId) ORDER BY t.DisplayOrder,t.Id",
            new { ApplicationId = applicationId, user.ClientId })).ToList();
        foreach (var row in rows)
            row.Rules = (await db.QueryAsync<RecruitmentPipelineTransitionRule>("SELECT * FROM recruitment_pipeline_transition_rules WHERE TransitionId=@Id ORDER BY DisplayOrder,Id", new { row.Id })).ToList();
        return rows;
    }

    public async Task<(RecruitmentPipelineTransitionResult? Result, string Error)> AdvanceApplicationToAtsAsync(
        long applicationId,
        AuthUser user)
    {
        var (_, ensureError) = await EnsureApplicationPipelineAsync(applicationId, user);
        if (ensureError.Length > 0) return (null, ensureError);

        await using var db = Db();
        await db.OpenAsync();
        var row = await db.QueryFirstOrDefaultAsync<AutomaticAtsTransitionRow>(@"SELECT applicationRow.ClientId,
currentStage.StageType CurrentStageType,stageInstance.Id CurrentStageInstanceId,resume.ParsingStatus,
(SELECT transitionRow.Id
 FROM recruitment_pipeline_transitions transitionRow
 JOIN recruitment_pipeline_stages targetStage ON targetStage.Id=transitionRow.ToStageId
   AND targetStage.CardScope='Application' AND targetStage.IsActive=TRUE AND targetStage.StageType='ATS'
 WHERE transitionRow.PipelineVersionId=pipelineInstance.PipelineVersionId
   AND transitionRow.FromStageId=currentStage.Id AND transitionRow.IsActive=TRUE
   AND transitionRow.OutcomeCode NOT LIKE '%REJECT%'
 ORDER BY transitionRow.DisplayOrder,transitionRow.Id LIMIT 1) TransitionId
FROM recruitment_candidate_applications applicationRow
JOIN recruitment_application_pipeline_instances pipelineInstance ON pipelineInstance.ApplicationId=applicationRow.Id
JOIN recruitment_application_stage_instances stageInstance ON stageInstance.Id=pipelineInstance.CurrentStageInstanceId
  AND stageInstance.Status IN ('Active','Paused')
JOIN recruitment_pipeline_stages currentStage ON currentStage.Id=stageInstance.PipelineStageId
LEFT JOIN recruitment_candidate_resumes resume ON resume.Id=applicationRow.ResumeId
  AND resume.CandidateId=applicationRow.CandidateId
WHERE applicationRow.Id=@ApplicationId", new { ApplicationId = applicationId });
        if (row is null || (user.ClientId is not null && user.ClientId != row.ClientId))
            return (null, "Candidate application was not found.");
        if (row.CurrentStageType.Equals("ATS", StringComparison.OrdinalIgnoreCase))
            return (new RecruitmentPipelineTransitionResult
            {
                ApplicationId = applicationId,
                Status = "Already Ready",
                CurrentStageInstanceId = row.CurrentStageInstanceId,
                Message = "Candidate is already in ATS review."
            }, "");
        if (!row.ParsingStatus.Equals("Parsed", StringComparison.OrdinalIgnoreCase) || row.TransitionId is null)
            return (null, "");

        return await RequestTransitionAsync(applicationId, new RecruitmentPipelineTransitionRequest
        {
            TransitionId = row.TransitionId.Value,
            Reason = "Automatic pipeline movement: parsed resume is ready for ATS review."
        }, user);
    }

    public async Task<IReadOnlyList<long>> GetApplicationsReadyForAtsAsync(int limit = 100)
    {
        await using var db = Db();
        await db.OpenAsync();
        return (await db.QueryAsync<long>(@"SELECT DISTINCT applicationRow.Id
FROM recruitment_candidate_applications applicationRow
JOIN recruitment_candidate_resumes resume ON resume.Id=applicationRow.ResumeId
  AND resume.CandidateId=applicationRow.CandidateId AND resume.ParsingStatus='Parsed'
JOIN recruitment_application_pipeline_instances pipelineInstance ON pipelineInstance.ApplicationId=applicationRow.Id
JOIN recruitment_application_stage_instances stageInstance ON stageInstance.Id=pipelineInstance.CurrentStageInstanceId
  AND stageInstance.Status IN ('Active','Paused')
JOIN recruitment_pipeline_stages currentStage ON currentStage.Id=stageInstance.PipelineStageId
JOIN recruitment_pipeline_transitions transitionRow ON transitionRow.PipelineVersionId=pipelineInstance.PipelineVersionId
  AND transitionRow.FromStageId=currentStage.Id AND transitionRow.IsActive=TRUE
  AND transitionRow.OutcomeCode NOT LIKE '%REJECT%'
JOIN recruitment_pipeline_stages targetStage ON targetStage.Id=transitionRow.ToStageId
  AND targetStage.CardScope='Application' AND targetStage.IsActive=TRUE AND targetStage.StageType='ATS'
WHERE applicationRow.ApplicationType='Application' AND currentStage.StageType<>'ATS'
UNION
SELECT application.Id
FROM recruitment_candidate_applications application
JOIN recruitment_application_pipeline_instances pipeline ON pipeline.ApplicationId=application.Id AND pipeline.Status='Active'
JOIN recruitment_application_stage_instances stage ON stage.Id=pipeline.CurrentStageInstanceId AND stage.Status='Active'
JOIN recruitment_pipeline_stages definition ON definition.Id=stage.PipelineStageId AND definition.StageType='ATS' AND definition.IsActive=TRUE
JOIN recruitment_stage_ats_configurations ats ON ats.PipelineStageId=stage.PipelineStageId
JOIN recruitment_application_scores score ON score.ApplicationId=application.Id AND score.IsCurrent=TRUE AND score.ResumeId=application.ResumeId
 AND (ats.ScoringProfileId IS NULL OR score.ScoringProfileId=ats.ScoringProfileId)
LEFT JOIN recruitment_job_postings posting ON posting.Id=application.JobPostingId
WHERE application.ApplicationType='Application' AND COALESCE(score.OverrideScore,score.TotalScore)>=ats.MinimumAdvanceScore
 AND (posting.AutoRunAts=TRUE OR (ats.AutoAdvance=TRUE AND (ats.RequireHumanConfirmation=FALSE OR score.OverriddenByUserId IS NOT NULL)))
ORDER BY Id
LIMIT @Limit", new { Limit = Math.Clamp(limit, 1, 500) })).ToList();
    }

    public async Task<(RecruitmentPipelineTransitionResult? Result, string Error)> AdvanceApplicationForDecisionAsync(
        long applicationId,
        string decision,
        AuthUser user,
        long? expectedStageInstanceId = null)
    {
        var normalized = (decision ?? "").Trim();
        var rejection = normalized.Equals("Rejected", StringComparison.OrdinalIgnoreCase)
            || normalized.Equals("Withdrawn", StringComparison.OrdinalIgnoreCase);
        await using var db = Db();
        await db.OpenAsync();
        if (!await RecruitmentPipelineStageAccess.AllowsApplicationAsync(db, applicationId, user)) return (null, "Candidate stage was not found in your assigned pipeline stages.");
        var available = (await db.QueryAsync<DecisionTransitionRow>(@"SELECT transitionRow.Id,transitionRow.OutcomeCode,transitionRow.DisplayOrder,
sourceStage.StageType FromStageType,targetStage.StageType ToStageType,targetStage.StageName ToStageName
FROM recruitment_candidate_applications applicationRow
JOIN recruitment_application_pipeline_instances pipelineInstance ON pipelineInstance.ApplicationId=applicationRow.Id
JOIN recruitment_application_stage_instances stageInstance ON stageInstance.Id=pipelineInstance.CurrentStageInstanceId AND stageInstance.Status IN ('Active','Paused')
JOIN recruitment_pipeline_stages sourceStage ON sourceStage.Id=stageInstance.PipelineStageId AND sourceStage.IsActive=TRUE
JOIN recruitment_pipeline_transitions transitionRow ON transitionRow.PipelineVersionId=pipelineInstance.PipelineVersionId AND transitionRow.FromStageId=stageInstance.PipelineStageId AND transitionRow.IsActive=TRUE
JOIN recruitment_pipeline_stages targetStage ON targetStage.Id=transitionRow.ToStageId AND targetStage.IsActive=TRUE AND targetStage.CardScope='Application'
WHERE applicationRow.Id=@ApplicationId AND (@ClientId IS NULL OR applicationRow.ClientId=@ClientId)
 AND (@ExpectedStageInstanceId IS NULL OR stageInstance.Id=@ExpectedStageInstanceId)
ORDER BY transitionRow.DisplayOrder,transitionRow.Id", new { ApplicationId = applicationId, user.ClientId, ExpectedStageInstanceId = expectedStageInstanceId })).ToList();
        var expectedStageTypes = normalized.ToUpperInvariant() switch
        {
            "SELECTED" => new[] { "Interview" },
            "MOM_APPROVED" => new[] { "HR", "Approval" },
            "REJECTED" => Array.Empty<string>(),
            "ACCEPTED" or "WITHDRAWN" => new[] { "Offer" },
            "DOCUMENTSVERIFIED" => new[] { "Documents", "PreOnboarding" },
            "JOINED" => new[] { "Joining" },
            "SUBMITTED" => new[] { "ExternalForm", "Documents", "PreOnboarding" },
            _ => Array.Empty<string>()
        };
        if (expectedStageTypes.Length > 0 && available.Any() && !expectedStageTypes.Contains(available[0].FromStageType, StringComparer.OrdinalIgnoreCase))
            return (null, "");
        if (normalized.Equals("Selected",StringComparison.OrdinalIgnoreCase)
            && !await db.ExecuteScalarAsync<bool>("SELECT " + RecruitmentInterviewRounds.CompleteFor("a","currentFlow.CurrentStageInstanceId") + " FROM recruitment_candidate_applications a JOIN recruitment_application_pipeline_instances currentFlow ON currentFlow.ApplicationId=a.Id WHERE a.Id=@Id",new { Id=applicationId }))
            return (null,"Round result saved. Complete the remaining configured interview rounds before moving this candidate.");
        var eligible = available.Where(row => rejection
            ? row.ToStageType.Equals("Rejected", StringComparison.OrdinalIgnoreCase) || row.OutcomeCode.Contains("REJECT", StringComparison.OrdinalIgnoreCase)
            : !row.ToStageType.Equals("Rejected", StringComparison.OrdinalIgnoreCase)
                && !row.ToStageType.Equals("Withdrawn", StringComparison.OrdinalIgnoreCase)
                && !row.OutcomeCode.Contains("REJECT", StringComparison.OrdinalIgnoreCase)).ToList();
        if (normalized.Equals("Submitted", StringComparison.OrdinalIgnoreCase) && eligible.Count > 1)
            return (null, "Candidate information was submitted, but this stage has multiple next routes. Select the required route from the application.");
        if (normalized.Equals("Accepted", StringComparison.OrdinalIgnoreCase)) eligible = eligible.Where(row => row.ToStageType is not ("Completed" or "Joined" or "Hired")).ToList();
        var selected = eligible.FirstOrDefault();
        if (selected is null) return (null, "");
        var reason = $"Automatic pipeline decision: {normalized}.";
        return await RequestTransitionAsync(applicationId, new RecruitmentPipelineTransitionRequest { TransitionId = selected.Id, Reason = reason }, user);
    }

    public async Task<(RecruitmentPipelineTransitionResult? Result, string Error)> AdvanceQualifiedProfileAsync(long applicationId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        if (!await RecruitmentPipelineStageAccess.AllowsApplicationAsync(db, applicationId, user)) return (null, "Candidate stage was not found in your assigned pipeline stages.");
        var transitions = (await db.QueryAsync<long>(@"SELECT transitionRow.Id
FROM recruitment_candidate_applications application
JOIN recruitment_application_pipeline_instances pipeline ON pipeline.ApplicationId=application.Id AND pipeline.Status='Active'
JOIN recruitment_application_stage_instances currentStage ON currentStage.Id=pipeline.CurrentStageInstanceId AND currentStage.Status='Active'
JOIN recruitment_pipeline_stages stage ON stage.Id=currentStage.PipelineStageId AND stage.StageType='Screening'
JOIN recruitment_pipeline_transitions transitionRow ON transitionRow.FromStageId=stage.Id AND transitionRow.PipelineVersionId=pipeline.PipelineVersionId AND transitionRow.IsActive=TRUE
JOIN recruitment_pipeline_stages target ON target.Id=transitionRow.ToStageId AND target.StageType='Interview' AND target.CardScope='Application' AND target.IsActive=TRUE
JOIN recruitment_application_scores score ON score.ApplicationId=application.Id AND score.IsCurrent=TRUE AND score.ResumeId=application.ResumeId
WHERE application.Id=@Id AND (@ClientId IS NULL OR application.ClientId=@ClientId)
 AND stage.StageCode IN ('PROFILE_REVIEW_SHORTLISTING','PROFILE_REVIEW_AND_SHORTLISTING','SHARING_PROFILES','PROFILE_SHARING')
 AND EXISTS(SELECT 1 FROM recruitment_pipeline_stages atsStage
 JOIN recruitment_stage_ats_configurations ats ON ats.PipelineStageId=atsStage.Id
 JOIN recruitment_pipeline_stages previousDefinition ON previousDefinition.StageCode=atsStage.StageCode AND previousDefinition.StageType='ATS'
 JOIN recruitment_application_stage_instances prior ON prior.PipelineStageId=previousDefinition.Id AND prior.ApplicationId=application.Id AND prior.Status='Completed'
 WHERE atsStage.PipelineVersionId=pipeline.PipelineVersionId AND atsStage.StageType='ATS'
 AND prior.Id=(SELECT latest.Id FROM recruitment_application_stage_instances latest
 JOIN recruitment_pipeline_stages latestDefinition ON latestDefinition.Id=latest.PipelineStageId AND latestDefinition.StageType='ATS'
 WHERE latest.ApplicationId=application.Id AND latest.Status='Completed' ORDER BY latest.ExitedAtUtc DESC,latest.Id DESC LIMIT 1)
 AND (ats.ScoringProfileId IS NULL OR score.ScoringProfileId=ats.ScoringProfileId)
 AND COALESCE(score.OverrideScore,score.TotalScore)>=ats.MinimumAdvanceScore)
ORDER BY transitionRow.DisplayOrder,transitionRow.Id", new { Id = applicationId, user.ClientId })).Distinct().ToList();
        if (transitions.Count != 1) return (null, transitions.Count > 1 ? "Multiple interview routes are configured. Choose the next stage manually." : "");
        // Reuse all document, blocking-action, transition-rule and approval checks.
        return await RequestTransitionAsync(applicationId, new RecruitmentPipelineTransitionRequest
        {
            TransitionId = transitions[0],
            Reason = "Automatically made available for interview scheduling after ATS qualification or an explicit recruiter override."
        }, user);
    }

    public async Task<IEnumerable<RecruitmentApplicationStageTimelineItem>> GetApplicationStageHistoryAsync(long applicationId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        if (!await RecruitmentPipelineStageAccess.AllowsApplicationAsync(db, applicationId, user)) return [];
        if (RecruitmentAccessScope.IsRestricted(user) && !await RecruitmentAccessScope.CanAccessApplicationWorkLocationAsync(db, user, applicationId)) return [];
        var history = (await db.QueryAsync<RecruitmentApplicationStageTimelineItem>(@"SELECT instance.Id,instance.ApplicationPipelineInstanceId,
instance.ApplicationId,instance.PipelineStageId,stageRow.StageCode,stageRow.StageName,stageRow.StageType,stageRow.DisplayOrder,
instance.Status,instance.OutcomeCode,instance.EnteredAtUtc,instance.DueAtUtc,instance.ExitedAtUtc,
CASE WHEN instance.ExitedAtUtc IS NULL
  THEN GREATEST(0,TIMESTAMPDIFF(SECOND,instance.EnteredAtUtc,UTC_TIMESTAMP())-instance.PausedDurationSeconds-
    COALESCE((SELECT SUM(TIMESTAMPDIFF(SECOND,pauseRow.PausedAtUtc,UTC_TIMESTAMP())) FROM recruitment_stage_pause_periods pauseRow WHERE pauseRow.StageInstanceId=instance.Id AND pauseRow.ResumedAtUtc IS NULL),0))
  ELSE instance.ActiveDurationSeconds END ActiveDurationSeconds,
instance.PausedDurationSeconds+COALESCE((SELECT SUM(TIMESTAMPDIFF(SECOND,pauseRow.PausedAtUtc,UTC_TIMESTAMP())) FROM recruitment_stage_pause_periods pauseRow WHERE pauseRow.StageInstanceId=instance.Id AND pauseRow.ResumedAtUtc IS NULL),0) PausedDurationSeconds,
CASE WHEN instance.DueAtUtc IS NOT NULL AND COALESCE(instance.ExitedAtUtc,UTC_TIMESTAMP())>instance.DueAtUtc THEN TRUE ELSE FALSE END IsSlaBreached,
COALESCE((SELECT eventRow.EventDetails FROM recruitment_stage_events eventRow WHERE eventRow.StageInstanceId=instance.Id
 AND (eventRow.EventType='Entered' OR (instance.OutcomeCode='IMPORTED_OFFER' AND eventRow.EventType='ImportedCompletion'))
 ORDER BY CASE WHEN instance.OutcomeCode='IMPORTED_OFFER' AND eventRow.EventType='ImportedCompletion' THEN 0 ELSE 1 END,eventRow.Id DESC LIMIT 1),'') Reason,
COALESCE(actor.DisplayName,actor.Email,'System') ChangedByName
FROM recruitment_application_stage_instances instance
JOIN recruitment_candidate_applications applicationRow ON applicationRow.Id=instance.ApplicationId
JOIN recruitment_pipeline_stages stageRow ON stageRow.Id=instance.PipelineStageId
LEFT JOIN authusers actor ON actor.Id=CASE WHEN instance.OutcomeCode='IMPORTED_OFFER' THEN COALESCE(instance.ExitedByUserId,instance.EnteredByUserId) ELSE instance.EnteredByUserId END
WHERE instance.ApplicationId=@ApplicationId AND (@ClientId IS NULL OR applicationRow.ClientId=@ClientId)
ORDER BY instance.EnteredAtUtc,instance.Id", new { ApplicationId = applicationId, user.ClientId })).ToList();
        var allowed = await RecruitmentPipelineStageAccess.AllowedStageIdsAsync(db, history.Select(h => h.PipelineStageId), user);
        return history.Where(h => allowed.Contains(h.PipelineStageId)).ToList();
    }

    public async Task<(RecruitmentPipelineTransitionResult? Result, string Error)> EvaluateAtsStageAutomationAsync(long applicationId, AuthUser user, bool humanConfirmed = false, bool atsOverridden = false)
    {
        await using var db = Db();
        await db.OpenAsync();
        if (!await RecruitmentPipelineStageAccess.AllowsApplicationAsync(db, applicationId, user)) return (null, "Candidate stage was not found in your assigned pipeline stages.");
        var row = await db.QueryFirstOrDefaultAsync<AtsAutomationRow>(@"SELECT a.ClientId,si.PipelineStageId,c.MinimumAdvanceScore,c.MaximumRejectScore,c.AutoAdvance,c.AutoReject,
c.RequireHumanConfirmation,c.AdvanceOutcomeCode,c.RejectOutcomeCode,
COALESCE(posting.AutoRunAts,FALSE) JobAutoRunAts,
COALESCE(score.OverrideScore,score.TotalScore) CurrentScore,COALESCE(score.ScoreStatus,'') CurrentScoreStatus,
(score.OverriddenByUserId IS NOT NULL) CurrentScoreOverridden
FROM recruitment_candidate_applications a JOIN recruitment_application_pipeline_instances pi ON pi.ApplicationId=a.Id
LEFT JOIN recruitment_job_postings posting ON posting.Id=a.JobPostingId
JOIN recruitment_application_stage_instances si ON si.Id=pi.CurrentStageInstanceId AND si.Status IN ('Active','Paused')
JOIN recruitment_stage_ats_configurations c ON c.PipelineStageId=si.PipelineStageId
LEFT JOIN recruitment_application_scores score ON score.Id=(SELECT s.Id FROM recruitment_application_scores s
 WHERE s.ApplicationId=a.Id AND s.IsCurrent=TRUE AND s.ResumeId=a.ResumeId
 AND (c.ScoringProfileId IS NULL OR s.ScoringProfileId=c.ScoringProfileId) ORDER BY s.ScoredAt DESC,s.Id DESC LIMIT 1)
WHERE a.Id=@Id AND pi.Status='Active'", new { Id = applicationId });
        if (row is null || (user.ClientId is not null && user.ClientId != row.ClientId)) return (null, "The application's current stage has no ATS automation configuration.");
        if (row.CurrentScore is null) return (null, "ATS score is not available yet.");
        var eligibility = (await RecruitmentTalentRepository.ApplicationEligibilityByIdAsync(db, [applicationId])).GetValueOrDefault(applicationId);
        if (eligibility?.EligibilityStatus != "Eligible")
            return (new RecruitmentPipelineTransitionResult
            {
                ApplicationId = applicationId, Status = "Manual Review",
                Message = eligibility is null ? "Eligibility evidence needs recruiter verification." : string.Join(" ", eligibility.EligibilityReasons)
            }, "");
        var scoreStatus = RecruitmentAtsDomainRules.EffectiveScoreStatus(row.CurrentScore, row.MinimumAdvanceScore, row.CurrentScoreStatus.Trim());
        atsOverridden |= row.CurrentScoreOverridden;
        if (AtsNeedsHumanReview(scoreStatus, row.RequireHumanConfirmation && !row.JobAutoRunAts, humanConfirmed, atsOverridden))
            return (new RecruitmentPipelineTransitionResult
            {
                ApplicationId = applicationId,
                Status = "Manual Review",
                Message = scoreStatus.Equals(RecruitmentAtsDomainRules.NeedsReview, StringComparison.OrdinalIgnoreCase)
                    ? "ATS must-have evidence is incomplete. A recruiter must verify the candidate before any pipeline movement."
                    : $"ATS score {row.CurrentScore:0.##} is ready for human review."
            }, "");

        var ineligible = scoreStatus.Equals(RecruitmentAtsDomainRules.Ineligible, StringComparison.OrdinalIgnoreCase);
        var automaticSelection = row.JobAutoRunAts || humanConfirmed;
        var outcome = automaticSelection
            ? (!ineligible || atsOverridden) && row.CurrentScore >= row.MinimumAdvanceScore ? row.AdvanceOutcomeCode : ""
            : ineligible && row.AutoReject ? row.RejectOutcomeCode
            : ineligible ? ""
            : row.AutoReject && row.CurrentScore <= row.MaximumRejectScore ? row.RejectOutcomeCode
            : row.AutoAdvance && row.CurrentScore >= row.MinimumAdvanceScore ? row.AdvanceOutcomeCode : "";
        if (outcome.Length == 0) return (new RecruitmentPipelineTransitionResult
        {
            ApplicationId = applicationId,
            Status = ineligible ? "Manual Review" : "No Action",
            Message = ineligible
                ? "Candidate does not meet a must-have requirement. Configure auto-reject or review the evidence manually; auto-advance is blocked."
                : $"ATS score {row.CurrentScore:0.##} is inside the manual-review band."
        }, "");
        var transitions = (await db.QueryAsync<AtsTransitionCandidate>(@"SELECT transitionRow.Id,transitionRow.OutcomeCode,
targetStage.StageName TargetStageName,targetStage.StageType TargetStageType
FROM recruitment_pipeline_transitions transitionRow
JOIN recruitment_pipeline_stages targetStage ON targetStage.Id=transitionRow.ToStageId AND targetStage.IsActive=TRUE
WHERE transitionRow.FromStageId=@StageId AND transitionRow.IsActive=TRUE
ORDER BY transitionRow.DisplayOrder,transitionRow.Id", new { StageId = row.PipelineStageId })).ToList();
        var selected = transitions.FirstOrDefault(item => item.OutcomeCode.Equals(outcome, StringComparison.OrdinalIgnoreCase));
        if (selected is null)
        {
            // Published pipelines can retain an older ATS outcome code after a stage/transition is
            // renamed. Resolve an unambiguous branch by its destination instead of leaving an
            // otherwise qualified application stranded in ATS.
            var rejecting = outcome.Equals(row.RejectOutcomeCode, StringComparison.OrdinalIgnoreCase);
            var compatible = transitions.Where(item => rejecting
                ? item.TargetStageType.Equals("Rejected", StringComparison.OrdinalIgnoreCase)
                  || item.TargetStageName.Contains("reject", StringComparison.OrdinalIgnoreCase)
                  || item.OutcomeCode.Contains("reject", StringComparison.OrdinalIgnoreCase)
                : !item.TargetStageType.Equals("Rejected", StringComparison.OrdinalIgnoreCase)
                  && !item.TargetStageType.Equals("Withdrawn", StringComparison.OrdinalIgnoreCase)
                  && !item.TargetStageName.Contains("reject", StringComparison.OrdinalIgnoreCase)
                  && !item.OutcomeCode.Contains("reject", StringComparison.OrdinalIgnoreCase)).ToList();
            if (compatible.Count != 1)
                return (null, compatible.Count == 0
                    ? $"No active {outcome} transition is configured for this ATS stage."
                    : $"ATS outcome {outcome} maps to multiple active transitions. Update the pipeline configuration.");
            selected = compatible[0];
        }
        var reason = selected.OutcomeCode.Equals(outcome, StringComparison.OrdinalIgnoreCase)
            ? $"ATS automation: score {row.CurrentScore:0.##}."
            : $"ATS automation: score {row.CurrentScore:0.##}; configured outcome {outcome} resolved to {selected.OutcomeCode}.";
        return await RequestTransitionAsync(applicationId, new RecruitmentPipelineTransitionRequest { TransitionId = selected.Id, Reason = reason }, user);
    }

    internal static bool AtsNeedsHumanReview(string scoreStatus, bool requireConfirmation, bool humanConfirmed, bool overridden) =>
        !overridden && (scoreStatus.Equals(RecruitmentAtsDomainRules.NeedsReview, StringComparison.OrdinalIgnoreCase)
            || (requireConfirmation && !humanConfirmed));

    public async Task<(RecruitmentPipelineTransitionResult? Result, string Error)> SyncTransitionWorkflowStatusAsync(long transitionRequestId, string workflowStatus, AuthUser user)
    {
        var normalized = NormalizeWorkflowDecision(workflowStatus);
        if (normalized.Length == 0) return (null, "Unsupported transition workflow status.");
        await using var db = Db();
        await db.OpenAsync();
        var request = await db.QueryFirstOrDefaultAsync<TransitionRequestRow>(@"SELECT r.*,a.ClientId FROM recruitment_pipeline_transition_requests r
JOIN recruitment_candidate_applications a ON a.Id=r.ApplicationId WHERE r.Id=@Id", new { Id = transitionRequestId });
        if (request is null || (user.ClientId is not null && user.ClientId != request.ClientId)) return (null, "Transition request was not found.");
        if (RecruitmentAccessScope.IsRestricted(user) && !await RecruitmentAccessScope.CanAccessApplicationWorkLocationAsync(db, user, request.ApplicationId)) return (null, "Transition request was not found in your work location scope.");
        if (!request.Status.Equals("Pending Approval", StringComparison.OrdinalIgnoreCase)) return (null, "Transition request is no longer pending approval.");
        if (normalized == "Approved") return await ApplyTransitionAsync(transitionRequestId, user.Id);
        await db.ExecuteAsync("UPDATE recruitment_pipeline_transition_requests SET Status=@Status,DecidedByUserId=@UserId,DecidedAtUtc=UTC_TIMESTAMP() WHERE Id=@Id", new { Id = transitionRequestId, Status = normalized, UserId = user.Id });
        return (new RecruitmentPipelineTransitionResult { RequestId = transitionRequestId, ApplicationId = request.ApplicationId, Status = normalized, CurrentStageInstanceId = request.StageInstanceId, Message = $"Transition {normalized.ToLowerInvariant()}." }, "");
    }

    public async Task<(RecruitmentApplicationStageInstance? Row, string Error)> PauseStageAsync(long applicationId, RecruitmentStagePauseRequest request, AuthUser user)
    {
        if (string.IsNullOrWhiteSpace(request.Reason)) return (null, "Pause reason is required.");
        await using var db = Db();
        await db.OpenAsync();
        if (!await RecruitmentPipelineStageAccess.AllowsApplicationAsync(db, applicationId, user)) return (null, "This candidate stage is not assigned to your roles or login.");
        if (RecruitmentAccessScope.IsRestricted(user) && !await RecruitmentAccessScope.CanAccessApplicationWorkLocationAsync(db, user, applicationId)) return (null, "Active application stage was not found.");
        var stage = await CurrentStageAsync(db, applicationId, user.ClientId);
        if (stage is null) return (null, "Active application stage was not found.");
        if (stage.Status.Equals("Paused", StringComparison.OrdinalIgnoreCase)) return (null, "Application stage is already paused.");
        if (!stage.AllowPause) return (null, "SLA pause is disabled for this stage.");
        await using var tx = await db.BeginTransactionAsync();
        await db.ExecuteAsync("INSERT INTO recruitment_stage_pause_periods (StageInstanceId,Reason,PausedByUserId) VALUES (@Id,@Reason,@UserId)", new { stage.Id, Reason = request.Reason.Trim(), UserId = user.Id }, tx);
        await db.ExecuteAsync("UPDATE recruitment_application_stage_instances SET Status='Paused' WHERE Id=@Id", stage, tx);
        await AddStageEventAsync(db, tx, stage.Id, "Paused", "Stage timer paused", request.Reason.Trim(), user.Id);
        await tx.CommitAsync();
        return (await CurrentStageAsync(db, applicationId, user.ClientId), "");
    }

    public async Task<(RecruitmentApplicationStageInstance? Row, string Error)> ResumeStageAsync(long applicationId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        if (!await RecruitmentPipelineStageAccess.AllowsApplicationAsync(db, applicationId, user)) return (null, "This candidate stage is not assigned to your roles or login.");
        if (RecruitmentAccessScope.IsRestricted(user) && !await RecruitmentAccessScope.CanAccessApplicationWorkLocationAsync(db, user, applicationId)) return (null, "Active application stage was not found.");
        var stage = await CurrentStageAsync(db, applicationId, user.ClientId);
        if (stage is null) return (null, "Active application stage was not found.");
        if (!stage.Status.Equals("Paused", StringComparison.OrdinalIgnoreCase)) return (null, "Application stage is not paused.");
        await using var tx = await db.BeginTransactionAsync();
        var pause = await db.QueryFirstOrDefaultAsync<PauseRow>("SELECT Id,TIMESTAMPDIFF(SECOND,PausedAtUtc,UTC_TIMESTAMP()) DurationSeconds FROM recruitment_stage_pause_periods WHERE StageInstanceId=@Id AND ResumedAtUtc IS NULL ORDER BY Id DESC LIMIT 1 FOR UPDATE", new { stage.Id }, tx);
        if (pause is null) return (null, "Open pause period was not found.");
        await db.ExecuteAsync("UPDATE recruitment_stage_pause_periods SET ResumedByUserId=@UserId,ResumedAtUtc=UTC_TIMESTAMP(),DurationSeconds=@Seconds WHERE Id=@Id", new { Id = pause.Id, UserId = user.Id, Seconds = pause.DurationSeconds }, tx);
        await db.ExecuteAsync(@"UPDATE recruitment_application_stage_instances SET Status='Active',PausedDurationSeconds=PausedDurationSeconds+@Seconds,
DueAtUtc=CASE WHEN @ShiftDue=TRUE AND DueAtUtc IS NOT NULL THEN TIMESTAMPADD(SECOND,@Seconds,DueAtUtc) ELSE DueAtUtc END WHERE Id=@Id", new { Id = stage.Id, Seconds = pause.DurationSeconds, ShiftDue = !stage.PauseBehavior.Equals("NoShift", StringComparison.OrdinalIgnoreCase) }, tx);
        await AddStageEventAsync(db, tx, stage.Id, "Resumed", "Stage timer resumed", $"Paused for {pause.DurationSeconds} seconds", user.Id);
        await tx.CommitAsync();
        return (await CurrentStageAsync(db, applicationId, user.ClientId), "");
    }

    private async Task<(RecruitmentPipelineTransitionResult? Result, string Error)> ApplyTransitionAsync(long requestId, int actorUserId)
    {
        await using var db = Db();
        await db.OpenAsync();
        var roundJob = await db.QueryFirstOrDefaultAsync<RecruitmentCandidateApplication>(@"SELECT r.ApplicationId Id,a.ClientId,a.PositionId FROM recruitment_pipeline_transition_requests r
JOIN recruitment_candidate_applications a ON a.Id=r.ApplicationId WHERE r.Id=@Id",new { Id=requestId });
        if (roundJob is null) return (null,"Transition request was not found.");
        await using var roundLease = await RecruitmentInterviewRounds.LockAsync(db,roundJob.ClientId,roundJob.PositionId);
        var eligibility = (await RecruitmentTalentRepository.ApplicationEligibilityByIdAsync(db, [roundJob.Id])).GetValueOrDefault(roundJob.Id);
        await using var tx = await db.BeginTransactionAsync();
        var request = await db.QueryFirstOrDefaultAsync<ApplyTransitionRow>(@"SELECT r.*,t.FromStageId,t.ToStageId,t.OutcomeCode,
f.StageName FromStageName,f.StageType FromStageType,n.StageName ToStageName,n.SlaDurationMinutes,n.IsTerminal,n.StageType ToStageType
FROM recruitment_pipeline_transition_requests r
JOIN recruitment_pipeline_transitions t ON t.Id=r.TransitionId AND t.IsActive=TRUE
JOIN recruitment_pipeline_stages f ON f.Id=t.FromStageId AND f.CardScope='Application' AND f.IsActive=TRUE
JOIN recruitment_pipeline_stages n ON n.Id=t.ToStageId AND n.CardScope='Application' AND n.IsActive=TRUE
WHERE r.Id=@Id FOR UPDATE", new { Id = requestId }, tx);
        if (request is null) return (null, "Transition request was not found.");
        if (request.AppliedAtUtc is not null)
            return (new RecruitmentPipelineTransitionResult { RequestId = request.Id, ApplicationId = request.ApplicationId, Status = "Applied", CurrentStageInstanceId = request.StageInstanceId, Message = "Transition was already applied." }, "");
        if (request.Status is not ("Approved" or "Pending Approval")) return (null, "Transition request is not approved.");
        var disposition = request.ToStageType is "Rejected" or "Withdrawn"
            || request.OutcomeCode.Contains("REJECT", StringComparison.OrdinalIgnoreCase) || request.OutcomeCode.Contains("WITHDRAW", StringComparison.OrdinalIgnoreCase);
        if (!disposition && (eligibility is null || !RecruitmentEligibility.CanEnterPipeline(eligibility.EligibilityStatus, eligibility.AtsScore, eligibility.AtsShortlistThreshold)))
            return (null, "Candidate eligibility or ATS cutoff no longer permits this transition. Review the current assessment before proceeding.");
        var current = await db.QueryFirstOrDefaultAsync<StageLockRow>(@"SELECT s.*,stageDefinition.PauseBehavior,p.CurrentStageInstanceId,p.Id PipelineInstanceId
FROM recruitment_application_stage_instances s JOIN recruitment_application_pipeline_instances p ON p.Id=s.ApplicationPipelineInstanceId
JOIN recruitment_pipeline_stages stageDefinition ON stageDefinition.Id=s.PipelineStageId
WHERE s.Id=@Id AND p.CurrentStageInstanceId=s.Id AND s.Status IN ('Active','Paused') FOR UPDATE", new { Id = request.StageInstanceId }, tx);
        if (current is null || current.PipelineStageId != request.FromStageId) return (null, "Application has already left the requested stage.");
        var roundsError = await InterviewRoundsTransitionErrorAsync(db,request.ApplicationId,request.TransitionId,tx);
        if (roundsError.Length>0) return (null,roundsError);

        if (current.Status.Equals("Paused", StringComparison.OrdinalIgnoreCase))
        {
            var pause = await db.QueryFirstOrDefaultAsync<PauseRow>("SELECT Id,TIMESTAMPDIFF(SECOND,PausedAtUtc,UTC_TIMESTAMP()) DurationSeconds FROM recruitment_stage_pause_periods WHERE StageInstanceId=@Id AND ResumedAtUtc IS NULL ORDER BY Id DESC LIMIT 1 FOR UPDATE", new { current.Id }, tx);
            if (pause is not null)
            {
                await db.ExecuteAsync("UPDATE recruitment_stage_pause_periods SET ResumedByUserId=@UserId,ResumedAtUtc=UTC_TIMESTAMP(),DurationSeconds=@Seconds WHERE Id=@Id", new { Id = pause.Id, UserId = actorUserId, Seconds = pause.DurationSeconds }, tx);
                current.PausedDurationSeconds += pause.DurationSeconds;
                if (!current.PauseBehavior.Equals("NoShift", StringComparison.OrdinalIgnoreCase))
                    await db.ExecuteAsync("UPDATE recruitment_application_stage_instances SET DueAtUtc=CASE WHEN DueAtUtc IS NULL THEN NULL ELSE TIMESTAMPADD(SECOND,@Seconds,DueAtUtc) END WHERE Id=@Id", new { Id = current.Id, Seconds = pause.DurationSeconds }, tx);
            }
        }

        var activeSeconds = await db.ExecuteScalarAsync<long>("SELECT GREATEST(0,TIMESTAMPDIFF(SECOND,EnteredAtUtc,UTC_TIMESTAMP())-@Paused) FROM recruitment_application_stage_instances WHERE Id=@Id", new { Id = current.Id, Paused = current.PausedDurationSeconds }, tx);
        await db.ExecuteAsync(@"UPDATE recruitment_application_stage_instances SET Status='Completed',OutcomeCode=@OutcomeCode,ExitedAtUtc=UTC_TIMESTAMP(),
ActiveDurationSeconds=@ActiveSeconds,PausedDurationSeconds=@PausedSeconds,ExitedByUserId=@UserId WHERE Id=@Id",
            new { Id = current.Id, request.OutcomeCode, ActiveSeconds = activeSeconds, PausedSeconds = current.PausedDurationSeconds, UserId = actorUserId }, tx);
        await AddStageEventAsync(db, tx, current.Id, "Exited", $"Exited {request.FromStageName}", request.Reason, actorUserId);

        var nextStageId = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_application_stage_instances
(ApplicationPipelineInstanceId,ApplicationId,PipelineStageId,Status,EnteredAtUtc,DueAtUtc,EnteredByUserId)
VALUES (@PipelineInstanceId,@ApplicationId,@ToStageId,'Active',UTC_TIMESTAMP(),CASE WHEN @SlaMinutes>0 THEN TIMESTAMPADD(MINUTE,@SlaMinutes,UTC_TIMESTAMP()) ELSE NULL END,@UserId);SELECT LAST_INSERT_ID();",
            new { current.PipelineInstanceId, request.ApplicationId, request.ToStageId, SlaMinutes = request.SlaDurationMinutes, UserId = actorUserId }, tx);
        await AddStageEventAsync(db, tx, nextStageId, "Entered", $"Entered {request.ToStageName}", request.Reason, actorUserId);
        await db.ExecuteAsync(@"UPDATE recruitment_application_pipeline_instances SET CurrentStageInstanceId=@StageId,
Status=CASE WHEN @Terminal THEN 'Completed' ELSE 'Active' END,CompletedAtUtc=CASE WHEN @Terminal THEN UTC_TIMESTAMP() ELSE NULL END WHERE Id=@Id",
            new { StageId = nextStageId, Terminal = request.IsTerminal, Id = current.PipelineInstanceId }, tx);
        var terminalDisposition = request.ToStageType.Equals("Rejected", StringComparison.OrdinalIgnoreCase)
            ? "Rejected"
            : request.ToStageType.Equals("Withdrawn", StringComparison.OrdinalIgnoreCase)
                ? "Withdrawn"
                : request.IsTerminal ? request.ToStageName : "";
        var recovering = !request.IsTerminal && (request.FromStageType.Equals("Rejected", StringComparison.OrdinalIgnoreCase)
            || request.FromStageType.Equals("Withdrawn", StringComparison.OrdinalIgnoreCase));
        await db.ExecuteAsync(@"UPDATE recruitment_candidate_applications SET CurrentPipelineStageInstanceId=@StageId,CurrentStage=@StageName,
CurrentStatus=CASE WHEN @Terminal OR @Recovering THEN @StageName ELSE CurrentStatus END,
DispositionReason=CASE WHEN @Recovering THEN '' WHEN @Rejected OR @Withdrawn THEN @Reason ELSE DispositionReason END,
RejectedAt=CASE WHEN @Recovering AND @FromRejected THEN NULL WHEN @Rejected THEN UTC_TIMESTAMP() ELSE RejectedAt END,
WithdrawnAt=CASE WHEN @Recovering AND @FromWithdrawn THEN NULL WHEN @Withdrawn THEN UTC_TIMESTAMP() ELSE WithdrawnAt END,
LastStageChangedAt=UTC_TIMESTAMP(),UpdatedAt=UTC_TIMESTAMP() WHERE Id=@ApplicationId",
            new { StageId = nextStageId, StageName = request.ToStageName, Terminal = request.IsTerminal, Recovering = recovering, FromRejected = request.FromStageType.Equals("Rejected", StringComparison.OrdinalIgnoreCase), FromWithdrawn = request.FromStageType.Equals("Withdrawn", StringComparison.OrdinalIgnoreCase), Rejected = terminalDisposition == "Rejected", Withdrawn = terminalDisposition == "Withdrawn", request.Reason, request.ApplicationId }, tx);
        await db.ExecuteAsync(@"INSERT INTO recruitment_application_stage_history (ApplicationId,FromStage,ToStage,Reason,ChangedByUserId,ChangedAt)
VALUES (@ApplicationId,@FromStage,@ToStage,@Reason,@UserId,UTC_TIMESTAMP())",
            new { request.ApplicationId, FromStage = request.FromStageName, ToStage = request.ToStageName, request.Reason, UserId = actorUserId }, tx);
        await db.ExecuteAsync(@"UPDATE recruitment_pipeline_transition_requests SET Status='Applied',DecidedByUserId=@UserId,
DecidedAtUtc=COALESCE(DecidedAtUtc,UTC_TIMESTAMP()),AppliedAtUtc=UTC_TIMESTAMP() WHERE Id=@Id",
            new { Id = requestId, UserId = actorUserId }, tx);
        await tx.CommitAsync();
        return (new RecruitmentPipelineTransitionResult { RequestId = requestId, ApplicationId = request.ApplicationId, Status = "Applied", CurrentStageInstanceId = nextStageId, Message = $"Moved to {request.ToStageName}." }, "");
    }

    private static async Task<string> ValidateTransitionRulesAsync(MySqlConnection db, long applicationId, long transitionId)
    {
        var roundsError=await InterviewRoundsTransitionErrorAsync(db,applicationId,transitionId);
        if (roundsError.Length>0) return roundsError;
        var interviewStageInstanceId=await db.ExecuteScalarAsync<long?>(@"SELECT visit.Id
FROM recruitment_application_pipeline_instances flow JOIN recruitment_application_stage_instances visit ON visit.Id=flow.CurrentStageInstanceId
JOIN recruitment_pipeline_stages definition ON definition.Id=visit.PipelineStageId AND definition.StageType='Interview'
WHERE flow.ApplicationId=@ApplicationId",new { ApplicationId=applicationId });
        var rules = await db.QueryAsync<RecruitmentPipelineTransitionRule>("SELECT * FROM recruitment_pipeline_transition_rules WHERE TransitionId=@Id ORDER BY DisplayOrder,Id", new { Id = transitionId });
        foreach (var rule in rules)
        {
            bool passed;
            switch (rule.RuleType.ToUpperInvariant())
            {
                case "ATS_SCORE":
                    var ats = await db.ExecuteScalarAsync<decimal?>(@"SELECT COALESCE(OverrideScore,TotalScore) FROM recruitment_application_scores
WHERE ApplicationId=@Id AND IsCurrent=TRUE ORDER BY ScoredAt DESC,Id DESC LIMIT 1", new { Id = applicationId });
                    passed = ats is not null && Compare(ats.Value, rule.DecimalValue ?? (decimal)(rule.IntegerValue ?? 0), rule.ComparisonOperator);
                    break;
                case "MANDATORY_DOCUMENTS_COMPLETE":
                    var incomplete = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_checklist_items WHERE ApplicationId=@Id AND Mandatory=TRUE AND Status<>'Completed'", new { Id = applicationId });
                    passed = Compare(incomplete == 0, rule.BooleanValue ?? true, rule.ComparisonOperator);
                    break;
                case "RESUME_REQUIRED":
                    var hasResume = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_applications WHERE Id=@Id AND ResumeId IS NOT NULL", new { Id = applicationId });
                    passed = Compare(hasResume > 0, rule.BooleanValue ?? true, rule.ComparisonOperator);
                    break;
                case "OFFER_ACCEPTED":
                    var acceptedOffer = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_offers WHERE ApplicationId=@Id AND Status='Accepted'", new { Id = applicationId });
                    passed = Compare(acceptedOffer > 0, rule.BooleanValue ?? true, rule.ComparisonOperator);
                    break;
                case "INTERVIEW_RESULT":
                    var result = await db.ExecuteScalarAsync<string?>(@"SELECT Result FROM recruitment_interviews WHERE ApplicationId=@Id
AND (@StageId IS NULL OR PipelineStageInstanceId=@StageId)
AND Status='Completed' ORDER BY ScheduledStart DESC,Id DESC LIMIT 1", new { Id = applicationId,StageId=interviewStageInstanceId });
                    passed = result is not null && Compare(result, rule.TextValue ?? "Passed", rule.ComparisonOperator);
                    break;
                case "INTERVIEW_SCORE":
                    var score = await db.ExecuteScalarAsync<decimal?>(@"SELECT OverallScore FROM recruitment_interviews WHERE ApplicationId=@Id
AND (@StageId IS NULL OR PipelineStageInstanceId=@StageId)
AND Status='Completed' ORDER BY ScheduledStart DESC,Id DESC LIMIT 1", new { Id = applicationId,StageId=interviewStageInstanceId });
                    passed = score is not null && Compare(score.Value, rule.DecimalValue ?? (decimal)(rule.IntegerValue ?? 0), rule.ComparisonOperator);
                    break;
                case "PANEL_FEEDBACK_COMPLETE":
                    var missingFeedback = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_interview_panel_members pm
JOIN recruitment_interviews i ON i.Id=pm.InterviewId
LEFT JOIN recruitment_interview_feedback f ON f.InterviewId=pm.InterviewId AND f.PanelUserId=pm.PanelUserId
WHERE i.ApplicationId=@Id AND (@StageId IS NULL OR i.PipelineStageInstanceId=@StageId) AND i.Status NOT IN ('Cancelled','No Show')
AND i.Id=(SELECT MAX(attempt.Id) FROM recruitment_interviews attempt WHERE attempt.ApplicationId=i.ApplicationId
AND attempt.PipelineStageInstanceId <=> i.PipelineStageInstanceId AND BINARY attempt.RoundCode=BINARY i.RoundCode)
AND f.Id IS NULL", new { Id = applicationId,StageId=interviewStageInstanceId });
                    passed = Compare(missingFeedback == 0, rule.BooleanValue ?? true, rule.ComparisonOperator);
                    break;
                default:
                    passed = false;
                    break;
            }
            if (!passed && rule.IsMandatory) return string.IsNullOrWhiteSpace(rule.ErrorMessage) ? $"Transition rule {rule.RuleType} is not satisfied." : rule.ErrorMessage;
        }
        return "";
    }

    private static async Task<string> InterviewRoundsTransitionErrorAsync(MySqlConnection db,long applicationId,long transitionId,MySqlTransaction? tx=null)
    {
        var incomplete=await db.ExecuteScalarAsync<bool>(@"SELECT EXISTS(SELECT 1 FROM recruitment_candidate_applications a
JOIN recruitment_pipeline_transitions t ON t.Id=@TransitionId
JOIN recruitment_pipeline_stages source ON source.Id=t.FromStageId AND source.StageType='Interview'
JOIN recruitment_pipeline_stages target ON target.Id=t.ToStageId
JOIN recruitment_application_pipeline_instances currentFlow ON currentFlow.ApplicationId=a.Id
WHERE a.Id=@ApplicationId AND target.StageType NOT IN ('Rejected','Withdrawn') AND t.OutcomeCode NOT LIKE '%REJECT%' AND t.OutcomeCode NOT LIKE '%WITHDRAW%'
AND NOT " + RecruitmentInterviewRounds.CompleteFor("a","currentFlow.CurrentStageInstanceId") + ")",new { ApplicationId=applicationId,TransitionId=transitionId },tx);
        return incomplete ? "Complete every configured interview round before moving this candidate to the next stage." : "";
    }

    private static async Task<string> ValidateStageExitRequirementsAsync(MySqlConnection db, long applicationId, long stageId, long transitionId)
    {
        var journeyError = await RecruitmentCandidateJourneyGate.ValidateTransitionAsync(db, applicationId, transitionId);
        if (journeyError.Length > 0) return journeyError;
        var candidateId = await db.ExecuteScalarAsync<long?>("SELECT CandidateId FROM recruitment_candidate_applications WHERE Id=@Id", new { Id = applicationId });
        if (candidateId is null) return "Candidate application was not found.";
        var stageInstanceId = await db.ExecuteScalarAsync<long?>(@"SELECT CurrentPipelineStageInstanceId
FROM recruitment_candidate_applications WHERE Id=@Id", new { Id = applicationId });
        if (stageInstanceId.HasValue)
        {
            var pendingBlockingActions = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*)
FROM recruitment_pipeline_stage_actions action
WHERE action.PipelineStageId=@StageId AND action.IsActive=TRUE AND action.IsBlocking=TRUE
AND action.TriggerEvent IN ('OnEntry','OnSubmission')
AND NOT EXISTS (SELECT 1 FROM recruitment_stage_action_executions execution
    WHERE execution.StageInstanceId=@StageInstanceId AND execution.StageActionId=action.Id
      AND execution.TriggerEvent=action.TriggerEvent AND execution.Status='Completed')",
                new { StageId = stageId, StageInstanceId = stageInstanceId.Value });
            if (pendingBlockingActions > 0) return "Complete all blocking stage actions and approvals before moving this candidate.";
        }
        var requirements = await db.QueryAsync<RecruitmentStageAttachmentRequirement>("SELECT * FROM recruitment_stage_attachment_requirements WHERE PipelineStageId=@Id AND IsRequired=TRUE ORDER BY DisplayOrder,Id", new { Id = stageId });
        foreach (var requirement in requirements)
        {
            var count = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM entity_attachments WHERE entity_type='CANDIDATE' AND entity_id=@CandidateId
AND field_configuration_id=@ConfigurationId AND is_current=TRUE AND is_deleted=FALSE
AND (@Verify=FALSE OR verification_status='Verified')", new { CandidateId = candidateId.Value, ConfigurationId = requirement.AttachmentFieldConfigurationId, Verify = requirement.RequiresVerification });
            if (count < requirement.MinimumFileCount) return requirement.RequiresVerification ? "A required candidate document is missing or not verified." : "A required candidate document is missing.";
            if (count > requirement.MaximumFileCount) return "The candidate has more files than this stage permits for a required document.";
        }
        var missingProcessDocuments = (await db.QueryAsync<string>(@"SELECT requirement.DocumentType
FROM recruitment_stage_process_document_requirements requirement
WHERE requirement.PipelineStageId=@StageId AND requirement.IsRequired=TRUE
AND NOT EXISTS (SELECT 1 FROM recruitment_process_documents document
  WHERE document.ApplicationId=@ApplicationId AND document.PipelineStageId=@StageId
    AND document.DocumentType=requirement.DocumentType
    AND (requirement.RequiresSignature=FALSE OR (document.Status='Signed' AND EXISTS (
      SELECT 1 FROM entity_attachments attachment WHERE attachment.entity_type='RECRUITMENT_PROCESS_DOCUMENT'
        AND attachment.entity_id=document.Id AND attachment.is_current=TRUE AND attachment.is_deleted=FALSE))))
ORDER BY requirement.DisplayOrder,requirement.Id", new { StageId = stageId, ApplicationId = applicationId })).ToArray();
        if (missingProcessDocuments.Length > 0) return $"Complete required process documents before moving this candidate: {string.Join(", ", missingProcessDocuments)}.";
        var form = await db.QueryFirstOrDefaultAsync<RecruitmentStageExternalFormConfiguration>("SELECT * FROM recruitment_stage_external_form_configurations WHERE PipelineStageId=@Id AND SubmissionRequired=TRUE", new { Id = stageId });
        if (form is not null)
        {
            var tableExists = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='form_submissions'");
            if (tableExists == 0) return "Required external-form submission storage is not initialized.";
            var submitted = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*)
FROM form_submissions submission
JOIN form_versions submittedVersion ON submittedVersion.Id=submission.FormVersionId
JOIN form_versions requiredVersion ON requiredVersion.Id=@FormVersionId
WHERE submission.ApplicationId=@ApplicationId AND submission.Status='Submitted'
 AND submittedVersion.FormDefinitionId=requiredVersion.FormDefinitionId
 AND submittedVersion.VersionNumber>=requiredVersion.VersionNumber",
                new { ApplicationId = applicationId, form.FormVersionId });
            if (submitted == 0) return "Complete the secure candidate form first; a successful submission advances this application automatically.";
        }
        var offer = await db.QueryFirstOrDefaultAsync<RecruitmentStageOfferConfiguration>("SELECT * FROM recruitment_stage_offer_configurations WHERE PipelineStageId=@Id", new { Id = stageId });
        if (offer?.RequireAcceptedOfferToAdvance == true)
        {
            var accepted = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_offers WHERE ApplicationId=@Id AND Status='Accepted'", new { Id = applicationId });
            if (accepted == 0) return "An accepted offer is required before leaving this stage.";
        }
        var ats = await db.QueryFirstOrDefaultAsync<RecruitmentStageAtsConfiguration>("SELECT * FROM recruitment_stage_ats_configurations WHERE PipelineStageId=@Id", new { Id = stageId });
        // With human confirmation enabled, ATS is decision support: an audited
        // recruiter transition may retain or reject a candidate at any score.
        // Threshold enforcement remains active for fully automated ATS stages.
        if (ats is not null && !ats.RequireHumanConfirmation)
        {
            var outcome = await db.ExecuteScalarAsync<string>("SELECT OutcomeCode FROM recruitment_pipeline_transitions WHERE Id=@Id", new { Id = transitionId }) ?? "";
            var score = await db.ExecuteScalarAsync<decimal?>("SELECT COALESCE(OverrideScore,TotalScore) FROM recruitment_application_scores WHERE ApplicationId=@Id AND IsCurrent=TRUE ORDER BY ScoredAt DESC,Id DESC LIMIT 1", new { Id = applicationId });
            if (outcome.Equals(ats.AdvanceOutcomeCode, StringComparison.OrdinalIgnoreCase) && (score is null || score < ats.MinimumAdvanceScore)) return $"ATS score must be at least {ats.MinimumAdvanceScore:0.##} for this transition.";
            if (outcome.Equals(ats.RejectOutcomeCode, StringComparison.OrdinalIgnoreCase) && (score is null || score > ats.MaximumRejectScore)) return $"ATS score must be at most {ats.MaximumRejectScore:0.##} for this rejection transition.";
        }
        return "";
    }

    private static bool Compare(decimal actual, decimal expected, string operation) => operation.ToUpperInvariant() switch
    {
        "EQ" => actual == expected,
        "NE" => actual != expected,
        "GT" => actual > expected,
        "GTE" => actual >= expected,
        "LT" => actual < expected,
        "LTE" => actual <= expected,
        _ => false
    };

    private static bool Compare(bool actual, bool expected, string operation) => operation.ToUpperInvariant() switch
    {
        "EQ" => actual == expected,
        "NE" => actual != expected,
        _ => false
    };

    private static bool Compare(string actual, string expected, string operation) => operation.ToUpperInvariant() switch
    {
        "EQ" => actual.Equals(expected, StringComparison.OrdinalIgnoreCase),
        "NE" => !actual.Equals(expected, StringComparison.OrdinalIgnoreCase),
        "CONTAINS" => actual.Contains(expected, StringComparison.OrdinalIgnoreCase),
        "NOT_CONTAINS" => !actual.Contains(expected, StringComparison.OrdinalIgnoreCase),
        _ => false
    };

    private static async Task<string> ValidateWorkflowBindingsAsync(
        MySqlConnection db,
        IEnumerable<RecruitmentPipelineStage> stages,
        IEnumerable<RecruitmentPipelineTransition> transitions,
        int clientId, MySqlTransaction? tx = null)
    {
        var stageRows = stages.ToList();
        var transitionRows = transitions.ToList();
        var workflowIds = stageRows.SelectMany(stage => stage.Actions.Select(action => action.WorkflowId)
                .Append(stage.ApprovalWorkflowId)
                .Append(stage.OfferConfiguration?.ApprovalWorkflowId)
                .Append(stage.OfferConfiguration?.VarianceApprovalWorkflowId))
            .Concat(transitionRows.Select(transition => transition.ApprovalWorkflowId))
            .Where(id => id is > 0).Select(id => id!.Value).Distinct().ToArray();
        if (workflowIds.Length == 0) return "";

        var workflowRows = (await db.QueryAsync<WorkflowBindingRow>(@"SELECT Id,ResourceType FROM workflowmasters
WHERE Id IN @Ids AND (ClientId=@ClientId OR ClientId IS NULL) AND IsActive=TRUE", new { Ids = workflowIds, ClientId = clientId }, tx)).ToDictionary(row => row.Id);
        if (workflowRows.Count != workflowIds.Length) return "One or more stage workflows are inactive or belong to another client.";

        bool UsesOnly(IEnumerable<long?> ids, string resourceType) => ids.Where(id => id is > 0)
            .All(id => workflowRows.TryGetValue(id!.Value, out var row) && row.ResourceType.Equals(resourceType, StringComparison.OrdinalIgnoreCase));
        if (!UsesOnly(stageRows.Select(stage => stage.ApprovalWorkflowId).Concat(transitionRows.Select(transition => transition.ApprovalWorkflowId)), "RecruitmentPipelineTransition"))
            return "Stage and transition approvals must use a Recruitment Pipeline Transition workflow from global Workflow Setup.";
        if (!UsesOnly(stageRows.SelectMany(stage => stage.Actions.Where(action => action.ActionCode.Equals("START_WORKFLOW", StringComparison.OrdinalIgnoreCase)).Select(action => action.WorkflowId)), "RecruitmentPipelineStageAction"))
            return "START WORKFLOW actions must use a Recruitment Pipeline Stage Action workflow from global Workflow Setup.";
        if (!UsesOnly(stageRows.SelectMany(stage => new[] { stage.OfferConfiguration?.ApprovalWorkflowId, stage.OfferConfiguration?.VarianceApprovalWorkflowId }), "RecruitmentOffer"))
            return "Offer approvals must use a Recruitment Offer workflow from global Workflow Setup.";
        return "";
    }

    private static void NormalizeStageCardScopes(SaveRecruitmentPipelineVersion request)
    {
        foreach (var stage in request.Stages)
        {
            stage.CardScope = request.ScopeType.Equals("Position", StringComparison.OrdinalIgnoreCase)
                ? "Position"
                : request.ScopeType.Equals("Application", StringComparison.OrdinalIgnoreCase)
                    ? "Application"
                    : Canonical(new[] { "Position", "Application" }, stage.CardScope, "Application");
        }
    }

    private static string ValidatePipelineDraft(SaveRecruitmentPipelineVersion request)
    {
        if (request.PipelineDefinitionId <= 0) return "Pipeline definition is required.";
        if (request.Stages.Count < 2) return "A pipeline requires at least two stages.";
        if (request.Stages.Count(x => x.IsInitial && x.IsActive) != 1 || request.Stages.Any(x => x.IsInitial && !x.IsActive)) return "A pipeline must have exactly one active initial stage.";
        if (request.Stages.All(x => !x.IsTerminal || !x.IsActive)) return "A pipeline requires at least one active terminal stage.";
        if (request.Stages.Any(x => string.IsNullOrWhiteSpace(x.StageName) || !Regex.IsMatch(x.StageCode ?? "", "^[A-Za-z0-9_-]{2,80}$"))) return "Every stage needs a valid code and name.";
        if (request.Stages.GroupBy(x => x.StageCode.Trim(), StringComparer.OrdinalIgnoreCase).Any(x => x.Count() > 1)) return "Stage codes must be unique within a pipeline version.";
        if (request.Stages.GroupBy(x => x.DisplayOrder).Any(x => x.Count() > 1)) return "Stage display order must be unique.";
        if (request.Stages.Any(x => x.StageNumber <= 0) || request.Stages.GroupBy(x => x.StageNumber).Any(x => x.Count() > 1)) return "Stage numbers must be positive and unique.";
        if (request.Stages.Any(x => !StageTypes.Contains(x.StageType))) return "One or more pipeline stage types are unsupported.";
        if (request.Stages.Any(stage => !new[] { "Position", "Application" }.Contains(stage.CardScope, StringComparer.OrdinalIgnoreCase)))
            return "Every stage needs a valid Position or Application card scope.";
        var orderedActiveStages = request.Stages.Where(stage => stage.IsActive).OrderBy(stage => stage.DisplayOrder).ToList();
        if (request.ScopeType.Equals("Application", StringComparison.OrdinalIgnoreCase) && orderedActiveStages.Any(stage => !stage.CardScope.Equals("Application", StringComparison.OrdinalIgnoreCase)))
            return "Application pipelines can contain only Application stages.";
        if (request.ScopeType.Equals("Position", StringComparison.OrdinalIgnoreCase) && orderedActiveStages.Any(stage => !stage.CardScope.Equals("Position", StringComparison.OrdinalIgnoreCase)))
            return "Position pipelines can contain only Position stages.";
        if (request.ScopeType.Equals("Hybrid", StringComparison.OrdinalIgnoreCase))
        {
            if (!orderedActiveStages.Any(stage => stage.CardScope.Equals("Position", StringComparison.OrdinalIgnoreCase))
                || !orderedActiveStages.Any(stage => stage.CardScope.Equals("Application", StringComparison.OrdinalIgnoreCase)))
                return "Hybrid pipelines require at least one Position stage and one Application stage.";
            var firstApplicationOrder = orderedActiveStages.First(stage => stage.CardScope.Equals("Application", StringComparison.OrdinalIgnoreCase)).DisplayOrder;
            if (orderedActiveStages.Any(stage => stage.CardScope.Equals("Position", StringComparison.OrdinalIgnoreCase) && stage.DisplayOrder > firstApplicationOrder))
                return "All Position stages must appear before Application stages in a Hybrid pipeline.";
            if (orderedActiveStages.Single(stage => stage.IsInitial).CardScope != "Position")
                return "The initial stage of a Hybrid pipeline must be a Position stage.";
        }
        else if (orderedActiveStages.Single(stage => stage.IsInitial).CardScope != request.ScopeType)
            return $"The initial stage must use the {request.ScopeType} card scope.";
        if (request.Stages.Any(x => x.SlaDurationMinutes < 0 || x.SlaWarningMinutes < 0 || (x.SlaDurationMinutes > 0 && x.SlaWarningMinutes > x.SlaDurationMinutes))) return "Stage SLA and warning durations are invalid.";
        if (request.SlaMode.Equals("CumulativeFromAnchor", StringComparison.OrdinalIgnoreCase))
        {
            if (request.OverallSlaMinutes <= 0) return "Cumulative pipelines require an overall SLA.";
            var orderedTargets = request.Stages.Where(stage => stage.IsActive).OrderBy(stage => stage.DisplayOrder).Select(stage => stage.TargetOffsetMinutes).ToList();
            if (orderedTargets.Any(value => !value.HasValue || value.Value < 0)) return "Every active cumulative-SLA stage needs a target offset; zero is valid for a same-day stage.";
            if (orderedTargets.Zip(orderedTargets.Skip(1), (left, right) => right!.Value < left!.Value).Any(value => value)) return "Cumulative stage targets must increase with the configured stage order.";
            if (orderedTargets.Max()!.Value > request.OverallSlaMinutes) return "A stage target cannot exceed the pipeline overall SLA.";
        }
        foreach (var stage in request.Stages.Where(x => x.StageType.Equals("Interview", StringComparison.OrdinalIgnoreCase)))
        {
            var config = stage.InterviewConfiguration;
            if (config is null || config.RoundNumber <= 0 || config.DefaultDurationMinutes <= 0 || config.MinimumPanelCount <= 0 || config.MinimumPassingScore is < 0 or > 100) return $"Interview configuration for {stage.StageName} is incomplete.";
            if (!new[] { "PercentageWeighted", "Points" }.Contains(config.ScoreInputMode, StringComparer.OrdinalIgnoreCase)) return $"Interview score input mode for {stage.StageName} is invalid.";
            if (!new[] { "Average", "Median", "Chairperson" }.Contains(config.PanelAggregationMethod, StringComparer.OrdinalIgnoreCase)) return $"Panel aggregation for {stage.StageName} is invalid.";
            if (config.Competencies.Any(x => x.CompetencyId <= 0 || x.WeightPercent <= 0 || x.MinimumScore < 0 || (config.ScoreInputMode.Equals("Points", StringComparison.OrdinalIgnoreCase) ? x.MinimumScore > x.WeightPercent : x.MinimumScore > 100))) return $"Interview competencies for {stage.StageName} are invalid.";
            if (config.Competencies.Count > 0 && Math.Abs(config.Competencies.Sum(x => x.WeightPercent) - 100m) > 0.01m) return $"Interview competency weights for {stage.StageName} must total 100%.";
            if (stage.DefaultPanelMembers.Count > 0 && stage.DefaultPanelMembers.Count < config.MinimumPanelCount) return $"Default panel for {stage.StageName} needs at least {config.MinimumPanelCount} member(s).";
            if (stage.DefaultPanelMembers.Any(panel => panel.PanelUserId <= 0) || stage.DefaultPanelMembers.GroupBy(panel => panel.PanelUserId).Any(group => group.Count() > 1)) return $"Default panel members for {stage.StageName} are invalid.";
        }
        foreach (var stage in request.Stages)
        {
            var validTriggers = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            {
                "OnEntry", "OnExit", "OnSlaWarning", "OnSlaBreach", "OnApproval", "OnSubmission", "OnProfileBatchForward",
                "OnInterviewScheduled", "OnInterviewRescheduled"
            };
            var validActions = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "SEND_NOTIFICATION", "START_WORKFLOW", "GENERATE_ACTION_LINK", "RUN_ATS_SCORE", "AUTO_REJECT" };
            if (stage.Actions.Any(x => string.IsNullOrWhiteSpace(x.ActionCode) || x.ExecutionOrder < 0 || !validTriggers.Contains(x.TriggerEvent) || !validActions.Contains(x.ActionCode))) return $"Stage actions for {stage.StageName} are invalid.";
            if (stage.Actions.Any(x => x.IsBlocking && !x.TriggerEvent.Equals("OnEntry", StringComparison.OrdinalIgnoreCase) && !x.TriggerEvent.Equals("OnSubmission", StringComparison.OrdinalIgnoreCase))) return $"Blocking actions in {stage.StageName} must run on entry or candidate submission.";
            if (stage.Actions.Any(x => x.ActionCode.Equals("START_WORKFLOW", StringComparison.OrdinalIgnoreCase) && (x.WorkflowId is null or <= 0))) return $"Select a workflow for every workflow action in {stage.StageName}.";
            if (stage.Actions.Any(x => x.ActionCode.Equals("SEND_NOTIFICATION", StringComparison.OrdinalIgnoreCase) && (x.TemplateId is null or <= 0))) return $"Select a notification template for every notification action in {stage.StageName}.";
            var recipientTypes = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "Candidate", "InterviewPanelMembers", "StageDefaultPanelMembers", "SpecificUser", "UserRole", "StaticEmail", "HiringRequester", "PositionRecruiter" };
            foreach (var action in stage.Actions.Where(action => action.ActionCode.Equals("SEND_NOTIFICATION", StringComparison.OrdinalIgnoreCase)))
            {
                if (action.Recipients.Any(recipient => !recipientTypes.Contains(recipient.RecipientType))) return $"Notification recipients for {stage.StageName} contain an unsupported type.";
                if (action.Recipients.Any(recipient => recipient.RecipientType.Equals("SpecificUser", StringComparison.OrdinalIgnoreCase) && recipient.UserId is null or <= 0)) return $"Choose a user for every specific-user recipient in {stage.StageName}.";
                if (action.Recipients.Any(recipient => recipient.RecipientType.Equals("UserRole", StringComparison.OrdinalIgnoreCase) && string.IsNullOrWhiteSpace(recipient.RoleCode))) return $"Choose a role for every role recipient in {stage.StageName}.";
                if (action.Recipients.Any(recipient => recipient.RecipientType.Equals("StaticEmail", StringComparison.OrdinalIgnoreCase) && (!System.Net.Mail.MailAddress.TryCreate(recipient.EmailAddress, out _)))) return $"Enter a valid address for every static email recipient in {stage.StageName}.";
                if (action.TriggerEvent.Equals("OnProfileBatchForward", StringComparison.OrdinalIgnoreCase) && action.Recipients.Any(recipient => recipient.RecipientType.Equals("Candidate", StringComparison.OrdinalIgnoreCase))) return $"Candidate cannot receive the client shortlist batch from {stage.StageName}. Choose client users, roles or panels.";
            }
            if (stage.Actions.GroupBy(x => x.TriggerEvent, StringComparer.OrdinalIgnoreCase)
                .Any(group => group.GroupBy(x => x.ExecutionOrder).Any(order => order.Count() > 1)))
                return $"Action order must be unique within each trigger in {stage.StageName}.";
            foreach (var group in stage.Actions.GroupBy(x => x.TriggerEvent, StringComparer.OrdinalIgnoreCase))
            {
                var linkOrder = group.Where(x => x.ActionCode.Equals("GENERATE_ACTION_LINK", StringComparison.OrdinalIgnoreCase))
                    .Select(x => (int?)x.ExecutionOrder).Min();
                var notificationOrder = group.Where(x => x.ActionCode.Equals("SEND_NOTIFICATION", StringComparison.OrdinalIgnoreCase))
                    .Select(x => (int?)x.ExecutionOrder).Min();
                if (linkOrder.HasValue && notificationOrder.HasValue && notificationOrder.Value <= linkOrder.Value)
                    return $"Generate the candidate link before sending its notification in {stage.StageName}.";
            }
            if (stage.Actions.Any(x => x.ActionCode.Equals("GENERATE_ACTION_LINK", StringComparison.OrdinalIgnoreCase)
                && (!x.TriggerEvent.Equals("OnEntry", StringComparison.OrdinalIgnoreCase)
                    || !(stage.StageType.Equals("ExternalForm", StringComparison.OrdinalIgnoreCase)
                        || stage.StageType.Equals("Documents", StringComparison.OrdinalIgnoreCase)
                        || stage.StageType.Equals("PreOnboarding", StringComparison.OrdinalIgnoreCase)
                        || stage.StageType.Equals("Offer", StringComparison.OrdinalIgnoreCase)))))
                return $"Candidate action links in {stage.StageName} require a candidate-facing stage and the OnEntry trigger.";
            if (stage.Actions.Any(x => x.ActionCode.Equals("RUN_ATS_SCORE", StringComparison.OrdinalIgnoreCase)
                && !stage.StageType.Equals("ATS", StringComparison.OrdinalIgnoreCase))) return $"ATS scoring actions can be used only in ATS stages.";
            if (stage.Actions.Any(x => x.ActionCode.Equals("AUTO_REJECT", StringComparison.OrdinalIgnoreCase)
                && (!x.TriggerEvent.Equals("OnSlaBreach", StringComparison.OrdinalIgnoreCase)
                    || !stage.CardScope.Equals("Application", StringComparison.OrdinalIgnoreCase)
                    || stage.IsTerminal))) return $"SLA auto-reject can be used only on SLA breach in a non-terminal candidate stage.";
            if (stage.Actions.Any(x => x.TriggerEvent.Equals("OnSubmission", StringComparison.OrdinalIgnoreCase)
                && !(stage.StageType.Equals("ExternalForm", StringComparison.OrdinalIgnoreCase)
                    || stage.StageType.Equals("Documents", StringComparison.OrdinalIgnoreCase)
                    || stage.StageType.Equals("PreOnboarding", StringComparison.OrdinalIgnoreCase)
                    || stage.StageType.Equals("Offer", StringComparison.OrdinalIgnoreCase)))) return $"Submission actions in {stage.StageName} require a candidate-facing stage.";
            var ats = stage.AtsConfiguration;
            if (stage.StageType.Equals("ATS", StringComparison.OrdinalIgnoreCase) && ats is null) return $"ATS configuration for {stage.StageName} is required.";
            if (ats is not null && (ats.MinimumAdvanceScore is < 0 or > 100 || ats.MaximumRejectScore is < 0 or > 100 || ats.MaximumRejectScore > ats.MinimumAdvanceScore || (ats.AutoAdvance && string.IsNullOrWhiteSpace(ats.AdvanceOutcomeCode)) || (ats.AutoReject && string.IsNullOrWhiteSpace(ats.RejectOutcomeCode)))) return $"ATS behavior for {stage.StageName} is invalid.";
            var form = stage.ExternalFormConfiguration;
            if ((stage.StageType.Equals("ExternalForm", StringComparison.OrdinalIgnoreCase)
                || stage.StageType.Equals("Documents", StringComparison.OrdinalIgnoreCase)
                || stage.StageType.Equals("PreOnboarding", StringComparison.OrdinalIgnoreCase)) && form is null)
                return $"Candidate-form configuration for {stage.StageName} is required.";
            if (form is not null && (form.FormVersionId <= 0 || form.ActionTokenValidityMinutes is < 5 or > 525600 || form.ActionTokenMaximumUses is < 1 or > 1000)) return $"External-form behavior for {stage.StageName} is invalid.";
            if (stage.StageType.Equals("Documents", StringComparison.OrdinalIgnoreCase) && stage.AttachmentRequirements.Count == 0 && stage.ProcessDocumentRequirements.Count == 0) return $"Add at least one candidate attachment or process-document requirement to {stage.StageName}.";
            if (stage.AttachmentRequirements.Any(x => x.AttachmentFieldConfigurationId <= 0 || x.MinimumFileCount < 0 || x.MaximumFileCount < Math.Max(1, x.MinimumFileCount)) || stage.AttachmentRequirements.GroupBy(x => x.AttachmentFieldConfigurationId).Any(x => x.Count() > 1)) return $"Attachment requirements for {stage.StageName} are invalid.";
            var processDocumentTypes = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "WORK_ORDER", "JD_ANNEXURE", "MOM", "SIGNED_MOM", "SCORE_ANNEXURE", "HR_PROPOSAL", "JOINING_INTIMATION", "CANDIDATE_PACK" };
            if (stage.ProcessDocumentRequirements.Any(x => !processDocumentTypes.Contains(x.DocumentType)) || stage.ProcessDocumentRequirements.GroupBy(x => x.DocumentType, StringComparer.OrdinalIgnoreCase).Any(x => x.Count() > 1)) return $"Process document requirements for {stage.StageName} are invalid.";
            var offer = stage.OfferConfiguration;
            if (stage.StageType.Equals("Offer", StringComparison.OrdinalIgnoreCase) && offer is null) return $"Offer configuration for {stage.StageName} is required.";
            var validBudgetBases = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "ApprovedMaximum", "ApprovedTotal", "SalaryRangeMaximum" };
            if (offer is not null && (offer.MaximumVariancePercent < 0 || offer.CandidateResponseValidityDays is < 1 or > 365 || !validBudgetBases.Contains(offer.BudgetBasis) || (offer.RequireApprovalWhenVarianceExceeded && (offer.VarianceApprovalWorkflowId is null or <= 0)))) return $"Offer behavior for {stage.StageName} is invalid.";
            if (offer is not null && (offer.NegotiationThresholdPercent is < 0 or > 100 || offer.NegotiationSlaExtensionMinutes < 0 || (offer.NegotiationSlaExtensionEnabled && offer.NegotiationSlaExtensionMinutes <= 0))) return $"Negotiation SLA extension for {stage.StageName} is invalid.";
            if (stage.RequiresApproval && (stage.ApprovalWorkflowId is null or <= 0)) return $"Approval workflow for {stage.StageName} is required.";
        }
        var stageById = request.Stages.Where(x => x.Id != 0).ToDictionary(x => x.Id);
        var stageByCode = request.Stages.ToDictionary(x => x.StageCode.Trim(), StringComparer.OrdinalIgnoreCase);
        RecruitmentPipelineStage? ResolveStage(long id, string code)
        {
            if (id != 0 && stageById.TryGetValue(id, out var byId)) return byId;
            return !string.IsNullOrWhiteSpace(code) && stageByCode.TryGetValue(code.Trim(), out var byCode) ? byCode : null;
        }
        if (request.Transitions.Count == 0 || request.Transitions.Any(x => ResolveStage(x.FromStageId, x.FromStageCode) is null || ResolveStage(x.ToStageId, x.ToStageCode) is null)) return "Every transition must reference stages from this pipeline version.";
        if (request.Transitions.Any(x => x.FromStageId != 0 && x.FromStageId == x.ToStageId) || request.Transitions.Any(x => !string.IsNullOrWhiteSpace(x.FromStageCode) && x.FromStageCode.Equals(x.ToStageCode, StringComparison.OrdinalIgnoreCase))) return "A transition cannot move to the same stage.";
        var numericRuleTypes = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "ATS_SCORE", "INTERVIEW_SCORE" };
        var booleanRuleTypes = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "RESUME_REQUIRED", "MANDATORY_DOCUMENTS_COMPLETE", "OFFER_ACCEPTED", "PANEL_FEEDBACK_COMPLETE" };
        var textRuleTypes = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "INTERVIEW_RESULT" };
        var numericOperators = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "EQ", "NE", "GT", "GTE", "LT", "LTE" };
        var textOperators = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "EQ", "NE", "CONTAINS", "NOT_CONTAINS" };
        foreach (var transition in request.Transitions)
        {
            if (transition.Rules.GroupBy(x => x.DisplayOrder).Any(x => x.Count() > 1)) return $"Rule order must be unique for transition {transition.ActionLabel}.";
            foreach (var rule in transition.Rules)
            {
                if (numericRuleTypes.Contains(rule.RuleType) && ((!rule.DecimalValue.HasValue && !rule.IntegerValue.HasValue) || !numericOperators.Contains(rule.ComparisonOperator))) return $"Enter a valid numeric rule for transition {transition.ActionLabel}.";
                if (booleanRuleTypes.Contains(rule.RuleType) && (!rule.BooleanValue.HasValue || !new[] { "EQ", "NE" }.Contains(rule.ComparisonOperator, StringComparer.OrdinalIgnoreCase))) return $"Enter a valid yes/no rule for transition {transition.ActionLabel}.";
                if (textRuleTypes.Contains(rule.RuleType) && (string.IsNullOrWhiteSpace(rule.TextValue) || !textOperators.Contains(rule.ComparisonOperator))) return $"Enter a valid text rule for transition {transition.ActionLabel}.";
                if (!numericRuleTypes.Contains(rule.RuleType) && !booleanRuleTypes.Contains(rule.RuleType) && !textRuleTypes.Contains(rule.RuleType)) return $"Transition {transition.ActionLabel} contains an unsupported rule type.";
            }
        }
        var activeTransitions = request.Transitions.Where(x => x.IsActive).ToList();
        if (activeTransitions.Any(x => ResolveStage(x.FromStageId, x.FromStageCode)?.IsActive != true || ResolveStage(x.ToStageId, x.ToStageCode)?.IsActive != true)) return "Active transitions can reference only active stages.";
        foreach (var transition in activeTransitions.Where(x => ResolveStage(x.FromStageId, x.FromStageCode)?.IsTerminal == true))
        {
            var from = ResolveStage(transition.FromStageId, transition.FromStageCode)!;
            var to = ResolveStage(transition.ToStageId, transition.ToStageCode)!;
            if (!new[] { "Rejected", "Withdrawn" }.Contains(from.StageType, StringComparer.OrdinalIgnoreCase))
                return $"Only a Rejected or Withdrawn terminal stage can have a recovery transition; {from.StageName} must remain final.";
            if (to.IsTerminal || !from.CardScope.Equals(to.CardScope, StringComparison.OrdinalIgnoreCase))
                return $"Recovery from {from.StageName} must return to a non-terminal {from.CardScope} stage.";
        }
        if (request.Stages.Any(x => (x.IsInitial || x.IsTerminal) && !x.IsActive)) return "Initial and terminal stages must remain active.";
        foreach (var transition in activeTransitions)
        {
            var from = ResolveStage(transition.FromStageId, transition.FromStageCode)!;
            var to = ResolveStage(transition.ToStageId, transition.ToStageCode)!;
            if (!to.IsTerminal && to.StageNumber > from.StageNumber + 1 && !from.AllowSkip)
                return $"Enable stage skipping on {from.StageName} before jumping directly to {to.StageName}.";
        }
        foreach (var stage in request.Stages.Where(x => x.IsActive && !x.IsTerminal))
        {
            var hasOutgoing = activeTransitions.Any(t => ResolveStage(t.FromStageId, t.FromStageCode) == stage);
            if (!hasOutgoing) return $"Stage {stage.StageName} requires at least one outgoing transition.";
        }
        var activeStages = request.Stages.Where(x => x.IsActive).ToList();
        var initial = activeStages.Single(x => x.IsInitial);
        var reachable = new HashSet<RecruitmentPipelineStage> { initial };
        var pending = new Queue<RecruitmentPipelineStage>();
        pending.Enqueue(initial);
        while (pending.TryDequeue(out var current))
            foreach (var next in activeTransitions.Where(t => ResolveStage(t.FromStageId, t.FromStageCode) == current).Select(t => ResolveStage(t.ToStageId, t.ToStageCode)!).Where(reachable.Add)) pending.Enqueue(next);
        var unreachable = activeStages.FirstOrDefault(x => !reachable.Contains(x));
        if (unreachable is not null) return $"Stage {unreachable.StageName} is not reachable from the initial stage.";
        var canReachTerminal = new HashSet<RecruitmentPipelineStage>(activeStages.Where(x => x.IsTerminal));
        var changed = true;
        while (changed)
        {
            changed = false;
            foreach (var transition in activeTransitions)
            {
                var from = ResolveStage(transition.FromStageId, transition.FromStageCode)!;
                var to = ResolveStage(transition.ToStageId, transition.ToStageCode)!;
                if (canReachTerminal.Contains(to) && canReachTerminal.Add(from)) changed = true;
            }
        }
        var deadEnd = activeStages.FirstOrDefault(x => !canReachTerminal.Contains(x));
        if (deadEnd is not null) return $"Stage {deadEnd.StageName} has no route to a terminal stage.";
        return "";
    }

    private static long ResolveStageId(long requestId, string code, IReadOnlyDictionary<long, long> ids, IReadOnlyDictionary<string, long> codes)
    {
        if (requestId != 0 && ids.TryGetValue(requestId, out var mapped)) return mapped;
        return !string.IsNullOrWhiteSpace(code) && codes.TryGetValue(code.Trim(), out var byCode) ? byCode : 0;
    }

    private static async Task InsertStageBehaviorAsync(MySqlConnection db, MySqlTransaction tx, long stageId, RecruitmentPipelineStage stage)
    {
        foreach (var action in stage.Actions.OrderBy(x => x.ExecutionOrder))
        {
            var actionId = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_pipeline_stage_actions
(PipelineStageId,TriggerEvent,ActionCode,ExecutionOrder,IsBlocking,WorkflowId,TemplateId,IsActive)
VALUES (@StageId,@TriggerEvent,@ActionCode,@ExecutionOrder,@IsBlocking,@WorkflowId,@TemplateId,@IsActive);SELECT LAST_INSERT_ID();",
                new { StageId = stageId, TriggerEvent = NormalizeTriggerEvent(action.TriggerEvent), ActionCode = action.ActionCode.Trim().ToUpperInvariant(), action.ExecutionOrder, action.IsBlocking, action.WorkflowId, action.TemplateId, action.IsActive }, tx);
            foreach (var recipient in action.Recipients.OrderBy(row => row.DisplayOrder))
                await db.ExecuteAsync(@"INSERT INTO recruitment_stage_action_recipients
(StageActionId,RecipientType,UserId,RoleCode,EmailAddress,DisplayOrder,IsActive)
VALUES (@StageActionId,@RecipientType,@UserId,@RoleCode,@EmailAddress,@DisplayOrder,@IsActive)", new
                {
                    StageActionId = actionId,
                    RecipientType = Canonical(new[] { "Candidate", "InterviewPanelMembers", "StageDefaultPanelMembers", "SpecificUser", "UserRole", "StaticEmail", "HiringRequester", "PositionRecruiter" }, recipient.RecipientType, "Candidate"),
                    recipient.UserId,
                    RoleCode = (recipient.RoleCode ?? "").Trim(),
                    EmailAddress = (recipient.EmailAddress ?? "").Trim(),
                    recipient.DisplayOrder,
                    recipient.IsActive
                }, tx);
        }
        foreach (var panel in stage.DefaultPanelMembers.OrderBy(row => row.DisplayOrder))
            await db.ExecuteAsync(@"INSERT INTO recruitment_stage_default_panel_members
(PipelineStageId,PanelUserId,PanelRole,IsRequired,DisplayOrder)
VALUES (@PipelineStageId,@PanelUserId,@PanelRole,@IsRequired,@DisplayOrder)", new
            {
                PipelineStageId = stageId,
                panel.PanelUserId,
                PanelRole = string.IsNullOrWhiteSpace(panel.PanelRole) ? "Panelist" : panel.PanelRole.Trim(),
                panel.IsRequired,
                panel.DisplayOrder
            }, tx);
        if (stage.AtsConfiguration?.AutoScoreOnEntry == true
            && !stage.Actions.Any(action => action.IsActive && action.ActionCode.Equals("RUN_ATS_SCORE", StringComparison.OrdinalIgnoreCase)))
            await db.ExecuteAsync(@"INSERT INTO recruitment_pipeline_stage_actions
(PipelineStageId,TriggerEvent,ActionCode,ExecutionOrder,IsBlocking,IsActive)
VALUES (@StageId,'OnEntry','RUN_ATS_SCORE',@ExecutionOrder,FALSE,TRUE)",
                new { StageId = stageId, ExecutionOrder = stage.Actions.Count == 0 ? 1 : stage.Actions.Max(action => action.ExecutionOrder) + 1 }, tx);
        if (stage.AtsConfiguration is not null)
        {
            var row = stage.AtsConfiguration;
            await db.ExecuteAsync(@"INSERT INTO recruitment_stage_ats_configurations
(PipelineStageId,ScoringProfileId,MinimumAdvanceScore,MaximumRejectScore,AutoScoreOnEntry,AutoAdvance,AutoReject,RequireHumanConfirmation,AdvanceOutcomeCode,RejectOutcomeCode)
VALUES (@StageId,@ScoringProfileId,@MinimumAdvanceScore,@MaximumRejectScore,@AutoScoreOnEntry,@AutoAdvance,@AutoReject,@RequireHumanConfirmation,@AdvanceOutcomeCode,@RejectOutcomeCode)",
                new { StageId = stageId, row.ScoringProfileId, row.MinimumAdvanceScore, row.MaximumRejectScore, row.AutoScoreOnEntry, row.AutoAdvance, row.AutoReject, row.RequireHumanConfirmation, AdvanceOutcomeCode = row.AdvanceOutcomeCode.Trim().ToUpperInvariant(), RejectOutcomeCode = row.RejectOutcomeCode.Trim().ToUpperInvariant() }, tx);
        }
        if (stage.ExternalFormConfiguration is not null)
        {
            var row = stage.ExternalFormConfiguration;
            await db.ExecuteAsync(@"INSERT INTO recruitment_stage_external_form_configurations
(PipelineStageId,FormVersionId,SubmissionRequired,AllowSaveDraft,ActionTokenValidityMinutes,ActionTokenMaximumUses)
VALUES (@StageId,@FormVersionId,@SubmissionRequired,@AllowSaveDraft,@ActionTokenValidityMinutes,@ActionTokenMaximumUses)",
                new { StageId = stageId, row.FormVersionId, row.SubmissionRequired, row.AllowSaveDraft, row.ActionTokenValidityMinutes, row.ActionTokenMaximumUses }, tx);
        }
        foreach (var row in stage.AttachmentRequirements.OrderBy(x => x.DisplayOrder))
            await db.ExecuteAsync(@"INSERT INTO recruitment_stage_attachment_requirements
(PipelineStageId,AttachmentFieldConfigurationId,IsRequired,MinimumFileCount,MaximumFileCount,RequiresVerification,DisplayOrder)
VALUES (@StageId,@AttachmentFieldConfigurationId,@IsRequired,@MinimumFileCount,@MaximumFileCount,@RequiresVerification,@DisplayOrder)",
                new { StageId = stageId, row.AttachmentFieldConfigurationId, row.IsRequired, row.MinimumFileCount, row.MaximumFileCount, row.RequiresVerification, row.DisplayOrder }, tx);
        foreach (var row in stage.ProcessDocumentRequirements.OrderBy(x => x.DisplayOrder))
            await db.ExecuteAsync(@"INSERT INTO recruitment_stage_process_document_requirements
(PipelineStageId,DocumentType,TemplateId,IsRequired,RequiresSignature,DisplayOrder)
VALUES (@StageId,@DocumentType,@TemplateId,@IsRequired,@RequiresSignature,@DisplayOrder)",
                new { StageId = stageId, DocumentType = row.DocumentType.Trim().ToUpperInvariant(), row.TemplateId, row.IsRequired, row.RequiresSignature, row.DisplayOrder }, tx);
        if (stage.OfferConfiguration is not null)
        {
            var row = stage.OfferConfiguration;
            await db.ExecuteAsync(@"INSERT INTO recruitment_stage_offer_configurations
(PipelineStageId,OfferTemplateId,ApprovalWorkflowId,BudgetBasis,MaximumVariancePercent,RequireApprovalWhenVarianceExceeded,VarianceApprovalWorkflowId,CandidateResponseValidityDays,RequireAcceptedOfferToAdvance,NegotiationSlaExtensionEnabled,NegotiationThresholdPercent,NegotiationSlaExtensionMinutes,NegotiationSlaStageCodes)
VALUES (@StageId,@OfferTemplateId,@ApprovalWorkflowId,@BudgetBasis,@MaximumVariancePercent,@RequireApprovalWhenVarianceExceeded,@VarianceApprovalWorkflowId,@CandidateResponseValidityDays,@RequireAcceptedOfferToAdvance,@NegotiationSlaExtensionEnabled,@NegotiationThresholdPercent,@NegotiationSlaExtensionMinutes,@NegotiationSlaStageCodes)",
                new { StageId = stageId, row.OfferTemplateId, row.ApprovalWorkflowId, BudgetBasis = NormalizeBudgetBasis(row.BudgetBasis), row.MaximumVariancePercent, row.RequireApprovalWhenVarianceExceeded, row.VarianceApprovalWorkflowId, row.CandidateResponseValidityDays, row.RequireAcceptedOfferToAdvance, row.NegotiationSlaExtensionEnabled, row.NegotiationThresholdPercent, row.NegotiationSlaExtensionMinutes, NegotiationSlaStageCodes = string.Join(',', (row.NegotiationSlaStageCodes ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Distinct(StringComparer.OrdinalIgnoreCase)) }, tx);
        }
    }

    private static string Canonical(IEnumerable<string> allowed, string? input, string fallback) =>
        allowed.FirstOrDefault(value => value.Equals((input ?? "").Trim(), StringComparison.OrdinalIgnoreCase)) ?? fallback;

    private static async Task InsertInterviewStageConfigurationAsync(MySqlConnection db, MySqlTransaction tx, long stageId, RecruitmentInterviewStageConfiguration? config, int clientId)
    {
        config ??= new RecruitmentInterviewStageConfiguration();
        var configId = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_interview_stage_configurations
(PipelineStageId,RoundNumber,InterviewType,DefaultDurationMinutes,MinimumPanelCount,MinimumPassingScore,ScoreInputMode,PanelAggregationMethod,FeedbackRequired,CalendarEnabled,AllowReschedule)
VALUES (@StageId,@RoundNumber,@InterviewType,@Duration,@PanelCount,@PassingScore,@ScoreInputMode,@PanelAggregationMethod,@FeedbackRequired,@CalendarEnabled,@AllowReschedule);SELECT LAST_INSERT_ID();",
            new { StageId = stageId, RoundNumber = Math.Max(1, config.RoundNumber), InterviewType = config.InterviewType.Trim(), Duration = Math.Max(1, config.DefaultDurationMinutes), PanelCount = Math.Max(1, config.MinimumPanelCount), PassingScore = Math.Clamp(config.MinimumPassingScore, 0, 100), ScoreInputMode = Canonical(new[] { "PercentageWeighted", "Points" }, config.ScoreInputMode, "PercentageWeighted"), PanelAggregationMethod = Canonical(new[] { "Average", "Median", "Chairperson" }, config.PanelAggregationMethod, "Average"), config.FeedbackRequired, config.CalendarEnabled, config.AllowReschedule }, tx);
        foreach (var competency in config.Competencies.OrderBy(x => x.DisplayOrder))
        {
            var valid = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_interview_competency_definitions WHERE Id=@Id AND ClientId=@ClientId AND IsActive=TRUE", new { Id = competency.CompetencyId, ClientId = clientId }, tx);
            if (valid == 0) throw new InvalidOperationException("Interview competency does not belong to this client or is inactive.");
            await db.ExecuteAsync(@"INSERT INTO recruitment_interview_stage_competencies
(InterviewStageConfigurationId,CompetencyId,WeightPercent,MinimumScore,DisplayOrder)
VALUES (@ConfigId,@CompetencyId,@WeightPercent,@MinimumScore,@DisplayOrder)", new { ConfigId = configId, competency.CompetencyId, competency.WeightPercent, competency.MinimumScore, competency.DisplayOrder }, tx);
        }
    }

    private static async Task<RecruitmentJobDescriptionVersion?> LoadJobDescriptionAsync(MySqlConnection db, long id, int? clientId)
    {
        var row = await db.QueryFirstOrDefaultAsync<RecruitmentJobDescriptionVersion>("SELECT j.*,r.JobLocation FROM recruitment_job_description_versions j JOIN recruitment_requisitions r ON r.Id=j.RequisitionId WHERE j.Id=@Id AND (@ClientId IS NULL OR j.ClientId=@ClientId)", new { Id = id, ClientId = clientId });
        if (row is null) return null;
        row.Responsibilities = (await db.QueryAsync<RecruitmentJdResponsibility>("SELECT * FROM recruitment_jd_responsibilities WHERE JobDescriptionVersionId=@Id ORDER BY DisplayOrder,Id", new { Id = id })).ToList();
        row.Skills = (await db.QueryAsync<RecruitmentJdSkillRequirement>("SELECT * FROM recruitment_jd_skill_requirements WHERE JobDescriptionVersionId=@Id ORDER BY IsRequired DESC,DisplayOrder,Id", new { Id = id })).ToList();
        row.Qualifications = (await db.QueryAsync<RecruitmentJdQualificationRequirement>("SELECT * FROM recruitment_jd_qualification_requirements WHERE JobDescriptionVersionId=@Id ORDER BY DisplayOrder,Id", new { Id = id })).ToList();
        row.Certifications = (await db.QueryAsync<RecruitmentJdCertificationRequirement>("SELECT * FROM recruitment_jd_certification_requirements WHERE JobDescriptionVersionId=@Id ORDER BY DisplayOrder,Id", new { Id = id })).ToList();
        row.Languages = (await db.QueryAsync<RecruitmentJdLanguageRequirement>("SELECT * FROM recruitment_jd_language_requirements WHERE JobDescriptionVersionId=@Id ORDER BY DisplayOrder,Id", new { Id = id })).ToList();
        row.Benefits = (await db.QueryAsync<RecruitmentJdBenefit>("SELECT * FROM recruitment_jd_benefits WHERE JobDescriptionVersionId=@Id ORDER BY DisplayOrder,Id", new { Id = id })).ToList();
        return row;
    }

    private static string ValidateJobDescriptionCompleteness(RecruitmentJobDescriptionVersion row)
    {
        if (string.IsNullOrWhiteSpace(row.Title)) return "Job-description title is required before approval.";
        if (string.IsNullOrWhiteSpace(row.Summary)) return "Job-description summary is required before approval.";
        if (row.Responsibilities.Count == 0 || row.Responsibilities.All(item => string.IsNullOrWhiteSpace(item.ResponsibilityText)))
            return "Add at least one responsibility before approval.";
        if (row.Skills.Count == 0 || row.Skills.Any(item => string.IsNullOrWhiteSpace(item.SkillName)))
            return "Add at least one skill and complete every skill name before approval.";
        if (!row.Skills.Any(item => item.IsRequired)) return "Mark at least one skill as must-have before approval.";
        if (row.Skills.Any(item => item.MinimumYears < 0 || item.WeightPercent is < 0 or > 100))
            return "Skill experience and relative weights must be valid before approval.";
        foreach (var bucket in row.Skills.GroupBy(item => item.IsRequired))
            if (bucket.Any(item => item.WeightPercent > 0) && bucket.Any(item => item.WeightPercent <= 0))
                return $"Complete every {(bucket.Key ? "must-have" : "preferred")} relative weight, or leave the group at zero for equal weighting.";
        return "";
    }

    private static async Task<string> BuildJobDescriptionApprovalSnapshotAsync(MySqlConnection db, RecruitmentJobDescriptionVersion source, AuthUser submittedBy)
    {
        var description = await LoadJobDescriptionAsync(db, source.Id, source.ClientId) ?? source;
        var context = await db.QueryFirstOrDefaultAsync<JobDescriptionApprovalContext>(@"SELECT COALESCE(c.Name,'') ClientName,
r.RfrNumber,r.PositionTitle,r.Department,r.BusinessUnit,r.EmploymentType,r.HiringType,r.NumberOfOpenings,r.JobLocation,r.WorkMode,
r.ExperienceRange,r.Qualification,r.SourceType,r.SourceReference,r.SourceDocumentName,p.Id PositionId,COALESCE(p.PositionCode,'') PositionCode
FROM recruitment_requisitions r
LEFT JOIN clients c ON c.Id=r.ClientId
LEFT JOIN recruitment_open_positions p ON p.RequisitionId=r.Id
WHERE r.Id=@RequisitionId
ORDER BY p.Id LIMIT 1", new { description.RequisitionId }) ?? new JobDescriptionApprovalContext();
        var attachments = (await db.QueryAsync<JobDescriptionApprovalAttachment>(@"SELECT a.public_id PublicId,at.attribute_name AttachmentType,
f.field_label FieldLabel,a.original_file_name FileName,a.file_size_bytes FileSizeBytes,a.version_number VersionNumber,
a.verification_status VerificationStatus,a.uploaded_at_utc UploadedAtUtc
FROM entity_attachments a
JOIN attachment_attributes at ON at.id=a.attachment_attribute_id
JOIN attachment_field_configurations f ON f.id=a.field_configuration_id
WHERE a.client_id=@ClientId AND a.is_current=TRUE AND a.is_deleted=FALSE AND (
    (a.entity_type='RECRUITMENT_JOB_DESCRIPTION' AND a.entity_id=@JobDescriptionId)
    OR (a.entity_type='RECRUITMENT_REQUISITION' AND a.entity_id=@RequisitionId)
    OR (a.entity_type='RECRUITMENT_WORK_ORDER' AND EXISTS (
        SELECT 1 FROM recruitment_work_order_lines line
        WHERE line.WorkOrderId=a.entity_id AND line.RequisitionId=@RequisitionId
    ))
)
ORDER BY a.uploaded_at_utc,a.id", new { description.ClientId, JobDescriptionId = description.Id, description.RequisitionId })).ToList();

        var snapshot = new
        {
            SnapshotType = "RecruitmentJobDescriptionApproval",
            CapturedAtUtc = DateTime.UtcNow,
            Client = new { Id = description.ClientId, Name = context.ClientName },
            Requisition = new
            {
                Id = description.RequisitionId,
                context.RfrNumber,
                context.PositionTitle,
                context.Department,
                context.BusinessUnit,
                context.EmploymentType,
                context.HiringType,
                context.NumberOfOpenings,
                context.JobLocation,
                context.WorkMode,
                context.ExperienceRange,
                context.Qualification,
                context.SourceType,
                context.SourceReference,
                context.SourceDocumentName
            },
            Position = new { Id = context.PositionId, context.PositionCode, Title = context.PositionTitle },
            JobDescription = new
            {
                description.Id,
                description.VersionNumber,
                description.Title,
                description.Summary,
                description.RolePurpose,
                description.Status,
                Responsibilities = description.Responsibilities.Select(item => new { Text = item.ResponsibilityText, item.DisplayOrder }),
                Skills = description.Skills.Select(item => new { Name = item.SkillName, Required = item.IsRequired, item.MinimumYears, item.MinimumProficiency, item.WeightPercent, item.DisplayOrder }),
                Qualifications = description.Qualifications.Select(item => new { Name = item.QualificationName, item.Specialization, Mandatory = item.IsMandatory, item.DisplayOrder }),
                Certifications = description.Certifications.Select(item => new { Name = item.CertificationName, Mandatory = item.IsMandatory, item.CandidateProofAttachmentFieldConfigurationId, item.DisplayOrder }),
                Languages = description.Languages.Select(item => new { Name = item.LanguageName, item.Proficiency, Mandatory = item.IsMandatory, item.DisplayOrder }),
                Benefits = description.Benefits.Select(item => new { Name = item.BenefitName, item.Description, item.DisplayOrder }),
                MustHaveRelativeWeightTotal = description.Skills.Where(item => item.IsRequired).Sum(item => item.WeightPercent),
                PreferredRelativeWeightTotal = description.Skills.Where(item => !item.IsRequired).Sum(item => item.WeightPercent)
            },
            Attachments = attachments,
            SubmittedBy = new { submittedBy.Id, submittedBy.DisplayName, submittedBy.Email }
        };
        return JsonSerializer.Serialize(snapshot, ApprovalSnapshotJson);
    }

    private static async Task BindApprovedJobDescriptionAsync(MySqlConnection db, long id, int actorUserId, MySqlTransaction? transaction = null)
    {
        if (transaction is null)
        {
            await using var ownTransaction = await db.BeginTransactionAsync();
            await BindApprovedJobDescriptionAsync(db, id, actorUserId, ownTransaction);
            await ownTransaction.CommitAsync();
            return;
        }
        await db.ExecuteAsync(@"UPDATE recruitment_open_positions p JOIN recruitment_job_description_versions j ON j.RequisitionId=p.RequisitionId
SET p.ApprovedJobDescriptionVersionId=j.Id,p.JobDescriptionText=j.Summary,p.JobDescriptionVersion=j.VersionNumber WHERE j.Id=@Id", new { Id = id }, transaction);

        var source = await db.QueryFirstOrDefaultAsync<ApprovedJobLaunchRow>(@"SELECT p.Id PositionId,p.ClientId,j.Title
FROM recruitment_open_positions p
JOIN recruitment_job_description_versions j ON j.RequisitionId=p.RequisitionId
WHERE j.Id=@Id LIMIT 1", new { Id = id }, transaction);
        if (source is null) return;

        await db.ExecuteScalarAsync<long>("SELECT Id FROM recruitment_open_positions WHERE Id=@PositionId FOR UPDATE", source, transaction);

        await db.ExecuteAsync(@"INSERT INTO recruitment_job_postings
(ClientId,PositionId,JobDescriptionVersionId,ApplicationFormVersionId,PublicSlug,PublicTitle,Status,AutoRunAts,EnableResumeParsing,EnableAiParsing,SearchEngineVisible,CreatedByUserId)
SELECT @ClientId,@PositionId,@JobDescriptionVersionId,NULL,@PublicSlug,@PublicTitle,'Draft',TRUE,TRUE,TRUE,FALSE,@ActorUserId FROM DUAL
WHERE NOT EXISTS (
    SELECT 1 FROM recruitment_job_postings
    WHERE PositionId=@PositionId AND Status IN ('Draft','Published')
)", new
        {
            source.ClientId,
            source.PositionId,
            JobDescriptionVersionId = id,
            PublicSlug = Guid.NewGuid().ToString("N"),
            PublicTitle = source.Title,
            ActorUserId = actorUserId
        }, transaction);

        var publishedVersions = (await db.QueryAsync<long>(@"SELECT DISTINCT versionRow.Id
FROM recruitment_pipeline_versions versionRow
JOIN recruitment_pipeline_definitions definition ON definition.Id=versionRow.PipelineDefinitionId
WHERE definition.ClientId=@ClientId AND definition.IsActive=TRUE
  AND definition.CurrentPublishedVersionId=versionRow.Id
  AND versionRow.Status='Published' AND versionRow.ScopeType IN ('Position','Hybrid')",
            new { source.ClientId }, transaction)).ToList();
        if (publishedVersions.Count != 1) return;

        await db.ExecuteAsync(@"INSERT INTO recruitment_position_pipeline_assignments
(PositionId,JobPostingId,PipelineVersionId,IsActive,AssignedByUserId)
SELECT @PositionId,NULL,@PipelineVersionId,TRUE,@ActorUserId FROM DUAL
WHERE NOT EXISTS (
    SELECT 1 FROM recruitment_position_pipeline_assignments assignmentRow
    JOIN recruitment_pipeline_versions assignedVersion ON assignedVersion.Id=assignmentRow.PipelineVersionId AND assignedVersion.ScopeType IN ('Position','Hybrid')
    WHERE assignmentRow.PositionId=@PositionId AND assignmentRow.IsActive=TRUE
)", new { source.PositionId, PipelineVersionId = publishedVersions[0], ActorUserId = actorUserId }, transaction);
    }

    internal static SaveRecruitmentJobDescriptionVersion BuildJobDescriptionFromRequisition(RecruitmentRequisition source)
    {
        var required = SplitRequirementTerms(source.RequiredSkills);
        if (required.Count == 0) required.Add(source.PositionTitle);
        var preferred = SplitRequirementTerms(source.PreferredSkills);
        var allSkills = required.Select(name => (Name: name, Required: true))
            .Concat(preferred.Select(name => (Name: name, Required: false))).ToList();
        var skillWeight = allSkills.Count == 0 ? 100m : decimal.Round(100m / allSkills.Count, 2);
        var remainingWeight = 100m;
        var proficiency = Regex.IsMatch(source.PositionTitle, "lead|manager|supervisor|senior|architect|head", RegexOptions.IgnoreCase)
            ? "Advanced"
            : Regex.IsMatch(source.PositionTitle, "junior|trainee|intern|associate", RegexOptions.IgnoreCase) ? "Beginner" : "Intermediate";
        var skills = allSkills.Select((item, index) =>
        {
            var weight = index == allSkills.Count - 1 ? remainingWeight : Math.Min(skillWeight, remainingWeight);
            remainingWeight -= weight;
            return new RecruitmentJdSkillRequirement
            {
                // Overall career experience is not a duration requirement for every skill.
                // Zero reuses the existing presence-only gate; recruiters can opt in per skill.
                SkillName = item.Name, IsRequired = item.Required, MinimumYears = 0,
                MinimumProficiency = proficiency, WeightPercent = weight, DisplayOrder = index + 1
            };
        }).ToList();
        var summary = FirstValue(source.BusinessJustification, source.ReasonForHiring,
            $"Support the organisation as the {source.PositionTitle} through reliable delivery and continuous improvement.");
        var purpose = FirstValue(source.ReasonForHiring, source.BusinessJustification, summary);
        var responsibilities = SplitNarrative(source.ReasonForHiring);
        if (responsibilities.Count == 0) responsibilities = SplitNarrative(source.BusinessJustification);
        if (responsibilities.Count == 0) responsibilities.Add($"Deliver the approved {source.PositionTitle} outcomes and maintain required quality standards.");
        var qualifications = SplitRequirementTerms(source.Qualification);
        if (qualifications.Count == 0) qualifications.Add("Bachelor's degree or equivalent in a relevant discipline");
        var certifications = SplitRequirementTerms(source.Certifications);
        var languages = SplitRequirementTerms(source.Languages);
        if (languages.Count == 0) languages.Add("English");
        var benefits = SplitRequirementTerms(source.Benefits);
        if (benefits.Count == 0) benefits.Add("As per company norms");
        var specialization = Regex.IsMatch(source.PositionTitle, "data|analytics|fraud", RegexOptions.IgnoreCase)
            ? "Data Science, Statistics, Computer Science or a related discipline"
            : Regex.IsMatch(source.PositionTitle, "database|software|application|developer|architect|cloud|devops|platform", RegexOptions.IgnoreCase)
                ? "Computer Science, Information Technology or a related discipline" : "Relevant discipline for the role";

        return new SaveRecruitmentJobDescriptionVersion
        {
            RequisitionId = source.Id,
            Title = source.PositionTitle,
            Summary = summary,
            RolePurpose = purpose,
            Responsibilities = responsibilities.Select((text, index) => new RecruitmentJdResponsibility { ResponsibilityText = text, DisplayOrder = index + 1 }).ToList(),
            Skills = skills,
            Qualifications = qualifications.Select((name, index) => new RecruitmentJdQualificationRequirement { QualificationName = name, Specialization = specialization, IsMandatory = true, DisplayOrder = index + 1 }).ToList(),
            Certifications = certifications.Select((name, index) => new RecruitmentJdCertificationRequirement { CertificationName = name, IsMandatory = false, DisplayOrder = index + 1 }).ToList(),
            Languages = languages.Select((name, index) => new RecruitmentJdLanguageRequirement { LanguageName = name, Proficiency = "Professional", IsMandatory = name.Equals("English", StringComparison.OrdinalIgnoreCase), DisplayOrder = index + 1 }).ToList(),
            Benefits = benefits.Select((name, index) => new RecruitmentJdBenefit { BenefitName = name, DisplayOrder = index + 1 }).ToList()
        };
    }

    private static List<string> SplitRequirementTerms(string? value) => Regex.Split(value ?? "", @"[;\r\n]+|(?<!\bB\.[A-Za-z])\s*,\s*")
        .Select(item => item.Trim()).Where(item => item.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase).ToList();

    private static List<string> SplitNarrative(string? value) => Regex.Split(value ?? "", @"[;\r\n]+|(?<=[.!?])\s+")
        .Select(item => item.Trim()).Where(item => item.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase).ToList();

    private static decimal ParseMinimumYears(string? value) => decimal.TryParse(
        Regex.Match(value ?? "", @"\d+(?:\.\d+)?").Value, out var years) ? years : 0;

    private static string FirstValue(params string?[] values) => values.FirstOrDefault(value => !string.IsNullOrWhiteSpace(value))?.Trim() ?? "";

    private static async Task<string> ValidateJobDescriptionCandidateProofConfigurationsAsync(MySqlConnection db, SaveRecruitmentJobDescriptionVersion request, int clientId)
    {
        var configured = request.Certifications.Where(row => row.CandidateProofAttachmentFieldConfigurationId.HasValue).ToList();
        var unnamed = configured.FirstOrDefault(row => string.IsNullOrWhiteSpace(row.CertificationName));
        if (unnamed is not null) return "Enter the certification name before requesting candidate proof.";
        var invalidId = configured.FirstOrDefault(row => row.CandidateProofAttachmentFieldConfigurationId is <= 0);
        if (invalidId is not null) return $"Select a valid candidate proof upload for '{invalidId.CertificationName.Trim()}'.";
        var duplicate = configured.GroupBy(row => row.CandidateProofAttachmentFieldConfigurationId!.Value).FirstOrDefault(group => group.Count() > 1);
        if (duplicate is not null)
            return $"Use a different candidate proof upload for every certification. Configuration #{duplicate.Key} is selected more than once.";
        var ids = configured.Select(row => row.CandidateProofAttachmentFieldConfigurationId!.Value).Distinct().ToArray();
        if (ids.Length == 0) return "";
        var configurations = (await db.QueryAsync<CandidateProofConfigurationRow>(@"SELECT cfg.id Id,cfg.client_id ClientId,cfg.module_code ModuleCode,cfg.form_code FormCode,cfg.field_key FieldKey,
cfg.field_label FieldLabel,cfg.allow_multiple AllowMultiple,cfg.minimum_file_count MinimumFileCount,cfg.maximum_file_count MaximumFileCount,
cfg.is_active IsActive,cfg.effective_from_utc EffectiveFromUtc,cfg.effective_until_utc EffectiveUntilUtc,
attributeRow.is_active AttributeIsActive
FROM attachment_field_configurations cfg
JOIN attachment_attributes attributeRow ON attributeRow.id=cfg.attachment_attribute_id
WHERE cfg.id IN @Ids", new { Ids = ids })).ToDictionary(row => row.Id);
        foreach (var certification in configured)
        {
            var id = certification.CandidateProofAttachmentFieldConfigurationId!.Value;
            if (!configurations.TryGetValue(id, out var configuration))
                return $"The candidate proof upload selected for '{certification.CertificationName.Trim()}' no longer exists.";
            if (!configuration.IsActive || !configuration.AttributeIsActive
                || configuration.EffectiveFromUtc.HasValue && configuration.EffectiveFromUtc.Value > DateTime.UtcNow
                || configuration.EffectiveUntilUtc.HasValue && configuration.EffectiveUntilUtc.Value < DateTime.UtcNow)
                return $"The candidate proof upload '{configuration.FieldLabel}' selected for '{certification.CertificationName.Trim()}' is inactive or outside its effective dates.";
            if (configuration.ClientId != 0 && configuration.ClientId != clientId)
                return $"The candidate proof upload selected for '{certification.CertificationName.Trim()}' belongs to another client.";
            if (!configuration.ModuleCode.Equals("RECRUITMENT", StringComparison.OrdinalIgnoreCase)
                || !CandidateUploadFormCodes.Contains(configuration.FormCode))
                return $"Select a Recruitment candidate-facing upload field for '{certification.CertificationName.Trim()}'.";
            var effectiveMaximum = configuration.AllowMultiple ? Math.Max(1, configuration.MaximumFileCount) : 1;
            if (configuration.MinimumFileCount > effectiveMaximum)
                return $"The candidate proof upload '{configuration.FieldLabel}' requires {configuration.MinimumFileCount} files but permits only {effectiveMaximum}. Correct it in Settings > Attachments.";
            if (configuration.ClientId == 0 && await CandidateProofConfigurationIsShadowedAsync(db, configuration, clientId) > 0)
                return $"Select the client-specific '{configuration.FieldLabel}' upload for '{certification.CertificationName.Trim()}'; it overrides this global configuration.";
        }
        return "";
    }

    private static async Task DeleteJobDescriptionChildrenAsync(MySqlConnection db, MySqlTransaction tx, long id)
    {
        foreach (var table in new[] { "recruitment_jd_responsibilities", "recruitment_jd_skill_requirements", "recruitment_jd_qualification_requirements", "recruitment_jd_certification_requirements", "recruitment_jd_language_requirements", "recruitment_jd_benefits" })
            await db.ExecuteAsync($"DELETE FROM `{table}` WHERE JobDescriptionVersionId=@Id", new { Id = id }, tx);
    }

    private static async Task InsertJobDescriptionChildrenAsync(MySqlConnection db, MySqlTransaction tx, long id, SaveRecruitmentJobDescriptionVersion request)
    {
        foreach (var row in request.Responsibilities.Where(x => !string.IsNullOrWhiteSpace(x.ResponsibilityText)).OrderBy(x => x.DisplayOrder))
            await db.ExecuteAsync("INSERT INTO recruitment_jd_responsibilities (JobDescriptionVersionId,ResponsibilityText,DisplayOrder) VALUES (@Id,@Text,@Order)", new { Id = id, Text = row.ResponsibilityText.Trim(), Order = row.DisplayOrder }, tx);
        foreach (var row in request.Skills.Where(x => !string.IsNullOrWhiteSpace(x.SkillName)).OrderBy(x => x.DisplayOrder))
            await db.ExecuteAsync(@"INSERT INTO recruitment_jd_skill_requirements (JobDescriptionVersionId,SkillId,SkillName,IsRequired,MinimumYears,MinimumProficiency,WeightPercent,DisplayOrder)
VALUES (@Id,@SkillId,@Name,@Required,@Years,@Proficiency,@Weight,@Order)", new { Id = id, row.SkillId, Name = row.SkillName.Trim(), Required = row.IsRequired, Years = Math.Max(0, row.MinimumYears), Proficiency = row.MinimumProficiency.Trim(), Weight = Math.Clamp(row.WeightPercent, 0, 100), Order = row.DisplayOrder }, tx);
        foreach (var row in request.Qualifications.Where(x => !string.IsNullOrWhiteSpace(x.QualificationName)).OrderBy(x => x.DisplayOrder))
            await db.ExecuteAsync("INSERT INTO recruitment_jd_qualification_requirements (JobDescriptionVersionId,QualificationName,Specialization,IsMandatory,DisplayOrder) VALUES (@Id,@Name,@Specialization,@Mandatory,@Order)", new { Id = id, Name = row.QualificationName.Trim(), Specialization = (row.Specialization ?? "").Trim(), Mandatory = row.IsMandatory, Order = row.DisplayOrder }, tx);
        foreach (var row in request.Certifications.Where(x => !string.IsNullOrWhiteSpace(x.CertificationName)).OrderBy(x => x.DisplayOrder))
            await db.ExecuteAsync(@"INSERT INTO recruitment_jd_certification_requirements
(JobDescriptionVersionId,CertificationName,IsMandatory,CandidateProofAttachmentFieldConfigurationId,DisplayOrder)
VALUES (@Id,@Name,@Mandatory,@ProofConfigurationId,@Order)", new { Id = id, Name = row.CertificationName.Trim(), Mandatory = row.IsMandatory, ProofConfigurationId = row.CandidateProofAttachmentFieldConfigurationId, Order = row.DisplayOrder }, tx);
        foreach (var row in request.Languages.Where(x => !string.IsNullOrWhiteSpace(x.LanguageName)).OrderBy(x => x.DisplayOrder))
            await db.ExecuteAsync("INSERT INTO recruitment_jd_language_requirements (JobDescriptionVersionId,LanguageName,Proficiency,IsMandatory,DisplayOrder) VALUES (@Id,@Name,@Proficiency,@Mandatory,@Order)", new { Id = id, Name = row.LanguageName.Trim(), Proficiency = row.Proficiency.Trim(), Mandatory = row.IsMandatory, Order = row.DisplayOrder }, tx);
        foreach (var row in request.Benefits.Where(x => !string.IsNullOrWhiteSpace(x.BenefitName)).OrderBy(x => x.DisplayOrder))
            await db.ExecuteAsync("INSERT INTO recruitment_jd_benefits (JobDescriptionVersionId,BenefitName,Description,DisplayOrder) VALUES (@Id,@Name,@Description,@Order)", new { Id = id, Name = row.BenefitName.Trim(), Description = row.Description.Trim(), Order = row.DisplayOrder }, tx);
    }

    private static async Task<RecruitmentJobPosting?> GetJobPostingAsync(MySqlConnection db, long id, int? clientId)
    {
        var posting = await db.QueryFirstOrDefaultAsync<RecruitmentJobPosting>(JobPostingSelect + " WHERE p.Id=@Id AND (@ClientId IS NULL OR p.ClientId=@ClientId)", new { Id = id, ClientId = clientId });
        if (posting is null) return null;
        posting.CandidateProofValidationMessage = await ValidateCandidateProofBindingsAsync(db, posting);
        posting.CandidateProofReady = posting.CandidateProofValidationMessage.Length == 0;
        return posting;
    }

    private static async Task<string> ValidateCandidateProofBindingsAsync(MySqlConnection db, RecruitmentJobPosting posting)
    {
        var requirements = (await db.QueryAsync<CandidateProofRequirementRow>(@"SELECT Id,CertificationName,IsMandatory,CandidateProofAttachmentFieldConfigurationId
FROM recruitment_jd_certification_requirements
WHERE JobDescriptionVersionId=@JobDescriptionVersionId AND CandidateProofAttachmentFieldConfigurationId IS NOT NULL
ORDER BY DisplayOrder,Id", posting)).ToList();
        if (requirements.Count == 0) return "";

        var duplicate = requirements.GroupBy(row => row.CandidateProofAttachmentFieldConfigurationId).FirstOrDefault(group => group.Count() > 1);
        if (duplicate is not null)
            return $"Use a different candidate proof upload for every certification. Configuration #{duplicate.Key} is linked more than once in the approved JD.";

        var configurationIds = requirements.Select(row => row.CandidateProofAttachmentFieldConfigurationId).Distinct().ToArray();
        var configurations = (await db.QueryAsync<CandidateProofConfigurationRow>(@"SELECT cfg.id Id,cfg.client_id ClientId,cfg.module_code ModuleCode,cfg.form_code FormCode,cfg.field_key FieldKey,
cfg.field_label FieldLabel,cfg.allow_multiple AllowMultiple,cfg.minimum_file_count MinimumFileCount,cfg.maximum_file_count MaximumFileCount,
cfg.is_active IsActive,cfg.effective_from_utc EffectiveFromUtc,cfg.effective_until_utc EffectiveUntilUtc,
attributeRow.is_active AttributeIsActive
FROM attachment_field_configurations cfg
JOIN attachment_attributes attributeRow ON attributeRow.id=cfg.attachment_attribute_id
WHERE cfg.id IN @Ids", new { Ids = configurationIds })).ToDictionary(row => row.Id);
        foreach (var requirement in requirements)
        {
            if (!configurations.TryGetValue(requirement.CandidateProofAttachmentFieldConfigurationId, out var configuration))
                return $"Candidate certification proof is not ready: the upload configuration for '{requirement.CertificationName}' no longer exists.";
            if (!configuration.IsActive || !configuration.AttributeIsActive
                || configuration.EffectiveFromUtc.HasValue && configuration.EffectiveFromUtc.Value > DateTime.UtcNow
                || configuration.EffectiveUntilUtc.HasValue && configuration.EffectiveUntilUtc.Value < DateTime.UtcNow)
                return $"Candidate certification proof is not ready: upload field '{configuration.FieldLabel}' for '{requirement.CertificationName}' is inactive or outside its effective dates.";
            if (configuration.ClientId != 0 && configuration.ClientId != posting.ClientId)
                return $"Candidate certification proof is not ready: upload field '{configuration.FieldLabel}' belongs to another client.";
            if (!configuration.ModuleCode.Equals("RECRUITMENT", StringComparison.OrdinalIgnoreCase)
                || !CandidateUploadFormCodes.Contains(configuration.FormCode))
                return $"Candidate certification proof is not ready: '{configuration.FieldLabel}' is not a Recruitment candidate-facing upload field.";
            var effectiveMaximum = configuration.AllowMultiple ? Math.Max(1, configuration.MaximumFileCount) : 1;
            if (configuration.MinimumFileCount > effectiveMaximum)
                return $"Candidate certification proof is not ready: '{configuration.FieldLabel}' requires {configuration.MinimumFileCount} files but permits only {effectiveMaximum}. Correct it in Settings > Attachments.";
            if (configuration.ClientId == 0 && await CandidateProofConfigurationIsShadowedAsync(db, configuration, posting.ClientId) > 0)
                return $"Candidate certification proof is not ready: the client-specific '{configuration.FieldLabel}' upload overrides the global configuration linked to '{requirement.CertificationName}'. Update the JD and published form to use the client configuration.";
        }

        var routes = new List<CandidateProofFormRoute>();
        if (posting.ApplicationFormVersionId is > 0)
            routes.Add(new CandidateProofFormRoute { RouteKey = "APPLICATION", FormVersionId = posting.ApplicationFormVersionId.Value, RouteLabel = "candidate application form", SubmissionRequired = true });
        var assignedPipelineVersionId = await db.ExecuteScalarAsync<long?>(@"SELECT PipelineVersionId
FROM recruitment_position_pipeline_assignments
WHERE PositionId=@PositionId AND IsActive=TRUE AND (JobPostingId=@Id OR JobPostingId IS NULL)
ORDER BY (JobPostingId=@Id) DESC,AssignedAtUtc DESC,Id DESC LIMIT 1", posting);
        if (assignedPipelineVersionId.HasValue)
        {
            routes.AddRange(await db.QueryAsync<CandidateProofFormRoute>(@"SELECT CONCAT('STAGE:',stageRow.Id) RouteKey,externalForm.FormVersionId,
CONCAT('pipeline stage ', stageRow.StageName) RouteLabel,externalForm.SubmissionRequired
FROM recruitment_pipeline_stages stageRow
JOIN recruitment_stage_external_form_configurations externalForm ON externalForm.PipelineStageId=stageRow.Id
JOIN form_versions formVersion ON formVersion.Id=externalForm.FormVersionId AND formVersion.Status IN ('Published','Retired')
JOIN form_definitions formDefinition ON formDefinition.Id=formVersion.FormDefinitionId AND formDefinition.Status='Active'
WHERE stageRow.PipelineVersionId=@PipelineVersionId AND stageRow.IsActive=TRUE AND stageRow.CardScope='Application'
  AND stageRow.StageType IN ('ExternalForm','Documents','PreOnboarding')
  AND formDefinition.ClientId IN (0,@ClientId)", new { PipelineVersionId = assignedPipelineVersionId.Value, ClientId = posting.ClientId }));
        }

        var formVersionIds = routes.Select(row => row.FormVersionId).Distinct().ToArray();
        var bindings = formVersionIds.Length == 0
            ? new List<CandidateProofFormBinding>()
            : (await db.QueryAsync<CandidateProofFormBinding>(@"SELECT fieldRow.FormVersionId,fieldRow.AttachmentFieldConfigurationId ConfigurationId,
MAX(fieldRow.IsRequired) IsRequired,COUNT(*) FieldCount
FROM form_fields fieldRow
JOIN form_field_types fieldType ON fieldType.Id=fieldRow.FieldTypeId AND fieldType.TypeCode='UPLOAD'
WHERE fieldRow.FormVersionId IN @FormVersionIds AND fieldRow.IsActive=TRUE
  AND fieldRow.AttachmentFieldConfigurationId IN @ConfigurationIds
GROUP BY fieldRow.FormVersionId,fieldRow.AttachmentFieldConfigurationId", new { FormVersionIds = formVersionIds, ConfigurationIds = configurationIds })).ToList();
        foreach (var binding in bindings.Where(row => row.FieldCount > 1))
        {
            var configuration = configurations[binding.ConfigurationId];
            return $"Candidate certification proof is not ready: published form version #{binding.FormVersionId} contains '{configuration.FieldLabel}' more than once. Keep exactly one upload field for this configuration.";
        }

        foreach (var requirement in requirements)
        {
            var matching = (from binding in bindings
                            join route in routes on binding.FormVersionId equals route.FormVersionId
                            where binding.ConfigurationId == requirement.CandidateProofAttachmentFieldConfigurationId
                            select new { binding.IsRequired, route.SubmissionRequired, route.RouteLabel, route.RouteKey }).ToList();
            if (matching.Select(row => row.RouteKey).Distinct(StringComparer.OrdinalIgnoreCase).Count() > 1)
            {
                var configuration = configurations[requirement.CandidateProofAttachmentFieldConfigurationId];
                return $"Candidate certification proof is not ready for '{requirement.CertificationName}': '{configuration.FieldLabel}' is requested in more than one candidate step ({string.Join(", ", matching.Select(row => row.RouteLabel).Distinct())}). Keep it in exactly one published application or pipeline-stage form.";
            }
            var covered = requirement.IsMandatory
                ? matching.Any(row => row.IsRequired && row.SubmissionRequired)
                : matching.Any();
            if (!covered)
            {
                var configuration = configurations[requirement.CandidateProofAttachmentFieldConfigurationId];
                var requirementHint = requirement.IsMandatory ? " as a required field (and require stage submission)" : "";
                return $"Candidate certification proof is not ready for '{requirement.CertificationName}'. Add exactly one active Secure upload field using '{configuration.FieldLabel}'{requirementHint} to the selected published application form or to a published candidate form in an External Form, Documents, or Pre-Onboarding pipeline stage.";
            }
        }
        return "";
    }

    private static Task<int> CandidateProofConfigurationIsShadowedAsync(MySqlConnection db, CandidateProofConfigurationRow configuration, int clientId) =>
        db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM attachment_field_configurations cfg
WHERE cfg.client_id=@ClientId AND cfg.module_code=@ModuleCode AND cfg.form_code=@FormCode AND cfg.field_key=@FieldKey
  AND cfg.is_active=TRUE AND (cfg.effective_from_utc IS NULL OR cfg.effective_from_utc<=UTC_TIMESTAMP(6))
  AND (cfg.effective_until_utc IS NULL OR cfg.effective_until_utc>=UTC_TIMESTAMP(6))", new { ClientId = clientId, configuration.ModuleCode, configuration.FormCode, configuration.FieldKey });

    private static async Task<RecruitmentApplicationStageInstance?> CurrentStageAsync(MySqlConnection db, long applicationId, int? clientId) =>
        await db.QueryFirstOrDefaultAsync<RecruitmentApplicationStageInstance>(@"SELECT s.Id,s.ApplicationPipelineInstanceId,s.ApplicationId,s.PipelineStageId,
d.StageCode,d.StageName,d.AllowPause,d.PauseBehavior,s.Status,s.OutcomeCode,s.EnteredAtUtc,
CASE WHEN s.DueAtUtc IS NULL THEN NULL ELSE TIMESTAMPADD(SECOND,CASE WHEN d.PauseBehavior='NoShift' THEN 0 ELSE COALESCE((SELECT SUM(TIMESTAMPDIFF(SECOND,pp.PausedAtUtc,UTC_TIMESTAMP())) FROM recruitment_stage_pause_periods pp WHERE pp.StageInstanceId=s.Id AND pp.ResumedAtUtc IS NULL),0) END,s.DueAtUtc) END DueAtUtc,s.ExitedAtUtc,
GREATEST(0,TIMESTAMPDIFF(SECOND,s.EnteredAtUtc,UTC_TIMESTAMP())-s.PausedDurationSeconds-COALESCE((SELECT SUM(TIMESTAMPDIFF(SECOND,pp.PausedAtUtc,UTC_TIMESTAMP())) FROM recruitment_stage_pause_periods pp WHERE pp.StageInstanceId=s.Id AND pp.ResumedAtUtc IS NULL),0)) ActiveDurationSeconds,
s.PausedDurationSeconds+COALESCE((SELECT SUM(TIMESTAMPDIFF(SECOND,pp.PausedAtUtc,UTC_TIMESTAMP())) FROM recruitment_stage_pause_periods pp WHERE pp.StageInstanceId=s.Id AND pp.ResumedAtUtc IS NULL),0) PausedDurationSeconds,
CASE WHEN s.DueAtUtc IS NOT NULL AND TIMESTAMPADD(SECOND,CASE WHEN d.PauseBehavior='NoShift' THEN 0 ELSE COALESCE((SELECT SUM(TIMESTAMPDIFF(SECOND,pp.PausedAtUtc,UTC_TIMESTAMP())) FROM recruitment_stage_pause_periods pp WHERE pp.StageInstanceId=s.Id AND pp.ResumedAtUtc IS NULL),0) END,s.DueAtUtc)<UTC_TIMESTAMP() THEN TRUE ELSE FALSE END IsSlaBreached
FROM recruitment_application_stage_instances s JOIN recruitment_pipeline_stages d ON d.Id=s.PipelineStageId
JOIN recruitment_candidate_applications a ON a.Id=s.ApplicationId
JOIN recruitment_application_pipeline_instances p ON p.Id=s.ApplicationPipelineInstanceId AND p.CurrentStageInstanceId=s.Id
WHERE s.ApplicationId=@ApplicationId AND s.Status IN ('Active','Paused') AND (@ClientId IS NULL OR a.ClientId=@ClientId)", new { ApplicationId = applicationId, ClientId = clientId });

    private static async Task<int> ResolveWorkflowRequestorAsync(MySqlConnection db, long applicationId, int fallbackUserId) =>
        await db.ExecuteScalarAsync<int?>(@"SELECT COALESCE(requesterUser.Id,applicationRecruiter.Id,positionRecruiter.Id,fallbackUser.Id)
FROM recruitment_candidate_applications applicationRow
JOIN recruitment_open_positions positionRow ON positionRow.Id=applicationRow.PositionId
LEFT JOIN recruitment_requisitions requisition ON requisition.Id=positionRow.RequisitionId
LEFT JOIN authusers requesterUser ON requesterUser.Id=requisition.RequestedByUserId AND requesterUser.IsActive=TRUE
LEFT JOIN authusers applicationRecruiter ON applicationRecruiter.Id=applicationRow.RecruiterUserId AND applicationRecruiter.IsActive=TRUE
LEFT JOIN authusers positionRecruiter ON positionRecruiter.Id=positionRow.RecruiterUserId AND positionRecruiter.IsActive=TRUE
LEFT JOIN authusers fallbackUser ON fallbackUser.Id=@FallbackUserId AND fallbackUser.IsActive=TRUE
WHERE applicationRow.Id=@ApplicationId LIMIT 1", new { ApplicationId = applicationId, FallbackUserId = fallbackUserId }) ?? 0;

    private static Task AddStageEventAsync(MySqlConnection db, MySqlTransaction tx, long stageInstanceId, string type, string title, string details, int? actorUserId) =>
        db.ExecuteAsync("INSERT INTO recruitment_stage_events (StageInstanceId,EventType,EventTitle,EventDetails,ActorUserId) VALUES (@Id,@Type,@Title,@Details,@Actor)", new { Id = stageInstanceId, Type = type, Title = title, Details = details ?? "", Actor = actorUserId }, tx);

    private static string NormalizeWorkflowDecision(string value) => (value ?? "").Trim().ToUpperInvariant() switch
    {
        "APPROVED" => "Approved",
        "REJECTED" => "Rejected",
        "SENT BACK" or "SENT_BACK" or "SENTBACK" => "Sent Back",
        _ => ""
    };

    private static string NormalizeTriggerEvent(string value) => (value ?? "").Trim().ToUpperInvariant() switch
    {
        "ONENTRY" => "OnEntry",
        "ONEXIT" => "OnExit",
        "ONSLAWARNING" => "OnSlaWarning",
        "ONSLABREACH" => "OnSlaBreach",
        "ONAPPROVAL" => "OnApproval",
        "ONSUBMISSION" => "OnSubmission",
        "ONPROFILEBATCHFORWARD" => "OnProfileBatchForward",
        "ONINTERVIEWSCHEDULED" => "OnInterviewScheduled",
        "ONINTERVIEWRESCHEDULED" => "OnInterviewRescheduled",
        _ => (value ?? "").Trim()
    };

    private static string NormalizeBudgetBasis(string value) => (value ?? "").Trim().ToUpperInvariant() switch
    {
        "APPROVEDMAXIMUM" => "ApprovedMaximum",
        "APPROVEDTOTAL" => "ApprovedTotal",
        "SALARYRANGEMAXIMUM" => "SalaryRangeMaximum",
        _ => (value ?? "").Trim()
    };

    private static async Task EnsureColumnAsync(MySqlConnection db, string table, string column, string definition)
    {
        var tableExists = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name=@Table", new { Table = table });
        if (tableExists == 0) return;
        var exists = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name=@Table AND LOWER(column_name)=LOWER(@Column)", new { Table = table, Column = column });
        if (exists == 0) await db.ExecuteAsync($"ALTER TABLE `{table}` ADD COLUMN `{column}` {definition}");
    }

    private static async Task EnsureIndexAsync(MySqlConnection db, string table, string index, string definition)
    {
        var tableExists = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name=@Table", new { Table = table });
        if (tableExists == 0) return;
        var exists = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name=@Table AND index_name=@Index", new { Table = table, Index = index });
        if (exists == 0) await db.ExecuteAsync($"ALTER TABLE `{table}` ADD {definition}");
    }

    private static Task<bool> ColumnExistsAsync(MySqlConnection db, string table, string column) =>
        db.ExecuteScalarAsync<bool>(@"SELECT COUNT(*)>0 FROM information_schema.columns
WHERE table_schema=DATABASE() AND table_name=@Table AND LOWER(column_name)=LOWER(@Column)", new { Table = table, Column = column });

    private static async Task BackfillStageCardScopesAsync(MySqlConnection db)
    {
        var rows = (await db.QueryAsync<StageScopeBackfillRow>(@"SELECT stageRow.Id,stageRow.PipelineVersionId,
COALESCE(versionRow.ScopeType,'Application') ScopeType,stageRow.StageCode,stageRow.StageName,stageRow.CardScope,
stageRow.DisplayOrder,stageRow.IsActive
FROM recruitment_pipeline_stages stageRow
JOIN recruitment_pipeline_versions versionRow ON versionRow.Id=stageRow.PipelineVersionId
ORDER BY stageRow.PipelineVersionId,stageRow.DisplayOrder,stageRow.Id")).ToList();

        await using var transaction = await db.BeginTransactionAsync();
        foreach (var version in rows.GroupBy(row => row.PipelineVersionId))
        {
            var ordered = version.OrderBy(row => row.DisplayOrder).ThenBy(row => row.Id).ToList();
            var scopeType = ordered.FirstOrDefault()?.ScopeType ?? "Application";
            var currentScopesAreValid = scopeType.Equals("Position", StringComparison.OrdinalIgnoreCase)
                ? ordered.All(row => row.CardScope.Equals("Position", StringComparison.OrdinalIgnoreCase))
                : scopeType.Equals("Application", StringComparison.OrdinalIgnoreCase)
                    ? ordered.All(row => row.CardScope.Equals("Application", StringComparison.OrdinalIgnoreCase))
                    : HybridStageScopesAreValid(ordered);
            if (currentScopesAreValid) continue;
            var positionBoundary = -1;
            if (scopeType.Equals("Hybrid", StringComparison.OrdinalIgnoreCase) && ordered.Count > 0)
            {
                positionBoundary = ordered.FindIndex(row =>
                    (row.StageCode ?? "").Contains("WORK_ORDER_INTAKE", StringComparison.OrdinalIgnoreCase)
                    || (row.StageName ?? "").Contains("Work Order Intake", StringComparison.OrdinalIgnoreCase));
                if (positionBoundary < 0)
                {
                    positionBoundary = ordered.FindIndex(row => row.IsActive);
                    if (positionBoundary < 0) positionBoundary = 0;
                }
            }

            for (var index = 0; index < ordered.Count; index++)
            {
                var cardScope = scopeType.Equals("Position", StringComparison.OrdinalIgnoreCase)
                    ? "Position"
                    : scopeType.Equals("Hybrid", StringComparison.OrdinalIgnoreCase) && index <= positionBoundary
                        ? "Position"
                        : "Application";
                await db.ExecuteAsync("UPDATE recruitment_pipeline_stages SET CardScope=@CardScope WHERE Id=@Id",
                    new { ordered[index].Id, CardScope = cardScope }, transaction);
            }
        }
        await transaction.CommitAsync();
    }

    private static bool HybridStageScopesAreValid(IReadOnlyList<StageScopeBackfillRow> stages)
    {
        var active = stages.Where(row => row.IsActive).ToList();
        if (!active.Any(row => row.CardScope.Equals("Position", StringComparison.OrdinalIgnoreCase))
            || !active.Any(row => row.CardScope.Equals("Application", StringComparison.OrdinalIgnoreCase))) return false;
        var firstApplication = active.FindIndex(row => row.CardScope.Equals("Application", StringComparison.OrdinalIgnoreCase));
        return active.Take(firstApplication).All(row => row.CardScope.Equals("Position", StringComparison.OrdinalIgnoreCase))
            && active.Skip(firstApplication).All(row => row.CardScope.Equals("Application", StringComparison.OrdinalIgnoreCase));
    }

    private static async Task DropColumnIfExistsAsync(MySqlConnection db, string table, string column)
    {
        var exists = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name=@Table AND LOWER(column_name)=LOWER(@Column)", new { Table = table, Column = column });
        if (exists > 0) await db.ExecuteAsync($"ALTER TABLE `{table}` DROP COLUMN `{column}`");
    }

    private const string JobPostingSelect = @"SELECT p.*,o.PositionCode,o.PositionTitle,o.JobLocation,COALESCE(c.Name,'') ClientName,
(SELECT COUNT(*) FROM recruitment_candidate_applications candidateApplication
 WHERE candidateApplication.PositionId=p.PositionId AND candidateApplication.ApplicationType='Application') ApplicationCount,
'' PublicPortalBaseUrl,
TRUE CandidatePortalReady
FROM recruitment_job_postings p
JOIN recruitment_open_positions o ON o.Id=p.PositionId
LEFT JOIN clients c ON c.Id=p.ClientId";

    private sealed class JobDescriptionApprovalContext { public string ClientName { get; set; } = ""; public string RfrNumber { get; set; } = ""; public string PositionTitle { get; set; } = ""; public string Department { get; set; } = ""; public string BusinessUnit { get; set; } = ""; public string EmploymentType { get; set; } = ""; public string HiringType { get; set; } = ""; public int NumberOfOpenings { get; set; } public string JobLocation { get; set; } = ""; public string WorkMode { get; set; } = ""; public string ExperienceRange { get; set; } = ""; public string Qualification { get; set; } = ""; public string SourceType { get; set; } = ""; public string SourceReference { get; set; } = ""; public string SourceDocumentName { get; set; } = ""; public long? PositionId { get; set; } public string PositionCode { get; set; } = ""; }
    private sealed class ApprovedJobLaunchRow { public long PositionId { get; set; } public int ClientId { get; set; } public string Title { get; set; } = ""; }
    private sealed class JobDescriptionApprovalAttachment { public Guid PublicId { get; set; } public string AttachmentType { get; set; } = ""; public string FieldLabel { get; set; } = ""; public string FileName { get; set; } = ""; public long FileSizeBytes { get; set; } public int VersionNumber { get; set; } public string VerificationStatus { get; set; } = ""; public DateTime UploadedAtUtc { get; set; } }
    private sealed class CandidateProofConfigurationRow { public long Id { get; set; } public int ClientId { get; set; } public string ModuleCode { get; set; } = ""; public string FormCode { get; set; } = ""; public string FieldKey { get; set; } = ""; public string FieldLabel { get; set; } = ""; public bool AllowMultiple { get; set; } public int MinimumFileCount { get; set; } public int MaximumFileCount { get; set; } public bool IsActive { get; set; } public bool AttributeIsActive { get; set; } public DateTime? EffectiveFromUtc { get; set; } public DateTime? EffectiveUntilUtc { get; set; } }
    private sealed class CandidateProofRequirementRow { public long Id { get; set; } public string CertificationName { get; set; } = ""; public bool IsMandatory { get; set; } public long CandidateProofAttachmentFieldConfigurationId { get; set; } }
    private sealed class CandidateProofFormRoute { public string RouteKey { get; set; } = ""; public long FormVersionId { get; set; } public string RouteLabel { get; set; } = ""; public bool SubmissionRequired { get; set; } }
    private sealed class CandidateProofFormBinding { public long FormVersionId { get; set; } public long ConfigurationId { get; set; } public bool IsRequired { get; set; } public int FieldCount { get; set; } }
    private sealed class PostingSourceRow { public int ClientId { get; set; } public long RequisitionId { get; set; } public string PositionTitle { get; set; } = ""; public string JobLocation { get; set; } = ""; public string JobDescriptionStatus { get; set; } = ""; public long JobDescriptionRequisitionId { get; set; } }
    private sealed class AssignmentSourceRow { public int ClientId { get; set; } public string Status { get; set; } = ""; public string ScopeType { get; set; } = ""; public int PipelineClientId { get; set; } }
    private sealed class ApplicationSourceRow { public long Id { get; set; } public long PositionId { get; set; } public int ClientId { get; set; } public long? JobPostingId { get; set; } }
    private sealed class PositionBoardRow { public long PositionId { get; set; } public string PositionCode { get; set; } = ""; public string PositionTitle { get; set; } = ""; public int ClientId { get; set; } public int? WorkLocationId { get; set; } public string WorkLocationName { get; set; } = ""; }
    private sealed class StageScopeBackfillRow { public long Id { get; set; } public long PipelineVersionId { get; set; } public string ScopeType { get; set; } = "Application"; public string StageCode { get; set; } = ""; public string StageName { get; set; } = ""; public string CardScope { get; set; } = "Application"; public int DisplayOrder { get; set; } public bool IsActive { get; set; } }
    private sealed class WorkspaceDemandRow : RecruitmentPipelineDemandCard { public long? AssignedPipelineVersionId { get; set; } }
    private sealed class WorkspaceAssignmentRow { public long PositionId { get; set; } public int ClientId { get; set; } public long PipelineVersionId { get; set; } }
    private sealed class WorkspacePublishedPipelineRow { public int ClientId { get; set; } public long PipelineVersionId { get; set; } }
    private sealed class WorkspaceBoardCardRow : RecruitmentPipelineBoardCard { public long PipelineVersionId { get; set; } public long StageId { get; set; } }
    private sealed class BoardCardRow : RecruitmentPipelineBoardCard { public long StageId { get; set; } public RecruitmentPipelineBoardCard Card => this; }
    private sealed class TransitionContextRow { public int ClientId { get; set; } public long PipelineInstanceId { get; set; } public long CurrentStageInstanceId { get; set; } public long CurrentStageId { get; set; } public long TransitionId { get; set; } public long ToStageId { get; set; } public string OutcomeCode { get; set; } = ""; public string TargetStageType { get; set; } = ""; public bool RequiresReason { get; set; } public long? ApprovalWorkflowId { get; set; } }
    private sealed class AtsAutomationRow { public int ClientId { get; set; } public long PipelineStageId { get; set; } public decimal MinimumAdvanceScore { get; set; } public decimal MaximumRejectScore { get; set; } public bool AutoAdvance { get; set; } public bool AutoReject { get; set; } public bool RequireHumanConfirmation { get; set; } public bool JobAutoRunAts { get; set; } public string AdvanceOutcomeCode { get; set; } = ""; public string RejectOutcomeCode { get; set; } = ""; public decimal? CurrentScore { get; set; } public string CurrentScoreStatus { get; set; } = ""; public bool CurrentScoreOverridden { get; set; } }
    private sealed class AtsTransitionCandidate { public long Id { get; set; } public string OutcomeCode { get; set; } = ""; public string TargetStageName { get; set; } = ""; public string TargetStageType { get; set; } = ""; }
    private sealed class DecisionTransitionRow { public long Id { get; set; } public string OutcomeCode { get; set; } = ""; public int DisplayOrder { get; set; } public string FromStageType { get; set; } = ""; public string ToStageType { get; set; } = ""; public string ToStageName { get; set; } = ""; }
    private sealed class AutomaticAtsTransitionRow { public int ClientId { get; set; } public long CurrentStageInstanceId { get; set; } public string CurrentStageType { get; set; } = ""; public string ParsingStatus { get; set; } = ""; public long? TransitionId { get; set; } }
    private class TransitionRequestRow { public long Id { get; set; } public long ApplicationId { get; set; } public long StageInstanceId { get; set; } public long TransitionId { get; set; } public string Reason { get; set; } = ""; public string Status { get; set; } = ""; public long? WorkflowInstanceId { get; set; } public DateTime? AppliedAtUtc { get; set; } public int ClientId { get; set; } }
    private sealed class ApplyTransitionRow : TransitionRequestRow { public long FromStageId { get; set; } public long ToStageId { get; set; } public string OutcomeCode { get; set; } = ""; public string FromStageName { get; set; } = ""; public string FromStageType { get; set; } = ""; public string ToStageName { get; set; } = ""; public int SlaDurationMinutes { get; set; } public bool IsTerminal { get; set; } public string ToStageType { get; set; } = ""; }
    private sealed class StageLockRow { public long Id { get; set; } public long ApplicationPipelineInstanceId { get; set; } public long ApplicationId { get; set; } public long PipelineStageId { get; set; } public string Status { get; set; } = ""; public DateTime EnteredAtUtc { get; set; } public long PausedDurationSeconds { get; set; } public string PauseBehavior { get; set; } = "ShiftStageAndOverall"; public long CurrentStageInstanceId { get; set; } public long PipelineInstanceId { get; set; } }
    private sealed class PauseRow { public long Id { get; set; } public long DurationSeconds { get; set; } }
    private sealed class WorkflowBindingRow { public long Id { get; set; } public string ResourceType { get; set; } = ""; }
}
