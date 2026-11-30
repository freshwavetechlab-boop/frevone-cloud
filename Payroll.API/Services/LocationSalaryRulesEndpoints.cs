using Microsoft.AspNetCore.Mvc;
using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class LocationSalaryRulesEndpoints
{
    public static void Map(WebApplication app, Func<HttpContext, AuthUser> currentUser, Func<HttpContext, int, bool> canAccessClient)
    {
        var routes = app.MapGroup("/api/clients/{clientId:int}/location-salary-rules")
            .WithMetadata(new RequestSizeLimitAttribute(1_500_000));
        routes.AddEndpointFilter(async (context, next) =>
        {
            context.HttpContext.Response.Headers.CacheControl = "no-store";
            try { return await next(context); }
            catch (UnauthorizedAccessException) { return Results.StatusCode(403); }
            catch (System.Data.DBConcurrencyException error) { return Results.Conflict(new { error = error.Message }); }
            catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
            catch (JsonException) { return Results.BadRequest(new { error = "The location salary-rule configuration could not be read. No changes were saved." }); }
            catch (MySqlConnector.MySqlException) { return Results.Json(new { error = "Location salary rules could not be verified. Reload the configuration before retrying." }, statusCode: 503); }
        });
        routes.MapGet("", async (int clientId, LocationSalaryRulesRepository repository, HttpContext context) =>
        {
            var actor = currentUser(context);
            if (!canAccessClient(context, clientId) || !LocationSalaryRules.CanRead(actor, clientId)) return Results.StatusCode(403);
            return Results.Ok(await repository.GetAsync(clientId, actor));
        }).WithName("GetClientLocationSalaryRules").WithOpenApi();
        routes.MapPut("", async (int clientId, SaveLocationSalaryRulesRequest request, LocationSalaryRulesRepository repository, HttpContext context) =>
        {
            var actor = currentUser(context);
            if (!canAccessClient(context, clientId) || !LocationSalaryRules.CanManage(actor, clientId)) return Results.StatusCode(403);
            return Results.Ok(await repository.SaveAsync(clientId, request, actor));
        }).WithName("SaveClientLocationSalaryRules").WithOpenApi();
    }
}
