using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class CommunicationMailboxNotificationEndpoints
{
    public static void Map(WebApplication app, Func<HttpContext, AuthUser> currentUser)
    {
        app.MapGet("/api/communication/mail-notifications", async (CommunicationRepository repository, HttpContext context) =>
        {
            var user = currentUser(context);
            if (user.Id <= 0 || !user.IsActive || user.MustChangePassword) return Results.Unauthorized();
            if (!CommunicationRepository.CanReadMailboxNotifications(user)) return Results.StatusCode(403);
            int Number(string key, int fallback) => string.IsNullOrEmpty(context.Request.Query[key]) ? fallback
                : int.TryParse(context.Request.Query[key], out var parsed) ? parsed : -1;
            try { return Results.Ok(await repository.MailboxNotificationsAsync(user, Number("offset", 0), Number("limit", 20), context.RequestAborted)); }
            catch (UnauthorizedAccessException) { return Results.StatusCode(403); }
            catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
        });
    }
}
