using Microsoft.Extensions.Configuration;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Tests.Repositories;

public class RecruitmentDeletionReviewTests
{
    private sealed class ReadOnlySchemaFactAttribute : FactAttribute
    {
        public ReadOnlySchemaFactAttribute()
        {
            if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("FREVO_DELETION_SCHEMA_CONFIG")))
                Skip = "Explicit read-only schema configuration required. This check never deletes data.";
        }
    }

    [ReadOnlySchemaFact]
    public async Task ReadOnly_schema_check_compiles_all_review_queries_without_reading_personal_records()
    {
        var path = Path.GetFullPath(Environment.GetEnvironmentVariable("FREVO_DELETION_SCHEMA_CONFIG")!);
        var config = new ConfigurationBuilder().AddJsonFile(path).Build();
        await using var db = new MySqlConnection(config.GetConnectionString("Default"));
        await db.OpenAsync();
        await db.ExecuteAsync("START TRANSACTION READ ONLY");
        try
        {
            foreach (var kind in RecruitmentDeletionReview.SupportedKinds)
            {
                async Task<int> Read(string sql)
                {
                    Assert.StartsWith("SELECT", sql);
                    // Some installations have never enabled the optional roster module.
                    if (sql.Contains("recruitment_document_roster") && await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='recruitment_document_roster'") == 0) return 0;
                    if (sql.Contains("recruitment_document_collection_requests") && await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='recruitment_document_collection_requests'") == 0) return 0;
                    await db.QueryAsync(sql, new { Id = long.MinValue });
                    return 0;
                }
                await Read(RecruitmentDeletionReview.ScopeQuery(kind));
                Assert.True((await RecruitmentDeletionReview.ReadDependenciesAsync(kind, long.MinValue, 17, Read)).CanDelete);
            }
        }
        finally { await db.ExecuteAsync("ROLLBACK"); }
    }

    [Theory]
    [InlineData("requisitions")]
    [InlineData("open-positions")]
    [InlineData("job-postings")]
    [InlineData("job-descriptions")]
    [InlineData("candidates")]
    [InlineData("applications")]
    [InlineData("interviews")]
    [InlineData("offers")]
    [InlineData("roster-offers")]
    [InlineData("work-orders")]
    [InlineData("hiring-cases")]
    public async Task Every_transaction_reports_all_dependencies_with_counts_remedies_and_scoped_links(string kind)
    {
        var queries = new List<string>();
        var result = await RecruitmentDeletionReview.ReadDependenciesAsync(kind, 42, 17, sql =>
        {
            queries.Add(sql);
            return Task.FromResult(2);
        });
        Assert.False(result.CanDelete);
        Assert.Equal(queries.Count, result.Blockers.Count);
        Assert.All(result.Blockers, blocker => {
            Assert.Equal(2, blocker.Count);
            Assert.False(string.IsNullOrWhiteSpace(blocker.Remedy));
            Assert.StartsWith("/", blocker.Href);
            Assert.Contains("clientId=17", blocker.Href);
        });
        Assert.All(queries, sql => {
            Assert.StartsWith("SELECT COUNT(*)", sql);
            Assert.Contains("@Id", sql);
        });
        Assert.False(string.IsNullOrWhiteSpace(result.Warning));
        var empty = await RecruitmentDeletionReview.ReadDependenciesAsync(kind, 42, 17, _ => Task.FromResult(0));
        Assert.True(empty.CanDelete);
        Assert.Empty(empty.Blockers);
    }

    [Fact]
    public async Task Request_review_keeps_every_blocker_and_opens_the_exact_JD_history()
    {
        var result = await RecruitmentDeletionReview.ReadDependenciesAsync("requisitions", 42, 17,
            sql => Task.FromResult(sql.Contains("job_description_versions") ? 3 : 1));
        Assert.Equal(4, result.Blockers.Count);
        var jd = Assert.Single(result.Blockers, b => b.Label.Contains("job-description"));
        Assert.Equal(3, jd.Count);
        Assert.Equal("/recruitment/requisitions?clientId=17&requisitionId=42&jdHistory=1", jd.Href);
    }

    [Fact]
    public async Task Unauthenticated_unauthorized_unknown_and_invalid_requests_never_open_a_database()
    {
        var noDatabase = new ConfigurationBuilder().Build();
        var admin = new AuthUser { Id=1, IsActive=true, Permissions=["settings.manage"] };
        foreach (var actor in new AuthUser[] { new(), new() {Id=1, IsActive=true, Permissions=["recruitment.manage"]},
            new() {Id=1, IsActive=false, Permissions=["settings.manage"]}, new() {Id=1, IsActive=true, MustChangePassword=true, Permissions=["settings.manage"]} })
            Assert.Null(await RecruitmentDeletionReview.CheckAsync(noDatabase, "candidates", 42, actor));
        Assert.Null(await RecruitmentDeletionReview.CheckAsync(noDatabase, "candidates", 0, admin));
        Assert.Null(await RecruitmentDeletionReview.CheckAsync(noDatabase, "arbitrary_table", 42, admin));
        Assert.False(RecruitmentDeletionReview.Supports("arbitrary_table"));
        Assert.False(RecruitmentDeletionReview.CanReview(admin, "offers"));
        Assert.False(RecruitmentDeletionReview.CanReview(admin, "roster-offers"));
        var superadmin = new AuthUser { Id=1, IsActive=true, Roles=["super_admin"] };
        Assert.True(RecruitmentDeletionReview.CanReview(superadmin, "offers"));
        superadmin.ClientId = 17;
        Assert.False(RecruitmentDeletionReview.CanReview(superadmin, "offers"));
    }

    [Fact]
    public async Task Changed_dependencies_are_read_again_and_do_not_reuse_a_successful_preview()
    {
        var dependencies = 0;
        Task<int> Read(string sql) => Task.FromResult(sql.Contains("candidate_applications") ? dependencies : 0);
        Assert.True((await RecruitmentDeletionReview.ReadDependenciesAsync("job-postings", 42, 17, Read)).CanDelete);
        dependencies = 1;
        var changed = await RecruitmentDeletionReview.ReadDependenciesAsync("job-postings", 42, 17, Read);
        Assert.False(changed.CanDelete);
        Assert.Contains("Applications", Assert.Single(changed.Blockers).Remedy);
    }
}
