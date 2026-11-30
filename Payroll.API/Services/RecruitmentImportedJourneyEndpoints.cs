using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class RecruitmentImportedJourneyEndpoints
{
    public static void MapImportedRecruitmentJourneys(this WebApplication app, Func<HttpContext, AuthUser> currentUser)
    {
        foreach (var apply in new[] { false, true })
            app.MapPost($"/api/recruitment/imported-journeys/{(apply ? "apply" : "preview")}", async
                (RecruitmentImportedJourneySelection request, RecruitmentPipelineRepository repository, HttpContext context) =>
            {
                context.Response.Headers.CacheControl = "private, no-store";
                try
                {
                    var user = currentUser(context);
                    return apply ? Results.Ok(await repository.ApplyImportedJourneysAsync(request, user))
                        : Results.Ok(await repository.PreviewImportedJourneysAsync(request, user));
                }
                catch (UnauthorizedAccessException) { return Results.StatusCode(403); }
                catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
            });
    }
}
