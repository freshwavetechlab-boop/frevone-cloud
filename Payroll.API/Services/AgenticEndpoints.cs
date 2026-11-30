using Payroll.API.Models;

namespace Payroll.API.Services;

public static class AgenticEndpoints
{
    public static void MapAgenticSuggestions(this WebApplication app, Func<HttpContext, AuthUser> currentUser)
    {
        app.MapPost("/api/agentic/suggestions", async (AgenticSuggestionRequest request, AgenticSuggestionService service, HttpContext context) =>
        {
            context.Response.Headers.CacheControl = "private, no-store";
            try { return Results.Ok(await service.SuggestAsync(request, currentUser(context), context.RequestAborted)); }
            catch (UnauthorizedAccessException) { return Results.StatusCode(403); }
            catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
        });
    }
}
