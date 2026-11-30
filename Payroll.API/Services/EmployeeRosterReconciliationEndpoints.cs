using System.Data;
using Microsoft.AspNetCore.Mvc;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class EmployeeRosterReconciliationEndpoints
{
    public static void MapEmployeeRosterReconciliation(this WebApplication app)
    {
        var routes = app.MapGroup("/api/employees/roster-reconciliation");
        routes.AddEndpointFilter(async (context, next) =>
        {
            context.HttpContext.Response.Headers.CacheControl = "no-store";
            try { return await next(context); }
            catch (UnauthorizedAccessException) { return Results.StatusCode(403); }
            catch (DBConcurrencyException error) { return Results.Conflict(new { error = error.Message }); }
            catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
            catch (InvalidDataException) { return Results.BadRequest(new { error = "The employee workbook could not be read. Upload a valid exported Excel or CSV employee list." }); }
            catch (MySqlConnector.MySqlException) { return Results.Json(new { error = "The client roster could not be verified. Refresh the list comparison before retrying." }, statusCode: 503); }
        });
        routes.MapPost("/preview", async ([FromForm] EmployeeRosterPreviewRequest request, EmployeeRepository repository, HttpContext context) =>
            context.Items["User"] is AuthUser actor && EmployeeRepository.CanManageClientRoster(actor, request.ClientId)
                ? Results.Ok(await repository.PreviewClientRosterAsync(request, actor)) : Results.StatusCode(403))
            .DisableAntiforgery().WithMetadata(new RequestSizeLimitAttribute(26_000_000)).WithName("PreviewClientEmployeeRoster");
        routes.MapPost("/resign", async (EmployeeRosterResignationRequest request, EmployeeRepository repository, HttpContext context) =>
            context.Items["User"] is AuthUser actor && EmployeeRepository.CanManageClientRoster(actor, request.ClientId)
                ? Results.Ok(await repository.ResignMissingClientRosterAsync(request, actor)) : Results.StatusCode(403))
            .WithName("ResignReviewedMissingClientEmployees");
    }
}
