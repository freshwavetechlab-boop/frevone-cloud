using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class RecruitmentRosterSetupEndpoints
{
    public static void Map(WebApplication app, Func<HttpContext, AuthUser> currentUser)
    {
        app.MapPost("/api/recruitment/document-roster/setup/options", async
            (RecruitmentRosterSetupOptionsRequest request, RecruitmentDocumentRepository repository, HttpContext context) =>
        {
            context.Response.Headers.CacheControl = "private, no-store";
            try { return Results.Ok(await repository.RosterSetupOptionsAsync(request, currentUser(context))); }
            catch (UnauthorizedAccessException) { return Results.StatusCode(403); }
            catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
            catch (ArgumentException error) { return Results.BadRequest(new { error = error.Message }); }
        });
        foreach (var apply in new[] { false, true })
            app.MapPost($"/api/recruitment/document-roster/setup/{(apply ? "apply" : "preview")}", async
                (RecruitmentRosterSetupRequest request, RecruitmentDocumentRepository repository, RecruitmentPipelineRepository pipelines, HttpContext context) =>
            {
                context.Response.Headers.CacheControl = "private, no-store";
                try
                {
                    var user = currentUser(context);
                    return apply ? Results.Ok(await repository.ApplyRosterSetupAsync(request, user, pipelines))
                        : Results.Ok(await repository.PreviewRosterSetupAsync(request, user));
                }
                catch (UnauthorizedAccessException) { return Results.StatusCode(403); }
                catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
                catch (ArgumentException error) { return Results.BadRequest(new { error = error.Message }); }
            });
    }
}
