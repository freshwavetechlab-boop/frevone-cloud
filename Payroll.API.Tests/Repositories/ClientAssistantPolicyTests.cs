using Payroll.API.Models;
using Payroll.API.Services;
using Dapper;

namespace Payroll.API.Tests.Repositories;

public sealed class ClientAssistantPolicyTests
{
    private static AuthUser Admin() => new() { Id = 1, IsActive = true, Permissions = ["settings.manage"] };

    [Fact]
    public void OnlyUnrestrictedSettingsAdministratorCanChangeClientAssistants()
    {
        Assert.True(ClientAssistantPolicyEndpoints.CanManage(Admin()));
        var clientAdmin = Admin(); clientAdmin.ClientId = 75;
        Assert.False(ClientAssistantPolicyEndpoints.CanManage(clientAdmin));
        var selectedAdmin = Admin(); selectedAdmin.ClientAccessMode = "Selected"; selectedAdmin.AssignedClientIds = [75];
        Assert.False(ClientAssistantPolicyEndpoints.CanManage(selectedAdmin));
        var recruiter = Admin(); recruiter.Permissions = ["recruitment.manage"];
        Assert.False(ClientAssistantPolicyEndpoints.CanManage(recruiter));
        var inactive = Admin(); inactive.IsActive = false;
        Assert.False(ClientAssistantPolicyEndpoints.CanManage(inactive));
        var passwordChange = Admin(); passwordChange.MustChangePassword = true;
        Assert.False(ClientAssistantPolicyEndpoints.CanManage(passwordChange));
    }

    [Fact]
    public void SettingsAreIndependentAndExistingClientsKeepTheirAssistantsUntilConfigured()
    {
        Assert.True(new ClientAssistantPolicy().AgenticModeEnabled);
        Assert.True(new ClientAssistantPolicy().PipelineAgentEnabled);
        Assert.True(new ClientAssistantPolicy(false, true).PipelineAgentEnabled);
        Assert.True(new ClientAssistantPolicy(true, false).AgenticModeEnabled);
    }

    [LocalInterviewDatabaseFact]
    public async Task PolicyReadsDoNotMigrateAndSavesStayClientScoped()
    {
        await using var database = await RecruitmentPipelineCloneTests.Database.CreateAsync();
        var store = new ClientAssistantPolicyStore(database.Config);
        Assert.True((await store.GetAsync(20)).AgenticModeEnabled);
        Assert.Equal(0, await database.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='client_assistant_policies'"));
        await store.SaveAsync(20, new(false, true), 1);
        await store.SaveAsync(30, new(true, false), 1);
        Assert.Equal(new(false, true), await store.GetAsync(20));
        Assert.Equal(new(true, false), await store.GetAsync(30));
        await store.SaveAsync(20, new(false, false), 1);
        Assert.Equal(new(true, false), await store.GetAsync(30));
    }
}
