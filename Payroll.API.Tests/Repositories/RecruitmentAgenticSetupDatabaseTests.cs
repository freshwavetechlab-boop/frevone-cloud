using Dapper;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Repositories;

public sealed class RecruitmentAgenticSetupDatabaseTests
{
    private sealed class LocalSetupFactAttribute : FactAttribute
    {
        public LocalSetupFactAttribute()
        {
            if (Environment.GetEnvironmentVariable("FREVO_AGENTIC_SETUP_TEST_DB") is null)
                Skip = "Explicit disposable localhost agentic setup database required.";
        }
    }

    [LocalSetupFact]
    public async Task Standard_setup_activates_ten_stage_metadata_and_concurrent_retries_reuse_it_without_publishing_jobs()
    {
        await using var f = await Fixture.CreateAsync();
        var choice = new RecruitmentAssistantPipelineChoice { Mode = "Standard", Name = "Synthetic target hiring" };
        var results = await Task.WhenAll(
            f.Pipelines.EnsureAssistantPipelineAsync(30, choice, f.Admin),
            f.Pipelines.EnsureAssistantPipelineAsync(30, choice, f.Admin));
        Assert.All(results, result => { Assert.Empty(result.Warnings); Assert.True(result.VersionId > 0); });
        Assert.Equal(results[0].VersionId, results[1].VersionId);
        Assert.Equal(results[0].PipelineId, results[1].PipelineId);
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_pipeline_definitions WHERE ClientId=30"));
        var version = (await f.Pipelines.GetPipelineVersionAsync(results[0].VersionId!.Value, f.Admin))!;
        Assert.Equal("Published", version.Status);
        Assert.Equal("Hybrid", version.ScopeType);
        Assert.Equal(10, version.Stages.Count);
        Assert.Equal(3, version.Stages.Count(stage => stage.CardScope == "Position"));
        Assert.Equal(7, version.Stages.Count(stage => stage.CardScope == "Application"));
        Assert.All(version.Stages, stage => Assert.Empty(stage.Actions));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_job_postings"));

        // A recruiter may rename/configure the saved journey later. A confirmed retry reuses it unchanged.
        await f.Db.ExecuteAsync("UPDATE recruitment_pipeline_definitions SET PipelineName='Manually reviewed journey' WHERE Id=@Id", new { Id = results[0].PipelineId });
        var retry = await f.Pipelines.EnsureAssistantPipelineAsync(30, choice, f.Admin);
        Assert.Equal(results[0].VersionId, retry.VersionId);
        Assert.Equal("Manually reviewed journey", retry.Name);
        var existing = await f.Pipelines.EnsureAssistantPipelineAsync(30, new() { Mode = "Existing", PipelineVersionId = retry.VersionId }, f.Admin);
        Assert.Equal(retry.VersionId, existing.VersionId);
    }

    [LocalSetupFact]
    public async Task Clean_copy_reuses_native_cloning_and_activates_only_target_client_configuration()
    {
        await using var f = await Fixture.CreateAsync();
        var source = await f.Pipelines.EnsureAssistantPipelineAsync(20, new() { Mode = "Standard", Name = "Source standard" }, f.Admin);
        Assert.True(source.VersionId > 0);
        var copy = new RecruitmentAssistantPipelineChoice
        { Mode = "Copy", SourcePipelineId = source.PipelineId, SourceVersionId = source.VersionId, Name = "Copied target standard" };
        var target = await f.Pipelines.EnsureAssistantPipelineAsync(30, copy, f.Admin);
        Assert.Empty(target.Warnings);
        Assert.True(target.VersionId > 0);
        Assert.NotEqual(source.VersionId, target.VersionId);
        var sourceVersion = (await f.Pipelines.GetPipelineVersionAsync(source.VersionId!.Value, f.Admin))!;
        var targetVersion = (await f.Pipelines.GetPipelineVersionAsync(target.VersionId!.Value, f.Admin))!;
        Assert.Equal(sourceVersion.Stages.Select(stage => (stage.StageName, stage.StageType, stage.CardScope)), targetVersion.Stages.Select(stage => (stage.StageName, stage.StageType, stage.CardScope)));
        Assert.Empty(sourceVersion.Stages.Select(stage => stage.Id).Intersect(targetVersion.Stages.Select(stage => stage.Id)));
        Assert.Equal(target.VersionId, (await f.Pipelines.EnsureAssistantPipelineAsync(30, copy, f.Admin)).VersionId);
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_pipeline_definitions WHERE ClientId=30"));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_job_postings"));
    }

    [LocalSetupFact]
    public async Task Cross_client_copy_requires_source_access_and_keeps_unresolved_client_bindings_in_a_single_draft()
    {
        await using var f = await Fixture.CreateAsync();
        var copy = new RecruitmentAssistantPipelineChoice { Mode = "Copy", SourcePipelineId = 1, SourceVersionId = 1, Name = "Reviewed copy" };
        var scoped = new AuthUser { Id = 1, IsActive = true, ClientAccessMode = "Selected", AssignedClientIds = [30], Permissions = ["recruitment.configuration.manage"] };
        var denied = await f.Pipelines.EnsureAssistantPipelineAsync(30, copy, scoped);
        Assert.Null(denied.PipelineId); Assert.NotEmpty(denied.Warnings);
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_pipeline_definitions WHERE ClientId=30"));
        var result = await f.Pipelines.EnsureAssistantPipelineAsync(30, copy, f.Admin);
        Assert.True(result.PipelineId > 0); Assert.Null(result.VersionId); Assert.NotEmpty(result.Warnings);
        Assert.Equal("Draft", await f.Db.ExecuteScalarAsync<string>("SELECT Status FROM recruitment_pipeline_versions WHERE PipelineDefinitionId=@Id", new { Id = result.PipelineId }));
        Assert.Null(await f.Db.ExecuteScalarAsync<long?>("SELECT CurrentPublishedVersionId FROM recruitment_pipeline_definitions WHERE Id=@Id", new { Id = result.PipelineId }));
        var retry = await f.Pipelines.EnsureAssistantPipelineAsync(30, copy, f.Admin);
        Assert.Equal(result.PipelineId, retry.PipelineId); Assert.Null(retry.VersionId);
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_pipeline_definitions WHERE ClientId=30"));
    }

    [LocalSetupFact]
    public async Task Fifteen_imported_candidates_share_one_work_order_three_location_jobs_and_fifteen_applications_without_new_tables_or_history()
    {
        await using var f = await Fixture.CreateAsync();
        var tables = await f.TablesAsync();
        var request = await f.SetupRequestAsync();
        var preview = await f.Documents.PreviewRosterSetupAsync(request, f.Admin);
        Assert.Equal(3, preview.Ready); Assert.Equal(0, preview.Review);
        Assert.Equal(15, preview.Groups.Sum(group => group.CandidateCount));
        request.PreviewToken = preview.PreviewToken;
        var result = await f.Documents.ApplyRosterSetupAsync(request, f.Admin, f.Pipelines);
        Assert.Equal(3, result.CreatedGroups); Assert.Equal(15, result.LinkedRows);
        Assert.Equal(1, await f.CountAsync("recruitment_work_orders"));
        Assert.Equal(3, await f.CountAsync("recruitment_work_order_lines"));
        Assert.Equal(3, await f.CountAsync("recruitment_requisitions"));
        Assert.Equal(3, await f.CountAsync("recruitment_job_description_versions"));
        Assert.Equal(3, await f.CountAsync("recruitment_open_positions"));
        Assert.Equal(15, await f.CountAsync("recruitment_candidate_applications"));
        Assert.Equal(2, await f.CountAsync("recruitment_simple_job_descriptions"));
        Assert.Equal(15, await f.CountAsync("recruitment_document_roster_jds"));
        Assert.Equal(0, await f.CountAsync("recruitment_job_postings"));
        Assert.Equal(0, await f.CountAsync("recruitment_interviews"));
        Assert.Equal(0, await f.CountAsync("recruitment_application_scores"));
        Assert.Equal(0, await f.CountAsync("recruitment_application_stage_history"));
        Assert.Equal(0, result.CompletedJourneys);
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_applications WHERE CurrentStatus<>'New' OR CurrentStage<>'New'"));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_requisitions WHERE Status<>'Draft' OR WorkflowInstanceId IS NOT NULL"));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_open_positions WHERE ApprovedPositions<>0"));
        Assert.Equal(tables, await f.TablesAsync());
        Assert.DoesNotContain("recruitment_roster_jd_hiring_drafts", tables);

        await f.Db.ExecuteAsync("UPDATE recruitment_candidate_applications SET CurrentStage='Manually reviewed',CurrentStatus='In progress' WHERE CandidateId=1");
        var again = await f.Documents.PreviewRosterSetupAsync(request, f.Admin);
        Assert.Equal(3, again.AlreadyPrepared);
        request.PreviewToken = again.PreviewToken;
        var reused = await f.Documents.ApplyRosterSetupAsync(request, f.Admin, f.Pipelines);
        Assert.Equal(0, reused.CreatedGroups); Assert.Equal(3, reused.ReusedGroups);
        Assert.Equal(result.WorkOrderId, reused.WorkOrderId);
        Assert.Equal(15, await f.CountAsync("recruitment_candidate_applications"));
        Assert.Equal(3, await f.CountAsync("recruitment_requisitions"));
        Assert.Equal("Manually reviewed", await f.Db.ExecuteScalarAsync<string>("SELECT CurrentStage FROM recruitment_candidate_applications WHERE CandidateId=1"));
    }

    [LocalSetupFact]
    public async Task Concurrent_confirmations_reject_stale_proof_and_never_duplicate_hiring_groups_or_applications()
    {
        await using var f = await Fixture.CreateAsync();
        var request = await f.SetupRequestAsync();
        request.PreviewToken = (await f.Documents.PreviewRosterSetupAsync(request, f.Admin)).PreviewToken;
        async Task<bool> Apply()
        {
            try { await f.Documents.ApplyRosterSetupAsync(request, f.Admin, f.Pipelines); return true; }
            catch (InvalidOperationException error) { Assert.Contains("changed", error.Message, StringComparison.OrdinalIgnoreCase); return false; }
        }
        var outcomes = await Task.WhenAll(Apply(), Apply());
        Assert.Single(outcomes, outcome => outcome);
        Assert.Equal(1, await f.CountAsync("recruitment_work_orders"));
        Assert.Equal(3, await f.CountAsync("recruitment_open_positions"));
        Assert.Equal(15, await f.CountAsync("recruitment_candidate_applications"));
    }

    [LocalSetupFact]
    public async Task Changed_import_source_and_foreign_client_choices_are_rejected_before_creating_hiring_records()
    {
        await using var f = await Fixture.CreateAsync();
        var request = await f.SetupRequestAsync();
        request.PreviewToken = (await f.Documents.PreviewRosterSetupAsync(request, f.Admin)).PreviewToken;
        await f.Db.ExecuteAsync("UPDATE recruitment_document_roster SET ValuesJson=JSON_SET(ValuesJson,'$.note','corrected after preview') WHERE Id=1");
        await Assert.ThrowsAsync<InvalidOperationException>(() => f.Documents.ApplyRosterSetupAsync(request, f.Admin, f.Pipelines));
        Assert.Equal(0, await f.CountAsync("recruitment_work_orders"));
        Assert.Equal(0, await f.CountAsync("recruitment_candidate_applications"));
        request.ClientId = 20;
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => f.Documents.PreviewRosterSetupAsync(request, f.Admin));
        request.ClientId = 30; request.PipelineVersionId = 1;
        var foreignPipeline = await f.Documents.PreviewRosterSetupAsync(request, f.Admin);
        Assert.Equal(3, foreignPipeline.Review);
        request.PreviewToken = foreignPipeline.PreviewToken;
        Assert.Equal(0, (await f.Documents.ApplyRosterSetupAsync(request, f.Admin, f.Pipelines)).CreatedGroups);
        Assert.Equal(0, await f.CountAsync("recruitment_work_orders"));
    }

    [LocalSetupFact]
    public async Task Optional_pipeline_and_historical_openings_do_not_block_imported_applications()
    {
        await using var f = await Fixture.CreateAsync();
        var request = await f.SetupRequestAsync(createPipeline: false);
        Assert.Null(request.PipelineVersionId);
        foreach (var group in request.Groups) group.Openings = 2;
        var preview = await f.Documents.PreviewRosterSetupAsync(request, f.Admin);
        Assert.Equal(3, preview.Ready); Assert.Equal(0, preview.Review);
        request.PreviewToken = preview.PreviewToken;
        var saved = await f.Documents.ApplyRosterSetupAsync(request, f.Admin, f.Pipelines);
        Assert.Equal(3, saved.CreatedGroups);
        Assert.Equal(15, await f.CountAsync("recruitment_candidate_applications"));
        Assert.Equal(3, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_requisitions WHERE NumberOfOpenings=2"));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_pipeline_definitions WHERE ClientId=30"));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_position_pipeline_assignments WHERE PositionId IS NOT NULL"));
        Assert.Equal(0, saved.CompletedJourneys);
    }

    [LocalSetupFact]
    public async Task One_row_needing_role_review_does_not_block_other_groups_or_remove_the_imported_employee()
    {
        await using var f = await Fixture.CreateAsync();
        var request = await f.SetupRequestAsync();
        await f.Db.ExecuteAsync("UPDATE recruitment_document_roster SET ValuesJson=JSON_SET(ValuesJson,'$.positionTitle','') WHERE Id=1");
        var options = await f.Documents.RosterSetupOptionsAsync(new() { ClientId = 30, RosterIds = request.RosterIds }, f.Admin);
        request.Groups = options.Groups.Select(group => new RecruitmentRosterSetupChoice { Key = group.Key, SourceRows = group.SourceRows, Mode = "Historical" }).ToList();
        var preview = await f.Documents.PreviewRosterSetupAsync(request, f.Admin);
        Assert.Equal(3, preview.Ready); Assert.Equal(1, preview.Review);
        request.PreviewToken = preview.PreviewToken;
        var saved = await f.Documents.ApplyRosterSetupAsync(request, f.Admin, f.Pipelines);
        Assert.Equal(3, saved.CreatedGroups);
        Assert.Equal(14, await f.CountAsync("recruitment_candidate_applications"));
        Assert.Equal(15, await f.CountAsync("recruitment_document_roster"));
        Assert.Equal(15, await f.CountAsync("recruitment_candidates"));
        Assert.NotEmpty(saved.Warnings);
    }

    [LocalSetupFact]
    public async Task Application_failure_rolls_back_the_entire_group_transaction_without_removing_imported_rows()
    {
        await using var f = await Fixture.CreateAsync();
        var request = await f.SetupRequestAsync();
        request.PreviewToken = (await f.Documents.PreviewRosterSetupAsync(request, f.Admin)).PreviewToken;
        await f.Db.ExecuteAsync(@"CREATE TRIGGER fail_setup_application BEFORE INSERT ON recruitment_candidate_applications
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Synthetic application registration failure'");
        await Assert.ThrowsAsync<MySqlException>(() => f.Documents.ApplyRosterSetupAsync(request, f.Admin, f.Pipelines));
        foreach (var table in new[] { "recruitment_work_orders", "recruitment_work_order_lines", "recruitment_requisitions", "recruitment_job_description_versions", "recruitment_open_positions", "recruitment_simple_job_descriptions", "recruitment_document_roster_jds", "recruitment_candidate_applications" })
            Assert.Equal(0, await f.CountAsync(table));
        Assert.Equal(15, await f.CountAsync("recruitment_document_roster"));
        Assert.Equal(15, await f.CountAsync("recruitment_candidates"));
        await f.Db.ExecuteAsync("DROP TRIGGER fail_setup_application");
        request.PreviewToken = (await f.Documents.PreviewRosterSetupAsync(request, f.Admin)).PreviewToken;
        Assert.Equal(3, (await f.Documents.ApplyRosterSetupAsync(request, f.Admin, f.Pipelines)).CreatedGroups);
        Assert.Equal(15, await f.CountAsync("recruitment_candidate_applications"));
    }

    [LocalSetupFact]
    public async Task Long_projects_with_the_same_display_prefix_remain_distinct_and_reuse_their_full_source_mapping()
    {
        await using var f = await Fixture.CreateAsync();
        var prefix = "Synthetic full project " + new string('x', 380);
        var projects = new[] { prefix + " phase A", prefix + " phase B" };
        for (var id = 1; id <= 2; id++)
            await f.Db.ExecuteAsync("UPDATE recruitment_document_roster SET ValuesJson=JSON_SET(ValuesJson,'$.projectName',@Project) WHERE Id=@Id", new { Id = id, Project = projects[id - 1] });
        var request = await f.SetupRequestAsync(createPipeline: false);
        request.RosterIds = [1, 2];
        await f.RefreshChoicesAsync(request);
        var preview = await f.Documents.PreviewRosterSetupAsync(request, f.Admin);
        Assert.Equal(2, preview.Ready); Assert.Equal(0, preview.Review);
        Assert.Equal(projects.Order(), preview.Groups.Select(group => group.Project).Order());
        request.PreviewToken = preview.PreviewToken;
        Assert.Equal(2, (await f.Documents.ApplyRosterSetupAsync(request, f.Admin, f.Pipelines)).CreatedGroups);
        Assert.Equal(2, await f.CountAsync("recruitment_requisitions"));
        Assert.Equal(2, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(DISTINCT SourceReference) FROM recruitment_requisitions"));
        Assert.Equal(2, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_requisitions WHERE CHAR_LENGTH(Project)<=160"));
        var fullProjects = await f.Db.QueryAsync<string>("SELECT JSON_UNQUOTE(JSON_EXTRACT(SourceParsedJson,'$.project')) FROM recruitment_requisitions");
        Assert.Equal(projects.Order(), fullProjects.Order());
        var again = await f.Documents.PreviewRosterSetupAsync(request, f.Admin);
        Assert.Equal(2, again.AlreadyPrepared); Assert.Equal(0, again.Review);
        request.PreviewToken = again.PreviewToken;
        Assert.Equal(2, (await f.Documents.ApplyRosterSetupAsync(request, f.Admin, f.Pipelines)).ReusedGroups);
        Assert.Equal(2, await f.CountAsync("recruitment_candidate_applications"));
    }

    [LocalSetupFact]
    public async Task Selected_native_jd_reuses_matching_job_and_copies_complete_criteria_for_another_location_with_stale_snapshot_protection()
    {
        await using var f = await Fixture.CreateAsync();
        var request = await f.SetupRequestAsync(createPipeline: false);
        request.RosterIds = [1, 2, 3, 4, 5];
        await f.RefreshChoicesAsync(request);
        request.PreviewToken = (await f.Documents.PreviewRosterSetupAsync(request, f.Admin)).PreviewToken;
        var initial = await f.Documents.ApplyRosterSetupAsync(request, f.Admin, f.Pipelines);
        var source = Assert.Single(initial.Groups);
        await f.Db.ExecuteAsync(@"UPDATE recruitment_requisitions SET SourceType='Employer request',SourceReference='manual-source' WHERE Id=@RequestId;
INSERT INTO attachment_field_configurations(id,client_id,is_active) VALUES(8001,30,TRUE);
DELETE FROM recruitment_jd_responsibilities WHERE JobDescriptionVersionId=@JdId;
DELETE FROM recruitment_jd_skill_requirements WHERE JobDescriptionVersionId=@JdId;
INSERT INTO recruitment_jd_responsibilities(JobDescriptionVersionId,ResponsibilityText,DisplayOrder) VALUES(@JdId,'Verified source responsibility',1);
INSERT INTO recruitment_jd_skill_requirements(JobDescriptionVersionId,SkillId,SkillName,IsRequired,MinimumYears,MinimumProficiency,WeightPercent,DisplayOrder) VALUES(@JdId,42,'Verified source skill',TRUE,3,'Advanced',100,1);
INSERT INTO recruitment_jd_qualification_requirements(JobDescriptionVersionId,QualificationName,Specialization,IsMandatory,DisplayOrder) VALUES(@JdId,'Verified degree','Source specialization',TRUE,1);
INSERT INTO recruitment_jd_certification_requirements(JobDescriptionVersionId,CertificationName,IsMandatory,CandidateProofAttachmentFieldConfigurationId,DisplayOrder) VALUES(@JdId,'Verified certificate',TRUE,8001,1);
INSERT INTO recruitment_jd_language_requirements(JobDescriptionVersionId,LanguageName,Proficiency,IsMandatory,DisplayOrder) VALUES(@JdId,'Verified language','Fluent',TRUE,1);
INSERT INTO recruitment_jd_benefits(JobDescriptionVersionId,BenefitName,Description,DisplayOrder) VALUES(@JdId,'Verified benefit','Source benefit detail',1)",
            new { RequestId = source.RequisitionId, JdId = source.JobDescriptionId });

        await f.AddCandidateAsync(16, 31, "Research Assistant", "Synthetic research project");
        request.RosterIds = [16]; request.WorkOrderId = initial.WorkOrderId;
        await f.RefreshChoicesAsync(request);
        Assert.Single(request.Groups).ExistingJdId = source.JobDescriptionId;
        var same = await f.Documents.PreviewRosterSetupAsync(request, f.Admin);
        Assert.Equal(1, same.AlreadyPrepared); Assert.Equal(0, same.Review);
        request.PreviewToken = same.PreviewToken;
        var reused = await f.Documents.ApplyRosterSetupAsync(request, f.Admin, f.Pipelines);
        Assert.Equal(0, reused.CreatedGroups); Assert.Equal(1, reused.ReusedGroups);
        Assert.Equal(source.PositionId, Assert.Single(reused.Groups).PositionId);
        Assert.Equal(1, await f.CountAsync("recruitment_requisitions"));

        await f.AddCandidateAsync(17, 32, "Research Assistant", "Synthetic research project");
        request.RosterIds = [17];
        await f.RefreshChoicesAsync(request);
        Assert.Single(request.Groups).ExistingJdId = source.JobDescriptionId;
        request.PreviewToken = (await f.Documents.PreviewRosterSetupAsync(request, f.Admin)).PreviewToken;
        await f.Db.ExecuteAsync("UPDATE recruitment_jd_skill_requirements SET WeightPercent=80 WHERE JobDescriptionVersionId=@Id", new { Id = source.JobDescriptionId });
        await Assert.ThrowsAsync<InvalidOperationException>(() => f.Documents.ApplyRosterSetupAsync(request, f.Admin, f.Pipelines));
        Assert.Equal(1, await f.CountAsync("recruitment_requisitions"));
        await f.Db.ExecuteAsync("UPDATE recruitment_jd_skill_requirements SET WeightPercent=100 WHERE JobDescriptionVersionId=@Id", new { Id = source.JobDescriptionId });
        request.PreviewToken = (await f.Documents.PreviewRosterSetupAsync(request, f.Admin)).PreviewToken;
        var copied = await f.Documents.ApplyRosterSetupAsync(request, f.Admin, f.Pipelines);
        Assert.Equal(1, copied.CreatedGroups);
        var target = Assert.Single(copied.Groups);
        Assert.NotEqual(source.PositionId, target.PositionId);
        Assert.NotEqual(source.JobDescriptionId, target.JobDescriptionId);
        foreach (var table in new[] { "recruitment_jd_responsibilities", "recruitment_jd_skill_requirements", "recruitment_jd_qualification_requirements", "recruitment_jd_certification_requirements", "recruitment_jd_language_requirements", "recruitment_jd_benefits" })
            Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>($"SELECT COUNT(*) FROM `{table}` WHERE JobDescriptionVersionId=@Id", new { Id = target.JobDescriptionId }));
        var skill = await f.Db.QuerySingleAsync<(string Name, decimal Years, decimal Weight, string Proficiency)>("SELECT SkillName Name,MinimumYears Years,WeightPercent Weight,MinimumProficiency Proficiency FROM recruitment_jd_skill_requirements WHERE JobDescriptionVersionId=@Id", new { Id = target.JobDescriptionId });
        Assert.Equal(("Verified source skill", 3m, 100m, "Advanced"), skill);
        Assert.Equal(8001, await f.Db.ExecuteScalarAsync<long>("SELECT CandidateProofAttachmentFieldConfigurationId FROM recruitment_jd_certification_requirements WHERE JobDescriptionVersionId=@Id", new { Id = target.JobDescriptionId }));
        Assert.Equal("Draft", await f.Db.ExecuteScalarAsync<string>("SELECT Status FROM recruitment_job_description_versions WHERE Id=@Id", new { Id = target.JobDescriptionId }));
        Assert.Equal(0, await f.CountAsync("recruitment_job_postings"));
    }

    [LocalSetupFact]
    public async Task Custom_assistant_jd_is_read_back_from_its_native_draft_while_shared_role_and_access_boundaries_are_preserved()
    {
        await using var f = await Fixture.CreateAsync();
        await f.Db.ExecuteAsync("ALTER TABLE recruitment_job_description_versions AUTO_INCREMENT=40");
        var request = await f.SetupRequestAsync(createPipeline: false);
        request.RosterIds = [1];
        await f.RefreshChoicesAsync(request);
        var choice = Assert.Single(request.Groups);
        choice.Title = "Reviewed client JD name";
        choice.Description = "Actual imported role brief";
        request.PreviewToken = (await f.Documents.PreviewRosterSetupAsync(request, f.Admin)).PreviewToken;
        var result = await f.Documents.ApplyRosterSetupAsync(request, f.Admin, f.Pipelines);
        var nativeId = Assert.Single(result.Groups).JobDescriptionId;
        Assert.True(nativeId >= 40);
        var link = Assert.Single(await f.Documents.SimpleJdLinksAsync(30, f.Admin));
        Assert.Equal("Existing", link.Source);
        Assert.Equal(nativeId, link.JobDescriptionId);
        Assert.Equal(choice.Title, link.Title);
        var detail = await f.Documents.SimpleJdAsync(30, 1, f.Admin);
        Assert.NotNull(detail);
        Assert.Equal(nativeId, detail.Id);
        Assert.Equal(choice.Title, detail.Title);
        Assert.Equal(choice.Description, detail.Summary);
        Assert.Equal("Draft", detail.Status);
        Assert.Equal("Research Assistant", await f.Db.ExecuteScalarAsync<string>("SELECT Title FROM recruitment_simple_job_descriptions"));
        Assert.Equal(RecruitmentDocumentRepository.Hash(RecruitmentSimpleJobDescription.NormalizeTitleKey("Research Assistant")),
            await f.Db.ExecuteScalarAsync<string>("SELECT TitleKey FROM recruitment_document_roster_jds WHERE RosterId=1"));

        var offerOnly = new AuthUser { Id = 11, IsActive = true, ClientAccessMode = "Selected", AssignedClientIds = [30], Permissions = ["recruitment.offer.manage"] };
        Assert.DoesNotContain(await f.Documents.SimpleJdLinksAsync(30, offerOnly), item => item.Title == choice.Title);
        var denied = await f.Documents.SimpleJdAsync(30, 1, offerOnly);
        Assert.True(denied is null || denied.Title != choice.Title);
        await f.Db.ExecuteAsync("UPDATE recruitment_document_roster SET WorkLocationId=32 WHERE Id=1");
        Assert.DoesNotContain(await f.Documents.SimpleJdLinksAsync(30, f.Admin), item => item.Title == choice.Title);
        var mismatched = await f.Documents.SimpleJdAsync(30, 1, f.Admin);
        Assert.True(mismatched is null || mismatched.Title != choice.Title);
    }

    private sealed class Fixture(MySqlConnection owner, MySqlConnection db, string name, IConfiguration configuration) : IAsyncDisposable
    {
        public MySqlConnection Db => db;
        public IConfiguration Configuration => configuration;
        public AuthUser Admin { get; } = new() { Id = 1, IsActive = true, Permissions = ["settings.manage"] };
        public RecruitmentPipelineRepository Pipelines { get; } = new(configuration, new WorkflowRepository(configuration));
        public RecruitmentDocumentRepository Documents { get; } = new(configuration, null!, null!);
        public Task<int> CountAsync(string table) => db.ExecuteScalarAsync<int>($"SELECT COUNT(*) FROM `{table}`");
        public async Task<string[]> TablesAsync() => (await db.QueryAsync<string>("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() ORDER BY TABLE_NAME")).ToArray();
        public Task AddCandidateAsync(int id, int location, string role, string project) => db.ExecuteAsync(@"INSERT INTO recruitment_candidates(Id,ClientId,CandidateCode,FirstName,LastName) VALUES(@Id,30,@Code,'Synthetic',@Last);
INSERT INTO recruitment_document_roster(Id,ClientId,CandidateId,SourceRow,WorkLocationId,ValuesJson) VALUES(@Id,30,@Id,@Id,@Location,@Json)",
            new { Id = id, Code = $"CANDIDATE-{id:D3}", Last = id.ToString(), Location = location,
                Json = JsonSerializer.Serialize(new Dictionary<string, string> { ["positionTitle"] = role, ["projectName"] = project }) });
        public async Task RefreshChoicesAsync(RecruitmentRosterSetupRequest request)
        {
            var options = await Documents.RosterSetupOptionsAsync(new() { ClientId = request.ClientId, RosterIds = request.RosterIds }, Admin);
            request.Groups = options.Groups.Select(group => new RecruitmentRosterSetupChoice { Key = group.Key, SourceRows = group.SourceRows, Mode = "Historical" }).ToList();
        }
        public async Task<RecruitmentRosterSetupRequest> SetupRequestAsync(bool createPipeline = true)
        {
            var pipeline = createPipeline ? await Pipelines.EnsureAssistantPipelineAsync(30, new() { Mode = "Standard", Name = "Synthetic target hiring" }, Admin) : null;
            if (createPipeline) Assert.True(pipeline!.VersionId > 0);
            var ids = Enumerable.Range(1, 15).Select(id => (long)id).ToList();
            var options = await Documents.RosterSetupOptionsAsync(new() { ClientId = 30, RosterIds = ids }, Admin);
            return new() { ClientId = 30, RosterIds = ids, PipelineVersionId = pipeline?.VersionId,
                WorkOrderNumber = "SYNTHETIC-WO-2026-1", WorkOrderName = "Synthetic confirmed intake",
                Groups = options.Groups.Select(group => new RecruitmentRosterSetupChoice { Key = group.Key, SourceRows = group.SourceRows, Mode = "Historical" }).ToList() };
        }

        public static async Task<Fixture> CreateAsync()
        {
            var connection = new MySqlConnectionStringBuilder(Environment.GetEnvironmentVariable("FREVO_AGENTIC_SETUP_TEST_DB")!);
            if (connection.Server != "127.0.0.1" || connection.Port != 33332 || connection.Database != "agentic_setup_fixture")
                throw new InvalidOperationException("Only the disposable localhost agentic setup fixture is permitted.");
            connection.Database = "";
            var owner = new MySqlConnection(connection.ConnectionString); await owner.OpenAsync();
            var name = "agentic_setup_test_" + Guid.NewGuid().ToString("N");
            await owner.ExecuteAsync($"CREATE DATABASE `{name}` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
            connection.Database = name;
            var db = new MySqlConnection(connection.ConnectionString); await db.OpenAsync();
            var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["ConnectionStrings:Default"] = connection.ConnectionString }).Build();
            await db.ExecuteAsync(RecruitmentPipelineCloneTests.Schema);
            await db.ExecuteAsync(GroupSchema);
            for (var id = 1; id <= 15; id++)
            {
                var role = id <= 10 ? "Research Assistant" : "Multi Tasking Staff";
                var location = id <= 5 ? 31 : 32;
                var project = id <= 10 ? "Synthetic research project" : "Synthetic office project";
                await db.ExecuteAsync(@"INSERT INTO recruitment_candidates(Id,ClientId,CandidateCode,FirstName,LastName) VALUES(@Id,30,@Code,'Synthetic',@Last);
INSERT INTO recruitment_document_roster(Id,ClientId,CandidateId,SourceRow,WorkLocationId,ValuesJson) VALUES(@Id,30,@Id,@Id,@Location,@Json)",
                    new { Id = id, Code = $"CANDIDATE-{id:D3}", Last = id.ToString(), Location = location,
                        Json = JsonSerializer.Serialize(new Dictionary<string, string> { ["positionTitle"] = role, ["projectName"] = project }) });
            }
            return new(owner, db, name, configuration);
        }

        public async ValueTask DisposeAsync()
        {
            await db.DisposeAsync();
            if (!System.Text.RegularExpressions.Regex.IsMatch(name, "^agentic_setup_test_[a-f0-9]{32}$"))
                throw new InvalidOperationException("Unexpected fixture database name.");
            await owner.ExecuteAsync($"DROP DATABASE `{name}`"); await owner.DisposeAsync();
        }
    }

    private const string GroupSchema = """
ALTER TABLE clients ADD COLUMN Code VARCHAR(80) NOT NULL DEFAULT 'SYNTHETIC';
ALTER TABLE recruitment_audit ADD COLUMN OldValueJson JSON NULL;
ALTER TABLE recruitment_position_pipeline_assignments MODIFY Id BIGINT NOT NULL AUTO_INCREMENT,ADD PRIMARY KEY(Id),
ADD COLUMN PositionId BIGINT NULL,ADD COLUMN JobPostingId BIGINT NULL,ADD COLUMN IsActive BOOLEAN NOT NULL DEFAULT TRUE,
ADD COLUMN AssignedByUserId INT NOT NULL DEFAULT 0,ADD COLUMN AssignedAtUtc DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP;
CREATE TABLE worklocations(Id INT PRIMARY KEY,ClientId INT,Name VARCHAR(180),City VARCHAR(120) DEFAULT '',State VARCHAR(120) DEFAULT '',IsActive BOOLEAN DEFAULT TRUE);
INSERT INTO worklocations(Id,ClientId,Name) VALUES(31,30,'Synthetic Delhi'),(32,30,'Synthetic Mumbai');
CREATE TABLE recruitment_candidates(Id BIGINT PRIMARY KEY,ClientId INT,CandidateCode VARCHAR(80),FirstName VARCHAR(120),LastName VARCHAR(120),
ProfileStatus VARCHAR(40) NOT NULL DEFAULT 'Active',ConsentStatus VARCHAR(30) NOT NULL DEFAULT 'Granted',RetentionUntil DATETIME NULL,EmployeeId INT NULL);
CREATE TABLE recruitment_document_roster(Id BIGINT PRIMARY KEY,ClientId INT,CandidateId BIGINT,SourceRow INT,WorkLocationId INT,ValuesJson JSON,EmployeeId INT NULL);
CREATE TABLE recruitment_document_roster_audit(Id BIGINT AUTO_INCREMENT PRIMARY KEY,RosterId BIGINT,ClientId INT,Action VARCHAR(180),OldValuesJson JSON,NewValuesJson JSON,ActorUserId INT);
CREATE TABLE recruitment_document_roster_releases(Id BIGINT PRIMARY KEY,RosterId BIGINT,ClientId INT,OfferNumber VARCHAR(80),PdfHash CHAR(64));
CREATE TABLE recruitment_simple_job_descriptions(Id BIGINT AUTO_INCREMENT PRIMARY KEY,ClientId INT,TitleKey CHAR(64),Title VARCHAR(180),ContentJson JSON,CreatedByUserId INT,UNIQUE KEY(ClientId,TitleKey));
CREATE TABLE recruitment_document_roster_jds(RosterId BIGINT PRIMARY KEY,ClientId INT,TitleKey CHAR(64),SimpleJdId BIGINT NULL,ExistingJobDescriptionId BIGINT NULL,LinkedByUserId INT,LinkedAtUtc DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6));
CREATE TABLE recruitment_work_orders(Id BIGINT AUTO_INCREMENT PRIMARY KEY,ClientId INT,WorkOrderNumber VARCHAR(120),ReceivedAtUtc DATETIME(6),Subject VARCHAR(300),Remarks TEXT,Status VARCHAR(40),OverallSlaMinutes INT,CreatedByUserId INT,UNIQUE KEY(ClientId,WorkOrderNumber));
CREATE TABLE recruitment_work_order_lines(Id BIGINT AUTO_INCREMENT PRIMARY KEY,WorkOrderId BIGINT,LineNumber INT,PositionName VARCHAR(180),NumberOfPositions INT,Location VARCHAR(300),Division VARCHAR(160),RequisitionId BIGINT NULL,PositionId BIGINT NULL,Status VARCHAR(40),UNIQUE KEY(WorkOrderId,LineNumber),UNIQUE KEY(RequisitionId),UNIQUE KEY(PositionId));
CREATE TABLE recruitment_requisitions(
Id BIGINT AUTO_INCREMENT PRIMARY KEY,RfrNumber VARCHAR(80) UNIQUE,RequestDate DATE,RequestedByEmployeeId INT,RequestedByUserId INT,RequesterUserId INT,ClientId INT,BranchId INT,
BusinessUnit VARCHAR(120),Department VARCHAR(120),CostCenter VARCHAR(120),PositionTitle VARCHAR(180),PositionCategory VARCHAR(120),EmploymentType VARCHAR(80),HiringType VARCHAR(80),NumberOfOpenings INT,
IsReplacement BOOL,ReplacementEmployeeId INT,TargetJoiningDate DATE,JobLocation VARCHAR(160),WorkMode VARCHAR(40),ClientProjectId INT,Project VARCHAR(160),BudgetAvailable BOOL,BudgetAmount DECIMAL(18,2),HiringPriority VARCHAR(40),
BusinessJustification TEXT,ReasonForHiring VARCHAR(500),ExperienceRange VARCHAR(80),Qualification TEXT,RequiredSkills TEXT,PreferredSkills TEXT,Certifications VARCHAR(500),Languages VARCHAR(250),SalaryMin DECIMAL(18,2),SalaryMax DECIMAL(18,2),Currency VARCHAR(10),Benefits TEXT,
ExternalPositionCode VARCHAR(120),SourceType VARCHAR(80),SourceReference VARCHAR(180),SourceDocumentName VARCHAR(255),SourceDocumentDate DATE,SourceAuthority VARCHAR(180),ExternalApprovalStatus VARCHAR(80),CtcFlexibilityPercent DECIMAL(7,2),NegotiationSlaExtensionMinutes INT,SourceNotes TEXT,SourceParsedJson JSON,WorkOrderId BIGINT,WorkOrderLineNumber INT,Status VARCHAR(40) DEFAULT 'Draft',WorkflowInstanceId BIGINT NULL,OpenPositionId BIGINT NULL);
CREATE TABLE recruitment_job_description_versions(Id BIGINT AUTO_INCREMENT PRIMARY KEY,RequisitionId BIGINT,ClientId INT,VersionNumber INT,Title VARCHAR(180),Summary TEXT,RolePurpose TEXT,Status VARCHAR(40),CreatedByUserId INT,WorkflowInstanceId BIGINT NULL,UNIQUE KEY(RequisitionId,VersionNumber));
CREATE TABLE recruitment_jd_responsibilities(Id BIGINT AUTO_INCREMENT PRIMARY KEY,JobDescriptionVersionId BIGINT,ResponsibilityText TEXT,DisplayOrder INT);
CREATE TABLE recruitment_jd_skill_requirements(Id BIGINT AUTO_INCREMENT PRIMARY KEY,JobDescriptionVersionId BIGINT,SkillId BIGINT,SkillName VARCHAR(180),IsRequired BOOL,MinimumYears DECIMAL(5,2),MinimumProficiency VARCHAR(80),WeightPercent DECIMAL(5,2),DisplayOrder INT);
CREATE TABLE recruitment_open_positions(
Id BIGINT PRIMARY KEY AUTO_INCREMENT,RequisitionId BIGINT NOT NULL,PositionCode VARCHAR(80) NOT NULL,ClientId INT NOT NULL,BranchId INT NOT NULL DEFAULT 0,
BusinessUnit VARCHAR(120) NOT NULL DEFAULT '',Department VARCHAR(120) NOT NULL DEFAULT '',CostCenter VARCHAR(120) NOT NULL DEFAULT '',PositionTitle VARCHAR(180) NOT NULL,
PositionCategory VARCHAR(120) NOT NULL DEFAULT '',EmploymentType VARCHAR(80) NOT NULL DEFAULT '',HiringType VARCHAR(80) NOT NULL DEFAULT '',NumberOfPositions INT NOT NULL DEFAULT 1,
ApprovedPositions INT NOT NULL DEFAULT 1,FilledPositions INT NOT NULL DEFAULT 0,CancelledPositions INT NOT NULL DEFAULT 0,OnHoldPositions INT NOT NULL DEFAULT 0,RemainingPositions INT NOT NULL DEFAULT 1,
TargetJoiningDate DATE NULL,JobLocation VARCHAR(160) NOT NULL DEFAULT '',Project VARCHAR(160) NOT NULL DEFAULT '',BudgetAvailable BOOLEAN NOT NULL DEFAULT FALSE,BudgetAmount DECIMAL(18,2) NOT NULL DEFAULT 0,
SalaryMin DECIMAL(18,2) NOT NULL DEFAULT 0,SalaryMax DECIMAL(18,2) NOT NULL DEFAULT 0,Currency VARCHAR(10) NOT NULL DEFAULT 'INR',HiringPriority VARCHAR(40) NOT NULL DEFAULT '',RequiredSkills TEXT NULL,
PreferredSkills TEXT NULL,ExperienceRange VARCHAR(80) NOT NULL DEFAULT '',Status VARCHAR(40) NOT NULL DEFAULT 'Open',RecruiterUserId INT NOT NULL DEFAULT 0,CandidateCount INT NOT NULL DEFAULT 0,
InterviewCount INT NOT NULL DEFAULT 0,OfferCount INT NOT NULL DEFAULT 0,JoinedCount INT NOT NULL DEFAULT 0,SnapshotJson JSON NULL,PublishedAt DATETIME NULL,ClosedAt DATETIME NULL,
CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
UNIQUE KEY UX_recruitment_open_position_rfr(RequisitionId),UNIQUE KEY UX_recruitment_position_code(PositionCode),INDEX IX_recruitment_position_client_status(ClientId,Status));
CREATE TABLE recruitment_job_postings(Id BIGINT PRIMARY KEY);
CREATE TABLE recruitment_candidate_applications(Id BIGINT AUTO_INCREMENT PRIMARY KEY,ApplicationCode VARCHAR(80) UNIQUE,CandidateId BIGINT,PositionId BIGINT,ClientId INT,
ApplicationType VARCHAR(40) DEFAULT 'Application',SourceType VARCHAR(80),SourceReferenceId BIGINT NULL,ResumeId BIGINT NULL,CurrentStatus VARCHAR(80) DEFAULT 'New',CurrentStage VARCHAR(80) DEFAULT 'New',
JobPostingId BIGINT NULL,RecruiterUserId INT NULL,AppliedAt DATETIME DEFAULT CURRENT_TIMESTAMP,LastStageChangedAt DATETIME DEFAULT CURRENT_TIMESTAMP,
JoinedEmployeeId INT NULL,PipelineInstanceId BIGINT NULL,CurrentPipelineStageInstanceId BIGINT NULL,UpdatedAt DATETIME DEFAULT CURRENT_TIMESTAMP,UNIQUE KEY(CandidateId,PositionId));
CREATE TABLE recruitment_offers(Id BIGINT PRIMARY KEY,ApplicationId BIGINT,ClientId INT,OfferNumber VARCHAR(80),Status VARCHAR(40),OfferLetterAttachmentPublicId CHAR(36));
CREATE TABLE recruitment_interviews(Id BIGINT PRIMARY KEY,RoundConfigurationId BIGINT NULL);
CREATE TABLE recruitment_application_scores(Id BIGINT PRIMARY KEY);
CREATE TABLE recruitment_application_stage_history(Id BIGINT AUTO_INCREMENT PRIMARY KEY,ApplicationId BIGINT,FromStage VARCHAR(180),ToStage VARCHAR(180),Reason TEXT,ChangedByUserId INT,ChangedAt DATETIME);
CREATE TABLE recruitment_number_sequences(ClientId INT,SeriesCode VARCHAR(30),LastNumber INT,PRIMARY KEY(ClientId,SeriesCode));
CREATE TABLE recruitment_application_pipeline_instances(Id BIGINT,PipelineVersionId BIGINT);
CREATE TABLE recruitment_application_stage_instances(Id BIGINT,PipelineStageId BIGINT);
CREATE TABLE recruitment_position_pipeline_instances(Id BIGINT,PipelineVersionId BIGINT);
CREATE TABLE recruitment_position_stage_instances(Id BIGINT,PipelineStageId BIGINT);
CREATE TABLE recruitment_process_documents(Id BIGINT,PipelineStageId BIGINT);
CREATE TABLE recruitment_hiring_case_advance_requests(Id BIGINT,PipelineStageId BIGINT,OutcomeCode VARCHAR(80),Status VARCHAR(40));
CREATE TABLE recruitment_pipeline_transition_requests(Id BIGINT,TransitionId BIGINT,Status VARCHAR(40));
CREATE TABLE recruitment_stage_action_executions(Id BIGINT,StageActionId BIGINT);
CREATE TABLE recruitment_profile_batch_notification_deliveries(Id BIGINT,StageActionId BIGINT);
CREATE TABLE recruitment_interview_feedback_competency_scores(Id BIGINT,InterviewStageCompetencyId BIGINT);
CREATE TABLE recruitment_sla_adjustments(Id BIGINT,StageOfferConfigurationId BIGINT);
CREATE TABLE recruitment_jd_qualification_requirements(Id BIGINT AUTO_INCREMENT PRIMARY KEY,JobDescriptionVersionId BIGINT,QualificationName VARCHAR(500),Specialization VARCHAR(250),IsMandatory BOOLEAN,DisplayOrder INT);
CREATE TABLE recruitment_jd_certification_requirements(Id BIGINT AUTO_INCREMENT PRIMARY KEY,JobDescriptionVersionId BIGINT,CertificationName VARCHAR(500),IsMandatory BOOLEAN,CandidateProofAttachmentFieldConfigurationId BIGINT NULL,DisplayOrder INT);
CREATE TABLE recruitment_jd_language_requirements(Id BIGINT AUTO_INCREMENT PRIMARY KEY,JobDescriptionVersionId BIGINT,LanguageName VARCHAR(180),Proficiency VARCHAR(80),IsMandatory BOOLEAN,DisplayOrder INT);
CREATE TABLE recruitment_jd_benefits(Id BIGINT AUTO_INCREMENT PRIMARY KEY,JobDescriptionVersionId BIGINT,BenefitName VARCHAR(180),Description TEXT,DisplayOrder INT);
""";
}
