using System.Text.Json;
using System.Text.Json.Serialization;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class AttachmentRepository
{
    internal static bool CanUseEmployeeProfileDocuments(AuthUser user) => user.Id > 0 && user.IsActive
        && !user.MustChangePassword && user.EmployeeId is > 0 && HasAnyPermission(user, "ess.self");

    internal static bool EmployeeDocumentClientAllowed(AuthUser user, int employeeId, int clientId) =>
        CanUseEmployeeProfileDocuments(user) && user.EmployeeId == employeeId && SelectedClientAccess.Allows(user, clientId)
        && (!user.ClientId.HasValue || user.ClientId == clientId);

    private static bool EmployeeDocumentContext(AttachmentFieldConfiguration field) =>
        field.ModuleCode.Equals("EMPLOYEE", StringComparison.OrdinalIgnoreCase)
        && (field.FormCode.Equals("EMPLOYEE_PROFILE", StringComparison.OrdinalIgnoreCase)
            || field.FormCode.Equals("EMPLOYEE_CREATE_EDIT", StringComparison.OrdinalIgnoreCase));

    private static bool PreOnboardingDocumentContext(AttachmentFieldConfiguration field) =>
        field.ModuleCode.Equals("RECRUITMENT", StringComparison.OrdinalIgnoreCase)
        && field.FormCode.Equals("PRE_ONBOARDING", StringComparison.OrdinalIgnoreCase);

    private static string EmployeeDocumentKey(AttachmentFieldConfiguration field) =>
        JoiningDocumentKind(field) is { } kind ? "KIND:" + kind : "ATTRIBUTE:" + field.AttachmentAttributeId;

    public async Task<EmployeeProfileDocuments?> GetEmployeeProfileDocumentsAsync(AuthUser user)
    {
        if (!CanUseEmployeeProfileDocuments(user)) return null;
        await using var db = Connection(); await db.OpenAsync();
        return await LoadEmployeeProfileDocumentsAsync(db, null, user);
    }

    private async Task<EmployeeProfileDocuments?> GetEmployeeProfileDocumentsForUploadAsync(AuthUser user)
    {
        if (!CanUseEmployeeProfileDocuments(user)) return null;
        await using var db = Connection(); await db.OpenAsync();
        return await LoadEmployeeProfileDocumentsAsync(db, null, user, includeHiddenAttachments: true);
    }

    // Read existing catalog and identity links only. ESS reads must never seed/normalize masters.
    private static async Task<EmployeeProfileDocuments?> LoadEmployeeProfileDocumentsAsync(MySqlConnection db, MySqlTransaction? tx, AuthUser user,
        bool includeHiddenAttachments = false)
    {
        var employeeId = user.EmployeeId.GetValueOrDefault();
        var clientId = await db.ExecuteScalarAsync<int?>("SELECT ClientId FROM employees WHERE Id=@Id", new { Id = employeeId }, tx);
        if (!clientId.HasValue || !EmployeeDocumentClientAllowed(user, employeeId, clientId.Value)) return null;
        var fields = (await db.QueryAsync<AttachmentFieldConfiguration>(ConfigurationSelect + @"
WHERE f.client_id IN(0,@ClientId) AND a.client_id IN(0,@ClientId) AND a.is_active=TRUE",
            new { ClientId = clientId.Value }, tx)).ToArray();
        var published = await PublishedJoiningConfigurationIdsAsync(db, tx);
        var columns = (await db.QueryAsync<EmployeeDocumentSchemaColumn>(@"SELECT TABLE_NAME TableName,COLUMN_NAME ColumnName
FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE()
AND TABLE_NAME IN ('recruitment_candidates','recruitment_document_roster','recruitment_document_collection_requests','recruitment_document_collection_files')",
            transaction: tx)).ToArray();
        bool Has(string table, string column) => columns.Any(row => row.TableName.Equals(table, StringComparison.OrdinalIgnoreCase)
            && row.ColumnName.Equals(column, StringComparison.OrdinalIgnoreCase));
        var candidateIds = new HashSet<long>();
        if (Has("recruitment_candidates", "EmployeeId"))
            candidateIds.UnionWith(await db.QueryAsync<long>("SELECT Id FROM recruitment_candidates WHERE EmployeeId=@EmployeeId AND ClientId IN(0,@ClientId)",
                new { EmployeeId = employeeId, ClientId = clientId.Value }, tx));
        if (Has("recruitment_document_roster", "EmployeeId"))
            candidateIds.UnionWith(await db.QueryAsync<long>("SELECT CandidateId FROM recruitment_document_roster WHERE EmployeeId=@EmployeeId AND ClientId=@ClientId",
                new { EmployeeId = employeeId, ClientId = clientId.Value }, tx));
        if (candidateIds.Count > 0)
        {
            var candidateLinks = Has("recruitment_candidates", "EmployeeId")
                ? await db.QueryAsync<EmployeeDocumentLink>("SELECT Id CandidateId,EmployeeId FROM recruitment_candidates WHERE Id IN @CandidateIds",
                    new { CandidateIds = candidateIds.ToArray() }, tx) : [];
            var rosterLinks = Has("recruitment_document_roster", "EmployeeId")
                ? await db.QueryAsync<EmployeeDocumentLink>("SELECT CandidateId,EmployeeId FROM recruitment_document_roster WHERE CandidateId IN @CandidateIds AND ClientId=@ClientId",
                    new { CandidateIds = candidateIds.ToArray(), ClientId = clientId.Value }, tx) : [];
            candidateIds = ResolveEmployeeDocumentCandidateLinks(candidateLinks, rosterLinks, employeeId);
        }
        var collectionReady = Has("recruitment_document_collection_requests", "RequirementsJson")
            && Has("recruitment_document_collection_files", "AttachmentId");
        var requests = candidateIds.Count == 0 || !collectionReady ? [] : (await db.QueryAsync<EmployeeDocumentRequest>(@"
SELECT Id,ClientId,CandidateId,Status,CAST(RequirementsJson AS CHAR) RequirementsJson
FROM recruitment_document_collection_requests WHERE ClientId=@ClientId AND CandidateId IN @CandidateIds AND Status IN ('Open','Completed')",
            new { ClientId = clientId.Value, CandidateIds = candidateIds.ToArray() }, tx)).ToArray();
        var requirements = requests.SelectMany(request => ReadEmployeeDocumentRequirements(request.RequirementsJson)).ToArray();
        var collectionColumns = collectionReady
            ? ",collected.RequestId CollectionRequestId,collected.FieldConfigurationId CollectionFieldConfigurationId,request.ClientId CollectionClientId,request.CandidateId CollectionCandidateId,request.Status CollectionStatus"
            : "";
        var collectionJoins = collectionReady ? @"
LEFT JOIN recruitment_document_collection_files collected ON collected.AttachmentId=a.id
LEFT JOIN recruitment_document_collection_requests request ON request.Id=collected.RequestId" : "";
        var select = AttachmentSelect.Replace("FROM entity_attachments a", collectionColumns + "\nFROM entity_attachments a", StringComparison.Ordinal);
        var candidateClause = candidateIds.Count > 0 ? " OR (a.entity_type='CANDIDATE' AND a.entity_id IN @CandidateIds)" : "";
        var rows = (await db.QueryAsync<EmployeeDocumentAttachmentRow>(select + collectionJoins + @"
WHERE a.client_id=@ClientId AND a.is_current=TRUE AND a.is_deleted=FALSE
AND ((a.entity_type='EMPLOYEE' AND a.entity_id=@EmployeeId)" + candidateClause + ")",
            new { ClientId = clientId.Value, EmployeeId = employeeId, CandidateIds = candidateIds.ToArray() }, tx)).ToArray();
        return BuildEmployeeProfileDocuments(fields, published, employeeId, clientId.Value, candidateIds, requirements,
            requests.Length > 0, rows, includeHiddenAttachments: includeHiddenAttachments);
    }

    internal static HashSet<long> ResolveEmployeeDocumentCandidateLinks(IEnumerable<EmployeeDocumentLink> candidateLinks,
        IEnumerable<EmployeeDocumentLink> rosterLinks, int employeeId) => candidateLinks.Concat(rosterLinks)
        .GroupBy(link => link.CandidateId)
        .Where(group => group.Any(link => link.EmployeeId == employeeId)
            && group.All(link => link.EmployeeId is null or <= 0 || link.EmployeeId == employeeId))
        .Select(group => group.Key).ToHashSet();

    internal static IReadOnlyList<EmployeeDocumentRequirement> ReadEmployeeDocumentRequirements(string json)
    {
        try { return JsonSerializer.Deserialize<EmployeeDocumentRequirement[]>(json, new JsonSerializerOptions(JsonSerializerDefaults.Web)) ?? []; }
        catch (JsonException) { return []; }
    }

    internal static EmployeeProfileDocuments BuildEmployeeProfileDocuments(IEnumerable<AttachmentFieldConfiguration> fields,
        IReadOnlySet<long> publishedIds, int employeeId, int clientId, IReadOnlySet<long> linkedCandidateIds,
        IReadOnlyList<EmployeeDocumentRequirement> requirements, bool hasDocumentRequest,
        IEnumerable<EmployeeDocumentAttachmentRow> attachments, DateTime? now = null, bool includeHiddenAttachments = false)
    {
        var instant = now ?? DateTime.UtcNow;
        var attachmentRows = attachments.ToArray();
        var collectedConfigurationIds = attachmentRows.Where(attachment => attachment.EntityType == "CANDIDATE"
            && linkedCandidateIds.Contains(attachment.EntityId) && attachment.ClientId == clientId && attachment.CollectionStatus == "Completed"
            && attachment.CollectionRequestId.HasValue && attachment.CollectionClientId == clientId
            && attachment.CollectionCandidateId == attachment.EntityId && attachment.CollectionFieldConfigurationId == attachment.FieldConfigurationId)
            .Select(attachment => attachment.FieldConfigurationId).ToHashSet();
        var applicable = fields.Where(field => field.Id > 0 && field.IsActive && (field.ClientId == 0 || field.ClientId == clientId)
            && (!field.EffectiveFromUtc.HasValue || field.EffectiveFromUtc <= instant)
            && (!field.EffectiveUntilUtc.HasValue || field.EffectiveUntilUtc >= instant)
            && (JoiningDocumentKind(field) != "RESUME" || EmployeeDocumentContext(field) || collectedConfigurationIds.Contains(field.Id))
            && (EmployeeDocumentContext(field) || JoiningContext(field, publishedIds)
                && (JoiningDocumentKind(field) is not null || field.IsRequired && PreOnboardingDocumentContext(field)
                    || collectedConfigurationIds.Contains(field.Id)))).ToArray();
        var byId = applicable.ToDictionary(field => field.Id);
        var effective = applicable.GroupBy(field => (field.ModuleCode.ToUpperInvariant(), field.FormCode.ToUpperInvariant(), field.FieldKey.ToUpperInvariant()))
            .Select(group => group.OrderByDescending(field => field.ClientId == clientId).ThenBy(field => field.Id).First()).ToArray();
        var effectiveGroups = effective.GroupBy(EmployeeDocumentKey).ToDictionary(group => group.Key, group => group.ToArray());
        var requested = requirements.Where(requirement => byId.ContainsKey(requirement.FieldConfigurationId))
            .GroupBy(requirement => EmployeeDocumentKey(byId[requirement.FieldConfigurationId]))
            .ToDictionary(group => group.Key, group => group.Any(requirement => requirement.Required));
        var visible = attachmentRows.Where(attachment => byId.TryGetValue(attachment.FieldConfigurationId, out var source)
            && EmployeeDocumentAttachmentAllowed(attachment, source, employeeId, clientId, linkedCandidateIds, includeHiddenAttachments)).ToArray();
        var existingKeys = visible.Select(attachment => EmployeeDocumentKey(byId[attachment.FieldConfigurationId])).ToHashSet();
        var canonical = ResolveJoiningDocuments(applicable, clientId, publishedIds, instant)
            .Concat(effective.Where(field => JoiningDocumentKind(field) is null)
                .GroupBy(EmployeeDocumentKey).Select(group => group.OrderByDescending(field => field.ClientId == clientId)
                    .ThenByDescending(field => field.FormCode.Equals("EMPLOYEE_PROFILE", StringComparison.OrdinalIgnoreCase)).ThenBy(field => field.Id).First()))
            .Where(field => field.OwnerCanView || field.OwnerCanUpload)
            .Where(field => !hasDocumentRequest || effectiveGroups[EmployeeDocumentKey(field)].Any(source => source.IsRequired || EmployeeDocumentContext(source))
                || requested.ContainsKey(EmployeeDocumentKey(field)) || existingKeys.Contains(EmployeeDocumentKey(field)))
            .Select(field =>
            {
                var copy = CloneEmployeeDocumentConfiguration(field);
                var key = EmployeeDocumentKey(field);
                var collectedResume = JoiningDocumentKind(field) == "RESUME" && !EmployeeDocumentContext(field);
                // Native recruitment requirements govern an application upload, not an employee's mandatory ESS tiles.
                copy.IsRequired = (!collectedResume && effectiveGroups[key].Any(source => source.IsRequired)) || requested.GetValueOrDefault(key);
                if (collectedResume)
                {
                    copy.OwnerCanUpload = copy.OwnerCanReplace = copy.OwnerCanDelete = false;
                    if (!copy.IsRequired) copy.MinimumFileCount = 0;
                }
                if (copy.IsRequired)
                {
                    var requiredMinimum = effectiveGroups[key].Where(source => !collectedResume && source.IsRequired).Select(source => source.MinimumFileCount)
                        .Concat(requirements.Where(requirement => requirement.Required && byId.TryGetValue(requirement.FieldConfigurationId, out var requestedField)
                            && EmployeeDocumentKey(requestedField) == key).Select(requirement => byId[requirement.FieldConfigurationId].MinimumFileCount))
                        .DefaultIfEmpty(0).Max();
                    copy.MinimumFileCount = Math.Max(Math.Max(1, copy.MinimumFileCount), requiredMinimum);
                }
                if (JoiningDocumentKind(field) is not null) copy.FieldLabel = JoiningDocumentDisplayLabel(field);
                return copy;
            }).OrderBy(field => field.DisplayOrder).ThenBy(field => field.Id).ToArray();
        var canonicalByKey = canonical.ToDictionary(EmployeeDocumentKey);
        foreach (var attachment in visible)
        {
            if (!canonicalByKey.TryGetValue(EmployeeDocumentKey(byId[attachment.FieldConfigurationId]), out var field)) continue;
            attachment.DisplayFieldConfigurationId = field.Id;
            attachment.FromOfferDocuments = attachment.EntityType == "CANDIDATE";
            attachment.ReadOnly = attachment.FromOfferDocuments;
        }
        var displayed = visible.Where(attachment => attachment.DisplayFieldConfigurationId > 0)
            .OrderByDescending(attachment => attachment.FromOfferDocuments).ThenByDescending(attachment => attachment.UploadedAtUtc)
            .DistinctBy(attachment => attachment.PublicId);
        if (!includeHiddenAttachments)
            displayed = displayed.DistinctBy(attachment => string.IsNullOrWhiteSpace(attachment.Sha256Hash)
                ? $"PUBLIC:{attachment.PublicId}" : $"HASH:{attachment.DisplayFieldConfigurationId}:{attachment.Sha256Hash.ToUpperInvariant()}");
        return new() { Configurations = canonical, Attachments = displayed.Cast<EmployeeProfileDocumentAttachment>().ToArray() };
    }

    internal static bool EmployeeDocumentAttachmentAllowed(EmployeeDocumentAttachmentRow attachment, AttachmentFieldConfiguration source,
        int employeeId, int clientId, IReadOnlySet<long> linkedCandidateIds, bool includeHiddenAttachments = false)
    {
        if (attachment.ClientId != clientId || attachment.IsDeleted || !attachment.IsCurrent || !includeHiddenAttachments && !source.OwnerCanView) return false;
        if (attachment.EntityType == "EMPLOYEE") return attachment.EntityId == employeeId;
        if (attachment.EntityType != "CANDIDATE" || !linkedCandidateIds.Contains(attachment.EntityId)) return false;
        if (attachment.CollectionRequestId.HasValue)
            return attachment.CollectionStatus == "Completed" && attachment.CollectionClientId == clientId
                && attachment.CollectionCandidateId == attachment.EntityId && attachment.CollectionFieldConfigurationId == attachment.FieldConfigurationId;
        // Generated offer PDFs and native recruitment resumes need an exact completed joining collection.
        return JoiningDocumentKind(source) is { } kind && kind is not ("OFFER" or "RESUME");
    }

    private static AttachmentFieldConfiguration CloneEmployeeDocumentConfiguration(AttachmentFieldConfiguration field) => new()
    {
        Id = field.Id, ClientId = field.ClientId, ClientName = field.ClientName, AttachmentAttributeId = field.AttachmentAttributeId,
        AttributeCode = field.AttributeCode, AttributeName = field.AttributeName, DataClassification = field.DataClassification,
        RequiresDocumentNumber = field.RequiresDocumentNumber, RequiresIssueDate = field.RequiresIssueDate, RequiresExpiryDate = field.RequiresExpiryDate,
        ModuleCode = field.ModuleCode, FormCode = field.FormCode, SectionCode = field.SectionCode, FieldKey = field.FieldKey,
        FieldLabel = field.FieldLabel, HelpText = field.HelpText, IsRequired = field.IsRequired, AllowMultiple = field.AllowMultiple,
        MinimumFileCount = field.MinimumFileCount, MaximumFileCount = field.MaximumFileCount, AllowedExtensionsJson = field.AllowedExtensionsJson,
        AllowedMimeTypesJson = field.AllowedMimeTypesJson, MaximumFileSizeBytes = field.MaximumFileSizeBytes,
        MaximumTotalSizeBytes = field.MaximumTotalSizeBytes, OwnerCanView = field.OwnerCanView, OwnerCanUpload = field.OwnerCanUpload,
        OwnerCanReplace = field.OwnerCanReplace, OwnerCanDelete = field.OwnerCanDelete, RequiresVerification = field.RequiresVerification,
        VersioningEnabled = field.VersioningEnabled, RequirementScope = field.RequirementScope, DisplayOrder = field.DisplayOrder,
        EffectiveFromUtc = field.EffectiveFromUtc, EffectiveUntilUtc = field.EffectiveUntilUtc, IsActive = field.IsActive,
        CreatedByUserId = field.CreatedByUserId, CreatedAtUtc = field.CreatedAtUtc, UpdatedByUserId = field.UpdatedByUserId, UpdatedAtUtc = field.UpdatedAtUtc
    };

    // Read/ticket authorization uses exactly the same owner/configuration projection as ESS.
    private async Task<bool> CanReadEmployeeJoiningDocumentAsync(EntityAttachment attachment, AuthUser user)
    {
        if (attachment.EntityType != "CANDIDATE" || !CanUseEmployeeProfileDocuments(user)) return false;
        var documents = await GetEmployeeProfileDocumentsAsync(user);
        return documents?.Attachments.Any(document => document.PublicId == attachment.PublicId) == true;
    }

    internal static bool IsEssOnlyCandidateDocumentAccess(AuthUser user, EntityAttachment attachment) => attachment.EntityType == "CANDIDATE"
        && user.EmployeeId is > 0 && HasAnyPermission(user, "ess.self")
        && JoiningDocumentKind(new() { AttributeCode = attachment.AttributeCode, AttributeName = attachment.AttributeName, FieldLabel = attachment.FieldLabel }) is { } kind
        && kind != "RESUME"
        && !HasAnyPermission(user, "attachment.recruitment.view", "recruitment.manage", "security.manage");

    private async Task<bool> RequiresEmployeeJoiningDocumentAccessAsync(AuthUser user, EntityAttachment attachment)
    {
        if (IsEssOnlyCandidateDocumentAccess(user, attachment)) return true;
        if (attachment.EntityType != "CANDIDATE" || user.EmployeeId is not > 0 || !HasAnyPermission(user, "ess.self")
            || HasAnyPermission(user, "attachment.recruitment.view", "recruitment.manage", "security.manage")) return false;
        await using var db = Connection(); await db.OpenAsync();
        if (await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM attachment_field_configurations
WHERE id=@FieldConfigurationId AND ((module_code='RECRUITMENT' AND form_code='PRE_ONBOARDING')
OR (module_code='EMPLOYEE' AND form_code IN ('EMPLOYEE_PROFILE','EMPLOYEE_CREATE_EDIT')))", attachment) > 0) return true;
        if (JoiningDocumentKind(new() { AttributeCode = attachment.AttributeCode, AttributeName = attachment.AttributeName, FieldLabel = attachment.FieldLabel }) != "RESUME") return false;
        var tables = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA=DATABASE()
AND TABLE_NAME IN ('recruitment_document_collection_requests','recruitment_document_collection_files')");
        if (tables != 2) return false;
        // Native candidate resumes remain private; only the exact completed public collection can grant ESS access.
        return await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_document_collection_files collected
JOIN recruitment_document_collection_requests request ON request.Id=collected.RequestId
WHERE collected.AttachmentId=@Id AND collected.FieldConfigurationId=@FieldConfigurationId
AND request.Status='Completed' AND request.ClientId=@ClientId AND request.CandidateId=@EntityId", attachment) > 0;
    }

    private async Task<bool> CanUploadEmployeeProfileDocumentAsync(AuthUser user, string entityType, long entityId,
        int clientId, AttachmentFieldConfiguration configuration)
    {
        if (!EmployeeDocumentClientAllowed(user, (int)entityId, clientId) || entityType != "EMPLOYEE" || !configuration.OwnerCanUpload) return false;
        var documents = await GetEmployeeProfileDocumentsAsync(user);
        return documents?.Configurations.Any(field => field.Id == configuration.Id && field.OwnerCanUpload) == true;
    }

    internal static string? ValidateEmployeeDocumentUpload(AttachmentFieldConfiguration field,
        IReadOnlyList<EmployeeProfileDocumentAttachment> current, long incomingBytes)
    {
        if (!field.AllowMultiple && current.Any(document => document.ReadOnly))
            return "This document is already available from your joining documents. Contact HR if it needs correction.";
        if (!field.AllowMultiple && current.Any(document => document.FieldConfigurationId != field.Id))
            return "This document is already available in your profile. Contact HR if it needs correction.";
        if (!field.AllowMultiple && current.Count > 0 && !field.OwnerCanReplace) return "You are not allowed to replace this attachment.";
        if (field.AllowMultiple && current.Count >= field.MaximumFileCount) return $"Maximum {field.MaximumFileCount} files are allowed.";
        if (field.MaximumTotalSizeBytes.HasValue && current.Sum(document => document.FileSizeBytes) + incomingBytes > field.MaximumTotalSizeBytes.Value)
            return $"Combined file size must not exceed {FormatBytes(field.MaximumTotalSizeBytes.Value)}.";
        return null;
    }

    internal sealed class EmployeeDocumentRequirement
    {
        public long FieldConfigurationId { get; set; }
        public bool Required { get; set; }
    }

    internal sealed class EmployeeDocumentLink
    {
        public long CandidateId { get; set; }
        public int? EmployeeId { get; set; }
    }

    internal sealed class EmployeeDocumentAttachmentRow : EmployeeProfileDocumentAttachment
    {
        [JsonIgnore] public long? CollectionRequestId { get; set; }
        [JsonIgnore] public long? CollectionFieldConfigurationId { get; set; }
        [JsonIgnore] public int? CollectionClientId { get; set; }
        [JsonIgnore] public long? CollectionCandidateId { get; set; }
        [JsonIgnore] public string CollectionStatus { get; set; } = "";
    }

    private sealed class EmployeeDocumentSchemaColumn
    {
        public string TableName { get; set; } = "";
        public string ColumnName { get; set; } = "";
    }

    private sealed class EmployeeDocumentRequest
    {
        public long Id { get; set; }
        public int ClientId { get; set; }
        public long CandidateId { get; set; }
        public string Status { get; set; } = "";
        public string RequirementsJson { get; set; } = "[]";
    }
}
