using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Services;

public sealed record ClientAssistantPolicy(bool AgenticModeEnabled = true, bool PipelineAgentEnabled = true);

public sealed class ClientAssistantPolicyStore(IConfiguration configuration)
{
    public async Task<ClientAssistantPolicy> GetAsync(int clientId)
    {
        await using var db = new MySqlConnection(configuration.GetConnectionString("Default"));
        try
        {
            return await db.QuerySingleOrDefaultAsync<ClientAssistantPolicy>(
                "SELECT AgenticModeEnabled,PipelineAgentEnabled FROM client_assistant_policies WHERE ClientId=@clientId", new { clientId }) ?? new();
        }
        catch (MySqlException error) when (error.Number == 1146) { return new(); }
    }

    public async Task SaveAsync(int clientId, ClientAssistantPolicy policy, int userId)
    {
        await using var db = new MySqlConnection(configuration.GetConnectionString("Default"));
        // Only an explicit administrator save initializes this optional configuration.
        // Reading a client policy never migrates a database.
        await db.ExecuteAsync(Schema);
        await db.ExecuteAsync(@"INSERT INTO client_assistant_policies
            (ClientId,AgenticModeEnabled,PipelineAgentEnabled,UpdatedByUserId)
            VALUES (@clientId,@AgenticModeEnabled,@PipelineAgentEnabled,@userId)
            ON DUPLICATE KEY UPDATE AgenticModeEnabled=VALUES(AgenticModeEnabled),
            PipelineAgentEnabled=VALUES(PipelineAgentEnabled),UpdatedByUserId=VALUES(UpdatedByUserId)",
            new { clientId, policy.AgenticModeEnabled, policy.PipelineAgentEnabled, userId });
    }

    public const string Schema = """
        CREATE TABLE IF NOT EXISTS client_assistant_policies (
            ClientId INT NOT NULL PRIMARY KEY,
            AgenticModeEnabled BOOLEAN NOT NULL DEFAULT TRUE,
            PipelineAgentEnabled BOOLEAN NOT NULL DEFAULT TRUE,
            UpdatedByUserId INT NOT NULL,
            UpdatedAtUtc DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            CONSTRAINT FK_client_assistant_policies_client FOREIGN KEY (ClientId) REFERENCES clients(Id)
        )
        """;
}

public static class ClientAssistantPolicyEndpoints
{
    public static void MapClientAssistantPolicies(this WebApplication app, Func<HttpContext, AuthUser> currentUser)
    {
        app.MapGet("/api/clients/{clientId:int}/assistant-policy", async (int clientId, HttpContext context, ClientAssistantPolicyStore store) =>
        {
            context.Response.Headers.CacheControl = "private, no-store";
            if (!SelectedClientAccess.Allows(currentUser(context), clientId)) return Results.StatusCode(403);
            return Results.Ok(await store.GetAsync(clientId));
        });
        app.MapPut("/api/clients/{clientId:int}/assistant-policy", async (int clientId, ClientAssistantPolicy policy,
            HttpContext context, ClientAssistantPolicyStore store) =>
        {
            var user = currentUser(context);
            if (!CanManage(user)) return Results.StatusCode(403);
            if (clientId <= 0) return Results.BadRequest(new { error = "Select a saved client." });
            await store.SaveAsync(clientId, policy, user.Id);
            return Results.Ok(policy);
        });
    }

    public static bool CanManage(AuthUser user) => SelectedClientAccess.IsUnrestrictedAdministrator(user)
        && user.Permissions.Contains("settings.manage");
}
