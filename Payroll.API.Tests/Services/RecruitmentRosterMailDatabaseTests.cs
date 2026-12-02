using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Security.Cryptography;
using Dapper;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Logging.Abstractions;
using MimeKit;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;
using PdfSharp.Pdf.IO;

namespace Payroll.API.Tests.Services;

public sealed class RecruitmentRosterMailDatabaseTests
{
    private sealed class IsolatedFactAttribute : FactAttribute
    {
        public IsolatedFactAttribute(){if(Environment.GetEnvironmentVariable("FREVO_ROSTER_TEST_DB") is null)Skip="Explicit isolated localhost roster test database required.";}
    }

    private static string OfferPageContent(byte[] bytes)
    {
        using var document = PdfReader.Open(new MemoryStream(bytes), PdfDocumentOpenMode.Import);
        return string.Join('\n', document.Pages.Cast<PdfSharp.Pdf.PdfPage>()
            .Select(page => Encoding.Latin1.GetString(page.Contents.CreateSingleContent().Stream.UnfilteredValue)));
    }

    [IsolatedFact]
    public async Task Release_waits_for_explicit_import_and_mail_is_durable_deduplicated_scoped_and_attaches_the_released_pdf()
    {
        var connection=Environment.GetEnvironmentVariable("FREVO_ROSTER_TEST_DB")!;
        var parsed=new MySqlConnectionStringBuilder(connection);
        Assert.Equal("127.0.0.1",parsed.Server);Assert.Equal((uint)33319,parsed.Port);Assert.Equal("roster_mail_test",parsed.Database);
        var config=new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string,string?>{{"ConnectionStrings:Default",connection},{"OutboundDelivery:Suppressed","false"},{"PublicPortal:BaseUrl","https://careers.example.invalid"}}).Build();
        await using var db=new MySqlConnection(connection);await db.OpenAsync();
        var token=Guid.NewGuid().ToString("N")[..10];
        var client=await db.ExecuteScalarAsync<int>("INSERT INTO clients(Name,Code,IsActive) VALUES(@Name,@Code,TRUE);SELECT LAST_INSERT_ID();",new{Name="Offer test "+token,Code="TEST"+token});
        var location=await db.ExecuteScalarAsync<int>("INSERT INTO worklocations(Name,ClientId,City,State,IsActive) VALUES('Synthetic institute',@Client,'Test city','Test state',TRUE);SELECT LAST_INSERT_ID();",new{Client=client});
        var user=new AuthUser{Id=1,IsActive=true,DisplayName="Synthetic sender",ClientAccessMode="Selected",AssignedClientIds=[client],RecruitmentScopeMode="Client",Permissions=["recruitment.offer.issue","recruitment.offer.manage","employees.manage"]};
        var collections=new RecruitmentDocumentCollectionRepository(config,null!,new EphemeralDataProtectionProvider());await collections.InitializeAsync();
        await new CommunicationRepository(config,new EphemeralDataProtectionProvider(),[],NullLogger<CommunicationRepository>.Instance).InitializeAsync();
        var documentRequests=(await collections.GetCatalogAsync(client,user)).Select(field=>new RecruitmentRequestedDocument{FieldConfigurationId=field.FieldConfigurationId,Required=true}).ToList();
        var repository=new RecruitmentDocumentRepository(config,null!,new(),collections);await repository.RowsAsync(client,user);
        var layout=new RecruitmentDocumentLayout { Inputs=[new(){Key="joiningDate",Label="Date of joining",Type="date",Required=true}],Sections=Enumerable.Range(0,8).Select(_=>new DocumentSection{Elements=[new(){X=65,Y=150,Width=460,Height=30,Text="{{candidateName}} {{joiningDate.date}} {{offerNumber}}"}]}).ToList() };
        layout.Sections[4].Elements.Add(new(){Kind="signature",X=65,Y=230,Width=220,Height=40,Text="[Signature & Stamp of Signatory]"});
        var body=LayoutDocumentPdfService.Marker+JsonSerializer.Serialize(layout,new JsonSerializerOptions(JsonSerializerDefaults.Web));
        var template=await db.ExecuteScalarAsync<int>("INSERT INTO recruitment_templates(ClientId,TemplateCode,TemplateName,TemplateType,BodyTemplate,IsActive) VALUES(@ClientId,@Code,'Synthetic offer','Offer Letter',@Body,TRUE);SELECT LAST_INSERT_ID();",new{ClientId=client,Code=token,Body=body});
        async Task<long> AddRow(string name,string email,int rowNumber,string joining="2026-11-02")
        {
            var code="SYNTH-"+token+"-"+rowNumber;
            var candidate=await db.ExecuteScalarAsync<long>("INSERT INTO recruitment_candidates(CandidateCode,ClientId,FirstName,LastName,Email,Phone,PreferredLocationsJson,CreatedByUserId) VALUES(@Code,@ClientId,@Name,'',@Email,'','[]',1);SELECT LAST_INSERT_ID();",new{Code=code,ClientId=client,Name=name,Email=email});
            var values=JsonSerializer.Serialize(new Dictionary<string,string>{{"joiningDate",joining},{"monthlyGross","50000"},{"positionTitle","Researcher"}});
            return await db.ExecuteScalarAsync<long>("INSERT INTO recruitment_document_roster(ClientId,CandidateId,TemplateId,WorkLocationId,SourceGroup,SourceFileName,SourceFileHash,SourceSheetName,SourceRow,TemplateHash,ValuesJson,SourceValuesJson,CreatedByUserId,UpdatedByUserId) VALUES(@ClientId,@CandidateId,@TemplateId,@Location,'Synthetic','synthetic.xlsx',@Hash,'Employees',@Row,@Hash,@Json,@Json,1,1);SELECT LAST_INSERT_ID();",new{ClientId=client,CandidateId=candidate,TemplateId=template,Location=location,Hash=new string('a',64),Row=rowNumber,Json=values});
        }
        var rowId=await AddRow("Synthetic Person","one@example.invalid",1);
        await repository.SaveSigningAssetAsync(client,RecruitmentDocumentSigningTests.SyntheticPng(),"synthetic.png",user);
        var release=await repository.ReleaseAsync(client,rowId,true,user);
        Assert.Null(Assert.Single(await repository.RowsAsync(client,user)).EmployeeId);
        Assert.Equal(1,(await repository.AcceptSelectedRosterOffersAsync(client,[rowId],user)).Accepted);
        Assert.Equal(1,(await repository.ImportSelectedRosterJoiningCandidatesAsync(client,[rowId],user)).Imported);
        var releasedRows=await repository.RowsAsync(client,user);var row=Assert.Single(releasedRows);Assert.True(row.EmployeeId>0);Assert.Equal(row.CandidateCode,row.EmployeeCode);
        Assert.Equal(0,await db.ExecuteScalarAsync<decimal>("SELECT AnnualCtc FROM employees WHERE Id=@Id",new{Id=row.EmployeeId}));
        Assert.Equal("2026-11-02",await db.ExecuteScalarAsync<string>("SELECT DateOfJoining FROM employees WHERE Id=@Id",new{Id=row.EmployeeId}));
        Assert.Equal(OfferPageContent(release.Bytes),OfferPageContent((await repository.ReleaseAsync(client,rowId,true,user)).Bytes));
        Assert.Equal(1,await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM employees WHERE ClientId=@Client",new{Client=client}));
        // A second release does not hire; explicit accepted import reuses the same master.
        var duplicate=await AddRow("Synthetic Person","one@example.invalid",2);await repository.ReleaseAsync(client,duplicate,true,user);
        Assert.Equal(1,(await repository.AcceptSelectedRosterOffersAsync(client,[duplicate],user)).Accepted);
        Assert.Equal(1,(await repository.ImportSelectedRosterJoiningCandidatesAsync(client,[duplicate],user)).Imported);
        Assert.Equal(1,await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM employees WHERE ClientId=@Client",new{Client=client}));
        var missing=await AddRow("Missing Email","",3);await repository.ReleaseAsync(client,missing,true,user);
        var unreleased=await AddRow("Unreleased Person","unreleased@example.invalid",4);
        var selection=new RecruitmentOfferMailRequest{Ids=[rowId,missing,unreleased],DocumentRequests=documentRequests};
        var preview=await repository.PreviewOfferMailAsync(client,selection,user);
        Assert.Equal("Ready",preview.Single(item=>item.RosterId==rowId).Status);Assert.Equal("Missing email",preview.Single(item=>item.RosterId==missing).Status);Assert.Equal("Not released",preview.Single(item=>item.RosterId==unreleased).Status);
        await using var smtp=new SyntheticSmtp();
        await db.ExecuteAsync("UPDATE notification_smtp_settings SET IsEnabled=TRUE,DeliveryPaused=FALSE,Host='127.0.0.1',Port=@Port,UserName='',Password='',EnableSsl=FALSE,FromEmail='test@example.invalid',FromName='Synthetic sender',ImapEnabled=FALSE WHERE Id=1",new{smtp.Port});
        selection.RequestId=Guid.NewGuid().ToString();selection.ReleaseIds=preview.ToDictionary(item=>item.RosterId.ToString(),item=>item.ReleaseId??0);
        selection.Compose=new(){Cc=["hr@example.invalid"],Bcc=["audit@example.invalid"],Subject="Offer for {{candidateName}}",Body="<p>Dear {{candidateFirstName}}, your {{positionTitle}} offer is attached.</p>"};
        var job=await repository.SubmitOfferMailAsync(client,selection,user);Assert.Equal(1,job.Queued);Assert.Equal(1,job.MissingEmail);Assert.Equal(1,job.NotReleased);
        var conversation=await repository.OfferConversationAsync(client,rowId,user);Assert.NotNull(conversation);Assert.Null(conversation.EmployeeId);Assert.Equal(rowId,conversation.RosterId);Assert.Equal(["hr@example.invalid"],Assert.Single(conversation.Messages).CcAddresses);Assert.Equal(job.Items.Single(item=>item.QueueId.HasValue).QueueId,Assert.Single(conversation.Messages).EmailQueueId);
        var restored=await repository.SubmitOfferMailAsync(client,selection,user);Assert.Equal(job.Id,restored.Id);Assert.Equal(job.Items[0].QueueId,restored.Items[0].QueueId);
        Assert.Equal(1,await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_document_mail_deliveries WHERE ClientId=@Client",new{Client=client}));
        await Assert.ThrowsAsync<InvalidOperationException>(()=>repository.DismissOfferMailJobAsync(client,job.Id,user));
        var worker=new NotificationRepository(config,null!,null!,NullLogger<NotificationRepository>.Instance);
        Assert.Equal(1,await worker.ProcessPendingAsync(CancellationToken.None,job.Items.Single(item=>item.QueueId.HasValue).QueueId));
        using var message=await smtp.Message;
        Assert.Equal("hr@example.invalid",Assert.Single(message.Cc.Mailboxes).Address);
        Assert.Equal("[\"audit@example.invalid\"]",await db.ExecuteScalarAsync<string>("SELECT CAST(BccJson AS CHAR) FROM notification_queue WHERE Id=@Id",new{Id=job.Items.Single(item=>item.QueueId.HasValue).QueueId}));
        Assert.Contains("https://careers.example.invalid/candidate-documents/",message.HtmlBody);
        Assert.Contains("Dear Synthetic Person, your Researcher offer",message.HtmlBody);Assert.DoesNotContain("{{",message.HtmlBody);
        var attachment=Assert.IsType<MimePart>(Assert.Single(message.Attachments));using var decoded=new MemoryStream();attachment.Content.DecodeTo(decoded);Assert.Equal(OfferPageContent(release.Bytes),OfferPageContent(decoded.ToArray()));Assert.Equal("one@example.invalid",Assert.Single(message.To.Mailboxes).Address);
        var completed=Assert.Single(await repository.OwnOfferMailJobsAsync(user,client));Assert.Equal(1,completed.Sent);Assert.Equal(1,completed.AcceptedEmails);Assert.True(completed.IsComplete);Assert.Equal(1,completed.SentCopyUnverifiedEmails);
        Assert.Equal(OfferPageContent(release.Bytes),OfferPageContent((await repository.ReleasedOfferPdfAsync(client,rowId,selection.ReleaseIds[rowId.ToString()],user)).Bytes));
        // Migrating an old durable receipt creates only history, with the actual original queue/timestamps.
        var originalQueue=job.Items.Single(item=>item.QueueId.HasValue).QueueId!.Value;
        await db.ExecuteAsync("DELETE FROM employee_communication_messages WHERE ConversationId=@Id;DELETE FROM employee_communication_conversations WHERE Id=@Id",new{Id=conversation.Id});
        var queueCount=await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM notification_queue");
        await CommunicationRepository.BackfillRecruitmentMailHistoryAsync(db,client,rowId);await CommunicationRepository.BackfillRecruitmentMailHistoryAsync(db,client,rowId);
        conversation=await repository.OfferConversationAsync(client,rowId,user);Assert.NotNull(conversation);var historical=Assert.Single(conversation.Messages);Assert.Equal(originalQueue,historical.EmailQueueId);Assert.Equal("Sent",historical.Status);Assert.Null(historical.FromAddress);
        Assert.Equal(queueCount,await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM notification_queue"));
        // TA drafts are actor/client-bound. The same reply click queues exactly once and consumes its draft.
        var draft=await repository.CreateOfferMailDraftAsync(client,user);Assert.True(draft.AttachmentFieldConfigurationId>0);
        var temporaryFiles=Path.GetFullPath(Path.Combine(Path.GetTempPath(),"frevo-offer-mail-"+token));Directory.CreateDirectory(temporaryFiles);
        var frozenBytes=Encoding.ASCII.GetBytes("%PDF-1.7\nFrozen extra attachment, original bytes.");
        var frozenPath=Path.Combine(temporaryFiles,"frozen.pdf");await File.WriteAllBytesAsync(frozenPath,frozenBytes);
        var storageId=await db.ExecuteScalarAsync<long>("INSERT INTO attachment_storage_servers(server_code,server_name,storage_type,base_path,is_read_enabled,is_write_enabled,is_active) VALUES(@Code,'Synthetic local storage','MountedFileSystem',@Path,TRUE,TRUE,TRUE);SELECT LAST_INSERT_ID();",new{Code="MAIL_TEST_"+token,Path=temporaryFiles});
        var frozenPublicId=Guid.NewGuid();
        var frozenId=await db.ExecuteScalarAsync<long>(@"INSERT INTO entity_attachments(public_id,client_id,attachment_attribute_id,field_configuration_id,storage_server_id,entity_type,entity_id,original_file_name,stored_file_name,storage_key,file_extension,detected_mime_type,file_size_bytes,sha256_hash,uploaded_by_user_id)
SELECT @PublicId,@Client,attachment_attribute_id,id,@Storage,'EMPLOYEE_COMMUNICATION_DRAFT',@Draft,'frozen.pdf','frozen.pdf','frozen.pdf','pdf','application/pdf',@Length,@Hash,1 FROM attachment_field_configurations WHERE id=@Field;SELECT LAST_INSERT_ID();",new{PublicId=frozenPublicId.ToString(),Client=client,Storage=storageId,Draft=draft.Id,Length=frozenBytes.Length,Hash=Convert.ToHexString(SHA256.HashData(frozenBytes)).ToLowerInvariant(),Field=draft.AttachmentFieldConfigurationId});
        var environment=new SyntheticEnvironment{ContentRootPath=temporaryFiles};var storage=new AttachmentStorageService(null!,environment,config,null!);
        var attachmentRepository=new AttachmentRepository(config,environment,new PortableIntegrationCredentialProtector(config,new EphemeralDataProtectionProvider(),NullLogger<PortableIntegrationCredentialProtector>.Instance),storage,null!,NullLogger<AttachmentRepository>.Instance);
        await using(var wrongOwnerTx=await db.BeginTransactionAsync())
        {await Assert.ThrowsAsync<InvalidOperationException>(()=>CommunicationRepository.ResolveOfferDraftAttachmentsAsync(db,wrongOwnerTx,draft.Id,client,9999));}
        var replyRequest=new CommunicationConversationReplyRequest{Subject="Offer clarification",Body="<p>Please confirm receipt.</p>",Cc=["hr@example.invalid"],DraftId=draft.Id,IdempotencyKey=Guid.NewGuid().ToString("N")};
        var replied=await repository.ReplyOfferConversationAsync(client,rowId,replyRequest,user);var replyQueue=replied.Messages.Last().EmailQueueId!.Value;
        await db.ExecuteAsync("UPDATE entity_attachments SET is_current=FALSE WHERE id=@Id",new{Id=frozenId});
        Assert.Equal(frozenPublicId,Assert.Single((await repository.OfferConversationAsync(client,rowId,user))!.Messages.Last().Attachments).PublicId);
        Assert.NotNull((await attachmentRepository.GetForContentAsync(frozenPublicId,user,"PREVIEW","local","test")).Attachment);
        var wrongClient=new AuthUser{Id=1,IsActive=true,ClientAccessMode="Selected",AssignedClientIds=[client+10000],Permissions=["recruitment.offer.issue"]};
        Assert.Null((await attachmentRepository.GetForContentAsync(frozenPublicId,wrongClient,"PREVIEW","local","test")).Attachment);
        var wrongLocation=new AuthUser{Id=1,IsActive=true,ClientAccessMode="Selected",AssignedClientIds=[client],RecruitmentScopeMode="SelectedLocations",RecruitmentLocationIds=[],Permissions=["recruitment.offer.issue"]};
        Assert.Null((await attachmentRepository.GetForContentAsync(frozenPublicId,wrongLocation,"PREVIEW","local","test")).Attachment);
        Assert.Equal(2,replied.Messages.Count);Assert.Equal(2,(await repository.ReplyOfferConversationAsync(client,rowId,replyRequest,user)).Messages.Count);
        replyRequest.Cc=["different@example.invalid"];await Assert.ThrowsAsync<InvalidOperationException>(()=>repository.ReplyOfferConversationAsync(client,rowId,replyRequest,user));replyRequest.Cc=["hr@example.invalid"];
        await using(var consumedTx=await db.BeginTransactionAsync())
        {await Assert.ThrowsAsync<InvalidOperationException>(()=>CommunicationRepository.ResolveOfferDraftAttachmentsAsync(db,consumedTx,draft.Id,client,user.Id));}
        await using(var replySmtp=new SyntheticSmtp())
        {
            await db.ExecuteAsync("UPDATE notification_smtp_settings SET Port=@Port WHERE Id=1",new{replySmtp.Port});
            var attachmentWorker=new NotificationRepository(config,attachmentRepository,null!,NullLogger<NotificationRepository>.Instance);
            Assert.Equal(1,await attachmentWorker.ProcessPendingAsync(CancellationToken.None,replyQueue));using var replyMessage=await replySmtp.Message;
            Assert.Equal(message.MessageId,replyMessage.InReplyTo);Assert.Contains(message.MessageId,replyMessage.References);
            var frozenPart=Assert.IsType<MimePart>(Assert.Single(replyMessage.Attachments));using var frozenDecoded=new MemoryStream();frozenPart.Content.DecodeTo(frozenDecoded);Assert.Equal(frozenBytes,frozenDecoded.ToArray());
        }
        await db.ExecuteAsync("UPDATE entity_attachments SET is_deleted=TRUE WHERE id=@Id",new{Id=frozenId});
        Assert.Null((await attachmentRepository.GetForContentAsync(frozenPublicId,user,"PREVIEW","local","test")).Attachment);
        Assert.Null((await attachmentRepository.OpenForSystemDeliveryAsync(frozenId,CancellationToken.None,replyQueue)).Handle);
        File.Delete(frozenPath);Directory.Delete(temporaryFiles);
        // Only senders frozen on the referenced outbound message join this exact conversation.
        await using(var inboundTx=await db.BeginTransactionAsync())
        {
            await CommunicationRepository.RecordRecruitmentInboundAsync(db,inboundTx,originalQueue,"inbound-synthetic","outside@example.invalid","Re: offer","unrelated",DateTime.UtcNow);
            await CommunicationRepository.RecordRecruitmentInboundAsync(db,inboundTx,originalQueue,"inbound-synthetic","hr@example.invalid","Re: offer","Confirmed",DateTime.UtcNow);
            await CommunicationRepository.RecordRecruitmentInboundAsync(db,inboundTx,originalQueue,"inbound-synthetic","hr@example.invalid","Re: offer","Confirmed",DateTime.UtcNow);
            await inboundTx.CommitAsync();
        }
        Assert.Equal("hr@example.invalid",Assert.Single((await repository.OfferConversationAsync(client,rowId,user))!.Messages.Where(item=>item.Direction=="Inbound")).FromAddress);
        Assert.Equal("Skipped",(await repository.PreviewOfferMailAsync(client,new(){Ids=[rowId],RetryFailed=true},user)).Single().Status);
        var other=new AuthUser{Id=2,IsActive=true,ClientAccessMode="Selected",AssignedClientIds=[client],Permissions=["recruitment.offer.issue"]};Assert.Empty(await repository.OwnOfferMailJobsAsync(other,client));
        await repository.DismissOfferMailJobAsync(client,job.Id,user);Assert.NotNull(Assert.Single(await repository.OwnOfferMailJobsAsync(user,client)).DismissedAtUtc);
        var retryRow=await AddRow("Retry Person","retry@example.invalid",7);await repository.ReleaseAsync(client,retryRow,true,user);
        var retryPreview=await repository.PreviewOfferMailAsync(client,new(){Ids=[retryRow]},user);
        var retryRequest=new RecruitmentOfferMailRequest{Ids=[retryRow],RequestId=Guid.NewGuid().ToString(),DocumentRequests=documentRequests,ReleaseIds=retryPreview.ToDictionary(item=>item.RosterId.ToString(),item=>item.ReleaseId??0)};
        var failedJob=await repository.SubmitOfferMailAsync(client,retryRequest,user);
        await db.ExecuteAsync("UPDATE notification_queue SET Status='Failed',RetryCount=5,ErrorMessage='Synthetic provider failure' WHERE Id=@Id",new{Id=failedJob.Items[0].QueueId});
        Assert.Equal("Failed",(await repository.PreviewOfferMailAsync(client,new(){Ids=[retryRow]},user)).Single().Status);
        retryRequest.RequestId=Guid.NewGuid().ToString();retryRequest.RetryFailed=true;
        var retryJob=await repository.SubmitOfferMailAsync(client,retryRequest,user);Assert.NotEqual(failedJob.Items[0].QueueId,retryJob.Items[0].QueueId);Assert.Equal(1,retryJob.Queued);
        Assert.Equal("Skipped",(await repository.PreviewOfferMailAsync(client,new(){Ids=[retryRow],RetryFailed=true},user)).Single().Status);
        var locationRestricted=new AuthUser{Id=1,IsActive=true,ClientAccessMode="Selected",AssignedClientIds=[client],RecruitmentScopeMode="SelectedLocations",RecruitmentLocationIds=[],Permissions=["recruitment.offer.issue"]};
        Assert.Empty(await repository.OwnOfferMailJobsAsync(locationRestricted,client));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.PreviewOfferMailAsync(client,new(){Ids=[rowId]},locationRestricted));
        // An invalid row rolls back BOTH release receipts and employee creation.
        var good=await AddRow("Atomic Good","good@example.invalid",5);var invalid=await AddRow("Atomic Invalid","bad@example.invalid",6,"");
        var employeesBefore=await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM employees WHERE ClientId=@Client",new{Client=client});
        await Assert.ThrowsAsync<InvalidOperationException>(()=>repository.ReleaseZipAsync(client,new(){Ids=[good,invalid]},user));
        Assert.Equal(employeesBefore,await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM employees WHERE ClientId=@Client",new{Client=client}));Assert.Equal(0,await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_document_roster_releases WHERE RosterId IN @Ids",new{Ids=new[]{good,invalid}}));

        // Preflight must render the final letter without creating receipts,
        // allocating offer numbers, changing employees or queuing mail.
        var secondGood=await AddRow("Second Atomic Good","good2@example.invalid",8);
        var overflow=await AddRow("Atomic Overflow Private Name","overflow@example.invalid",9);
        var overflowLayout=new RecruitmentDocumentLayout{Sections=[new(){Elements=[new(){X=65,Y=150,Width=35,Height=6,FontSize=10,LineHeight=14,Text="{{candidateName}}"}]}]};
        var overflowBody=LayoutDocumentPdfService.Marker+JsonSerializer.Serialize(overflowLayout,new JsonSerializerOptions(JsonSerializerDefaults.Web));
        var overflowTemplate=await db.ExecuteScalarAsync<int>("INSERT INTO recruitment_templates(ClientId,TemplateCode,TemplateName,TemplateType,BodyTemplate,IsActive) VALUES(@ClientId,@Code,'Synthetic overflow offer','Offer Letter',@Body,TRUE);SELECT LAST_INSERT_ID();",new{ClientId=client,Code=token+"-overflow",Body=overflowBody});
        await db.ExecuteAsync("UPDATE recruitment_document_roster SET TemplateId=@Template WHERE Id=@Id",new{Template=overflowTemplate,Id=overflow});
        async Task<string> State()
        {
            var state=await db.QuerySingleAsync(@"
SELECT (SELECT COUNT(*) FROM recruitment_document_roster_releases WHERE ClientId=@Client) Releases,
(SELECT COUNT(*) FROM recruitment_document_roster_audit WHERE ClientId=@Client) Audits,
(SELECT COUNT(*) FROM employees WHERE ClientId=@Client) Employees,
(SELECT COUNT(*) FROM recruitment_document_mail_jobs WHERE ClientId=@Client) MailJobs,
(SELECT COUNT(*) FROM recruitment_document_mail_deliveries WHERE ClientId=@Client) MailDeliveries,
(SELECT GROUP_CONCAT(CONCAT(Id,':',OfferNumber,':',SHA2(ValuesJson,256)) ORDER BY Id SEPARATOR '|') FROM recruitment_document_roster WHERE ClientId=@Client) RosterState",new{Client=client});
            return JsonSerializer.Serialize(state);
        }
        var beforePreflight=await State();
        var checkedGood=await repository.PreflightReleaseAsync(client,new(){Ids=[good],ApplySignature=false},user);
        Assert.True(checkedGood.CanRelease);var currentRevision=Assert.Single(checkedGood.Items).Revision;Assert.False(string.IsNullOrWhiteSpace(currentRevision));
        var checkedSigned=await repository.PreflightReleaseAsync(client,new(){Ids=[good],ApplySignature=true},user);
        Assert.True(checkedSigned.CanRelease);
        var preflight=await repository.PreflightReleaseAsync(client,new(){Ids=[good,secondGood,overflow],ApplySignature=false},user);
        Assert.False(preflight.CanRelease);Assert.Equal(2,preflight.Items.Count(item=>item.Ready));
        var badCheck=Assert.Single(preflight.Items.Where(item=>!item.Ready));Assert.Equal(overflow,badCheck.RosterId);Assert.Equal("SYNTH-"+token+"-9",badCheck.ProfileCode);Assert.Equal("Synthetic overflow offer",badCheck.TemplateName);Assert.NotEmpty(badCheck.Issues);
        Assert.DoesNotContain("Atomic Overflow Private Name",string.Join(" ",badCheck.Issues));
        var stale=await repository.PreflightReleaseAsync(client,new(){Ids=[good],ApplySignature=false,Revisions=new(){[good.ToString()]="stale"}},user);
        Assert.False(stale.CanRelease);Assert.Contains("changed",Assert.Single(Assert.Single(stale.Items).Issues));
        var reviewed=await repository.PreflightReleaseAsync(client,new(){Ids=[good],ApplySignature=false,Revisions=new(){[good.ToString()]=currentRevision}},user);Assert.True(reviewed.CanRelease);
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.PreflightReleaseAsync(client+10000,new(){Ids=[good],ApplySignature=false},user));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.PreflightReleaseAsync(client,new(){Ids=[good],ApplySignature=false},locationRestricted));
        var managerOnly=new AuthUser{Id=1,IsActive=true,ClientAccessMode="Selected",AssignedClientIds=[client],Permissions=["recruitment.offer.manage"]};
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.PreflightReleaseAsync(client,new(){Ids=[good],ApplySignature=false},managerOnly));
        Assert.Equal(beforePreflight,await State());
        await Assert.ThrowsAsync<InvalidOperationException>(()=>repository.ReleaseAsync(client,good,false,user,"stale"));
        Assert.Equal(beforePreflight,await State());

        // The third invalid PDF rolls back new receipts for the preceding two.
        var overflowError=await Assert.ThrowsAsync<InvalidOperationException>(()=>repository.ReleaseZipAsync(client,new(){Ids=[good,secondGood,overflow],ApplySignature=false},user));
        Assert.Contains(badCheck.ProfileCode,overflowError.Message);Assert.Contains("Synthetic overflow offer",overflowError.Message);Assert.DoesNotContain("Atomic Overflow Private Name",overflowError.Message);
        Assert.Equal(beforePreflight,await State());
        Assert.Equal(0,await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_document_roster_releases WHERE RosterId IN @Ids",new{Ids=new[]{good,secondGood,overflow}}));

        await db.ExecuteAsync("DELETE FROM recruitment_document_signing_assets WHERE ClientId=@Client",new{Client=client});
        var beforeMissingSignature=await State();
        var missingSignature=await repository.PreflightReleaseAsync(client,new(){Ids=[good],ApplySignature=true},user);
        Assert.False(missingSignature.CanRelease);Assert.Contains("signature",Assert.Single(missingSignature.Issues));Assert.Equal(beforeMissingSignature,await State());
    }

    internal sealed class SyntheticSmtp : IAsyncDisposable
    {
        private readonly TcpListener listener=new(IPAddress.Loopback,0);
        private readonly CancellationTokenSource stop=new(TimeSpan.FromSeconds(45));
        public int Port{get;}
        public Task<MimeMessage> Message{get;}
        public SyntheticSmtp(){listener.Start();Port=((IPEndPoint)listener.LocalEndpoint).Port;Message=CaptureAsync();}
        private async Task<MimeMessage> CaptureAsync()
        {
            using var client=await listener.AcceptTcpClientAsync(stop.Token);await using var stream=client.GetStream();using var reader=new StreamReader(stream,Encoding.UTF8);await using var writer=new StreamWriter(stream,new UTF8Encoding(false)){NewLine="\r\n",AutoFlush=true};
            await writer.WriteLineAsync("220 localhost synthetic SMTP");MimeMessage? result=null;
            while(await reader.ReadLineAsync(stop.Token) is {} line)
            {
                if(line.StartsWith("EHLO")){await writer.WriteLineAsync("250-localhost");await writer.WriteLineAsync("250 PIPELINING");}
                else if(line=="DATA")
                {
                    await writer.WriteLineAsync("354 Send message");var content=new StringBuilder();
                    while(await reader.ReadLineAsync(stop.Token) is {} part && part!=".")content.AppendLine(part.StartsWith("..")?part[1..]:part);
                    using var bytes=new MemoryStream(Encoding.UTF8.GetBytes(content.ToString()));result=await MimeMessage.LoadAsync(bytes,stop.Token);await writer.WriteLineAsync("250 Accepted");
                }
                else if(line=="QUIT"){await writer.WriteLineAsync("221 Bye");break;}
                else await writer.WriteLineAsync("250 OK");
            }
            return result??throw new InvalidOperationException("No synthetic email received.");
        }
        public ValueTask DisposeAsync(){stop.Cancel();listener.Stop();stop.Dispose();return ValueTask.CompletedTask;}
    }

    internal sealed class SyntheticEnvironment:IWebHostEnvironment
    {
        public string ApplicationName{get;set;}="Offer mail synthetic tests";public string EnvironmentName{get;set;}="Testing";
        public string ContentRootPath{get;set;}="";public string WebRootPath{get;set;}="";
        public IFileProvider ContentRootFileProvider{get;set;}=new NullFileProvider();public IFileProvider WebRootFileProvider{get;set;}=new NullFileProvider();
    }
}
