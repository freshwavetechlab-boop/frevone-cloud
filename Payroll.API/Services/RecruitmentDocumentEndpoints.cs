using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class RecruitmentDocumentEndpoints
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    public static void Map(WebApplication app, Func<HttpContext, AuthUser> currentUser)
    {
        var routes = app.MapGroup("/api/recruitment/document-roster").WithTags("Recruitment document roster");
        routes.AddEndpointFilter(async (context, next) =>
        {
            var user = currentUser(context.HttpContext);
            if (user.Id <= 0 || !user.IsActive || user.MustChangePassword) return Results.Unauthorized();
            var isClientSummary = HttpMethods.IsGet(context.HttpContext.Request.Method)
                && context.HttpContext.Request.Path.Equals("/api/recruitment/document-roster/client-summary", StringComparison.OrdinalIgnoreCase);
            if (!RecruitmentDocumentRepository.CanReadRosterForSummary(user)
                && !(isClientSummary && RecruitmentDocumentRepository.CanReadNativeOffersForSummary(user))) return Results.StatusCode(403);
            try { return await next(context); }
            catch (UnauthorizedAccessException) { return Results.StatusCode(403); }
            catch (Exception e) when (e is InvalidOperationException or RecruitmentDocumentCollectionValidationException or JsonException or InvalidDataException or ArgumentException or System.Xml.XmlException)
            { return Results.BadRequest(new { error = e is JsonException ? "The import settings are invalid." : e.Message }); }
        });
        routes.MapGet("/templates", async (RecruitmentDocumentRepository repository, int clientId, HttpContext context) =>
            Results.Ok(await repository.TemplatesAsync(clientId, currentUser(context))));
        routes.MapPost("/templates/ensure", async (RecruitmentDocumentRepository repository, int clientId, HttpContext context) =>
            Results.Ok(await repository.EnsureDefaultTemplateAsync(clientId, currentUser(context))));
        routes.MapGet("/rows", async (RecruitmentDocumentRepository repository, int clientId, HttpContext context) =>
            Results.Ok(await repository.RowsAsync(clientId, currentUser(context))));
        routes.MapDelete("/rows/{id:long}", async (RecruitmentDocumentRepository repository, int clientId, long id, HttpContext context) =>
        {
            if (!RecruitmentPermissions.CanHardDeleteOffers(currentUser(context))) return Results.StatusCode(403);
            return await repository.HardDeleteRowAsync(clientId, id, currentUser(context))
                ? Results.NoContent() : Results.NotFound(new { error = "The employee-list offer was already deleted or does not belong to this client." });
        }).WithRecruitmentDeletionReview("roster-offers", currentUser);
        routes.MapGet("/standard/template", async (RecruitmentDocumentRepository repository, int clientId, int templateId, string? sourceGroup, string? mode, HttpContext context) =>
            Results.Ok(await repository.StandardTemplateAsync(new RosterExchangeSettings { ClientId = clientId, TemplateId = templateId, SourceGroup = sourceGroup ?? "", Mode = mode ?? "Insert" }, currentUser(context))));
        routes.MapPost("/standard/preview", async (RecruitmentDocumentRepository repository, int clientId, HttpContext context) =>
        {
            var (file, name, settings) = await ReadStandardUpload(context);
            if (settings.ClientId != clientId) return Results.StatusCode(403);
            return Results.Ok(await repository.PreviewStandardTemplateAsync(file, name, settings, currentUser(context)));
        }).WithMetadata(new Microsoft.AspNetCore.Mvc.RequestSizeLimitAttribute(11 * 1024 * 1024));
        routes.MapPost("/standard/import", async (RecruitmentDocumentRepository repository, int clientId, HttpContext context) =>
        {
            var (file, name, settings) = await ReadStandardUpload(context);
            if (settings.ClientId != clientId) return Results.StatusCode(403);
            return Results.Ok(await repository.ImportStandardTemplateAsync(file, name, settings, currentUser(context)));
        }).WithMetadata(new Microsoft.AspNetCore.Mvc.RequestSizeLimitAttribute(11 * 1024 * 1024));
        routes.MapGet("/client-summary", async (RecruitmentDocumentRepository repository, HttpContext context) =>
            Results.Ok(await repository.ClientSummaryAsync(currentUser(context))));
        routes.MapGet("/simple-jds", async (RecruitmentDocumentRepository repository, int clientId, HttpContext context) =>
            Results.Ok(await repository.SimpleJdLinksAsync(clientId, currentUser(context))));
        routes.MapGet("/rows/{id:long}/simple-jd", async (RecruitmentDocumentRepository repository, int clientId, long id, HttpContext context) =>
        {
            var description = await repository.SimpleJdAsync(clientId, id, currentUser(context));
            return description is null ? Results.NotFound(new { error = "A current job description is not linked to this employee list row." }) : Results.Ok(description);
        });
        routes.MapPost("/rows/{id:long}/simple-jd", async (RecruitmentDocumentRepository repository, int clientId, long id, CreateRecruitmentRosterSimpleJd request, HttpContext context) =>
            Results.Ok(await repository.CreateSimpleJdAsync(clientId, id, request, currentUser(context))));
        routes.MapPost("/simple-jds", async (RecruitmentDocumentRepository repository, int clientId, CreateRecruitmentRosterSimpleJds request, HttpContext context) =>
            Results.Ok(await repository.CreateSimpleJdsAsync(clientId, request, currentUser(context))));
        routes.MapGet("/document-request-fields",async(RecruitmentDocumentCollectionRepository repository,int clientId,HttpContext context)=>
            Results.Ok(new {Items=await repository.GetCatalogAsync(clientId,currentUser(context))}));
        routes.MapPost("/mail-preview",async(RecruitmentDocumentRepository repository,int clientId,RecruitmentOfferMailRequest request,HttpContext context)=>
            Results.Ok(new {Items=await repository.PreviewOfferMailAsync(clientId,request,currentUser(context))}));
        routes.MapGet("/mail-compose",async(RecruitmentDocumentRepository repository,int clientId,HttpContext context)=>Results.Ok(await repository.OfferMailComposeAsync(clientId,currentUser(context))));
        routes.MapGet("/mail-recipients",async(CommunicationRepository repository,int clientId,HttpContext context)=>Results.Ok(new{items=await repository.RecruitmentMailRecipientsAsync(clientId,currentUser(context),context.Request.Query["search"],CommunicationMailboxEndpoints.ReadRecipientLimit(context),context.RequestAborted)}));
        routes.MapPost("/mail-drafts",async(RecruitmentDocumentRepository repository,int clientId,HttpContext context)=>Results.Ok(await repository.CreateOfferMailDraftAsync(clientId,currentUser(context))));
        routes.MapGet("/rows/{id:long}/conversation",async(RecruitmentDocumentRepository repository,int clientId,long id,HttpContext context)=>Results.Ok(await repository.OfferConversationAsync(clientId,id,currentUser(context))));
        routes.MapPost("/rows/{id:long}/conversation/reply",async(RecruitmentDocumentRepository repository,int clientId,long id,CommunicationConversationReplyRequest request,HttpContext context)=>Results.Ok(await repository.ReplyOfferConversationAsync(clientId,id,request,currentUser(context))));
        routes.MapGet("/rows/{id:long}/released-pdf",async(RecruitmentDocumentRepository repository,int clientId,long id,long releaseId,HttpContext context)=>
        {var result=await repository.ReleasedOfferPdfAsync(clientId,id,releaseId,currentUser(context));return Results.File(result.Bytes,"application/pdf",result.FileName);});
        routes.MapPost("/mail-jobs",async(RecruitmentDocumentRepository repository,int clientId,RecruitmentOfferMailRequest request,HttpContext context)=>
            Results.Ok(await repository.SubmitOfferMailAsync(clientId,request,currentUser(context))));
        routes.MapGet("/mail-jobs",async(RecruitmentDocumentRepository repository,int? clientId,HttpContext context)=>
            Results.Ok(new{Items=await repository.OwnOfferMailJobsAsync(currentUser(context),clientId)}));
        routes.MapPost("/mail-jobs/{id}/dismiss",async(RecruitmentDocumentRepository repository,int clientId,string id,HttpContext context)=>
        {await repository.DismissOfferMailJobAsync(clientId,id,currentUser(context));return Results.Ok(new{Ok=true});});
        routes.MapGet("/work-locations", async (RecruitmentDocumentRepository repository, int clientId, HttpContext context) =>
            Results.Ok(await repository.WorkLocationsAsync(clientId, currentUser(context))));
        routes.MapPost("/rows/work-location", async (RecruitmentDocumentRepository repository, int clientId, RecruitmentRosterWorkLocationSelection request, HttpContext context) =>
        { await repository.AssignWorkLocationAsync(clientId, request, currentUser(context)); return Results.NoContent(); });
        routes.MapGet("/signing-asset", async (RecruitmentDocumentRepository repository, int clientId, HttpContext context) =>
            Results.Ok(await repository.SigningAssetAsync(clientId, currentUser(context))));
        routes.MapPost("/signing-asset", async (RecruitmentDocumentRepository repository, int clientId, HttpContext context) =>
        {
            // Authorize before accepting or decoding any uploaded image bytes.
            var user = currentUser(context);
            if (!RecruitmentPermissions.Has(user, "recruitment.offer.manage")) return Results.StatusCode(403);
            if (!context.Request.HasFormContentType) throw new InvalidOperationException("Upload one PNG or JPEG signature and stamp image.");
            var form = await context.Request.ReadFormAsync(context.RequestAborted);
            var file = form.Files.GetFile("file");
            if (form.Files.Count != 1 || file is null || file.Length is < 1 or > DocumentSigningImage.MaximumBytes) throw new InvalidOperationException("Upload one PNG or JPEG image of up to 2 MB.");
            using var stream = new MemoryStream(); await file.CopyToAsync(stream, context.RequestAborted);
            return Results.Ok(await repository.SaveSigningAssetAsync(clientId, stream.ToArray(), file.FileName, user));
        }).WithMetadata(new Microsoft.AspNetCore.Mvc.RequestSizeLimitAttribute(3 * 1024 * 1024));
        routes.MapDelete("/signing-asset", async (RecruitmentDocumentRepository repository, int clientId, HttpContext context) =>
        { await repository.DeleteSigningAssetAsync(clientId, currentUser(context)); return Results.NoContent(); });
        routes.MapGet("/rows/{id:long}/preview-pdf", async (RecruitmentDocumentRepository repository, int clientId, long id, bool? applySignature, string? revision, HttpContext context) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            return Results.File(await repository.PreviewCurrentOfferAsync(clientId, id, applySignature ?? false, revision, currentUser(context)), "application/pdf");
        });
        routes.MapPost("/rows/{id:long}/release", async (RecruitmentDocumentRepository repository, int clientId, long id, bool? applySignature, string? revision, HttpContext context) =>
        {
            var result = await repository.ReleaseAsync(clientId, id, applySignature ?? true, currentUser(context), revision);
            context.Response.Headers.Append("Access-Control-Expose-Headers", "Content-Disposition");
            return Results.File(result.Bytes, "application/pdf", result.FileName);
        });
        routes.MapPost("/releases/preflight", async (RecruitmentDocumentRepository repository, int clientId, RecruitmentRosterReleaseSelection request, HttpContext context) =>
            Results.Ok(await repository.PreflightReleaseAsync(clientId, request, currentUser(context))));
        routes.MapPost("/releases", async (RecruitmentDocumentRepository repository, int clientId, RecruitmentRosterReleaseSelection request, HttpContext context) =>
        {
            var result = await repository.ReleaseZipAsync(clientId, request, currentUser(context));
            context.Response.Headers.Append("Access-Control-Expose-Headers", "Content-Disposition");
            return Results.File(result.Bytes, "application/zip", result.FileName);
        });
        routes.MapPost("/inspect", async (RecruitmentDocumentRepository repository, HttpContext context) =>
        {
            var (file, name, settings) = await ReadUpload(context);
            return Results.Ok(await repository.InspectAsync(file, name, settings.ClientId, settings.TemplateId, settings.HeaderRow, currentUser(context)));
        }).WithMetadata(new Microsoft.AspNetCore.Mvc.RequestSizeLimitAttribute(11 * 1024 * 1024));
        routes.MapPost("/preview", async (RecruitmentDocumentRepository repository, HttpContext context) =>
        {
            var (file, name, settings) = await ReadUpload(context);
            return Results.Ok(await repository.PreviewAsync(file, name, settings, currentUser(context)));
        }).WithMetadata(new Microsoft.AspNetCore.Mvc.RequestSizeLimitAttribute(11 * 1024 * 1024));
        routes.MapPost("/import", () => Results.BadRequest(new { error = "Employee-list insertion now requires the standard template. Refresh the page and use Import employee list; for existing profiles use Update Corrected Version." }));
        routes.MapPut("/rows/{id:long}", async (RecruitmentDocumentRepository repository, int clientId, long id, RecruitmentRosterEdit request, HttpContext context) =>
        { await repository.EditAsync(clientId, id, request, currentUser(context)); return Results.NoContent(); });
        routes.MapPost("/rows/{id:long}/draft", async (RecruitmentDocumentRepository repository, int clientId, long id, HttpContext context) =>
        {
            var result = await repository.GenerateAsync(clientId, id, currentUser(context));
            context.Response.Headers.Append("Access-Control-Expose-Headers", "Content-Disposition");
            return Results.File(result.Bytes, "application/pdf", result.FileName);
        });
        routes.MapPost("/drafts", async (RecruitmentDocumentRepository repository, int clientId, DocumentDraftSelection request, HttpContext context) =>
        {
            var result = await repository.GenerateZipAsync(clientId, request.Ids ?? [], currentUser(context));
            context.Response.Headers.Append("Access-Control-Expose-Headers", "Content-Disposition");
            return Results.File(result.Bytes, "application/zip", result.FileName);
        });
    }
    private static async Task<(byte[] Bytes, string FileName, RecruitmentRosterImport Settings)> ReadUpload(HttpContext context)
    {
        if (!context.Request.HasFormContentType) throw new InvalidOperationException("Upload the employee workbook with its reviewed import settings.");
        var form = await context.Request.ReadFormAsync(context.RequestAborted);
        var file = form.Files.GetFile("file") ?? throw new InvalidOperationException("The employee workbook is missing.");
        if (form.Files.Count != 1 || file.Length is < 1 or > 10 * 1024 * 1024 || form["settings"].ToString().Length > 64000)
            throw new InvalidOperationException("Upload one .xlsx workbook of up to 10 MB.");
        var settings = JsonSerializer.Deserialize<RecruitmentRosterImport>(form["settings"].ToString(), Json) ?? throw new InvalidOperationException("Import settings are missing.");
        using var output = new MemoryStream(); await file.CopyToAsync(output, context.RequestAborted);
        return (output.ToArray(), file.FileName, settings);
    }
    public sealed record DocumentDraftSelection(List<long>? Ids);
    private static async Task<(byte[] Bytes, string Name, RosterExchangeSettings Settings)> ReadStandardUpload(HttpContext context)
    {
        if (!context.Request.HasFormContentType) throw new InvalidOperationException("Upload the completed standard workbook.");
        var form = await context.Request.ReadFormAsync(context.RequestAborted);
        var file = form.Files.GetFile("file");
        if (form.Files.Count != 1 || file is null || file.Length is < 1 or > 10 * 1024 * 1024 || form["settings"].ToString().Length > 64000)
            throw new InvalidOperationException("Upload one standard .xlsx workbook of up to 10 MB.");
        var settings = JsonSerializer.Deserialize<RosterExchangeSettings>(form["settings"].ToString(), Json) ?? throw new InvalidOperationException("Import settings are missing.");
        using var stream = new MemoryStream(); await file.CopyToAsync(stream, context.RequestAborted);
        return (stream.ToArray(), file.FileName, settings);
    }
}
