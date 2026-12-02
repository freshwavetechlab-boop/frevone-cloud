using Microsoft.AspNetCore.Mvc;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class CommunicationMailboxEndpoints
{
    internal static bool CanPreviewMailboxAttachment(string type)=>type.ToLowerInvariant() is "application/pdf" or "image/png" or "image/jpeg" or "image/gif" or "image/webp" or "text/plain";
    public static void Map(WebApplication app,Func<HttpContext,AuthUser> currentUser)
    {
        MapWorkspace(app.MapGroup("/api/communication/mailbox"),null,currentUser);
        MapWorkspace(app.MapGroup("/api/recruitment/document-roster/rows/{recordId:long}/mailbox"),"Roster",currentUser);
        MapWorkspace(app.MapGroup("/api/recruitment/offers/{recordId:long}/mailbox"),"Offer",currentUser);
        MapWorkspace(app.MapGroup("/api/employees/{recordId:long}/mailbox"),"Employee",currentUser);
        CommunicationMailboxNotificationEndpoints.Map(app,currentUser);
    }

    private static void MapWorkspace(RouteGroupBuilder routes,string? type,Func<HttpContext,AuthUser> currentUser)
    {
        routes.WithTags("Communication mail workspace");
        routes.AddEndpointFilter(async(context,next)=>
        {
            var user=currentUser(context.HttpContext);
            if(user.Id<=0||!user.IsActive||user.MustChangePassword)return Results.Unauthorized();
            if(type is null&&!CommunicationRepository.CanUseGlobalMailbox(user))return Results.StatusCode(403);
            try{return await next(context);}
            catch(UnauthorizedAccessException){return Results.StatusCode(403);}
            catch(Exception error)when(error is InvalidOperationException or ArgumentException or System.Text.Json.JsonException)
            {return Results.BadRequest(new{error=error.Message});}
        });
        async Task<CommunicationMailboxScope?> Scope(CommunicationRepository repository,HttpContext context)
        {
            if(type is null)return null;
            if(!long.TryParse(context.Request.RouteValues["recordId"]?.ToString(),out var id)||!int.TryParse(context.Request.Query["clientId"],out var client))throw new UnauthorizedAccessException();
            return await repository.ResolveMailboxScopeAsync(type,id,client,currentUser(context));
        }
        routes.MapGet("/setup",async(CommunicationRepository repository,HttpContext context)=>Results.Ok(await repository.MailboxSetupAsync(currentUser(context),await Scope(repository,context),context.RequestAborted)));
        routes.MapGet("/messages",async(CommunicationRepository repository,HttpContext context)=>Results.Ok(await repository.ListMailboxAsync(currentUser(context),ReadQuery(context.Request.Query),await Scope(repository,context),context.RequestAborted)));
        if (type == "Employee") routes.MapGet("/ess-link", async (CommunicationRepository repository, HttpContext context) =>
            Results.Ok(await repository.EmployeeEssLinkDeliveryAsync(currentUser(context), (await Scope(repository, context))!, context.RequestAborted)));
        routes.MapGet("/messages/{source}/{id:long}",async(CommunicationRepository repository,string source,long id,HttpContext context)=>Results.Ok(await repository.MailboxMessageAsync(currentUser(context),source,id,await Scope(repository,context))));
        routes.MapGet("/threads/{threadKey}",async(CommunicationRepository repository,string threadKey,HttpContext context)=>Results.Ok(await repository.MailboxThreadAsync(currentUser(context),threadKey,await Scope(repository,context))));
        routes.MapPatch("/messages/{source}/{id:long}/state",async(CommunicationRepository repository,string source,long id,CommunicationMailboxStateRequest request,HttpContext context)=>
        {await repository.MailboxStateAsync(currentUser(context),source,id,request,await Scope(repository,context));return Results.Ok(new{ok=true});});
        if (type != "Employee")
        {
            routes.MapGet("/recipients",async(CommunicationRepository repository,HttpContext context)=>Results.Ok(new{items=await repository.MailboxRecipientsAsync(currentUser(context),context.Request.Query["search"],ReadRecipientLimit(context),await Scope(repository,context),context.RequestAborted)}));
            routes.MapPost("/drafts",async(CommunicationRepository repository,CreateCommunicationMailboxDraft request,HttpContext context)=>Results.Ok(await repository.CreateMailboxDraftAsync(currentUser(context),request,await Scope(repository,context))));
            routes.MapGet("/drafts/{id:long}",async(CommunicationRepository repository,long id,HttpContext context)=>Results.Ok(await repository.GetMailboxDraftAsync(currentUser(context),id,await Scope(repository,context))));
            routes.MapPut("/drafts/{id:long}",async(CommunicationRepository repository,long id,SaveCommunicationMailboxDraft request,HttpContext context)=>Results.Ok(await repository.SaveMailboxDraftAsync(currentUser(context),id,request,await Scope(repository,context))));
            routes.MapDelete("/drafts/{id:long}",async(CommunicationRepository repository,long id,HttpContext context)=>{await repository.DiscardMailboxDraftAsync(currentUser(context),id,await Scope(repository,context));return Results.NoContent();});
            routes.MapDelete("/drafts/{id:long}/attachments/{contentKey}",async(CommunicationRepository repository,long id,string contentKey,HttpContext context)=>{await repository.RemoveMailboxDraftAttachmentAsync(currentUser(context),id,contentKey,await Scope(repository,context));return Results.NoContent();});
            routes.MapPost("/drafts/{id:long}/send",async(CommunicationRepository repository,long id,SendCommunicationMailboxDraft request,HttpContext context)=>Results.Ok(await repository.SendMailboxDraftAsync(currentUser(context),id,request,await Scope(repository,context))));
        }
        routes.MapGet("/messages/{source}/{id:long}/attachments/{contentKey}/content",async(CommunicationRepository repository,AttachmentRepository attachments,string source,long id,string contentKey,HttpContext context)=>
        {
            var result=await repository.MailboxContentAsync(currentUser(context),source,id,contentKey,attachments,context.RequestAborted,await Scope(repository,context));
            return (IResult)new MailboxContentResult(result.Bytes,result.Handle,result.FileName,result.ContentType);
        });
        routes.MapPost("/messages/Incoming/{id:long}/retry-files",async(CommunicationRepository repository,NotificationRepository notifications,long id,HttpContext context)=>
        {
            var scope=await Scope(repository,context);await repository.MailboxMessageAsync(currentUser(context),"Incoming",id,scope);
            if(scope is null)return Results.Ok(await notifications.RetryIncomingMailFilesAsync(id,currentUser(context),context.RequestAborted));
            return Results.Ok(await notifications.RetryIncomingMailFilesTrustedAsync(id,scope,context.RequestAborted));
        });
        if(type is null)routes.MapPost("/sync",async(CommunicationRepository repository,NotificationRepository notifications,HttpContext context)=>
        {
            try
            {
                var count=await notifications.SyncIncomingMailAsync(context.RequestAborted,true);
                await repository.RefreshMailboxIndexAsync();return Results.Ok(new{ok=true,count,message="Incoming mail refreshed from the existing Email settings."});
            }
            catch(Exception error)when(error is not OperationCanceledException){return Results.BadRequest(new{error="Incoming mail could not be refreshed. Check the saved Email settings and IMAP connection.",detail=error is InvalidOperationException?error.Message:null});}
        });
    }

    private static CommunicationMailboxQuery ReadQuery(IQueryCollection query)
    {
        int Integer(string key,int fallback)=>string.IsNullOrWhiteSpace(query[key])?fallback:int.TryParse(query[key],out var parsed)?parsed:throw new InvalidOperationException($"Choose a valid {key}.");
        bool Boolean(string key)=>string.IsNullOrWhiteSpace(query[key])?false:bool.TryParse(query[key],out var parsed)?parsed:throw new InvalidOperationException($"Choose a valid {key} filter.");
        string? Text(string key)=>string.IsNullOrWhiteSpace(query[key])?null:query[key].ToString();
        return new(){Folder=Text("folder")??"Inbox",Page=Integer("page",1),PageSize=Integer("pageSize",25),Search=Text("search"),UnreadOnly=Boolean("unreadOnly"),StarredOnly=Boolean("starredOnly"),FromDate=Text("fromDate"),ToDate=Text("toDate"),Status=Text("status")};
    }
    internal static int ReadRecipientLimit(HttpContext context)=>string.IsNullOrWhiteSpace(context.Request.Query["limit"])?25:int.TryParse(context.Request.Query["limit"],out var limit)?limit:throw new InvalidOperationException("Choose a valid recipient limit.");

    private sealed class MailboxContentResult(byte[]? bytes,AttachmentFileHandle? handle,string name,string contentType):IResult
    {
        public async Task ExecuteAsync(HttpContext context)
        {
            context.Response.ContentType=contentType;context.Response.Headers.XContentTypeOptions="nosniff";
            context.Response.Headers.ContentSecurityPolicy="default-src 'none'; sandbox";
            context.Response.Headers.ContentDisposition=new System.Net.Http.Headers.ContentDispositionHeaderValue(CanPreviewMailboxAttachment(contentType)?"inline":"attachment"){FileNameStar=Path.GetFileName(name).Replace("\r","").Replace("\n","")}.ToString();
            if(bytes is not null){context.Response.ContentLength=bytes.Length;await context.Response.Body.WriteAsync(bytes,context.RequestAborted);return;}
            if(handle is null)throw new InvalidOperationException("The saved attachment is unavailable.");
            await using(handle)await handle.Stream.CopyToAsync(context.Response.Body,context.RequestAborted);
        }
    }
}
