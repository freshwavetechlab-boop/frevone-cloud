using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.DataProtection;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using SmartComponents.LocalEmbeddings;

// Friendly local aliases:
//   dotnet run dev  -> appsettings.json + appsettings.Development.json
//   dotnet run prod -> appsettings.json (and appsettings.Production.json when present)
// Set both variables before creating the builder so launchSettings.json cannot
// force Development when the explicit "prod" alias was requested.
var environmentAlias = args.FirstOrDefault(arg =>
    arg.Equals("dev", StringComparison.OrdinalIgnoreCase) ||
    arg.Equals("development", StringComparison.OrdinalIgnoreCase) ||
    arg.Equals("prod", StringComparison.OrdinalIgnoreCase) ||
    arg.Equals("production", StringComparison.OrdinalIgnoreCase));

string? selectedEnvironment = null;
if (environmentAlias is not null)
{
    selectedEnvironment = environmentAlias.StartsWith("prod", StringComparison.OrdinalIgnoreCase)
        ? Environments.Production
        : Environments.Development;
    Environment.SetEnvironmentVariable("ASPNETCORE_ENVIRONMENT", selectedEnvironment);
    Environment.SetEnvironmentVariable("DOTNET_ENVIRONMENT", selectedEnvironment);
    args = args.Where(arg => !arg.Equals(environmentAlias, StringComparison.OrdinalIgnoreCase)).ToArray();
}

// launchSettings.json deliberately defaults local runs to Development. Passing the
// environment through WebApplicationOptions makes an explicit dev/prod alias win
// over that launch-profile default before configuration providers are loaded.
var builder = selectedEnvironment is null
    ? WebApplication.CreateBuilder(args)
    : WebApplication.CreateBuilder(new WebApplicationOptions { Args = args, EnvironmentName = selectedEnvironment });

builder.Logging.ClearProviders();
builder.Logging.AddConsole();

builder.Services.AddEndpointsApiExplorer();
builder.Services.AddScoped<ISelectedClientOwnershipLookup, SelectedClientOwnershipStore>();
builder.Services.AddSwaggerGen(options => options.DocumentFilter<ApiCatalogDocumentFilter>());
builder.Services.AddHttpClient();
builder.Services.AddHttpClient(nameof(AttachmentContentResult), client => client.Timeout = TimeSpan.FromSeconds(30))
    .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false }).RemoveAllLoggers();
builder.Services.AddHttpClient("LocalLlm").ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
builder.Services.AddHttpClient("LocalLlmControl").ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
builder.Services.AddHttpClient("LocalLlmLearning").ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false }).RemoveAllLoggers();
builder.Services.AddSingleton<ResumeTrainingOutbox>();
if (builder.Configuration.GetValue("LocalLlmLearning:Enabled", false))
    builder.Services.AddHostedService<ResumeTrainingOutboxWorker>();
builder.Services.AddSingleton<LocalLlmRecoveryService>();
builder.Services.AddSingleton<ILocalLlmRecoverySettingsStore, LocalLlmRecoverySettingsStore>();
builder.Services.AddHttpClient("InternalInterview").ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
builder.Services.AddSingleton<InternalInterviewRepository>();
builder.Services.AddSingleton<InternalInterviewLinks>();
builder.Services.AddSingleton<InternalInterviewTransport>();
builder.Services.AddSingleton<IInternalInterviewLanguageModel, InternalInterviewLanguageModel>();
builder.Services.AddSingleton<InternalInterviewAiService>();
builder.Services.AddSingleton<InternalInterviewMediaStore>();
builder.Services.AddSingleton<InternalInterviewSpeechService>();
builder.Services.AddSingleton<InternalInterviewInvitationService>();
if (builder.Configuration.GetValue("BackgroundWorkers:Enabled", true))
{
    builder.Services.AddHostedService<InternalInterviewWorker>();
    builder.Services.AddHostedService<InternalInterviewAiWorker>();
}
var attachmentDataRoot = builder.Configuration["AttachmentStorage:DataRootPath"];
if (string.IsNullOrWhiteSpace(attachmentDataRoot))
    attachmentDataRoot = Path.Combine(builder.Environment.ContentRootPath, "App_Data");
else if (OperatingSystem.IsWindows())
{
    var portableAttachmentRoot = attachmentDataRoot.Replace('\\', '/');
    if (portableAttachmentRoot.Equals("/app", StringComparison.OrdinalIgnoreCase) ||
        portableAttachmentRoot.StartsWith("/app/", StringComparison.OrdinalIgnoreCase))
    {
        var relativeAttachmentRoot = portableAttachmentRoot.Length == 4 ? "" : portableAttachmentRoot[5..];
        attachmentDataRoot = string.IsNullOrWhiteSpace(relativeAttachmentRoot)
            ? builder.Environment.ContentRootPath
            : Path.Combine(builder.Environment.ContentRootPath, relativeAttachmentRoot.Replace('/', Path.DirectorySeparatorChar));
    }
}
var attachmentKeyPath = builder.Configuration["AttachmentStorage:DataProtectionKeyPath"];
if (string.IsNullOrWhiteSpace(attachmentKeyPath))
    attachmentKeyPath = Path.Combine(attachmentDataRoot, "data-protection-keys");
Directory.CreateDirectory(attachmentKeyPath);
builder.Services.AddDataProtection()
    .SetApplicationName("Payroll.API.Attachments")
    .PersistKeysToFileSystem(new DirectoryInfo(attachmentKeyPath));
// builder.Services.AddCors(options =>
// {
//     options.AddDefaultPolicy(policy =>
//     {
//         policy.SetIsOriginAllowed(origin =>
//               {
//                   if (!Uri.TryCreate(origin, UriKind.Absolute, out var uri)) return false;
//                   return uri.Host.Equals("localhost", StringComparison.OrdinalIgnoreCase)
//                          || uri.Host.Equals("127.0.0.1", StringComparison.OrdinalIgnoreCase);
//               })
//               .AllowCredentials()
//               .AllowAnyHeader()
//               .AllowAnyMethod();
//     });
// });
builder.Services.AddCors(options =>
{
    options.AddDefaultPolicy(policy =>
    {
        policy
            .SetIsOriginAllowed(origin => PortalCorsPolicy.IsAllowedOrigin(origin, builder.Configuration, builder.Environment.IsDevelopment()))
            .AllowAnyHeader()
            .AllowAnyMethod()
            .WithExposedHeaders("X-Request-ID")
            .AllowCredentials();
    });
});
builder.Services.AddMemoryCache();
builder.Services.AddSingleton<ClientAssistantPolicyStore>();

builder.Services.AddSingleton<OrganizationRepository>();
builder.Services.AddSingleton<SettingsRepository>();
builder.Services.AddSingleton<PfPolicyRepository>();
builder.Services.AddSingleton<LocationSalaryRulesRepository>();
builder.Services.AddSingleton<ClientBillingRepository>();
builder.Services.AddSingleton<EmployeeRepository>();
builder.Services.AddHostedService<EmployeeExitWorker>();
builder.Services.AddSingleton<EmployeeAttributeRepository>();
builder.Services.AddSingleton<PayRunRepository>();
builder.Services.AddSingleton<ExcelPayslipRepository>();
builder.Services.AddSingleton<ExcelPayslipMappingService>();
builder.Services.AddSingleton<EmployeeBulkMappingSuggestionService>();
builder.Services.AddSingleton<ExcelPayrollSetupRepository>();
builder.Services.AddSingleton<ExcelPayslipPdfService>();
builder.Services.AddScoped<PayslipDesignRepository>();
builder.Services.AddScoped<AttendanceApprovalRepository>();
builder.Services.AddSingleton<AuthRepository>();
builder.Services.AddSingleton<LeaveAttendanceRepository>();
builder.Services.AddSingleton<AttendanceIntegrationRepository>();
builder.Services.AddAttendanceApiAdapters(builder.Configuration);
builder.Services.AddSingleton<LeaveBalanceImportRepository>();
builder.Services.AddSingleton<ReportingRepository>();
builder.Services.AddSingleton<EssMssRepository>();
builder.Services.AddSingleton<EmployeeProfileCompletionService>();
builder.Services.AddSingleton<WorkflowRepository>();
builder.Services.AddSingleton<TaxEngineRepository>();
builder.Services.AddScoped<DashboardRepository>();
builder.Services.AddSingleton<NotificationAutomationRepository>();
builder.Services.AddSingleton<NotificationRepository>();
builder.Services.AddSingleton<CommunicationRepository>();
builder.Services.AddSingleton<ScheduledJobRepository>();
builder.Services.AddSingleton<TravelExpenseRepository>();
builder.Services.AddSingleton<RecruitmentAdminRepository>();
builder.Services.AddSingleton<RecruitmentRepository>();
builder.Services.AddSingleton<ResumeParsingService>();
builder.Services.AddSingleton<ResumePreviewCache>();
builder.Services.AddSingleton<ResumeLearningMemory>();
builder.Services.AddSingleton<RecruitmentRequestDocumentParsingService>();
builder.Services.AddSingleton<LocalEmbedder>();
builder.Services.AddSingleton<RecruitmentSemanticScoringService>();
builder.Services.AddSingleton<RecruitmentDocumentRagService>();
builder.Services.AddSingleton<RecruitmentAiScoringService>();
builder.Services.AddSingleton<AgenticSuggestionService>();
builder.Services.AddSingleton<IResumeDocumentSuggestionService>(services => services.GetRequiredService<RecruitmentAiScoringService>());
builder.Services.AddSingleton<PayrollAdvisorService>();
builder.Services.AddSingleton<PayrollAdvisorRepository>();
if (builder.Configuration.GetValue("BackgroundWorkers:Enabled", true))
    builder.Services.AddHostedService<PayrollAdvisorWorker>();
builder.Services.AddSingleton<PortableIntegrationCredentialProtector>();
builder.Services.AddSingleton<TemplatePdfService>();
builder.Services.AddSingleton<LayoutDocumentPdfService>();
builder.Services.AddScoped<RecruitmentDocumentRepository>();
builder.Services.AddSingleton<BrandedOfferPdfService>();
builder.Services.AddSingleton<RecruitmentTalentRepository>();
builder.Services.AddSingleton<RecruitmentFormRepository>();
builder.Services.AddSingleton<RecruitmentPipelineRepository>();
builder.Services.AddSingleton<RecruitmentCandidateActionRepository>();
builder.Services.AddSingleton<RecruitmentCaseRepository>();
builder.Services.AddHttpContextAccessor();
builder.Services.AddSingleton<PublicPortalUrlResolver>();
builder.Services.AddSingleton<RecruitmentPipelineActionService>();
builder.Services.AddSingleton<RecruitmentLifecycleNotificationService>();
builder.Services.AddSingleton<RecruitmentSeedPackService>();
builder.Services.AddSingleton<GoogleDriveOAuthService>();
builder.Services.AddSingleton<AttachmentStorageService>();
builder.Services.AddSingleton<AttachmentRepository>();
builder.Services.AddSingleton<RecruitmentDocumentCollectionRepository>();
builder.Services.AddSingleton<FrevoPilotChatStorageService>();
builder.Services.AddSingleton<FrevoPilotAnalyticsService>();
builder.Services.AddSingleton<EngineRuntimeMonitor>();
builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddSingleton<EngineHistoryCollector>();
builder.Services.AddSingleton<EngineHistoryStore>();
builder.Services.AddHostedService<EngineHistoryWorker>();
builder.Services.AddSingleton<EngineActivityBuffer>();
builder.Services.AddSingleton<EngineActivityStore>();
builder.Services.AddHostedService<EngineActivityWorker>();
if (builder.Configuration.GetValue("BackgroundWorkers:Enabled", true))
{
builder.Services.AddHostedService<PayrollRunWorker>();
builder.Services.AddHostedService<ScheduledJobWorker>();
builder.Services.AddHostedService<NotificationWorker>();
builder.Services.AddHostedService<CommunicationWorker>();
builder.Services.AddHostedService<RecruitmentPipelineAutomationWorker>();
builder.Services.AddHostedService<RecruitmentAtsScoringWorker>();
builder.Services.AddHostedService<RecruitmentEmployeeSalarySyncWorker>();
builder.Services.AddHostedService<AttendanceBatchJobWorker>();
}

var app = builder.Build();
const string AuthCookieName = "payroll_auth";

if (args.Contains("--migrate-client-access"))
{
    await app.Services.GetRequiredService<AuthRepository>().MigrateClientAccessAsync();
    app.Logger.LogInformation("Selected-client access schema is ready. Existing users, roles and client assignments were not changed.");
    return;
}

if (args.Any(arg => arg.Equals("--migrate-recruitment-offer-mail", StringComparison.OrdinalIgnoreCase)))
{
    await using var migrationScope = app.Services.CreateAsyncScope();
    var services = migrationScope.ServiceProvider;
    await services.GetRequiredService<CommunicationRepository>().InitializeAsync();
    await services.GetRequiredService<RecruitmentDocumentRepository>().MigrateOfferMailAsync();
    await services.GetRequiredService<RecruitmentLifecycleNotificationService>().MigrateNativeOfferMailHistoryAsync();
    app.Logger.LogInformation("Recruitment offer email conversations and historical queue receipts are ready. No emails sent, letters regenerated, or payroll migrations run.");
    return;
}

if (args.Any(arg => arg.Equals("--migrate-communication-mailbox", StringComparison.OrdinalIgnoreCase)))
{
    await using var migrationScope = app.Services.CreateAsyncScope();
    var services = migrationScope.ServiceProvider;
    await services.GetRequiredService<NotificationRepository>().InitializeImapAsync();
    await services.GetRequiredService<CommunicationRepository>().InitializeAsync();
    await services.GetRequiredService<CommunicationRepository>().MigrateMailboxAsync();
    app.Logger.LogInformation("Shared mail workspace storage and existing inbox/thread links are ready. SMTP and IMAP configuration remains unchanged. No mail sent or mailbox flags changed.");
    return;
}

// Narrow additive migration entrypoint: avoids running unrelated legacy seed/migration routines.
if (args.Any(arg => arg.Equals("--setup-mom-attachments", StringComparison.OrdinalIgnoreCase)))
{
    await app.Services.GetRequiredService<AttachmentRepository>().InitializeMomSupportingAttachmentsAsync();
    app.Logger.LogInformation("MoM supporting attachment configuration completed. No schema changes.");
    return;
}
if (args.Any(arg => arg.Equals("--migrate-excel-payslips", StringComparison.OrdinalIgnoreCase)))
{
    var transferred = await app.Services.GetRequiredService<ExcelPayslipRepository>().MigrateStorageAsync();
    app.Logger.LogInformation("Excel payslip storage migration completed. {Count} existing batches transferred; no PDFs stored or emails sent.", transferred);
    return;
}

if (args.Any(arg => arg.Equals("--migrate-internal-interviews", StringComparison.OrdinalIgnoreCase)))
{
    await app.Services.GetRequiredService<InternalInterviewRepository>().InitializeAsync();
    app.Logger.LogInformation("Additive internal interview migration completed. Existing hiring records unchanged.");
    return;
}

if (args.Contains("--migrate-recruitment-journey"))
{
    await app.Services.GetRequiredService<RecruitmentTalentRepository>().InitializeJourneySchemaAsync();
    app.Logger.LogInformation("Recruitment journey additive schema upgrade completed.");
    return;
}

if (args.Contains("--migrate-attendance-shifts"))
{
    await app.Services.GetRequiredService<LeaveAttendanceRepository>().InitializeShiftsAsync();
    app.Logger.LogInformation("Attendance shift schema upgrade completed.");
    return;
}

if (args.Contains("--migrate-excel-payroll-setup"))
{
    await app.Services.GetRequiredService<ExcelPayrollSetupRepository>().MigrateAsync();
    app.Logger.LogInformation("Excel payroll setup draft/import receipt schema created. No employee, salary, attendance or payroll business records changed.");
    return;
}

if (args.Contains("--migrate-notification-imap"))
{
    await app.Services.GetRequiredService<NotificationRepository>().InitializeImapAsync();
    app.Logger.LogInformation("Incoming mail schema upgrade completed. SMTP credentials and outgoing queues unchanged.");
    return;
}

if (args.Any(arg => arg.Equals("--migrate-recruitment-document-layouts", StringComparison.OrdinalIgnoreCase)))
{
    await using var db = new MySqlConnector.MySqlConnection(app.Configuration.GetConnectionString("Default"));
    await db.OpenAsync();
    await RecruitmentRepository.EnsureRequisitionQualificationCapacityAsync(db);
    await RecruitmentPipelineRepository.EnsureJobDescriptionQualificationCapacityAsync(db);
    var result = await app.Services.GetRequiredService<RecruitmentDocumentRepository>().MigrateDocumentLayoutsAsync();
    app.Logger.LogInformation("Document capacity/layout migration: {Result}. No letters released or emails sent.", JsonSerializer.Serialize(result));
    return;
}

if (args.Any(arg => arg.Equals("--migrate-recruitment-text-capacity", StringComparison.OrdinalIgnoreCase)))
{
    await using var db = new MySqlConnector.MySqlConnection(app.Configuration.GetConnectionString("Default"));
    await db.OpenAsync();
    await RecruitmentRepository.EnsureRequisitionQualificationCapacityAsync(db);
    await RecruitmentPipelineRepository.EnsureJobDescriptionQualificationCapacityAsync(db);
    app.Logger.LogInformation("Hiring-request and JD qualification text capacity is ready. Existing text was preserved; no requests submitted, letters released or emails sent.");
    return;
}

if (args.Any(arg => arg.Equals("--migrate-recruitment-roster-jds", StringComparison.OrdinalIgnoreCase)))
{
    await RecruitmentDocumentRepository.MigrateHiringDraftsAsync(app.Configuration);
    app.Logger.LogInformation("Existing employee-list Simple JDs are linked to hiring-request and JD drafts. No requests approved or jobs published; the web host was not started.");
    return;
}

if (args.Any(arg => arg.Equals("--migrate-tracking-pin-reset", StringComparison.OrdinalIgnoreCase)))
{
    await app.Services.GetRequiredService<RecruitmentFormRepository>().InitializeTrackingPinResetAsync();
    app.Logger.LogInformation("Tracking PIN reset schema is ready. Existing PINs and application records were preserved; no emails sent.");
    return;
}

if (args.Any(arg => arg.StartsWith("--migrate", StringComparison.OrdinalIgnoreCase)
    && !arg.Equals("--migrate", StringComparison.OrdinalIgnoreCase)
    && !arg.Equals("--migrate-database", StringComparison.OrdinalIgnoreCase)))
    throw new InvalidOperationException("Unknown migration option. Use --migrate-recruitment-document-layouts for document layout/capacity upgrades, --migrate-recruitment-text-capacity for qualification capacity, or a documented project migration command. The web host was not started.");

var migrateDatabaseOnly = args.Any(arg =>
    arg.Equals("--migrate", StringComparison.OrdinalIgnoreCase) ||
    arg.Equals("--migrate-database", StringComparison.OrdinalIgnoreCase));

if (migrateDatabaseOnly)
{
    await RunDatabaseSetupAsync(app.Services, app.Configuration);
    await app.Services.GetRequiredService<RecruitmentTalentRepository>().InitializeJourneySchemaAsync();
    app.Logger.LogInformation("Database setup completed.");
    return;
}

if (app.Configuration.GetValue<bool>("Database:AutoMigrate"))
{
    await RunDatabaseSetupAsync(app.Services, app.Configuration);
}

if (app.Environment.IsDevelopment())
{
    app.UseSwagger();
    app.UseSwaggerUI();
}

if (!app.Environment.IsDevelopment() || app.Configuration.GetValue<int?>("HttpsRedirection:HttpsPort").HasValue)
{
    app.UseHttpsRedirection();
}
app.UseCors();

app.Use(async (context, next) =>
{
    if (HttpMethods.IsOptions(context.Request.Method) || !context.Request.Path.StartsWithSegments("/api") || context.Request.Path.StartsWithSegments("/api/auth/login") || context.Request.Path.StartsWithSegments("/api/public") || EssActivationEndpoints.IsAnonymousRequest(context.Request))
    {
        await next();
        return;
    }

    if (context.Request.Path == "/api/integrations/attendance/punches" && HttpMethods.IsPost(context.Request.Method))
    {
        var header = context.Request.Headers.Authorization.ToString();
        var machineToken = header.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase) ? header[7..].Trim() : "";
        var device = await context.RequestServices.GetRequiredService<AttendanceIntegrationRepository>().AuthenticateAsync(machineToken);
        if (device is null) { context.Response.StatusCode = 401; await context.Response.WriteAsJsonAsync(new { error = "A valid active device bearer token is required." }); return; }
        context.Items["AttendanceDevice"] = device;
        context.Items["AttendanceDeviceToken"] = machineToken;
        await next(); return;
    }
    var authRepository = context.RequestServices.GetRequiredService<AuthRepository>();
    var token = ReadAuthToken(context, AuthCookieName);
    var user = string.IsNullOrWhiteSpace(token) ? null : await authRepository.GetUserByTokenAsync(token, context.Request.Headers["X-Session-Owner"].ToString());
    if (user is null)
    {
        context.Response.StatusCode = StatusCodes.Status401Unauthorized;
        await context.Response.WriteAsJsonAsync(new { error = "Authentication is required." });
        return;
    }

    if (!IsEssAllowedApi(context.Request.Path) && !AuthRepository.HasBackofficeAccess(user))
    {
        context.Response.StatusCode = StatusCodes.Status403Forbidden;
        await context.Response.WriteAsJsonAsync(new { error = "Admin portal access is not enabled for this user." });
        return;
    }

    context.Items["User"] = user;
    await next();

    if (context.Request.Method != HttpMethods.Get)
    {
        await authRepository.WriteAuditAsync(
            user,
            $"{context.Request.Method.ToLowerInvariant()}.{context.Request.Path.Value?.Trim('/').Replace('/', '.')}",
            context.GetEndpoint()?.DisplayName ?? "api",
            context.Request.Method,
            context.Request.Path,
            context.Response.StatusCode,
            context.Connection.RemoteIpAddress?.ToString() ?? "",
            context.Request.Headers.UserAgent.ToString());
    }
});

app.Use(async (context, next) =>
{
    var engineCode = EngineRuntimeMonitor.Classify(context.Request.Method, context.Request.Path.Value ?? string.Empty);
    if (engineCode is null)
    {
        await next();
        return;
    }

    var monitor = context.RequestServices.GetRequiredService<EngineRuntimeMonitor>();
    long startedAt;
    try
    {
        startedAt = monitor.Start(engineCode, EngineActivityMetadata.ForRequest(context));
    }
    catch
    {
        await next();
        return;
    }
    try
    {
        await next();
        try
        {
            monitor.Complete(engineCode, startedAt, context.Response.StatusCode >= 500,
                context.Response.StatusCode >= 500 ? $"HTTP {context.Response.StatusCode}" : null, httpStatus: context.Response.StatusCode);
        }
        catch { /* Telemetry must never change the business response. */ }
    }
    catch (Exception exception)
    {
        try { monitor.Complete(engineCode, startedAt, true, exception.GetType().Name,
            httpStatus: exception is OperationCanceledException ? null : 500,
            outcome: exception is OperationCanceledException ? "Cancelled" : null,
            failureCode: EngineFailureCatalog.FromException(exception)); }
        catch { /* Preserve the original engine failure. */ }
        throw;
    }
});

app.UseMiddleware<TenantSubdomainScopeMiddleware>();
app.UseMiddleware<SelectedClientScopeMiddleware>();
app.UseMiddleware<WorkflowActionMiddleware>();

app.Use(async (context, next) =>
{
    if (context.Request.Path.StartsWithSegments("/api/docs") && !CanViewApiCatalog(context)) { context.Response.StatusCode = 403; return; }
    await next();
});
app.UseSwaggerUI(options => { options.RoutePrefix = "api/docs"; options.SwaggerEndpoint("/api/openapi/v1.json", "Frevo HRMS API"); });
app.MapGet("/api/openapi/v1.json", (Swashbuckle.AspNetCore.Swagger.ISwaggerProvider provider, HttpContext context) =>
{
    if (!CanViewApiCatalog(context)) return Results.StatusCode(403);
    using var output = new StringWriter();
    provider.GetSwagger("v1").SerializeAsV3(new Microsoft.OpenApi.Writers.OpenApiJsonWriter(output));
    return Results.Text(output.ToString(), "application/json");
});

EssActivationEndpoints.Map(app);

app.MapPost("/api/auth/login", async (AuthRepository repository, LoginRequest request, HttpContext context) =>
{
    if (string.IsNullOrWhiteSpace(request.Email) || string.IsNullOrWhiteSpace(request.Password))
        return Results.BadRequest(new { error = "Email and password are required." });
    if (!AuthRepository.IsValidClientSessionId(request.ClientSessionId))
        return Results.BadRequest(new { error = "The browser session identifier is invalid. Refresh and try again." });
    context.Response.Headers.CacheControl = "no-store";
    // TenantClientId is resolved server-side by TenantSubdomainScopeMiddleware, never from login JSON.
    var tenantClientId = context.Items["TenantClientId"] is int workspaceClientId ? (int?)workspaceClientId : null;
    var attempt = await repository.LoginWithSessionPolicyAsync(request, context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString(), tenantClientId, enforceWorkspace: true);
    if (attempt.Conflict is not null) return Results.Conflict(attempt.Conflict);
    var result = attempt.Response;
    // Browser sessions use a tab-owned bearer token; a shared cookie would sign another tab in automatically.
    if (result is not null && string.IsNullOrEmpty(request.ClientSessionId))
        WriteAuthCookie(context, AuthCookieName, result.Token, result.ExpiresAt);
    return result is null ? Results.Unauthorized() : Results.Ok(result);
})
.WithName("Login")
.WithOpenApi();

app.MapGet("/api/auth/me", (HttpContext context) =>
    Results.Ok(CurrentUser(context)))
.WithName("GetCurrentUser")
.WithOpenApi();

app.MapPost("/api/auth/change-password", async (AuthRepository repository, ChangePasswordRequest request, HttpContext context) =>
{
    var user = CurrentUser(context);
    var (updated, error) = await repository.ChangePasswordAsync(user.Id, request.CurrentPassword, request.NewPassword);
    return updated is null ? Results.BadRequest(new { error }) : Results.Ok(updated);
})
.WithName("ChangePassword")
.WithOpenApi();

app.MapGet("/api/system/engine-monitoring", async (EngineRuntimeMonitor monitor, RecruitmentTalentRepository talent, HttpContext context) =>
{
    context.Response.Headers.CacheControl = "no-store";
    return IsSuperAdmin(context) ? Results.Ok(await monitor.SnapshotWithJobsAsync(talent.GetAtsRuntimeActivityAsync, context.RequestAborted)) : Results.StatusCode(403);
})
.WithName("GetEngineMonitoring")
.WithOpenApi();

app.MapGet("/api/system/engine-monitoring/history", async (EngineHistoryStore store, EngineHistoryCollector collector,
    DateTimeOffset from, DateTimeOffset until, HttpContext context) =>
{
    context.Response.Headers.CacheControl = "no-store";
    if (!EngineHistoryStore.CanRead(CurrentUser(context))) return Results.StatusCode(403);
    try
    {
        var result = await store.ReadAsync(from, until, context.RequestAborted);
        result.DroppedBuckets = collector.DroppedBuckets;
        return Results.Ok(result);
    }
    catch (ArgumentException exception) { return Results.BadRequest(new { error = exception.Message }); }
    catch (Exception) when (!context.RequestAborted.IsCancellationRequested)
    { return Results.Json(new { error = "Saved engine history is unavailable. Check history storage configuration; live engines continue normally." }, statusCode: 503); }
});

app.MapGet("/api/system/engine-monitoring/activity", async (EngineActivityStore store,EngineActivityBuffer buffer,
    DateTimeOffset from,DateTimeOffset until,string? engine,string? status,DateTimeOffset? before,string? beforeId,HttpContext context) =>
{
    context.Response.Headers.CacheControl="no-store";
    if(!EngineHistoryStore.CanRead(CurrentUser(context))) return Results.StatusCode(403);
    try
    {
        var result=await store.ReadAsync(from,until,engine,status,before,beforeId,context.RequestAborted);
        result.DroppedRecords=buffer.DroppedRecords;
        return Results.Ok(result);
    }
    catch(ArgumentException exception) { return Results.BadRequest(new { error=exception.Message }); }
    catch(Exception) when(!context.RequestAborted.IsCancellationRequested)
    { return Results.Json(new { error="Activity log storage is unavailable. Live engines continue normally." },statusCode:503); }
});

app.MapGet("/api/frevopilot/analytics/status", (FrevoPilotAnalyticsService pilot, HttpContext context) =>
{
    context.Response.Headers.CacheControl = "no-store";
    return FrevoPilotAnalyticsService.CanUse(CurrentUser(context))
        ? Results.Ok(new { enabled = pilot.Enabled, access = "Global super administrator only", isReadOnly = true })
        : Results.StatusCode(403);
});
app.MapPost("/api/frevopilot/analytics/runs", (FrevoPilotAnalyticsService pilot, FrevoPilotQuestion request, HttpContext context) =>
{
    context.Response.Headers.CacheControl = "no-store";
    if (!FrevoPilotAnalyticsService.CanUse(CurrentUser(context))) return Results.StatusCode(403);
    var (run, error) = pilot.Start(request, CurrentUser(context));
    return run is null ? Results.BadRequest(new { error }) : Results.Accepted($"/api/frevopilot/analytics/runs/{run.Id}", run);
});
app.MapGet("/api/frevopilot/analytics/runs/{id:guid}", (Guid id, FrevoPilotAnalyticsService pilot, HttpContext context) =>
{
    context.Response.Headers.CacheControl = "no-store";
    if (!FrevoPilotAnalyticsService.CanUse(CurrentUser(context))) return Results.StatusCode(403);
    var run = pilot.Get(id, CurrentUser(context));
    return run is null ? Results.NotFound(new { error = "This analysis is unavailable or has expired. Ask the question again." }) : Results.Ok(run);
});

app.MapGet("/api/system/engine-monitoring/stream", async (EngineRuntimeMonitor monitor, RecruitmentTalentRepository talent, HttpContext context) =>
{
    if (!IsSuperAdmin(context))
    {
        context.Response.StatusCode = StatusCodes.Status403Forbidden;
        return;
    }

    context.Response.Headers.CacheControl = "no-cache, no-transform";
    context.Response.Headers.Connection = "keep-alive";
    context.Response.Headers["X-Accel-Buffering"] = "no";
    context.Response.ContentType = "text/event-stream; charset=utf-8";
    var jsonOptions = new JsonSerializerOptions(JsonSerializerDefaults.Web);
    var streamUntil = DateTime.UtcNow.AddMinutes(1); // Reconnect revalidates session/roles.
    while (!context.RequestAborted.IsCancellationRequested && DateTime.UtcNow < streamUntil)
    {
        try
        {
            var snapshot = await monitor.SnapshotWithJobsAsync(talent.GetAtsRuntimeActivityAsync, context.RequestAborted);
            await context.Response.WriteAsync($"event: snapshot\ndata: {JsonSerializer.Serialize(snapshot, jsonOptions)}\n\n", context.RequestAborted);
            await context.Response.Body.FlushAsync(context.RequestAborted);
            await Task.Delay(TimeSpan.FromSeconds(1), context.RequestAborted);
        }
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested) { break; }
    }
})
.WithName("StreamEngineMonitoring")
.WithOpenApi();

app.MapGet("/api/attachment-targets", (HttpContext context) =>
    HasPermission(context, "settings.manage") || HasPermission(context, "attachment.config.manage")
        ? Results.Ok(AttachmentRepository.Targets)
        : Results.StatusCode(403))
.WithName("GetAttachmentTargets")
.WithOpenApi();

app.MapGet("/api/attachment-attributes", async (AttachmentRepository repository, int? clientId, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage") && !HasPermission(context, "attachment.config.manage")) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var effectiveClientId = user.ClientId ?? clientId;
    return Results.Ok(await repository.GetAttributesAsync(effectiveClientId));
})
.WithName("GetAttachmentAttributes")
.WithOpenApi();

app.MapPost("/api/attachment-attributes", async (AttachmentRepository repository, AttachmentAttribute request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage") && !HasPermission(context, "attachment.config.manage")) return Results.StatusCode(403);
    var (item, error) = await repository.SaveAttributeAsync(request, CurrentUser(context));
    return item is null ? Results.BadRequest(new { error }) : Results.Ok(item);
})
.WithName("SaveAttachmentAttribute")
.WithOpenApi();

app.MapGet("/api/attachment-configurations", async (AttachmentRepository repository, int? clientId, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage") && !HasPermission(context, "attachment.config.manage")) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var effectiveClientId = user.ClientId ?? clientId;
    return Results.Ok(await repository.GetConfigurationsAsync(effectiveClientId));
})
.WithName("GetAttachmentConfigurations")
.WithOpenApi();

app.MapGet("/api/attachment-configurations/effective", async (AttachmentRepository repository, int clientId, string moduleCode, string formCode, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (user.ClientId is not null && user.ClientId != clientId) return Results.StatusCode(403);
    return Results.Ok(await repository.GetEffectiveConfigurationsAsync(clientId, moduleCode, formCode));
})
.WithName("GetEffectiveAttachmentConfigurations")
.WithOpenApi();

app.MapGet("/api/attachments/joining-document-configurations", async (AttachmentRepository repository, int clientId, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (user.Id <= 0 || !user.IsActive || user.MustChangePassword || !SelectedClientAccess.Allows(user, clientId)
        || user.ClientId.HasValue && user.ClientId != clientId
        || !RecruitmentPermissions.Has(user, "attachment.recruitment.view", "recruitment.manage", "recruitment.candidate.manage", "recruitment.offer.manage", "recruitment.offer.issue"))
        return Results.StatusCode(403);
    return Results.Ok(await repository.GetJoiningDocumentConfigurationsAsync(clientId));
});

app.MapPost("/api/attachment-configurations", async (AttachmentRepository repository, AttachmentFieldConfiguration request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage") && !HasPermission(context, "attachment.config.manage")) return Results.StatusCode(403);
    var (item, error) = await repository.SaveConfigurationAsync(request, CurrentUser(context));
    return item is null ? Results.BadRequest(new { error }) : Results.Ok(item);
})
.WithName("SaveAttachmentConfiguration")
.WithOpenApi();

app.MapGet("/api/attachment-storage-servers", async (AttachmentRepository repository, HttpContext context) =>
    HasPermission(context, "settings.manage") || HasPermission(context, "attachment.config.manage")
        ? Results.Ok(await repository.GetStorageServersAsync())
        : Results.StatusCode(403))
.WithName("GetAttachmentStorageServers")
.WithOpenApi();

app.MapGet("/api/attachment-storage-servers/{id:long}/files", async (AttachmentRepository repository, long id, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (user.ClientId is not null || (!HasPermission(context, "settings.manage") && !HasPermission(context, "attachment.config.manage") && !HasPermission(context, "security.manage")))
        return Results.StatusCode(403);
    return Results.Ok(await repository.GetStorageServerFilesAsync(id));
})
.WithName("GetAttachmentStorageServerFiles")
.WithOpenApi();

app.MapGet("/api/attachment-storage-servers/{id:long}/files/{publicId:guid}/content", async (
    AttachmentRepository repository,
    AttachmentStorageService storage,
    long id,
    Guid publicId,
    bool? download,
    HttpContext context) =>
{
    var user = CurrentUser(context);
    if (user.ClientId is not null || (!HasPermission(context, "settings.manage") && !HasPermission(context, "attachment.config.manage") && !HasPermission(context, "security.manage")))
        return Results.StatusCode(403);
    var action = download == true ? "STORAGE_ADMIN_DOWNLOAD" : "STORAGE_ADMIN_PREVIEW";
    var (attachment, server, error) = await repository.GetStorageServerFileForContentAsync(id, publicId, user, action,
        context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    return attachment is null || server is null
        ? Results.NotFound(new { error })
        : new AttachmentContentResult(storage, server, attachment, download != true,
            ct => repository.ReadSavedResumeTextAsync(attachment, ct));
})
.WithName("ReadAttachmentStorageServerFile")
.WithOpenApi();

app.MapDelete("/api/attachment-storage-servers/{id:long}/files/{publicId:guid}", async (
    AttachmentRepository repository,
    long id,
    Guid publicId,
    HttpContext context) =>
{
    var user = CurrentUser(context);
    if (user.ClientId is not null || (!HasPermission(context, "settings.manage") && !HasPermission(context, "attachment.config.manage") && !HasPermission(context, "security.manage")))
        return Results.StatusCode(403);
    var (ok, error) = await repository.PurgeStorageServerFileAsync(id, publicId, user,
        context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString(), context.RequestAborted);
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
})
.WithName("PurgeAttachmentStorageServerFile")
.WithOpenApi();

app.MapPost("/api/attachment-storage-servers", async (AttachmentRepository repository, AttachmentStorageServer request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage") && !HasPermission(context, "attachment.config.manage")) return Results.StatusCode(403);
    var (item, error) = await repository.SaveStorageServerAsync(request, CurrentUser(context));
    return item is null ? Results.BadRequest(new { error }) : Results.Ok(item);
})
.WithName("SaveAttachmentStorageServer")
.WithOpenApi();

app.MapPost("/api/attachment-storage-servers/{id:long}/test", async (AttachmentRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage") && !HasPermission(context, "attachment.config.manage")) return Results.StatusCode(403);
    var result = await repository.TestStorageServerAsync(id);
    return result.Healthy ? Results.Ok(result) : Results.BadRequest(result);
})
.WithName("TestAttachmentStorageServer")
.WithOpenApi();

app.MapGet("/api/frevopilot/chat-threads/status", async (FrevoPilotChatStorageService chats, HttpContext context) =>
{
    if (!CanManageFrevoPilotChats(context)) return Results.StatusCode(403);
    context.Response.Headers.CacheControl = "private, no-store";
    return Results.Ok(await chats.GetStatusAsync(context.RequestAborted));
})
.WithName("GetFrevoPilotChatStorageStatus")
.WithOpenApi();

app.MapGet("/api/frevopilot/chat-threads", async (FrevoPilotChatStorageService chats, HttpContext context) =>
{
    if (!CanManageFrevoPilotChats(context)) return Results.StatusCode(403);
    context.Response.Headers.CacheControl = "private, no-store";
    return Results.Ok(await chats.ListAsync(CurrentUser(context).Id, context.RequestAborted));
})
.WithName("ListFrevoPilotChatThreads")
.WithOpenApi();

app.MapGet("/api/frevopilot/chat-threads/{threadId:guid}", async (FrevoPilotChatStorageService chats, Guid threadId, HttpContext context) =>
{
    if (!CanManageFrevoPilotChats(context)) return Results.StatusCode(403);
    context.Response.Headers.CacheControl = "private, no-store";
    var thread = await chats.GetAsync(threadId, CurrentUser(context).Id, context.RequestAborted);
    return thread is null ? Results.NotFound(new { error = "FrevoPilot chat was not found." }) : Results.Ok(thread);
})
.WithName("GetFrevoPilotChatThread")
.WithOpenApi();

app.MapPost("/api/frevopilot/chat-threads", async (FrevoPilotChatStorageService chats, SaveFrevoPilotChatThreadRequest request, HttpContext context) =>
{
    if (!CanManageFrevoPilotChats(context)) return Results.StatusCode(403);
    try
    {
        return Results.Ok(await chats.SaveAsync(null, request, CurrentUser(context).Id, context.RequestAborted));
    }
    catch (InvalidOperationException exception)
    {
        return Results.BadRequest(new { error = exception.Message });
    }
})
.WithName("CreateFrevoPilotChatThread")
.WithOpenApi();

app.MapPut("/api/frevopilot/chat-threads/{threadId:guid}", async (FrevoPilotChatStorageService chats, Guid threadId, SaveFrevoPilotChatThreadRequest request, HttpContext context) =>
{
    if (!CanManageFrevoPilotChats(context)) return Results.StatusCode(403);
    try
    {
        return Results.Ok(await chats.SaveAsync(threadId, request, CurrentUser(context).Id, context.RequestAborted));
    }
    catch (InvalidOperationException exception)
    {
        return Results.BadRequest(new { error = exception.Message });
    }
})
.WithName("UpdateFrevoPilotChatThread")
.WithOpenApi();

app.MapDelete("/api/frevopilot/chat-threads/{threadId:guid}", async (FrevoPilotChatStorageService chats, Guid threadId, HttpContext context) =>
{
    if (!CanManageFrevoPilotChats(context)) return Results.StatusCode(403);
    try
    {
        return await chats.DeleteAsync(threadId, CurrentUser(context).Id, context.RequestAborted)
            ? Results.NoContent()
            : Results.NotFound(new { error = "FrevoPilot chat was not found." });
    }
    catch (InvalidOperationException exception)
    {
        return Results.BadRequest(new { error = exception.Message });
    }
})
.WithName("DeleteFrevoPilotChatThread")
.WithOpenApi();

app.MapGet("/api/attachment-storage-servers/google/setup", async (
    AttachmentRepository repository,
    GoogleDriveOAuthService googleDrive,
    HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage") && !HasPermission(context, "attachment.config.manage"))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var server = (await repository.GetStorageServersAsync())
        .Where(item => item.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase))
        .OrderByDescending(item => item.IsDefaultWriteServer)
        .ThenBy(item => item.Id)
        .FirstOrDefault();
    var apiBaseUri = $"{context.Request.Scheme}://{context.Request.Host}{context.Request.PathBase}";
    try
    {
        return Results.Ok(BuildGoogleDriveOAuthSetup(googleDrive, server, apiBaseUri));
    }
    catch (InvalidOperationException exception)
    {
        return Results.BadRequest(new { error = exception.Message });
    }
})
.WithName("GetGoogleDriveOAuthSetup")
.WithOpenApi();

app.MapPost("/api/attachment-storage-servers/google/configure", async (
    AttachmentRepository repository,
    GoogleDriveOAuthService googleDrive,
    [FromForm] IFormFile? credentialFile,
    long? storageServerId,
    HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage") && !HasPermission(context, "attachment.config.manage"))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (credentialFile is null)
        return Results.BadRequest(new { error = "Select the downloaded Google Web OAuth client JSON file." });
    try
    {
        var apiBaseUri = $"{context.Request.Scheme}://{context.Request.Host}{context.Request.PathBase}";
        var callbackUrl = googleDrive.ResolveRedirectUri(apiBaseUri);
        var oauthClient = await googleDrive.ParseOAuthClientConfigurationAsync(
            credentialFile,
            callbackUrl,
            context.RequestAborted);
        var (server, ensureError) = await repository.EnsureGoogleDriveStorageServerAsync(storageServerId, CurrentUser(context));
        if (server is null) return Results.BadRequest(new { error = ensureError });
        var (configured, configureError) = await repository.ConfigureGoogleDriveOAuthAsync(server.Id, oauthClient, CurrentUser(context));
        return configured is null
            ? Results.BadRequest(new { error = configureError })
            : Results.Ok(BuildGoogleDriveOAuthSetup(googleDrive, configured, apiBaseUri));
    }
    catch (InvalidOperationException exception)
    {
        return Results.BadRequest(new { error = exception.Message });
    }
})
.DisableAntiforgery()
.WithMetadata(new RequestSizeLimitAttribute(128 * 1024))
.WithName("ConfigureGoogleDriveOAuth")
.WithOpenApi();

app.MapPost("/api/attachment-storage-servers/google/connect", async (
    AttachmentRepository repository,
    GoogleDriveOAuthService googleDrive,
    long? storageServerId,
    HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage") && !HasPermission(context, "attachment.config.manage"))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (server, error) = await repository.EnsureGoogleDriveStorageServerAsync(storageServerId, CurrentUser(context));
    if (server is null) return Results.BadRequest(new { error });
    try
    {
        var (credential, credentialError) = await repository.GetGoogleDriveCredentialAsync(server.Id);
        if (!string.IsNullOrWhiteSpace(credentialError)) return Results.BadRequest(new { error = credentialError });
        var portalOrigin = googleDrive.ResolvePortalOrigin(
            context.Request.Headers.Origin.ToString(),
            context.Request.Headers.Referer.ToString());
        var apiBaseUri = $"{context.Request.Scheme}://{context.Request.Host}{context.Request.PathBase}";
        var authorization = googleDrive.CreateAuthorizationRequest(
            server.Id,
            CurrentUser(context).Id,
            portalOrigin,
            apiBaseUri,
            server.BasePath,
            credential);
        return Results.Ok(new GoogleDriveConnectResponse
        {
            StorageServerId = authorization.StorageServerId,
            AuthorizationUrl = authorization.AuthorizationUrl
        });
    }
    catch (InvalidOperationException exception)
    {
        return Results.BadRequest(new { error = exception.Message });
    }
})
.WithName("ConnectGoogleDriveStorage")
.WithOpenApi();

app.MapGet("/api/attachment-storage-servers/{id:long}/google/status", async (
    AttachmentRepository repository,
    long id,
    HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage") && !HasPermission(context, "attachment.config.manage"))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (status, error) = await repository.GetGoogleDriveConnectionStatusAsync(id);
    return status is null ? Results.BadRequest(new { error }) : Results.Ok(status);
})
.WithName("GetGoogleDriveStorageStatus")
.WithOpenApi();

app.MapPost("/api/attachment-storage-servers/{id:long}/google/disconnect", async (
    AttachmentRepository repository,
    long id,
    HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage") && !HasPermission(context, "attachment.config.manage"))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (ok, error) = await repository.DisconnectGoogleDriveAsync(id, CurrentUser(context));
    return ok ? Results.Ok(new { disconnected = true }) : Results.BadRequest(new { error });
})
.WithName("DisconnectGoogleDriveStorage")
.WithOpenApi();

app.MapGet(GoogleDriveOAuthService.CallbackPath, async (
    AttachmentRepository repository,
    GoogleDriveOAuthService googleDrive,
    string? code,
    string? state,
    string? error,
    [FromQuery(Name = "error_description")] string? errorDescription,
    HttpContext context) =>
{
    GoogleDriveOAuthState oauthState;
    try
    {
        oauthState = googleDrive.ReadAndValidateState(state ?? "");
    }
    catch (InvalidOperationException exception)
    {
        return GoogleDrivePopupResult(context, "", false, exception.Message, null);
    }

    if (!string.IsNullOrWhiteSpace(error))
    {
        var message = string.IsNullOrWhiteSpace(errorDescription)
            ? $"Google authorization was cancelled ({error})."
            : errorDescription;
        return GoogleDrivePopupResult(context, oauthState.PortalOrigin, false, message, oauthState.StorageServerId);
    }

    try
    {
        var (credential, credentialError) = await repository.GetGoogleDriveCredentialAsync(oauthState.StorageServerId);
        if (!string.IsNullOrWhiteSpace(credentialError))
            return GoogleDrivePopupResult(context, oauthState.PortalOrigin, false, credentialError, oauthState.StorageServerId);
        var oauthClient = googleDrive.RequireOAuthClient(credential);
        var authorization = await googleDrive.CompleteAuthorizationAsync(
            code ?? "",
            oauthState,
            oauthClient,
            context.RequestAborted);
        var (server, connectionError) = await repository.CompleteGoogleDriveConnectionAsync(authorization);
        return server is null
            ? GoogleDrivePopupResult(context, oauthState.PortalOrigin, false, connectionError ?? "Google Drive could not be connected.", oauthState.StorageServerId)
            : GoogleDrivePopupResult(context, oauthState.PortalOrigin, true, "Google Drive connected and selected as the active attachment storage.", server.Id);
    }
    catch (Exception exception) when (exception is InvalidOperationException or HttpRequestException or TaskCanceledException)
    {
        return GoogleDrivePopupResult(context, oauthState.PortalOrigin, false, exception.Message, oauthState.StorageServerId);
    }
})
.WithName("CompleteGoogleDriveStorageConnection");

app.MapGet("/api/attachments", async (AttachmentRepository repository, string entityType, long entityId, HttpContext context) =>
    Results.Ok(await repository.GetAttachmentsAsync(entityType, entityId, CurrentUser(context))))
.WithName("GetEntityAttachments")
.WithOpenApi();

app.MapPost("/api/attachments", async (
    AttachmentRepository repository,
    [FromForm] AttachmentUploadRequest request,
    HttpContext context,
    ILoggerFactory loggerFactory) =>
{
    if (request.File is null)
        return Results.BadRequest(new { error = "Select a file." });
    var metadata = new AttachmentUploadMetadata
    {
        FieldConfigurationId = request.FieldConfigurationId,
        EntityType = request.EntityType ?? "",
        EntityId = request.EntityId,
        DocumentNumber = request.DocumentNumber ?? "",
        IssueDate = request.IssueDate,
        ExpiryDate = request.ExpiryDate
    };
    try
    {
        var (attachment, error) = await repository.UploadAsync(metadata, request.File, CurrentUser(context),
            context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString(), context.RequestAborted);
        return attachment is null ? Results.BadRequest(new { error }) : Results.Created($"/api/attachments/{attachment.PublicId}", attachment);
    }
    catch (Exception exception)
    {
        loggerFactory.CreateLogger("AttachmentUpload").LogError(exception,
            "Attachment upload failed for entity {EntityType}/{EntityId} and field {FieldConfigurationId}.",
            metadata.EntityType, metadata.EntityId, metadata.FieldConfigurationId);
        return Results.Problem(
            title: "Attachment upload failed",
            detail: "The document could not be uploaded. Please retry or contact support.",
            statusCode: StatusCodes.Status500InternalServerError);
    }
})
.DisableAntiforgery()
.WithMetadata(new RequestSizeLimitAttribute(30L * 1024 * 1024))
.WithName("UploadAttachment")
.WithOpenApi();

app.MapGet("/api/attachments/{publicId:guid}/content", async (
    AttachmentRepository repository,
    AttachmentStorageService storage,
    Guid publicId,
    bool? download,
    HttpContext context) =>
{
    var action = download == true ? "DOWNLOAD" : "PREVIEW";
    var (attachment, server, error) = await repository.GetForContentAsync(publicId, CurrentUser(context), action,
        context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    return attachment is null || server is null
        ? Results.NotFound(new { error })
        : new AttachmentContentResult(storage, server, attachment, download != true,
            ct => repository.ReadSavedResumeTextAsync(attachment, ct));
})
.WithName("ReadAttachmentContent")
.WithOpenApi();

app.MapPost("/api/attachments/{publicId:guid}/access-ticket", async (
    AttachmentRepository repository,
    Guid publicId,
    JsonElement body,
    HttpContext context) =>
{
    var purpose = body.TryGetProperty("purpose", out var value) ? value.GetString() ?? "Preview" : "Preview";
    var (ticket, error) = await repository.IssueAccessTicketAsync(publicId, CurrentUser(context), purpose,
        context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    return ticket is null ? Results.NotFound(new { error }) : Results.Ok(ticket);
})
.WithName("IssueAttachmentAccessTicket")
.WithOpenApi();

app.MapDelete("/api/attachments/{publicId:guid}", async (AttachmentRepository repository, Guid publicId, HttpContext context) =>
{
    var (ok, error) = await repository.DeleteAsync(publicId, CurrentUser(context),
        context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
})
.WithName("DeleteAttachment")
.WithOpenApi();

app.MapPost("/api/attachments/{publicId:guid}/verify", async (AttachmentRepository repository, Guid publicId, HttpContext context) =>
{
    var (item, error) = await repository.ReviewAsync(publicId, true, "", CurrentUser(context),
        context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    return item is null ? Results.BadRequest(new { error }) : Results.Ok(item);
})
.WithName("VerifyAttachment")
.WithOpenApi();

app.MapPost("/api/attachments/{publicId:guid}/reject", async (AttachmentRepository repository, Guid publicId, AttachmentReviewRequest request, HttpContext context) =>
{
    var (item, error) = await repository.ReviewAsync(publicId, false, request.Reason, CurrentUser(context),
        context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    return item is null ? Results.BadRequest(new { error }) : Results.Ok(item);
})
.WithName("RejectAttachment")
.WithOpenApi();

app.MapGet("/api/public/attachments/content", async (
    AttachmentRepository repository,
    AttachmentStorageService storage,
    string token,
    HttpContext context) =>
{
    var (attachment, server, purpose) = await repository.ConsumeAccessTicketAsync(token,
        context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    return attachment is null || server is null
        ? Results.NotFound()
        : new AttachmentContentResult(storage, server, attachment, !purpose!.Equals("Download", StringComparison.OrdinalIgnoreCase),
            ct => repository.ReadSavedResumeTextAsync(attachment, ct));
})
.WithName("ReadAttachmentByTicket")
.WithOpenApi();

app.MapGet("/api/dashboard", async (DashboardRepository repository, int? clientId, string? month, HttpContext context) =>
{
    var user = CurrentUser(context);
    var effectiveClientId = DashboardRepository.ResolveClientId(user, clientId);
    try { return Results.Ok(await repository.GetAsync(effectiveClientId, user, month)); }
    catch (InvalidOperationException exception) when (exception.Message == "Select a valid dashboard month in yyyy-MM format.")
    { return Results.BadRequest(new { error = exception.Message }); }
})
.WithName("GetDashboard")
.WithOpenApi();

app.MapGet("/api/workflows", async (WorkflowRepository repository, HttpContext context) =>
{
    if (!HasPermission(context,"workflow.manage")) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var rows = await repository.GetAsync();
    return Results.Ok(SelectedClientAccess.IsSelected(user)
        ? rows.Where(row => row.ClientId is null or 0 || row.ClientId == user.ClientId)
        : rows);
});
app.MapGet("/api/workflows/activities", async (WorkflowRepository repository, HttpContext context) => HasPermission(context,"workflow.manage") ? Results.Ok(await repository.GetActivitiesAsync()) : Results.StatusCode(403));
app.MapGet("/api/workflows/activities/catalog", async (WorkflowRepository repository, HttpContext context) => HasPermission(context,"workflow.manage") ? Results.Ok(await repository.GetActivitiesForSetupAsync()) : Results.StatusCode(403));
app.MapGet("/api/workflows/action-rules", async (WorkflowRepository repository, HttpContext context) => HasPermission(context,"workflow.manage") ? Results.Ok(await repository.GetActionRulesForSetupAsync()) : Results.StatusCode(403));
app.MapGet("/api/workflows/approvers", async (WorkflowRepository repository, HttpContext context) => HasPermission(context,"workflow.manage") ? Results.Ok(await repository.GetApproversAsync()) : Results.StatusCode(403));
app.MapGet("/api/workflows/approver-preview", async (WorkflowRepository repository, string? approverType, int? clientId, int? approverUserId, HttpContext context) => HasPermission(context,"workflow.manage") ? Results.Ok(await repository.GetApproverPreviewAsync(approverType,clientId,approverUserId)) : Results.StatusCode(403));
app.MapGet("/api/workflows/departments", async (WorkflowRepository repository, int clientId, HttpContext context) => HasPermission(context,"workflow.manage") ? Results.Ok(await repository.GetDepartmentsAsync(clientId)) : Results.StatusCode(403));
app.MapGet("/api/workflows/department-heads", async (WorkflowRepository repository, int clientId, HttpContext context) => HasPermission(context,"workflow.manage") ? Results.Ok(await repository.GetDepartmentHeadsAsync(clientId)) : Results.StatusCode(403));
app.MapPost("/api/workflows/department-heads", async (WorkflowRepository repository, SaveDepartmentHeadAssignmentRequest request, HttpContext context) => { if(!HasPermission(context,"workflow.manage")) return Results.StatusCode(403); if(request.ClientId<=0||string.IsNullOrWhiteSpace(request.Department)||request.UserId<=0)return Results.BadRequest(new{error="Client, department, and assigned user are required."}); return Results.Ok(await repository.SaveDepartmentHeadAsync(request)); });
app.MapPost("/api/workflows", async (WorkflowRepository repository, SaveWorkflowRequest request, HttpContext context) => { if(!HasPermission(context,"workflow.manage")) return Results.StatusCode(403); var(row,error)=await repository.SaveAsync(request); return row is null ? Results.Conflict(new{error}) : Results.Ok(row); });
app.MapPost("/api/workflows/activities", async (WorkflowRepository repository, SaveWorkflowActivityRequest request, HttpContext context) => { if(!HasPermission(context,"workflow.manage")) return Results.StatusCode(403); if(string.IsNullOrWhiteSpace(request.ActivityCode)||string.IsNullOrWhiteSpace(request.DisplayName)||string.IsNullOrWhiteSpace(request.ModuleCode)||string.IsNullOrWhiteSpace(request.ResourceType)) return Results.BadRequest(new{error="Activity code, activity name, module, and record type are required."}); return Results.Ok(await repository.SaveActivityAsync(request)); });
app.MapPost("/api/workflows/action-rules", async (WorkflowRepository repository, SaveWorkflowActionRuleRequest request, HttpContext context) => { if(!HasPermission(context,"workflow.manage")) return Results.StatusCode(403); if(string.IsNullOrWhiteSpace(request.ActivityCode)||string.IsNullOrWhiteSpace(request.HttpMethod)||string.IsNullOrWhiteSpace(request.PathPattern)||string.IsNullOrWhiteSpace(request.ResourceType)||string.IsNullOrWhiteSpace(request.ResourceIdSource)) return Results.BadRequest(new{error="Activity, method, path, resource type, and resource id source are required."}); if(!request.ResourceIdSource.Contains('.')) return Results.BadRequest(new{error="Resource id source must use scope.field format, for example route.id or body.employeeId."}); return Results.Ok(await repository.SaveActionRuleAsync(request)); });
app.MapPost("/api/workflows/start", async (WorkflowRepository repository, StartWorkflowRequest request, HttpContext context) => { if(request.ResourceType.Equals(EssMssRepository.ProfileEditResource,StringComparison.OrdinalIgnoreCase)) return Results.BadRequest(new{error="Submit profile edit requests from your ESS profile."}); var item=await repository.StartAsync(request,CurrentUser(context).Id); return item is null ? Results.BadRequest(new {error="Workflow cannot start. Check stages and approver setup."}) : Results.Ok(item); });
app.MapGet("/api/workflows/tasks/pending", async (WorkflowRepository repository,HttpContext context) => Results.Ok(await repository.PendingAsync(CurrentUser(context).Id)));
app.MapGet("/api/workflows/requests/mine", async (WorkflowRepository repository,long? instanceId,HttpContext context) => Results.Ok(await repository.RequesterProgressAsync(CurrentUser(context).Id,instanceId)));
app.MapGet("/api/workflows/tasks/actioned", async (WorkflowRepository repository,string? scope,HttpContext context) =>
{
    var all = scope?.Equals("all", StringComparison.OrdinalIgnoreCase) == true && HasPermission(context, "workflow.manage");
    return Results.Ok(await repository.ActionedAsync(CurrentUser(context).Id, all));
});
app.MapGet("/api/workflows/tasks/{taskId:long}/recruitment-job-description", async (WorkflowRepository repository, RecruitmentPipelineRepository recruitmentPipeline, long taskId, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!await repository.CanReviewTaskAsync(taskId, user.Id) && !HasPermission(context, "workflow.manage")) return Results.StatusCode(403);
    var instance = await repository.GetInstanceForTaskAsync(taskId);
    if (instance is null || !instance.ResourceType.Equals("RecruitmentJobDescription", StringComparison.OrdinalIgnoreCase) || !long.TryParse(instance.ResourceId, out var jobDescriptionId)) return Results.NotFound();
    var row = await recruitmentPipeline.GetJobDescriptionVersionAsync(jobDescriptionId, user);
    return row is null ? Results.NotFound() : Results.Ok(row);
});
app.MapGet("/api/workflows/history", async (WorkflowRepository repository,HttpContext context) => HasPermission(context,"workflow.manage") ? Results.Ok(await repository.GetInstancesAsync()) : Results.StatusCode(403));
app.MapGet("/api/workflows/{instanceId:long}/history", async (WorkflowRepository repository,long instanceId,HttpContext context) => Results.Ok(await repository.HistoryAsync(instanceId)));
app.MapPost("/api/workflows/tasks/{taskId:long}/{action}", async (WorkflowRepository repository, EssMssRepository essRepository, PayRunRepository payRuns, RecruitmentRepository recruitment, RecruitmentTalentRepository recruitmentTalent, RecruitmentPipelineRepository recruitmentPipeline, RecruitmentCaseRepository recruitmentCases, RecruitmentCandidateActionRepository candidateActions, RecruitmentPipelineActionService pipelineActions, RecruitmentLifecycleNotificationService lifecycleNotifications, NotificationRepository notifications, NotificationAutomationRepository notificationAutomation,long taskId,string action,WorkflowActionRequest request,HttpContext context) =>
{
    if(action is not ("Approved" or "Rejected" or "Sent Back")) return Results.BadRequest();
    var user=CurrentUser(context);
    if (!await recruitmentPipeline.CanActOnStageWorkflowAsync(await repository.GetInstanceForTaskAsync(taskId), user)) return Results.StatusCode(403);
    bool task;
    try
    {
        task = await repository.ActionAsync(taskId,user.Id,action,request.Comment,request.ProjectRollVerified);
    }
    catch (AttendancePeriodLockedException exception)
    {
        return Results.Conflict(new { error = exception.Message });
    }
    catch (AttendanceApprovalException exception)
    {
        return Results.Conflict(new { error = exception.Message });
    }
    if(!task)return Results.NotFound();
    var instance=await repository.GetInstanceForTaskAsync(taskId);
    if(instance?.ResourceType=="TravelRequest")await essRepository.SyncTravelWorkflowStatusAsync(instance.ResourceId,instance.Status);
    if(instance?.ResourceType=="ExpenseClaim")await essRepository.SyncExpenseWorkflowStatusAsync(instance.ResourceId,instance.Status);
    if(instance?.ResourceType=="RecruitmentRequisition")
    {
        await recruitment.SyncWorkflowStatusAsync(instance.ResourceId,instance.Status,user.Id);
        if(instance.Status=="Approved" && long.TryParse(instance.ResourceId,out var approvedRequisitionId))
        {
            var (_, launchError) = await recruitmentPipeline.EnsureApprovedRequisitionLaunchAsync(approvedRequisitionId,user,true);
            if(launchError.Length>0)return Results.Conflict(new{error=launchError});
        }
    }
    if(instance?.ResourceType=="RecruitmentBudget" && long.TryParse(instance.ResourceId,out var budgetRequisitionId))
        await recruitment.SyncBudgetApprovalAsync(budgetRequisitionId,instance.Id,instance.Status);
    if(instance?.ResourceType=="RecruitmentOffer")
    {
        await recruitmentTalent.SyncOfferWorkflowStatusAsync(instance.ResourceId,instance.Status,user,instance.Id);
        if(long.TryParse(instance.ResourceId,out var workflowOfferId))
        {
            await recruitmentCases.AdvanceHiringCaseForOfferMilestoneAsync(workflowOfferId,user);
            if(instance.Status is "Approved" or "Rejected")
                await lifecycleNotifications.QueueOfferMilestoneAsync(workflowOfferId,instance.Status,user);
        }
    }
    if(instance?.ResourceType==RecruitmentTalentRepository.FinalOfferResource && instance.Status=="Approved"
        && long.TryParse(instance.ResourceId,out var finalOfferId))
    {
        var (_, finalError) = await recruitmentTalent.GenerateFinalOfferAsync(finalOfferId,instance.Id,user,context.RequestAborted);
        if(finalError.Length>0)return Results.Conflict(new { error="Approval saved. Final PDF needs retry: " + finalError });
        var finalOffer = (await recruitmentTalent.GetOffersAsync(user, null)).FirstOrDefault(row => row.Id == finalOfferId);
        if(finalOffer is not null) await ApplyRecruitmentDecisionAsync(finalOffer.ApplicationId,"DocumentsVerified",user,recruitmentPipeline,pipelineActions,candidateActions,recruitmentCases);
    }
    if(instance?.ResourceType=="RecruitmentPipelineTransition" && instance.ResourceId.StartsWith("MOM:") && long.TryParse(instance.ResourceId[4..],out var momDocumentId))
    {
        var momApplicationIds = await recruitmentCases.SyncJobMomApprovalAsync(momDocumentId,instance.Id,instance.Status);
        foreach (var momApplicationId in momApplicationIds)
            await ApplyRecruitmentDecisionAsync(momApplicationId,"MOM_APPROVED",user,recruitmentPipeline,pipelineActions,candidateActions,recruitmentCases);
    }
    if(instance?.ResourceType=="RecruitmentJobDescription" && long.TryParse(instance.ResourceId,out var jobDescriptionId))await recruitmentPipeline.SyncJobDescriptionWorkflowStatusAsync(jobDescriptionId,instance.Status,user);
    if(instance?.ResourceType=="RecruitmentPipelineTransition" && instance.ResourceId.StartsWith("HIRING_CASE:",StringComparison.OrdinalIgnoreCase) && long.TryParse(instance.ResourceId[12..],out var hiringCaseAdvanceRequestId))
    {
        var (approvedCase, hiringCaseError) = await recruitmentCases.SyncHiringCaseAdvanceWorkflowStatusAsync(hiringCaseAdvanceRequestId,instance.Status,user);
        if(hiringCaseError.Length>0)return Results.Conflict(new{error=hiringCaseError});
        // Approval applies exactly its requested transition, then re-evaluates the next
        // stage's own evidence gates. Never require a second manual click to resume it.
        if(instance.Status=="Approved" && approvedCase is not null)
            await recruitmentCases.AdvanceHiringCaseAutomationAsync(approvedCase.Id,user);
    }
    else if(instance?.ResourceType=="RecruitmentPipelineTransition" && long.TryParse(instance.ResourceId,out var transitionRequestId))
    {
        var transition = await recruitmentPipeline.SyncTransitionWorkflowStatusAsync(transitionRequestId,instance.Status,user);
        if(transition.Result?.Status=="Applied")
        {
            await pipelineActions.ExecuteAsync(transition.Result.ApplicationId,"OnApproval",user);
            await pipelineActions.ExecuteAsync(transition.Result.ApplicationId,"OnExit",user);
            var entry = await pipelineActions.ExecuteAsync(transition.Result.ApplicationId,"OnEntry",user);
            if (!entry.Executions.Any(item => item.ActionCode=="GENERATE_ACTION_LINK"))
                await candidateActions.EnsureForCurrentStageAsync(transition.Result.ApplicationId,user);
            await recruitmentCases.AdvanceHiringCaseForCandidateMilestoneAsync(transition.Result.ApplicationId,"ProfilesSelected",user);
        }
    }
    if(instance?.ResourceType=="RecruitmentPipelineStageAction")
    {
        var completion = await pipelineActions.CompleteWorkflowAsync(instance.Id,instance.Status);
        if(completion.Approved && completion.ApplicationId>0)
        {
            await pipelineActions.ExecuteAsync(completion.ApplicationId,"OnApproval",user,completion.StageInstanceId);
            if(completion.ResumeSubmission)
            {
                var submissionActions = await pipelineActions.ExecuteAsync(completion.ApplicationId,"OnSubmission",user,completion.StageInstanceId);
                if(!submissionActions.HasBlockingFailure)
                    await ApplyRecruitmentDecisionAsync(completion.ApplicationId,"Submitted",user,recruitmentPipeline,pipelineActions,candidateActions,recruitmentCases,completion.StageInstanceId);
            }
            else
            {
                // Idempotent entry actions resume only this still-current stage; an old
                // approval callback must never trigger an unrelated later stage.
                await pipelineActions.ExecuteAsync(completion.ApplicationId,"OnEntry",user,completion.StageInstanceId);
            }
        }
    }
    if(instance?.ResourceType=="PayRun" && int.TryParse(instance.ResourceId,out var payRunId))
    {
        if(instance.Status=="Approved") await payRuns.ApproveAsync(payRunId);
        if(instance.Status is "Rejected" or "Sent Back") await payRuns.RecallAsync(payRunId);
    }
    if(instance is not null && !string.IsNullOrWhiteSpace(instance.ActivityCode))
    {
        var eventRoot=instance.ActivityCode.EndsWith(".SUBMIT",StringComparison.OrdinalIgnoreCase)?instance.ActivityCode[..^7]:instance.ActivityCode;
        var outcome=action=="Approved"&&instance.Status=="Pending"?"APPROVAL_ASSIGNED":action.ToUpperInvariant().Replace(" ","_");
        var clientId=await notificationAutomation.ResolveClientIdAsync(instance.ResourceType,instance.ResourceId)??instance.ClientId??user.ClientId;
        await notifications.PublishEventAsync(new NotificationEvent{EventCode=$"{eventRoot}.{outcome}",ResourceType=instance.ResourceType,ResourceId=instance.ResourceId,ClientId=clientId,ActorUserId=user.Id,ActorName=user.DisplayName,ActorEmail=user.Email,PayloadJson=System.Text.Json.JsonSerializer.Serialize(new{Action=action,Status=instance.Status,Comment=request.Comment,TaskId=taskId,WorkflowInstanceId=instance.Id})});
    }
    return Results.NoContent();
});

app.MapGet("/api/ess/leave/balances", async (EssMssRepository repository, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!user.Permissions.Contains("ess.self", StringComparer.OrdinalIgnoreCase) || user.EmployeeId is null)
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    try
    {
        return Results.Ok(await repository.GetLeaveBalancesAsync(user.EmployeeId.Value, user.ClientId));
    }
    catch (Exception exception)
    {
        return Results.Problem(detail: exception.Message, statusCode: StatusCodes.Status500InternalServerError);
    }
})
.WithName("GetEssLeaveBalances")
.WithOpenApi();

app.MapEmployeeProfileCompletion();
app.MapEmployeeFields();

app.MapEssProfile(CurrentUser);
app.MapEssProfileDocuments(CurrentUser);

app.MapGet("/api/ess/features", async (EssMssRepository repository, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!user.Permissions.Contains("ess.self", StringComparer.OrdinalIgnoreCase) || user.EmployeeId is null)
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    return Results.Ok(await repository.GetFeatureAccessAsync(user.EmployeeId.Value, user.ClientId));
})
.WithName("GetEssFeatures")
.WithOpenApi();

app.MapGet("/api/ess-admin/settings", async (EssMssRepository repository, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage") && !HasPermission(context, "employees.manage"))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    return Results.Ok(await repository.GetEssClientSettingsAsync(CurrentUser(context).ClientId));
})
.WithName("GetEssClientSettings")
.WithOpenApi();

app.MapPost("/api/ess-admin/settings", async (EssMssRepository repository, EssClientSetting setting, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage") && !HasPermission(context, "employees.manage"))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (setting.ClientId <= 0) return Results.BadRequest(new { error = "Select a client." });
    if (!CanAccessClient(context, setting.ClientId)) return Results.StatusCode(403);
    try { return Results.Ok(await repository.SaveEssClientSettingAsync(setting, CurrentUser(context).Id)); }
    catch (InvalidOperationException ex) { return Results.BadRequest(new { error = ex.Message }); }
})
.WithName("SaveEssClientSetting")
.WithOpenApi();

app.MapGet("/api/ess/leave/requests", async (EssMssRepository repository, HttpContext context) => { var user=CurrentUser(context); return user.EmployeeId is null ? Results.StatusCode(403) : Results.Ok(await repository.GetLeaveRequestsAsync(user.EmployeeId.Value,user.ClientId)); });
app.MapGet("/api/ess/attendance/regularization-options", async (EssMssRepository repository, HttpContext context) => { var user = CurrentUser(context); return user.EmployeeId is null || !user.Permissions.Contains("ess.self", StringComparer.OrdinalIgnoreCase) ? Results.StatusCode(403) : Results.Ok(await repository.GetRegularizationOptionsAsync(user.EmployeeId.Value, user.ClientId)); });
app.MapGet("/api/ess/leave/requests/{id:long}/trail", async (EssMssRepository repository, long id, HttpContext context) => { var user=CurrentUser(context); if(user.EmployeeId is null)return Results.StatusCode(403); var trail=await repository.GetLeaveRequestTrailAsync(id,user.EmployeeId.Value,user.ClientId); return trail is null ? Results.NotFound() : Results.Ok(trail); });
app.MapGet("/api/ess/pay/payslips", async (EssMssRepository repository, HttpContext context) => { var user=CurrentUser(context); return user.EmployeeId is null ? Results.StatusCode(403) : Results.Ok(await repository.GetPayslipsAsync(user.EmployeeId.Value,user.ClientId)); });
app.MapGet("/api/ess/pay/payslips/{payRunId:int}", async (EssMssRepository repository, int payRunId, HttpContext context) => { var user=CurrentUser(context); if(user.EmployeeId is null)return Results.StatusCode(403); var document=await repository.GetPayslipDocumentAsync(user.EmployeeId.Value,user.ClientId,payRunId); return document is null ? Results.NotFound() : Results.Ok(document); });
app.MapGet("/api/ess/tax", async (EssMssRepository repository, HttpContext context) => { var user=CurrentUser(context); return user.EmployeeId is null ? Results.StatusCode(403) : Results.Ok(await repository.GetTaxPortalAsync(user.EmployeeId.Value,user.ClientId)); });
app.MapPost("/api/ess/tax/regime", async (EssMssRepository repository, SaveEssTaxRegimeRequest request, HttpContext context) => { var user=CurrentUser(context); if(!user.Permissions.Contains("ess.self",StringComparer.OrdinalIgnoreCase)||user.EmployeeId is null)return Results.StatusCode(403); var(ok,error)=await repository.SaveTaxRegimeAsync(user.EmployeeId.Value,user.ClientId,request); return ok ? Results.NoContent() : Results.BadRequest(new{error}); });
app.MapPost("/api/ess/tax/declarations", async (EssMssRepository repository, SaveEssTaxDeclarationsRequest request, HttpContext context) => { var user=CurrentUser(context); if(!user.Permissions.Contains("ess.self",StringComparer.OrdinalIgnoreCase)||user.EmployeeId is null)return Results.StatusCode(403); var(ok,error)=await repository.SaveTaxDeclarationsAsync(user.EmployeeId.Value,user.ClientId,request); return ok ? Results.NoContent() : Results.BadRequest(new{error}); });
app.MapGet("/api/ess/dashboard/attendance", async (EssMssRepository repository, string month, HttpContext context) => { var user=CurrentUser(context); return user.EmployeeId is null ? Results.StatusCode(403) : Results.Ok(await repository.GetAttendanceSummaryAsync(user.EmployeeId.Value,user.ClientId,month)); });
app.MapGet("/api/ess/dashboard/attendance/daily", async (EssMssRepository repository, string month, HttpContext context) => { var user=CurrentUser(context); return user.EmployeeId is null ? Results.StatusCode(403) : Results.Ok(await repository.GetDailyAttendanceAsync(user.EmployeeId.Value,user.ClientId,month)); });
app.MapGet("/api/ess/attendance/history", async (EssMssRepository repository, string month, string? scope, HttpContext context) => { var user=CurrentUser(context); if(!user.Permissions.Contains("ess.self",StringComparer.OrdinalIgnoreCase)||user.EmployeeId is null)return Results.StatusCode(403); var result=await repository.GetAttendanceHistoryAsync(user.EmployeeId.Value,user.ClientId,month,scope??"calendar-month"); return result is null ? Results.BadRequest(new{error=new{code="ATTENDANCE_POLICY_INVALID",message="Attendance month or employee mapping is invalid."}}) : Results.Ok(result); });
app.MapGet("/api/ess/attendance/today", async (EssMssRepository repository, HttpContext context) => { var user=CurrentUser(context); if(!user.Permissions.Contains("ess.self",StringComparer.OrdinalIgnoreCase)||user.EmployeeId is null)return Results.StatusCode(403); var state=await repository.GetAttendanceTodayAsync(user.EmployeeId.Value,user.ClientId); return state is null ? Results.NotFound(new{error="Active employee attendance profile was not found."}) : Results.Ok(state); });
app.MapPost("/api/ess/attendance/punch/validate", async (EssMssRepository repository, ValidateAttendancePunchRequest request, HttpContext context) => { var user=CurrentUser(context); if(!user.Permissions.Contains("ess.self",StringComparer.OrdinalIgnoreCase)||!user.Permissions.Contains("ess.attendance.mark",StringComparer.OrdinalIgnoreCase)||user.EmployeeId is null)return Results.StatusCode(403); return Results.Ok(await repository.ValidateAttendancePunchAsync(user.EmployeeId.Value,user.ClientId,request)); });
app.MapPost("/api/ess/attendance/punch", async (EssMssRepository repository, ValidateAttendancePunchRequest request, HttpContext context) => { var user=CurrentUser(context); if(!user.Permissions.Contains("ess.self",StringComparer.OrdinalIgnoreCase)||!user.Permissions.Contains("ess.attendance.mark",StringComparer.OrdinalIgnoreCase)||user.EmployeeId is null)return Results.StatusCode(403); var result=await repository.RecordAttendancePunchAsync(user.EmployeeId.Value,user.ClientId,request); return result.PunchRecorded ? Results.Created($"/api/ess/attendance/punch/{result.PunchId}",result) : Results.BadRequest(result); });
BrowserAttendanceEndpoints.Map(app, CurrentUser);
AttendanceApprovalEndpoints.Map(app, CurrentUser);
app.MapGet("/api/ess/mss/attendance/groups", async (LeaveAttendanceRepository repository, HttpContext context) =>
{
    var user = CurrentUser(context);
    return !HasMssAttendanceAccess(context) || !user.ClientId.HasValue
        ? Results.StatusCode(StatusCodes.Status403Forbidden)
        : Results.Ok(await repository.GetAttendanceGroupsAsync(user.ClientId.Value, ResolveMssAttendanceReportingManagerUserId(context)));
});
app.MapGet("/api/ess/mss/attendance/monthly", async (LeaveAttendanceRepository repository, string month, int? workLocationId, HttpContext context) =>
{
    var user = CurrentUser(context);
    return !HasMssAttendanceAccess(context) || !user.ClientId.HasValue
        ? Results.StatusCode(StatusCodes.Status403Forbidden)
        : Results.Ok(await repository.GetMonthlyAttendanceAsync(user.ClientId.Value, month, workLocationId, ResolveMssAttendanceReportingManagerUserId(context)));
});
app.MapGet("/api/ess/mss/attendance/daily-grid", async (LeaveAttendanceRepository repository, string month, int? workLocationId, HttpContext context) =>
{
    var user = CurrentUser(context);
    return !HasMssAttendanceAccess(context) || !user.ClientId.HasValue
        ? Results.StatusCode(StatusCodes.Status403Forbidden)
        : Results.Ok(await repository.GetDailyAttendanceMonthAsync(user.ClientId.Value, month, workLocationId, ResolveMssAttendanceReportingManagerUserId(context)));
});
app.MapGet("/api/ess/mss/attendance/context", async (LeaveAttendanceRepository repository, string month, int? workLocationId, HttpContext context) =>
{
    var user = CurrentUser(context);
    return !HasMssAttendanceAccess(context) || !user.ClientId.HasValue
        ? Results.StatusCode(StatusCodes.Status403Forbidden)
        : Results.Ok(await repository.GetAttendanceReviewContextAsync(user.ClientId.Value, month, workLocationId, ResolveMssAttendanceReportingManagerUserId(context)));
});
app.MapGet("/api/ess/mss/attendance/leave-types", async (LeaveAttendanceRepository repository, HttpContext context) =>
{
    var user = CurrentUser(context);
    return !HasMssAttendanceAccess(context) || !user.ClientId.HasValue
        ? Results.StatusCode(StatusCodes.Status403Forbidden)
        : Results.Ok(await repository.GetLeaveTypesAsync(user.ClientId.Value));
});
app.MapGet("/api/ess/mss/attendance/dropdowns", async (OrganizationRepository repository, HttpContext context) =>
{
    var user = CurrentUser(context);
    return !HasMssAttendanceAccess(context) || !user.ClientId.HasValue
        ? Results.StatusCode(StatusCodes.Status403Forbidden)
        : Results.Ok(await repository.GetDropdownMastersForClientAsync(user.ClientId.Value));
});
app.MapPost("/api/ess/mss/attendance/daily/batch-jobs", async (LeaveAttendanceRepository repository, SaveDailyAttendanceBatchRequest request, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!HasMssAttendanceAccess(context) || !user.ClientId.HasValue || request.ClientId != user.ClientId.Value)
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var reportingManagerUserId = ResolveMssAttendanceReportingManagerUserId(context);
    var requestedEmployeeIds = request.Rows.Select(row => row.EmployeeId)
        .Concat(request.RollupEmployeeIds ?? [])
        .Distinct()
        .ToArray();
    if (!await repository.AreActiveEmployeesInAttendanceScopeAsync(user.ClientId.Value, reportingManagerUserId, requestedEmployeeIds))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (job, error) = await repository.StartDailyAttendanceBatchJobAsync(request, user.Email, reportingManagerUserId);
    if (job is null && string.Equals(error, LeaveAttendanceRepository.ManagedAttendanceScopeError, StringComparison.Ordinal))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    return job is null ? Results.BadRequest(new { error }) : Results.Accepted($"/api/ess/mss/attendance/daily/batch-jobs/{job.JobId}", job);
});
app.MapGet("/api/ess/mss/attendance/daily/batch-jobs/{jobId:guid}", async (LeaveAttendanceRepository repository, Guid jobId, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!HasMssAttendanceAccess(context) || !user.ClientId.HasValue)
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var job = await repository.GetDailyAttendanceBatchJobForRequesterAsync(jobId, user.ClientId.Value, user.Email);
    return job is null ? Results.NotFound(new { error = "Attendance batch job not found." }) : Results.Ok(job);
});
app.MapGet("/api/ess/dashboard/holidays", async (EssMssRepository repository, string month, HttpContext context) => Results.Ok(await repository.GetHolidaysAsync(CurrentUser(context).ClientId,month)));
app.MapGet("/api/ess/dashboard/birthdays", async (EssMssRepository repository, HttpContext context) => Results.Ok(await repository.GetTodaysBirthdaysAsync(CurrentUser(context).ClientId)));
app.MapPost("/api/ess/leave/requests", async (EssMssRepository repository, WorkflowRepository workflows, CreateEssLeaveRequest request, HttpContext context) => { var user=CurrentUser(context); if(!user.Permissions.Contains("ess.self",StringComparer.OrdinalIgnoreCase)||user.EmployeeId is null)return Results.StatusCode(403); var(result,error)=await repository.CreateLeaveRequestAsync(user.EmployeeId.Value,user.ClientId,request,workflows,user.Id); return result is null ? Results.BadRequest(new{error}) : Results.Created($"/api/ess/leave/requests/{result.Id}",result); });

app.MapGet("/api/ess/travel/options", async (EssMssRepository repository, HttpContext context) => { var user=CurrentUser(context); return user.EmployeeId is null ? Results.StatusCode(403) : Results.Ok(await repository.GetTravelOptionsAsync(user.EmployeeId.Value,user.ClientId)); });
app.MapGet("/api/ess/travel/requests", async (EssMssRepository repository, HttpContext context) => { var user=CurrentUser(context); return user.EmployeeId is null ? Results.StatusCode(403) : Results.Ok(await repository.GetTravelRequestsAsync(user.EmployeeId.Value,user.ClientId)); });
app.MapGet("/api/ess/travel/requests/{id:long}", async (EssMssRepository repository,long id,HttpContext context) => { var user=CurrentUser(context); if(user.EmployeeId is null)return Results.StatusCode(403); var request=await repository.GetTravelRequestAsync(id,user.EmployeeId.Value,user.ClientId); return request is null ? Results.NotFound() : Results.Ok(request); });
app.MapPost("/api/ess/travel/requests", async (EssMssRepository repository, SaveEssTravelRequest request, HttpContext context) => { var user=CurrentUser(context); if(!user.Permissions.Contains("ess.self",StringComparer.OrdinalIgnoreCase)||user.EmployeeId is null)return Results.StatusCode(403); var(result,error)=await repository.SaveTravelDraftAsync(user.EmployeeId.Value,user.ClientId,request); return result is null ? Results.BadRequest(new{error}) : Results.Ok(result); });
app.MapPost("/api/ess/travel/requests/{id:long}/submit", async (EssMssRepository repository, WorkflowRepository workflows,long id,HttpContext context) =>
{
    var user=CurrentUser(context);
    if(!user.Permissions.Contains("ess.self",StringComparer.OrdinalIgnoreCase)||user.EmployeeId is null)return Results.StatusCode(403);
    var(result,error)=await repository.SubmitTravelRequestAsync(user.EmployeeId.Value,user.ClientId,id);
    if(result is null)return Results.BadRequest(new{error});
    var workflowId=await workflows.GetDefaultIdAsync("TravelRequest",user.ClientId);
    if(workflowId is not null) await workflows.StartAsync(new StartWorkflowRequest{WorkflowId=workflowId.Value,ResourceType="TravelRequest",ResourceId=result.Id.ToString(),PayloadJson=System.Text.Json.JsonSerializer.Serialize(result)},user.Id);
    return Results.Ok(result);
});
app.MapPost("/api/ess/travel/requests/{id:long}/withdraw", async (EssMssRepository repository,long id,HttpContext context) => { var user=CurrentUser(context); if(user.EmployeeId is null)return Results.StatusCode(403); var(ok,error)=await repository.WithdrawTravelRequestAsync(user.EmployeeId.Value,user.ClientId,id); return ok ? Results.NoContent() : Results.BadRequest(new{error}); });
app.MapPost("/api/ess/travel/requests/{id:long}/cancel", async (EssMssRepository repository,long id, JsonElement body,HttpContext context) => { var user=CurrentUser(context); if(user.EmployeeId is null)return Results.StatusCode(403); var reason=body.TryGetProperty("reason",out var value)?value.GetString()??"":""; var(ok,error)=await repository.CancelTravelRequestAsync(user.EmployeeId.Value,user.ClientId,id,reason); return ok ? Results.NoContent() : Results.BadRequest(new{error}); });
app.MapGet("/api/ess/travel/requests/{id:long}/trail", async (EssMssRepository repository,long id,HttpContext context) => { var user=CurrentUser(context); if(user.EmployeeId is null)return Results.StatusCode(403); var trail=await repository.GetTravelRequestTrailAsync(id,user.EmployeeId.Value,user.ClientId); return trail is null ? Results.NotFound() : Results.Ok(trail); });
app.MapGet("/api/ess/travel/dashboard", async (EssMssRepository repository,HttpContext context) => { var user=CurrentUser(context); return user.EmployeeId is null ? Results.StatusCode(403) : Results.Ok(await repository.GetTravelDashboardAsync(user.EmployeeId.Value,user.ClientId)); });
app.MapGet("/api/ess/travel/calendar", async (EssMssRepository repository,string from,string to,HttpContext context) => { var user=CurrentUser(context); return user.EmployeeId is null ? Results.StatusCode(403) : Results.Ok(await repository.GetTravelCalendarAsync(user.EmployeeId.Value,user.ClientId,from,to)); });

app.MapGet("/api/ess/expenses/options", async (EssMssRepository repository, HttpContext context) => { var user=CurrentUser(context); return user.EmployeeId is null ? Results.StatusCode(403) : Results.Ok(await repository.GetExpenseOptionsAsync(user.EmployeeId.Value,user.ClientId)); });
app.MapGet("/api/ess/expenses/dashboard", async (EssMssRepository repository, HttpContext context) => { var user=CurrentUser(context); return user.EmployeeId is null ? Results.StatusCode(403) : Results.Ok(await repository.GetExpenseDashboardAsync(user.EmployeeId.Value,user.ClientId)); });
app.MapGet("/api/ess/expenses/claims", async (EssMssRepository repository, HttpContext context) => { var user=CurrentUser(context); return user.EmployeeId is null ? Results.StatusCode(403) : Results.Ok(await repository.GetExpenseClaimsAsync(user.EmployeeId.Value,user.ClientId)); });
app.MapGet("/api/ess/expenses/claims/{id:long}", async (EssMssRepository repository,long id,HttpContext context) => { var user=CurrentUser(context); if(user.EmployeeId is null)return Results.StatusCode(403); var claim=await repository.GetExpenseClaimAsync(id,user.EmployeeId.Value,user.ClientId); return claim is null ? Results.NotFound() : Results.Ok(claim); });
app.MapPost("/api/ess/expenses/claims", async (EssMssRepository repository, SaveEssExpenseClaim request, HttpContext context) => { var user=CurrentUser(context); if(!user.Permissions.Contains("ess.self",StringComparer.OrdinalIgnoreCase)||user.EmployeeId is null)return Results.StatusCode(403); var(result,error)=await repository.SaveExpenseDraftAsync(user.EmployeeId.Value,user.ClientId,request); return result is null ? Results.BadRequest(new{error}) : Results.Ok(result); });
app.MapPost("/api/ess/expenses/claims/{id:long}/submit", async (EssMssRepository repository, WorkflowRepository workflows,long id,HttpContext context) =>
{
    var user=CurrentUser(context);
    if(!user.Permissions.Contains("ess.self",StringComparer.OrdinalIgnoreCase)||user.EmployeeId is null)return Results.StatusCode(403);
    var(result,error)=await repository.SubmitExpenseClaimAsync(user.EmployeeId.Value,user.ClientId,id);
    if(result is null)return Results.BadRequest(new{error});
    var workflowId=await workflows.GetDefaultIdAsync("ExpenseClaim",user.ClientId);
    if(workflowId is not null) await workflows.StartAsync(new StartWorkflowRequest{WorkflowId=workflowId.Value,ResourceType="ExpenseClaim",ResourceId=result.Id.ToString(),PayloadJson=System.Text.Json.JsonSerializer.Serialize(result)},user.Id);
    return Results.Ok(result);
});
app.MapGet("/api/ess/expenses/claims/{id:long}/trail", async (EssMssRepository repository,long id,HttpContext context) => { var user=CurrentUser(context); if(user.EmployeeId is null)return Results.StatusCode(403); var trail=await repository.GetExpenseClaimTrailAsync(id,user.EmployeeId.Value,user.ClientId); return trail is null ? Results.NotFound() : Results.Ok(trail); });

app.MapGet("/api/ess/admin/travel/requests", async (EssMssRepository repository, HttpContext context) =>
    HasEssAdminMaintenance(context) ? Results.Ok(await repository.GetTravelRequestsForAdminAsync(CurrentUser(context).ClientId)) : Results.StatusCode(403));
app.MapPost("/api/ess/admin/travel/requests/{id:long}/revert", async (EssMssRepository repository, long id, EssAdminMaintenanceRequest request, HttpContext context) =>
{
    if (!HasEssAdminMaintenance(context)) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var result = await repository.AdminRevertTravelRequestAsync(id, user.ClientId, user.Id, request.Reason);
    return result.Success ? Results.Ok(result) : Results.Conflict(result);
});
app.MapDelete("/api/ess/admin/travel/requests/{id:long}", async (EssMssRepository repository, long id, [FromBody] EssAdminMaintenanceRequest request, HttpContext context) =>
{
    if (!HasEssAdminMaintenance(context)) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var result = await repository.AdminDeleteTravelRequestAsync(id, user.ClientId, user.Id, request.Reason);
    return result.Success ? Results.Ok(result) : Results.Conflict(result);
});
app.MapGet("/api/ess/admin/expenses/claims", async (EssMssRepository repository, HttpContext context) =>
    HasEssAdminMaintenance(context) ? Results.Ok(await repository.GetExpenseClaimsForAdminAsync(CurrentUser(context).ClientId)) : Results.StatusCode(403));
app.MapPost("/api/ess/admin/expenses/claims/{id:long}/revert", async (EssMssRepository repository, long id, EssAdminMaintenanceRequest request, HttpContext context) =>
{
    if (!HasEssAdminMaintenance(context)) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var result = await repository.AdminRevertExpenseClaimAsync(id, user.ClientId, user.Id, request.Reason);
    return result.Success ? Results.Ok(result) : Results.Conflict(result);
});
app.MapDelete("/api/ess/admin/expenses/claims/{id:long}", async (EssMssRepository repository, long id, [FromBody] EssAdminMaintenanceRequest request, HttpContext context) =>
{
    if (!HasEssAdminMaintenance(context)) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var result = await repository.AdminDeleteExpenseClaimAsync(id, user.ClientId, user.Id, request.Reason);
    return result.Success ? Results.Ok(result) : Results.Conflict(result);
});

app.MapGet("/api/ess/recruitment/options", async (RecruitmentRepository repository, HttpContext context) =>
{
    var user = CurrentUser(context);
    return !RecruitmentRepository.HasRecruitmentAccess(user) ? Results.StatusCode(403) : Results.Ok(await repository.GetOptionsAsync(user.EmployeeId ?? 0, user.ClientId, user));
});
app.MapGet("/api/ess/recruitment/dashboard", async (RecruitmentRepository repository, HttpContext context) =>
{
    var user = CurrentUser(context);
    return !RecruitmentRepository.HasRecruitmentAccess(user) ? Results.StatusCode(403) : Results.Ok(await repository.DashboardAsync(user, true));
});
app.MapGet("/api/ess/recruitment/requisitions", async (RecruitmentRepository repository, HttpContext context) =>
{
    var user = CurrentUser(context);
    return !RecruitmentRepository.HasRecruitmentAccess(user) ? Results.StatusCode(403) : Results.Ok(await repository.GetMineAsync(user));
});
app.MapGet("/api/ess/recruitment/requisitions/{id:long}", async (RecruitmentRepository repository, long id, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!RecruitmentRepository.HasRecruitmentAccess(user)) return Results.StatusCode(403);
    return await repository.GetAsync(id, user) is { } row ? Results.Ok(row) : Results.NotFound();
});
app.MapPost("/api/ess/recruitment/requisitions", async (RecruitmentRepository repository, RecruitmentCaseRepository hiringCases, SaveRecruitmentRequisition request, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!RecruitmentRepository.HasRecruitmentCreateAccess(user)) return Results.StatusCode(403);
    var (row, error) = await repository.SaveDraftAsync(request, user);
    if (row is null) return Results.BadRequest(new { error });
    await hiringCases.EnsureHiringCaseForRequisitionAsync(row.Id, user);
    return Results.Ok(await repository.GetAsync(row.Id, user) ?? row);
});
app.MapDelete("/api/ess/recruitment/requisitions/{id:long}", async (RecruitmentRepository repository, long id, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!RecruitmentRepository.HasRecruitmentCreateAccess(user)) return Results.StatusCode(403);
    var (ok, error) = await repository.DeleteDraftAsync(id, user);
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
});
app.MapPost("/api/ess/recruitment/requisitions/{id:long}/submit", async (RecruitmentRepository repository, RecruitmentPipelineRepository recruitmentPipeline, WorkflowRepository workflows, long id, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!RecruitmentRepository.HasRecruitmentCreateAccess(user)) return Results.StatusCode(403);
    var (row, error) = await repository.SubmitAsync(id, user, workflows);
    if (row?.Status == "Approved")
    {
        var (_, launchError) = await recruitmentPipeline.EnsureApprovedRequisitionLaunchAsync(row.Id, user, true);
        if (launchError.Length > 0) return Results.Conflict(new { error = launchError });
    }
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPost("/api/ess/recruitment/requisitions/{id:long}/withdraw", async (RecruitmentRepository repository, long id, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!RecruitmentRepository.HasRecruitmentCreateAccess(user)) return Results.StatusCode(403);
    var (ok, error) = await repository.WithdrawAsync(id, user);
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
});
app.MapGet("/api/ess/recruitment/requisitions/{id:long}/trail", async (RecruitmentRepository repository, long id, HttpContext context) =>
{
    var user = CurrentUser(context);
    return RecruitmentRepository.HasRecruitmentAccess(user) ? Results.Ok(await repository.TrailAsync(id, user)) : Results.StatusCode(403);
});
app.MapGet("/api/ess/recruitment/internal-openings", async (RecruitmentRepository repository, HttpContext context) =>
{
    var user = CurrentUser(context);
    return user.EmployeeId is null || !RecruitmentRepository.HasRecruitmentAccess(user) ? Results.StatusCode(403) : Results.Ok(await repository.InternalOpeningsAsync(user));
});
app.MapGet("/api/ess/recruitment/referrals", async (RecruitmentRepository repository, HttpContext context) =>
{
    var user = CurrentUser(context);
    return user.EmployeeId is null || !RecruitmentRepository.HasRecruitmentAccess(user) ? Results.StatusCode(403) : Results.Ok(await repository.MyReferralsAsync(user));
});
app.MapPost("/api/ess/recruitment/referrals", async (RecruitmentRepository repository, RecruitmentTalentRepository talent, NotificationRepository notifications, SaveEmployeeReferral request, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (user.EmployeeId is null || !RecruitmentRepository.HasRecruitmentAccess(user)) return Results.StatusCode(403);
    var (row, error) = await repository.SubmitReferralAsync(request, user, notifications);
    if (row is null) return Results.BadRequest(new { error });
    return Results.Ok(await talent.LinkReferralAsync(row, user));
});

app.MapGet("/api/recruitment/dashboard", async (RecruitmentRepository repository, int? clientId, HttpContext context) =>
    HasPermission(context, "recruitment.manage") || HasPermission(context, "settings.manage") ? Results.Ok(await repository.DashboardAsync(CurrentUser(context), false, clientId)) : Results.StatusCode(403));
app.MapGet("/api/recruitment/requisitions/approval-mode", async (RecruitmentRepository repository, WorkflowRepository workflows, int? clientId, HttpContext context) =>
{
    if (!RecruitmentPermissions.CanViewRequisitions(CurrentUser(context))) return Results.StatusCode(403);
    return Results.Ok(new { WorkflowEnabled = await repository.IsApprovalWorkflowEnabledAsync(clientId, CurrentUser(context), workflows) });
});
app.MapPost("/api/recruitment/requisitions/parse-source", async (RecruitmentRequestDocumentParsingService parser, [FromForm] RecruitmentRequestDocumentParseRequest request, HttpContext context) =>
{
    if (!RecruitmentPermissions.CanCreateRequisitions(CurrentUser(context))) return Results.StatusCode(403);
    if (request.File is null) return Results.BadRequest(new { error = "Select a PDF, DOCX or text hiring document." });
    var user = CurrentUser(context);
    var clientId = user.ClientId ?? request.ClientId;
    return Results.Ok(await parser.ParseAsync(request.File, clientId, context.RequestAborted));
})
.DisableAntiforgery()
.WithMetadata(new RequestSizeLimitAttribute(12L * 1024 * 1024))
.WithName("ParseRecruitmentRequestSource");
app.MapGet("/api/recruitment/requisitions/field-limits", (HttpContext context) =>
    RecruitmentPermissions.CanViewRequisitions(CurrentUser(context))
        ? Results.Ok(RecruitmentRequisitionTextLimits.Fields) : Results.StatusCode(403));
app.MapGet("/api/recruitment/requisitions", async (RecruitmentRepository repository, int? clientId, string? status, string? query, string? department, string? hiringType, string? employmentType, string? priority, string? businessUnit, string? positionCategory, string? experience, string? location, string? project, bool? replacementHiring, decimal? budgetMin, decimal? budgetMax, DateTime? dateFrom, DateTime? dateTo, int? recruiterUserId, HttpContext context) =>
{
    if (!RecruitmentPermissions.CanViewRequisitions(CurrentUser(context))) return Results.StatusCode(403);
    return Results.Ok(await repository.SearchAsync(new RecruitmentSearchRequest { ClientId = clientId, Status = status ?? "", Query = query ?? "", Department = department ?? "", HiringType = hiringType ?? "", EmploymentType = employmentType ?? "", Priority = priority ?? "", BusinessUnit = businessUnit ?? "", PositionCategory = positionCategory ?? "", Experience = experience ?? "", Location = location ?? "", Project = project ?? "", ReplacementHiring = replacementHiring, BudgetMin = budgetMin, BudgetMax = budgetMax, DateFrom = dateFrom, DateTo = dateTo, RecruiterUserId = recruiterUserId }, CurrentUser(context)));
});
app.MapGet("/api/recruitment/budget-approvers", async (RecruitmentRepository repository, int clientId, HttpContext context) =>
{
    if (!RecruitmentPermissions.CanCreateRequisitions(CurrentUser(context))) return Results.StatusCode(403);
    try { return Results.Ok(await repository.GetBudgetApproversAsync(clientId, CurrentUser(context))); }
    catch (UnauthorizedAccessException) { return Results.StatusCode(403); }
});
app.MapGet("/api/recruitment/requesters", async (RecruitmentRepository repository, int clientId, HttpContext context) =>
{
    try { return Results.Ok(await repository.GetRequestersAsync(clientId, CurrentUser(context))); }
    catch (UnauthorizedAccessException) { return Results.StatusCode(403); }
});
app.MapGet("/api/recruitment/clients/{clientId:int}/final-offer-settings", async (RecruitmentTalentRepository repository, int clientId, HttpContext context) =>
{
    if (!IsSuperAdmin(context)) return Results.StatusCode(403);
    var row = await repository.GetFinalOfferSettingsAsync(clientId,CurrentUser(context));
    return row is null ? Results.NotFound() : Results.Ok(row);
});
app.MapPost("/api/recruitment/clients/{clientId:int}/final-offer-settings", async (RecruitmentTalentRepository repository, int clientId, SaveRecruitmentFinalOfferSettings request, HttpContext context) =>
{
    if (!IsSuperAdmin(context)) return Results.StatusCode(403);
    var (row,error) = await repository.SaveFinalOfferSettingsAsync(clientId,request,CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapGet("/api/recruitment/requisitions/{id:long}/edit-impact", async (RecruitmentRepository repository, long id, HttpContext context) =>
{
    var impact = await repository.GetEditImpactAsync(id, CurrentUser(context));
    return impact is null ? Results.NotFound(new { error = "This request is outside your edit permissions or permitted scope." }) : Results.Ok(impact);
});
app.MapPost("/api/recruitment/requisitions", async (RecruitmentRepository repository, RecruitmentCaseRepository hiringCases, SaveRecruitmentRequisition request, HttpContext context) =>
{
    if (!RecruitmentPermissions.CanCreateRequisitions(CurrentUser(context))) return Results.StatusCode(403);
    var user = CurrentUser(context);
    if (request.Id > 0)
    {
        var existing = await repository.GetAsync(request.Id, user);
        if (existing is null) return Results.NotFound(new { error = "The hiring request is outside your permitted scope or no longer exists." });
        if (!RecruitmentPermissions.CanEditRequisition(user, existing))
            return Results.Json(new { error = "You do not have permission to edit this hiring request in its current status. Approved requests can be edited by their creator or a settings administrator." }, statusCode: StatusCodes.Status403Forbidden);
    }
    var (row, error) = await repository.SaveDraftAsync(request, user);
    if (row is null) return Results.BadRequest(new { error });
    await hiringCases.EnsureHiringCaseForRequisitionAsync(row.Id, user);
    return Results.Ok(await repository.GetAsync(row.Id, user) ?? row);
});
app.MapRecruitmentDeletionReview(CurrentUser);
app.MapDelete("/api/recruitment/requisitions/{id:long}", async (RecruitmentRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (ok, error) = await repository.DeleteRequisitionAsAdminAsync(id, CurrentUser(context));
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
}).WithRecruitmentDeletionReview("requisitions", CurrentUser);
app.MapPost("/api/recruitment/requisitions/{id:long}/submit", async (RecruitmentRepository repository, RecruitmentPipelineRepository recruitmentPipeline, WorkflowRepository workflows, long id, HttpContext context) =>
{
    if (!RecruitmentPermissions.CanCreateRequisitions(CurrentUser(context))) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var (row, error) = await repository.SubmitAsync(id, user, workflows);
    if (row?.Status == "Approved")
    {
        var (_, launchError) = await recruitmentPipeline.EnsureApprovedRequisitionLaunchAsync(row.Id, user, true);
        if (launchError.Length > 0) return Results.Conflict(new { error = launchError });
    }
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});

app.MapPost("/api/recruitment/requisitions/{id:long}/ensure-job", async (RecruitmentPipelineRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await repository.EnsureApprovedRequisitionLaunchAsync(id, CurrentUser(context), true);
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});

app.MapPost("/api/recruitment/seed-pack/import", async (RecruitmentSeedPackService importer, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    if (!context.Request.HasFormContentType) return Results.BadRequest(new { error = "Upload the recruitment workbook and any referenced resumes as form data." });
    var form = await context.Request.ReadFormAsync(context.RequestAborted);
    var workbook = form.Files.GetFile("workbook");
    if (workbook is null) return Results.BadRequest(new { error = "Select the filled recruitment seed workbook." });
    var resumeFiles = form.Files.Where(file => file.Name.Equals("resumes", StringComparison.OrdinalIgnoreCase)).ToList();
    var (result, error) = await importer.ImportAsync(workbook, resumeFiles, CurrentUser(context),
        context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString(), context.RequestAborted);
    return result is null ? Results.BadRequest(new { error }) : Results.Ok(result);
}).DisableAntiforgery().WithMetadata(new RequestSizeLimitAttribute(550L * 1024 * 1024));

app.MapGet("/api/recruitment/work-locations", async (IConfiguration configuration, int clientId, HttpContext context) =>
{
    if (!HasRecruitmentManagement(context) || !CanAccessClient(context, clientId)) return Results.StatusCode(403);
    await using var db = new MySqlConnector.MySqlConnection(configuration.GetConnectionString("Default"));
    await db.OpenAsync(context.RequestAborted);
    return Results.Ok(await RecruitmentAccessScope.WorkLocationsAsync(db, CurrentUser(context), clientId));
});
app.MapGet("/api/recruitment/pipeline-targets", async (RecruitmentRepository recruitment, RecruitmentPipelineRepository repository, int? clientId, int? workLocationId, HttpContext context) =>
{
    if (!HasRecruitmentManagement(context)) return Results.StatusCode(403);
    var user = CurrentUser(context);
    if (clientId is > 0 && !CanAccessClient(context, clientId.Value)) return Results.StatusCode(403);
    var positions = await recruitment.PipelinePositionsAsync(user, clientId, workLocationId);
    var postings = await repository.PipelinePostingsAsync(positions.Select(row => row.Id));
    return Results.Ok(new { positions, postings });
});
app.MapGet("/api/recruitment/pipeline-workspace", async (RecruitmentPipelineRepository repository, int? clientId, long? positionId, long? jobPostingId, int? workLocationId, HttpContext context) =>
{
    if (!HasRecruitmentManagement(context)) return Results.StatusCode(403);
    var user = CurrentUser(context);
    if (user.ClientId.HasValue && clientId.HasValue && user.ClientId.Value != clientId.Value) return Results.StatusCode(403);
    var workspace = await repository.GetPipelineWorkspaceAsync(clientId, positionId, jobPostingId, user, workLocationId);
    return workspace is null ? Results.StatusCode(403) : Results.Ok(workspace);
});

app.MapGet("/api/recruitment/pipeline-schema-readiness", async (RecruitmentPipelineRepository repository, HttpContext context) =>
{
    if (!HasRecruitmentManagement(context)) return Results.StatusCode(403);
    var ready = await repository.IsCardScopeSchemaReadyAsync();
    return Results.Ok(new
    {
        ready,
        missing = ready ? Array.Empty<string>() : new[] { "recruitment_pipeline_stages.CardScope" },
        action = ready ? "None" : "Run the project migrator, then restart the API."
    });
});

app.MapGet("/api/recruitment/work-orders", async (RecruitmentCaseRepository repository, int? clientId, string? query, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.work-order.view") && !HasPermission(context, "recruitment.work-order.manage") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    return Results.Ok(await repository.ListWorkOrdersAsync(CurrentUser(context), clientId, query ?? ""));
});
app.MapGet("/api/recruitment/work-orders/{id:long}", async (RecruitmentCaseRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.work-order.view") && !HasPermission(context, "recruitment.work-order.manage") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var row = await repository.GetWorkOrderAsync(id, CurrentUser(context));
    return row is null ? Results.NotFound() : Results.Ok(row);
});
app.MapPost("/api/recruitment/work-orders", async (RecruitmentCaseRepository repository, SaveRecruitmentWorkOrder request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.work-order.manage") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var (row, error) = await repository.SaveWorkOrderAsync(request, user);
    if (row is not null)
    {
        var (cases, launchError) = await repository.EnsureHiringCasesForWorkOrderAsync(row.Id, user);
        row = await repository.GetWorkOrderAsync(row.Id, user);
        if (row is not null) row.SlaLaunchMessage = launchError.Length > 0
            ? launchError
            : cases.Count > 0 ? "Work-order SLA started from the received timestamp." : "";
    }
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapDelete("/api/recruitment/work-orders/{id:long}", async (RecruitmentCaseRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (ok, error) = await repository.DeleteWorkOrderAsync(id, CurrentUser(context));
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
}).WithRecruitmentDeletionReview("work-orders", CurrentUser);
app.MapGet("/api/recruitment/hiring-cases", async (RecruitmentCaseRepository repository, int? clientId, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.hiring-case.view") && !HasPermission(context, "recruitment.hiring-case.manage") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    return Results.Ok(await repository.ListHiringCasesAsync(CurrentUser(context), clientId));
});
app.MapGet("/api/recruitment/hiring-cases/{id:long}", async (RecruitmentCaseRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.hiring-case.view") && !HasPermission(context, "recruitment.hiring-case.manage") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var row = await repository.GetHiringCaseAsync(id, CurrentUser(context));
    return row is null ? Results.NotFound() : Results.Ok(row);
});
app.MapGet("/api/recruitment/hiring-cases/{id:long}/transitions", async (RecruitmentCaseRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.hiring-case.view") && !HasPermission(context, "recruitment.hiring-case.manage") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    return Results.Ok(await repository.GetAvailableHiringCaseTransitionsAsync(id, CurrentUser(context)));
});
app.MapPost("/api/recruitment/hiring-cases/start", async (RecruitmentCaseRepository repository, StartRecruitmentHiringCaseRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.hiring-case.manage") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await repository.StartHiringCaseAsync(request, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapDelete("/api/recruitment/hiring-cases/{id:long}", async (RecruitmentCaseRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (ok, error) = await repository.DeleteHiringCaseAsync(id, CurrentUser(context),
        context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
}).WithRecruitmentDeletionReview("hiring-cases", CurrentUser);
app.MapPost("/api/recruitment/hiring-cases/{id:long}/advance", async (RecruitmentCaseRepository repository, long id, MoveRecruitmentHiringCaseRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.hiring-case.manage") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await repository.AdvanceHiringCaseAsync(id, request, CurrentUser(context), manual: true);
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPost("/api/recruitment/hiring-cases/{id:long}/pause", async (RecruitmentCaseRepository repository, long id, RecruitmentStagePauseRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.sla.pause") && !HasPermission(context, "recruitment.hiring-case.manage") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await repository.PauseHiringCaseAsync(id, request, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPost("/api/recruitment/hiring-cases/{id:long}/resume", async (RecruitmentCaseRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.sla.pause") && !HasPermission(context, "recruitment.hiring-case.manage") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await repository.ResumeHiringCaseAsync(id, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapGet("/api/recruitment/process-documents", async (RecruitmentCaseRepository repository, long? hiringCaseId, long? applicationId, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.document.sign") && !HasPermission(context, "recruitment.interview.panel") && !HasPermission(context, "recruitment.document.view") && !HasPermission(context, "recruitment.document.manage") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    return Results.Ok(await repository.ListProcessDocumentsAsync(CurrentUser(context), hiringCaseId, applicationId));
});
app.MapPost("/api/recruitment/process-documents", async (RecruitmentCaseRepository repository, RecruitmentLifecycleNotificationService lifecycleNotifications, SaveRecruitmentProcessDocument request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.document.manage") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    if (string.Equals(request.Status, "Signed", StringComparison.OrdinalIgnoreCase) && !HasPermission(context, "recruitment.document.sign") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var (row, error) = await repository.SaveProcessDocumentAsync(request, user);
    if (row?.Status == "Signed" && row.HiringCaseId is > 0)
    {
        await repository.AdvanceHiringCaseForDocumentMilestoneAsync(row.HiringCaseId.Value, user);
        await lifecycleNotifications.QueueMomSignedAsync(row.Id, user);
    }
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapGet("/api/recruitment/process-documents/{id:long}/signatures", async (RecruitmentCaseRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.interview.panel") && !HasPermission(context, "recruitment.document.view") && !HasPermission(context, "recruitment.document.sign") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    return Results.Ok(await repository.ListProcessDocumentSignaturesAsync(id, CurrentUser(context)));
});
app.MapPost("/api/recruitment/process-documents/{id:long}/signatures", async (RecruitmentCaseRepository repository, RecruitmentLifecycleNotificationService lifecycleNotifications, long id, SaveRecruitmentProcessDocumentSignature request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.interview.panel") && !HasPermission(context, "recruitment.document.sign") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var (row, error) = await repository.SaveProcessDocumentSignatureAsync(id, request, user);
    if (row is not null)
    {
        var document = (await repository.ListProcessDocumentsAsync(user, null, null)).FirstOrDefault(item => item.Id == id);
        if (document?.Status == "Signed" && document.HiringCaseId is > 0)
        {
            await repository.AdvanceHiringCaseForDocumentMilestoneAsync(document.HiringCaseId.Value, user);
            await lifecycleNotifications.QueueMomSignedAsync(id, user);
        }
    }
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapGet("/api/recruitment/process-documents/{id:long}/readiness", async (RecruitmentCaseRepository repository, long id, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!RecruitmentPermissions.Has(user, "recruitment.document.view", "recruitment.document.manage", "recruitment.document.sign", "recruitment.interview.panel")) return Results.StatusCode(403);
    var row = await repository.GetMomReadinessAsync(id, user);
    return row is null ? Results.NotFound() : Results.Ok(row);
});
app.MapPost("/api/recruitment/process-documents/{id:long}/ping", async (RecruitmentCaseRepository repository, long id, RecruitmentMomPingRequest request, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!RecruitmentPermissions.Has(user, "recruitment.document.manage")) return Results.StatusCode(403);
    var (ok, error) = await repository.PingMomWorkAsync(id, request, user);
    return ok ? Results.Ok(new { ok }) : Results.BadRequest(new { error });
});
app.MapGet("/api/recruitment/mom-pings", async (RecruitmentCaseRepository repository, HttpContext context) =>
    Results.Ok(await repository.ListMomPingsAsync(CurrentUser(context))));
app.MapPost("/api/recruitment/process-documents/{id:long}/generate", async (RecruitmentCaseRepository repository, long id, HttpContext context, CancellationToken cancellationToken) =>
{
    if (!HasPermission(context, "recruitment.document.manage") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await repository.GenerateProcessDocumentAsync(id, CurrentUser(context),
        context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString(), cancellationToken);
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPost("/api/recruitment/profile-submission-batches", async (RecruitmentCaseRepository repository, SaveRecruitmentProfileSubmissionBatch request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.shortlist.forward") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await repository.CreateProfileBatchAsync(request, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapGet("/api/recruitment/profile-submission-batches", async (RecruitmentCaseRepository repository, long hiringCaseId, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.shortlist.approve") && !HasPermission(context, "recruitment.shortlist.forward") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    return Results.Ok(await repository.ListProfileBatchesAsync(hiringCaseId, CurrentUser(context)));
});
app.MapPost("/api/recruitment/profile-submission-batches/{id:long}/approve", async (RecruitmentCaseRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.shortlist.approve") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await repository.ApproveProfileBatchAsync(id, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPost("/api/recruitment/profile-submission-batches/{id:long}/forward", async (RecruitmentCaseRepository repository, NotificationRepository notifications, long id, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.shortlist.forward") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await repository.ForwardProfileBatchAsync(id, CurrentUser(context), notifications);
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapGet("/api/recruitment/open-positions", async (RecruitmentRepository repository, int? clientId, HttpContext context) =>
    RecruitmentPermissions.Has(CurrentUser(context), "recruitment.interview.schedule", "recruitment.offer.manage", "recruitment.proposal.manage", "recruitment.position.view", "recruitment.position.manage", "recruitment.work-order.manage") ? Results.Ok(await repository.OpenPositionsAsync(CurrentUser(context), clientId)) : Results.StatusCode(403));
app.MapGet("/api/recruitment/operations/options", async (RecruitmentRepository repository, HttpContext context) =>
    HasPermission(context, "recruitment.manage") || HasPermission(context, "recruitment.position.view") || HasPermission(context, "settings.manage") ? Results.Ok(await repository.OperationsOptionsAsync(CurrentUser(context))) : Results.StatusCode(403));
app.MapGet("/api/recruitment/masters/{masterType}", async (RecruitmentRepository repository, string masterType, HttpContext context) =>
    HasPermission(context, "recruitment.manage") || HasPermission(context, "settings.manage") ? Results.Ok(await repository.MasterOptionsAsync(masterType, CurrentUser(context))) : Results.StatusCode(403));
app.MapGet("/api/recruitment/open-positions/{id:long}", async (RecruitmentRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var detail = await repository.OpenPositionDetailAsync(id, CurrentUser(context));
    return detail is null ? Results.NotFound() : Results.Ok(detail);
});
app.MapPost("/api/recruitment/open-positions/{id:long}/status", async (RecruitmentRepository repository, long id, UpdateRecruitmentPositionStatus request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (detail, error) = await repository.UpdatePositionStatusAsync(id, request, CurrentUser(context));
    return string.IsNullOrWhiteSpace(error) ? Results.Ok(detail) : Results.BadRequest(new { message = error });
});
app.MapPost("/api/recruitment/open-positions/{id:long}/notes", async (RecruitmentRepository repository, long id, SaveRecruitmentPositionNote request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (detail, error) = await repository.AddPositionNoteAsync(id, request, CurrentUser(context));
    return string.IsNullOrWhiteSpace(error) ? Results.Ok(detail) : Results.BadRequest(new { message = error });
});
app.MapPost("/api/recruitment/open-positions/{id:long}/assign-recruiter", async (RecruitmentRepository repository, NotificationRepository notifications, long id, SaveRecruiterAssignment request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.assign.recruiter") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (detail, error) = await repository.AssignRecruiterAsync(id, request, CurrentUser(context), notifications);
    return string.IsNullOrWhiteSpace(error) ? Results.Ok(detail) : Results.BadRequest(new { message = error });
});
app.MapPost("/api/recruitment/open-positions/{id:long}/vendors", async (RecruitmentRepository repository, NotificationRepository notifications, long id, SavePartnerAssignment request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.assign.partner") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (detail, error) = await repository.AssignPartnerAsync(id, "Vendor", request, CurrentUser(context), notifications);
    return string.IsNullOrWhiteSpace(error) ? Results.Ok(detail) : Results.BadRequest(new { message = error });
});
app.MapPost("/api/recruitment/open-positions/{id:long}/consultants", async (RecruitmentRepository repository, NotificationRepository notifications, long id, SavePartnerAssignment request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.assign.partner") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (detail, error) = await repository.AssignPartnerAsync(id, "Consultant", request, CurrentUser(context), notifications);
    return string.IsNullOrWhiteSpace(error) ? Results.Ok(detail) : Results.BadRequest(new { message = error });
});
app.MapPost("/api/recruitment/open-positions/{id:long}/publish", async (RecruitmentRepository repository, NotificationRepository notifications, long id, SaveJobPublication request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.publish") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (detail, error) = await repository.PublishPositionAsync(id, request, CurrentUser(context), notifications);
    return string.IsNullOrWhiteSpace(error) ? Results.Ok(detail) : Results.BadRequest(new { message = error });
});
app.MapPost("/api/recruitment/open-positions/{id:long}/referral-campaigns", async (RecruitmentRepository repository, NotificationRepository notifications, long id, SaveReferralCampaign request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.referral.manage") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (detail, error) = await repository.CreateReferralCampaignAsync(id, request, CurrentUser(context), notifications);
    return string.IsNullOrWhiteSpace(error) ? Results.Ok(detail) : Results.BadRequest(new { message = error });
});

app.MapGet("/api/recruitment/talent/dashboard", async (RecruitmentTalentRepository repository, int? clientId, HttpContext context) =>
    HasPermission(context, "recruitment.manage") || HasPermission(context, "settings.manage")
        ? Results.Ok(await repository.DashboardAsync(CurrentUser(context), clientId))
        : Results.StatusCode(403));
app.MapGet("/api/recruitment/candidates", async (RecruitmentTalentRepository repository, int? clientId, string? query, string? status, HttpContext context) =>
    RecruitmentPermissions.Has(CurrentUser(context), "recruitment.candidate.view", "recruitment.offer.manage", "recruitment.proposal.manage")
        ? Results.Ok(await repository.SearchCandidatesAsync(CurrentUser(context), clientId, query ?? "", status ?? ""))
        : Results.StatusCode(403));
app.MapGet("/api/recruitment/talent-pool/candidates", async (RecruitmentTalentRepository repository, string? query, string? status, HttpContext context) =>
{
    if ((!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) || CurrentUser(context).ClientId is not null) return Results.StatusCode(403);
    return Results.Ok(await repository.SearchGlobalTalentPoolAsync(CurrentUser(context), query ?? "", status ?? ""));
});
app.MapGet("/api/recruitment/talent-pool/matches", async (RecruitmentTalentRepository repository, long? positionId, string? status, HttpContext context) =>
{
    if ((!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) || CurrentUser(context).ClientId is not null) return Results.StatusCode(403);
    return Results.Ok(await repository.GetTalentPoolMatchesAsync(CurrentUser(context), positionId, status ?? ""));
});
app.MapPost("/api/recruitment/talent-pool/match", async (RecruitmentTalentRepository repository, RecruitmentTalentPoolMatchRequest request, HttpContext context) =>
{
    if ((!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) || CurrentUser(context).ClientId is not null) return Results.StatusCode(403);
    var (result, error) = await repository.RunTalentPoolMatchAsync(request, CurrentUser(context), context.RequestAborted);
    return result is null ? Results.BadRequest(new { error }) : Results.Ok(result);
});
app.MapPost("/api/recruitment/talent-pool/matches/{id:long}/selection", async (RecruitmentTalentRepository repository, long id, RecruitmentTalentPoolSelectionRequest request, HttpContext context) =>
{
    if ((!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) || CurrentUser(context).ClientId is not null) return Results.StatusCode(403);
    var (row, error) = await repository.SetTalentPoolMatchSelectionAsync(id, request.Selected, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPost("/api/recruitment/talent-pool/select-direct", async (RecruitmentTalentRepository repository, RecruitmentTalentPoolDirectSelectionRequest request, HttpContext context) =>
{
    if ((!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) || CurrentUser(context).ClientId is not null) return Results.StatusCode(403);
    var (row, error) = await repository.DirectSelectTalentPoolCandidateAsync(request, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPost("/api/recruitment/talent-pool/matches/{id:long}/promote", async (RecruitmentTalentRepository talent, RecruitmentPipelineRepository pipelines, RecruitmentPipelineActionService actions, RecruitmentCandidateActionRepository candidateActions, long id, HttpContext context) =>
{
    if ((!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) || CurrentUser(context).ClientId is not null) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var (match, validationError) = await talent.GetTalentPoolMatchForPromotionAsync(id, user);
    if (match is null) return Results.BadRequest(new { error = validationError });
    var (pipelineId, pipelineError) = await pipelines.EnsureApplicationPipelineAsync(id, user);
    if (!pipelineId.HasValue) return Results.BadRequest(new { error = pipelineError });
    var (row, promotionError) = await talent.FinalizeTalentPoolMatchPromotionAsync(id, user);
    if (row is null) return Results.BadRequest(new { error = promotionError });
    var entry = await actions.ExecuteAsync(id, "OnEntry", user);
    if (!entry.Executions.Any(execution => execution.ActionCode == "GENERATE_ACTION_LINK"))
        await candidateActions.EnsureForCurrentStageAsync(id, user);
    return Results.Ok(row);
});
app.MapGet("/api/recruitment/candidates/{id:long}", async (RecruitmentTalentRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.candidate.view") && !HasPermission(context, "recruitment.interview.panel") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var row = await repository.GetCandidateDetailAsync(id, CurrentUser(context));
    return row is null ? Results.NotFound() : Results.Ok(row);
});
app.MapDelete("/api/recruitment/open-positions/{id:long}", async (RecruitmentRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (ok, error) = await repository.DeleteOpenPositionAsync(id, CurrentUser(context));
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
}).WithRecruitmentDeletionReview("open-positions", CurrentUser);
RecruitmentDocumentEndpoints.Map(app, CurrentUser);
CommunicationMailboxEndpoints.Map(app, CurrentUser);
RecruitmentDocumentCollectionEndpoints.Map(app);
app.MapPost("/api/recruitment/candidates", async (RecruitmentTalentRepository repository, SaveRecruitmentCandidate request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await repository.SaveCandidateAsync(request, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPut("/api/recruitment/candidates/{id:long}/intake-details", async (RecruitmentTalentRepository repository, long id, SaveRecruitmentCandidateIntakeDetails request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await repository.UpdateCandidateIntakeDetailsAsync(id, request, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapDelete("/api/recruitment/candidates/{id:long}", async (RecruitmentTalentRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (ok, error) = await repository.DeleteCandidateAsync(id, CurrentUser(context), context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
}).WithRecruitmentDeletionReview("candidates", CurrentUser);
app.MapPut("/api/recruitment/candidates/{id:long}/profile-sections", async (RecruitmentTalentRepository repository, long id, SaveCandidateProfileSections request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await repository.SaveCandidateProfileSectionsAsync(id, request, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPost("/api/recruitment/candidates/{candidateId:long}/resume", async (RecruitmentTalentRepository repository, long candidateId, [FromForm] CandidateResumeUploadRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "attachment.recruitment.upload") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (attachment, resume, error) = await repository.UploadResumeAsync(candidateId, request, CurrentUser(context), context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString(), context.RequestAborted);
    return attachment is null ? Results.BadRequest(new { error }) : Results.Ok(new { attachment, resume });
}).DisableAntiforgery().WithMetadata(new RequestSizeLimitAttribute(30L * 1024 * 1024));
app.MapPost("/api/recruitment/applications/{applicationId:long}/resume-recovery", async (
    RecruitmentTalentRepository repository, long applicationId, [FromForm] RecruitmentResumeRecoveryRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    try
    {
        var (row, error) = await repository.RecoverApplicationResumeAsync(applicationId, request, CurrentUser(context),
            context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString(), context.RequestAborted);
        return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
    }
    catch (InvalidOperationException exception) when (exception.Message == "The application's resume changed during recovery.")
    {
        return Results.Conflict(new { error = exception.Message });
    }
}).DisableAntiforgery().WithMetadata(new RequestSizeLimitAttribute(12L * 1024 * 1024));
app.MapPost("/api/recruitment/resume-intake", async (RecruitmentTalentRepository talent, RecruitmentPipelineRepository pipelines, RecruitmentPipelineActionService actions, RecruitmentCandidateActionRepository candidateActions, [FromForm] RecruitmentResumeIntakeRequest request, HttpContext context) =>
{
    // Intake creates/updates talent profiles, applications, ATS scores and pipeline state.
    // Attachment-only permission is intentionally insufficient for this business action.
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    // Complex minimal-API form binding can populate the scalar fields while leaving
    // repeated browser file parts out of the nested list. The parsed form collection
    // is the authoritative fallback for single and batch resume intake.
    if ((request.Files is null || request.Files.Count == 0) && context.Request.HasFormContentType)
        request.Files = context.Request.Form.Files.ToList();
    var user = CurrentUser(context);
    var result = await talent.IntakeResumesAsync(request, user, context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString(), context.RequestAborted);
    foreach (var item in result.Items.Where(item => item.Success && item.Application is not null))
    {
        var applicationId = item.Application!.Id;
        await EnsureRecruitmentApplicationAutomationAsync(applicationId, user, pipelines, actions, candidateActions);
        item.Application = (await talent.GetApplicationsAsync(user, item.Application.PositionId, item.Application.CandidateId, "")).FirstOrDefault(row => row.Id == applicationId) ?? item.Application;
    }
    return Results.Ok(result);
}).DisableAntiforgery().WithMetadata(new RequestSizeLimitAttribute(550L * 1024 * 1024));
app.MapPost("/api/ess/recruitment/referrals/{referralId:long}/resume", async (RecruitmentTalentRepository repository, long referralId, [FromForm] CandidateResumeUploadRequest request, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (user.EmployeeId is null || !RecruitmentRepository.HasRecruitmentAccess(user)) return Results.StatusCode(403);
    var (attachment, resume, error) = await repository.UploadReferralResumeAsync(referralId, request, user, context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString(), context.RequestAborted);
    return attachment is null ? Results.BadRequest(new { error }) : Results.Ok(new { attachment, resume });
}).DisableAntiforgery().WithMetadata(new RequestSizeLimitAttribute(30L * 1024 * 1024));
app.MapPost("/api/recruitment/resume-intake/preview", async (RecruitmentTalentRepository talent, [FromForm] RecruitmentResumePreviewRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (preview, error) = await talent.PreviewResumeAsync(request, CurrentUser(context), context.RequestAborted);
    return preview is null ? Results.BadRequest(new { error }) : Results.Ok(preview);
}).DisableAntiforgery().WithMetadata(new RequestSizeLimitAttribute(30L * 1024 * 1024));
app.MapGet("/api/recruitment/resume-learning", (ResumeLearningMemory memory, int? clientId, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var scope = CurrentUser(context).ClientId;
    if (scope.HasValue && clientId.HasValue && scope != clientId || clientId < 0) return Results.StatusCode(403);
    return Results.Ok(memory.Stats(scope ?? clientId ?? 0));
});
app.MapDelete("/api/recruitment/resume-learning", (ResumeLearningMemory memory, int? clientId, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var scope = CurrentUser(context).ClientId;
    if (scope.HasValue && clientId.HasValue && scope != clientId || clientId < 0) return Results.StatusCode(403);
    memory.Clear(scope ?? clientId ?? 0);
    return Results.NoContent();
});
app.MapGet("/api/recruitment/applications", async (RecruitmentTalentRepository repository, long? positionId, long? candidateId, string? stage, bool? negotiationOnly, int? clientId, HttpContext context) =>
    RecruitmentPermissions.Has(CurrentUser(context), "recruitment.interview.schedule", "recruitment.offer.manage", "recruitment.proposal.manage", "recruitment.candidate.view")
        ? Results.Ok(await repository.GetApplicationsAsync(CurrentUser(context), positionId, candidateId, stage ?? "", negotiationOnly == true, clientId))
        : Results.StatusCode(403));
app.MapPost("/api/recruitment/applications", async (RecruitmentTalentRepository repository, RecruitmentPipelineRepository pipelines,
    RecruitmentPipelineActionService pipelineActions, RecruitmentCandidateActionRepository candidateActions,
    SaveCandidateApplication request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var (row, error) = await repository.CreateApplicationAsync(request, user);
    if (row is null || !string.IsNullOrWhiteSpace(error)) return Results.BadRequest(new { error });

    // A manually captured application must participate in the same configured
    // pipeline as public and resume-intake applications. Pipeline setup remains
    // optional, so the application itself is still retained when no assignment exists.
    var pipelineWarning = "";
    try
    {
        var (pipelineId, warning) = await EnsureRecruitmentApplicationAutomationAsync(row.Id, user, pipelines, pipelineActions, candidateActions);
        pipelineWarning = warning;
        if (pipelineId.HasValue)
        {
            row = (await repository.GetApplicationsAsync(user, row.PositionId, row.CandidateId, ""))
                .FirstOrDefault(item => item.Id == row.Id) ?? row;
        }
    }
    catch
    {
        // The application is already committed. Return it successfully and make
        // the recoverable orchestration issue explicit so a retry cannot create a duplicate.
        pipelineWarning = "Application saved, but its hiring pipeline could not be initialized. Review the position pipeline assignment and retry pipeline initialization.";
    }

    if (!string.IsNullOrWhiteSpace(pipelineWarning))
    {
        row.PipelineWarning = pipelineWarning;
        context.Response.Headers.Append("X-Recruitment-Pipeline-Warning", pipelineWarning);
    }
    return Results.Ok(row);
});
app.MapDelete("/api/recruitment/applications/{id:long}", async (RecruitmentTalentRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (ok, error) = await repository.DeleteApplicationAsync(id, CurrentUser(context));
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
}).WithRecruitmentDeletionReview("applications", CurrentUser);
app.MapGet("/api/recruitment/applications/{id:long}/manual-ats-approval", async (RecruitmentTalentRepository repository, long id, HttpContext context) =>
{
    if (!RecruitmentPermissions.Has(CurrentUser(context), "recruitment.candidate.view", "recruitment.manage", "settings.manage")) return Results.StatusCode(403);
    context.Response.Headers.CacheControl = "no-store";
    var row = await repository.GetManualAtsApprovalAsync(id, CurrentUser(context));
    return row is null ? Results.NotFound() : Results.Ok(row);
});
app.MapPost("/api/recruitment/applications/{id:long}/manual-ats-approval", async (RecruitmentTalentRepository repository, long id, SaveRecruitmentManualAtsApproval request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await repository.SaveManualAtsApprovalAsync(id, request, CurrentUser(context), context.RequestAborted);
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapGet("/api/recruitment/applications/{id:long}/eligibility-review", async (RecruitmentTalentRepository repository, long id, HttpContext context) =>
{
    if (!RecruitmentPermissions.Has(CurrentUser(context), "recruitment.candidate.view", "recruitment.manage", "settings.manage")) return Results.StatusCode(403);
    context.Response.Headers.CacheControl = "no-store";
    var row = await repository.GetEligibilityReviewAsync(id, CurrentUser(context));
    return row is null ? Results.NotFound() : Results.Ok(row);
});
app.MapPost("/api/recruitment/applications/{id:long}/eligibility-review", async (RecruitmentTalentRepository repository, long id, SaveRecruitmentEligibilityReview request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await repository.SaveEligibilityReviewAsync(id, request, CurrentUser(context), context.RequestAborted);
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(new { review = row, scoringError = error });
});
app.MapPost("/api/recruitment/applications/{id:long}/stage", async (RecruitmentTalentRepository repository, RecruitmentCaseRepository hiringCases, long id, ChangeCandidateStageRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var (row, error) = await repository.ChangeStageAsync(id, request, user);
    if (row is not null) await hiringCases.AdvanceHiringCaseForCandidateMilestoneAsync(id, "ProfilesSelected", user);
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPost("/api/recruitment/applications/{id:long}/score", async (RecruitmentTalentRepository repository, RecruitmentPipelineRepository pipelines, RecruitmentPipelineActionService actions, RecruitmentCandidateActionRepository candidateActions, RecruitmentCaseRepository hiringCases, long id, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var user = CurrentUser(context);
    if (context.Request.Query["background"] == "true")
    {
        var jobId = await repository.QueueManualScoreAsync(id, user);
        return jobId.HasValue ? Results.Accepted(value: new { jobId, status = "Queued" }) : Results.NotFound();
    }
    var (row, error) = await repository.ScoreApplicationAsync(id, user);
    if (row is not null) await ApplyAtsSelectionAsync(id, user, pipelines, actions, candidateActions, hiringCases, true);
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapGet("/api/recruitment/offers/template-capabilities", (HttpContext context) =>
    IsSuperAdmin(context) ? Results.Ok(new { brandedUidaiOffer = true, approvalBoundSigning = true }) : Results.StatusCode(403));
app.MapGet("/api/recruitment/applications/{id:long}/score-jobs/{jobId:long}", async (RecruitmentTalentRepository repository, long id, long jobId, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    context.Response.Headers.CacheControl = "no-store";
    var job = await repository.GetScoreJobAsync(id, jobId, CurrentUser(context));
    return job is null ? Results.NotFound() : Results.Ok(job);
});
app.MapPost("/api/recruitment/application-scores/{id:long}/override", async (RecruitmentTalentRepository repository, RecruitmentPipelineRepository pipelines, RecruitmentPipelineActionService actions, RecruitmentCandidateActionRepository candidateActions, RecruitmentCaseRepository hiringCases, long id, OverrideApplicationScoreRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var (row, error) = await repository.OverrideScoreAsync(id, request, user);
    if (row is not null) await ApplyAtsSelectionAsync(row.ApplicationId, user, pipelines, actions, candidateActions, hiringCases, true, true);
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPost("/api/recruitment/applications/{id:long}/global-talent-pool", async (RecruitmentTalentRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await repository.MoveCandidateToGlobalTalentPoolAsync(id, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPost("/api/recruitment/applications/global-talent-pool", async (RecruitmentTalentRepository repository, MoveRecruitmentApplicationsToTalentPoolRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var ids = request.ApplicationIds.Where(id => id > 0).Distinct().Take(500).ToArray();
    if (ids.Length == 0) return Results.BadRequest(new { error = "Select at least one candidate application." });
    var user = CurrentUser(context);
    var moved = 0;
    var errors = new List<string>();
    foreach (var id in ids)
    {
        var (row, error) = await repository.MoveCandidateToGlobalTalentPoolAsync(id, user);
        if (row is not null) moved++;
        else errors.Add(error);
    }
    return Results.Ok(new { moved, failed = errors.Count, errors = errors.Distinct().ToArray() });
});
app.MapInternalInterviews();
app.MapPost("/api/recruitment/interviews/direct-application", async (RecruitmentTalentRepository repository, RecruitmentPipelineRepository pipelines, RecruitmentPipelineActionService actions, RecruitmentCandidateActionRepository candidateActions, DirectInterviewApplication request, HttpContext context) =>
{
    var user = CurrentUser(context);
    var (row, error) = await repository.CreateDirectInterviewApplicationAsync(request, user);
    if (row is null) return Results.BadRequest(new { error });
    var (_, pipelineError) = await EnsureRecruitmentApplicationAutomationAsync(row.Id, user, pipelines, actions, candidateActions);
    row.PipelineWarning = pipelineError;
    return Results.Ok(row);
});
app.MapGet("/api/recruitment/applications/{id:long}/negotiation", async (RecruitmentTalentRepository repository, long id, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!RecruitmentPermissions.Has(user, "recruitment.offer.manage", "recruitment.proposal.manage")) return Results.StatusCode(403);
    var row = await repository.GetNegotiationAsync(id, user);
    return row is null ? Results.NotFound() : Results.Ok(row);
});
app.MapPost("/api/recruitment/applications/{id:long}/negotiation", async (RecruitmentTalentRepository repository, RecruitmentCaseRepository cases, long id, SaveRecruitmentNegotiation request, HttpContext context) =>
{
    var user = CurrentUser(context);
    var (row, error) = await repository.SaveNegotiationAsync(id, request, user);
    if (row is null) return Results.BadRequest(new { error });
    if (request.ConfirmTerms)
    {
        await cases.AdvanceHiringCaseForCandidateMilestoneAsync(id, "TermsConfirmed", user);
    }
    return Results.Ok(row);
});
app.MapPost("/api/recruitment/interviews/{id:long}/link-application", async (RecruitmentTalentRepository repository, RecruitmentPipelineRepository pipelines, RecruitmentCaseRepository hiringCases, RecruitmentCandidateActionRepository candidateActions, RecruitmentPipelineActionService pipelineActions, long id, JsonElement request, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!request.TryGetProperty("applicationId", out var property) || !property.TryGetInt64(out var applicationId)) return Results.BadRequest(new { error = "Select the candidate's application." });
    var (row, error) = await repository.LinkDirectInterviewAsync(id, applicationId, user);
    if (row is null) return Results.BadRequest(new { error });
    row.PipelineTransitionMessage = await pipelines.EnterDirectInterviewAsync(applicationId, user);
    if (row.Status == "Completed" && row.Result is "Selected" or "Rejected")
        row.PipelineTransitionMessage = await ApplyRecruitmentDecisionAsync(applicationId, row.Result, user, pipelines, pipelineActions, candidateActions, hiringCases);
    return Results.Ok(row);
});
app.MapGet("/api/recruitment/interviews", async (RecruitmentTalentRepository repository, long? applicationId, HttpContext context) =>
    CurrentUser(context).Id > 0 ? Results.Ok(await repository.GetInterviewsAsync(CurrentUser(context), applicationId)) : Results.StatusCode(403));
app.MapPost("/api/recruitment/applications/{id:long}/view-as-candidate", async (RecruitmentFormRepository repository, long id, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (user.ClientId is not null || !user.Roles.Contains("super_admin", StringComparer.OrdinalIgnoreCase)) return Results.StatusCode(403);
    var tracker = await repository.PreviewCandidateTrackerAsync(id, user);
    return tracker is null ? Results.NotFound() : Results.Ok(tracker);
});
app.MapGet("/api/recruitment/interviews/scheduling-context/{applicationId:long}", async (RecruitmentTalentRepository repository, long applicationId, bool? standalone, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.interview.schedule") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await repository.GetInterviewSchedulingContextAsync(applicationId, CurrentUser(context), standalone == true);
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapGet("/api/recruitment/interviews/rounds/{applicationId:long}", async (RecruitmentTalentRepository repository, long applicationId, HttpContext context) =>
{
    if (CurrentUser(context).Id <= 0) return Results.StatusCode(403);
    try {
        var (row,error)=await repository.GetInterviewRoundsAsync(applicationId,CurrentUser(context));
        return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
    } catch (InvalidOperationException issue) { return Results.BadRequest(new { error=issue.Message }); }
});
app.MapPost("/api/recruitment/interviews/rounds/{applicationId:long}", async (RecruitmentTalentRepository repository, long applicationId, SaveRecruitmentInterviewRounds request, HttpContext context) =>
{
    if (!HasPermission(context,"recruitment.interview.schedule") && !HasPermission(context,"recruitment.manage") && !HasPermission(context,"settings.manage")) return Results.StatusCode(403);
    try {
        var (row,error)=await repository.SaveInterviewRoundsAsync(applicationId,request,CurrentUser(context));
        return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
    } catch (InvalidOperationException issue) { return Results.BadRequest(new { error=issue.Message }); }
});
app.MapPost("/api/recruitment/interviews", async (RecruitmentTalentRepository repository, RecruitmentPipelineRepository pipelines, RecruitmentCaseRepository hiringCases, RecruitmentCandidateActionRepository candidateActions, RecruitmentPipelineActionService pipelineActions, InternalInterviewRepository internalInterviews, SaveRecruitmentInterview request, HttpContext context) =>
{
    // Repository permits non-schedulers only their assigned final decision, never schedule edits.
    if (CurrentUser(context).Id <= 0) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var isNew = request.Id <= 0;
    var previous = isNew ? null : (await repository.GetInterviewsAsync(user, request.ApplicationId)).FirstOrDefault(row => row.Id == request.Id);
    RecruitmentInterview? row;
    string error;
    try { (row,error)=await repository.SaveInterviewAsync(request,user); }
    catch (InvalidOperationException issue) { return Results.BadRequest(new { error=issue.Message }); }
    if (row is { ApplicationId: > 0, IsStandalone: true } && RecruitmentPermissions.Has(user, "recruitment.interview.schedule"))
        row.PipelineTransitionMessage = await pipelines.EnterDirectInterviewAsync(row.ApplicationId, user);
    if (row is not null && previous?.LocationOrLink == InternalInterviewPolicy.InternalDestination
        && (row.Mode != "Virtual" || row.LocationOrLink != InternalInterviewPolicy.InternalDestination))
        await internalInterviews.DisableForExternalDeliveryAsync(row.Id, user);
    if (row?.PipelineStageInstanceId is > 0 && row.Status is ("Scheduled" or "Rescheduled"))
    {
        var trigger = isNew || row.RescheduleCount == 0 ? "OnInterviewScheduled" : "OnInterviewRescheduled";
        await pipelineActions.ExecuteAsync(row.ApplicationId, trigger, user, row.PipelineStageInstanceId, $"INTERVIEW{row.Id}R{row.RescheduleCount}");
    }
    if (row is { ApplicationId: > 0 } && row.Status is ("Scheduled" or "Rescheduled"))
        await hiringCases.AdvanceHiringCaseForCandidateMilestoneAsync(row.ApplicationId, "InterviewScheduled", user);
    if (row is { ApplicationId: > 0 } && row.Status is ("No Show" or "Cancelled"))
        await hiringCases.AdvanceHiringCaseForCandidateMilestoneAsync(row.ApplicationId, "InterviewAvailabilityChanged", user);
    if (row is { ApplicationId: > 0, Status: "Completed" } && row.Result is ("Selected" or "Rejected")
        && (previous?.Status != row.Status || previous?.Result != row.Result))
        row.PipelineTransitionMessage = await ApplyRecruitmentDecisionAsync(row.ApplicationId, row.Result, user, pipelines, pipelineActions, candidateActions, hiringCases);
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPost("/api/recruitment/interviews/{id:long}/invite", async (RecruitmentTalentRepository repository, NotificationRepository notifications, InternalInterviewInvitationService internalInvitations, long id, HttpContext context, CancellationToken cancellationToken) =>
{
    if (!HasPermission(context, "recruitment.interview.schedule") && !HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var (interview, error) = await repository.GetInterviewInvitationAsync(id, user);
    if (interview is null) return Results.BadRequest(new { error });
    if (string.IsNullOrWhiteSpace(interview.CandidateEmail)) return Results.BadRequest(new { error = "The candidate email is missing. Update the candidate profile before sending the invite." });
    InternalInterviewInvitation? internalInvite;
    try { internalInvite = await internalInvitations.ResolveAsync(id, user); }
    catch (InternalInterviewException issue) { return Results.Json(new { error = issue.Message }, statusCode: issue.StatusCode); }
    if (internalInvite is null && (string.IsNullOrWhiteSpace(interview.LocationOrLink) || interview.LocationOrLink == "Internal HRMS interview"))
        return Results.BadRequest(new { error = "Configure the internal interview or add an external meeting/location before sending the invite." });

    static string Safe(string value) => System.Net.WebUtility.HtmlEncode(value ?? "");
    var schedule = $"{interview.ScheduledStart:dd MMM yyyy, hh:mm tt} - {interview.ScheduledEnd:hh:mm tt} ({Safe(interview.TimeZoneId)})";
    var destinationLabel = interview.Mode.Equals("Virtual", StringComparison.OrdinalIgnoreCase) ? "Meeting link" : "Location / contact";
    var destination = interview.LocationOrLink.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || interview.LocationOrLink.StartsWith("https://", StringComparison.OrdinalIgnoreCase)
        ? $"<a href=\"{Safe(interview.LocationOrLink)}\">Join interview</a>"
        : Safe(interview.LocationOrLink);
    var subject = $"Interview invitation - {interview.PositionTitle} - {interview.RoundCode}";
    string BuildBody(string recipientDestination) => $"""
<p>Hello,</p>
<p>An interview has been scheduled for <strong>{Safe(interview.CandidateName)}</strong>.</p>
<table style="border-collapse:collapse">
<tr><td style="padding:4px 14px 4px 0"><strong>Position</strong></td><td>{Safe(interview.PositionTitle)}</td></tr>
<tr><td style="padding:4px 14px 4px 0"><strong>Round</strong></td><td>{Safe(interview.RoundCode)} - {Safe(interview.InterviewType)}</td></tr>
<tr><td style="padding:4px 14px 4px 0"><strong>Schedule</strong></td><td>{schedule}</td></tr>
<tr><td style="padding:4px 14px 4px 0"><strong>Mode</strong></td><td>{Safe(interview.Mode)}</td></tr>
<tr><td style="padding:4px 14px 4px 0"><strong>{destinationLabel}</strong></td><td>{recipientDestination}</td></tr>
</table>
<p>Please be available a few minutes before the scheduled time.</p>
""";
    var recipients = new[] { interview.CandidateEmail }.Concat(interview.PanelEmails).Where(value => !string.IsNullOrWhiteSpace(value)).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
    var sent = new List<string>();
    foreach (var recipient in recipients)
    {
        var recipientUrl = internalInvite is null ? null : recipient.Equals(interview.CandidateEmail, StringComparison.OrdinalIgnoreCase) ? internalInvite.CandidateUrl : internalInvite.PanelUrl;
        var body = BuildBody(recipientUrl is null ? destination : $"<a href=\"{Safe(recipientUrl)}\">Open secure internal interview</a><br/>" +
            (recipient.Equals(interview.CandidateEmail, StringComparison.OrdinalIgnoreCase) ? "Candidate-only expiring link. Please do not forward it. Review the consent notice before joining." : "Panel members must sign in with their existing HRMS account. This is not the candidate credential."));
        var (delivered, sendError) = await notifications.SendDirectAsync(recipient, subject, body, new NotificationEvent
        {
            EventCode = "RECRUITMENT_INTERVIEW_INVITE",
            ResourceType = "RecruitmentInterview",
            ResourceId = id.ToString(System.Globalization.CultureInfo.InvariantCulture),
            ClientId = interview.ClientId,
            ActorUserId = user.Id,
            ActorName = user.DisplayName,
            ActorEmail = user.Email,
            PayloadJson = JsonSerializer.Serialize(new { interview.InterviewId, interview.CandidateName, interview.PositionTitle, interview.ScheduledStart, interview.ScheduledEnd, interview.Mode })
        }, cancellationToken);
        if (!delivered) return Results.BadRequest(new { error = sendError, sentRecipients = sent.Count });
        sent.Add(recipient);
    }
    return Results.Ok(new { recipientCount = sent.Count });
});
app.MapDelete("/api/recruitment/interviews/{id:long}", async (RecruitmentTalentRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (ok, error) = await repository.DeleteInterviewAsync(id, CurrentUser(context),
        context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
}).WithRecruitmentDeletionReview("interviews", CurrentUser);
app.MapGet("/api/recruitment/interviews/{id:long}/feedback", async (RecruitmentTalentRepository repository, long id, HttpContext context) =>
    CurrentUser(context).Id > 0 ? Results.Ok(await repository.GetInterviewFeedbackAsync(id, CurrentUser(context))) : Results.StatusCode(403));
app.MapPost("/api/recruitment/interviews/{id:long}/feedback", async (RecruitmentTalentRepository repository, long id, SaveRecruitmentInterviewFeedback request, HttpContext context) =>
{
    // Assignment is the capability; the repository checks tenant and exact panel membership.
    if (CurrentUser(context).Id <= 0) return Results.StatusCode(403);
    var (row, error) = await repository.SaveInterviewFeedbackAsync(id, request, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapGet("/api/recruitment/offers", async (RecruitmentTalentRepository repository, long? applicationId, HttpContext context) =>
    RecruitmentPermissions.Has(CurrentUser(context), "recruitment.offer.manage", "recruitment.offer.issue", "recruitment.proposal.manage", "recruitment.proposal.approve") ? Results.Ok(await repository.GetOffersAsync(CurrentUser(context), applicationId)) : Results.StatusCode(403));
app.MapPost("/api/recruitment/offers", async (RecruitmentTalentRepository repository, SaveRecruitmentOffer request, HttpContext context) =>
{
    if (!RecruitmentPermissions.Has(CurrentUser(context), "recruitment.offer.manage", "recruitment.proposal.manage")) return Results.StatusCode(403);
    var (row, error) = await repository.SaveOfferAsync(request, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapDelete("/api/recruitment/offers/{id:long}", async (RecruitmentTalentRepository repository, long id, HttpContext context) =>
{
    if (!RecruitmentPermissions.CanHardDeleteOffers(CurrentUser(context))) return Results.StatusCode(403);
    var (ok, error) = await repository.DeleteOfferAsync(id, CurrentUser(context),
        context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
}).WithRecruitmentDeletionReview("offers", CurrentUser);
app.MapPost("/api/recruitment/offers/{id:long}/generate-letter", async (RecruitmentTalentRepository repository, long id, HttpContext context) =>
{
    if (!RecruitmentPermissions.Has(CurrentUser(context), "recruitment.offer.issue")) return Results.StatusCode(403);
    var (row, error) = await repository.GenerateOfferLetterAsync(id, CurrentUser(context),
        context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString(), context.RequestAborted);
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapGet("/api/recruitment/offers/{id:long}/conversation", async (RecruitmentTalentRepository repository, RecruitmentLifecycleNotificationService lifecycleNotifications, long id, int clientId, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!user.IsActive || user.MustChangePassword || !RecruitmentPermissions.Has(user, "recruitment.offer.issue")) return Results.StatusCode(403);
    var offer = (await repository.GetOffersAsync(user)).FirstOrDefault(row => row.Id == id && row.ClientId == clientId);
    if (offer is null) return Results.NotFound();
    try { return Results.Ok(await lifecycleNotifications.GetOfferConversationAsync(offer.Id, offer.ClientId)); }
    catch (InvalidOperationException exception) { return Results.BadRequest(new { error = exception.Message }); }
});
app.MapGet("/api/recruitment/offers/{id:long}/release-intent", async (RecruitmentTalentRepository repository, long id, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!user.IsActive || user.MustChangePassword || !RecruitmentPermissions.Has(user, "recruitment.offer.issue")) return Results.StatusCode(403);
    try
    {
        var intent = await repository.GetOfferReleaseIntentAsync(id, user);
        return intent is null ? Results.NotFound() : Results.Ok(intent);
    }
    catch (InvalidOperationException exception) { return Results.BadRequest(new { error = exception.Message }); }
});
app.MapPost("/api/recruitment/offers/{id:long}/conversation/reply", async (RecruitmentTalentRepository repository, RecruitmentLifecycleNotificationService lifecycleNotifications, long id, int clientId, CommunicationConversationReplyRequest request, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!user.IsActive || user.MustChangePassword || !RecruitmentPermissions.Has(user, "recruitment.offer.issue")) return Results.StatusCode(403);
    var offer = (await repository.GetOffersAsync(user)).FirstOrDefault(row => row.Id == id && row.ClientId == clientId);
    if (offer is null) return Results.NotFound();
    try { return Results.Ok(await lifecycleNotifications.ReplyOfferConversationAsync(offer.Id, offer.ClientId, request, user)); }
    catch (UnauthorizedAccessException) { return Results.StatusCode(403); }
    catch (InvalidOperationException exception) { return Results.BadRequest(new { error = exception.Message }); }
});
app.MapPost("/api/recruitment/offers/{id:long}/final-letter", async (RecruitmentTalentRepository repository, long id, HttpContext context) =>
{
    if (!RecruitmentPermissions.Has(CurrentUser(context), "recruitment.offer.issue")) return Results.StatusCode(403);
    var (row,error) = await repository.RequestFinalOfferAsync(id,CurrentUser(context),context.RequestAborted);
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPost("/api/recruitment/offers/{id:long}/status", async (RecruitmentTalentRepository repository, RecruitmentPipelineRepository pipelines, RecruitmentCandidateActionRepository candidateActions, RecruitmentPipelineActionService pipelineActions, RecruitmentCaseRepository hiringCases, RecruitmentLifecycleNotificationService lifecycleNotifications, RecruitmentDocumentCollectionRepository documentCollections, PublicPortalUrlResolver publicPortalUrls, long id, JsonElement request, HttpContext context) =>
{
    if (!RecruitmentPermissions.Has(CurrentUser(context), "recruitment.offer.manage", "recruitment.offer.issue", "recruitment.proposal.manage")) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var requestedStatus = request.TryGetProperty("status", out var value) ? value.GetString()?.Trim() ?? "" : "";
    var status = new[] { "Draft", "Pending Approval", "Approved", "Pending Candidate", "Released", "Negotiation", "Accepted", "Rejected", "Expired", "Withdrawn" }
        .FirstOrDefault(item => item.Equals(requestedStatus, StringComparison.OrdinalIgnoreCase)) ?? requestedStatus;
    var requiredOfferPermissions = status is "Pending Candidate" or "Released" or "Accepted" ? new[] { "recruitment.offer.issue" } : status is "Negotiation" or "Pending Approval" ? new[] { "recruitment.offer.manage", "recruitment.proposal.manage" } : new[] { "recruitment.offer.manage" };
    if (!RecruitmentPermissions.Has(user, requiredOfferPermissions)) return Results.StatusCode(403);
    var remarks = request.TryGetProperty("remarks", out var note) ? note.GetString() ?? "" : "";
    IReadOnlyList<RecruitmentRequestedDocument>? documentRequests = null;
    RecruitmentOfferMailCompose? offerCompose = null;
    bool? expectedApprovalRequired = null;
    var manualOfferDelivery = false;
    if (request.TryGetProperty("deliveryMode", out var deliveryMode) && deliveryMode.ValueKind != JsonValueKind.Null)
    {
        if (deliveryMode.ValueKind != JsonValueKind.String || deliveryMode.GetString() is not ("Email" or "Manual"))
            return Results.BadRequest(new { error = "Choose Email or Manual offer delivery." });
        manualOfferDelivery = deliveryMode.GetString() == "Manual";
        if (manualOfferDelivery && status != "Pending Candidate") return Results.BadRequest(new { error = "Manual delivery applies only to offer release." });
    }
    var manualDocumentLinkReady = true;
    if (status == "Pending Candidate")
    {
        var currentOffer = (await repository.GetOffersAsync(user)).FirstOrDefault(offer => offer.Id == id);
        if (currentOffer is null) return Results.BadRequest(new { error = "Offer was not found." });
        try
        {
            if (request.TryGetProperty("expectedApprovalRequired", out var expectedApproval))
            {
                if (expectedApproval.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                    return Results.BadRequest(new { error = "Check the offer approval requirements before continuing." });
                expectedApprovalRequired = expectedApproval.GetBoolean();
            }
            if (request.TryGetProperty("compose", out var composeValue) && composeValue.ValueKind != JsonValueKind.Null)
            {
                if (composeValue.ValueKind != JsonValueKind.Object)
                    return Results.BadRequest(new { error = "The offer email details are invalid." });
                try
                {
                    offerCompose = CommunicationRepository.NormalizeOfferCompose(JsonSerializer.Deserialize<RecruitmentOfferMailCompose>(
                        composeValue.GetRawText(), new JsonSerializerOptions(JsonSerializerDefaults.Web)));
                }
                catch (JsonException) { return Results.BadRequest(new { error = "The offer email details are invalid." }); }
                await lifecycleNotifications.ValidateOfferComposeAsync(id, currentOffer.ClientId, user, offerCompose);
            }
            if (!request.TryGetProperty("documentRequests", out var selection) || selection.ValueKind != JsonValueKind.Array)
                return Results.BadRequest(new { error = "Select the documents to request before releasing this offer." });
            documentRequests = JsonSerializer.Deserialize<List<RecruitmentRequestedDocument>>(selection.GetRawText(), new JsonSerializerOptions(JsonSerializerDefaults.Web));
            if (documentRequests is null || documentRequests.Any(item => item is null))
                return Results.BadRequest(new { error = "The requested document list is invalid." });
            await documentCollections.ValidateSelectionsAsync(currentOffer.ClientId, documentRequests, user);
            if (manualOfferDelivery)
            {
                if (offerCompose is not null) return Results.BadRequest(new { error = "Manual delivery must not include an email send request." });
                remarks = $"{remarks}\nManual offer delivery selected; no email requested.".Trim();
            }
            else _ = RecruitmentDocumentCollectionMail.BuildUploadUrl(await publicPortalUrls.ResolveClientBaseUrlAsync(currentOffer.ClientId), "configuration-check");
        }
        catch (UnauthorizedAccessException) { return Results.StatusCode(403); }
        catch (JsonException) { return Results.BadRequest(new { error = "The requested document list is invalid." }); }
        catch (RecruitmentDocumentCollectionValidationException exception) { return Results.BadRequest(new { error = exception.Message }); }
        catch (InvalidOperationException exception) { return Results.BadRequest(new { error = exception.Message }); }
    }
    var (row, error) = await repository.UpdateOfferStatusAsync(id, status, remarks, user, expectedApprovalRequired);
    if (row is not null)
        await hiringCases.AdvanceHiringCaseForOfferMilestoneAsync(row.Id, user);
    RecruitmentCandidateActionSession? candidateAction = null;
    if (row?.Status == "Pending Candidate")
    {
        if (manualOfferDelivery)
        {
            try { manualDocumentLinkReady = await lifecycleNotifications.PrepareManualOfferDocumentsAsync(id, user, documentRequests!); }
            catch (Exception exception) when (exception is InvalidOperationException or UnauthorizedAccessException or MySqlConnector.MySqlException)
            {
                manualDocumentLinkReady = false;
                app.Logger.LogWarning("Manual offer {OfferId} released, but its document request needs review ({ErrorType}).", id, exception.GetType().Name);
            }
        }
        await pipelineActions.ExecuteAsync(row.ApplicationId, "OnEntry", user, row.PipelineStageInstanceId, suppressNotifications: manualOfferDelivery);
        (candidateAction, _) = await candidateActions.EnsureForCurrentStageAsync(row.ApplicationId, user);
    }
    if (row?.Status is "Accepted" or "Rejected" or "Withdrawn")
        row.PipelineTransitionMessage = await ApplyRecruitmentDecisionAsync(row.ApplicationId, row.Status, user, pipelines, pipelineActions, candidateActions, hiringCases);
    if (row?.Status is "Pending Candidate" or "Negotiation" or "Accepted" or "Rejected")
        await lifecycleNotifications.QueueOfferMilestoneAsync(row.Id, row.Status, user, candidateAction?.ActionToken ?? "", documentRequests, offerCompose, manualOfferDelivery);
    if (row?.Status == "Pending Candidate" && manualOfferDelivery && !manualDocumentLinkReady)
        row.PipelineTransitionMessage = "Manual release recorded without email. The external document-upload link is pending; review the candidate email and document configuration.";
    if (row?.Status == "Accepted") await repository.TryRequestAcceptedFinalOfferAsync(row.Id,user);
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPost("/api/recruitment/applications/{applicationId:long}/checklist/{itemId:long}/complete", async (RecruitmentTalentRepository repository, RecruitmentPipelineRepository pipelines, RecruitmentCandidateActionRepository candidateActions, RecruitmentPipelineActionService pipelineActions, RecruitmentCaseRepository hiringCases, long applicationId, long itemId, JsonElement request, HttpContext context) =>
{
    if (!HasPermission(context, "recruitment.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    Guid? publicId = request.TryGetProperty("attachmentPublicId", out var value) && Guid.TryParse(value.GetString(), out var parsed) ? parsed : null;
    var user = CurrentUser(context);
    var (row, error) = await repository.CompleteChecklistItemAsync(applicationId, itemId, publicId, user);
    if (row is not null)
        await ApplyRecruitmentDecisionAsync(applicationId, "DocumentsVerified", user, pipelines, pipelineActions, candidateActions, hiringCases);
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPost("/api/recruitment/applications/{applicationId:long}/convert-to-employee", async (RecruitmentTalentRepository repository, RecruitmentPipelineRepository pipelines, RecruitmentCandidateActionRepository candidateActions, RecruitmentPipelineActionService pipelineActions, RecruitmentCaseRepository hiringCases, long applicationId, ConvertCandidateToEmployeeRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "employees.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var (row, error) = await repository.ConvertToEmployeeAsync(applicationId, request, user);
    if (row is not null)
        await ApplyRecruitmentDecisionAsync(applicationId, "Joined", user, pipelines, pipelineActions, candidateActions, hiringCases);
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPost("/api/recruitment/applications/{applicationId:long}/employee-preview", async (RecruitmentTalentRepository repository, long applicationId, ConvertCandidateToEmployeeRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "employees.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (item, error) = await repository.PreviewEmployeeConversionAsync(applicationId, request, CurrentUser(context));
    return item is null ? Results.BadRequest(new { error }) : Results.Ok(item);
});
app.MapGet("/api/employees/{employeeId:int}/activity-360", async (RecruitmentTalentRepository repository, int employeeId, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (user.EmployeeId != employeeId && !HasPermission(context, "employees.view") && !HasPermission(context, "employees.manage") && !HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    return Results.Ok(await repository.GetEmployee360Async(employeeId, user));
});
app.MapGet("/api/employees/{employeeId:int}/hiring-details", async (EmployeeRepository employees, RecruitmentTalentRepository recruitment,
    AttachmentRepository attachments, int employeeId, int clientId, HttpContext context) =>
{
    if (!HasPermission(context, "employees.view") && !HasPermission(context, "employees.manage") && !HasPermission(context, "settings.manage"))
        return Results.StatusCode(403);
    if (!CanAccessClient(context, clientId) || await employees.GetClientIdAsync(employeeId) != clientId)
        return Results.StatusCode(403);
    return Results.Ok(await recruitment.GetEmployeeHiringDetailsAsync(employeeId, clientId, CurrentUser(context), attachments));
});

var recruitmentOrchestration = app.MapGroup("/api/recruitment-orchestration");

recruitmentOrchestration.MapGet("/lookups", async (RecruitmentFormRepository forms, AttachmentRepository attachments, WorkflowRepository workflows, RecruitmentRepository recruitment, RecruitmentTalentRepository talent, RecruitmentPipelineRepository pipelines, RecruitmentAdminRepository recruitmentAdmin, int? clientId, HttpContext context) =>
{
    if (!RecruitmentPermissions.CanViewOrchestrationLookups(CurrentUser(context))) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var scopedClientId = user.ClientId ?? clientId;
    var administration = await recruitmentAdmin.GetAsync(user.ClientId);
    return Results.Ok(new
    {
        lookupSources = await forms.LookupSourcesAsync(),
        attachmentConfigurations = await attachments.GetConfigurationsAsync(scopedClientId),
        workflows = (await workflows.GetAsync()).Where(row => !scopedClientId.HasValue || row.ClientId is null || row.ClientId == scopedClientId),
        forms = await forms.ListAsync(user, scopedClientId),
        positions = await recruitment.OpenPositionsAsync(user),
        atsScoringProfiles = await talent.GetScoringProfilesAsync(user, scopedClientId),
        interviewCompetencies = await pipelines.GetInterviewCompetenciesAsync(scopedClientId, user),
        templates = administration.Templates.Where(row => !scopedClientId.HasValue || row.ClientId == 0 || row.ClientId == scopedClientId.Value)
    });
});
recruitmentOrchestration.MapGet("/lookups/{sourceCode}/options", async (RecruitmentFormRepository repository, string sourceCode, int clientId, string? search, HttpContext context) =>
    !RecruitmentPermissions.CanViewApplicationForms(CurrentUser(context)) ? Results.StatusCode(403) : Results.Ok(await repository.ResolveLookupAsync(sourceCode, CurrentUser(context).ClientId ?? clientId, search ?? "")));

recruitmentOrchestration.MapGet("/forms", async (RecruitmentFormRepository repository, int? clientId, HttpContext context) =>
    !RecruitmentPermissions.CanViewApplicationForms(CurrentUser(context)) ? Results.StatusCode(403) : Results.Ok(await repository.ListAsync(CurrentUser(context), clientId)));
recruitmentOrchestration.MapGet("/forms/{id:long}", async (RecruitmentFormRepository repository, long id, HttpContext context) =>
{
    if (!RecruitmentPermissions.CanViewApplicationForms(CurrentUser(context))) return Results.StatusCode(403);
    var row = await repository.GetAsync(id, CurrentUser(context));
    return row is null ? Results.NotFound() : Results.Ok(row);
});
recruitmentOrchestration.MapPost("/forms", async (RecruitmentFormRepository repository, SaveDynamicFormDefinition request, HttpContext context) =>
{
    if (!HasRecruitmentConfiguration(context)) return Results.StatusCode(403);
    var (row, error) = await repository.SaveDefinitionAsync(request, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
recruitmentOrchestration.MapDelete("/forms/{id:long}", async (RecruitmentFormRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (ok, error) = await repository.DeleteDefinitionAsync(id, CurrentUser(context));
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
});
recruitmentOrchestration.MapPost("/forms/{id:long}/versions", async (RecruitmentFormRepository repository, long id, SaveDynamicFormVersion request, HttpContext context) =>
{
    if (!HasRecruitmentConfiguration(context)) return Results.StatusCode(403);
    request.FormDefinitionId = id;
    var (row, error) = await repository.SaveVersionAsync(request, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
recruitmentOrchestration.MapPost("/form-versions/{versionId:long}/publish", async (RecruitmentFormRepository repository, long versionId, HttpContext context) =>
{
    if (!HasRecruitmentConfiguration(context)) return Results.StatusCode(403);
    var (row, error) = await repository.PublishAsync(versionId, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});

recruitmentOrchestration.MapGet("/job-descriptions", async (RecruitmentPipelineRepository repository, long requisitionId, HttpContext context) =>
    !RecruitmentPermissions.CanViewJobDescriptions(CurrentUser(context)) ? Results.StatusCode(403) : Results.Ok(await repository.GetJobDescriptionVersionsAsync(requisitionId, CurrentUser(context))));
recruitmentOrchestration.MapGet("/job-descriptions/{id:long}", async (RecruitmentPipelineRepository repository, long id, HttpContext context) =>
{
    if (!RecruitmentPermissions.CanViewJobDescriptions(CurrentUser(context))) return Results.StatusCode(403);
    var row = await repository.GetJobDescriptionVersionAsync(id, CurrentUser(context));
    return row is null ? Results.NotFound() : Results.Ok(row);
});
recruitmentOrchestration.MapPost("/job-descriptions", async (RecruitmentPipelineRepository repository, SaveRecruitmentJobDescriptionVersion request, HttpContext context) =>
{
    if (!RecruitmentPermissions.CanCreateRequisitions(CurrentUser(context))) return Results.StatusCode(403);
    var requestId = context.TraceIdentifier;
    context.Response.Headers["X-Request-ID"] = requestId;
    try
    {
        var (row, error) = await repository.SaveJobDescriptionVersionAsync(request, CurrentUser(context));
        return row is null ? Results.BadRequest(new { error, requestId }) : Results.Ok(row);
    }
    catch (MySqlConnector.MySqlException exception) when (exception.Number == 1406)
    {
        app.Logger.LogError(exception, "JD field capacity rejected save for requisition {RequisitionId}. Reference {RequestId}", request.RequisitionId, requestId);
        var column = System.Text.RegularExpressions.Regex.Match(exception.Message, "for column '([^']+)'", System.Text.RegularExpressions.RegexOptions.IgnoreCase).Groups[1].Value;
        var label = column switch { "QualificationName" => "Qualification", "Specialization" => "Qualification specialization", "SkillName" => "Skill name", "CertificationName" => "Certification name", "LanguageName" => "Language name", "Title" => "Job title", _ => "One of the JD fields" };
        return Results.BadRequest(new { error = $"{label} contains more text than can be stored in one entry. Split it into shorter entries while keeping all requirements.", requestId });
    }
    catch (Exception exception)
    {
        app.Logger.LogError(exception, "JD save could not be confirmed for requisition {RequisitionId}. Reference {RequestId}", request.RequisitionId, requestId);
        return Results.Problem(statusCode: StatusCodes.Status500InternalServerError, title: "JD save could not be confirmed",
            detail: "The server could not complete the JD save response. Check the existing JD version before retrying and quote the reference shown if you contact support.",
            extensions: new Dictionary<string, object?> { ["requestId"] = requestId });
    }
});
recruitmentOrchestration.MapDelete("/job-descriptions/{id:long}", async (RecruitmentPipelineRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (ok, error) = await repository.DeleteJobDescriptionVersionAsync(id, CurrentUser(context));
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
}).WithRecruitmentDeletionReview("job-descriptions", CurrentUser);
recruitmentOrchestration.MapPost("/job-descriptions/{id:long}/submit", async (RecruitmentPipelineRepository repository, long id, long workflowId, HttpContext context) =>
{
    if (!RecruitmentPermissions.CanCreateRequisitions(CurrentUser(context))) return Results.StatusCode(403);
    var (row, error) = await repository.SubmitJobDescriptionForApprovalAsync(id, workflowId, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
recruitmentOrchestration.MapPost("/job-descriptions/{id:long}/approve-direct", async (RecruitmentPipelineRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await repository.ApproveJobDescriptionDirectlyAsync(id, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});

recruitmentOrchestration.MapGet("/job-postings", async (RecruitmentPipelineRepository repository, PublicPortalUrlResolver publicPortalUrls, int? clientId, HttpContext context) =>
{
    if (!RecruitmentPermissions.CanViewJobPostings(CurrentUser(context))) return Results.StatusCode(403);
    var rows = (await repository.GetJobPostingsAsync(clientId, CurrentUser(context))).ToList();
    foreach (var clientRows in rows.GroupBy(row => row.ClientId))
    {
        var baseUrl = await publicPortalUrls.ResolveClientBaseUrlAsync(clientRows.Key);
        foreach (var row in clientRows) row.PublicPortalBaseUrl = baseUrl;
    }
    return Results.Ok(rows);
});
recruitmentOrchestration.MapGet("/job-postings/{id:long}", async (RecruitmentPipelineRepository repository, PublicPortalUrlResolver publicPortalUrls, long id, HttpContext context) =>
{
    if (!RecruitmentPermissions.CanViewJobPostings(CurrentUser(context))) return Results.StatusCode(403);
    var row = await repository.GetJobPostingAsync(id, CurrentUser(context));
    if (row is not null) row.PublicPortalBaseUrl = await publicPortalUrls.ResolveClientBaseUrlAsync(row.ClientId);
    return row is null ? Results.NotFound() : Results.Ok(row);
});
recruitmentOrchestration.MapPost("/job-postings/{id:long}/application-sessions", async (RecruitmentFormRepository repository, RecruitmentPipelineRepository postings, long id, StartPublicApplicationRequest request, HttpContext context) =>
{
    if (!RecruitmentPermissions.Has(CurrentUser(context), "recruitment.candidate.manage", "recruitment.publish")) return Results.StatusCode(403);
    if (await postings.GetJobPostingAsync(id, CurrentUser(context)) is null) return Results.NotFound();
    var (row, error) = await repository.StartInternalApplicationSessionAsync(id, request, CurrentUser(context), context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
recruitmentOrchestration.MapPost("/job-postings", async (RecruitmentPipelineRepository repository, PublicPortalUrlResolver publicPortalUrls, SaveRecruitmentJobPosting request, HttpContext context) =>
{
    if (!RecruitmentPermissions.CanPublishJobs(CurrentUser(context))) return Results.StatusCode(403);
    var (row, error) = await repository.SaveJobPostingAsync(request, CurrentUser(context));
    if (row is not null) row.PublicPortalBaseUrl = await publicPortalUrls.ResolveClientBaseUrlAsync(row.ClientId);
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
recruitmentOrchestration.MapPost("/job-postings/{id:long}/publish", async (RecruitmentPipelineRepository repository, RecruitmentCaseRepository hiringCases, PublicPortalUrlResolver publicPortalUrls, long id, HttpContext context) =>
{
    if (!RecruitmentPermissions.CanPublishJobs(CurrentUser(context))) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var posting = await repository.GetJobPostingAsync(id, user);
    if (posting is null) return Results.NotFound();
    if ((await publicPortalUrls.ResolveClientBaseUrlAsync(posting.ClientId)).Length == 0)
        return Results.BadRequest(new { error = "Configure this client's subdomain in Settings > Clients before publishing a job." });
    var (_, launchError) = await hiringCases.EnsureHiringCaseForJobPostingAsync(id, user);
    if (launchError.Length > 0) return Results.Conflict(new { error = launchError });
    var (row, error) = await repository.PublishJobPostingAsync(id, user);
    if (row is not null) row.PublicPortalBaseUrl = await publicPortalUrls.ResolveClientBaseUrlAsync(row.ClientId);
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
recruitmentOrchestration.MapPost("/job-postings/{id:long}/auto-run-ats", async (RecruitmentPipelineRepository repository, RecruitmentTalentRepository talent, PublicPortalUrlResolver publicPortalUrls, long id, UpdateRecruitmentJobPostingAtsRequest request, HttpContext context) =>
{
    if (!RecruitmentPermissions.CanPublishJobs(CurrentUser(context))) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var (row, error) = await repository.UpdateJobPostingAtsAsync(id, request, user);
    if (row is null) return Results.BadRequest(new { error });
    if (row.AtsCatchUpRequired)
    {
        foreach (var applicationId in await repository.GetJobPostingApplicationIdsAsync(id, user))
            await talent.QueuePolicyScoreAsync(applicationId, user);
    }
    row.PublicPortalBaseUrl = await publicPortalUrls.ResolveClientBaseUrlAsync(row.ClientId);
    return Results.Ok(row);
});
recruitmentOrchestration.MapPost("/job-postings/{id:long}/close", async (RecruitmentPipelineRepository repository, long id, HttpContext context) =>
    !RecruitmentPermissions.CanPublishJobs(CurrentUser(context)) ? Results.StatusCode(403) : await repository.CloseJobPostingAsync(id, CurrentUser(context)) ? Results.NoContent() : Results.NotFound());
recruitmentOrchestration.MapDelete("/job-postings/{id:long}", async (RecruitmentPipelineRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (ok, error) = await repository.DeleteJobPostingAsync(id, CurrentUser(context));
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
}).WithRecruitmentDeletionReview("job-postings", CurrentUser);

RecruitmentPipelineCloneEndpoints.Map(app, CurrentUser);
RecruitmentPipelineConfigurationEndpoints.Map(app, CurrentUser);
app.MapImportedRecruitmentJourneys(CurrentUser);
RecruitmentRosterSetupEndpoints.Map(app, CurrentUser);
app.MapAgenticSuggestions(CurrentUser);
app.MapClientAssistantPolicies(CurrentUser);
app.MapAssistantRecruitmentPipeline(CurrentUser);
RecruitmentClientConfigurationEndpoints.Map(app, CurrentUser);
RecruitmentJoiningEndpoints.Map(app, CurrentUser, async (context, applicationId, decision, user) =>
    await ApplyRecruitmentDecisionAsync(applicationId, decision, user,
        context.RequestServices.GetRequiredService<RecruitmentPipelineRepository>(),
        context.RequestServices.GetRequiredService<RecruitmentPipelineActionService>(),
        context.RequestServices.GetRequiredService<RecruitmentCandidateActionRepository>(),
        context.RequestServices.GetRequiredService<RecruitmentCaseRepository>()));
RecruitmentConfigurationCloneEndpoints.Map(app, CurrentUser);
recruitmentOrchestration.MapGet("/pipelines", async (RecruitmentPipelineRepository repository, int? clientId, HttpContext context) =>
    !HasRecruitmentConfiguration(context) ? Results.StatusCode(403) : Results.Ok(await repository.GetPipelinesAsync(clientId, CurrentUser(context))));
recruitmentOrchestration.MapGet("/pipelines/{id:long}", async (RecruitmentPipelineRepository repository, long id, HttpContext context) =>
{
    if (!HasRecruitmentConfiguration(context)) return Results.StatusCode(403);
    var definition = (await repository.GetPipelinesAsync(CurrentUser(context).ClientId, CurrentUser(context))).FirstOrDefault(row => row.Id == id);
    if (definition is null) return Results.NotFound();
    return Results.Ok(new { definition, versions = await repository.GetPipelineVersionsAsync(id, CurrentUser(context)) });
});
recruitmentOrchestration.MapPost("/pipelines", async (RecruitmentPipelineRepository repository, SaveRecruitmentPipelineDefinition request, HttpContext context) =>
{
    if (!HasRecruitmentConfiguration(context)) return Results.StatusCode(403);
    var (row, error) = await repository.SavePipelineAsync(request, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
recruitmentOrchestration.MapDelete("/pipelines/{id:long}", async (RecruitmentPipelineRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (ok, error) = await repository.DeletePipelineDefinitionAsync(id, CurrentUser(context));
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
});
recruitmentOrchestration.MapGet("/pipelines/{id:long}/versions", async (RecruitmentPipelineRepository repository, long id, HttpContext context) =>
    !HasRecruitmentConfiguration(context) ? Results.StatusCode(403) : Results.Ok(await repository.GetPipelineVersionsAsync(id, CurrentUser(context))));
recruitmentOrchestration.MapGet("/pipeline-versions/{versionId:long}", async (RecruitmentPipelineRepository repository, long versionId, HttpContext context) =>
{
    if (!HasRecruitmentConfiguration(context)) return Results.StatusCode(403);
    var row = await repository.GetPipelineVersionAsync(versionId, CurrentUser(context));
    return row is null ? Results.NotFound() : Results.Ok(row);
});
recruitmentOrchestration.MapPost("/pipelines/{id:long}/versions", async (RecruitmentPipelineRepository repository, long id, SaveRecruitmentPipelineVersion request, HttpContext context) =>
{
    if (!HasRecruitmentConfiguration(context)) return Results.StatusCode(403);
    request.PipelineDefinitionId = id;
    var (row, error) = await repository.SavePipelineVersionAsync(request, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
recruitmentOrchestration.MapPost("/pipeline-versions/{versionId:long}/publish", async (RecruitmentPipelineRepository repository, long versionId, HttpContext context) =>
{
    if (!HasRecruitmentConfiguration(context)) return Results.StatusCode(403);
    var (row, error) = await repository.PublishPipelineVersionAsync(versionId, CurrentUser(context));
    if (row is not null)
    {
        try { row.RuntimeUpdate = await repository.SynchronizePublishedRevisionsAsync(CurrentUser(context), row.PipelineDefinitionId); }
        catch (Exception exception)
        {
            context.RequestServices.GetRequiredService<ILoggerFactory>().CreateLogger("PipelineRevisions")
                .LogError(exception, "Published pipeline {VersionId}; runtime synchronization will retry in the worker.", versionId);
            row.RuntimeUpdate = new(0, 0, ["Published successfully. Runtime updates are queued for retry; check pipeline history before continuing."]);
        }
    }
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
recruitmentOrchestration.MapPost("/pipeline-assignments", async (RecruitmentPipelineRepository repository, AssignRecruitmentPipelineRequest request, HttpContext context) =>
{
    if (!HasRecruitmentManagement(context)) return Results.StatusCode(403);
    var (row, error) = await repository.AssignPipelineAsync(request, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
recruitmentOrchestration.MapGet("/pipeline-assignments/{positionId:long}", async (RecruitmentPipelineRepository repository, long positionId, HttpContext context) =>
{
    if (!RecruitmentPermissions.CanViewJobPostings(CurrentUser(context))) return Results.StatusCode(403);
    var row = await repository.GetPositionPipelineAssignmentAsync(positionId, CurrentUser(context));
    return row is null ? Results.NotFound() : Results.Ok(row);
});
recruitmentOrchestration.MapGet("/interview-competencies", async (RecruitmentPipelineRepository repository, int? clientId, HttpContext context) =>
    !HasRecruitmentConfiguration(context) ? Results.StatusCode(403) : Results.Ok(await repository.GetInterviewCompetenciesAsync(clientId, CurrentUser(context))));
recruitmentOrchestration.MapPost("/interview-competencies", async (RecruitmentPipelineRepository repository, RecruitmentInterviewCompetencyDefinition request, HttpContext context) =>
{
    if (!HasRecruitmentConfiguration(context)) return Results.StatusCode(403);
    try
    {
        var (row, error) = await repository.SaveInterviewCompetencyAsync(request, CurrentUser(context));
        return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
    }
    catch (UnauthorizedAccessException) { return Results.StatusCode(403); }
});

recruitmentOrchestration.MapPost("/applications/{applicationId:long}/pipeline", async (RecruitmentPipelineRepository repository, RecruitmentPipelineActionService actions, RecruitmentCandidateActionRepository candidateActions, long applicationId, HttpContext context) =>
{
    if (!HasRecruitmentManagement(context)) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var (id, error) = await EnsureRecruitmentApplicationAutomationAsync(applicationId, user, repository, actions, candidateActions);
    return id.HasValue ? Results.Ok(new { pipelineInstanceId = id.Value }) : Results.BadRequest(new { error });
});
recruitmentOrchestration.MapGet("/pipeline-board", async (RecruitmentPipelineRepository repository, long positionId, long? jobPostingId, int? workLocationId, HttpContext context) =>
{
    if (!HasRecruitmentManagement(context)) return Results.StatusCode(403);
    var board = await repository.GetPipelineBoardAsync(positionId, CurrentUser(context), jobPostingId, workLocationId);
    return board is null ? Results.NotFound() : Results.Ok(board);
});
recruitmentOrchestration.MapGet("/applications/{applicationId:long}/transitions", async (RecruitmentPipelineRepository repository, long applicationId, HttpContext context) =>
    !HasRecruitmentManagement(context) ? Results.StatusCode(403) : Results.Ok(await repository.GetAvailableTransitionsAsync(applicationId, CurrentUser(context))));
recruitmentOrchestration.MapGet("/applications/{applicationId:long}/stage-history", async (RecruitmentPipelineRepository repository, long applicationId, HttpContext context) =>
    !HasRecruitmentManagement(context) ? Results.StatusCode(403) : Results.Ok(await repository.GetApplicationStageHistoryAsync(applicationId, CurrentUser(context))));
recruitmentOrchestration.MapGet("/pipeline-stages/{stageId:long}/actions", async (RecruitmentPipelineRepository repository, long stageId, string? triggerEvent, HttpContext context) =>
    !HasRecruitmentManagement(context) ? Results.StatusCode(403) : Results.Ok(await repository.GetStageActionsAsync(stageId, triggerEvent ?? "OnEntry", CurrentUser(context))));
recruitmentOrchestration.MapGet("/applications/{applicationId:long}/stage-action-executions", async (RecruitmentPipelineActionService actions, long applicationId, HttpContext context) =>
    !HasRecruitmentManagement(context) ? Results.StatusCode(403) : Results.Ok(await actions.GetExecutionsAsync(applicationId, CurrentUser(context))));
recruitmentOrchestration.MapPost("/applications/{applicationId:long}/stage-actions/{triggerEvent}", async (RecruitmentPipelineActionService actions, RecruitmentPipelineRepository repository, long applicationId, string triggerEvent, HttpContext context) =>
{
    if (!HasRecruitmentManagement(context)) return Results.StatusCode(403);
    if (!await repository.CanExecuteStageActionsAsync(applicationId, CurrentUser(context))) return Results.StatusCode(403);
    var result = await actions.ExecuteAsync(applicationId, triggerEvent, CurrentUser(context));
    return string.IsNullOrWhiteSpace(result.TriggerEvent) ? Results.BadRequest(new { error = "Unsupported stage action trigger." }) : Results.Ok(result);
});
recruitmentOrchestration.MapPost("/applications/{applicationId:long}/evaluate-ats", async (RecruitmentPipelineRepository repository, RecruitmentCaseRepository hiringCases, RecruitmentCandidateActionRepository candidateActions, RecruitmentPipelineActionService actions, long applicationId, HttpContext context) =>
{
    if (!HasRecruitmentManagement(context)) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var (row, error) = await repository.EvaluateAtsStageAutomationAsync(applicationId, user);
    if (row?.Status == "Applied")
    {
        await actions.ExecuteAsync(applicationId, "OnExit", user);
        var entry = await actions.ExecuteAsync(applicationId, "OnEntry", user);
        if (!entry.Executions.Any(item => item.ActionCode == "GENERATE_ACTION_LINK"))
            await candidateActions.EnsureForCurrentStageAsync(applicationId, user);
        await hiringCases.AdvanceHiringCaseForCandidateMilestoneAsync(applicationId, "ProfilesSelected", user);
    }
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
recruitmentOrchestration.MapPost("/applications/{applicationId:long}/transitions/{transitionId:long}", async (RecruitmentPipelineRepository repository, RecruitmentCaseRepository hiringCases, RecruitmentCandidateActionRepository candidateActions, RecruitmentPipelineActionService actions, long applicationId, long transitionId, RecruitmentPipelineTransitionRequest request, HttpContext context) =>
{
    if (!HasRecruitmentManagement(context)) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var selectedTransition = (await repository.GetAvailableTransitionsAsync(applicationId, user))
        .FirstOrDefault(item => item.Id == transitionId);
    var dispositionTransition = selectedTransition is not null
        && (selectedTransition.OutcomeCode.Contains("REJECT", StringComparison.OrdinalIgnoreCase)
            || selectedTransition.OutcomeCode.Contains("WITHDRAW", StringComparison.OrdinalIgnoreCase)
            || selectedTransition.ToStageCode.Contains("REJECT", StringComparison.OrdinalIgnoreCase)
            || selectedTransition.ToStageCode.Contains("WITHDRAW", StringComparison.OrdinalIgnoreCase));
    var currentActions = dispositionTransition
        ? new RecruitmentStageActionExecutionResult { ApplicationId = applicationId, TriggerEvent = "OnEntry" }
        : await actions.ExecuteAsync(applicationId, "OnEntry", user);
    if (!dispositionTransition && currentActions.HasBlockingFailure)
    {
        var blockers = currentActions.Executions
            .Where(item => item.IsBlocking && !item.Status.Equals("Completed", StringComparison.OrdinalIgnoreCase))
            .Select(item =>
            {
                var actionName = item.ActionCode.Replace('_', ' ').ToLowerInvariant();
                var reason = !string.IsNullOrWhiteSpace(item.ErrorMessage)
                    ? item.ErrorMessage
                    : item.Status.Equals("Pending Approval", StringComparison.OrdinalIgnoreCase)
                        ? "Approval is still pending."
                        : $"Current status is {item.Status}.";
                return $"{actionName}: {reason}";
            })
            .ToList();
        var detail = blockers.Count > 0
            ? string.Join(" ", blockers)
            : "A required stage action is still incomplete.";
        return Results.BadRequest(new
        {
            code = "RECRUITMENT_STAGE_ACTION_BLOCKED",
            error = $"Candidate cannot leave this stage yet. {detail}",
            executions = currentActions.Executions
        });
    }
    request.TransitionId = transitionId;
    var (row, error) = await repository.RequestTransitionAsync(applicationId, request, user);
    if (row?.Status == "Applied")
    {
        await actions.ExecuteAsync(applicationId, "OnExit", user);
        var entry = await actions.ExecuteAsync(applicationId, "OnEntry", user);
        if (!entry.Executions.Any(item => item.ActionCode == "GENERATE_ACTION_LINK"))
            await candidateActions.EnsureForCurrentStageAsync(applicationId, user);
        await hiringCases.AdvanceHiringCaseForCandidateMilestoneAsync(applicationId, "ProfilesSelected", user);
    }
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
recruitmentOrchestration.MapPost("/applications/{applicationId:long}/pause", async (RecruitmentPipelineRepository repository, long applicationId, RecruitmentStagePauseRequest request, HttpContext context) =>
{
    if (!HasRecruitmentManagement(context)) return Results.StatusCode(403);
    var (row, error) = await repository.PauseStageAsync(applicationId, request, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
recruitmentOrchestration.MapPost("/applications/{applicationId:long}/resume", async (RecruitmentPipelineRepository repository, long applicationId, HttpContext context) =>
{
    if (!HasRecruitmentManagement(context)) return Results.StatusCode(403);
    var (row, error) = await repository.ResumeStageAsync(applicationId, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});

recruitmentOrchestration.MapGet("/applications/{applicationId:long}/candidate-actions", async (RecruitmentCandidateActionRepository repository, long applicationId, HttpContext context) =>
    !HasRecruitmentManagement(context) ? Results.StatusCode(403) : Results.Ok(await repository.ListAsync(applicationId, CurrentUser(context))));
recruitmentOrchestration.MapPost("/applications/{applicationId:long}/candidate-actions", async (RecruitmentCandidateActionRepository repository, long applicationId, CreateRecruitmentCandidateActionRequest request, HttpContext context) =>
{
    if (!HasRecruitmentManagement(context)) return Results.StatusCode(403);
    request.ApplicationId = applicationId;
    var (row, error) = await repository.CreateAsync(request, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
recruitmentOrchestration.MapPost("/applications/{applicationId:long}/candidate-actions/current-stage", async (RecruitmentCandidateActionRepository repository, long applicationId, HttpContext context) =>
{
    if (!HasRecruitmentManagement(context)) return Results.StatusCode(403);
    var (row, error) = await repository.CreateForCurrentStageAsync(applicationId, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
recruitmentOrchestration.MapPost("/candidate-actions/{id:long}/revoke", async (RecruitmentCandidateActionRepository repository, long id, HttpContext context) =>
    !HasRecruitmentManagement(context) ? Results.StatusCode(403) : await repository.RevokeAsync(id, CurrentUser(context)) ? Results.NoContent() : Results.NotFound());

app.MapGet("/api/public/recruitment/jobs", async (RecruitmentFormRepository repository, HttpContext context) =>
{
    context.Response.Headers.CacheControl = "no-store";
    return Results.Ok(await repository.ListPublicJobsAsync(context.RequestAborted));
});
app.MapGet("/api/public/recruitment/jobs/{slug}", async (RecruitmentFormRepository repository, string slug) =>
{
    var row = await repository.GetPublicJobAsync(slug);
    return row is null ? Results.NotFound(new { error = "This vacancy is unavailable or closed." }) : Results.Ok(row);
});
app.MapPost("/api/public/recruitment/jobs/{slug}/verification", async (RecruitmentFormRepository repository, string slug, RequestPublicApplicationVerification request, HttpContext context) =>
{
    var (row, error) = await repository.RequestPublicVerificationAsync(slug, request, context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString(), context.RequestAborted);
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPost("/api/public/recruitment/jobs/{slug}/sessions", async (RecruitmentFormRepository repository, string slug, StartPublicApplicationRequest request, HttpContext context) =>
{
    var (row, error) = await repository.StartPublicSessionAsync(slug, request, context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPost("/api/public/recruitment/jobs/{slug}/tracking-pin-reset", async (RecruitmentFormRepository repository, string slug, RequestTrackingPinReset request, HttpContext context) =>
{
    context.Response.Headers.CacheControl = "no-store";
    var (row, error) = await repository.RequestTrackingPinResetAsync(slug, request, context.Connection.RemoteIpAddress?.ToString() ?? "", context.RequestAborted);
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPost("/api/public/recruitment/jobs/{slug}/tracking-pin-reset/confirm", async (RecruitmentFormRepository repository, string slug, ConfirmTrackingPinReset request, HttpContext context) =>
{
    context.Response.Headers.CacheControl = "no-store";
    var error = await repository.ConfirmTrackingPinResetAsync(slug, request, context.RequestAborted);
    return error.Length > 0 ? Results.BadRequest(new { error }) : Results.Ok(new { message = "Your tracking PIN has been reset. Sign in with your APP reference and new PIN." });
});
app.MapPost("/api/public/recruitment/jobs/{slug}/tracking-sessions", async (RecruitmentFormRepository repository, string slug, PublicApplicationTrackingLoginRequest request, HttpContext context) =>
{
    var (row, error) = await repository.StartPublicTrackingSessionAsync(slug, request,
        context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapGet("/api/public/recruitment/tracking/{token}", async (RecruitmentFormRepository repository, string token) =>
{
    var row = await repository.GetPublicApplicationTrackerAsync(token);
    return row is null ? Results.Unauthorized() : Results.Ok(row);
});
app.MapGet("/api/public/recruitment/tracking/{token}/applications/{id:long}/mom", () => Results.Json(new { error = "MoM is reviewed and signed by the interview panel." }, statusCode: 410));
app.MapPost("/api/public/recruitment/tracking/{token}/applications/{id:long}/mom/{documentId:long}/sign", () => Results.Json(new { error = "MoM signing is available only to the assigned interview panel." }, statusCode: 410));
app.MapPut("/api/public/recruitment/sessions/{token}/values", async (RecruitmentFormRepository repository, string token, SavePublicFormValuesRequest request, HttpContext context) =>
{
    var (ok, error) = await repository.SavePublicValuesAsync(token, request, context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
});
app.MapGet("/api/public/recruitment/sessions/{token}/fields/{fieldId:long}/options", async (RecruitmentFormRepository repository, string token, long fieldId, string? search) =>
{
    var (items, error) = await repository.ResolvePublicLookupAsync(token, fieldId, search ?? "");
    return string.IsNullOrWhiteSpace(error) ? Results.Ok(items) : Results.BadRequest(new { error });
});
app.MapPost("/api/public/recruitment/sessions/{token}/files/{fieldId:long}", async (RecruitmentFormRepository forms, RecruitmentTalentRepository talent, AttachmentRepository attachments, string token, long fieldId, [FromForm] PublicFormAttachmentUploadRequest request, HttpContext context) =>
{
    if (request.File is null || request.File.Length == 0) return Results.BadRequest(new { error = "Select a non-empty file." });
    var (authorization, authorizationError) = await forms.AuthorizeUploadAsync(token, fieldId);
    if (authorization is null) return Results.BadRequest(new { error = authorizationError });
    var externalUser = new AuthUser
    {
        Id = 0,
        ClientId = authorization.ClientId,
        IsActive = true,
        DisplayName = "External candidate",
        Permissions = ["attachment.recruitment.upload"]
    };
    var (attachment, uploadError) = await attachments.UploadAsync(new AttachmentUploadMetadata
    {
        FieldConfigurationId = authorization.AttachmentFieldConfigurationId,
        EntityType = "FORM_SUBMISSION",
        EntityId = authorization.SubmissionId,
        DocumentNumber = request.DocumentNumber,
        IssueDate = request.IssueDate,
        ExpiryDate = request.ExpiryDate
    }, request.File, externalUser, context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString(), context.RequestAborted);
    if (attachment is null) return Results.BadRequest(new { error = uploadError });
    await forms.LinkAttachmentAsync(token, fieldId, attachment.Id, attachment.PublicId, context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    var parsing = await forms.GetPublicResumeParsingContextAsync(token, fieldId);
    ResumeParseResult? parse = null;
    IReadOnlyList<PublicFormValue> suggestedValues = [];
    if (parsing?.EnableResumeParsing == true)
    {
        parse = await talent.ParseResumeDraftAsync(request.File, parsing.ClientId, parsing.PositionId, parsing.EnableAiParsing, context.RequestAborted);
        suggestedValues = await forms.BuildResumePrefillValuesAsync(parsing.SubmissionId, parse);
    }
    return Results.Ok(new
    {
        fieldId,
        attachmentPublicId = attachment.PublicId,
        attachment.OriginalFileName,
        attachment.FileSizeBytes,
        attachment.UploadedAtUtc,
        parsingStatus = parse?.Status ?? "NotApplicable",
        parsingError = parse?.Error ?? "",
        previewText = parse is null ? "" : parse.Text.Length <= 30000 ? parse.Text : parse.Text[..30000],
        suggestedValues
    });
}).DisableAntiforgery().WithMetadata(new RequestSizeLimitAttribute(30L * 1024 * 1024));
app.MapGet("/api/public/recruitment/sessions/{token}/files/{fieldId:long}/{publicId:guid}/content", async (
    RecruitmentFormRepository forms, AttachmentRepository attachments, AttachmentStorageService storage,
    string token, long fieldId, Guid publicId, HttpContext context) =>
{
    var (submissionId, clientId, authorizationError) = await forms.AuthorizePublicFileAsync(token, fieldId, publicId);
    if (submissionId <= 0) return Results.NotFound(new { error = authorizationError });
    var (attachment, server, error) = await attachments.GetPublicFormFileForContentAsync(publicId, submissionId, clientId,
        context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    return attachment is null || server is null
        ? Results.NotFound(new { error })
        : new AttachmentContentResult(storage, server, attachment, true);
});
app.MapDelete("/api/public/recruitment/sessions/{token}/files/{fieldId:long}/{publicId:guid}", async (
    RecruitmentFormRepository forms, AttachmentRepository attachments,
    string token, long fieldId, Guid publicId, HttpContext context) =>
{
    var (submissionId, clientId, authorizationError) = await forms.AuthorizePublicFileAsync(token, fieldId, publicId);
    if (submissionId <= 0) return Results.NotFound(new { error = authorizationError });
    var (removed, error) = await attachments.PurgePublicFormFileAsync(publicId, submissionId, clientId,
        context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString(), context.RequestAborted);
    if (!removed) return Results.BadRequest(new { error });
    await forms.UnlinkPublicFileAsync(submissionId, fieldId, publicId,
        context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    return Results.NoContent();
});
app.MapPost("/api/public/recruitment/sessions/{token}/submit", async (RecruitmentFormRepository forms, RecruitmentPipelineRepository pipelines, RecruitmentPipelineActionService pipelineActions, RecruitmentCandidateActionRepository candidateActions, string token, HttpContext context) =>
{
    var (row, error) = await forms.SubmitPublicApplicationAsync(token, context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    if (row is null) return Results.BadRequest(new { error });
    var systemUser = new AuthUser { Id = 0, ClientId = null, IsActive = true, DisplayName = "Public recruitment portal", Permissions = ["recruitment.manage"] };
    var (_, pipelineError) = await EnsureRecruitmentApplicationAutomationAsync(row.ApplicationId, systemUser, pipelines, pipelineActions, candidateActions);
    return string.IsNullOrWhiteSpace(pipelineError)
        ? Results.Ok(row)
        : Results.Ok(new
        {
            row.SubmissionId,
            row.CandidateId,
            row.ApplicationId,
            row.ApplicationCode,
            row.Status,
            row.Message,
            pipelineWarning = pipelineError
        });
});
app.MapGet("/api/public/recruitment/sessions/{token}/processing-status", async (RecruitmentFormRepository forms, string token) =>
{
    var row = await forms.GetPublicApplicationProcessingStatusAsync(token);
    return row is null ? Results.NotFound(new { error = "Application processing status was not found." }) : Results.Ok(row);
});

app.MapGet("/api/public/recruitment/actions/{token}", async (RecruitmentCandidateActionRepository repository, string token) =>
{
    var row = await repository.GetPublicAsync(token);
    return row is null ? Results.NotFound(new { error = "This secure candidate link is invalid, expired or already completed." }) : Results.Ok(row);
});
app.MapPut("/api/public/recruitment/actions/{token}/values", async (RecruitmentCandidateActionRepository repository, string token, SavePublicFormValuesRequest request) =>
{
    var (ok, error) = await repository.SaveValuesAsync(token, request);
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
});
app.MapGet("/api/public/recruitment/actions/{token}/fields/{fieldId:long}/options", async (RecruitmentCandidateActionRepository actions, string token, long fieldId, string? search) =>
    Results.Ok(await actions.ResolveLookupAsync(token, fieldId, search ?? "")));
app.MapPost("/api/public/recruitment/actions/{token}/files/{fieldId:long}", async (RecruitmentCandidateActionRepository actions, AttachmentRepository attachments, string token, long fieldId, [FromForm] PublicFormAttachmentUploadRequest request, HttpContext context) =>
{
    if (request.File is null || request.File.Length == 0) return Results.BadRequest(new { error = "Select a non-empty file." });
    var (authorization, authorizationError) = await actions.AuthorizeUploadAsync(token, fieldId);
    if (authorization is null) return Results.BadRequest(new { error = authorizationError });
    var externalUser = new AuthUser { Id = 0, ClientId = authorization.ClientId, IsActive = true, DisplayName = "External candidate", Permissions = ["attachment.recruitment.upload"] };
    var (attachment, uploadError) = await attachments.UploadAsync(new AttachmentUploadMetadata
    {
        FieldConfigurationId = authorization.AttachmentFieldConfigurationId,
        EntityType = "FORM_SUBMISSION",
        EntityId = authorization.SubmissionId,
        DocumentNumber = request.DocumentNumber,
        IssueDate = request.IssueDate,
        ExpiryDate = request.ExpiryDate
    }, request.File, externalUser, context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString(), context.RequestAborted);
    if (attachment is null) return Results.BadRequest(new { error = uploadError });
    await actions.LinkAttachmentAsync(token, fieldId, attachment.Id, attachment.PublicId);
    return Results.Ok(new { fieldId, attachmentPublicId = attachment.PublicId, attachment.OriginalFileName, attachment.FileSizeBytes, attachment.UploadedAtUtc });
}).DisableAntiforgery().WithMetadata(new RequestSizeLimitAttribute(30L * 1024 * 1024));
app.MapPost("/api/public/recruitment/actions/{token}", async (RecruitmentCandidateActionRepository repository, RecruitmentTalentRepository talent, RecruitmentPipelineRepository pipelines, RecruitmentPipelineActionService pipelineActions, RecruitmentCaseRepository hiringCases, RecruitmentLifecycleNotificationService lifecycleNotifications, string token, CompletePublicCandidateActionRequest request, HttpContext context) =>
{
    var (row, error) = await repository.CompleteAsync(token, request, context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    if (row is null) return Results.BadRequest(new { error });
    var systemUser = new AuthUser { Id = 0, ClientId = null, IsActive = true, DisplayName = "External candidate portal" };
    if (row.Status.Equals("NEGOTIATION_REQUESTED", StringComparison.OrdinalIgnoreCase))
        await talent.ApplyNegotiationSlaExtensionForApplicationAsync(row.ApplicationId, request.Remarks, systemUser);
    if (row?.ShouldResumePipeline == true)
    {
        var submissionActions = await pipelineActions.ExecuteAsync(row.ApplicationId, "OnSubmission", systemUser, row.PipelineStageInstanceId);
        if (request.Decision.Trim().Equals("Accepted", StringComparison.OrdinalIgnoreCase)
            || request.Decision.Trim().Equals("Rejected", StringComparison.OrdinalIgnoreCase))
            await ApplyRecruitmentDecisionAsync(row.ApplicationId, request.Decision, systemUser, pipelines, pipelineActions, repository, hiringCases, row.PipelineStageInstanceId);
        else if (string.IsNullOrWhiteSpace(request.Decision) && !submissionActions.HasBlockingFailure)
        {
            var transitionMessage = await ApplyRecruitmentDecisionAsync(row.ApplicationId, "Submitted", systemUser, pipelines, pipelineActions, repository, hiringCases, row.PipelineStageInstanceId);
            if (!string.IsNullOrWhiteSpace(transitionMessage)) row.Message = $"{row.Message} {transitionMessage}";
        }
    }
    if (row!.Status is "NEGOTIATION_REQUESTED" or "ACCEPTED" or "REJECTED")
        await lifecycleNotifications.QueueOfferMilestoneForApplicationAsync(row.ApplicationId,
            row.Status == "NEGOTIATION_REQUESTED" ? "Negotiation" : row.Status == "ACCEPTED" ? "Accepted" : "Rejected", systemUser);
    if (row.Status == "ACCEPTED") await talent.TryRequestAcceptedFinalOfferForApplicationAsync(row.ApplicationId,systemUser);
    return Results.Ok(row);
});
app.MapGet("/api/public/recruitment/actions/{token}/offer-document", async (RecruitmentCandidateActionRepository actions, AttachmentRepository attachments, AttachmentStorageService storage, string token, HttpContext context) =>
{
    var document = await actions.GetOfferDocumentAsync(token);
    if (!document.PublicId.HasValue) return Results.NotFound();
    var externalUser = new AuthUser { Id = 0, ClientId = document.ClientId, IsActive = true, DisplayName = "External candidate", Permissions = ["attachment.recruitment.view"] };
    var (attachment, server, _) = await attachments.GetForContentAsync(document.PublicId.Value, externalUser, "CANDIDATE_OFFER_PREVIEW", context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    return attachment is null || server is null ? Results.NotFound() : new AttachmentContentResult(storage, server, attachment, true);
});

app.MapGet("/api/travel-advances", async (EssMssRepository repository, int? clientId, string? status, HttpContext context) =>
{
    if (!HasPermission(context, "payroll.payments") && !HasPermission(context, "payroll.run")) return Results.StatusCode(403);
    var user = CurrentUser(context);
    var scopedClientId = user.ClientId ?? clientId;
    return Results.Ok(await repository.GetTravelAdvancesAsync(scopedClientId, status ?? ""));
});
app.MapPost("/api/travel-advances/{id:long}/pay", async (EssMssRepository repository, long id, PayTravelAdvanceRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "payroll.payments")) return Results.StatusCode(403);
    var(result,error)=await repository.PayTravelAdvanceAsync(id,request,CurrentUser(context).Id);
    return result is null ? Results.BadRequest(new{error}) : Results.Ok(result);
});
app.MapPost("/api/travel-advances/{id:long}/settle", async (EssMssRepository repository, long id, SettleTravelAdvanceRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "payroll.payments")) return Results.StatusCode(403);
    var(result,error)=await repository.SettleTravelAdvanceAsync(id,request,CurrentUser(context).Id);
    return result is null ? Results.BadRequest(new{error}) : Results.Ok(result);
});
app.MapPost("/api/travel-advances/{id:long}/recover", async (EssMssRepository repository, long id, RecoverTravelAdvanceRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "payroll.payments")) return Results.StatusCode(403);
    var(result,error)=await repository.MarkTravelAdvanceRecoverableAsync(id,request,CurrentUser(context).Id);
    return result is null ? Results.BadRequest(new{error}) : Results.Ok(result);
});

app.MapPost("/api/auth/logout", async (AuthRepository repository, HttpContext context) =>
{
    var token = ReadAuthToken(context, AuthCookieName);
    await repository.LogoutAsync(token, CurrentUser(context), context.Connection.RemoteIpAddress?.ToString() ?? "", context.Request.Headers.UserAgent.ToString());
    if (!context.Request.Headers.Authorization.ToString().StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
        ClearAuthCookie(context, AuthCookieName);
    return Results.NoContent();
})
.WithName("Logout")
.WithOpenApi();

app.MapGet("/api/security/users", async (AuthRepository repository, HttpContext context) =>
    HasClientUserManagement(context) ? Results.Ok(await repository.GetUsersAsync(ResolveClientAdministrationScope(context))) : Results.StatusCode(StatusCodes.Status403Forbidden))
.WithName("GetSecurityUsers")
.WithOpenApi();

app.MapGet("/api/security/roles", async (AuthRepository repository, HttpContext context) =>
    HasClientRoleManagement(context) ? Results.Ok(await repository.GetRolesAsync(ResolveClientAdministrationScope(context))) : Results.StatusCode(StatusCodes.Status403Forbidden))
.WithName("GetSecurityRoles")
.WithOpenApi();

app.MapGet("/api/security/permissions", async (AuthRepository repository, HttpContext context) =>
    HasClientRoleManagement(context) ? Results.Ok(await repository.GetPermissionsAsync(!HasPermission(context, "security.manage"))) : Results.StatusCode(StatusCodes.Status403Forbidden))
.WithName("GetSecurityPermissions")
.WithOpenApi();

app.MapPost("/api/security/users", async (AuthRepository repository, SaveAuthUserRequest request, HttpContext context) =>
{
    if (!HasClientUserManagement(context))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (string.IsNullOrWhiteSpace(request.Email) || string.IsNullOrWhiteSpace(request.DisplayName))
        return Results.BadRequest(new { error = "Email and display name are required." });
    if (request.Id == 0 && string.IsNullOrWhiteSpace(request.Password))
        return Results.BadRequest(new { error = "Temporary password is required for a new user." });
    if (request.TransferRoles && request.RoleSourceUserId == CurrentUser(context).Id)
        return Results.BadRequest(new { error = "You cannot transfer roles away from your own signed-in account." });
    try
    {
        var user = await repository.SaveUserAsync(request, ResolveClientAdministrationScope(context));
        return user is null ? Results.BadRequest(new { error = "Unable to save user." }) : Results.Ok(user);
    }
    catch (Exception ex) when (ex.Message.Contains("UX_AuthUsers_Email", StringComparison.OrdinalIgnoreCase) || ex.Message.Contains("Duplicate", StringComparison.OrdinalIgnoreCase))
    {
        return Results.BadRequest(new { error = "A user with this email/login ID already exists." });
    }
    catch (InvalidOperationException ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
    catch (Exception)
    {
        return Results.BadRequest(new { error = "Unable to save user. Please verify user details and try again." });
    }
})
.WithName("SaveSecurityUser")
.WithOpenApi();

// A separate capability endpoint prevents an older API from silently interpreting
// Selected-client requests as a legacy unrestricted (ClientId=null) account.
app.MapPost("/api/security/users/client-access", async (AuthRepository repository, SaveAuthUserRequest request, HttpContext context) =>
{
    var actor=CurrentUser(context);
    if(!SelectedClientAccess.IsUnrestrictedAdministrator(actor) || !actor.Permissions.Contains("security.manage")) return Results.StatusCode(403);
    if(string.IsNullOrWhiteSpace(request.Email)||string.IsNullOrWhiteSpace(request.DisplayName)) return Results.BadRequest(new{error="Email and display name are required."});
    if(request.Id==0&&string.IsNullOrWhiteSpace(request.Password))return Results.BadRequest(new{error="Temporary password is required for a new user."});
    if(request.TransferRoles&&request.RoleSourceUserId==actor.Id)return Results.BadRequest(new{error="You cannot transfer roles away from your own signed-in account."});
    try { var user=await repository.SaveUserAsync(request); return user is null?Results.BadRequest(new{error="Unable to save user."}):Results.Ok(user); }
    catch(InvalidOperationException error){return Results.BadRequest(new{error=error.Message});}
    catch(Exception){return Results.BadRequest(new{error="Unable to save user. Check the selected client assignment and login details."});}
}).WithName("SaveSelectedClientAccessUser");

app.MapPost("/api/security/users/copy-roles", async (AuthRepository repository, CopyAuthUserRolesRequest request, HttpContext context) =>
{
    if (!HasClientUserManagement(context) || !HasClientRoleManagement(context))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (request.RemoveFromSource && request.SourceUserId == CurrentUser(context).Id)
        return Results.BadRequest(new { error = "You cannot transfer roles away from your own signed-in account." });
    try
    {
        var result = await repository.CopyUserRolesAsync(request, ResolveClientAdministrationScope(context));
        await repository.WriteAuditAsync(
            CurrentUser(context),
            request.RemoveFromSource ? "security.roles.transfer" : "security.roles.copy",
            $"AuthUser:{request.SourceUserId}",
            "POST",
            "/api/security/users/copy-roles",
            StatusCodes.Status200OK,
            context.Connection.RemoteIpAddress?.ToString() ?? "",
            context.Request.Headers.UserAgent.ToString(),
            JsonSerializer.Serialize(new
            {
                actorClientId = CurrentUser(context).ClientId,
                request.SourceUserId,
                targetUserIds = result.TargetUserIds,
                roles = result.Roles,
                request.RemoveFromSource,
                outcome = "success"
            }));
        return Results.Ok(result);
    }
    catch (InvalidOperationException ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
    catch (Exception)
    {
        return Results.BadRequest(new { error = "Unable to copy roles. Refresh the user directory and try again." });
    }
})
.WithName("CopySecurityUserRoles")
.WithOpenApi();

app.MapDelete("/api/security/users/{id:int}", async (AuthRepository repository, int id, HttpContext context) =>
{
    if (!HasClientUserManagement(context))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (id == CurrentUser(context).Id)
        return Results.BadRequest(new { error = "You cannot delete your own signed-in account." });
    try
    {
        return await repository.DeleteUserAsync(id, ResolveClientAdministrationScope(context)) ? Results.NoContent() : Results.NotFound(new { error = "User not found." });
    }
    catch (InvalidOperationException ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
    catch (Exception)
    {
        return Results.BadRequest(new { error = "Unable to delete user." });
    }
})
.WithName("DeleteSecurityUser")
.WithOpenApi();

app.MapGet("/api/security/users/employee-provision-preview", async (AuthRepository repository, HttpContext context, int? clientId) =>
{
    if (!HasClientUserManagement(context))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var scopedClientId = ResolveClientAdministrationScope(context);
    return Results.Ok(await repository.GetEmployeeProvisionPreviewAsync(scopedClientId ?? clientId));
})
.WithName("GetEmployeeProvisionPreview")
.WithOpenApi();

app.MapPost("/api/security/users/provision-employees", async (AuthRepository repository, ProvisionEmployeeLoginsRequest request, HttpContext context) =>
{
    if (!HasClientUserManagement(context))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (request.EmployeeIds.Count == 0)
        return Results.BadRequest(new { error = "Select at least one employee." });
    try
    {
        return Results.Ok(await repository.ProvisionEmployeeLoginsAsync(request, ResolveClientAdministrationScope(context)));
    }
    catch (Exception)
    {
        return Results.BadRequest(new { error = "Unable to provision employee logins. Please review selected employees and try again." });
    }
})
.WithName("ProvisionEmployeeLogins")
.WithOpenApi();

app.MapPost("/api/security/roles", async (AuthRepository repository, SaveAuthRoleRequest request, HttpContext context) =>
{
    if (!HasClientRoleManagement(context))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (string.IsNullOrWhiteSpace(request.Code) || string.IsNullOrWhiteSpace(request.Name))
        return Results.BadRequest(new { error = "Role code and name are required." });
    try
    {
        var role = await repository.SaveRoleAsync(request, ResolveClientAdministrationScope(context));
        return role is null ? Results.BadRequest(new { error = "Unable to save role." }) : Results.Ok(role);
    }
    catch (Exception ex) when (ex.Message.Contains("UX_AuthRoles_Code", StringComparison.OrdinalIgnoreCase) || ex.Message.Contains("Duplicate", StringComparison.OrdinalIgnoreCase))
    {
        return Results.BadRequest(new { error = "A role with this code already exists." });
    }
    catch (InvalidOperationException ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
    catch (Exception)
    {
        return Results.BadRequest(new { error = "Unable to save role. Please verify role details and try again." });
    }
})
.WithName("SaveSecurityRole")
.WithOpenApi();

app.MapDelete("/api/security/roles/{id:int}", async (AuthRepository repository, int id, HttpContext context) =>
{
    if (!HasClientRoleManagement(context))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    try
    {
        return await repository.DeleteRoleAsync(id, ResolveClientAdministrationScope(context)) ? Results.NoContent() : Results.NotFound(new { error = "Role not found." });
    }
    catch (InvalidOperationException ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
    catch (Exception)
    {
        return Results.BadRequest(new { error = "Unable to delete role." });
    }
})
.WithName("DeleteSecurityRole")
.WithOpenApi();

app.MapGet("/api/audit-logs", async (AuthRepository repository, HttpContext context, int limit = 100) =>
    HasPermission(context, "audit.view") ? Results.Ok(await repository.GetAuditLogsAsync(limit)) : Results.StatusCode(StatusCodes.Status403Forbidden))
.WithName("GetAuditLogs")
.WithOpenApi();

app.MapPost("/api/admin/database/migrate", async (HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage"))
        return Results.StatusCode(StatusCodes.Status403Forbidden);

    await RunDatabaseSetupAsync(context.RequestServices, context.RequestServices.GetRequiredService<IConfiguration>());
    return Results.Ok(new { message = "Database setup completed." });
})
.WithName("MigrateDatabase")
.WithOpenApi();

app.MapGet("/api/notifications/setup", async (NotificationRepository repository, HttpContext context) =>
    CommunicationRepository.CanUseGlobalMailbox(CurrentUser(context)) ? Results.Ok(await repository.GetSetupAsync()) : Results.StatusCode(StatusCodes.Status403Forbidden));
app.MapPost("/api/notifications/smtp", async (NotificationRepository repository, NotificationSmtpSetting request, HttpContext context) =>
{
    if (!CommunicationRepository.CanUseGlobalMailbox(CurrentUser(context))) return Results.StatusCode(StatusCodes.Status403Forbidden);
    try { return Results.Ok(await repository.SaveSmtpAsync(request)); }
    catch (InvalidOperationException exception) { return Results.BadRequest(new { error = exception.Message }); }
});
app.MapGet("/api/notifications/incoming", async (NotificationRepository repository, HttpContext context) =>
    CommunicationRepository.CanUseGlobalMailbox(CurrentUser(context)) ? Results.Ok(await repository.ListIncomingMailAsync(CurrentUser(context))) : Results.StatusCode(StatusCodes.Status403Forbidden));
app.MapGet("/api/notifications/incoming/{id:long}", async (NotificationRepository repository, long id, HttpContext context) =>
{
    if (!CommunicationRepository.CanUseGlobalMailbox(CurrentUser(context))) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var mail = await repository.GetIncomingMailAsync(id, CurrentUser(context));
    return mail is null ? Results.NotFound() : Results.Ok(mail);
});
app.MapPost("/api/notifications/imap/{action}", async (NotificationRepository repository, string action, HttpContext context) =>
{
    if (!CommunicationRepository.CanUseGlobalMailbox(CurrentUser(context))) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (action is not ("test" or "sync")) return Results.NotFound();
    try
    {
        if (action == "test") return Results.Ok(new { message = "IMAP connected successfully. Mailbox opened read-only.", count = await repository.TestImapAsync(context.RequestAborted) });
        return Results.Ok(new { message = "Incoming mail sync completed.", count = await repository.SyncIncomingMailAsync(context.RequestAborted, true) });
    }
    catch (Exception exception) when (exception is not OperationCanceledException)
    {
        return Results.BadRequest(new { error = "IMAP connection or sync failed. Check the saved host, folder and SMTP credentials.", detail = exception is InvalidOperationException ? exception.Message : null });
    }
});
app.MapPost("/api/notifications/imap/reconcile-delivery", async (NotificationRepository repository, DateTime since, bool? dryRun, HttpContext context) =>
{
    if (!CommunicationRepository.CanUseGlobalMailbox(CurrentUser(context))) return Results.StatusCode(StatusCodes.Status403Forbidden);
    try { return Results.Ok(await repository.ReconcileDeliveryReportsAsync(since, context.RequestAborted, !dryRun.GetValueOrDefault())); }
    catch (InvalidOperationException exception) { return Results.BadRequest(new { error = exception.Message }); }
});
app.MapPost("/api/notifications/templates", async (NotificationRepository repository, NotificationTemplate request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    try { return Results.Ok(await repository.SaveTemplateAsync(request)); }
    catch (Exception exception) { return Results.BadRequest(new { error = exception.Message }); }
});
app.MapPost("/api/notifications/rules", async (NotificationRepository repository, NotificationRule request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    try { return Results.Ok(await repository.SaveRuleAsync(request)); }
    catch (Exception exception) { return Results.BadRequest(new { error = exception.Message }); }
});
app.MapGet("/api/notifications/recruitment-triggers", async (RecruitmentLifecycleNotificationService service, int? clientId, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    return Results.Ok(await service.ListRulesAsync(CurrentUser(context), clientId));
});
app.MapPost("/api/notifications/recruitment-triggers", async (RecruitmentLifecycleNotificationService service, SaveRecruitmentLifecycleNotificationRule request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    try { return Results.Ok(await service.SaveRuleAsync(request, CurrentUser(context))); }
    catch (Exception exception) { return Results.BadRequest(new { error = exception.Message }); }
});
app.MapDelete("/api/notifications/recruitment-triggers/{id:long}", async (RecruitmentLifecycleNotificationService service, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    return await service.DeleteRuleAsync(id, CurrentUser(context)) ? Results.NoContent() : Results.NotFound();
});
app.MapPost("/api/notifications/queue/{id:long}/retry", async (NotificationRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var processed = await repository.RetryAndProcessAsync(id, context.RequestAborted);
    return Results.Ok(new { processed });
});
app.MapPost("/api/notifications/test", async (NotificationRepository repository, NotificationTestRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (request.RuleId <= 0 || string.IsNullOrWhiteSpace(request.ToEmail)) return Results.BadRequest(new { error = "Rule and test email are required." });
    await repository.QueueTestAsync(request, CurrentUser(context).Id);
    return Results.NoContent();
});
app.MapGet("/api/notifications/automation/catalog", async (NotificationAutomationRepository repository, HttpContext context) =>
    HasPermission(context, "settings.manage") ? Results.Ok(await repository.GetCatalogAsync()) : Results.StatusCode(StatusCodes.Status403Forbidden));
app.MapPost("/api/notifications/automation/stakeholders", async (NotificationAutomationRepository repository, NotificationStakeholderPreviewRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var user=CurrentUser(context);
    var preview=await repository.PreviewAsync(new NotificationEvent{EventCode=request.EventCode,ResourceType=request.ResourceType,ResourceId=request.ResourceId,ClientId=request.ClientId,ActorUserId=user.Id,ActorName=user.DisplayName,ActorEmail=user.Email,PayloadJson="{}"});
    return Results.Ok(preview);
});

app.MapGet("/api/communication-settings/providers", async (CommunicationRepository repository, int? clientId, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (CurrentUser(context).ClientId.HasValue && clientId.HasValue && CurrentUser(context).ClientId != clientId) return Results.StatusCode(StatusCodes.Status403Forbidden);
    return Results.Ok(await repository.GetProvidersAsync(clientId, CurrentUser(context)));
})
.WithName("GetCommunicationProviders")
.WithOpenApi();

app.MapPost("/api/communication-settings/providers", async (CommunicationRepository repository, SaveCommunicationProviderAccountRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (item, error) = await repository.SaveProviderAsync(request, CurrentUser(context));
    return item is null ? Results.BadRequest(new { error }) : Results.Ok(item);
})
.WithName("SaveCommunicationProvider")
.WithOpenApi();

app.MapPost("/api/communication-settings/providers/{id:long}/test", async (CommunicationRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var result = await repository.TestProviderAsync(id, CurrentUser(context), context.RequestAborted);
    return Results.Ok(result);
})
.WithName("TestCommunicationProvider")
.WithOpenApi();

app.MapGet("/api/communication-settings/templates", async (CommunicationRepository repository, int? clientId, string? channel, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage") && !HasPermission(context, "employee.communication.view")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (CurrentUser(context).ClientId.HasValue && clientId.HasValue && CurrentUser(context).ClientId != clientId) return Results.StatusCode(StatusCodes.Status403Forbidden);
    return Results.Ok(await repository.GetTemplatesAsync(clientId, channel, CurrentUser(context), HasPermission(context, "settings.manage")));
})
.WithName("GetCommunicationTemplates")
.WithOpenApi();

app.MapPost("/api/communication-settings/templates", async (CommunicationRepository repository, CommunicationTemplate request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (item, error) = await repository.SaveTemplateAsync(request, CurrentUser(context));
    return item is null ? Results.BadRequest(new { error }) : Results.Ok(item);
})
.WithName("SaveCommunicationTemplate")
.WithOpenApi();

app.MapPost("/api/employee-communications/drafts", async (CommunicationRepository repository, CreateEmployeeCommunicationDraftRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "employee.communication.send")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (request.ClientId <= 0) return Results.BadRequest(new { error = "Select a client." });
    if (!CanAccessClient(context, request.ClientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (item, error) = await repository.CreateDraftAsync(request, CurrentUser(context));
    return item is null ? Results.BadRequest(new { error }) : Results.Ok(item);
})
.WithName("CreateEmployeeCommunicationDraft")
.WithOpenApi();

app.MapGet("/api/employee-communications/recipients", async (CommunicationRepository repository, int clientId, string? search, int? workLocationId, string? department, string? designation, int? limit, HttpContext context) =>
{
    if (!HasPermission(context, "employee.communication.view")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (clientId <= 0) return Results.BadRequest(new { error = "Select a client." });
    if (!CanAccessClient(context, clientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    return Results.Ok(await repository.SearchRecipientsAsync(CurrentUser(context), clientId, search, workLocationId, department, designation, limit ?? 250));
})
.WithName("GetEmployeeCommunicationRecipients")
.WithOpenApi();

app.MapPost("/api/employee-communications/preview", async (CommunicationRepository repository, CommunicationSelectionRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "employee.communication.send")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (request.ClientId <= 0) return Results.BadRequest(new { error = "Select a client." });
    if (!CanAccessClient(context, request.ClientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    return Results.Ok(await repository.PreviewAsync(request, CurrentUser(context)));
})
.WithName("PreviewEmployeeCommunication")
.WithOpenApi();

app.MapPost("/api/employee-communications/send", async (CommunicationRepository repository, SendEmployeeCommunicationRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "employee.communication.send")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (!CanAccessClient(context, request.ClientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (item, error) = await repository.SendAsync(request, CurrentUser(context));
    return item is null ? Results.BadRequest(new { error }) : Results.Ok(item);
})
.WithName("SendEmployeeCommunication")
.WithOpenApi();

app.MapGet("/api/employee-communications/campaigns", async (CommunicationRepository repository, int? clientId, string? channel, string? status, string? search, int? page, int? pageSize, HttpContext context) =>
{
    if (!HasPermission(context, "employee.communication.view")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (CurrentUser(context).ClientId.HasValue && clientId.HasValue && CurrentUser(context).ClientId != clientId) return Results.StatusCode(StatusCodes.Status403Forbidden);
    return Results.Ok(await repository.GetCampaignsAsync(CurrentUser(context), clientId, channel, status, search, page ?? 1, pageSize ?? 25));
})
.WithName("GetEmployeeCommunicationCampaigns")
.WithOpenApi();

app.MapGet("/api/employee-communications/campaigns/{id:long}", async (CommunicationRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "employee.communication.view")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var item = await repository.GetCampaignAsync(id, CurrentUser(context));
    return item is null ? Results.NotFound(new { error = "Campaign not found." }) : Results.Ok(item);
})
.WithName("GetEmployeeCommunicationCampaign")
.WithOpenApi();

app.MapPost("/api/employee-communications/campaigns/{id:long}/retry-failed", async (CommunicationRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "employee.communication.send")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (item, error) = await repository.RetryFailedAsync(id, CurrentUser(context));
    return item is null ? Results.BadRequest(new { error }) : Results.Ok(item);
})
.WithName("RetryEmployeeCommunicationCampaign")
.WithOpenApi();

app.MapGet("/api/employee-communications/conversations", async (CommunicationRepository repository, int? clientId, string? channel, string? status, string? search, HttpContext context) =>
{
    if (!HasPermission(context, "employee.communication.view")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (CurrentUser(context).ClientId.HasValue && clientId.HasValue && CurrentUser(context).ClientId != clientId) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var items = await repository.GetConversationsAsync(CurrentUser(context), clientId, channel, status, search);
    return Results.Ok(new { items, total = items.Count });
})
.WithName("GetEmployeeCommunicationConversations")
.WithOpenApi();

app.MapGet("/api/employee-communications/conversations/{id:long}", async (CommunicationRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "employee.communication.view")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var item = await repository.GetConversationAsync(id, CurrentUser(context));
    return item is null ? Results.NotFound(new { error = "Conversation not found." }) : Results.Ok(item);
})
.WithName("GetEmployeeCommunicationConversation")
.WithOpenApi();

app.MapPost("/api/employee-communications/conversations/{id:long}/reply", async (CommunicationRepository repository, long id, CommunicationConversationReplyRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "employee.communication.send")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (item, error) = await repository.ReplyAsync(id, request, CurrentUser(context));
    return item is null ? Results.BadRequest(new { error }) : Results.Ok(item);
})
.WithName("ReplyEmployeeCommunicationConversation")
.WithOpenApi();

app.MapPost("/api/public/employee-communications/webhooks/{providerCode}", async (CommunicationRepository repository, string providerCode, long accountId, CommunicationWebhookRequest request, HttpContext context) =>
{
    var secret = context.Request.Headers["X-Communication-Webhook-Secret"].ToString();
    var result = await repository.HandleWebhookAsync(accountId, providerCode, secret, request);
    if (!result.Accepted && result.Message.Contains("authentication", StringComparison.OrdinalIgnoreCase)) return Results.Unauthorized();
    return result.Accepted ? Results.Ok(result) : Results.BadRequest(result);
})
.WithName("ReceiveEmployeeCommunicationWebhook")
.WithOpenApi();

app.MapGet("/api/scheduled-jobs", async (ScheduledJobRepository repository, HttpContext context) =>
    HasPermission(context, "settings.manage") ? Results.Ok(await repository.GetAsync()) : Results.StatusCode(StatusCodes.Status403Forbidden));
app.MapGet("/api/scheduled-jobs/actions", async (ScheduledJobRepository repository, HttpContext context) =>
    HasPermission(context, "settings.manage") ? Results.Ok(await repository.GetActionsAsync()) : Results.StatusCode(StatusCodes.Status403Forbidden));
app.MapPost("/api/scheduled-jobs/actions", async (ScheduledJobRepository repository, ScheduledJobActionSaveRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    try { return Results.Ok(await repository.SaveActionAsync(request)); }
    catch (Exception exception) { return Results.BadRequest(new { error = exception.Message }); }
});
app.MapGet("/api/scheduled-jobs/handlers", async (ScheduledJobRepository repository, HttpContext context) =>
    HasPermission(context, "settings.manage") ? Results.Ok(await repository.GetHandlerOptionsAsync()) : Results.StatusCode(StatusCodes.Status403Forbidden));
app.MapGet("/api/scheduled-jobs/runs", async (ScheduledJobRepository repository, int? jobId, int? limit, HttpContext context) =>
    HasPermission(context, "settings.manage") ? Results.Ok(await repository.GetRunsAsync(jobId, limit ?? 100)) : Results.StatusCode(StatusCodes.Status403Forbidden));
app.MapPost("/api/scheduled-jobs", async (ScheduledJobRepository repository, ScheduledJobSaveRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (string.IsNullOrWhiteSpace(request.JobCode) || string.IsNullOrWhiteSpace(request.JobName) || string.IsNullOrWhiteSpace(request.HandlerKey))
        return Results.BadRequest(new { error = "Job code, job name, and handler are required." });
    try { return Results.Ok(await repository.SaveAsync(request)); }
    catch (Exception exception) { return Results.BadRequest(new { error = exception.Message }); }
});
app.MapPost("/api/scheduled-jobs/{id:int}/enabled", async (ScheduledJobRepository repository, int id, bool isEnabled, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var job = await repository.SetEnabledAsync(id, isEnabled);
    return job is null ? Results.NotFound(new { error = "Scheduled job not found." }) : Results.Ok(job);
});
app.MapPost("/api/scheduled-jobs/{id:int}/run-now", async (ScheduledJobRepository repository, int id, HttpContext context, CancellationToken cancellationToken) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    try
    {
        var run = await repository.RunJobAsync(id, CurrentUser(context).Email, cancellationToken);
        return run is null ? Results.NotFound(new { error = "Scheduled job not found." }) : Results.Ok(run);
    }
    catch (Exception exception) { return Results.BadRequest(new { error = exception.Message }); }
});

app.MapGet("/api/reports/{code}", async (ReportingRepository repository, string code, int clientId, string? employmentType, string? employeeCategory, bool? activeOnly, string? department, int? workLocationId, string? fromDate, string? toDate, string? month, int? payRunId, int? employeeId, string? componentCode, HttpContext context) =>
{
    if (!WorkspacePermissions.CanReadReport(CurrentUser(context), code)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (clientId <= 0) return Results.BadRequest(new { error = "Select a client." });
    if (!CanAccessClient(context, clientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    try { return Results.Ok(await repository.RunAsync(code, new ReportFilter { ClientId = clientId, EmploymentType = string.IsNullOrWhiteSpace(employmentType) ? null : employmentType.Trim(), EmployeeCategory = string.IsNullOrWhiteSpace(employeeCategory) ? null : employeeCategory.Trim(), ActiveOnly = activeOnly == true, Department = department, WorkLocationId = workLocationId, FromDate = fromDate, ToDate = toDate, Month = month, PayRunId = payRunId, EmployeeId = employeeId, ComponentCode = componentCode })); }
    catch (InvalidOperationException exception) { return Results.BadRequest(new { error = exception.Message }); }
})
.WithName("RunReport")
.WithOpenApi();

app.MapGet("/api/organization", async (OrganizationRepository repository) =>
{
    var organization = await repository.GetAsync();
    return organization is not null ? Results.Ok(organization) : Results.NotFound();
})
.WithName("GetOrganization")
.WithOpenApi();

app.MapGet("/api/public/client-brand", async (OrganizationRepository repository, HttpContext context) =>
{
    if (!TenantSubdomain.TryGetFromRequest(context, app.Configuration["TenantDomains:RootDomain"], out var subdomain))
        return Results.NotFound();
    var client = await repository.GetClientBrandBySubdomainAsync(subdomain);
    return client is null ? Results.NotFound() : Results.Ok(new { client.Name, client.LogoDataUrl });
})
.WithName("GetPublicClientBrand")
.WithOpenApi();

app.MapGet("/api/public/organization-brand", async (OrganizationRepository repository) =>
{
    var organization = await repository.GetAsync();
    return organization is not null ? Results.Ok(new { organization.Name, organization.LogoDataUrl }) : Results.NotFound();
})
.WithName("GetPublicOrganizationBrand")
.WithOpenApi();

app.MapPost("/api/organization", async (OrganizationRepository repository, Organization organization, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var errors = new Dictionary<string, string[]>();

    if (string.IsNullOrWhiteSpace(organization.Name))
    {
        errors[nameof(organization.Name)] = ["Organization name is required."];
    }

    if (string.IsNullOrWhiteSpace(organization.BusinessLocation))
        errors[nameof(organization.BusinessLocation)] = ["Business location is required."];

    if (string.IsNullOrWhiteSpace(organization.Industry))
        errors[nameof(organization.Industry)] = ["Industry is required."];

    if (string.IsNullOrWhiteSpace(organization.AddressLine1))
        errors[nameof(organization.AddressLine1)] = ["Address is required."];

    if (string.IsNullOrWhiteSpace(organization.City))
        errors[nameof(organization.City)] = ["City is required."];

    if (string.IsNullOrWhiteSpace(organization.State))
        errors[nameof(organization.State)] = ["State is required."];

    if (!System.Text.RegularExpressions.Regex.IsMatch(organization.PostalCode ?? "", @"^[1-9][0-9]{5}$"))
        errors[nameof(organization.PostalCode)] = ["Enter a valid 6-digit Indian postal code."];

    if (errors.Count > 0)
        return Results.ValidationProblem(errors);

    organization.Name = organization.Name.Trim();
    organization.BusinessLocation = organization.BusinessLocation.Trim();
    organization.Industry = organization.Industry.Trim();
    organization.SetupCompleted = true;

    var id = await repository.SaveAsync(organization);
    var saved = await repository.GetAsync();
    return Results.Created($"/api/organization/{id}", saved);
})
.WithName("SaveOrganization")
.WithOpenApi();

SalaryTemplateEndpoints.Map(app, CurrentUser, CanAccessClient);
LocationSalaryRulesEndpoints.Map(app, CurrentUser, CanAccessClient);
SalaryComponentEndpoints.Map(app, context => HasPermission(context, "settings.manage") && !SelectedClientAccess.IsSelected(CurrentUser(context)));

app.MapGet("/api/setup", async (SettingsRepository repository, HttpContext context, int? clientId, bool? employeeSalaryInputs) =>
{
    if (employeeSalaryInputs == true)
    {
        if (clientId is not > 0) return Results.BadRequest(new { error = "Select a client." });
        var actor = CurrentUser(context);
        if (!actor.IsActive || actor.MustChangePassword || !HasPermission(context, "employees.manage") || !CanAccessClient(context, clientId.Value))
            return Results.StatusCode(StatusCodes.Status403Forbidden);
        return Results.Text(await repository.GetEmployeeSalaryInputSetupAsync(clientId.Value), "application/json");
    }
    if (HasPermission(context, "settings.manage") && !SelectedClientAccess.IsSelected(CurrentUser(context)))
        return Results.Text(await repository.GetAsync(), "application/json");
    var user = CurrentUser(context);
    return user.ClientId.HasValue && (HasPermission(context, "client.settings.manage") || SelectedClientAccess.IsSelected(user) && HasPermission(context, "settings.manage"))
        ? Results.Text(await (SelectedClientAccess.IsSelected(user) ? repository.GetForSelectedClientAsync(user.ClientId.Value) : repository.GetForClientAsync(user.ClientId.Value)), "application/json")
        : Results.StatusCode(StatusCodes.Status403Forbidden);
})
.WithName("GetPayrollSetup")
.WithOpenApi();

app.MapPost("/api/setup", async (SettingsRepository repository, JsonElement setup, HttpContext context) =>
{
    try
    {
    if (HasPermission(context, "settings.manage") && !SelectedClientAccess.IsSelected(CurrentUser(context)))
        await repository.SaveAsync(setup.GetRawText());
    else if (CurrentUser(context).ClientId is int clientId && (HasPermission(context, "client.settings.manage") || SelectedClientAccess.IsSelected(CurrentUser(context)) && HasPermission(context, "settings.manage")))
    {
        if(SelectedClientAccess.IsSelected(CurrentUser(context))) await repository.SaveForSelectedClientAsync(clientId, setup.GetRawText());
        else await repository.SaveForClientAsync(clientId, setup.GetRawText());
    }
    else
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    return Results.Ok(setup);
    }
    catch (InvalidOperationException exception) { return Results.BadRequest(new { error = exception.Message }); }
})
.WithName("SavePayrollSetup")
.WithOpenApi();

app.MapGet("/api/clients/{clientId:int}/pf-policy-versions", async (PfPolicyRepository repository, int clientId, HttpContext context) =>
    clientId <= 0 ? Results.BadRequest(new { error = "Select a client." })
    : !CanAccessClient(context, clientId) || !HasPermission(context, "tax.statutory.manage") ? Results.StatusCode(403)
    : Results.Ok(await repository.ListAsync(clientId)))
.WithName("GetPfPolicyVersions").WithOpenApi();

app.MapPost("/api/clients/{clientId:int}/pf-policy-versions", async (PfPolicyRepository repository, int clientId, SavePfPolicyVersionRequest request, HttpContext context) =>
{
    if (!CanAccessClient(context, clientId) || !HasPermission(context, "tax.statutory.manage")) return Results.StatusCode(403);
    if (clientId <= 0) return Results.BadRequest(new { error = "Select a client." });
    var (item, error) = await repository.SaveDraftAsync(clientId, request, CurrentUser(context).Email);
    return item is null ? Results.BadRequest(new { error }) : Results.Ok(item);
}).WithName("SavePfPolicyVersion").WithOpenApi();

app.MapPost("/api/clients/{clientId:int}/pf-policy-versions/{id}/publish", async (PfPolicyRepository repository, int clientId, string id, PublishPfPolicyVersionRequest request, HttpContext context) =>
{
    if (!CanAccessClient(context, clientId) || !HasPermission(context, "tax.statutory.manage")) return Results.StatusCode(403);
    if (clientId <= 0) return Results.BadRequest(new { error = "Select a client." });
    var (item, error) = await repository.PublishAsync(clientId, id, request, CurrentUser(context).Email);
    return item is null ? Results.BadRequest(new { error }) : Results.Ok(item);
}).WithName("PublishPfPolicyVersion").WithOpenApi();

app.MapGet("/api/client-billing/module", async (ClientBillingRepository repository, HttpContext context) =>
    WorkspacePermissions.CanManageBilling(CurrentUser(context)) ? Results.Ok(await repository.GetModuleAsync()) : Results.StatusCode(StatusCodes.Status403Forbidden))
.WithName("GetClientBillingModule")
.WithOpenApi();

app.MapPost("/api/client-billing/module", async (ClientBillingRepository repository, ClientBillingModule module, HttpContext context) =>
{
    if (!WorkspacePermissions.CanManageBilling(CurrentUser(context))) return Results.StatusCode(403);
    await repository.SaveModuleAsync(module);
    return Results.NoContent();
})
.WithName("SaveClientBillingModule")
.WithOpenApi();

app.MapGet("/api/client-billing/configurations", async (ClientBillingRepository repository, HttpContext context) =>
    WorkspacePermissions.CanManageBilling(CurrentUser(context)) ? Results.Ok(await repository.GetAsync(SelectedClientAccess.IsSelected(CurrentUser(context)) ? CurrentUser(context).ClientId : null)) : Results.StatusCode(StatusCodes.Status403Forbidden))
.WithName("GetClientBillingConfigurations")
.WithOpenApi();

app.MapPost("/api/client-billing/configurations", async (ClientBillingRepository repository, ClientBillingConfiguration row, HttpContext context) =>
{
    if (!WorkspacePermissions.CanManageBilling(CurrentUser(context))) return Results.StatusCode(403);
    var (id, error) = await repository.SaveAsync(row);
    return string.IsNullOrWhiteSpace(error) ? Results.Ok(new { id }) : Results.BadRequest(new { error });
})
.WithName("SaveClientBillingConfiguration")
.WithOpenApi();

app.MapGet("/api/client-billing/advanced", async (ClientBillingRepository repository, HttpContext context) =>
    WorkspacePermissions.CanManageBilling(CurrentUser(context)) ? Results.Ok(await repository.GetAdvancedAsync(SelectedClientAccess.IsSelected(CurrentUser(context)) ? CurrentUser(context).ClientId : null)) : Results.StatusCode(403))
.WithName("GetClientBillingAdvanced")
.WithOpenApi();

app.MapPost("/api/client-billing/advanced/headers", async (ClientBillingRepository repository, ClientBillingCostRuleHeader row, HttpContext context) =>
{
    if (!WorkspacePermissions.CanManageBilling(CurrentUser(context))) return Results.StatusCode(403);
    var (id, error) = await repository.SaveAdvancedHeaderAsync(row);
    return string.IsNullOrWhiteSpace(error) ? Results.Ok(new { id }) : Results.BadRequest(new { error });
})
.WithName("SaveClientBillingAdvancedHeader")
.WithOpenApi();

app.MapPost("/api/client-billing/advanced/lines", async (ClientBillingRepository repository, ClientBillingCostRuleLine row, HttpContext context) =>
{
    if (!WorkspacePermissions.CanManageBilling(CurrentUser(context))) return Results.StatusCode(403);
    var (id, error) = await repository.SaveAdvancedLineAsync(row);
    return string.IsNullOrWhiteSpace(error) ? Results.Ok(new { id }) : Results.BadRequest(new { error });
})
.WithName("SaveClientBillingAdvancedLine")
.WithOpenApi();

app.MapPost("/api/client-billing/advanced/templates/standard", async (ClientBillingRepository repository, JsonElement body, HttpContext context) =>
{
    if (!WorkspacePermissions.CanManageBilling(CurrentUser(context))) return Results.StatusCode(403);
    var clientId = body.TryGetProperty("clientId", out var clientValue) ? clientValue.GetInt32() : 0;
    int? locationId = body.TryGetProperty("workLocationId", out var locationValue) && locationValue.ValueKind != JsonValueKind.Null ? locationValue.GetInt32() : null;
    var commission = body.TryGetProperty("commissionPercent", out var commissionValue) ? commissionValue.GetDecimal() : 5m;
    var gst = body.TryGetProperty("gstRatePercent", out var gstValue) ? gstValue.GetDecimal() : 18m;
    var (id, error) = await repository.CreateStandardAdvancedTemplateAsync(clientId, locationId, commission, gst);
    return string.IsNullOrWhiteSpace(error) ? Results.Ok(new { id }) : Results.BadRequest(new { error });
})
.WithName("CreateClientBillingStandardTemplate")
.WithOpenApi();

app.MapGet("/api/client-billing/configurations/import-template", async (ClientBillingRepository repository, HttpContext context) =>
    WorkspacePermissions.CanManageBilling(CurrentUser(context))
        ? Results.File(await repository.BuildImportTemplateAsync(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "client-billing-import-template.xlsx")
        : Results.StatusCode(403))
.WithName("GetClientBillingImportTemplate")
.WithOpenApi();

app.MapPost("/api/client-billing/configurations/import-jobs", async (ClientBillingRepository repository, [FromForm] IFormFile file, HttpContext context) =>
{
    if (!WorkspacePermissions.CanManageBilling(CurrentUser(context))) return Results.StatusCode(403);
    if (file is null || file.Length == 0) return Results.BadRequest(new { error = "Select a client billing import file." });
    return Results.Accepted("/api/client-billing/configurations/import-jobs", await repository.StartImportJobAsync(file));
})
.WithName("StartClientBillingImportJob")
.DisableAntiforgery()
.WithOpenApi();

app.MapGet("/api/client-billing/configurations/import-jobs/{jobId:guid}", (ClientBillingRepository repository, Guid jobId, HttpContext context) =>
    WorkspacePermissions.CanManageBilling(CurrentUser(context))
        ? repository.GetImportJob(jobId) is { } job ? Results.Ok(job) : Results.NotFound(new { error = "Import job not found." })
        : Results.StatusCode(403))
.WithName("GetClientBillingImportJob")
.WithOpenApi();

app.MapGet("/api/travel-expense/setup", async (TravelExpenseRepository repository, HttpContext context) =>
    HasPermission(context, "settings.manage") ? Results.Ok(await repository.GetAsync(SelectedClientAccess.IsSelected(CurrentUser(context)) ? CurrentUser(context).ClientId : null)) : Results.StatusCode(403))
.WithName("GetTravelExpenseSetup")
.WithOpenApi();

app.MapPost("/api/travel-expense/policies", async (TravelExpenseRepository repository, TravelPolicy request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (id, error) = await repository.SavePolicyAsync(request, CurrentUser(context).Email);
    return string.IsNullOrWhiteSpace(error) ? Results.Ok(new { id }) : Results.BadRequest(new { error });
})
.WithName("SaveTravelPolicy")
.WithOpenApi();

app.MapPost("/api/travel-expense/client-settings", async (TravelExpenseRepository repository, TravelExpenseClientSetting request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    try { return Results.Ok(await repository.SaveClientSettingAsync(request, CurrentUser(context).Email)); }
    catch (Exception exception) { return Results.BadRequest(new { error = exception.Message }); }
})
.WithName("SaveTravelExpenseClientSetting")
.WithOpenApi();

app.MapPost("/api/travel-expense/assignments", async (TravelExpenseRepository repository, TravelPolicyAssignment request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (id, error) = await repository.SaveAssignmentAsync(request, CurrentUser(context).Email);
    return string.IsNullOrWhiteSpace(error) ? Results.Ok(new { id }) : Results.BadRequest(new { error });
})
.WithName("SaveTravelPolicyAssignment")
.WithOpenApi();

app.MapPost("/api/travel-expense/rules", async (TravelExpenseRepository repository, TravelPolicyRule request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    try
    {
        var (id, error) = await repository.SaveRuleAsync(request, CurrentUser(context).Email);
        return string.IsNullOrWhiteSpace(error) ? Results.Ok(new { id }) : Results.BadRequest(new { error });
    }
    catch (JsonException)
    {
        return Results.BadRequest(new { error = "Eligibility/config JSON is invalid." });
    }
})
.WithName("SaveTravelPolicyRule")
.WithOpenApi();

app.MapPost("/api/travel-expense/categories", async (TravelExpenseRepository repository, TravelExpenseCategory request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (id, error) = await repository.SaveCategoryAsync(request, CurrentUser(context).Email);
    return string.IsNullOrWhiteSpace(error) ? Results.Ok(new { id }) : Results.BadRequest(new { error });
})
.WithName("SaveTravelExpenseCategory")
.WithOpenApi();

app.MapDelete("/api/travel-expense/{kind}/{id:long}", async (TravelExpenseRepository repository, string kind, long id, int? clientId, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (ok, error) = await repository.DeleteAsync(kind, id, clientId, CurrentUser(context).Email);
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
})
.WithName("DeleteTravelExpenseConfiguration")
.WithOpenApi();

app.MapGet("/api/recruitment-admin", async (RecruitmentAdminRepository repository, PublicPortalUrlResolver publicPortalUrls, int? clientId, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!RecruitmentPermissions.CanConfigure(user)) return Results.StatusCode(403);
    var scope = user.ClientId ?? clientId;
    if (scope.HasValue && !SelectedClientAccess.Allows(user, scope.Value) || !scope.HasValue && SelectedClientAccess.IsSelected(user)) return Results.StatusCode(403);
    var setup = await repository.GetAsync(scope);
    setup.PublicPortalBaseUrl = scope.HasValue ? await publicPortalUrls.ResolveClientBaseUrlAsync(scope.Value) : "";
    foreach (var setting in setup.Settings) setting.PublicPortalBaseUrl = await publicPortalUrls.ResolveClientBaseUrlAsync(setting.ClientId);
    return Results.Ok(setup);
})
.WithName("GetRecruitmentAdminSetup")
.WithOpenApi();
app.MapPost("/api/recruitment-admin/settings", async (RecruitmentAdminRepository repository, PublicPortalUrlResolver publicPortalUrls, RecruitmentSetting request, HttpContext context) =>
{
    if (!await repository.CanManageConfigurationRecordAsync("settings", request.Id, request.ClientId, CurrentUser(context))) return Results.StatusCode(403);
    try {
        var saved = await repository.SaveSettingAsync(request, CurrentUser(context).Id);
        saved.PublicPortalBaseUrl = await publicPortalUrls.ResolveClientBaseUrlAsync(saved.ClientId);
        return Results.Ok(saved);
    }
    catch (InvalidOperationException exception) { return Results.BadRequest(exception.Message); }
});
app.MapPost("/api/recruitment-admin/masters", async (RecruitmentAdminRepository repository, RecruitmentMasterValue request, HttpContext context) =>
    await repository.CanManageConfigurationRecordAsync("masters", request.Id, request.ClientId, CurrentUser(context)) ? Results.Ok(await repository.SaveMasterAsync(request, CurrentUser(context).Id)) : Results.StatusCode(403));
app.MapPost("/api/recruitment-admin/partners", async (RecruitmentAdminRepository repository, RecruitmentPartner request, HttpContext context) =>
    await repository.CanManageConfigurationRecordAsync("partners", request.Id, request.ClientId, CurrentUser(context)) ? Results.Ok(await repository.SavePartnerAsync(request, CurrentUser(context).Id)) : Results.StatusCode(403));
app.MapPost("/api/recruitment-admin/assignment-rules", async (RecruitmentAdminRepository repository, RecruitmentAssignmentRule request, HttpContext context) =>
    await repository.CanManageConfigurationRecordAsync("assignment-rules", request.Id, request.ClientId, CurrentUser(context)) ? Results.Ok(await repository.SaveAssignmentRuleAsync(request, CurrentUser(context).Id)) : Results.StatusCode(403));
app.MapPost("/api/recruitment-admin/sla-rules", async (RecruitmentAdminRepository repository, RecruitmentSlaRule request, HttpContext context) =>
    await repository.CanManageConfigurationRecordAsync("sla-rules", request.Id, request.ClientId, CurrentUser(context)) ? Results.Ok(await repository.SaveSlaRuleAsync(request, CurrentUser(context).Id)) : Results.StatusCode(403));
app.MapPost("/api/recruitment-admin/document-checklist", async (RecruitmentAdminRepository repository, RecruitmentDocumentChecklist request, HttpContext context) =>
    await repository.CanManageConfigurationRecordAsync("document-checklist", request.Id, request.ClientId, CurrentUser(context)) ? Results.Ok(await repository.SaveDocumentChecklistAsync(request, CurrentUser(context).Id)) : Results.StatusCode(403));
app.MapPost("/api/recruitment-admin/approval-mappings", async (RecruitmentAdminRepository repository, RecruitmentApprovalMapping request, HttpContext context) =>
    await repository.CanManageConfigurationRecordAsync("approval-mappings", request.Id, request.ClientId, CurrentUser(context)) ? Results.Ok(await repository.SaveApprovalMappingAsync(request, CurrentUser(context).Id)) : Results.StatusCode(403));
app.MapPost("/api/recruitment-admin/templates", async (RecruitmentAdminRepository repository, RecruitmentTemplate request, HttpContext context) =>
{
    if (!await repository.CanManageConfigurationRecordAsync("templates", request.Id, request.ClientId, CurrentUser(context))) return Results.StatusCode(403);
    try { return Results.Ok(await repository.SaveTemplateAsync(request, CurrentUser(context).Id)); }
    catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
});
app.MapDelete("/api/recruitment-admin/{kind}/{id:int}", async (RecruitmentAdminRepository repository, string kind, int id, HttpContext context) =>
{
    if (!RecruitmentPermissions.CanConfigure(CurrentUser(context))) return Results.StatusCode(403);
    var (ok, error) = await repository.DeleteAsync(kind, id, CurrentUser(context));
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
});
app.MapGet("/api/recruitment-admin/ats-profiles", async (RecruitmentTalentRepository repository, int? clientId, HttpContext context) =>
    HasPermission(context, "settings.manage") ? Results.Ok(await repository.GetScoringProfilesAsync(CurrentUser(context), clientId)) : Results.StatusCode(403));
app.MapGet("/api/recruitment-admin/ats-criteria", (RecruitmentTalentRepository repository, HttpContext context) =>
    HasPermission(context, "settings.manage") ? Results.Ok(repository.GetScoringCriterionCatalog()) : Results.StatusCode(403));
app.MapPost("/api/recruitment-admin/ats-profiles", async (RecruitmentTalentRepository repository, RecruitmentAtsScoringProfile request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await repository.SaveScoringProfileAsync(request, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapDelete("/api/recruitment-admin/ats-profiles/{id:long}", async (RecruitmentTalentRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (ok, error) = await repository.DeleteScoringProfileAsync(id, CurrentUser(context));
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
});
app.MapGet("/api/recruitment-admin/skills", async (RecruitmentTalentRepository repository, int? clientId, HttpContext context) =>
    HasPermission(context, "settings.manage") ? Results.Ok(await repository.GetSkillsAsync(CurrentUser(context), clientId)) : Results.StatusCode(403));
app.MapPost("/api/recruitment-admin/skills", async (RecruitmentTalentRepository repository, RecruitmentSkill request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await repository.SaveSkillAsync(request, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapDelete("/api/recruitment-admin/skills/{id:long}", async (RecruitmentTalentRepository repository, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (ok, error) = await repository.DeleteSkillAsync(id, CurrentUser(context));
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
});
app.MapGet("/api/recruitment-admin/ai-scoring", async (RecruitmentAiScoringService service, int? clientId, HttpContext context) =>
    HasPermission(context, "settings.manage") ? Results.Ok(await service.GetAsync(CurrentUser(context), clientId)) : Results.StatusCode(403));
app.MapPost("/api/recruitment-admin/ai-scoring", async (RecruitmentAiScoringService service, SaveRecruitmentAiScoringSettings request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await service.SaveAsync(request, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPost("/api/recruitment-admin/ai-scoring/{clientId:int}/test", async (RecruitmentAiScoringService service, int clientId, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await service.TestAsync(clientId, CurrentUser(context), context.RequestAborted);
    return row is null || !string.IsNullOrWhiteSpace(error) ? Results.BadRequest(new { error, row }) : Results.Ok(row);
});
app.MapDelete("/api/recruitment-admin/ai-scoring/{clientId:int}", async (RecruitmentAiScoringService service, int clientId, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (ok, error) = await service.DeleteAsync(clientId, CurrentUser(context));
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
});

app.MapLocalLlmRecovery();
app.MapAttendanceApiAdapters();
app.MapPayrollAdvisor();
app.MapPayrollCalculation();
app.MapPayRunEmployeeRecalculation();
app.MapReviewedProfessionalTax();
app.MapPayslipDesigns();
app.MapPayrollReferenceInformation();
app.MapNativeCurrencyRecapture();
app.MapExcelHistoricalSalary();
app.MapExcelPayrollLocationCorrections();
app.MapGet("/api/integrations/ai", async (RecruitmentAiScoringService service, HttpContext context) =>
    HasPermission(context, "settings.manage") ? Results.Ok(await service.GetGlobalPoolAsync(CurrentUser(context))) : Results.StatusCode(403));
app.MapPost("/api/integrations/ai", async (RecruitmentAiScoringService service, SaveRecruitmentAiScoringSettings request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await service.SaveGlobalAsync(request, CurrentUser(context));
    return row is null ? Results.BadRequest(new { error }) : Results.Ok(row);
});
app.MapPost("/api/integrations/ai/{id:long}/test", async (RecruitmentAiScoringService service, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (row, error) = await service.TestGlobalModelAsync(id, CurrentUser(context), context.RequestAborted);
    return row is null || !string.IsNullOrWhiteSpace(error) ? Results.BadRequest(new { error, row }) : Results.Ok(row);
});
app.MapPost("/api/integrations/ai/{id:long}/activate", async (RecruitmentAiScoringService service, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (ok, error) = await service.ActivateGlobalModelAsync(id, CurrentUser(context));
    return ok ? Results.Ok(await service.GetGlobalPoolAsync(CurrentUser(context))) : Results.BadRequest(new { error });
});
app.MapPut("/api/integrations/ai/auto-switch", async (RecruitmentAiScoringService service, SaveRecruitmentAiRuntimeSettings request, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (pool, error) = await service.SaveGlobalAutoSwitchAsync(request.AutoSwitchEnabled, CurrentUser(context));
    return pool is null ? Results.BadRequest(new { error }) : Results.Ok(pool);
});
app.MapDelete("/api/integrations/ai/{id:long}", async (RecruitmentAiScoringService service, long id, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    var (ok, error) = await service.DeleteGlobalModelAsync(id, CurrentUser(context));
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
});

app.MapGet("/api/tax-engine", async (TaxEngineRepository repository, HttpContext context) => HasPermission(context, "settings.manage") || HasPermission(context, "tax.statutory.manage") ? Results.Ok(await repository.GetAsync(SelectedClientAccess.IsSelected(CurrentUser(context)) ? CurrentUser(context).ClientId : null)) : Results.StatusCode(403));
app.MapPost("/api/tax-engine/client-settings", async (TaxEngineRepository repository, ClientTaxSetting request, HttpContext context) => HasPermission(context, "settings.manage") ? Results.Ok(await repository.SaveClientSettingAsync(request)) : Results.StatusCode(403));
app.MapPost("/api/tax-engine/slabs", async (TaxEngineRepository repository, TaxSlab request, HttpContext context) => HasPermission(context, "tax.statutory.manage") ? Results.Ok(await repository.SaveSlabAsync(request, CurrentUser(context).Id)) : Results.StatusCode(403));
app.MapPost("/api/tax-engine/surcharges", async (TaxEngineRepository repository, TaxSurcharge request, HttpContext context) => HasPermission(context, "tax.statutory.manage") ? Results.Ok(await repository.SaveSurchargeAsync(request, CurrentUser(context).Id)) : Results.StatusCode(403));
app.MapPost("/api/tax-engine/final-adjustments", async (TaxEngineRepository repository, TaxFinalAdjustment request, HttpContext context) => HasPermission(context, "tax.statutory.manage") ? Results.Ok(await repository.SaveFinalAdjustmentAsync(request, CurrentUser(context).Id)) : Results.StatusCode(403));
app.MapPost("/api/tax-engine/sections", async (TaxEngineRepository repository, TaxDeclarationSection request, HttpContext context) => HasPermission(context, "tax.statutory.manage") ? Results.Ok(await repository.SaveSectionAsync(request, CurrentUser(context).Id)) : Results.StatusCode(403));
app.MapPost("/api/tax-engine/compute", async (TaxEngineRepository repository, TaxComputationRequest request, HttpContext context) =>
{
    if (!(HasPermission(context, "payroll.run") || HasPermission(context, "settings.manage")) || !CanAccessClient(context, request.ClientId)) return Results.StatusCode(403);
    if (request.PayRunId is > 0) return Results.BadRequest(new { error = "Payroll-linked tax snapshots can only be created by the payroll engine." });
    try { return Results.Ok(await repository.ComputeAsync(request)); }
    catch (Exception exception) when (exception is InvalidOperationException or FormatException) { return Results.BadRequest(new { error = exception.Message }); }
});
app.MapGet("/api/tax-engine/employee-profiles/{employeeId:int}", async (TaxEngineRepository repository, int employeeId, string? financialYear, HttpContext context) => HasPermission(context, "payroll.run") || HasPermission(context, "settings.manage") ? await repository.GetEmployeeTaxProfileAsync(employeeId, financialYear ?? "") is { } profile ? Results.Ok(profile) : Results.NotFound(new { error = "Employee tax profile not found." }) : Results.StatusCode(403));
app.MapPost("/api/tax-engine/employee-profiles", async (TaxEngineRepository repository, EmployeeTaxProfile request, HttpContext context) =>
{
    if (!(HasPermission(context, "payroll.run") || HasPermission(context, "settings.manage"))) return Results.StatusCode(403);
    if (request.EmployeeId <= 0) return Results.BadRequest(new { error = "Select employee before saving tax profile." });
    var profile = await repository.SaveEmployeeTaxProfileAsync(request);
    return profile is null ? Results.BadRequest(new { error = "Employee tax profile could not be saved. Refresh employee list and try again." }) : Results.Ok(profile);
});
app.MapPost("/api/tax-engine/employee-profiles/{employeeId:int}", async (TaxEngineRepository repository, int employeeId, EmployeeTaxProfile request, HttpContext context) =>
{
    if (!(HasPermission(context, "payroll.run") || HasPermission(context, "settings.manage"))) return Results.StatusCode(403);
    request.EmployeeId = employeeId;
    var profile = await repository.SaveEmployeeTaxProfileAsync(request);
    return profile is null ? Results.BadRequest(new { error = "Employee tax profile could not be saved. Refresh employee list and try again." }) : Results.Ok(profile);
});
app.MapDelete("/api/tax-engine/{kind}/{id:int}", async (TaxEngineRepository repository, string kind, int id, HttpContext context) => { var clientKind = kind == "client-settings"; if (!(clientKind ? HasPermission(context, "settings.manage") : HasPermission(context, "tax.statutory.manage"))) return Results.StatusCode(403); await repository.DeleteAsync(kind, id); return Results.NoContent(); });

app.MapGet("/api/leave-attendance/setup", async (LeaveAttendanceRepository repository, int clientId, HttpContext context) =>
    clientId <= 0 ? Results.BadRequest(new { error = "Select a client." }) : !HasClientSettingsManagement(context, clientId) ? Results.StatusCode(StatusCodes.Status403Forbidden) : Results.Ok(await repository.GetAsync(clientId)))
.WithName("GetLeaveAttendanceSetup")
.WithOpenApi();

app.MapPost("/api/leave-attendance/module", async (LeaveAttendanceRepository repository, UpdateLeaveAttendanceModuleRequest request, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, request.ClientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    return request.ClientId <= 0 ? Results.BadRequest(new { error = "Select a client." }) : Results.Ok(await repository.SetEnabledAsync(request.ClientId, request.IsEnabled));
})
.WithName("UpdateLeaveAttendanceModule")
.WithOpenApi();

app.MapPut("/api/leave-attendance/setup/{stepCode}", async (LeaveAttendanceRepository repository, string stepCode, UpdateLeaveAttendanceStepRequest request, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, request.ClientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var setup = request.ClientId <= 0 ? null : await repository.UpdateStepAsync(request.ClientId, stepCode, request.Status);
    return setup is null ? Results.BadRequest(new { error = "Invalid setup step/status, or mandatory General Settings cannot be disabled." }) : Results.Ok(setup);
})
.WithName("UpdateLeaveAttendanceSetupStep")
.WithOpenApi();

app.MapGet("/api/leave-attendance/preferences", async (LeaveAttendanceRepository repository, int clientId, int? workLocationId, HttpContext context) =>
    clientId <= 0 ? Results.BadRequest(new { error = "Select a client." }) : !HasClientSettingsManagement(context, clientId) ? Results.StatusCode(StatusCodes.Status403Forbidden) : Results.Ok(await repository.GetPreferencesAsync(clientId, workLocationId)))
.WithName("GetLeaveAttendancePreferences")
.WithOpenApi();

app.MapPost("/api/leave-attendance/preferences", async (LeaveAttendanceRepository repository, SaveLeaveAttendancePreferencesRequest request, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, request.ClientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (preferences, error) = await repository.SavePreferencesAsync(request);
    return preferences is null ? Results.BadRequest(new { error }) : Results.Ok(preferences);
})
.WithName("SaveLeaveAttendancePreferences")
.WithOpenApi();

app.MapGet("/api/leave-attendance/attendance-settings", async (LeaveAttendanceRepository repository, int clientId, HttpContext context) =>
    clientId <= 0 ? Results.BadRequest(new { error = "Select a client." }) : !HasClientSettingsManagement(context, clientId) ? Results.StatusCode(StatusCodes.Status403Forbidden) : Results.Ok(await repository.GetAttendanceSettingsAsync(clientId)))
.WithName("GetAttendanceSettings")
.WithOpenApi();

app.MapGet("/api/leave-attendance/weekly-off-rules", async (AttendanceIntegrationRepository repository, int clientId, HttpContext context) =>
    clientId <= 0 ? Results.BadRequest(new { error = "Select a client." })
    : !HasClientSettingsManagement(context, clientId) ? Results.StatusCode(403)
    : Results.Ok(await repository.GetWeeklyOffRulesAsync(clientId)))
.WithName("GetWeeklyOffRuleVersions").WithOpenApi();

app.MapPost("/api/leave-attendance/weekly-off-rules", async (AttendanceIntegrationRepository repository, PublishWeeklyOffRuleRequest request, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, request.ClientId)) return Results.StatusCode(403);
    var (versions, error) = await repository.PublishWeeklyOffRuleAsync(request, CurrentUser(context).Email);
    return versions is null ? Results.BadRequest(new { error }) : Results.Ok(versions);
}).WithName("PublishWeeklyOffRuleVersion").WithOpenApi();

app.MapGet("/api/leave-attendance/configuration-gaps", async (AttendanceIntegrationRepository repository, int? clientId, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (clientId.HasValue && (clientId <= 0 || !CanAccessClient(context, clientId.Value))) return Results.StatusCode(403);
    if (!user.Permissions.Any(p => p is "settings.manage" or "client.settings.manage" or "attendance.manage" or "workflow.manage" or "employees.manage")) return Results.StatusCode(403);
    return Results.Ok(await repository.GapsAsync(user.ClientId ?? clientId, user));
});
app.MapGet("/api/integrations/attendance/devices", async (AttendanceIntegrationRepository repository, int clientId, HttpContext context) =>
    HasClientSettingsManagement(context, clientId) ? Results.Ok(await repository.ListAsync(clientId)) : Results.StatusCode(403));
app.MapPost("/api/integrations/attendance/devices", async (AttendanceIntegrationRepository repository, AttendanceDeviceRegistration request, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, request.ClientId)) return Results.StatusCode(403);
    var error = await repository.SaveDeviceAsync(request); return error is null ? Results.Ok(new { saved = true }) : Results.BadRequest(new { error });
});
app.MapPost("/api/integrations/attendance/devices/{deviceId}/token", async (AttendanceIntegrationRepository repository, string deviceId, AttendanceTokenRequest request, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, request.ClientId)) return Results.StatusCode(403);
    var (token, error) = await repository.TokenAsync(request.ClientId, deviceId, request.ValidDays);
    context.Response.Headers.CacheControl = "no-store";
    return error is null ? Results.Ok(new { token }) : Results.BadRequest(new { error });
});
app.MapDelete("/api/integrations/attendance/devices/{deviceId}/token", async (AttendanceIntegrationRepository repository, string deviceId, int clientId, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, clientId)) return Results.StatusCode(403);
    var (_, error) = await repository.TokenAsync(clientId, deviceId, 0, true);
    return error is null ? Results.Ok(new { revoked = true }) : Results.BadRequest(new { error });
});
app.MapPost("/api/integrations/attendance/punches", async (EssMssRepository repository, MachineAttendanceRequest request, HttpContext context) =>
{
    if (context.Items["AttendanceDevice"] is not AttendanceDevice device) return Results.Unauthorized();
    if (request.DeviceId != device.DeviceId) return Results.StatusCode(403);
    if (request.Punches is null || request.Punches.Count is < 1 or > 500 || request.Punches.Any(p => p is null)) return Results.BadRequest(new { error = "Send 1–500 punches per batch." });
    return Results.Ok(new { results = await repository.ImportMachinePunchesAsync(device, (string)context.Items["AttendanceDeviceToken"]!, request) });
}).WithName("ImportMachineAttendance").WithOpenApi();

app.MapPost("/api/leave-attendance/attendance-settings", async (LeaveAttendanceRepository repository, SaveAttendanceSettingsRequest request, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, request.ClientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (settings, error) = await repository.SaveAttendanceSettingsAsync(request);
    return settings is null ? Results.BadRequest(new { error }) : Results.Ok(settings);
})
.WithName("SaveAttendanceSettings")
.WithOpenApi();

app.MapAttendanceRoster((context, clientId) => clientId > 0 && CanAccessClient(context, clientId) && (HasAttendanceManagement(context) || HasClientSettingsManagement(context, clientId)),
    (context, clientId) => clientId > 0 && CanAccessClient(context, clientId) && (HasPermission(context, "attendance.manage") || HasClientSettingsManagement(context, clientId)));

app.MapManualLocationAttendance((context, clientId) => clientId > 0 && CanAccessClient(context, clientId)
    && (HasAttendanceManagement(context) || WorkspacePermissions.CanReadPayrollAttendance(CurrentUser(context))),
    (context, clientId) => clientId > 0 && CanAccessClient(context, clientId) && HasAttendanceManagement(context));

app.MapGet("/api/leave-attendance/shifts", async (LeaveAttendanceRepository repository, int clientId, HttpContext context) =>
    clientId <= 0 ? Results.BadRequest(new { error = "Select a client." })
    : !CanAccessClient(context, clientId) || !(HasClientSettingsManagement(context, clientId) || HasAttendanceManagement(context)) ? Results.StatusCode(403)
    : Results.Ok(await repository.GetShiftsAsync(clientId)))
.WithName("GetAttendanceShifts").WithOpenApi();

app.MapPost("/api/leave-attendance/shifts", async (LeaveAttendanceRepository repository, AttendanceShift request, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, request.ClientId)) return Results.StatusCode(403);
    var (shift, error) = await repository.SaveShiftAsync(request);
    return shift is null ? Results.BadRequest(new { error }) : Results.Ok(shift);
}).WithName("CreateAttendanceShift").WithOpenApi();

app.MapPut("/api/leave-attendance/shifts/{id:int}", async (LeaveAttendanceRepository repository, int id, AttendanceShift request, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, request.ClientId)) return Results.StatusCode(403);
    if (id <= 0) return Results.BadRequest(new { error = "Invalid shift id." });
    var (shift, error) = await repository.SaveShiftAsync(request, id);
    return shift is null ? Results.BadRequest(new { error }) : Results.Ok(shift);
}).WithName("UpdateAttendanceShift").WithOpenApi();

app.MapDelete("/api/leave-attendance/shifts/{id:int}", async (LeaveAttendanceRepository repository, int id, int clientId, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, clientId)) return Results.StatusCode(403);
    return await repository.DeactivateShiftAsync(id, clientId) ? Results.NoContent() : Results.BadRequest(new { error = "Shift is missing or used by a punch-based policy/roster. Referenced shifts are protected; create a new version for future assignments." });
}).WithName("DeactivateAttendanceShift").WithOpenApi();

app.MapGet("/api/leave-attendance/geo-fences", async (LeaveAttendanceRepository repository, int clientId, string? scopeType, HttpContext context) =>
    clientId <= 0 ? Results.BadRequest(new { error = "Select a client." }) : !HasClientSettingsManagement(context, clientId) ? Results.StatusCode(StatusCodes.Status403Forbidden) : Results.Ok(await repository.GetGeoFenceRulesAsync(clientId, scopeType)))
.WithName("GetGeoFenceRules")
.WithOpenApi();

app.MapGet("/api/leave-attendance/geo-fences/employees", async (LeaveAttendanceRepository repository, int clientId, int workLocationId, HttpContext context) =>
    clientId <= 0 || workLocationId <= 0
        ? Results.BadRequest(new { error = "Select a client and work location." })
        : !HasClientSettingsManagement(context, clientId) ? Results.StatusCode(StatusCodes.Status403Forbidden)
        : Results.Ok(await repository.GetGeoFenceEmployeesAsync(clientId, workLocationId)))
.WithName("GetGeoFenceEmployees")
.WithOpenApi();

app.MapGet("/api/leave-attendance/geo-fences/applicable", async (LeaveAttendanceRepository repository, int clientId, int employeeId, DateTime? onDate, HttpContext context) =>
    clientId <= 0 || employeeId <= 0 ? Results.BadRequest(new { error = "Select a client and employee." }) : !HasClientSettingsManagement(context, clientId) ? Results.StatusCode(StatusCodes.Status403Forbidden) : Results.Ok(await repository.GetApplicableGeoFenceRuleAsync(clientId, employeeId, onDate)))
.WithName("GetApplicableGeoFenceRule")
.WithOpenApi();

app.MapPost("/api/leave-attendance/geo-fences", async (LeaveAttendanceRepository repository, SaveGeoFenceRuleRequest request, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, request.ClientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (rule, error) = await repository.SaveGeoFenceRuleAsync(request);
    return rule is null ? Results.BadRequest(new { error }) : Results.Ok(rule);
})
.WithName("SaveGeoFenceRule")
.WithOpenApi();

app.MapDelete("/api/leave-attendance/geo-fences/{id:int}", async (LeaveAttendanceRepository repository, int id, int clientId, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, clientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    return clientId > 0 && await repository.DeleteGeoFenceRuleAsync(id, clientId) ? Results.NoContent() : Results.NotFound();
})
.WithName("DeleteGeoFenceRule")
.WithOpenApi();

app.MapGet("/api/leave-attendance/groups", async (LeaveAttendanceRepository repository, int? clientId, HttpContext context) =>
    !(HasAttendanceManagement(context) || WorkspacePermissions.CanReadPayrollAttendance(CurrentUser(context))) || !CanAccessClient(context, Math.Max(0, clientId.GetValueOrDefault()))
        ? Results.StatusCode(StatusCodes.Status403Forbidden)
        : Results.Ok(await repository.GetAttendanceGroupsAsync(Math.Max(0, clientId.GetValueOrDefault()))))
.WithName("GetAttendanceGroups")
.WithOpenApi();

app.MapPost("/api/leave-attendance/groups", async (LeaveAttendanceRepository repository, SaveAttendanceGroupRequest request, HttpContext context) =>
{
    if ((!HasPermission(context, "settings.manage") && !HasPermission(context, "attendance.manage")) || !CanAccessClient(context, request.ClientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (group, error) = await repository.SaveAttendanceGroupAsync(request);
    return group is null ? Results.BadRequest(new { error }) : Results.Ok(group);
})
.WithName("SaveAttendanceGroup")
.WithOpenApi();

app.MapPost("/api/leave-attendance/groups/batch", async (LeaveAttendanceRepository repository, SaveAttendanceGroupBatchRequest request, HttpContext context) =>
{
    if ((!HasPermission(context, "settings.manage") && !HasPermission(context, "attendance.manage")) || !CanAccessClient(context, request.ClientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (groups, error) = await repository.SaveAttendanceGroupBatchAsync(request);
    return error is not null ? Results.BadRequest(new { error }) : Results.Ok(groups);
})
.WithName("SaveAttendanceGroupBatch")
.WithOpenApi();

app.MapDelete("/api/leave-attendance/groups/{id:int}", async (LeaveAttendanceRepository repository, int id, int clientId, HttpContext context) =>
{
    if ((!HasPermission(context, "settings.manage") && !HasPermission(context, "attendance.manage")) || !CanAccessClient(context, clientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    return clientId > 0 && await repository.DeleteAttendanceGroupAsync(id, clientId) ? Results.NoContent() : Results.NotFound();
})
.WithName("DeleteAttendanceGroup")
.WithOpenApi();

app.MapGet("/api/leave-attendance/attendance/monthly", async (LeaveAttendanceRepository repository, int clientId, string month, int? workLocationId, bool? includeBeforeJoiningDate, HttpContext context) =>
    clientId <= 0 ? Results.BadRequest(new { error = "Select a client." }) : !(HasAttendanceManagement(context) || WorkspacePermissions.CanReadPayrollAttendance(CurrentUser(context))) || !CanAccessClient(context, clientId)
        || includeBeforeJoiningDate == true && !HasAttendanceManagement(context) ? Results.StatusCode(StatusCodes.Status403Forbidden)
        : Results.Ok(await repository.GetMonthlyAttendanceAsync(clientId, month, workLocationId, includeBeforeJoiningDate: includeBeforeJoiningDate == true)))
.WithName("GetMonthlyAttendance")
.WithOpenApi();

app.MapGet("/api/leave-attendance/attendance/context", async (LeaveAttendanceRepository repository, int clientId, string month, int? workLocationId, HttpContext context) =>
    clientId <= 0 ? Results.BadRequest(new { error = "Select a client." }) : !HasAttendanceManagement(context) || !CanAccessClient(context, clientId) ? Results.StatusCode(StatusCodes.Status403Forbidden) : Results.Ok(await repository.GetAttendanceReviewContextAsync(clientId, month, workLocationId)))
.WithName("GetAttendanceReviewContext")
.WithOpenApi();

app.MapPost("/api/leave-attendance/attendance/monthly", async (LeaveAttendanceRepository repository, SaveMonthlyAttendanceRequest request, HttpContext context) =>
{
    if (!HasAttendanceManagement(context) || !CanAccessClient(context, request.ClientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (rows, error) = await repository.SaveMonthlyAttendanceAsync(request, CurrentUser(context).Id);
    return rows is null ? Results.BadRequest(new { error }) : Results.Ok(rows);
})
.WithName("SaveMonthlyAttendance")
.WithOpenApi();

app.MapGet("/api/leave-attendance/attendance/payroll-locations", async (LeaveAttendanceRepository repository,
    int clientId, string month, string? policyBatchId, string groupIds, HttpContext context) =>
{
    if (!(HasAttendanceManagement(context) || WorkspacePermissions.CanReadPayrollAttendance(CurrentUser(context))) || !CanAccessClient(context, clientId))
        return Results.StatusCode(403);
    try
    {
        var ids = groupIds.Split(',', StringSplitOptions.RemoveEmptyEntries).Select(value => int.TryParse(value, out var id) ? id : 0).ToList();
        return Results.Ok(await repository.GetPayrollLocationAttendanceAsync(clientId, month, policyBatchId ?? "", ids));
    }
    catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
}).WithName("GetPayrollLocationAttendance").WithOpenApi();

app.MapPost("/api/leave-attendance/attendance/payroll-locations", async (LeaveAttendanceRepository repository,
    PayrollLocationAttendanceRequest request, HttpContext context) =>
{
    if (!HasAttendanceManagement(context) || !CanAccessClient(context, request.ClientId)) return Results.StatusCode(403);
    try { return Results.Ok(await repository.SavePayrollLocationAttendanceAsync(request, CurrentUser(context).Email)); }
    catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
}).WithName("SavePayrollLocationAttendance").WithOpenApi();

app.MapGet("/api/leave-attendance/attendance/daily", async (LeaveAttendanceRepository repository, int clientId, int employeeId, string month, HttpContext context) =>
    clientId <= 0 || employeeId <= 0 ? Results.BadRequest(new { error = "Select a client and employee." }) : !HasAttendanceManagement(context) || !CanAccessClient(context, clientId) ? Results.StatusCode(StatusCodes.Status403Forbidden) : Results.Ok(await repository.GetDailyAttendanceAsync(clientId, employeeId, month)))
.WithName("GetDailyAttendance")
.WithOpenApi();

app.MapGet("/api/leave-attendance/attendance/daily-grid", async (LeaveAttendanceRepository repository, int clientId, string month, int? workLocationId, HttpContext context) =>
    clientId <= 0 ? Results.BadRequest(new { error = "Select a client." }) : !HasAttendanceManagement(context) || !CanAccessClient(context, clientId) ? Results.StatusCode(StatusCodes.Status403Forbidden) : Results.Ok(await repository.GetDailyAttendanceMonthAsync(clientId, month, workLocationId)))
.WithName("GetDailyAttendanceGrid")
.WithOpenApi();

app.MapPost("/api/leave-attendance/attendance/daily", async (LeaveAttendanceRepository repository, SaveDailyAttendanceRequest request, HttpContext context) =>
{
    if (!HasAttendanceManagement(context) || !CanAccessClient(context, request.ClientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (rows, error) = await repository.SaveDailyAttendanceAsync(request);
    return rows is null ? Results.BadRequest(new { error }) : Results.Ok(rows);
})
.WithName("SaveDailyAttendance")
.WithOpenApi();

app.MapPost("/api/leave-attendance/attendance/daily/batch", async (LeaveAttendanceRepository repository, SaveDailyAttendanceBatchRequest request, HttpContext context) =>
{
    if (!HasAttendanceManagement(context) || !CanAccessClient(context, request.ClientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (rows, error) = await repository.SaveDailyAttendanceBatchAsync(request);
    return rows is null ? Results.BadRequest(new { error }) : Results.Ok(rows);
})
.WithName("SaveDailyAttendanceBatch")
.WithOpenApi();

app.MapPost("/api/leave-attendance/attendance/daily/batch-jobs", async (LeaveAttendanceRepository repository, SaveDailyAttendanceBatchRequest request, HttpContext context) =>
{
    if (!HasAttendanceManagement(context))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var user = CurrentUser(context);
    if (!CanAccessClient(context, request.ClientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (job, error) = await repository.StartDailyAttendanceBatchJobAsync(request, user.Email);
    return job is null
        ? Results.BadRequest(new { error })
        : Results.Accepted($"/api/leave-attendance/attendance/daily/batch-jobs/{job.JobId}", job);
})
.WithName("StartDailyAttendanceBatchJob")
.WithOpenApi();

app.MapGet("/api/leave-attendance/attendance/daily/batch-jobs/{jobId:guid}", async (LeaveAttendanceRepository repository, Guid jobId, HttpContext context) =>
{
    if (!HasAttendanceManagement(context))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var job = await repository.GetDailyAttendanceBatchJobAsync(jobId);
    if (job is null)
        return Results.NotFound(new { error = "Attendance batch job not found." });
    var user = CurrentUser(context);
    return user.ClientId.HasValue && user.ClientId.Value != job.ClientId
        ? Results.StatusCode(StatusCodes.Status403Forbidden)
        : Results.Ok(job);
})
.WithName("GetDailyAttendanceBatchJob")
.WithOpenApi();

app.MapGet("/api/leave-attendance/leave-types", async (LeaveAttendanceRepository repository, int clientId, HttpContext context) =>
    clientId <= 0 ? Results.BadRequest(new { error = "Select a client." }) : !HasAttendanceManagement(context) || !CanAccessClient(context, clientId) ? Results.StatusCode(StatusCodes.Status403Forbidden) : Results.Ok(await repository.GetLeaveTypesAsync(clientId)))
.WithName("GetLeaveTypes")
.WithOpenApi();

app.MapPost("/api/leave-attendance/leave-types", async (LeaveAttendanceRepository repository, SaveLeaveTypeRequest request, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, request.ClientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (leaveType, error) = await repository.SaveLeaveTypeAsync(request);
    return leaveType is null ? Results.BadRequest(new { error }) : Results.Ok(leaveType);
})
.WithName("SaveLeaveType")
.WithOpenApi();

app.MapPost("/api/leave-attendance/leave-types/{id:int}/status", async (LeaveAttendanceRepository repository, int id, int clientId, bool isActive, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, clientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var leaveType = clientId <= 0 ? null : await repository.SetLeaveTypeActiveAsync(id, clientId, isActive);
    return leaveType is null ? Results.NotFound() : Results.Ok(leaveType);
})
.WithName("UpdateLeaveTypeStatus")
.WithOpenApi();

app.MapDelete("/api/leave-attendance/leave-types/{id:int}", async (LeaveAttendanceRepository repository, int id, int clientId, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, clientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    return clientId > 0 && await repository.DeleteLeaveTypeAsync(id, clientId) ? Results.NoContent() : Results.NotFound();
})
.WithName("DeleteLeaveType")
.WithOpenApi();

app.MapGet("/api/leave-attendance/leave-types/import-template", async (LeaveAttendanceRepository repository, int clientId, HttpContext context) =>
    clientId <= 0
        ? Results.BadRequest(new { error = "Select a client." })
        : !HasClientSettingsManagement(context, clientId) ? Results.StatusCode(StatusCodes.Status403Forbidden)
        : Results.File(await repository.BuildLeaveTypeImportTemplateAsync(clientId), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "leave-type-import-template.xlsx"))
.WithName("DownloadLeaveTypeImportTemplate")
.WithOpenApi();

app.MapPost("/api/leave-attendance/leave-types/import-jobs", async (LeaveAttendanceRepository repository, [FromForm] ClientFileUploadRequest request, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, request.ClientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (request.ClientId <= 0) return Results.BadRequest(new { error = "Select a client." });
    if (request.File is null || request.File.Length == 0) return Results.BadRequest(new { error = "Select a leave type import file." });
    return Results.Accepted("/api/leave-attendance/leave-types/import-jobs", await repository.StartLeaveTypeImportJobAsync(request.ClientId, request.File));
})
.DisableAntiforgery()
.WithName("StartLeaveTypeImportJob")
.WithOpenApi();

app.MapGet("/api/leave-attendance/leave-types/import-jobs/{jobId:guid}", (LeaveAttendanceRepository repository, Guid jobId) =>
    repository.GetLeaveTypeImportJob(jobId) is { } job ? Results.Ok(job) : Results.NotFound(new { error = "Import job not found." }))
.WithName("GetLeaveTypeImportJob")
.WithOpenApi();

app.MapGet("/api/leave-attendance/holidays", async (LeaveAttendanceRepository repository, int clientId, int? year, int? workLocationId, HttpContext context) =>
    clientId <= 0 ? Results.BadRequest(new { error = "Select a client." }) : !HasClientSettingsManagement(context, clientId) ? Results.StatusCode(StatusCodes.Status403Forbidden) : Results.Ok(await repository.GetHolidaysAsync(clientId, year, workLocationId)))
.WithName("GetHolidays")
.WithOpenApi();

app.MapPost("/api/leave-attendance/holidays", async (LeaveAttendanceRepository repository, SaveHolidayRequest request, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, request.ClientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (holiday, error) = await repository.SaveHolidayAsync(request);
    return holiday is null ? Results.BadRequest(new { error }) : Results.Ok(holiday);
})
.WithName("SaveHoliday")
.WithOpenApi();

app.MapDelete("/api/leave-attendance/holidays/{id:int}", async (LeaveAttendanceRepository repository, int id, int clientId, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, clientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    return clientId > 0 && await repository.DeleteHolidayAsync(id, clientId) ? Results.NoContent() : Results.NotFound();
})
.WithName("DeleteHoliday")
.WithOpenApi();

app.MapGet("/api/leave-attendance/holidays/import-template", async (LeaveAttendanceRepository repository, int clientId, HttpContext context) =>
    clientId <= 0
        ? Results.BadRequest(new { error = "Select a client." })
        : !HasClientSettingsManagement(context, clientId) ? Results.StatusCode(StatusCodes.Status403Forbidden)
        : Results.File(await repository.BuildHolidayImportTemplateAsync(clientId), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "holiday-import-template.xlsx"))
.WithName("DownloadHolidayImportTemplate")
.WithOpenApi();

app.MapPost("/api/leave-attendance/holidays/import-jobs", async (LeaveAttendanceRepository repository, [FromForm] ClientFileUploadRequest request, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, request.ClientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (request.ClientId <= 0) return Results.BadRequest(new { error = "Select a client." });
    if (request.File is null || request.File.Length == 0) return Results.BadRequest(new { error = "Select a holiday import file." });
    return Results.Accepted("/api/leave-attendance/holidays/import-jobs", await repository.StartHolidayImportJobAsync(request.ClientId, request.File));
})
.DisableAntiforgery()
.WithName("StartHolidayImportJob")
.WithOpenApi();

app.MapGet("/api/leave-attendance/holidays/import-jobs/{jobId:guid}", (LeaveAttendanceRepository repository, Guid jobId) =>
    repository.GetHolidayImportJob(jobId) is { } job ? Results.Ok(job) : Results.NotFound(new { error = "Import job not found." }))
.WithName("GetHolidayImportJob")
.WithOpenApi();

app.MapGet("/api/leave-attendance/import-balances/sample", async (LeaveBalanceImportRepository repository, int clientId, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, clientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (clientId <= 0)
        return Results.BadRequest(new { error = "Select a client." });
    var csv = await repository.GetSampleCsvAsync(clientId);
    return Results.File(System.Text.Encoding.UTF8.GetBytes(csv), "text/csv", "leave-balance-import-sample.csv");
})
.WithName("DownloadLeaveBalanceImportSample")
.WithOpenApi();

app.MapPost("/api/leave-attendance/import-balances/preview", async (LeaveBalanceImportRepository repository, [FromForm] LeaveBalancePreviewUploadRequest request, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, request.ClientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (request.ClientId <= 0)
        return Results.BadRequest(new { error = "Select a client." });
    if (request.File is null || request.File.Length == 0)
        return Results.BadRequest(new { error = "Select a CSV, XLS or XLSX file." });
    var preview = await repository.PreviewAsync(request.ClientId, request.File, request.Encoding, request.MappingJson);
    return Results.Ok(preview);
})
.DisableAntiforgery()
.WithName("PreviewLeaveBalanceImport")
.ExcludeFromDescription();

app.MapPost("/api/leave-attendance/import-balances/finalize", async (LeaveBalanceImportRepository repository, FinalizeLeaveBalanceImportRequest request, HttpContext context) =>
{
    if (!HasClientSettingsManagement(context, request.ClientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (request.ClientId <= 0)
        return Results.BadRequest(new { error = "Select a client." });
    var result = await repository.ImportAsync(request, CurrentUser(context).Email);
    return Results.Ok(result);
})
.WithName("FinalizeLeaveBalanceImport")
.WithOpenApi();

app.MapGet("/api/clients", async (OrganizationRepository repository, bool? lookup, HttpContext context) =>
{
    var user = CurrentUser(context);
    var clients = await repository.GetClientsAsync(user.ClientId, lookup == true);
    return Results.Ok(SelectedClientAccess.IsSelected(user) ? clients.Where(c => user.AssignedClientIds.Contains(c.Id)) : clients);
})
.WithName("GetClients")
.WithOpenApi();

app.MapPost("/api/clients", async (OrganizationRepository repository, Client client, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (string.IsNullOrWhiteSpace(client.Name))
        return Results.BadRequest(new { error = "Client name is required." });
    try { client.Subdomain = TenantSubdomain.Normalize(client.Subdomain); }
    catch (ArgumentException exception) { return Results.BadRequest(new { error = exception.Message }); }
    if (!string.IsNullOrWhiteSpace(client.LogoDataUrl))
    {
        if (client.LogoDataUrl.Length > 1_500_000)
            return Results.BadRequest(new { error = "Client logo must be a PNG, JPG or WebP image up to 1 MB." });
        var separator = client.LogoDataUrl.IndexOf(',');
        var allowedImage = client.LogoDataUrl.StartsWith("data:image/png;base64,", StringComparison.OrdinalIgnoreCase)
            || client.LogoDataUrl.StartsWith("data:image/jpeg;base64,", StringComparison.OrdinalIgnoreCase)
            || client.LogoDataUrl.StartsWith("data:image/webp;base64,", StringComparison.OrdinalIgnoreCase);
        try
        {
            if (!allowedImage || separator < 0 || Convert.FromBase64String(client.LogoDataUrl[(separator + 1)..]).Length > 1024 * 1024)
                return Results.BadRequest(new { error = "Client logo must be a PNG, JPG or WebP image up to 1 MB." });
        }
        catch (FormatException)
        {
            return Results.BadRequest(new { error = "Client logo is not a valid image." });
        }
    }
    client.Name = client.Name.Trim();
    try
    {
        var id = await repository.SaveClientAsync(client);
        return Results.Ok(new { id });
    }
    catch (MySqlException exception) when (exception.Number == 1062)
    {
        return Results.Conflict(new { error = "That portal subdomain is already assigned to another client." });
    }
})
.WithName("SaveClient")
.WithOpenApi();

app.MapGet("/api/clients/import-template", async (OrganizationRepository repository) =>
    Results.File(await repository.BuildClientImportTemplateAsync(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "client-import-template.xlsx"))
.WithName("DownloadClientImportTemplate")
.WithOpenApi();

app.MapPost("/api/clients/import-jobs", async (OrganizationRepository repository, [FromForm] IFormFile file, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (file is null || file.Length == 0) return Results.BadRequest(new { error = "Select a client import file." });
    return Results.Accepted("/api/clients/import-jobs", await repository.StartClientImportJobAsync(file));
})
.DisableAntiforgery()
.WithName("StartClientImportJob")
.WithOpenApi();

app.MapGet("/api/clients/import-jobs/{jobId:guid}", (OrganizationRepository repository, Guid jobId) =>
    repository.GetClientImportJob(jobId) is { } job ? Results.Ok(job) : Results.NotFound(new { error = "Import job not found." }))
.WithName("GetClientImportJob")
.WithOpenApi();

app.MapGet("/api/work-locations", async (OrganizationRepository repository, HttpContext context) =>
{
    try { return Results.Ok(await repository.GetWorkLocationsAsync(CurrentUser(context).ClientId, clientId => CanAccessClient(context, clientId))); }
    catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
})
.WithName("GetWorkLocations")
.WithOpenApi();

app.MapPost("/api/work-locations", async (OrganizationRepository repository, WorkLocation location, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage") && !HasPermission(context, "client.settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (!CanAccessClient(context, location.ClientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (location.SalaryCityCategory is not null && !LocationSalaryRules.CanManage(CurrentUser(context), location.ClientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (string.IsNullOrWhiteSpace(location.Name))
        return Results.BadRequest(new { error = "Work location name is required." });
    if (location.ClientId <= 0)
        return Results.BadRequest(new { error = "Client is required for work location." });
    if (!string.IsNullOrWhiteSpace(location.PostalCode) && !System.Text.RegularExpressions.Regex.IsMatch(location.PostalCode, @"^[1-9][0-9]{5}$"))
        return Results.BadRequest(new { error = "Enter a valid 6-digit PIN code." });
    try
    {
        var id = await repository.SaveWorkLocationAsync(location, CurrentUser(context).Id);
        return Results.Ok(new { id });
    }
    catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
})
.WithName("SaveWorkLocation")
.WithOpenApi();

app.MapGet("/api/work-locations/import-template", async (OrganizationRepository repository) =>
    Results.File(await repository.BuildWorkLocationImportTemplateAsync(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "work-location-import-template.xlsx"))
.WithName("DownloadWorkLocationImportTemplate")
.WithOpenApi();

app.MapPost("/api/work-locations/import-jobs", async (OrganizationRepository repository, [FromForm] IFormFile file, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (file is null || file.Length == 0) return Results.BadRequest(new { error = "Select a work-location import file." });
    return Results.Accepted("/api/work-locations/import-jobs", await repository.StartWorkLocationImportJobAsync(file));
})
.DisableAntiforgery()
.WithName("StartWorkLocationImportJob")
.WithOpenApi();

app.MapGet("/api/work-locations/import-jobs/{jobId:guid}", (OrganizationRepository repository, Guid jobId) =>
    repository.GetWorkLocationImportJob(jobId) is { } job ? Results.Ok(job) : Results.NotFound(new { error = "Import job not found." }))
.WithName("GetWorkLocationImportJob")
.WithOpenApi();

app.MapGet("/api/dropdowns", async (OrganizationRepository repository, HttpContext context) =>
    Results.Ok(CurrentUser(context).ClientId is int clientId
        ? await repository.GetDropdownMastersForClientAsync(clientId)
        : await repository.GetDropdownMastersAsync()))
.WithName("GetDropdownMasters")
.WithOpenApi();

app.MapPost("/api/dropdowns", async (OrganizationRepository repository, DropdownMaster item, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(403);
    if (string.IsNullOrWhiteSpace(item.Type) || string.IsNullOrWhiteSpace(item.Value))
        return Results.BadRequest(new { error = "Dropdown type and value are required." });
    item.Type = item.Type.Trim();
    item.Value = item.Value.Trim();
    var id = await repository.SaveDropdownMasterAsync(item);
    return Results.Ok(new { id });
})
.WithName("SaveDropdownMaster")
.WithOpenApi();

app.MapGet("/api/dropdowns/import-template", async (OrganizationRepository repository) =>
    Results.File(await repository.BuildDropdownImportTemplateAsync(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "dropdown-master-import-template.xlsx"))
.WithName("DownloadDropdownImportTemplate")
.WithOpenApi();

app.MapPost("/api/dropdowns/import-jobs", async (OrganizationRepository repository, [FromForm] IFormFile file, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (file is null || file.Length == 0) return Results.BadRequest(new { error = "Select a dropdown import file." });
    return Results.Accepted("/api/dropdowns/import-jobs", await repository.StartDropdownImportJobAsync(file));
})
.DisableAntiforgery()
.WithName("StartDropdownImportJob")
.WithOpenApi();

app.MapGet("/api/dropdowns/import-jobs/{jobId:guid}", (OrganizationRepository repository, Guid jobId) =>
    repository.GetDropdownImportJob(jobId) is { } job ? Results.Ok(job) : Results.NotFound(new { error = "Import job not found." }))
.WithName("GetDropdownImportJob")
.WithOpenApi();

app.MapGet("/api/salary-components/import-template", async (OrganizationRepository repository) =>
    Results.File(await repository.BuildSalaryComponentImportTemplateAsync(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "salary-component-import-template.xlsx"))
.WithName("DownloadSalaryComponentImportTemplate")
.WithOpenApi();

app.MapPost("/api/salary-components/import-jobs", async (OrganizationRepository repository, [FromForm] IFormFile file, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (file is null || file.Length == 0) return Results.BadRequest(new { error = "Select a salary component import file." });
    return Results.Accepted("/api/salary-components/import-jobs", await repository.StartSalaryComponentImportJobAsync(file));
})
.DisableAntiforgery()
.WithName("StartSalaryComponentImportJob")
.WithOpenApi();

app.MapGet("/api/salary-components/import-jobs/{jobId:guid}", (OrganizationRepository repository, Guid jobId) =>
    repository.GetSalaryComponentImportJob(jobId) is { } job ? Results.Ok(job) : Results.NotFound(new { error = "Import job not found." }))
.WithName("GetSalaryComponentImportJob")
.WithOpenApi();

app.MapGet("/api/salary-templates/import-template", async (OrganizationRepository repository) =>
    Results.File(await repository.BuildSalaryTemplateImportTemplateAsync(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "salary-template-import-template.xlsx"))
.WithName("DownloadSalaryTemplateImportTemplate")
.WithOpenApi();

app.MapPost("/api/salary-templates/import-jobs", async (OrganizationRepository repository, [FromForm] IFormFile file, HttpContext context) =>
{
    if (!HasPermission(context, "settings.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (file is null || file.Length == 0) return Results.BadRequest(new { error = "Select a salary template import file." });
    return Results.Accepted("/api/salary-templates/import-jobs", await repository.StartSalaryTemplateImportJobAsync(file));
})
.DisableAntiforgery()
.WithName("StartSalaryTemplateImportJob")
.WithOpenApi();

app.MapGet("/api/salary-templates/import-jobs/{jobId:guid}", (OrganizationRepository repository, Guid jobId) =>
    repository.GetSalaryTemplateImportJob(jobId) is { } job ? Results.Ok(job) : Results.NotFound(new { error = "Import job not found." }))
.WithName("GetSalaryTemplateImportJob")
.WithOpenApi();

app.MapGet("/api/payroll/employee-options", async (EmployeeRepository repository, HttpContext context) =>
    WorkspacePermissions.CanReadPayrollContext(CurrentUser(context))
        ? Results.Ok(await repository.GetPayrollOptionsAsync(CurrentUser(context).ClientId))
        : Results.StatusCode(StatusCodes.Status403Forbidden))
.WithName("GetPayrollEmployeeOptions")
.WithOpenApi();

app.MapGet("/api/employees/clients", async (EmployeeRepository repository, HttpContext context) =>
    HasPermission(context, "employees.view") || HasPermission(context, "employees.manage") || HasClientUserManagement(context)
        ? Results.Ok(await repository.GetDirectoryClientsAsync(CurrentUser(context).ClientId))
        : Results.StatusCode(StatusCodes.Status403Forbidden))
.WithName("GetEmployeeDirectoryClients")
.WithOpenApi();

app.MapGet("/api/employees", async (EmployeeRepository repository, HttpContext context, bool? lookup) =>
    HasPermission(context, "employees.view") || HasPermission(context, "employees.manage") || HasClientUserManagement(context)
        ? lookup == true ? Results.Ok(await repository.GetSettingsReferencesAsync(CurrentUser(context).ClientId))
            : Results.Ok(await repository.GetAsync(CurrentUser(context).ClientId))
        : Results.StatusCode(StatusCodes.Status403Forbidden))
.WithName("GetEmployees")
.WithOpenApi();

app.MapGet("/api/employees/manager-users", async (EmployeeRepository repository, HttpContext context) =>
    HasPermission(context, "employees.view") || HasPermission(context, "employees.manage") || RecruitmentPermissions.Has(CurrentUser(context), "recruitment.interview.schedule")
        ? Results.Ok(await repository.GetManagerUsersAsync(CurrentUser(context).ClientId))
        : Results.StatusCode(StatusCodes.Status403Forbidden))
.WithName("GetEmployeeManagerUsers")
.WithOpenApi();

app.MapPost("/api/employees", async (EmployeeRepository repository, Employee employee, HttpContext context, string? infotypeCode, string? changeReason, bool? employeeCodeOnly, string? expectedEmployeeCode) =>
{
    if (!HasPermission(context, "employees.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (!CanAccessClient(context, employee.ClientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (employeeCodeOnly == true)
    {
        if (infotypeCode != "0001") return Results.BadRequest(new { error = "Edit the employee code under Organizational Assignment (0001)." });
        try
        {
            return Results.Ok(await repository.SaveEmployeeCodeAsync(employee.Id, employee.ClientId, expectedEmployeeCode,
                employee.EmployeeCode, CurrentUser(context).Email, changeReason));
        }
        catch (KeyNotFoundException error) { return Results.NotFound(new { error = error.Message }); }
        catch (System.Data.DBConcurrencyException error) { return Results.Conflict(new { error = error.Message }); }
        catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
    }
    if (employee.ClientId == 0 || string.IsNullOrWhiteSpace(employee.EmployeeCode) || string.IsNullOrWhiteSpace(employee.FirstName))
        return Results.BadRequest(new { error = "Client, employee code and first name are required." });
    employee.SalaryJson = string.IsNullOrWhiteSpace(employee.SalaryJson) ? "{}" : employee.SalaryJson;
    employee.PersonalJson = string.IsNullOrWhiteSpace(employee.PersonalJson) ? "{}" : employee.PersonalJson;
    employee.PaymentJson = string.IsNullOrWhiteSpace(employee.PaymentJson) ? "{}" : employee.PaymentJson;
    try
    {
        return Results.Ok(await repository.SaveAsync(employee, CurrentUser(context).Email, infotypeCode, changeReason));
    }
    catch (InvalidOperationException exception) { return Results.BadRequest(new { error = exception.Message }); }
})
.WithName("SaveEmployee")
.WithOpenApi();

app.MapGet("/api/employees/{id:int}/delete-preview", async (EmployeeRepository repository, int id, HttpContext context) =>
{
    var clientId = await repository.GetClientIdAsync(id);
    if (!HasPermission(context, "employees.manage") || !clientId.HasValue || !CanAccessClient(context, clientId.Value)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    return await repository.GetDeletePreviewAsync(id) is { } preview ? Results.Ok(preview) : Results.NotFound(new { error = "Employee not found." });
})
.WithName("GetEmployeeDeletePreview")
.WithOpenApi();

app.MapGet("/api/employees/{id:int}/infotypes", async (EmployeeRepository repository, int id, bool activeOnly, HttpContext context) =>
{
    var clientId = await repository.GetClientIdAsync(id);
    return !clientId.HasValue || !CanAccessClient(context, clientId.Value) ? Results.StatusCode(StatusCodes.Status403Forbidden) : Results.Ok(await repository.GetInfotypesAsync(id, activeOnly));
})
.WithName("GetEmployeeInfotypes")
.WithOpenApi();

app.MapGet("/api/employees/{id:int}/salary-setup-cleanup", async (EmployeeRepository repository, int id, int clientId, string payPeriod, HttpContext context) =>
{
    if (!HasPermission(context, "employees.manage") || !CanAccessClient(context, clientId)
        || await repository.GetClientIdAsync(id) != clientId) return Results.StatusCode(403);
    try { return Results.Ok(await repository.PreviewEmptySalaryCleanupAsync(id, clientId, payPeriod)); }
    catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
}).WithName("PreviewEmptySalarySetupCleanup");

app.MapPost("/api/employees/{id:int}/salary-setup-cleanup", async (EmployeeRepository repository, int id, EmptySalarySetupCleanupRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "employees.manage") || !CanAccessClient(context, request.ClientId)
        || await repository.GetClientIdAsync(id) != request.ClientId) return Results.StatusCode(403);
    try { return Results.Ok(await repository.ApplyEmptySalaryCleanupAsync(id, request, CurrentUser(context).Email)); }
    catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
}).WithName("ApplyEmptySalarySetupCleanup");

app.MapGet("/api/employees/{id:int}/audit", async (EmployeeRepository repository, int id, HttpContext context) =>
{
    var clientId = await repository.GetClientIdAsync(id);
    return !clientId.HasValue || !CanAccessClient(context, clientId.Value) ? Results.StatusCode(StatusCodes.Status403Forbidden) : Results.Ok(await repository.GetAuditTrailAsync(id));
})
.WithName("GetEmployeeAuditTrail")
.WithOpenApi();

app.MapGet("/api/employees/infotypes/active", async (EmployeeRepository repository, int clientId, HttpContext context) =>
    clientId <= 0 ? Results.BadRequest(new { error = "Select a client." }) : !CanAccessClient(context, clientId) ? Results.StatusCode(StatusCodes.Status403Forbidden) : Results.Ok(await repository.GetActiveInfotypesAsync(clientId)))
.WithName("GetActiveEmployeeInfotypes")
.WithOpenApi();

app.MapPost("/api/employees/actions", async (EmployeeRepository repository, EmployeeActionRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "employees.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var clientId = await repository.GetClientIdAsync(request.EmployeeId);
    if (!clientId.HasValue || !CanAccessClient(context, clientId.Value)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (employee, error) = await repository.ProcessActionAsync(request, CurrentUser(context).Email);
    return employee is null ? Results.BadRequest(new { error }) : Results.Ok(employee);
})
.WithName("ProcessEmployeeAction")
.WithOpenApi();

app.MapEmployeeRosterReconciliation();

app.MapPost("/api/employees/resignation-defaults", async (EmployeeRepository repository, EmployeeResignationDefaultsRequest request, HttpContext context) =>
{
    context.Response.Headers.CacheControl = "no-store";
    if (!HasPermission(context, "employees.manage") || !CanAccessClient(context, request.ClientId)) return Results.StatusCode(403);
    try { return Results.Ok(await repository.ResignationDefaultsAsync(request)); }
    catch (InvalidOperationException issue) { return Results.BadRequest(new { error = issue.Message }); }
    catch (MySqlConnector.MySqlException) { return Results.Json(new { error = "Last payroll dates could not be loaded. Retry or enter reviewed dates manually." },statusCode:503); }
}).WithName("EmployeeResignationDefaults");

app.MapPost("/api/employees/mark-resigned", async (EmployeeRepository repository, BulkEmployeeResignationRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "employees.manage") || !CanAccessClient(context, request.ClientId)) return Results.StatusCode(403);
    try { return Results.Ok(await repository.MarkResignedAsync(request, CurrentUser(context).Email)); }
    catch (InvalidOperationException issue) { return Results.BadRequest(new { error = issue.Message }); }
}).WithName("BulkMarkEmployeesResigned");

app.MapDelete("/api/employees/{id:int}", async (EmployeeRepository repository, int id, HttpContext context) =>
{
    if (!HasPermission(context, "employees.manage")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var clientId = await repository.GetClientIdAsync(id);
    if (!clientId.HasValue || !CanAccessClient(context, clientId.Value)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var (ok, error) = await repository.DeleteAsync(id);
    return ok ? Results.NoContent() : Results.BadRequest(new { error });
})
.WithName("DeleteEmployee")
.WithOpenApi();

app.MapGet("/api/employees/{id:int}/dynamic-fields", async (EmployeeAttributeRepository repository, int id, int clientId, string? infotypeCode, DateTime? asOfUtc, HttpContext context) =>
{
    var (item, error) = await repository.GetEmployeeFieldsAsync(id, clientId, infotypeCode, CurrentUser(context), asOfUtc);
    return item is null ? Results.BadRequest(new { error }) : Results.Ok(item);
})
.WithName("GetEmployeeDynamicFields")
.WithOpenApi();

app.MapPost("/api/employees/{id:int}/dynamic-fields", async (EmployeeAttributeRepository repository, int id, SaveEmployeeAttributeValuesRequest request, HttpContext context) =>
{
    var (item, error) = await repository.SaveEffectiveRevisionAsync(id, request, CurrentUser(context));
    return item is null ? Results.BadRequest(new { error }) : Results.Ok(item);
})
.WithName("SaveEmployeeDynamicFields")
.WithOpenApi();

app.MapGet("/api/employees/{id:int}/dynamic-fields/{fieldId:long}/lookup", async (EmployeeAttributeRepository repository, int id, long fieldId, int clientId, string? search, HttpContext context) =>
{
    var (items, error) = await repository.ResolveLookupAsync(id, clientId, fieldId, search ?? "", CurrentUser(context));
    return string.IsNullOrWhiteSpace(error) ? Results.Ok(items) : Results.BadRequest(new { error });
})
.WithName("ResolveEmployeeDynamicFieldLookup")
.WithOpenApi();

app.MapGet("/api/employee-form-bindings", async (EmployeeAttributeRepository repository, int? clientId, HttpContext context) =>
    Results.Ok(await repository.ListBindingsAsync(clientId, CurrentUser(context))))
.WithName("GetEmployeeFormBindings")
.WithOpenApi();

app.MapPost("/api/employee-form-bindings", async (EmployeeAttributeRepository repository, SaveEmployeeFormBinding request, HttpContext context) =>
{
    var (item, error) = await repository.SaveBindingAsync(request, CurrentUser(context));
    return item is null ? Results.BadRequest(new { error }) : Results.Ok(item);
})
.WithName("SaveEmployeeFormBinding")
.WithOpenApi();

app.MapGet("/api/employees/import-template", async (OrganizationRepository organizationRepository, AuthRepository authRepository, EmployeeRepository repository, int clientId, HttpContext context) =>
{
    if (!HasPermission(context, "employees.manage") || !CanAccessClient(context, clientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (clientId <= 0) return Results.BadRequest(new { error = "Select a client." });
    await organizationRepository.InitializeAsync();
    await authRepository.InitializeAsync();
    await repository.InitializeAsync();
    return Results.File(await repository.BuildImportTemplateAsync(clientId), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "employee-import-template.xlsx");
})
.WithName("DownloadEmployeeImportTemplate")
.WithOpenApi();

app.MapPost("/api/employees/suggest-mapping", async (EmployeeRepository repository, EmployeeBulkMappingSuggestionService service,
    int clientId, EmployeeBulkMappingRequest request, HttpContext context) =>
{
    if (clientId <= 0) return Results.BadRequest(new { error = "Select a client before suggesting mappings." });
    if (!EmployeeBulkMappingSuggestionService.CanSuggest(CurrentUser(context), clientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (request.ClientId.HasValue && request.ClientId != clientId) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (context.Request.ContentLength > 256 * 1024) return Results.BadRequest(new { error = "Mapping metadata exceeds 256 KiB." });
    try
    {
        EmployeeBulkMappingSuggestionService.ValidateRequest(request);
        var targets = await repository.EmployeeMappingTargetsAsync(clientId, request.SalaryTemplateId);
        return Results.Ok(await service.SuggestAsync(request, targets, context.RequestAborted));
    }
    catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
}).WithName("SuggestEmployeeBulkMapping").WithOpenApi();

app.MapPost("/api/employees/import-preflight", async (EmployeeRepository repository, [FromForm] EmployeeFileUploadRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "employees.manage") || !CanAccessClient(context, request.ClientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (!request.TryAuthorizeForce(CurrentUser(context), out var forceSalaryActor)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (request.ClientId <= 0) return Results.BadRequest(new { error = "Select a client." });
    if (request.File is null || request.File.Length == 0) return Results.BadRequest(new { error = "Select an employee CSV or Excel file." });
    if (!request.TryAuthorizeTestCleanup(CurrentUser(context), out var cleanupActor)) return Results.StatusCode(403);
    var result = await repository.PreflightImportCsvAsync(request.ClientId, request.File, request.Mode, forceSalaryActor, cleanupActor);
    return result.CanImport ? Results.Ok(result) : Results.UnprocessableEntity(result);
})
.DisableAntiforgery()
.WithName("PreflightEmployeeImport")
.WithOpenApi();

app.MapPost("/api/employees/import", async (EmployeeRepository repository, [FromForm] EmployeeFileUploadRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "employees.manage") || !CanAccessClient(context, request.ClientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (!request.TryAuthorizeForce(CurrentUser(context), out var forceSalaryActor)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (request.ClientId <= 0) return Results.BadRequest(new { error = "Select a client." });
    if (request.File is null || request.File.Length == 0)
        return Results.BadRequest(new { error = "Select an employee CSV or Excel file." });
    if (!request.TryAuthorizeTestCleanup(CurrentUser(context), out var cleanupActor)) return Results.StatusCode(403);
    var result = await repository.ImportCsvAsync(request.ClientId, request.File, request.Mode, request.ReviewToken, request.DecisionsJson, forceSalaryActor, CurrentUser(context).Id, cleanupActor);
    return result.RequiresConfirmation
        ? Results.Conflict(result)
        : result.Errors.Count > 0 ? Results.BadRequest(result) : Results.Ok(result);
})
.DisableAntiforgery()
.WithName("ImportEmployees")
.WithOpenApi();

app.MapPost("/api/employees/import-jobs", async (EmployeeRepository repository, [FromForm] EmployeeFileUploadRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "employees.manage") || !CanAccessClient(context, request.ClientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (!request.TryAuthorizeForce(CurrentUser(context), out var forceSalaryActor)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (request.ClientId <= 0) return Results.BadRequest(new { error = "Select a client." });
    if (request.File is null || request.File.Length == 0)
        return Results.BadRequest(new { error = "Select an employee CSV or Excel file." });
    if (!request.TryAuthorizeTestCleanup(CurrentUser(context), out var cleanupActor)) return Results.StatusCode(403);
    var job = await repository.StartImportCsvJobAsync(request.ClientId, request.File, request.Mode, request.ReviewToken, request.DecisionsJson,
        forceSalaryActor, CurrentUser(context).Id, cleanupActor);
    return Results.Accepted($"/api/employees/import-jobs/{job.JobId}", job);
})
.DisableAntiforgery()
.WithName("StartEmployeeImportJob")
.WithOpenApi();

app.MapGet("/api/employees/payroll-inactivity", async (EmployeeRepository repository, HttpContext context,
    int? offset, int? limit, int? clientId, string? kind) =>
{
    context.Response.Headers.CacheControl = "no-store";
    var user = CurrentUser(context);
    if (!EmployeeRepository.CanSeeEmployeePayrollInactivity(user)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (EmployeeRepository.EmployeePayrollInactivityRequestError(offset ?? 0, limit ?? 50, kind) is { } error)
        return Results.BadRequest(new { error });
    if (clientId is <= 0) return Results.BadRequest(new { error = "Select a valid client." });
    if (clientId.HasValue && (!SelectedClientAccess.Allows(user, clientId.Value)
        || !SelectedClientAccess.IsSelected(user) && user.ClientId.HasValue && user.ClientId != clientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    return Results.Ok(await repository.EmployeePayrollInactivityAsync(user, offset ?? 0, limit ?? 50, clientId, kind, context.RequestAborted));
}).WithName("GetEmployeePayrollInactivity").WithOpenApi();

app.MapGet("/api/employees/email-reminders", async (EmployeeRepository repository, HttpContext context, int? offset, int? limit, int? clientId) =>
{
    var user = CurrentUser(context);
    if (!EmployeeRepository.CanSeeEmployeeEmailReminders(user)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (EmployeeRepository.EmployeeEmailReminderPagingError(offset ?? 0, limit ?? 100) is { } error)
        return Results.BadRequest(new { error });
    if (clientId is <= 0) return Results.BadRequest(new { error = "Select a valid client." });
    if (clientId.HasValue && (!SelectedClientAccess.Allows(user, clientId.Value)
        || user.ClientId.HasValue && user.ClientId != clientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    return Results.Ok(await repository.EmployeeEmailRemindersAsync(user, offset ?? 0, limit ?? 100, clientId));
}).WithName("GetEmployeeEmailReminders").WithOpenApi();

app.MapGet("/api/employees/import-jobs", async (EmployeeRepository repository, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!EmployeeRepository.CanSeeEmployeeImportJobs(user)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    return Results.Ok(new { items = await repository.OwnEmployeeImportJobsAsync(user) });
}).WithName("ListOwnEmployeeImportJobs").WithOpenApi();

app.MapGet("/api/employees/import-jobs/{jobId:guid}", async (EmployeeRepository repository, Guid jobId, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!EmployeeRepository.CanSeeEmployeeImportJobs(user)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var job = (await repository.OwnEmployeeImportJobsAsync(user, jobId)).SingleOrDefault();
    return job is null ? Results.NotFound(new { error = "Import job not found." }) : Results.Ok(job);
})
.WithName("GetEmployeeImportJob")
.WithOpenApi();

app.MapPost("/api/employees/import-jobs/{jobId:guid}/dismiss", async (EmployeeRepository repository, Guid jobId, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!EmployeeRepository.CanSeeEmployeeImportJobs(user)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    return await repository.DismissEmployeeImportJobAsync(user, jobId)
        ? Results.Ok(new { ok = true }) : Results.NotFound(new { error = "No finished employee job to dismiss." });
}).WithName("DismissEmployeeImportJob").WithOpenApi();

ExcelPayslipEndpoints.Map(app, CanViewPayslipRegister, CanSendPayslips, CanAccessClient, CurrentUser);
app.MapExcelPayrollSetup();

app.MapGet("/api/pay-runs", async (PayRunRepository repository, HttpContext context) =>
    WorkspacePermissions.CanReadPayrollContext(CurrentUser(context))
        ? Results.Ok(await repository.GetAllAsync(CurrentUser(context).ClientId))
        : Results.StatusCode(StatusCodes.Status403Forbidden))
.WithName("GetPayRuns")
.WithOpenApi();

app.MapGet("/api/pay-runs/{id:int}", async (PayRunRepository repository, int id, HttpContext context) =>
{
    if (!WorkspacePermissions.CanReadPayrollContext(CurrentUser(context))) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var payRun = await repository.GetAsync(id);
    return payRun is null ? Results.NotFound() : !CanAccessClient(context, payRun.ClientId) ? Results.StatusCode(StatusCodes.Status403Forbidden) : Results.Ok(payRun);
})
.WithName("GetPayRun")
.WithOpenApi();

app.MapGet("/api/pay-runs/{id:int}/payslips/{employeeId:int}", async (PayRunRepository repository, EssMssRepository payslips, int id, int employeeId, HttpContext context) =>
{
    if (!CanViewPayslipRegister(context)) return Results.StatusCode(403);
    var run = await repository.GetAsync(id);
    if (run is null) return Results.NotFound();
    if (!CanAccessClient(context, run.ClientId)) return Results.StatusCode(403);
    var document = await payslips.GetPayslipDocumentAsync(employeeId, run.ClientId, id);
    return document is null ? Results.NotFound() : Results.Ok(document);
}).WithName("GetRegisterPayslip").WithOpenApi();

app.MapGet("/api/pay-runs/{id:int}/location-payslips", async (PayRunRepository repository, EssMssRepository payslips,
    int id, int? workLocationId, HttpContext context) =>
{
    if (!CanViewPayslipRegister(context)) return Results.StatusCode(403);
    var run = await repository.GetAsync(id);
    if (run is null) return Results.NotFound();
    if (!CanAccessClient(context, run.ClientId)) return Results.StatusCode(403);
    try { return Results.Ok(await payslips.GetLocationPayslipDocumentsAsync(run.ClientId, id, workLocationId ?? 0)); }
    catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
}).WithName("GetLocationPayslips").WithOpenApi();

app.MapGet("/api/pay-runs/{id:int}/location-payslips/pdf", async (PayRunRepository repository, EssMssRepository payslips,
    ExcelPayslipPdfService pdf, int id, int? workLocationId, HttpContext context) =>
{
    if (!CanViewPayslipRegister(context)) return Results.StatusCode(403);
    var run = await repository.GetAsync(id);
    if (run is null) return Results.NotFound();
    if (!CanAccessClient(context, run.ClientId)) return Results.StatusCode(403);
    try
    {
        var documents = await payslips.GetLocationPayslipDocumentsAsync(run.ClientId, id, workLocationId ?? 0);
        if (documents.Count == 0) return Results.BadRequest(new { error = "No saved slips belong to this payroll/location." });
        var batch = new ExcelPayslipBatch { ClientId = run.ClientId, ClientName = run.ClientName + (run.Status is "Draft" or "Pending Approval" ? " — DRAFT" : ""),
            Month = run.PayPeriod, Rows = documents.Select(d => d.PrintSnapshot).ToList() };
        return Results.File(pdf.Create(batch, batch.Rows, includeSeal: false, amountDecimalPlaces: 2), "application/pdf", $"payroll-{id}-{run.PayPeriod}-locations.pdf");
    }
    catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
}).WithName("GetLocationPayslipsPdf").WithOpenApi();

app.MapPost("/api/pay-runs/{id:int}/payslips/send", async (PayRunRepository repository, EssMssRepository payslips, NotificationRepository notifications, int id, SendPayslipsRequest request, HttpContext context) =>
{
    if (!CanSendPayslips(context)) return Results.StatusCode(403);
    var run = await repository.GetAsync(id);
    if (run is null) return Results.NotFound();
    if (!CanAccessClient(context, run.ClientId)) return Results.StatusCode(403);
    if (!new[] { "Approved", "Partially Paid", "Paid" }.Contains(run.Status))
        return Results.BadRequest(new { error = "Only approved payslips can be sent." });
    var ids = (request.EmployeeIds ?? []).Distinct().ToArray();
    if (ids.Length == 0 || ids.Length > 1000) return Results.BadRequest(new { error = "Select between 1 and 1000 employees." });
    var eligible = run.Employees.Where(employee => !employee.IsSkipped).ToDictionary(employee => employee.EmployeeId);
    if (ids.Any(employeeId => !eligible.ContainsKey(employeeId)))
        return Results.BadRequest(new { error = "Every selected employee must belong to this approved pay run and must not be skipped." });
    var emails = await payslips.GetPayslipRecipientEmailsAsync(run.ClientId, ids);
    var user = CurrentUser(context);
    var result = new PayslipDeliveryResult();
    foreach (var employeeId in ids)
    {
        var employee = eligible[employeeId];
        var item = new PayslipDeliveryItem { EmployeeId = employeeId, EmployeeCode = employee.EmployeeCode };
        result.Items.Add(item);
        if (!emails.TryGetValue(employeeId, out var email) || !MimeKit.MailboxAddress.TryParse(email, out _))
        {
            item.Message = "Add a valid Work Email in Employee Master before sending this payslip.";
            continue;
        }
        var document = await payslips.GetPayslipDocumentAsync(employeeId, run.ClientId, id);
        if (document is null) { item.Message = "This payslip is no longer available for delivery."; continue; }
        var evt = new NotificationEvent
        {
            EventCode = "PAYSLIP.SEND", ResourceType = "PayRunEmployee", ResourceId = employee.Id.ToString(), ClientId = run.ClientId,
            ActorUserId = user.Id, ActorName = user.DisplayName, ActorEmail = user.Email,
            PayloadJson = System.Text.Json.JsonSerializer.Serialize(new { employeeId, employeeEmail = email, employee.EmployeeName, employee.EmployeeCode, run.ClientName, run.PayPeriod, payRunId = id })
        };
        (item.Status, item.Message) = await notifications.QueuePayslipAsync(evt, document.Html);
    }
    return Results.Ok(result);
}).WithName("SendRegisterPayslips").WithOpenApi();

PayslipMailEndpoints.Map(app, CanViewPayslipRegister, CanSendPayslips, CanAccessClient, CurrentUser);

app.MapGet("/api/pay-runs/{id:int}/diagnostics", async (PayRunRepository repository, int id, HttpContext context) =>
{
    if (!HasPermission(context, "payroll.run") && !HasPermission(context, "payroll.approve"))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var payRun = await repository.GetAsync(id);
    if (payRun is null) return Results.NotFound();
    if (!CanAccessClient(context, payRun.ClientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var diagnostics = await repository.GetDiagnosticsAsync(id);
    return diagnostics is null ? Results.NotFound() : Results.Ok(diagnostics);
})
.WithName("GetPayRunDiagnostics")
.WithOpenApi();

// Restricted, explicitly selected draft processing; never starts the global queue.
app.MapGet("/api/pay-runs/{id:int}/processing-preview", async (PayRunRepository repository, WorkflowRepository workflows,
    int id, int clientId, string payPeriod, HttpContext context) =>
{
    if (!SelectedPayRunAuthorization.CanAccess(CurrentUser(context), clientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var preview = await repository.GetSelectedProcessingPreviewAsync(id, clientId, payPeriod);
    if (preview is null) return Results.NotFound();
    try
    {
        if (await WorkflowActionMiddleware.FindRuleAsync(workflows, "POST", $"/api/pay-runs/{id}/process-selected") is not null)
            preview.Blockers.Add("A configured workflow applies to this action. Use that workflow; restricted processing cannot bypass it.");
    }
    catch
    {
        preview.Blockers.Add("Workflow isolation could not be verified. Refresh when the workflow service is available; no processing is permitted.");
    }
    preview.CanProcess = preview.Blockers.Count == 0;
    return Results.Ok(preview);
}).WithName("PreviewSelectedPayRunProcessing").WithOpenApi();

app.MapPost("/api/pay-runs/{id:int}/process-selected", async (PayRunRepository repository, int id,
    SelectedPayRunProcessingRequest request, HttpContext context) =>
{
    if (!SelectedPayRunAuthorization.CanAccess(CurrentUser(context), request.ClientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    try
    {
        var run = await repository.ProcessSelectedRunAsync(id, request, CurrentUser(context).Email);
        return run is null ? Results.NotFound() : Results.Ok(run);
    }
    catch (SelectedPayRunConflictException exception)
    {
        return Results.Conflict(new { error = exception.Message });
    }
}).WithMetadata(new RequireIsolatedPayrollProcessing()).WithName("ProcessSelectedPayRunDraft").WithOpenApi();

// Held selected drafts stay outside the shared database worker's Queued pool.
// Creation and calculation remain separate reviewed actions in Regular Run.
app.MapPost("/api/pay-runs/selected-draft-source-review", async (PayRunRepository repository, WorkflowRepository workflows,
    CreatePayRunRequest request, HttpContext context, CancellationToken token) =>
{
    if (!SelectedPayRunAuthorization.CanAccess(CurrentUser(context), request.ClientId) || !CanAccessClient(context, request.ClientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    try
    {
        if (await WorkflowActionMiddleware.FindRuleAsync(workflows,"POST","/api/pay-runs") is not null
            || await WorkflowActionMiddleware.FindRuleAsync(workflows,"POST","/api/pay-runs/selected-draft") is not null)
            return Results.Conflict(new {error="A configured payroll creation workflow applies. Current-source review cannot bypass it."});
        return Results.Ok(await repository.PreviewSelectedDraftSourceReviewAsync(request,token));
    }
    catch(SelectedPayRunConflictException error){return Results.Conflict(new{error=error.Message});}
    catch(MySqlConnector.MySqlException){return Results.Json(new{error="Current-source review could not read one complete snapshot. No review or payroll was saved."},statusCode:503);}
}).WithMetadata(new RequireIsolatedPayrollProcessing()).WithName("ReviewSelectedDraftExistingAppliedSource").WithOpenApi();

app.MapPost("/api/pay-runs/selected-draft", async (PayRunRepository repository, WorkflowRepository workflows,
    CreatePayRunRequest request, HttpContext context) =>
{
    if (!SelectedPayRunAuthorization.CanAccess(CurrentUser(context), request.ClientId) || !CanAccessClient(context, request.ClientId))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    try
    {
        // A new route must not become an alternate path around the normal
        // payroll creation workflow. The endpoint metadata also checks this route.
        if (await WorkflowActionMiddleware.FindRuleAsync(workflows, "POST", "/api/pay-runs") is not null)
            return Results.Conflict(new { error = "A configured workflow applies to Regular payroll creation. Use its reviewed workflow; selected draft creation cannot bypass it. No request was saved." });
    }
    catch
    {
        return Results.Conflict(new { error = "Regular payroll workflow isolation could not be verified. No request was saved." });
    }
    try
    {
        var run = await repository.CreateSelectedDraftAsync(request, CurrentUser(context).Email, CurrentUser(context).Id);
        return run is null ? Results.NotFound() : Results.Created($"/api/pay-runs/{run.Id}", run);
    }
    catch (PayRunAttemptConflictException exception)
    {
        return Results.Conflict(new { error = exception.Message, existingPayRunId = exception.PayRunId, status = exception.RunStatus });
    }
    catch (SelectedPayRunConflictException exception)
    {
        return Results.Conflict(new { error = exception.Message });
    }
}).WithMetadata(new RequireIsolatedPayrollProcessing()).WithName("CreateSelectedPayRunDraft").WithOpenApi();

app.MapPost("/api/pay-runs/{id:int}/retry", async (PayRunRepository repository, WorkflowRepository workflows, int id, HttpContext context) =>
{
    var user = CurrentUser(context);
    if (!user.IsActive || user.Id <= 0 || user.MustChangePassword || !HasPermission(context, "payroll.run")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var saved = await repository.GetAsync(id);
    if (saved is null) return Results.NotFound();
    if (!CanAccessClient(context, saved.ClientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    try
    {
        if (await WorkflowActionMiddleware.FindRuleAsync(workflows, "POST", "/api/pay-runs") is not null
            || await WorkflowActionMiddleware.FindRuleAsync(workflows, "POST", $"/api/pay-runs/{id}/retry") is not null)
            return Results.Conflict(new { error = "A configured payroll workflow applies. Retry cannot bypass its reviewed approval; use that workflow." });
    }
    catch { return Results.Conflict(new { error = "Payroll workflow approval could not be verified. The failed run and its diagnostics were retained." }); }
    try
    {
        var run = await repository.RetryFailedAsync(id, saved.ClientId, user.Email);
        return run is null ? Results.NotFound() : Results.Ok(run);
    }
    catch (InvalidOperationException error) { return Results.Conflict(new { error = error.Message }); }
}).WithName("RetryFailedPayRun").WithOpenApi();

app.MapPost("/api/pay-runs", async (PayRunRepository repository, CreatePayRunRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "payroll.run"))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (!CanAccessClient(context, request.ClientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (request.ClientId == 0 || !System.Text.RegularExpressions.Regex.IsMatch(request.PayPeriod ?? "", @"^\d{4}-(0[1-9]|1[0-2])$") || request.TotalWorkingDays is < 1 or > 31)
        return Results.BadRequest(new { error = "Select a client and enter a valid pay period with 1 to 31 working days." });
    if (string.Equals(request.RunType, "Off Cycle", StringComparison.OrdinalIgnoreCase) && request.IncludedEmployeeIds.Count == 0 && request.AdjustmentIds.Count == 0)
        return Results.BadRequest(new { error = "Off-cycle payroll needs at least one employee or approved adjustment." });
    try
    {
        var payRun = await repository.QueueAsync(request, CurrentUser(context).Email);
        return payRun is null ? Results.Conflict(new { error = "An approved or pending payroll already exists for this period." }) : Results.Created($"/api/pay-runs/{payRun.Id}", payRun);
    }
    catch (PayRunAttemptConflictException exception)
    {
        return Results.Conflict(new { error = exception.Message, existingPayRunId = exception.PayRunId, status = exception.RunStatus });
    }
    catch (InvalidOperationException exception)
    {
        return Results.BadRequest(new { error = exception.Message });
    }
    catch (Exception exception)
    {
        try
        {
            var failedRun = await repository.CreateFailedAttemptAsync(request, CurrentUser(context).Email, exception);
            return failedRun is null ? Results.BadRequest(new { error = exception.Message }) : Results.Created($"/api/pay-runs/{failedRun.Id}", failedRun);
        }
        catch (Exception diagnosticException)
        {
            return Results.BadRequest(new { error = exception.Message, diagnosticError = diagnosticException.Message });
        }
    }
})
.WithName("CreatePayRun")
.WithOpenApi();

app.MapGet("/api/payroll-adjustments", async (PayRunRepository repository, int? clientId, string? payPeriod, string? status, HttpContext context) =>
    !HasPermission(context, "payroll.run") ? Results.StatusCode(StatusCodes.Status403Forbidden) : Results.Ok(await repository.GetAdjustmentsAsync(CurrentUser(context).ClientId ?? clientId, payPeriod, status)))
.WithName("GetPayrollAdjustments")
.WithOpenApi();

app.MapPost("/api/payroll-adjustments", async (PayRunRepository repository, PayrollAdjustment adjustment, HttpContext context) =>
{
    if (!HasPermission(context, "payroll.run"))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (!CanAccessClient(context, adjustment.ClientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    if (adjustment.ClientId == 0 || adjustment.EmployeeId == 0 || adjustment.Amount <= 0 || !System.Text.RegularExpressions.Regex.IsMatch(adjustment.PayPeriod ?? "", @"^\d{4}-(0[1-9]|1[0-2])$"))
        return Results.BadRequest(new { error = "Client, employee, pay period and positive amount are required." });
    var saved = await repository.SaveAdjustmentAsync(adjustment);
    return saved is null ? Results.BadRequest(new { error = "Adjustment could not be saved or has already been applied." }) : Results.Ok(saved);
})
.WithName("SavePayrollAdjustment")
.WithOpenApi();

app.MapDelete("/api/payroll-adjustments/{id:int}", async (PayRunRepository repository, int id, HttpContext context) =>
{
    if (!HasPermission(context, "payroll.run"))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var clientId = await repository.GetAdjustmentClientIdAsync(id);
    if (!clientId.HasValue || !CanAccessClient(context, clientId.Value)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    return await repository.CancelAdjustmentAsync(id) ? Results.NoContent() : Results.BadRequest(new { error = "Applied adjustments cannot be cancelled." });
})
.WithName("CancelPayrollAdjustment")
.WithOpenApi();

app.MapPost("/api/pay-runs/{id:int}/employer-costs", async (PayRunRepository repository,int id,DraftEmployerCostRequest request,HttpContext context) =>
{
    if(!HasPermission(context,"payroll.run")||!CanAccessClient(context,request.ClientId))return Results.StatusCode(StatusCodes.Status403Forbidden);
    try{return Results.Ok(await repository.AddDraftEmployerCostsAsync(id,request,CurrentUser(context).Email));}
    catch(InvalidOperationException error){return Results.BadRequest(new{error=error.Message});}
}).WithName("AddDraftEmployerCosts").WithOpenApi();

app.MapPut("/api/pay-runs/{payRunId:int}/employees/{employeeId:int}", async (PayRunRepository repository, int payRunId, int employeeId, UpdatePayRunEmployeeRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "payroll.run"))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var existing = await repository.GetAsync(payRunId);
    if (existing is null) return Results.NotFound();
    if (!CanAccessClient(context, existing.ClientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    try
    {
        var employee = await repository.UpdateEmployeeAsync(payRunId, employeeId, request);
        return employee is null ? Results.BadRequest(new { error = "Only draft pay runs can be updated." }) : Results.Ok(employee);
    }
    catch (InvalidOperationException exception)
    {
        return Results.BadRequest(new { error = exception.Message });
    }
})
.WithName("UpdatePayRunEmployee")
.WithOpenApi();

app.MapPost("/api/pay-runs/{id:int}/submit", async (PayRunRepository repository, int id, HttpContext context) =>
{
    if (!HasPermission(context, "payroll.run"))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var existing = await repository.GetAsync(id);
    if (existing is null) return Results.NotFound(new { error = "Pay run not found." });
    if (!CanAccessClient(context, existing.ClientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    try
    {
        var payRun = await repository.SubmitForApprovalAsync(id);
        return payRun is null ? Results.BadRequest(new { error = "Only draft pay runs can be locked and sent for approval." }) : Results.Ok(payRun);
    }
    catch (InvalidOperationException exception) { return Results.BadRequest(new { error = exception.Message }); }
})
.WithName("SubmitPayRunForApproval")
.WithOpenApi();

app.MapPost("/api/pay-runs/{id:int}/approve", async (PayRunRepository repository, WorkflowRepository workflows, int id, HttpContext context) =>
{
    if (!HasPermission(context, "payroll.approve"))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var existing = await repository.GetAsync(id);
    if (existing is null) return Results.NotFound(new { error = "Pay run not found." });
    if (!CanAccessClient(context, existing.ClientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var workflowId = await workflows.GetDefaultIdForActivityAsync("PAYRUN.SUBMIT", existing.ClientId);
    var state = await workflows.GetResourceStateAsync("PayRun", id.ToString());
    if (workflowId is not null && (existing.Status != "Pending Approval" || state?.CurrentState != "Approved"))
        return Results.BadRequest(new { error = "This payroll requires workflow approval. Submit it, then complete approval from My Tasks." });
    try
    {
        var payRun = await repository.ApproveAsync(id);
        return payRun is null ? Results.BadRequest(new { error = "Submit a draft pay run before approving it." }) : Results.Ok(payRun);
    }
    catch (InvalidOperationException exception) { return Results.BadRequest(new { error = exception.Message }); }
})
.WithName("ApprovePayRun")
.WithOpenApi();

app.MapDelete("/api/pay-runs/{id:int}", async (PayRunRepository repository, int id, HttpContext context) =>
{
    if (!HasPermission(context, "payroll.run"))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var existing = await repository.GetAsync(id);
    if (existing is null) return Results.NotFound();
    if (!CanAccessClient(context, existing.ClientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    try
    {
        return await repository.DeleteAsync(id) ? Results.NoContent() : Results.BadRequest(new { error = "Paid or partially paid pay runs cannot be hard deleted." });
    }
    catch (InvalidOperationException exception)
    {
        return Results.BadRequest(new { error = exception.Message });
    }
})
.WithName("DeleteDraftPayRun")
.WithOpenApi();

app.MapPost("/api/pay-runs/{id:int}/recall", async (PayRunRepository repository, int id, HttpContext context) =>
{
    if (!HasPermission(context, "payroll.approve"))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var existing = await repository.GetAsync(id);
    if (existing is null) return Results.NotFound();
    if (!CanAccessClient(context, existing.ClientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var payRun = await repository.RecallAsync(id);
    return payRun is null ? Results.BadRequest(new { error = "Only unpaid approved pay runs can be recalled." }) : Results.Ok(payRun);
})
.WithName("RecallPayRun")
.WithOpenApi();

app.MapPost("/api/pay-runs/{id:int}/restart", async (PayRunRepository repository, int id, HttpContext context) =>
{
    if (!HasPermission(context, "payroll.run")) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var existing = await repository.GetAsync(id);
    if (existing is null) return Results.NotFound(new { error = "Pay run not found." });
    if (!CanAccessClient(context, existing.ClientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var actor = CurrentUser(context);
    try
    {
        var payRun = await repository.RestartAsync(id, existing.ClientId, actor.Id, actor.Email, HasPermission(context, "payroll.approve"));
        return payRun is null ? Results.NotFound(new { error = "Pay run not found." }) : Results.Ok(payRun);
    }
    catch (UnauthorizedAccessException error) { return Results.Json(new { error = error.Message }, statusCode: StatusCodes.Status403Forbidden); }
    catch (InvalidOperationException error) { return Results.Conflict(new { error = error.Message }); }
}).WithMetadata(new PayrollRunRestartWorkflowReset()).WithName("RestartPayRun").WithOpenApi();

app.MapPost("/api/pay-runs/{id:int}/payments", async (PayRunRepository repository, int id, RecordPaymentRequest request, HttpContext context) =>
{
    if (!HasPermission(context, "payroll.payments"))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var existing = await repository.GetAsync(id);
    if (existing is null) return Results.NotFound();
    if (!CanAccessClient(context, existing.ClientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var payRun = await repository.RecordPaymentsAsync(id, request);
    return payRun is null ? Results.BadRequest(new { error = "Payments can only be recorded for approved, unpaid employees." }) : Results.Ok(payRun);
})
.WithName("RecordPayRunPayments")
.WithOpenApi();

app.MapGet("/api/pay-runs/{id:int}/export", async (PayRunRepository repository, int id, HttpContext context) =>
{
    if (!HasPermission(context, "payroll.run") && !HasPermission(context, "payroll.approve") && !HasPermission(context, "payroll.payments"))
        return Results.StatusCode(StatusCodes.Status403Forbidden);
    var payRun = await repository.GetAsync(id);
    if (payRun is null) return Results.NotFound();
    if (!CanAccessClient(context, payRun.ClientId)) return Results.StatusCode(StatusCodes.Status403Forbidden);
    var rows = new List<string> { "Client,Pay Period,Run Code,Run Type,Run Name,Employee Code,Employee,Department,Present Days,Payable Days,Gross Pay,Statutory Deductions,One-Time Earnings,One-Time Deductions,Manual TDS,Total Deductions,Net Pay,Payment Status" };
    rows.AddRange(payRun.Employees.Where(employee => !employee.IsSkipped).Select(employee =>
    {
        var totalDeductions = employee.StatutoryDeductions + employee.OneTimeDeductions + employee.ManualTds;
        return string.Join(",", [
            Csv(payRun.ClientName),
            Csv(payRun.PayPeriod),
            Csv(payRun.RunCode),
            Csv(payRun.RunType),
            Csv(payRun.RunName),
            Csv(employee.EmployeeCode),
            Csv(employee.EmployeeName),
            Csv(employee.Department),
            Csv(employee.PresentDays is decimal knownPresent ? knownPresent.ToString("0.##", System.Globalization.CultureInfo.InvariantCulture) : "Not supplied"),
            Csv(employee.PayableDays),
            Csv(employee.GrossPay),
            Csv(employee.StatutoryDeductions),
            Csv(employee.OneTimeEarnings),
            Csv(employee.OneTimeDeductions),
            Csv(employee.ManualTds),
            Csv(totalDeductions),
            Csv(employee.NetPay),
            Csv(employee.PaymentStatus)
        ]);
    }));
    return Results.File(System.Text.Encoding.UTF8.GetBytes(string.Join(Environment.NewLine, rows)), "text/csv", $"pay-register-{payRun.PayPeriod}.csv");
})
.WithName("ExportPayRun")
.WithOpenApi();

static GoogleDriveOAuthSetup BuildGoogleDriveOAuthSetup(
    GoogleDriveOAuthService googleDrive,
    AttachmentStorageServer? server,
    string apiBaseUri)
{
    var oauthConfigured = server?.GoogleOAuthConfigured ?? googleDrive.HasOAuthClientConfiguration(null);
    var connectionStatus = server?.GoogleConnectionStatus;
    if (string.IsNullOrWhiteSpace(connectionStatus))
        connectionStatus = googleDrive.ConnectionStatus(null);
    return new GoogleDriveOAuthSetup
    {
        StorageServerId = server?.Id ?? 0,
        GoogleOAuthConfigured = oauthConfigured,
        ConnectionStatus = connectionStatus,
        CallbackUrl = googleDrive.ResolveRedirectUri(apiBaseUri),
        GoogleCloudCredentialsUrl = "https://console.cloud.google.com/apis/credentials"
    };
}

static IResult GoogleDrivePopupResult(
    HttpContext context,
    string portalOrigin,
    bool success,
    string message,
    long? storageServerId)
{
    context.Response.Headers.CacheControl = "no-store";
    context.Response.Headers.XFrameOptions = "DENY";
    context.Response.Headers["Referrer-Policy"] = "no-referrer";
    context.Response.Headers.ContentSecurityPolicy = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';";
    var payload = JsonSerializer.Serialize(new
    {
        type = GoogleDriveOAuthService.PopupMessageType,
        success,
        message,
        storageServerId
    });
    var postMessageScript = string.IsNullOrWhiteSpace(portalOrigin)
        ? "setTimeout(function(){ window.close(); }, 2500);"
        : $"if (window.opener && !window.opener.closed) window.opener.postMessage({payload}, {JsonSerializer.Serialize(portalOrigin)}); setTimeout(function(){{ window.close(); }}, 250);";
    var safeMessage = System.Net.WebUtility.HtmlEncode(message);
    var safeHeading = success ? "Google Drive connected" : "Google Drive connection failed";
    var html = $@"<!doctype html>
<html lang=""en"">
<head><meta charset=""utf-8""><meta name=""viewport"" content=""width=device-width,initial-scale=1""><title>{safeHeading}</title>
<style>body{{font-family:system-ui,sans-serif;margin:0;display:grid;min-height:100vh;place-items:center;background:#f7f9fc;color:#172033}}main{{max-width:560px;padding:32px;text-align:center}}h1{{font-size:22px}}p{{line-height:1.5;color:#4d5b73}}</style></head>
<body><main><h1>{safeHeading}</h1><p>{safeMessage}</p></main><script>{postMessageScript}</script></body>
</html>";
    return Results.Content(html, "text/html; charset=utf-8");
}

static string Csv(object? value)
{
    var text = Convert.ToString(value, System.Globalization.CultureInfo.InvariantCulture) ?? "";
    return text.Contains(',') || text.Contains('"') || text.Contains('\n') || text.Contains('\r') ? $"\"{text.Replace("\"", "\"\"")}\"" : text;
}

static AuthUser CurrentUser(HttpContext context) =>
    context.Items.TryGetValue("User", out var user) && user is AuthUser authUser
        ? authUser
        : new AuthUser();

static bool HasPermission(HttpContext context, string permission) =>
    CurrentUser(context).Permissions.Contains(permission, StringComparer.OrdinalIgnoreCase);

static bool CanSendPayslips(HttpContext context) =>
    HasPermission(context, "payroll.run") || HasPermission(context, "payroll.approve") || HasPermission(context, "payroll.payments");

static bool CanViewPayslipRegister(HttpContext context) => WorkspacePermissions.CanReadPayslips(CurrentUser(context));

static bool CanViewApiCatalog(HttpContext context) => HasPermission(context, "workflow.manage") || HasPermission(context, "settings.manage") || HasPermission(context, "client.settings.manage");

static bool HasClientUserManagement(HttpContext context) =>
    HasPermission(context, "security.manage")
    || (CurrentUser(context).ClientId.HasValue && HasPermission(context, "client.users.manage"));

static bool HasClientRoleManagement(HttpContext context) =>
    HasPermission(context, "security.manage")
    || (CurrentUser(context).ClientId.HasValue && HasPermission(context, "client.roles.assign"));

static int? ResolveClientAdministrationScope(HttpContext context) =>
    HasPermission(context, "security.manage") ? null : CurrentUser(context).ClientId;

static bool HasClientSettingsManagement(HttpContext context, int clientId) =>
    CanAccessClient(context, clientId)
    && (HasPermission(context, "settings.manage") || HasPermission(context, "client.settings.manage"));

static bool HasRecruitmentManagement(HttpContext context) =>
    HasPermission(context, "recruitment.manage") || HasPermission(context, "settings.manage");

static bool HasRecruitmentConfiguration(HttpContext context) => RecruitmentPermissions.CanConfigure(CurrentUser(context));

static bool HasAttendanceManagement(HttpContext context) =>
    HasPermission(context, "attendance.manage") || HasPermission(context, "mss.attendance.manage") || HasPermission(context, "settings.manage");

static bool HasMssAttendanceAccess(HttpContext context) =>
    HasPermission(context, "mss.attendance.manage") || HasPermission(context, "mss.attendance.client.manage");

static int? ResolveMssAttendanceReportingManagerUserId(HttpContext context) =>
    HasPermission(context, "mss.attendance.client.manage") ? null : CurrentUser(context).Id;

static bool HasEssAdminMaintenance(HttpContext context)
{
    var user = CurrentUser(context);
    return user.Roles.Contains("super_admin", StringComparer.OrdinalIgnoreCase)
        || user.Permissions.Contains("settings.manage", StringComparer.OrdinalIgnoreCase)
        || user.Permissions.Contains("security.manage", StringComparer.OrdinalIgnoreCase);
}

static bool CanManageFrevoPilotChats(HttpContext context)
{
    var user = CurrentUser(context);
    return user.ClientId is null && user.Permissions.Contains("security.manage", StringComparer.OrdinalIgnoreCase);
}

static bool IsSuperAdmin(HttpContext context)
{
    var user = CurrentUser(context);
    return user.ClientId is null && user.Roles.Contains("super_admin", StringComparer.OrdinalIgnoreCase);
}

static bool CanAccessClient(HttpContext context, int clientId)
{
    var user = CurrentUser(context);
    return !user.ClientId.HasValue || user.ClientId.Value == clientId;
}

static async Task<string> ApplyRecruitmentDecisionAsync(long applicationId, string decision, AuthUser user,
    RecruitmentPipelineRepository pipelines, RecruitmentPipelineActionService actions, RecruitmentCandidateActionRepository candidateActions,
    RecruitmentCaseRepository hiringCases,
    long? expectedStageInstanceId = null)
{
    // A subsequent offer response is still recorded against the offer. It must
    // not reopen or reject an already imported employee's hiring application.
    if (!decision.Equals("Joined", StringComparison.OrdinalIgnoreCase)
        && await candidateActions.PreserveEmployeeApplicationAsync(applicationId, user)) return "";
    var (result, error) = await pipelines.AdvanceApplicationForDecisionAsync(applicationId, decision, user, expectedStageInstanceId);
    if (result?.Status == "Applied")
    {
        await actions.ExecuteAsync(applicationId, "OnExit", user);
        var entry = await actions.ExecuteAsync(applicationId, "OnEntry", user);
        if (!entry.Executions.Any(item => item.ActionCode == "GENERATE_ACTION_LINK"))
            await candidateActions.EnsureForCurrentStageAsync(applicationId, user);
        await hiringCases.AdvanceHiringCaseForCandidateMilestoneAsync(applicationId, "ProfilesSelected", user);
    }
    return result?.Message ?? error;
}

static async Task ApplyAtsSelectionAsync(long applicationId, AuthUser user,
    RecruitmentPipelineRepository pipelines, RecruitmentPipelineActionService actions,
    RecruitmentCandidateActionRepository candidateActions, RecruitmentCaseRepository hiringCases,
    bool humanConfirmed, bool atsOverridden = false)
{
    var (result, _) = await pipelines.EvaluateAtsStageAutomationAsync(applicationId, user, humanConfirmed, atsOverridden);
    if (result?.Status != "Applied") return;
    await actions.ExecuteAsync(applicationId, "OnExit", user);
    var entry = await actions.ExecuteAsync(applicationId, "OnEntry", user);
    if (!entry.Executions.Any(item => item.ActionCode == "GENERATE_ACTION_LINK"))
        await candidateActions.EnsureForCurrentStageAsync(applicationId, user);
    await hiringCases.AdvanceHiringCaseForCandidateMilestoneAsync(applicationId, "ProfilesSelected", user);
}

static async Task<(long? PipelineId, string Error)> EnsureRecruitmentApplicationAutomationAsync(
    long applicationId,
    AuthUser user,
    RecruitmentPipelineRepository pipelines,
    RecruitmentPipelineActionService actions,
    RecruitmentCandidateActionRepository candidateActions)
{
    var (pipelineId, error) = await pipelines.EnsureApplicationPipelineAsync(applicationId, user);
    if (!pipelineId.HasValue) return (null, error);

    var entry = await actions.ExecuteAsync(applicationId, "OnEntry", user);
    var (movement, _) = await pipelines.AdvanceApplicationToAtsAsync(applicationId, user);
    if (movement?.Status == "Applied")
        entry = await actions.ExecuteAsync(applicationId, "OnEntry", user);
    if (!entry.Executions.Any(item => item.ActionCode == "GENERATE_ACTION_LINK"))
        await candidateActions.EnsureForCurrentStageAsync(applicationId, user);
    return (pipelineId, error);
}

static bool IsEssAllowedApi(PathString path)
{
    if (path.StartsWithSegments("/api/ess")) return true;
    if (path.StartsWithSegments("/api/attachments")) return true;
    if (path.StartsWithSegments("/api/attachment-configurations/effective")) return true;
    if (path.StartsWithSegments("/api/auth/me")) return true;
    if (path.StartsWithSegments("/api/auth/logout")) return true;
    if (path.StartsWithSegments("/api/auth/change-password")) return true;
    if (path.StartsWithSegments("/api/workflows/tasks")) return true;
    return false;
}

static string ReadAuthToken(HttpContext context, string cookieName)
{
    var authorization = context.Request.Headers.Authorization.ToString();
    // An explicit, invalid bearer must never silently resume another tab's cookie session.
    if (context.Request.Headers.ContainsKey("Authorization"))
        return authorization.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase)
            ? authorization["Bearer ".Length..].Trim() : string.Empty;
    return context.Request.Cookies.TryGetValue(cookieName, out var token) ? token : string.Empty;
}

static void WriteAuthCookie(HttpContext context, string cookieName, string token, DateTime expiresAt)
{
    context.Response.Cookies.Append(cookieName, token, new CookieOptions
    {
        HttpOnly = true,
        Secure = context.Request.IsHttps,
        SameSite = SameSiteMode.Lax,
        Expires = new DateTimeOffset(DateTime.SpecifyKind(expiresAt, DateTimeKind.Utc)),
        Path = "/"
    });
}

static void ClearAuthCookie(HttpContext context, string cookieName)
{
    context.Response.Cookies.Delete(cookieName, new CookieOptions
    {
        HttpOnly = true,
        Secure = context.Request.IsHttps,
        SameSite = SameSiteMode.Lax,
        Path = "/"
    });
}

static async Task RunDatabaseSetupAsync(IServiceProvider services, IConfiguration configuration)
{
    using var scope = services.CreateScope();
    var scopedServices = scope.ServiceProvider;

    await scopedServices.GetRequiredService<OrganizationRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<ClientBillingRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<EmployeeRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<PayRunRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<AuthRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<LeaveAttendanceRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<WorkflowRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<TaxEngineRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<AttachmentRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<RecruitmentDocumentCollectionRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<NotificationRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<CommunicationRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<CommunicationRepository>().MigrateMailboxAsync();
    await scopedServices.GetRequiredService<ScheduledJobRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<TravelExpenseRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<RecruitmentAdminRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<RecruitmentRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<RecruitmentTalentRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<RecruitmentPipelineRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<RecruitmentFormRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<EmployeeAttributeRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<RecruitmentCandidateActionRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<RecruitmentCaseRepository>().InitializeAsync();
    await scopedServices.GetRequiredService<RecruitmentDocumentRepository>().InitializeHiringDraftsAsync();
    await scopedServices.GetRequiredService<RecruitmentLifecycleNotificationService>().InitializeAsync();

    await using var workflowDb = new MySqlConnector.MySqlConnection(configuration.GetConnectionString("Default"));
    await workflowDb.OpenAsync();
    await workflowDb.ExecuteAsync(@"CREATE TABLE IF NOT EXISTS essleaverequests (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    EmployeeId INT NOT NULL,
    ClientId INT NOT NULL,
    LeaveTypeId INT NOT NULL,
    FromDate DATE NOT NULL,
    ToDate DATE NOT NULL,
    DayType VARCHAR(30) NOT NULL DEFAULT 'Full Day',
    Days DECIMAL(8,2) NOT NULL,
    Reason VARCHAR(1000),
    Status VARCHAR(40) NOT NULL,
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);");

    var essRepository = scopedServices.GetRequiredService<EssMssRepository>();
    await essRepository.InitializeAsync();
    await essRepository.ReconcileLeaveWorkflowStatusesAsync();
}

app.Run();
