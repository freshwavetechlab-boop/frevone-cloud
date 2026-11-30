using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class RecruitmentAssistantPipelineEndpoints
{
    public static void MapAssistantRecruitmentPipeline(this WebApplication app, Func<HttpContext, AuthUser> currentUser)
    {
        app.MapPost("/api/recruitment/document-roster/setup/pipeline", async
            (int clientId, RecruitmentAssistantPipelineChoice choice, HttpContext context, RecruitmentPipelineRepository repository) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            try { return Results.Ok(await repository.EnsureAssistantPipelineAsync(clientId, choice, currentUser(context))); }
            catch (UnauthorizedAccessException) { return Results.StatusCode(403); }
            catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
        });
    }
}
