using System.Net;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentRepository
{
    private async Task<string> DocumentPortalBaseUrlAsync(MySqlConnection db, MySqlTransaction tx, int clientId)
    {
        if (publicPortalUrls is not null) return await publicPortalUrls.ResolveClientBaseUrlAsync(clientId, db, tx);
        var subdomain = await db.ExecuteScalarAsync<string?>("SELECT Subdomain FROM clients WHERE Id=@Id AND IsActive=TRUE LIMIT 1", new { Id = clientId }, tx);
        return PublicPortalUrlResolver.BuildClientBaseUrl(subdomain, configuration["TenantDomains:RootDomain"]);
    }

    private static async Task EnsureMailSchemaAsync(MySqlConnection db)
    {
        await db.ExecuteAsync("""
CREATE TABLE IF NOT EXISTS recruitment_document_mail_jobs (
 Id CHAR(32) PRIMARY KEY,ClientId INT NOT NULL,ActorUserId INT NOT NULL,Fingerprint CHAR(64) NOT NULL,
 ClientName VARCHAR(255) NOT NULL,CreatedBy VARCHAR(190) NOT NULL,CreatedAtUtc DATETIME(6) NOT NULL,
 DismissedAtUtc DATETIME(6) NULL,ItemsJson JSON NOT NULL,INDEX IX_roster_mail_owner(ActorUserId,ClientId,CreatedAtUtc));
CREATE TABLE IF NOT EXISTS recruitment_document_mail_deliveries (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,ClientId INT NOT NULL,RosterId BIGINT NOT NULL,ReleaseId BIGINT NOT NULL,
 QueueId BIGINT NULL,Recipient VARCHAR(254) NOT NULL,DeliveryKey CHAR(64) NOT NULL,PdfHash CHAR(64) NOT NULL,
 FileName VARCHAR(180) NOT NULL,CreatedAt DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
 UNIQUE KEY UX_roster_mail_queue(QueueId),INDEX IX_roster_mail_delivery(ClientId,DeliveryKey,Id));
INSERT IGNORE INTO notification_templates(Code,Name,SubjectTemplate,BodyTemplate,IsHtml,IsActive)
VALUES('RECRUITMENT_OFFER_SEND_DEFAULT','Released offer letter','Offer letter - {{candidateName}} - {{clientName}}',
 '<p>Dear {{candidateName}},</p><p>Please find your released offer letter attached.</p><p>Offer reference: <strong>{{offerNumber}}</strong><br>Client / institute: {{workLocation}}<br>Date of joining: {{joiningDate}}</p><p>Regards,<br>{{organizationName}}</p>',TRUE,TRUE);
""");
        foreach(var column in new[]{"CcJson","BccJson","AttachmentIdsJson"})
            if(await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='recruitment_document_mail_deliveries' AND COLUMN_NAME=@Column",new{Column=column})==0)
                await db.ExecuteAsync($"ALTER TABLE recruitment_document_mail_deliveries ADD COLUMN `{column}` JSON NULL");
    }

    private static void MailAccess(AuthUser user,int? clientId=null)
    {
        if(user.Id<=0 || !user.IsActive || user.MustChangePassword || !RecruitmentPermissions.Has(user,"recruitment.offer.issue")) throw new UnauthorizedAccessException();
        if(clientId.HasValue) IssueAccess(user,clientId.Value);
    }

    public async Task MigrateOfferMailAsync()
    {
        await using var db=Db();await db.OpenAsync();await EnsureMailSchemaAsync(db);
        await CommunicationRepository.EnsureRecruitmentMailSchemaAsync(db);
        await CommunicationRepository.BackfillRecruitmentMailHistoryAsync(db);
    }

    public async Task<List<RecruitmentOfferMailItem>> PreviewOfferMailAsync(int clientId,RecruitmentOfferMailRequest request,AuthUser user)
    {
        MailAccess(user,clientId);ValidateIds(request.Ids);ValidateUpdatedSend(request);
        _=CommunicationRepository.NormalizeOfferCompose(request.Compose);
        await using var db=Db();await db.OpenAsync();await EnsureAsync(db);
        await using var tx=await db.BeginTransactionAsync();
        await db.ExecuteScalarAsync<int>("SELECT Id FROM clients WHERE Id=@Id AND IsActive=TRUE FOR UPDATE",new{Id=clientId},tx);
        return await ReviewReleaseAndEmailAsync(db,tx,clientId,request,user);
    }

    public async Task<RecruitmentOfferMailJob> SubmitOfferMailAsync(int clientId,RecruitmentOfferMailRequest request,AuthUser user)
    {
        MailAccess(user,clientId);ValidateIds(request.Ids);ValidateUpdatedSend(request);
        var compose=CommunicationRepository.NormalizeOfferCompose(request.Compose);
        if(!Guid.TryParse(request.RequestId,out var requestId)) throw new InvalidOperationException("Supply a unique request ID for this send action.");
        if(request.ReleaseIds is null || request.ReleaseIds.Count!=request.Ids.Count || request.Ids.Any(id=>!request.ReleaseIds.ContainsKey(id.ToString())))
            throw new InvalidOperationException("Review the selected released letters before sending.");
        if(request.ReleaseBeforeSend && (request.Revisions is null || request.Revisions.Count!=request.Ids.Count || request.Ids.Any(id=>!request.Revisions.ContainsKey(id.ToString()))))
            throw new InvalidOperationException("Review the current offer details before emailing.");
        if(request.DocumentRequests is null || request.DocumentRequests.Any(document=>document is null))
            throw new InvalidOperationException("Select the documents to request before sending offer letters.");
        if(documentCollections is not null)
            await documentCollections.ValidateSelectionsAsync(clientId,request.DocumentRequests,user);
        var id=requestId.ToString("N");
        var fingerprint=request.ReleaseBeforeSend
            ?Hash(JsonSerializer.Serialize(new{ClientId=clientId,Ids=request.Ids.Order().ToArray(),request.RetryFailed,ReleaseIds=request.ReleaseIds.OrderBy(pair=>pair.Key).ToArray(),DocumentRequests=request.DocumentRequests?.OrderBy(document=>document.FieldConfigurationId).ToArray(),Compose=compose,request.ReleaseBeforeSend,request.ApplySignature,Revisions=request.Revisions!.OrderBy(pair=>pair.Key).ToArray()},Json))
            :Hash(JsonSerializer.Serialize(new{ClientId=clientId,Ids=request.Ids.Order().ToArray(),request.RetryFailed,ReleaseIds=request.ReleaseIds.OrderBy(pair=>pair.Key).ToArray(),DocumentRequests=request.DocumentRequests?.OrderBy(document=>document.FieldConfigurationId).ToArray(),Compose=compose},Json));
        if (request.SendUpdated) fingerprint = Hash(fingerprint + "|updated-offer");
        await using var db=Db();await db.OpenAsync();await EnsureAsync(db);
        await CommunicationRepository.EnsureRecruitmentMailSchemaAsync(db);
        if(documentCollections is not null) await RecruitmentDocumentCollectionRepository.EnsureSchemaAsync(db);
        await using var tx=await db.BeginTransactionAsync();
        var clientName=await db.ExecuteScalarAsync<string>("SELECT Name FROM clients WHERE Id=@Id AND IsActive=TRUE FOR UPDATE",new{Id=clientId},tx)
            ?? throw new InvalidOperationException("Select an active client.");
        var previous=await db.QuerySingleOrDefaultAsync<StoredRosterMailJob>("SELECT * FROM recruitment_document_mail_jobs WHERE Id=@Id FOR UPDATE",new{Id=id},tx);
        if(previous is not null)
        {
            if(previous.ActorUserId!=user.Id || previous.ClientId!=clientId || previous.Fingerprint!=fingerprint) throw new InvalidOperationException("This send request was already used for another selection. Refresh before sending again.");
            var restored=JsonSerializer.Deserialize<List<RecruitmentOfferMailItem>>(previous.ItemsJson,Json) ?? [];
            await RequireMailLocationsAsync(db,clientId,restored,user,tx);
            return await BuildStoredMailJobAsync(db,previous,tx);
        }
        var items=await ReviewReleaseAndEmailAsync(db,tx,clientId,request,user);
        if(request.ReleaseBeforeSend)
        {
            foreach(var item in items.Where(item=>item.Status=="Ready"))
                if(item.ReleaseId.GetValueOrDefault()!=request.ReleaseIds[item.RosterId.ToString()] || item.Revision!=request.Revisions![item.RosterId.ToString()])
                    throw new InvalidOperationException("An offer changed after review. Refresh the email preview before sending.");
            if(items.Any(item=>item.Status is not("Ready" or "Skipped")))
                throw new InvalidOperationException("One or more offers need attention. Refresh the email preview and review the listed details before sending.");
            var releaseIds=items.Where(item=>item.Status=="Ready"&&item.NeedsRelease).Select(item=>item.RosterId).ToList();
            if(releaseIds.Count>0)
            {
                await ReleaseDocumentsInTransactionAsync(db,tx,clientId,new(){Ids=releaseIds,ApplySignature=request.ApplySignature,Revisions=request.Revisions},user);
                items=await ReviewOfferMailAsync(db,tx,clientId,request,user);
                if(items.Any(item=>item.Status is not("Ready" or "Skipped")))
                    throw new InvalidOperationException("The current offer could not be released for email. Refresh and review its details before sending.");
            }
        }
        var attachmentIds=items.Any(item=>item.Status=="Ready")?await CommunicationRepository.ResolveOfferDraftAttachmentsAsync(db,tx,compose.DraftId,clientId,user.Id):[];
        if(!request.ReleaseBeforeSend && items.Any(item=>item.ReleaseId.GetValueOrDefault()!=request.ReleaseIds[item.RosterId.ToString()]))
            throw new InvalidOperationException("A released letter changed after review. Refresh the email preview before sending.");
        NotificationTemplate? template=null;
        if(items.Any(item=>item.Status=="Ready"))
        {
            if(documentCollections is null) throw new InvalidOperationException("Document collection is unavailable. Please retry after the service is configured.");
            if(request.DocumentRequests is not {Count:>0}) throw new InvalidOperationException("Select the documents to request before sending offer letters.");
            _=RecruitmentDocumentCollectionMail.BuildUploadUrl(await DocumentPortalBaseUrlAsync(db,tx,clientId),"configuration-check");
            if(configuration.GetValue<bool>("OutboundDelivery:Suppressed")) throw new InvalidOperationException("Outbound delivery is suppressed for this application instance.");
            if(await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM notification_smtp_settings WHERE Id=1 AND IsEnabled=TRUE AND DeliveryPaused=FALSE AND Host<>'' AND FromEmail<>''",transaction:tx)!=1)
                throw new InvalidOperationException("Email delivery is not configured or is paused. Review Settings > Notifications.");
            template=await db.QuerySingleOrDefaultAsync<NotificationTemplate>("SELECT * FROM notification_templates WHERE Code='RECRUITMENT_OFFER_SEND_DEFAULT' AND IsActive=TRUE",transaction:tx);
            if(template is null || string.IsNullOrWhiteSpace(template.SubjectTemplate) || string.IsNullOrWhiteSpace(template.BodyTemplate)) throw new InvalidOperationException("Configure the active RECRUITMENT_OFFER_SEND_DEFAULT email template in Settings > Notifications.");
            template.SubjectTemplate=compose.Subject??template.SubjectTemplate;
            template.BodyTemplate=compose.Body??template.BodyTemplate;
            if(compose.Body is not null)template.IsHtml=true;
        }
        var organizationName=await db.ExecuteScalarAsync<string>("SELECT Name FROM organizations ORDER BY Id LIMIT 1",transaction:tx) ?? "";
        foreach(var item in items.Where(item=>item.Status=="Ready"))
        {
            var recipients=CommunicationRepository.OfferComposeForRecipient(compose,item.Email);
            var release=await db.QuerySingleAsync<RosterMailRelease>("SELECT Id ReleaseId,RosterId,PdfHash,FileName,OfferNumber,InputsHash,TemplateHash,LocationHash FROM recruitment_document_roster_releases WHERE Id=@Id AND ClientId=@ClientId",new{Id=item.ReleaseId,ClientId=clientId},tx);
            var row=await db.QuerySingleAsync<RecruitmentDocumentRosterRow>("""
SELECT r.CandidateId,COALESCE(input.ValuesJson,CAST(r.ValuesJson AS CHAR)) ValuesJson
FROM recruitment_document_roster r LEFT JOIN recruitment_document_offer_render_inputs input ON input.ReleaseId=@ReleaseId AND input.ClientId=r.ClientId
WHERE r.Id=@Id AND r.ClientId=@ClientId
""",new{Id=item.RosterId,ClientId=clientId,item.ReleaseId},tx);
            var firstName=await db.ExecuteScalarAsync<string>("SELECT FirstName FROM recruitment_candidates WHERE Id=@Id AND ClientId=@ClientId",new{Id=row.CandidateId,ClientId=clientId},tx)??"";
            var values=ReadValues(row.ValuesJson);
            var location=await ActiveLocationAsync(db,clientId,item.WorkLocationId!.Value,tx);
            var content=NotificationRepository.PrepareReleasedOfferEmail(template!,item,clientName,location.Name,organizationName,release.OfferNumber,values.GetValueOrDefault("joiningDate",""),values.GetValueOrDefault("positionTitle",""),firstName);
            var documentToken=await documentCollections!.EnsureLinkAsync(db,tx,clientId,row.CandidateId,item.Email,user.Id,rosterId:item.RosterId,documentRequests:request.DocumentRequests);
            content=(content.Subject,RecruitmentDocumentCollectionMail.AppendUploadLink(content.BodyHtml,RecruitmentDocumentCollectionMail.BuildUploadUrl(await DocumentPortalBaseUrlAsync(db,tx,clientId),documentToken)));
            var checkedContent=CommunicationRepository.NormalizeOfferCompose(new(){Subject=content.Subject,Body=content.BodyHtml});
            content=(checkedContent.Subject!,checkedContent.Body!);
            var delivery=await db.ExecuteScalarAsync<long>("""
INSERT INTO recruitment_document_mail_deliveries(ClientId,RosterId,ReleaseId,Recipient,DeliveryKey,PdfHash,FileName,CcJson,BccJson,AttachmentIdsJson)
VALUES(@ClientId,@RosterId,@ReleaseId,@Email,@Key,@PdfHash,@FileName,@CcJson,@BccJson,@AttachmentIdsJson);SELECT LAST_INSERT_ID();
""",new{ClientId=clientId,item.RosterId,item.ReleaseId,item.Email,Key=OfferDeliveryKey(item.ReleaseId!.Value,item.Email),release.PdfHash,release.FileName,CcJson=JsonSerializer.Serialize(recipients.Cc),BccJson=JsonSerializer.Serialize(recipients.Bcc),AttachmentIdsJson=JsonSerializer.Serialize(attachmentIds)},tx);
            var queueId=await db.ExecuteScalarAsync<long>("""
INSERT INTO notification_queue(RuleId,EventCode,ResourceType,ResourceId,ClientId,ToJson,CcJson,BccJson,Subject,BodyHtml,Status)
VALUES(NULL,@EventCode,'RecruitmentRosterOffer',@ResourceId,@ClientId,@ToJson,@CcJson,@BccJson,@Subject,@BodyHtml,@Status);SELECT LAST_INSERT_ID();
""",new{EventCode=NotificationRepository.RosterOfferEvent,ResourceId=delivery.ToString(),ClientId=clientId,ToJson=JsonSerializer.Serialize(new[]{item.Email}),CcJson=JsonSerializer.Serialize(recipients.Cc),BccJson=JsonSerializer.Serialize(recipients.Bcc),content.Subject,content.BodyHtml,Status=NotificationRepository.RosterOfferPending},tx);
            await db.ExecuteAsync("UPDATE recruitment_document_mail_deliveries SET QueueId=@QueueId WHERE Id=@Id AND ClientId=@ClientId",new{QueueId=queueId,Id=delivery,ClientId=clientId},tx);
            foreach(var attachmentId in attachmentIds)
                await db.ExecuteAsync("INSERT INTO notification_queue_attachments(QueueId,EntityAttachmentId) VALUES(@QueueId,@AttachmentId)",new{QueueId=queueId,AttachmentId=attachmentId},tx);
            item.ConversationId=await CommunicationRepository.RecordRecruitmentMailAsync(db,tx,clientId,row.CandidateId,item.RosterId,null,queueId,item.Email,content.Subject,content.BodyHtml,user.Id,recipients,attachmentIds,item.ReleaseId);
            item.QueueId=queueId;item.Status="Queued";item.Message="Offer email queued. Delivery continues in the background.";
        }
        if(items.Any(item=>item.QueueId.HasValue))await CommunicationRepository.ConsumeOfferDraftAsync(db,tx,compose.DraftId,clientId,user.Id);
        var stored=new StoredRosterMailJob{Id=id,ClientId=clientId,ActorUserId=user.Id,Fingerprint=fingerprint,ClientName=clientName,CreatedBy=user.DisplayName,CreatedAtUtc=DateTime.UtcNow,ItemsJson=JsonSerializer.Serialize(items,Json)};
        await db.ExecuteAsync("INSERT INTO recruitment_document_mail_jobs(Id,ClientId,ActorUserId,Fingerprint,ClientName,CreatedBy,CreatedAtUtc,ItemsJson) VALUES(@Id,@ClientId,@ActorUserId,@Fingerprint,@ClientName,@CreatedBy,@CreatedAtUtc,@ItemsJson)",stored,tx);
        await tx.CommitAsync();return await BuildStoredMailJobAsync(db,stored);
    }

    private static string OfferDeliveryKey(long releaseId,string email)=>Hash(releaseId+"|"+email.Trim().ToLowerInvariant());

    private static void ValidateUpdatedSend(RecruitmentOfferMailRequest request)
    {
        if (request.SendUpdated && (!request.ReleaseBeforeSend || request.Ids.Count != 1))
            throw new InvalidOperationException("Email an updated offer from its individual employee row.");
    }

    private static async Task<List<RecruitmentOfferMailItem>> ReviewOfferMailAsync(MySqlConnection db,MySqlTransaction tx,int clientId,RecruitmentOfferMailRequest request,AuthUser user)
    {
        var rows=(await db.QueryAsync<RecruitmentDocumentRosterRow>("""
SELECT r.*,CAST(r.ValuesJson AS CHAR) ValuesJson,c.CandidateCode,TRIM(CONCAT(c.FirstName,' ',c.LastName)) CandidateName,c.Email,c.Phone,c.ProfileStatus,COALESCE(r.EmployeeId,c.EmployeeId) EmployeeId
FROM recruitment_document_roster r JOIN recruitment_candidates c ON c.Id=r.CandidateId AND c.ClientId=r.ClientId
WHERE r.ClientId=@ClientId AND r.Id IN @Ids ORDER BY r.Id
""",new{ClientId=clientId,request.Ids},tx)).ToList();
        await RecruitmentEmployeeMasterSync.ApplyAsync(db, rows, tx);
        var locations=await RecruitmentAccessScope.WorkLocationsAsync(db,user,clientId,tx);
        if(rows.Count!=request.Ids.Count || rows.Any(row=>!CanSeeLocation(user,row.WorkLocationId,locations))) throw new UnauthorizedAccessException();
        var clientName=await db.ExecuteScalarAsync<string>("SELECT Name FROM clients WHERE Id=@Id",new{Id=clientId},tx) ?? "";
        var organizationName=await db.ExecuteScalarAsync<string>("SELECT Name FROM organizations ORDER BY Id LIMIT 1",transaction:tx) ?? "";
        var items=new List<RecruitmentOfferMailItem>();
        foreach(var row in rows)
        {
            var item=new RecruitmentOfferMailItem{RosterId=row.Id,WorkLocationId=row.WorkLocationId,CandidateCode=row.CandidateCode,CandidateName=row.CandidateName,Email=row.Email,Revision=RowRevision(row.ValuesJson,row.WorkLocationId)};items.Add(item);
            var release=await db.QueryFirstOrDefaultAsync<RosterMailRelease>("SELECT Id ReleaseId,RosterId,InputsHash,TemplateHash,LocationHash,SignatureHash FROM recruitment_document_roster_releases WHERE RosterId=@Id AND ClientId=@ClientId ORDER BY ReleasedAt DESC,Id DESC LIMIT 1",new{row.Id,ClientId=clientId},tx);
            item.ReleaseId=release?.ReleaseId;
            item.ReleasedSignatureHash=release?.SignatureHash??"";
            if(!ExcelPayslipRepository.TryEmail(row.Email,out var recipient))
            {item.Status="Missing email";item.Message="Add one valid candidate email address before emailing the offer.";continue;}
            item.Email=recipient;
            var previous=release is null?null:await PreviousRosterMailAsync(db,tx,clientId,OfferDeliveryKey(release.ReleaseId,recipient));
            var location=locations.FirstOrDefault(location=>location.Id==row.WorkLocationId);
            var template=await db.QuerySingleOrDefaultAsync<RecruitmentTemplate>("SELECT * FROM recruitment_templates WHERE Id=@Id AND ClientId IN (0,@ClientId) AND IsActive=TRUE",new{Id=row.TemplateId,ClientId=clientId},tx);
            var values=ReadValues(row.ValuesJson);if(location is not null)ApplyLocationValues(values,location);
            PrepareReleaseValues(row,values,clientName,organizationName,row.OfferNumber);
            var isCurrent = release is not null && location is not null && row.ProfileStatus!="Archived" && template is not null
                && Hash(SerializeValues(values))==release.InputsHash && Hash(template.BodyTemplate)==release.TemplateHash
                && Hash(JsonSerializer.Serialize(location,Json))==release.LocationHash;
            // A queued message holds its offer version until it finishes. A
            // previously sent version does not block an explicit corrected send.
            if ((!request.SendUpdated || isCurrent || previous is not null && IsOfferPending(previous.Status))
                && ApplyPreviousRosterMail(item,previous,request.RetryFailed)) continue;
            if(!isCurrent)
            {item.Status="Not released";item.Message="Check the current offer details before emailing.";continue;}
            item.Status="Ready";item.Message="Ready to email the offer letter.";
        }
        return items;
    }

    public async Task<List<RecruitmentOfferMailJob>> OwnOfferMailJobsAsync(AuthUser user,int? clientId=null)
    {
        MailAccess(user,clientId);await using var db=Db();await db.OpenAsync();await EnsureAsync(db);
        var jobs=await db.QueryAsync<StoredRosterMailJob>("SELECT * FROM recruitment_document_mail_jobs WHERE ActorUserId=@Actor AND (@ClientId IS NULL OR ClientId=@ClientId) ORDER BY CreatedAtUtc DESC LIMIT 100",new{Actor=user.Id,ClientId=clientId});
        var result=new List<RecruitmentOfferMailJob>();
        foreach(var job in jobs)
        {
            try{IssueAccess(user,job.ClientId);await RequireMailLocationsAsync(db,job.ClientId,JsonSerializer.Deserialize<List<RecruitmentOfferMailItem>>(job.ItemsJson,Json) ?? [],user);}
            catch(UnauthorizedAccessException){continue;}
            var summary=await BuildStoredMailJobAsync(db,job);if(!clientId.HasValue)summary.Items=[];result.Add(summary);
        }
        return result;
    }

    public async Task DismissOfferMailJobAsync(int clientId,string id,AuthUser user)
    {
        MailAccess(user,clientId);if(!Guid.TryParseExact(id,"N",out _))throw new InvalidOperationException("Email job not found.");
        await using var db=Db();await db.OpenAsync();await EnsureAsync(db);await using var tx=await db.BeginTransactionAsync();
        var job=await db.QuerySingleOrDefaultAsync<StoredRosterMailJob>("SELECT * FROM recruitment_document_mail_jobs WHERE Id=@Id AND ClientId=@ClientId AND ActorUserId=@Actor FOR UPDATE",new{Id=id,ClientId=clientId,Actor=user.Id},tx) ?? throw new UnauthorizedAccessException();
        await RequireMailLocationsAsync(db,clientId,JsonSerializer.Deserialize<List<RecruitmentOfferMailItem>>(job.ItemsJson,Json) ?? [],user,tx);
        if(!(await BuildStoredMailJobAsync(db,job,tx)).IsComplete)throw new InvalidOperationException("An ongoing email job cannot be dismissed.");
        await db.ExecuteAsync("UPDATE recruitment_document_mail_jobs SET DismissedAtUtc=UTC_TIMESTAMP(6) WHERE Id=@Id",new{Id=id},tx);await tx.CommitAsync();
    }

    private static async Task RequireMailLocationsAsync(MySqlConnection db,int clientId,List<RecruitmentOfferMailItem> items,AuthUser user,MySqlTransaction? tx=null)
    {
        var locations=await RecruitmentAccessScope.WorkLocationsAsync(db,user,clientId,tx);
        if(items.Any(item=>!CanSeeLocation(user,item.WorkLocationId,locations)))throw new UnauthorizedAccessException();
    }

    private static async Task<RecruitmentOfferMailJob> BuildStoredMailJobAsync(MySqlConnection db,StoredRosterMailJob stored,MySqlTransaction? tx=null)
    {
        var items=JsonSerializer.Deserialize<List<RecruitmentOfferMailItem>>(stored.ItemsJson,Json) ?? [];
        var ids=items.Where(item=>item.QueueId.HasValue).Select(item=>item.QueueId!.Value).ToArray();
        var queues=ids.Length==0 ? [] : (await db.QueryAsync<RosterMailQueue>("SELECT * FROM notification_queue WHERE ClientId=@ClientId AND Id IN @Ids AND EventCode=@Event AND ResourceType='RecruitmentRosterOffer'",new{stored.ClientId,Ids=ids,Event=NotificationRepository.RosterOfferEvent},tx)).ToArray();
        var logs=ids.Length==0 ? [] : (await db.QueryAsync<NotificationLog>("SELECT * FROM notification_logs WHERE QueueId IN @Ids AND EventCode=@Event AND ResourceType='RecruitmentRosterOffer' ORDER BY CreatedAt DESC,Id DESC",new{Ids=ids,Event=NotificationRepository.RosterOfferEvent},tx)).ToArray();
        return BuildOfferMailJob(stored.Id,stored.ClientId,stored.ClientName,stored.CreatedBy,stored.CreatedAtUtc,stored.DismissedAtUtc,items,queues,logs);
    }

    internal static bool IsOfferPending(string status)=>status is NotificationRepository.RosterOfferPending or NotificationRepository.RosterOfferRetry or "Processing" or "Sending";
    private static bool IsOfferRecipient(string json,string email)
    {
        try{var recipients=JsonSerializer.Deserialize<string[]>(json);return recipients is {Length:1} && recipients[0].Equals(email,StringComparison.OrdinalIgnoreCase);}
        catch(JsonException){return false;}
    }
    internal static RecruitmentOfferMailJob BuildOfferMailJob(string id,int clientId,string clientName,string actor,DateTime created,DateTime? dismissed,List<RecruitmentOfferMailItem> items,IEnumerable<RosterMailQueue> queues,IEnumerable<NotificationLog> logs)
    {
        var summary=new RecruitmentOfferMailJob{Id=id,ClientId=clientId,ClientName=clientName,CreatedBy=actor,CreatedAtUtc=DateTime.SpecifyKind(created,DateTimeKind.Utc),DismissedAtUtc=dismissed is null?null:DateTime.SpecifyKind(dismissed.Value,DateTimeKind.Utc),Total=items.Count,Items=items};
        var lookup=queues.ToDictionary(queue=>queue.Id);var processing=false;var oldProcessing=false;
        foreach(var item in items)
        {
            if(item.QueueId.HasValue)
            {
                summary.TotalEmails++;
                if(!lookup.TryGetValue(item.QueueId.Value,out var queue) || queue.ClientId!=clientId || queue.EventCode!=NotificationRepository.RosterOfferEvent || queue.ResourceType!="RecruitmentRosterOffer" || !IsOfferRecipient(queue.ToJson,item.Email)){item.Status="Unknown";item.Message="Queued delivery could not be verified.";}
                else
                {
                    var history=logs.Where(log=>log.QueueId==queue.Id && log.ResourceId==queue.ResourceId && log.Recipient.Equals(item.Email,StringComparison.OrdinalIgnoreCase)).OrderByDescending(log=>log.CreatedAt).ThenByDescending(log=>log.Id).ToArray();
                    var sent=history.FirstOrDefault(log=>log.Status=="Sent");
                    var accepted=queue.SentAt.HasValue || sent is not null || queue.Status=="Sent";
                    if(accepted)
                    {
                        summary.AcceptedEmails++;
                        var archive=history.FirstOrDefault(log=>log.Status.StartsWith("SentCopy",StringComparison.Ordinal) && sent is not null && log.ProviderMessageId==sent.ProviderMessageId && log.CreatedAt>=sent.CreatedAt);
                        item.SentCopyStatus=archive?.Status[8..] ?? "Unknown";
                        if(item.SentCopyStatus=="Saved")summary.SentCopySavedEmails++;else summary.SentCopyUnverifiedEmails++;
                        var report=history.FirstOrDefault(log=>log.Status is "Bounced" or "Deferred" or "Delivered" && sent is not null && log.ProviderMessageId==sent.ProviderMessageId && log.CreatedAt>=sent.CreatedAt);
                        item.DeliveryStatus=report?.Status ?? "";if(item.DeliveryStatus=="Delivered")summary.DeliveredEmails++;
                    }
                    item.Status=item.DeliveryStatus=="Bounced"?"Failed":item.DeliveryStatus=="Deferred"?"Unknown":accepted?"Sent":queue.Status=="Cancelled"?"Skipped":IsOfferPending(queue.Status)?"Queued":queue.Status=="Failed"?"Failed":"Unknown";
                    item.Message=accepted?item.DeliveryStatus=="Bounced"?"SMTP accepted the email, but a bounce was received. Review the address before retrying.":"SMTP accepted the email. Sent-folder copy and recipient delivery are tracked separately.":queue.ErrorMessage;
                    processing|=queue.Status is "Processing" or "Sending";
                    oldProcessing|=queue.Status is "Processing" or "Sending" && queue.CreatedAt<DateTime.UtcNow.AddMinutes(-30);
                }
            }
            switch(item.Status){case "Sent":summary.Sent++;break;case "Queued":summary.Queued++;break;case "Failed":summary.Failed++;break;case "Missing email":summary.MissingEmail++;break;case "Not released":summary.NotReleased++;break;case "Skipped":summary.Skipped++;break;default:summary.Unknown++;break;}
        }
        summary.Completed=summary.Total-summary.Queued;summary.PercentComplete=summary.Total==0?100:(int)(100m*summary.Completed/summary.Total);summary.IsComplete=summary.Queued==0;
        summary.Status=oldProcessing || summary.Failed+summary.MissingEmail+summary.NotReleased+summary.Unknown+summary.SentCopyUnverifiedEmails>0?"Needs attention":summary.IsComplete?"Completed":processing?"Processing":"Queued";
        summary.Message=oldProcessing?"An older email is still processing. Review its notification log before retrying; delivery may already have occurred.":summary.IsComplete?"Email processing finished. Review failed, missing-email or unreleased rows separately. SMTP acceptance is not proof of recipient delivery.":"Offer email delivery continues in the background. You may leave this page.";
        return summary;
    }

    private sealed class StoredRosterMailJob
    {
        public string Id{get;set;}="";public int ClientId{get;set;}public int ActorUserId{get;set;}public string Fingerprint{get;set;}="";public string ClientName{get;set;}="";public string CreatedBy{get;set;}="";public DateTime CreatedAtUtc{get;set;}public DateTime? DismissedAtUtc{get;set;}public string ItemsJson{get;set;}="[]";
    }
    private sealed class RosterMailRelease
    {
        public long ReleaseId{get;set;}public long RosterId{get;set;}public string InputsHash{get;set;}="";public string TemplateHash{get;set;}="";public string LocationHash{get;set;}="";public string SignatureHash{get;set;}="";public string PdfHash{get;set;}="";public string FileName{get;set;}="";public string OfferNumber{get;set;}="";
    }
    internal class RosterMailQueue : NotificationQueueItem { public DateTime? LastSentAt{get;set;} }
}
