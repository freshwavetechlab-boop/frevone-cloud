using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

internal static class EssActivationEndpoints
{
    private static readonly HashSet<string> AnonymousPaths = new(StringComparer.OrdinalIgnoreCase)
    {
        "/api/auth/ess-activation/request", "/api/auth/ess-activation/verify",
        "/api/auth/ess-activation/complete", "/api/auth/ess-activation/lookup-email"
    };

    internal static bool IsAnonymousRequest(HttpRequest request) =>
        HttpMethods.IsPost(request.Method) && AnonymousPaths.Contains(request.Path.Value ?? "");

    internal static void Map(WebApplication app)
    {
        app.MapPost("/api/auth/ess-activation/request", async (EssActivationEmailRequest request,
            AuthRepository repository, NotificationRepository notifications, HttpContext context) =>
            await ExecuteAsync(context, async () => Results.Ok(await repository.RequestEssActivationAsync(
                request.Email, context.Connection.RemoteIpAddress?.ToString() ?? "unknown", notifications, context.RequestAborted))));

        app.MapPost("/api/auth/ess-activation/verify", async (EssActivationVerifyRequest request,
            AuthRepository repository, HttpContext context) => await ExecuteAsync(context, async () =>
            {
                var result = await repository.VerifyEssActivationAsync(request,
                    context.Connection.RemoteIpAddress?.ToString() ?? "unknown", context.RequestAborted);
                return result is null ? Results.BadRequest(new { error = "The code is invalid or expired. Request a new code." }) : Results.Ok(result);
            }));

        app.MapPost("/api/auth/ess-activation/complete", async (EssActivationCompleteRequest request,
            AuthRepository repository, HttpContext context) => await ExecuteAsync(context, async () =>
            {
                if (string.IsNullOrWhiteSpace(request.Password) || request.Password.Trim().Length < 8 || request.Password.Length > 256)
                    return Results.BadRequest(new { error = "Use a password with 8 to 256 characters." });
                var result = await repository.CompleteEssActivationAsync(request,
                    context.Connection.RemoteIpAddress?.ToString() ?? "unknown", context.Request.Headers.UserAgent.ToString(), context.RequestAborted);
                return result is null ? Results.BadRequest(new { error = "This verification has expired or is no longer available. Start again." }) : Results.Ok(result);
            }));

        app.MapPost("/api/auth/ess-activation/lookup-email", async (EssActivationEmailLookupRequest request,
            AuthRepository repository, HttpContext context) => await ExecuteAsync(context, async () => Results.Ok(
                await repository.LookupEssActivationEmailAsync(request,
                    context.Connection.RemoteIpAddress?.ToString() ?? "unknown", context.RequestAborted))));
    }

    internal static async Task<IResult> ExecuteAsync(HttpContext context, Func<Task<IResult>> operation)
    {
        context.Response.Headers.CacheControl = "no-store";
        context.Response.Headers.Pragma = "no-cache";
        try { return await operation(); }
        catch (EssActivationRequestException error)
        {
            if (error.RetryAfterSeconds is int retryAfterSeconds)
                context.Response.Headers.RetryAfter = retryAfterSeconds.ToString(System.Globalization.CultureInfo.InvariantCulture);
            return Results.Json(new { error = error.Message, errorCode = error.ErrorCode, codeSent = false, retryAfterSeconds = error.RetryAfterSeconds },
                statusCode: error.StatusCode);
        }
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested)
        { return Results.StatusCode(499); }
        catch
        {
            // Do not include database, SMTP, identifiers or authentication secrets in public errors/logs.
            return Results.Json(new { error = "ESS email verification is temporarily unavailable. Please try again later.", codeSent = false }, statusCode: 503);
        }
    }
}
