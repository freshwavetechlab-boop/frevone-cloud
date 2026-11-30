using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class EssProfileDocumentEndpoints
{
    public static void MapEssProfileDocuments(this WebApplication app, Func<HttpContext, AuthUser> currentUser)
    {
        app.MapGet("/api/ess/profile/documents", async (HttpContext context, IServiceProvider services) =>
        {
            context.Response.Headers.CacheControl = "private, no-store";
            var user = currentUser(context);
            if (!AttachmentRepository.CanUseEmployeeProfileDocuments(user))
                return Results.StatusCode(StatusCodes.Status403Forbidden);
            var result = await services.GetRequiredService<AttachmentRepository>().GetEmployeeProfileDocumentsAsync(user);
            return result is null ? Results.NotFound() : Results.Ok(result);
        })
        .WithName("GetEssProfileDocuments")
        .WithOpenApi();
    }
}
