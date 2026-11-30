using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class RecruitmentPipelineRepository
{
    // Called only after the candidate import's final review. Pipeline activation is
    // configuration metadata; this method never publishes a job or enters a stage.
    public async Task<RecruitmentAssistantPipelineResult> EnsureAssistantPipelineAsync(
        int clientId, RecruitmentAssistantPipelineChoice choice, AuthUser user)
    {
        RequireAssistantPipelineScope(clientId, user);
        choice ??= new();
        var mode = AssistantPipelineMode(choice.Mode);
        if (mode == "Skip") return AssistantPipelineWarning("Hiring journey setup was skipped; the imported candidates are retained.");
        if (mode is null) return AssistantPipelineWarning("Choose an existing, standard or copied hiring journey, or skip this optional setup.");
        if (mode != "Existing" && !RecruitmentPermissions.CanConfigure(user))
            return AssistantPipelineWarning("Your access permits the import but not pipeline configuration. An authorized user can finish the hiring journey setup.");
        if ((choice.Name?.Trim().Length ?? 0) > 180)
            return AssistantPipelineWarning("Use a hiring journey name of at most 180 characters. The imported candidates are retained.");
        if (mode == "Copy" && (choice.SourcePipelineId is not > 0 || choice.SourceVersionId is not > 0))
            return AssistantPipelineWarning("Select the exact pipeline and version to copy. The imported candidates are retained.");

        await using var db = Db(); await db.OpenAsync();
        if (mode == "Existing")
        {
            var versions = (await db.QueryAsync<AssistantPipelineRow>(@"SELECT definition.Id PipelineId,versionRow.Id VersionId,
definition.PipelineName Name,definition.IsActive,definition.CurrentPublishedVersionId,versionRow.Status,versionRow.ScopeType
FROM recruitment_pipeline_definitions definition JOIN recruitment_pipeline_versions versionRow ON versionRow.PipelineDefinitionId=definition.Id
WHERE definition.ClientId=@ClientId AND definition.IsActive=TRUE AND definition.CurrentPublishedVersionId=versionRow.Id
AND versionRow.Status='Published' AND versionRow.ScopeType IN ('Application','Hybrid')
AND (@VersionId IS NULL OR versionRow.Id=@VersionId) ORDER BY definition.Id LIMIT 2",
                new { ClientId = clientId, VersionId = choice.PipelineVersionId is > 0 ? choice.PipelineVersionId : null })).ToList();
            return versions.Count == 1 ? AssistantPipelineResult(versions[0])
                : AssistantPipelineWarning("Select one published hiring journey belonging to this client. The imported candidates are retained.");
        }

        // Serialize assistant retries only. Native configuration APIs keep their own
        // transactions, and the marker never matches an unrelated user-created pipeline.
        var lockName = $"recruitment_offer_setup_pipeline_{clientId}";
        if (await db.ExecuteScalarAsync<int>("SELECT GET_LOCK(@Key,10)", new { Key = lockName }) != 1)
            return AssistantPipelineWarning("Hiring journey setup is already in progress. Retry to reuse its saved configuration.");
        try
        {
            var marker = AssistantPipelineMarker(clientId, choice);
            var reused = await ReadAssistantPipelineAsync(db, clientId, marker);
            if (reused is not null) return AssistantPipelineResult(reused);
            var clientName = await db.ExecuteScalarAsync<string?>("SELECT Name FROM clients WHERE Id=@Id AND IsActive=TRUE", new { Id = clientId });
            if (clientName is null) return AssistantPipelineWarning("The selected client is unavailable for hiring journey setup.");
            var name = string.IsNullOrWhiteSpace(choice.Name) ? AssistantPipelineName(clientName) : choice.Name.Trim();
            if (mode == "Standard")
            {
                var saved = await SavePipelineConfigurationAsync(new()
                {
                    Definition = new() { ClientId = clientId, PipelineCode = AssistantPipelineCode(marker), PipelineName = name, Description = marker },
                    Configuration = BuildAssistantStandardPipeline()
                }, user);
                if (saved.Row is null) return AssistantPipelineWarning(saved.Error);
                return new() { PipelineId = saved.Row.Definition.Id, VersionId = saved.Row.Version.Id, Name = saved.Row.Definition.PipelineName };
            }

            // The native clone checks access to both clients and strips foreign
            // bindings. Missing bindings stay visible in the draft instead of being invented.
            var source = await GetPipelineVersionAsync(choice.SourceVersionId!.Value, user);
            if (source is null || source.PipelineDefinitionId != choice.SourcePipelineId || source.ScopeType is not ("Application" or "Hybrid"))
                return AssistantPipelineWarning("Choose an accessible candidate or combined hiring journey to copy.");
            var copied = await CreateSimilarPipelineAsync(choice.SourcePipelineId!.Value, new()
            {
                SourceVersionId = choice.SourceVersionId.Value, TargetClientId = clientId,
                PipelineCode = AssistantPipelineCode(marker), PipelineName = name, Description = marker
            }, user);
            if (copied.Row is null) return AssistantPipelineWarning(copied.Error);
            var result = new RecruitmentAssistantPipelineResult { PipelineId = copied.Row.Definition.Id, Name = copied.Row.Definition.PipelineName };
            result.Warnings.AddRange(copied.Row.Warnings);
            if (result.Warnings.Count > 0)
            {
                result.Warnings.Add("The copied hiring journey is saved as a draft. Review its client mappings before activating it.");
                return result;
            }
            var activated = await PublishPipelineVersionAsync(copied.Row.Version.Id, user);
            if (activated.Row is not null) result.VersionId = activated.Row.Id;
            else result.Warnings.Add($"The copied hiring journey is saved as a draft. {activated.Error}");
            return result;
        }
        finally { await db.ExecuteScalarAsync<int>("SELECT RELEASE_LOCK(@Key)", new { Key = lockName }); }
    }

    internal static void RequireAssistantPipelineScope(int clientId, AuthUser user)
    {
        if (clientId <= 0 || user.Id <= 0 || !user.IsActive || user.MustChangePassword
            || !RecruitmentPermissions.Has(user, "recruitment.offer.manage", "recruitment.offer.issue", "recruitment.candidate.manage", "recruitment.configuration.manage")
            || !SelectedClientAccess.Allows(user, clientId) || user.ClientId.HasValue && user.ClientId != clientId)
            throw new UnauthorizedAccessException();
    }

    internal static string? AssistantPipelineMode(string? mode) => mode?.Trim().ToUpperInvariant() switch
    { "EXISTING" => "Existing", "STANDARD" => "Standard", "COPY" => "Copy", "SKIP" or null or "" => "Skip", _ => null };

    internal static string AssistantPipelineMarker(int clientId, RecruitmentAssistantPipelineChoice choice)
        => $"[OFFER_SETUP_PIPELINE:{clientId}:{AssistantPipelineMode(choice.Mode)}:{(AssistantPipelineMode(choice.Mode) == "Copy" ? choice.SourcePipelineId : null)}:{(AssistantPipelineMode(choice.Mode) == "Copy" ? choice.SourceVersionId : null)}]";

    internal static string AssistantPipelineCode(string marker)
        => "OFFER_SETUP_" + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(marker)))[..24];

    internal static string AssistantPipelineName(string clientName)
    {
        var name = Regex.Replace(clientName.Trim(), @"\s+", " ");
        const string suffix = " Hiring Journey";
        return name[..Math.Min(name.Length, 180 - suffix.Length)] + suffix;
    }

    private static RecruitmentAssistantPipelineResult AssistantPipelineWarning(string warning) => new() { Warnings = [warning] };
    private static RecruitmentAssistantPipelineResult AssistantPipelineResult(AssistantPipelineRow row)
        => row.IsActive && row.Status == "Published" && row.CurrentPublishedVersionId == row.VersionId && row.ScopeType is "Application" or "Hybrid"
            ? new() { PipelineId = row.PipelineId, VersionId = row.VersionId, Name = row.Name }
            : new() { PipelineId = row.PipelineId, Name = row.Name, Warnings = ["This hiring journey already exists. Review and activate its saved draft before assigning candidates."] };

    private static Task<AssistantPipelineRow?> ReadAssistantPipelineAsync(MySqlConnection db, int clientId, string marker)
        => db.QuerySingleOrDefaultAsync<AssistantPipelineRow>(@"SELECT definition.Id PipelineId,versionRow.Id VersionId,
definition.PipelineName Name,definition.IsActive,definition.CurrentPublishedVersionId,versionRow.Status,versionRow.ScopeType
FROM recruitment_pipeline_definitions definition LEFT JOIN recruitment_pipeline_versions versionRow
 ON versionRow.Id=COALESCE(definition.CurrentPublishedVersionId,(SELECT latest.Id FROM recruitment_pipeline_versions latest
 WHERE latest.PipelineDefinitionId=definition.Id ORDER BY latest.VersionNumber DESC,latest.Id DESC LIMIT 1))
WHERE definition.ClientId=@ClientId AND LOCATE(@Marker,definition.Description)>0 ORDER BY definition.Id LIMIT 1",
            new { ClientId = clientId, Marker = marker });

    internal static SaveRecruitmentPipelineVersion BuildAssistantStandardPipeline()
    {
        (string Name, string Type, string Scope, int Hours)[] specs =
        [
            ("Work Order Intake", "Screening", "Position", 24),
            ("Hiring Request and Approval", "Approval", "Position", 48),
            ("JD and Publishing", "Screening", "Position", 48),
            ("Resume Screening", "ATS", "Application", 24),
            ("Stakeholder Review", "Screening", "Application", 48),
            ("Interview Coordination", "Interview", "Application", 48),
            ("Decision and Offer", "Offer", "Application", 48),
            ("Joining Readiness", "Joining", "Application", 48),
            ("Hired", "Completed", "Application", 0),
            ("Not Selected", "Rejected", "Application", 0)
        ];
        var stages = specs.Select((spec, index) => new RecruitmentPipelineStage
        {
            Id = -index - 1, StageCode = Regex.Replace(spec.Name.ToUpperInvariant(), "[^A-Z0-9]+", "_").Trim('_'),
            StageName = spec.Name, StageType = spec.Type, CardScope = spec.Scope, StageNumber = index + 1, DisplayOrder = index + 1,
            SlaDurationMinutes = spec.Hours * 60, SlaWarningMinutes = spec.Hours > 4 ? 240 : spec.Hours > 0 ? 60 : 0,
            IsInitial = index == 0, IsTerminal = spec.Type is "Completed" or "Rejected", CalendarEnabled = spec.Type == "Interview",
            AtsConfiguration = spec.Type == "ATS" ? new() { MaximumRejectScore = 30, AutoScoreOnEntry = false } : null,
            InterviewConfiguration = spec.Type == "Interview" ? new() { RoundNumber = index + 1 } : null,
            OfferConfiguration = spec.Type == "Offer" ? new()
            {
                RequireApprovalWhenVarianceExceeded = false, NegotiationSlaExtensionEnabled = true,
                NegotiationThresholdPercent = 30, NegotiationSlaExtensionMinutes = 5 * 1440,
                NegotiationSlaStageCodes = "HR_DIVISION_APPROVAL,OFFER_ISSUANCE,JOINING_DATE"
            } : null
        }).ToList();
        var transitions = new List<RecruitmentPipelineTransition>();
        void Route(RecruitmentPipelineStage from, RecruitmentPipelineStage to, string outcome, string label, bool reason = false)
            => transitions.Add(new() { FromStageId = from.Id, ToStageId = to.Id, FromStageCode = from.StageCode, ToStageCode = to.StageCode,
                OutcomeCode = outcome, ActionLabel = label, RequiresReason = reason, DisplayOrder = transitions.Count + 1 });
        for (var index = 0; index < 8; index++) Route(stages[index], stages[index + 1], "TO_" + stages[index + 1].StageCode, "Move to " + stages[index + 1].StageName);
        foreach (var stage in stages.Where(stage => stage.CardScope == "Application" && !stage.IsTerminal)) Route(stage, stages[9], "REJECT", "Reject candidate", true);
        Route(stages[9], stages[3], "RETURN_TO_INTAKE", "Return to candidate intake", true);
        return new() { PipelineDefinitionId = 1, ScopeType = "Hybrid", Stages = stages, Transitions = transitions };
    }

    internal static string AssistantStandardPipelineValidation() => ValidatePipelineDraft(BuildAssistantStandardPipeline());

    private sealed class AssistantPipelineRow
    {
        public long PipelineId { get; set; }
        public long? VersionId { get; set; }
        public string Name { get; set; } = "";
        public bool IsActive { get; set; }
        public long? CurrentPublishedVersionId { get; set; }
        public string Status { get; set; } = "";
        public string ScopeType { get; set; } = "";
    }
}
