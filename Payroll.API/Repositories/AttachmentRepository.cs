using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.IO.Compression;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class AttachmentRepository(
    IConfiguration configuration,
    IWebHostEnvironment environment,
    PortableIntegrationCredentialProtector credentialProtector,
    AttachmentStorageService storageService,
    GoogleDriveOAuthService googleDrive,
    ILogger<AttachmentRepository> logger)
{
    private const long DefaultGlobalMaximumBytes = 25L * 1024 * 1024;
    private readonly ConcurrentDictionary<long, StorageWriteReadiness> storageWriteReadiness = new();
    private readonly SemaphoreSlim storageSchemaLock = new(1, 1);
    private volatile bool storageAccountLabelReady;
    private MySqlConnection Connection() => new(configuration.GetConnectionString("Default"));

    public async Task InitializeAsync()
    {
        await using var db = Connection();
        await db.OpenAsync();
        await db.ExecuteAsync(@"
CREATE TABLE IF NOT EXISTS attachment_attributes (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    client_id INT NOT NULL DEFAULT 0,
    attribute_code VARCHAR(80) NOT NULL,
    attribute_name VARCHAR(180) NOT NULL,
    description VARCHAR(500) NOT NULL DEFAULT '',
    data_classification VARCHAR(30) NOT NULL DEFAULT 'Internal',
    requires_document_number BOOLEAN NOT NULL DEFAULT FALSE,
    requires_issue_date BOOLEAN NOT NULL DEFAULT FALSE,
    requires_expiry_date BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_by_user_id INT NULL,
    created_at_utc DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_by_user_id INT NULL,
    updated_at_utc DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    UNIQUE KEY UX_attachment_attributes_client_code (client_id, attribute_code),
    INDEX IX_attachment_attributes_client_active (client_id, is_active)
);
CREATE TABLE IF NOT EXISTS attachment_field_configurations (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    client_id INT NOT NULL DEFAULT 0,
    attachment_attribute_id BIGINT NOT NULL,
    module_code VARCHAR(60) NOT NULL,
    form_code VARCHAR(100) NOT NULL,
    section_code VARCHAR(100) NOT NULL DEFAULT 'DOCUMENTS',
    field_key VARCHAR(120) NOT NULL,
    field_label VARCHAR(180) NOT NULL,
    help_text VARCHAR(500) NOT NULL DEFAULT '',
    is_required BOOLEAN NOT NULL DEFAULT FALSE,
    allow_multiple BOOLEAN NOT NULL DEFAULT FALSE,
    minimum_file_count INT NOT NULL DEFAULT 0,
    maximum_file_count INT NOT NULL DEFAULT 1,
    allowed_extensions_json JSON NOT NULL,
    allowed_mime_types_json JSON NOT NULL,
    maximum_file_size_bytes BIGINT NOT NULL,
    maximum_total_size_bytes BIGINT NULL,
    owner_can_view BOOLEAN NOT NULL DEFAULT TRUE,
    owner_can_upload BOOLEAN NOT NULL DEFAULT FALSE,
    owner_can_replace BOOLEAN NOT NULL DEFAULT FALSE,
    owner_can_delete BOOLEAN NOT NULL DEFAULT FALSE,
    requires_verification BOOLEAN NOT NULL DEFAULT FALSE,
    versioning_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    requirement_scope VARCHAR(30) NOT NULL DEFAULT 'NewEntitiesOnly',
    display_order INT NOT NULL DEFAULT 100,
    effective_from_utc DATETIME(6) NULL,
    effective_until_utc DATETIME(6) NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_by_user_id INT NULL,
    created_at_utc DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_by_user_id INT NULL,
    updated_at_utc DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    UNIQUE KEY UX_attachment_fields_client_form_key (client_id, module_code, form_code, field_key),
    INDEX IX_attachment_fields_lookup (client_id, module_code, form_code, is_active),
    INDEX IX_attachment_fields_attribute (attachment_attribute_id)
);
CREATE TABLE IF NOT EXISTS attachment_storage_servers (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    server_code VARCHAR(80) NOT NULL,
    server_name VARCHAR(180) NOT NULL,
    account_label VARCHAR(240) NOT NULL DEFAULT '',
    storage_type VARCHAR(40) NOT NULL DEFAULT 'LocalFileSystem',
    base_path VARCHAR(700) NOT NULL DEFAULT '',
    service_url VARCHAR(700) NOT NULL DEFAULT '',
    credential_cipher_text TEXT NULL,
    is_read_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    is_write_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    is_default_write_server BOOLEAN NOT NULL DEFAULT FALSE,
    priority INT NOT NULL DEFAULT 100,
    maximum_capacity_bytes BIGINT NULL,
    warning_capacity_percent INT NOT NULL DEFAULT 85,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    last_health_check_at_utc DATETIME(6) NULL,
    last_health_check_status VARCHAR(40) NOT NULL DEFAULT 'Not checked',
    last_health_check_message VARCHAR(500) NOT NULL DEFAULT '',
    created_by_user_id INT NULL,
    created_at_utc DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_by_user_id INT NULL,
    updated_at_utc DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    UNIQUE KEY UX_attachment_storage_server_code (server_code),
    INDEX IX_attachment_storage_write (is_default_write_server, is_write_enabled, is_active)
);
CREATE TABLE IF NOT EXISTS entity_attachments (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    public_id CHAR(36) NOT NULL,
    client_id INT NOT NULL,
    attachment_attribute_id BIGINT NOT NULL,
    field_configuration_id BIGINT NOT NULL,
    storage_server_id BIGINT NOT NULL,
    entity_type VARCHAR(60) NOT NULL,
    entity_id BIGINT NOT NULL,
    original_file_name VARCHAR(255) NOT NULL,
    stored_file_name VARCHAR(120) NOT NULL,
    storage_key VARCHAR(700) NOT NULL,
    file_extension VARCHAR(20) NOT NULL,
    declared_mime_type VARCHAR(150) NOT NULL DEFAULT '',
    detected_mime_type VARCHAR(150) NOT NULL,
    file_size_bytes BIGINT NOT NULL,
    sha256_hash CHAR(64) NOT NULL,
    version_number INT NOT NULL DEFAULT 1,
    document_number VARCHAR(180) NOT NULL DEFAULT '',
    issue_date DATE NULL,
    expiry_date DATE NULL,
    verification_status VARCHAR(30) NOT NULL DEFAULT 'NotRequired',
    verified_by_user_id INT NULL,
    verified_at_utc DATETIME(6) NULL,
    rejection_reason VARCHAR(500) NOT NULL DEFAULT '',
    malware_scan_status VARCHAR(30) NOT NULL DEFAULT 'NotScanned',
    malware_scanned_at_utc DATETIME(6) NULL,
    is_current BOOLEAN NOT NULL DEFAULT TRUE,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    uploaded_by_user_id INT NOT NULL,
    uploaded_by_external_subject_id BIGINT NULL,
    uploaded_at_utc DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    deleted_by_user_id INT NULL,
    deleted_at_utc DATETIME(6) NULL,
    UNIQUE KEY UX_entity_attachments_public_id (public_id),
    INDEX IX_entity_attachments_entity (client_id, entity_type, entity_id, is_current, is_deleted),
    INDEX IX_entity_attachments_field (field_configuration_id, entity_type, entity_id),
    INDEX IX_entity_attachments_storage (storage_server_id),
    INDEX IX_entity_attachments_expiry (expiry_date, is_current, is_deleted),
    INDEX IX_entity_attachments_hash (sha256_hash)
);
CREATE TABLE IF NOT EXISTS attachment_access_tokens (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    token_hash CHAR(64) NOT NULL,
    attachment_id BIGINT NOT NULL,
    issued_to_user_id INT NOT NULL,
    purpose VARCHAR(30) NOT NULL,
    use_policy VARCHAR(30) NOT NULL DEFAULT 'UntilExpiry',
    maximum_uses INT NOT NULL DEFAULT 20,
    use_count INT NOT NULL DEFAULT 0,
    expires_at_utc DATETIME(6) NOT NULL,
    last_used_at_utc DATETIME(6) NULL,
    revoked_at_utc DATETIME(6) NULL,
    created_at_utc DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    UNIQUE KEY UX_attachment_access_token_hash (token_hash),
    INDEX IX_attachment_access_token_expiry (expires_at_utc, revoked_at_utc),
    INDEX IX_attachment_access_token_attachment (attachment_id)
);
CREATE TABLE IF NOT EXISTS attachment_audit_logs (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    attachment_id BIGINT NULL,
    client_id INT NOT NULL,
    entity_type VARCHAR(60) NOT NULL DEFAULT '',
    entity_id BIGINT NULL,
    action VARCHAR(40) NOT NULL,
    actor_user_id INT NULL,
    success BOOLEAN NOT NULL,
    failure_reason VARCHAR(500) NOT NULL DEFAULT '',
    ip_address VARCHAR(80) NOT NULL DEFAULT '',
    user_agent VARCHAR(500) NOT NULL DEFAULT '',
    metadata_json JSON NOT NULL,
    created_at_utc DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    INDEX IX_attachment_audit_attachment (attachment_id, created_at_utc),
    INDEX IX_attachment_audit_entity (client_id, entity_type, entity_id, created_at_utc),
    INDEX IX_attachment_audit_action (action, created_at_utc)
);");

        await EnsureStorageAccountLabelColumnAsync(db);

        var externalSubjectColumnExists = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*)
FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='entity_attachments' AND COLUMN_NAME='uploaded_by_external_subject_id';");
        if (externalSubjectColumnExists == 0)
            await db.ExecuteAsync("ALTER TABLE entity_attachments ADD COLUMN uploaded_by_external_subject_id BIGINT NULL AFTER uploaded_by_user_id");

        // Keep the database value portable. API_LOCAL is resolved against the
        // current instance's configuration by AttachmentStorageService.
        var rootPath = Path.Combine("App_Data", "attachments");
        await db.ExecuteAsync(@"INSERT INTO attachment_storage_servers
(server_code,server_name,storage_type,base_path,is_read_enabled,is_write_enabled,is_default_write_server,priority,is_active)
VALUES ('API_LOCAL','API local attachment storage','LocalFileSystem',@RootPath,TRUE,TRUE,FALSE,100,TRUE)
ON DUPLICATE KEY UPDATE
storage_type='LocalFileSystem',
base_path=VALUES(base_path),
is_read_enabled=TRUE,is_write_enabled=TRUE,is_active=TRUE;", new { RootPath = rootPath });
        var activeDefaultCount = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM attachment_storage_servers
WHERE is_default_write_server=TRUE AND is_active=TRUE AND is_write_enabled=TRUE");
        if (activeDefaultCount == 0)
            await db.ExecuteAsync(@"UPDATE attachment_storage_servers
SET is_default_write_server=TRUE WHERE server_code='API_LOCAL'");

        await db.ExecuteAsync(@"
INSERT INTO attachment_attributes
(client_id,attribute_code,attribute_name,description,data_classification,is_active)
SELECT 0,'EMPLOYEE_COMMUNICATION_FILE','Employee communication file','Files attached to employee email and messaging conversations.','Confidential',TRUE
WHERE NOT EXISTS (
    SELECT 1 FROM attachment_attributes WHERE client_id=0 AND attribute_code='EMPLOYEE_COMMUNICATION_FILE'
);");
        var communicationAttributeId = await db.ExecuteScalarAsync<long>(@"
SELECT id FROM attachment_attributes
WHERE client_id=0 AND attribute_code='EMPLOYEE_COMMUNICATION_FILE'
ORDER BY id LIMIT 1;");
        await db.ExecuteAsync(@"
INSERT INTO attachment_field_configurations
(client_id,attachment_attribute_id,module_code,form_code,section_code,field_key,field_label,help_text,is_required,allow_multiple,minimum_file_count,maximum_file_count,
 allowed_extensions_json,allowed_mime_types_json,maximum_file_size_bytes,maximum_total_size_bytes,owner_can_view,owner_can_upload,owner_can_replace,owner_can_delete,
 requires_verification,versioning_enabled,requirement_scope,display_order,is_active)
SELECT 0,@AttributeId,'EMPLOYEE','EMPLOYEE_COMMUNICATION','ATTACHMENTS','MESSAGE_ATTACHMENTS','Message attachments',
       'Secure files added to an employee communication draft.',FALSE,TRUE,0,20,
       '[""pdf"",""jpg"",""jpeg"",""png"",""docx""]',
       '[""application/pdf"",""image/jpeg"",""image/png"",""application/vnd.openxmlformats-officedocument.wordprocessingml.document""]',
       10485760,26214400,TRUE,TRUE,TRUE,TRUE,FALSE,FALSE,'AllEntities',10,TRUE
WHERE NOT EXISTS (
    SELECT 1 FROM attachment_field_configurations
    WHERE client_id=0 AND module_code='EMPLOYEE' AND form_code='EMPLOYEE_COMMUNICATION' AND field_key='MESSAGE_ATTACHMENTS'
);", new { AttributeId = communicationAttributeId });

        await db.ExecuteAsync(@"
INSERT INTO attachment_attributes
(client_id,attribute_code,attribute_name,description,data_classification,is_active)
SELECT 0,'RECRUITMENT_WORK_ORDER_FILE','Recruitment work order document','Original client work order and its JD annexures.','Confidential',TRUE
WHERE NOT EXISTS (
    SELECT 1 FROM attachment_attributes WHERE client_id=0 AND attribute_code='RECRUITMENT_WORK_ORDER_FILE'
);
INSERT INTO attachment_attributes
(client_id,attribute_code,attribute_name,description,data_classification,is_active)
SELECT 0,'RECRUITMENT_PROCESS_DOCUMENT','Recruitment process document','Generated and final signed MoM, score annexure, proposal and joining documents.','Restricted',TRUE
WHERE NOT EXISTS (
    SELECT 1 FROM attachment_attributes WHERE client_id=0 AND attribute_code='RECRUITMENT_PROCESS_DOCUMENT'
);
INSERT INTO attachment_attributes
(client_id,attribute_code,attribute_name,description,data_classification,is_active)
SELECT 0,'RECRUITMENT_REQUEST_SOURCE','Hiring request source','Original hiring request, role requirement or job-description source received from the client.','Confidential',TRUE
WHERE NOT EXISTS (
    SELECT 1 FROM attachment_attributes WHERE client_id=0 AND attribute_code='RECRUITMENT_REQUEST_SOURCE'
);");
        var workOrderAttributeId = await db.ExecuteScalarAsync<long>(@"
SELECT id FROM attachment_attributes
WHERE client_id=0 AND attribute_code='RECRUITMENT_WORK_ORDER_FILE'
ORDER BY id LIMIT 1;");
        var processDocumentAttributeId = await db.ExecuteScalarAsync<long>(@"
SELECT id FROM attachment_attributes
WHERE client_id=0 AND attribute_code='RECRUITMENT_PROCESS_DOCUMENT'
ORDER BY id LIMIT 1;");
        var requestSourceAttributeId = await db.ExecuteScalarAsync<long>(@"
SELECT id FROM attachment_attributes
WHERE client_id=0 AND attribute_code='RECRUITMENT_REQUEST_SOURCE'
ORDER BY id LIMIT 1;");
        await db.ExecuteAsync(@"
INSERT INTO attachment_field_configurations
(client_id,attachment_attribute_id,module_code,form_code,section_code,field_key,field_label,help_text,is_required,allow_multiple,minimum_file_count,maximum_file_count,
 allowed_extensions_json,allowed_mime_types_json,maximum_file_size_bytes,maximum_total_size_bytes,owner_can_view,owner_can_upload,owner_can_replace,owner_can_delete,
 requires_verification,versioning_enabled,requirement_scope,display_order,is_active)
SELECT 0,@WorkOrderAttributeId,'RECRUITMENT','WORK_ORDER','DOCUMENTS','WORK_ORDER_AND_JD','Work order / JD annexure',
       'Original client work order and all approved job-description annexures.',FALSE,TRUE,0,10,
       '[""pdf"",""docx"",""jpg"",""jpeg"",""png""]',
       '[""application/pdf"",""application/vnd.openxmlformats-officedocument.wordprocessingml.document"",""image/jpeg"",""image/png""]',
       10485760,52428800,TRUE,FALSE,FALSE,FALSE,FALSE,TRUE,'AllEntities',10,TRUE
WHERE NOT EXISTS (
    SELECT 1 FROM attachment_field_configurations
    WHERE client_id=0 AND module_code='RECRUITMENT' AND form_code='WORK_ORDER' AND field_key='WORK_ORDER_AND_JD'
);
INSERT INTO attachment_field_configurations
(client_id,attachment_attribute_id,module_code,form_code,section_code,field_key,field_label,help_text,is_required,allow_multiple,minimum_file_count,maximum_file_count,
 allowed_extensions_json,allowed_mime_types_json,maximum_file_size_bytes,maximum_total_size_bytes,owner_can_view,owner_can_upload,owner_can_replace,owner_can_delete,
 requires_verification,versioning_enabled,requirement_scope,display_order,is_active)
SELECT 0,@ProcessDocumentAttributeId,'RECRUITMENT','PROCESS_DOCUMENT','DOCUMENTS','FINAL_PROCESS_DOCUMENT','MoM / score annexure / process document',
       'Generate the draft here, then replace it with the final committee-signed PDF before marking it signed.',FALSE,FALSE,0,1,
       '[""pdf""]','[""application/pdf""]',15728640,15728640,TRUE,FALSE,FALSE,FALSE,FALSE,TRUE,'AllEntities',10,TRUE
WHERE NOT EXISTS (
    SELECT 1 FROM attachment_field_configurations
    WHERE client_id=0 AND module_code='RECRUITMENT' AND form_code='PROCESS_DOCUMENT' AND field_key='FINAL_PROCESS_DOCUMENT'
);
INSERT INTO attachment_field_configurations
(client_id,attachment_attribute_id,module_code,form_code,section_code,field_key,field_label,help_text,is_required,allow_multiple,minimum_file_count,maximum_file_count,
 allowed_extensions_json,allowed_mime_types_json,maximum_file_size_bytes,maximum_total_size_bytes,owner_can_view,owner_can_upload,owner_can_replace,owner_can_delete,
 requires_verification,versioning_enabled,requirement_scope,display_order,is_active)
SELECT 0,@RequestSourceAttributeId,'RECRUITMENT','HIRING_REQUEST','SOURCE','HIRING_REQUEST_SOURCE','Original hiring request / JD',
       'The source PDF is stored privately, remains previewable and can prefill the hiring request and JD draft.',FALSE,TRUE,0,10,
       '[""pdf"",""docx"",""txt""]',
       '[""application/pdf"",""application/vnd.openxmlformats-officedocument.wordprocessingml.document"",""text/plain""]',
       10485760,52428800,TRUE,FALSE,FALSE,FALSE,FALSE,TRUE,'AllEntities',10,TRUE
WHERE NOT EXISTS (
    SELECT 1 FROM attachment_field_configurations
    WHERE client_id=0 AND module_code='RECRUITMENT' AND form_code='HIRING_REQUEST' AND field_key='HIRING_REQUEST_SOURCE'
);", new { WorkOrderAttributeId = workOrderAttributeId, ProcessDocumentAttributeId = processDocumentAttributeId, RequestSourceAttributeId = requestSourceAttributeId });
        await EnsureMomSupportingAttachmentsAsync(db);
    }

    // Configuration-only setup for deployments that keep automatic migrations disabled.
    public async Task InitializeMomSupportingAttachmentsAsync()
    {
        await using var db = Connection();
        await db.OpenAsync();
        await EnsureMomSupportingAttachmentsAsync(db);
    }

    // Supporting files share storage, validation and access controls, but are not final MoM copies.
    private static Task EnsureMomSupportingAttachmentsAsync(MySqlConnection db) => db.ExecuteAsync(@"
INSERT INTO attachment_attributes(client_id,attribute_code,attribute_name,description,data_classification,is_active)
SELECT 0,'RECRUITMENT_PROCESS_SUPPORT','MoM supporting attachment','Additional records accompanying a job MoM.','Restricted',TRUE
WHERE NOT EXISTS (SELECT 1 FROM attachment_attributes WHERE client_id=0 AND attribute_code='RECRUITMENT_PROCESS_SUPPORT');
INSERT INTO attachment_field_configurations
(client_id,attachment_attribute_id,module_code,form_code,section_code,field_key,field_label,help_text,is_required,allow_multiple,minimum_file_count,maximum_file_count,
 allowed_extensions_json,allowed_mime_types_json,maximum_file_size_bytes,maximum_total_size_bytes,owner_can_view,owner_can_upload,owner_can_replace,owner_can_delete,
 requires_verification,versioning_enabled,requirement_scope,display_order,is_active)
SELECT 0,attribute.id,'RECRUITMENT','PROCESS_SUPPORT','SUPPORTING','MOM_SUPPORTING_FILES','Supporting files',
 'Optional supporting records. These files do not replace MoM or its panel signatures.',FALSE,TRUE,0,10,
 '[""pdf"",""docx"",""xlsx"",""jpg"",""jpeg"",""png""]',
 '[""application/pdf"",""application/vnd.openxmlformats-officedocument.wordprocessingml.document"",""application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"",""image/jpeg"",""image/png""]',
 10485760,52428800,TRUE,FALSE,FALSE,FALSE,FALSE,TRUE,'AllEntities',10,TRUE
FROM attachment_attributes attribute WHERE attribute.client_id=0 AND attribute.attribute_code='RECRUITMENT_PROCESS_SUPPORT'
AND NOT EXISTS (SELECT 1 FROM attachment_field_configurations WHERE client_id=0 AND module_code='RECRUITMENT' AND form_code='PROCESS_SUPPORT' AND field_key='MOM_SUPPORTING_FILES');");

    public static IReadOnlyList<AttachmentTargetOption> Targets { get; } =
    [
        new() { ModuleCode = "EMPLOYEE", ModuleName = "Employees", FormCode = "EMPLOYEE_CREATE_EDIT", FormName = "Add / Edit Employee", EntityType = "EMPLOYEE" },
        new() { ModuleCode = "EMPLOYEE", ModuleName = "Employees", FormCode = "EMPLOYEE_PROFILE", FormName = "Employee Profile", EntityType = "EMPLOYEE" },
        new() { ModuleCode = "EMPLOYEE", ModuleName = "Employees", FormCode = "EMPLOYEE_COMMUNICATION", FormName = "Employee Communication", EntityType = "EMPLOYEE_COMMUNICATION_DRAFT" },
        new() { ModuleCode = "RECRUITMENT", ModuleName = "Recruitment", FormCode = "EMPLOYEE_REFERRAL", FormName = "Employee Referral Candidate", EntityType = "CANDIDATE" },
        new() { ModuleCode = "RECRUITMENT", ModuleName = "Recruitment", FormCode = "CANDIDATE_APPLICATION", FormName = "Candidate Application", EntityType = "CANDIDATE" },
        new() { ModuleCode = "RECRUITMENT", ModuleName = "Recruitment", FormCode = "PUBLIC_CANDIDATE_APPLICATION", FormName = "Public Candidate Application", EntityType = "FORM_SUBMISSION" },
        new() { ModuleCode = "RECRUITMENT", ModuleName = "Recruitment", FormCode = "PRE_ONBOARDING", FormName = "Pre-Onboarding", EntityType = "CANDIDATE" },
        new() { ModuleCode = "RECRUITMENT", ModuleName = "Recruitment", FormCode = "WORK_ORDER", FormName = "Client Work Order and JD Annexure", EntityType = "RECRUITMENT_WORK_ORDER" },
        new() { ModuleCode = "RECRUITMENT", ModuleName = "Recruitment", FormCode = "HIRING_REQUEST", FormName = "Hiring Request Source", EntityType = "RECRUITMENT_REQUISITION" },
        new() { ModuleCode = "RECRUITMENT", ModuleName = "Recruitment", FormCode = "PROCESS_DOCUMENT", FormName = "MoM, Score Annexure and HR Proposal", EntityType = "RECRUITMENT_PROCESS_DOCUMENT" },
        new() { ModuleCode = "RECRUITMENT", ModuleName = "Recruitment", FormCode = "PROCESS_SUPPORT", FormName = "MoM supporting attachments", EntityType = "RECRUITMENT_PROCESS_SUPPORT" }
    ];

    public async Task<IEnumerable<AttachmentAttribute>> GetAttributesAsync(int? clientId = null)
    {
        await using var db = Connection();
        await db.OpenAsync();
        return await db.QueryAsync<AttachmentAttribute>(@"SELECT a.id Id,a.client_id ClientId,COALESCE(c.Name,'Global') ClientName,
a.attribute_code AttributeCode,a.attribute_name AttributeName,a.description Description,a.data_classification DataClassification,
a.requires_document_number RequiresDocumentNumber,a.requires_issue_date RequiresIssueDate,a.requires_expiry_date RequiresExpiryDate,
a.is_active IsActive,a.created_by_user_id CreatedByUserId,a.created_at_utc CreatedAtUtc,a.updated_by_user_id UpdatedByUserId,a.updated_at_utc UpdatedAtUtc
FROM attachment_attributes a LEFT JOIN clients c ON c.Id=a.client_id
WHERE (@ClientId IS NULL OR a.client_id IN (0,@ClientId))
ORDER BY CASE WHEN a.client_id=0 THEN 0 ELSE 1 END,c.Name,a.attribute_name;", new { ClientId = clientId });
    }

    public async Task<(AttachmentAttribute? Item, string? Error)> SaveAttributeAsync(AttachmentAttribute item, AuthUser user)
    {
        item.ClientId = Math.Max(0, item.ClientId);
        item.AttributeCode = NormalizeCode(item.AttributeCode);
        item.AttributeName = item.AttributeName.Trim();
        item.Description = item.Description.Trim();
        item.DataClassification = NormalizeChoice(item.DataClassification, ["Public", "Internal", "Confidential", "Restricted"], "Internal");
        if (string.IsNullOrWhiteSpace(item.AttributeCode) || string.IsNullOrWhiteSpace(item.AttributeName))
            return (null, "Attribute code and name are required.");
        if (!CanManageClient(user, item.ClientId)) return (null, "You cannot configure attachments for this client.");

        await using var db = Connection();
        await db.OpenAsync();
        if (await db.ExecuteScalarAsync<int>("SELECT GET_LOCK('attachment_joining_document_catalog_v1',10)") != 1)
            return (null, "Document configuration is being updated. Please retry.");
        try
        {
            var kind = JoiningDocumentKind(new() { AttributeCode = item.AttributeCode, AttributeName = item.AttributeName });
            if (item.IsActive && kind is not null)
            {
                var masters = await db.QueryAsync<AttachmentAttribute>("SELECT id Id,client_id ClientId,attribute_code AttributeCode,attribute_name AttributeName FROM attachment_attributes WHERE is_active=TRUE ORDER BY (client_id=0) DESC,id");
                var canonical = masters.FirstOrDefault(master => JoiningDocumentKind(new() { AttributeCode = master.AttributeCode, AttributeName = master.AttributeName }) == kind);
                if (canonical is not null && canonical.Id != item.Id)
                    return (null, $"Use the existing {canonical.AttributeName} document type. Configure its form rules instead of creating another document master.");
            }
            if (item.Id == 0)
                item.Id = await db.ExecuteScalarAsync<long>(@"INSERT INTO attachment_attributes
(client_id,attribute_code,attribute_name,description,data_classification,requires_document_number,requires_issue_date,requires_expiry_date,is_active,created_by_user_id,updated_by_user_id)
VALUES (@ClientId,@AttributeCode,@AttributeName,@Description,@DataClassification,@RequiresDocumentNumber,@RequiresIssueDate,@RequiresExpiryDate,@IsActive,@UserId,@UserId);
SELECT LAST_INSERT_ID();", new { item.ClientId, item.AttributeCode, item.AttributeName, item.Description, item.DataClassification, item.RequiresDocumentNumber, item.RequiresIssueDate, item.RequiresExpiryDate, item.IsActive, UserId = user.Id });
            else
                await db.ExecuteAsync(@"UPDATE attachment_attributes SET client_id=@ClientId,attribute_code=@AttributeCode,attribute_name=@AttributeName,
description=@Description,data_classification=@DataClassification,requires_document_number=@RequiresDocumentNumber,requires_issue_date=@RequiresIssueDate,
requires_expiry_date=@RequiresExpiryDate,is_active=@IsActive,updated_by_user_id=@UserId WHERE id=@Id",
                    new { item.Id, item.ClientId, item.AttributeCode, item.AttributeName, item.Description, item.DataClassification, item.RequiresDocumentNumber, item.RequiresIssueDate, item.RequiresExpiryDate, item.IsActive, UserId = user.Id });
        }
        catch (MySqlException exception) when (exception.Number == 1062)
        {
            return (null, "Attribute code already exists for the selected client.");
        }
        finally { await db.ExecuteScalarAsync<int>("SELECT RELEASE_LOCK('attachment_joining_document_catalog_v1')"); }
        return ((await GetAttributesAsync(item.ClientId)).FirstOrDefault(row => row.Id == item.Id), null);
    }

    public async Task<IEnumerable<AttachmentFieldConfiguration>> GetConfigurationsAsync(int? clientId = null)
    {
        await using var db = Connection();
        await db.OpenAsync();
        return await db.QueryAsync<AttachmentFieldConfiguration>($@"{ConfigurationSelect}
WHERE (@ClientId IS NULL OR f.client_id IN (0,@ClientId))
ORDER BY f.module_code,f.form_code,f.display_order,f.field_label;", new { ClientId = clientId });
    }

    public async Task<IEnumerable<AttachmentFieldConfiguration>> GetEffectiveConfigurationsAsync(int clientId, string moduleCode, string formCode)
    {
        var rows = (await GetConfigurationsAsync(clientId))
            .Where(row => row.IsActive &&
                          row.ModuleCode.Equals(NormalizeCode(moduleCode), StringComparison.OrdinalIgnoreCase) &&
                          row.FormCode.Equals(NormalizeCode(formCode), StringComparison.OrdinalIgnoreCase) &&
                          (!row.EffectiveFromUtc.HasValue || row.EffectiveFromUtc <= DateTime.UtcNow) &&
                          (!row.EffectiveUntilUtc.HasValue || row.EffectiveUntilUtc >= DateTime.UtcNow))
            .OrderByDescending(row => row.ClientId == clientId)
            .ThenBy(row => row.DisplayOrder)
            .ToList();
        return rows.GroupBy(row => row.FieldKey, StringComparer.OrdinalIgnoreCase).Select(group => group.First()).OrderBy(row => row.DisplayOrder);
    }

    public async Task<(AttachmentFieldConfiguration? Item, string? Error)> SaveConfigurationAsync(AttachmentFieldConfiguration item, AuthUser user)
    {
        item.ClientId = Math.Max(0, item.ClientId);
        item.ModuleCode = NormalizeCode(item.ModuleCode);
        item.FormCode = NormalizeCode(item.FormCode);
        item.SectionCode = NormalizeCode(item.SectionCode);
        item.FieldKey = NormalizeCode(item.FieldKey);
        item.FieldLabel = item.FieldLabel.Trim();
        item.HelpText = item.HelpText.Trim();
        item.MinimumFileCount = Math.Max(0, item.MinimumFileCount);
        item.MaximumFileCount = item.AllowMultiple ? Math.Clamp(item.MaximumFileCount, 1, 100) : 1;
        item.MaximumFileSizeBytes = Math.Clamp(item.MaximumFileSizeBytes, 1, GlobalMaximumBytes());
        item.AllowedExtensionsJson = NormalizeStringListJson(item.AllowedExtensionsJson, true);
        item.AllowedMimeTypesJson = NormalizeStringListJson(item.AllowedMimeTypesJson, false);
        item.RequirementScope = NormalizeChoice(item.RequirementScope, ["AllEntities", "NewEntitiesOnly"], "NewEntitiesOnly");
        if (!CanManageClient(user, item.ClientId)) return (null, "You cannot configure attachments for this client.");
        if (item.AttachmentAttributeId <= 0 || string.IsNullOrWhiteSpace(item.ModuleCode) || string.IsNullOrWhiteSpace(item.FormCode) || string.IsNullOrWhiteSpace(item.FieldKey) || string.IsNullOrWhiteSpace(item.FieldLabel))
            return (null, "Attribute, module, form, field key and label are required.");
        if (ReadJsonList(item.AllowedExtensionsJson).Count == 0) return (null, "Select at least one allowed file extension.");

        await using var db = Connection();
        await db.OpenAsync();
        await using var transaction = await db.BeginTransactionAsync();
        // Hold the referenced master while saving, so consolidation cannot leave
        // a concurrently saved configuration pointing at a retired attribute.
        var attributeClient = await db.ExecuteScalarAsync<int?>("SELECT client_id FROM attachment_attributes WHERE id=@Id AND is_active=TRUE LOCK IN SHARE MODE", new { Id = item.AttachmentAttributeId }, transaction);
        if (attributeClient is null || (attributeClient.Value != 0 && attributeClient.Value != item.ClientId))
            return (null, "Selected attachment attribute is not available for this client.");
        try
        {
            if (item.Id == 0)
                item.Id = await db.ExecuteScalarAsync<long>(@"INSERT INTO attachment_field_configurations
(client_id,attachment_attribute_id,module_code,form_code,section_code,field_key,field_label,help_text,is_required,allow_multiple,minimum_file_count,maximum_file_count,
allowed_extensions_json,allowed_mime_types_json,maximum_file_size_bytes,maximum_total_size_bytes,owner_can_view,owner_can_upload,owner_can_replace,owner_can_delete,
requires_verification,versioning_enabled,requirement_scope,display_order,effective_from_utc,effective_until_utc,is_active,created_by_user_id,updated_by_user_id)
VALUES (@ClientId,@AttachmentAttributeId,@ModuleCode,@FormCode,@SectionCode,@FieldKey,@FieldLabel,@HelpText,@IsRequired,@AllowMultiple,@MinimumFileCount,@MaximumFileCount,
@AllowedExtensionsJson,@AllowedMimeTypesJson,@MaximumFileSizeBytes,@MaximumTotalSizeBytes,@OwnerCanView,@OwnerCanUpload,@OwnerCanReplace,@OwnerCanDelete,
@RequiresVerification,@VersioningEnabled,@RequirementScope,@DisplayOrder,@EffectiveFromUtc,@EffectiveUntilUtc,@IsActive,@UserId,@UserId);
SELECT LAST_INSERT_ID();", ConfigParameters(item, user.Id), transaction);
            else
                await db.ExecuteAsync(@"UPDATE attachment_field_configurations SET client_id=@ClientId,attachment_attribute_id=@AttachmentAttributeId,module_code=@ModuleCode,
form_code=@FormCode,section_code=@SectionCode,field_key=@FieldKey,field_label=@FieldLabel,help_text=@HelpText,is_required=@IsRequired,
allow_multiple=@AllowMultiple,minimum_file_count=@MinimumFileCount,maximum_file_count=@MaximumFileCount,allowed_extensions_json=@AllowedExtensionsJson,
allowed_mime_types_json=@AllowedMimeTypesJson,maximum_file_size_bytes=@MaximumFileSizeBytes,maximum_total_size_bytes=@MaximumTotalSizeBytes,
owner_can_view=@OwnerCanView,owner_can_upload=@OwnerCanUpload,owner_can_replace=@OwnerCanReplace,owner_can_delete=@OwnerCanDelete,
requires_verification=@RequiresVerification,versioning_enabled=@VersioningEnabled,requirement_scope=@RequirementScope,display_order=@DisplayOrder,
effective_from_utc=@EffectiveFromUtc,effective_until_utc=@EffectiveUntilUtc,is_active=@IsActive,updated_by_user_id=@UserId WHERE id=@Id",
                    ConfigParameters(item, user.Id), transaction);
            await transaction.CommitAsync();
        }
        catch (MySqlException exception) when (exception.Number == 1062)
        {
            return (null, "This field key is already configured for the selected client, module and form.");
        }
        return ((await GetConfigurationsAsync(item.ClientId)).FirstOrDefault(row => row.Id == item.Id), null);
    }

    public async Task<IEnumerable<AttachmentStorageServer>> GetStorageServersAsync(bool includeCredential = false)
    {
        await using var db = Connection();
        await db.OpenAsync();
        await EnsureStorageAccountLabelColumnAsync(db);
        var rows = (await db.QueryAsync<StorageServerRow>(@"SELECT s.id Id,s.server_code ServerCode,s.server_name ServerName,s.account_label AccountLabel,s.storage_type StorageType,s.base_path BasePath,
s.service_url ServiceUrl,s.credential_cipher_text CredentialCipherText,s.is_read_enabled IsReadEnabled,s.is_write_enabled IsWriteEnabled,
s.is_default_write_server IsDefaultWriteServer,s.priority Priority,s.maximum_capacity_bytes MaximumCapacityBytes,s.warning_capacity_percent WarningCapacityPercent,
s.is_active IsActive,s.last_health_check_at_utc LastHealthCheckAtUtc,s.last_health_check_status LastHealthCheckStatus,
s.last_health_check_message LastHealthCheckMessage,s.created_by_user_id CreatedByUserId,s.created_at_utc CreatedAtUtc,s.updated_by_user_id UpdatedByUserId,
s.updated_at_utc UpdatedAtUtc,(SELECT COUNT(*) FROM entity_attachments a WHERE a.storage_server_id=s.id AND a.is_deleted=FALSE) LinkedAttachmentCount
FROM attachment_storage_servers s ORDER BY s.is_default_write_server DESC,s.priority,s.server_name;")).ToList();
        foreach (var row in rows) await TryMigrateLegacyStorageCredentialAsync(db, row);
        return rows.Select(row => ToStorageServer(row, includeCredential));
    }

    public async Task<IEnumerable<EntityAttachment>> GetStorageServerFilesAsync(long storageServerId)
    {
        await using var db = Connection();
        await db.OpenAsync();
        return await db.QueryAsync<EntityAttachment>($@"{AttachmentSelect}
WHERE a.storage_server_id=@StorageServerId AND a.is_deleted=FALSE
ORDER BY a.is_current DESC,a.uploaded_at_utc DESC,a.id DESC", new { StorageServerId = storageServerId });
    }

    public async Task<(EntityAttachment? Attachment, AttachmentStorageServer? Server, string? Error)> GetStorageServerFileForContentAsync(
        long storageServerId,
        Guid publicId,
        AuthUser user,
        string action,
        string ipAddress,
        string userAgent)
    {
        var row = await GetAccessRowAsync(publicId);
        if (row is null || row.IsDeleted || row.StorageServerId != storageServerId)
            return (null, null, "Attachment was not found on this storage server.");
        var server = await GetStorageServerAsync(storageServerId, true);
        if (server is null || !server.IsActive || !server.IsReadEnabled)
            return (null, null, "Attachment storage is currently unavailable.");
        await LogAccessAsync(row, action, user.Id, ipAddress, userAgent);
        return (row, server, null);
    }

    public async Task<(EntityAttachment? Attachment, AttachmentStorageServer? Server, string? Error)> GetPublicFormFileForContentAsync(
        Guid publicId,
        long submissionId,
        int clientId,
        string ipAddress,
        string userAgent)
    {
        var row = await GetAccessRowAsync(publicId);
        if (row is null || row.IsDeleted || !row.IsCurrent || row.ClientId != clientId
            || !row.EntityType.Equals("FORM_SUBMISSION", StringComparison.OrdinalIgnoreCase) || row.EntityId != submissionId)
            return (null, null, "Application file was not found.");
        var server = await GetStorageServerAsync(row.StorageServerId, true);
        if (server is null || !server.IsActive || !server.IsReadEnabled)
            return (null, null, "Attachment storage is currently unavailable.");
        await LogAccessAsync(row, "PUBLIC_PREVIEW", 0, ipAddress, userAgent);
        return (row, server, null);
    }

    public async Task<(bool Ok, string? Error)> PurgePublicFormFileAsync(
        Guid publicId,
        long submissionId,
        int clientId,
        string ipAddress,
        string userAgent,
        CancellationToken cancellationToken = default)
    {
        var row = await GetAccessRowAsync(publicId);
        if (row is null || row.IsDeleted || row.ClientId != clientId
            || !row.EntityType.Equals("FORM_SUBMISSION", StringComparison.OrdinalIgnoreCase) || row.EntityId != submissionId)
            return (false, "Application file was not found.");
        var server = await GetStorageServerAsync(row.StorageServerId, true);
        if (server is null) return (false, "Attachment storage is currently unavailable.");
        try
        {
            await storageService.DeleteAsync(server, row.StorageKey, cancellationToken);
        }
        catch (Exception exception)
        {
            logger.LogWarning(exception, "Public draft attachment {PublicId} could not be removed from storage.", publicId);
            return (false, "The uploaded file could not be removed from storage.");
        }
        await using var db = Connection();
        await db.OpenAsync(cancellationToken);
        await using var transaction = await db.BeginTransactionAsync(cancellationToken);
        await db.ExecuteAsync(@"UPDATE entity_attachments SET is_deleted=TRUE,is_current=FALSE,
deleted_by_user_id=NULL,deleted_at_utc=UTC_TIMESTAMP(6)
WHERE id=@Id AND is_deleted=FALSE", new { row.Id }, transaction);
        await WriteAuditAsync(db, transaction, row.Id, row.ClientId, row.EntityType, row.EntityId, "PUBLIC_REMOVE", null, true, "", ipAddress, userAgent, new { publicId, storedFilePurged = true });
        await transaction.CommitAsync(cancellationToken);
        return (true, null);
    }

    public async Task<(bool Ok, string? Error)> PurgeStorageServerFileAsync(
        long storageServerId,
        Guid publicId,
        AuthUser user,
        string ipAddress,
        string userAgent,
        CancellationToken cancellationToken = default)
        => await DeleteCoreAsync(publicId, user, ipAddress, userAgent, true, cancellationToken, true, storageServerId);

    public async Task<(AttachmentStorageServer? Item, string? Error)> SaveStorageServerAsync(AttachmentStorageServer item, AuthUser user)
    {
        item.ServerCode = NormalizeCode(item.ServerCode);
        item.ServerName = item.ServerName.Trim();
        item.AccountLabel = (item.AccountLabel ?? string.Empty).Trim();
        item.StorageType = NormalizeChoice(item.StorageType, ["LocalFileSystem", "MountedFileSystem", "HttpFileServer", GoogleDriveOAuthService.StorageType], "LocalFileSystem");
        item.BasePath = item.BasePath.Trim();
        item.ServiceUrl = item.ServiceUrl.Trim();
        item.WarningCapacityPercent = Math.Clamp(item.WarningCapacityPercent, 1, 100);
        if (string.IsNullOrWhiteSpace(item.ServerCode) || string.IsNullOrWhiteSpace(item.ServerName))
            return (null, "Server code and name are required.");
        if (item.StorageType == "HttpFileServer")
        {
            if (!Uri.TryCreate(item.ServiceUrl, UriKind.Absolute, out var remoteUri))
                return (null, "Enter a valid file server URL.");
            if (remoteUri.Scheme != Uri.UriSchemeHttps && !environment.IsDevelopment())
                return (null, "Remote file server must use HTTPS.");
        }
        if (item.StorageType is "LocalFileSystem" or "MountedFileSystem" && string.IsNullOrWhiteSpace(item.BasePath))
            return (null, "Storage folder path is required.");
        if (item.StorageType is "LocalFileSystem" or "MountedFileSystem")
        {
            try { _ = storageService.ResolveRoot(item); }
            catch (Exception exception) { return (null, exception.Message); }
        }
        if (item.IsDefaultWriteServer)
        {
            item.IsActive = true;
            item.IsWriteEnabled = true;
            item.IsReadEnabled = true;
        }

        if (item.Id > 0)
        {
            var existingServer = await GetStorageServerAsync(item.Id, true);
            if (existingServer is not null)
            {
                var googleWillLoseAccess = item.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase) &&
                                           !googleDrive.IsConnected(googleDrive.TryReadCredential(existingServer.Credential));
                var removesReadAccess = (existingServer.IsActive && (!item.IsActive || googleWillLoseAccess)) ||
                                        (existingServer.IsReadEnabled && (!item.IsReadEnabled || googleWillLoseAccess));
                var relocatesStorage = StorageLocationChanges(existingServer, item);
                if (removesReadAccess || relocatesStorage)
                {
                    var chatStorageBlock = await FrevoPilotStorageChangeBlockAsync(
                        existingServer,
                        "This storage server contains encrypted FrevoPilot chat history. Keep its current storage type and path active and read-enabled, or move the chats to another mount first.");
                    if (chatStorageBlock is not null) return (null, chatStorageBlock);
                }
            }
        }

        await using var db = Connection();
        await db.OpenAsync();
        await using var transaction = await db.BeginTransactionAsync();
        try
        {
            var existingStorage = item.Id > 0
                ? await db.QueryFirstOrDefaultAsync<ExistingStorageServerRow>(
                    "SELECT storage_type StorageType,credential_cipher_text CredentialCipherText FROM attachment_storage_servers WHERE id=@Id",
                    new { item.Id }, transaction)
                : null;
            var existingSecret = existingStorage is not null &&
                                 existingStorage.StorageType.Equals(item.StorageType, StringComparison.OrdinalIgnoreCase)
                ? existingStorage.CredentialCipherText
                : null;
            var submittedCredential = item.StorageType == GoogleDriveOAuthService.StorageType ? "" : item.Credential.Trim();
            var protectedCredential = string.IsNullOrWhiteSpace(submittedCredential) ? ProtectExistingStorageCredential(existingSecret) : credentialProtector.ProtectStorage(submittedCredential);
            var googleConnected = false;
            if (item.StorageType == GoogleDriveOAuthService.StorageType && !string.IsNullOrWhiteSpace(protectedCredential))
            {
                googleConnected = credentialProtector.TryUnprotectStorage(protectedCredential, out var credentialJson)
                                  && googleDrive.IsConnected(googleDrive.TryReadCredential(credentialJson));
            }
            if (item.StorageType == GoogleDriveOAuthService.StorageType && !googleConnected && string.IsNullOrWhiteSpace(protectedCredential))
            {
                item.IsActive = false;
                item.IsReadEnabled = false;
                item.IsWriteEnabled = false;
                item.IsDefaultWriteServer = false;
            }
            if (item.Id == 0)
                item.Id = await db.ExecuteScalarAsync<long>(@"INSERT INTO attachment_storage_servers
(server_code,server_name,account_label,storage_type,base_path,service_url,credential_cipher_text,is_read_enabled,is_write_enabled,is_default_write_server,priority,
maximum_capacity_bytes,warning_capacity_percent,is_active,created_by_user_id,updated_by_user_id)
VALUES (@ServerCode,@ServerName,@AccountLabel,@StorageType,@BasePath,@ServiceUrl,@CredentialCipherText,@IsReadEnabled,@IsWriteEnabled,@IsDefaultWriteServer,@Priority,
@MaximumCapacityBytes,@WarningCapacityPercent,@IsActive,@UserId,@UserId); SELECT LAST_INSERT_ID();",
                    new { item.ServerCode, item.ServerName, item.AccountLabel, item.StorageType, item.BasePath, item.ServiceUrl, CredentialCipherText = protectedCredential, item.IsReadEnabled, item.IsWriteEnabled, item.IsDefaultWriteServer, item.Priority, item.MaximumCapacityBytes, item.WarningCapacityPercent, item.IsActive, UserId = user.Id }, transaction);
            else
            {
                var linked = await db.ExecuteScalarAsync<long>("SELECT COUNT(*) FROM entity_attachments WHERE storage_server_id=@Id AND is_deleted=FALSE", new { item.Id }, transaction);
                if (linked > 0 && (!item.IsActive || !item.IsReadEnabled))
                {
                    await transaction.RollbackAsync();
                    return (null, "A storage server linked to existing files must remain active and read-enabled.");
                }
                await db.ExecuteAsync(@"UPDATE attachment_storage_servers SET server_code=@ServerCode,server_name=@ServerName,account_label=@AccountLabel,storage_type=@StorageType,base_path=@BasePath,
service_url=@ServiceUrl,credential_cipher_text=@CredentialCipherText,is_read_enabled=@IsReadEnabled,is_write_enabled=@IsWriteEnabled,
is_default_write_server=@IsDefaultWriteServer,priority=@Priority,maximum_capacity_bytes=@MaximumCapacityBytes,warning_capacity_percent=@WarningCapacityPercent,
is_active=@IsActive,updated_by_user_id=@UserId WHERE id=@Id",
                    new { item.Id, item.ServerCode, item.ServerName, item.AccountLabel, item.StorageType, item.BasePath, item.ServiceUrl, CredentialCipherText = protectedCredential, item.IsReadEnabled, item.IsWriteEnabled, item.IsDefaultWriteServer, item.Priority, item.MaximumCapacityBytes, item.WarningCapacityPercent, item.IsActive, UserId = user.Id }, transaction);
            }
            if (item.IsDefaultWriteServer)
                await db.ExecuteAsync("UPDATE attachment_storage_servers SET is_default_write_server=(id=@Id),updated_by_user_id=@UserId WHERE is_default_write_server=TRUE OR id=@Id", new { item.Id, UserId = user.Id }, transaction);
            var defaultCount = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attachment_storage_servers WHERE is_default_write_server=TRUE AND is_active=TRUE AND is_write_enabled=TRUE", transaction: transaction);
            if (defaultCount == 0)
            {
                await transaction.RollbackAsync();
                return (null, "At least one active default write server is required.");
            }
            await transaction.CommitAsync();
        }
        catch (MySqlException exception) when (exception.Number == 1062)
        {
            await transaction.RollbackAsync();
            return (null, "Storage server code already exists.");
        }
        return ((await GetStorageServersAsync()).FirstOrDefault(row => row.Id == item.Id), null);
    }

    public async Task<AttachmentStorageHealthResult> TestStorageServerAsync(long id)
    {
        var server = await GetStorageServerAsync(id, true);
        if (server is null) return new AttachmentStorageHealthResult { Healthy = false, Status = "Not found", Message = "Storage server was not found." };
        var result = await storageService.TestAsync(server, CancellationToken.None);
        await using var db = Connection();
        await db.OpenAsync();
        await db.ExecuteAsync(@"UPDATE attachment_storage_servers SET last_health_check_at_utc=UTC_TIMESTAMP(6),last_health_check_status=@Status,
last_health_check_message=@Message WHERE id=@Id", new { Id = id, result.Status, result.Message });
        return result;
    }

    public async Task<(AttachmentStorageServer? Item, string? Error)> EnsureGoogleDriveStorageServerAsync(long? requestedId, AuthUser user)
    {
        var servers = (await GetStorageServersAsync()).ToList();
        if (requestedId.HasValue)
        {
            var requested = servers.FirstOrDefault(server => server.Id == requestedId.Value);
            if (requested is null) return (null, "Storage server was not found.");
            return requested.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase)
                ? (requested, null)
                : (null, "The selected storage server is not a Google Drive connection.");
        }

        var existing = servers
            .Where(server => server.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase))
            .OrderByDescending(server => server.IsDefaultWriteServer)
            .ThenBy(server => server.Id)
            .FirstOrDefault();
        if (existing is not null) return (existing, null);

        await using var db = Connection();
        await db.OpenAsync();
        try
        {
            var id = await db.ExecuteScalarAsync<long>(@"INSERT INTO attachment_storage_servers
(server_code,server_name,storage_type,base_path,service_url,credential_cipher_text,is_read_enabled,is_write_enabled,is_default_write_server,priority,
maximum_capacity_bytes,warning_capacity_percent,is_active,last_health_check_status,last_health_check_message,created_by_user_id,updated_by_user_id)
VALUES ('GOOGLE_DRIVE','Google Drive',@StorageType,'','',NULL,FALSE,FALSE,FALSE,50,NULL,85,FALSE,'Not configured',
'Upload a Google Web OAuth client JSON to configure Drive storage.',@UserId,@UserId);
SELECT LAST_INSERT_ID();", new { StorageType = GoogleDriveOAuthService.StorageType, UserId = user.Id });
            return ((await GetStorageServersAsync()).FirstOrDefault(server => server.Id == id), null);
        }
        catch (MySqlException exception) when (exception.Number == 1062)
        {
            var concurrent = (await GetStorageServersAsync()).FirstOrDefault(server =>
                server.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase));
            return concurrent is not null
                ? (concurrent, null)
                : (null, "The reserved GOOGLE_DRIVE storage code is already used by another server.");
        }
    }

    public async Task<(GoogleDriveCredential? Credential, string? Error)> GetGoogleDriveCredentialAsync(long id)
    {
        var server = await GetStorageServerAsync(id, true);
        if (server is null) return (null, "Storage server was not found.");
        if (!server.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase))
            return (null, "The selected storage server is not a Google Drive connection.");
        return (googleDrive.TryReadCredential(server.Credential), null);
    }

    public async Task<(AttachmentStorageServer? Item, string? Error)> ConfigureGoogleDriveOAuthAsync(
        long id,
        GoogleDriveOAuthClient oauthClient,
        AuthUser user)
    {
        var currentServer = await GetStorageServerAsync(id, true);
        if (currentServer is not null &&
            currentServer.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase))
        {
            var currentCredential = googleDrive.TryReadCredential(currentServer.Credential);
            var currentClient = googleDrive.TryResolveOAuthClient(currentCredential);
            var currentUsesSubmittedClientId = currentClient is not null &&
                                               currentClient.ClientId.Equals(oauthClient.ClientId, StringComparison.Ordinal);
            // Uploading OAuth configuration is the recovery path when a legacy
            // credential can no longer be decrypted. Only guard an actual,
            // currently readable connection here; the callback later proves
            // that the replacement can access the same Drive folder.
            var wouldReplaceClientOrRemoveAccess = googleDrive.IsConnected(currentCredential) && !currentUsesSubmittedClientId;
            if (wouldReplaceClientOrRemoveAccess && GoogleStorageMayContainData(currentServer, currentCredential))
            {
                var chatStorageBlock = await FrevoPilotStorageChangeBlockAsync(
                    currentServer,
                    "This Google Drive contains encrypted FrevoPilot chat history. Keep the same OAuth client and reconnect the existing account before changing its OAuth setup.");
                if (chatStorageBlock is not null) return (null, chatStorageBlock);
            }
        }

        await using var db = Connection();
        await db.OpenAsync();
        await using var transaction = await db.BeginTransactionAsync();
        var row = await db.QueryFirstOrDefaultAsync<GoogleDriveConfigurationRow>(@"SELECT s.id Id,s.storage_type StorageType,
s.credential_cipher_text CredentialCipherText,s.is_default_write_server IsDefaultWriteServer,
(SELECT COUNT(*) FROM entity_attachments a WHERE a.storage_server_id=s.id AND a.is_deleted=FALSE) LinkedAttachmentCount
FROM attachment_storage_servers s WHERE s.id=@Id FOR UPDATE;",
            new { Id = id }, transaction);
        if (row is null || !row.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase))
        {
            await transaction.RollbackAsync();
            return (null, "Google Drive storage server was not found.");
        }

        GoogleDriveCredential? credential = null;
        var credentialJson = "";
        if (!string.IsNullOrWhiteSpace(row.CredentialCipherText))
            credentialProtector.TryUnprotectStorage(row.CredentialCipherText, out credentialJson);
        if (!string.IsNullOrWhiteSpace(credentialJson)) credential = googleDrive.TryReadCredential(credentialJson);
        var existingClient = googleDrive.TryResolveOAuthClient(credential);
        var sameClientId = existingClient is not null &&
                           existingClient.ClientId.Equals(oauthClient.ClientId, StringComparison.Ordinal);
        if (row.LinkedAttachmentCount > 0 && existingClient is not null && !sameClientId)
        {
            await transaction.RollbackAsync();
            return (null, "This Google Drive OAuth client is linked to existing attachments. Upload credentials for the same Google OAuth client_id; switching client IDs would make those files unreadable.");
        }

        credential ??= new GoogleDriveCredential();
        if (!sameClientId)
            ClearGoogleDriveConnection(credential);
        credential.OAuthClientId = oauthClient.ClientId;
        credential.OAuthClientSecret = oauthClient.ClientSecret;

        var remainsConnected = googleDrive.IsConnected(credential);
        if (!remainsConnected && row.IsDefaultWriteServer)
        {
            var replacementId = await db.ExecuteScalarAsync<long?>(@"SELECT id FROM attachment_storage_servers
WHERE id<>@Id AND is_active=TRUE AND is_write_enabled=TRUE ORDER BY priority,id LIMIT 1 FOR UPDATE;",
                new { Id = id }, transaction);
            if (!replacementId.HasValue)
            {
                await transaction.RollbackAsync();
                return (null, "Configure another active write server before changing the OAuth client for the default Google Drive.");
            }
            await db.ExecuteAsync("UPDATE attachment_storage_servers SET is_default_write_server=TRUE,updated_by_user_id=@UserId WHERE id=@Id",
                new { Id = replacementId.Value, UserId = user.Id }, transaction);
        }

        var protectedCredential = credentialProtector.ProtectStorage(googleDrive.SerializeCredential(credential));
        if (remainsConnected)
        {
            await db.ExecuteAsync(@"UPDATE attachment_storage_servers SET credential_cipher_text=@CredentialCipherText,
updated_by_user_id=@UserId WHERE id=@Id;",
                new { Id = id, CredentialCipherText = protectedCredential, UserId = user.Id }, transaction);
        }
        else
        {
            await db.ExecuteAsync(@"UPDATE attachment_storage_servers SET credential_cipher_text=@CredentialCipherText,
is_read_enabled=FALSE,is_write_enabled=FALSE,is_default_write_server=FALSE,is_active=FALSE,
last_health_check_at_utc=NULL,last_health_check_status='Ready to connect',
last_health_check_message='OAuth client configured. Connect a Google account to activate Drive storage.',
updated_by_user_id=@UserId WHERE id=@Id;",
                new { Id = id, CredentialCipherText = protectedCredential, UserId = user.Id }, transaction);
        }
        await transaction.CommitAsync();
        return ((await GetStorageServersAsync()).FirstOrDefault(server => server.Id == id), null);
    }

    public async Task<(AttachmentStorageServer? Item, string? Error)> CompleteGoogleDriveConnectionAsync(
        GoogleDriveAuthorizationResult authorization)
    {
        var currentServer = await GetStorageServerAsync(authorization.StorageServerId, true);
        if (currentServer is not null &&
            currentServer.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase))
        {
            var currentCredential = googleDrive.TryReadCredential(currentServer.Credential);
            if (googleDrive.IsConnected(currentCredential) &&
                GoogleStorageMayContainData(currentServer, currentCredential) &&
                !SameGoogleConnection(currentCredential, authorization.Credential))
            {
                var chatStorageBlock = await FrevoPilotStorageChangeBlockAsync(
                    currentServer,
                    "This Google Drive contains encrypted FrevoPilot chat history. Reconnect the same Google account, OAuth client, and Drive folder, or move the chats before switching the connection.");
                if (chatStorageBlock is not null) return (null, chatStorageBlock);
            }
        }

        await using var db = Connection();
        await db.OpenAsync();
        await using var transaction = await db.BeginTransactionAsync();
        var row = await db.QueryFirstOrDefaultAsync<GoogleDriveConnectRow>(@"SELECT s.id Id,s.storage_type StorageType,s.base_path BasePath,
s.service_url ServiceUrl,s.credential_cipher_text CredentialCipherText,
(SELECT COUNT(*) FROM entity_attachments a WHERE a.storage_server_id=s.id AND a.is_deleted=FALSE) LinkedAttachmentCount
FROM attachment_storage_servers s WHERE s.id=@Id FOR UPDATE;",
            new { Id = authorization.StorageServerId }, transaction);
        if (row is null || !row.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase))
        {
            await transaction.RollbackAsync();
            return (null, "Google Drive storage server was not found.");
        }

        GoogleDriveCredential? existingCredential = null;
        var existingCredentialJson = "";
        if (!string.IsNullOrWhiteSpace(row.CredentialCipherText))
            credentialProtector.TryUnprotectStorage(row.CredentialCipherText, out existingCredentialJson);
        if (!string.IsNullOrWhiteSpace(existingCredentialJson)) existingCredential = googleDrive.TryReadCredential(existingCredentialJson);
        var existingClient = googleDrive.TryResolveOAuthClient(existingCredential);
        if (row.LinkedAttachmentCount > 0 && existingClient is not null &&
            !existingClient.ClientId.Equals(authorization.Credential.OAuthClientId, StringComparison.Ordinal))
        {
            await transaction.RollbackAsync();
            return (null, "The Google OAuth client_id cannot be changed while existing attachments use this Drive storage.");
        }
        if (!string.IsNullOrWhiteSpace(row.BasePath) &&
            !row.BasePath.Equals(authorization.Credential.FolderId, StringComparison.Ordinal))
        {
            await transaction.RollbackAsync();
            return (null, "The selected Google account cannot access the existing HRMS Drive folder. Reconnect the same Google account and OAuth client so existing files remain available.");
        }
        if (row.LinkedAttachmentCount > 0 &&
            googleDrive.IsConnected(existingCredential) &&
            !SameGoogleAccount(existingCredential!, authorization.Credential))
        {
            await transaction.RollbackAsync();
            return (null, "This Google Drive contains existing HRMS attachments. Reconnect the same Google account; switching accounts would make those files unreadable.");
        }

        if (!googleDrive.IsConnected(existingCredential) && !string.IsNullOrWhiteSpace(row.BasePath))
        {
            var recoveredServer = new AttachmentStorageServer
            {
                ServerCode = "GOOGLE_DRIVE_RECOVERY",
                StorageType = GoogleDriveOAuthService.StorageType,
                BasePath = authorization.Credential.FolderId,
                ServiceUrl = authorization.FolderUrl,
                Credential = authorization.CredentialJson
            };
            var recoveryError = await VerifyFrevoPilotStorageAccessAsync(recoveredServer);
            if (recoveryError is not null)
            {
                await transaction.RollbackAsync();
                return (null, recoveryError);
            }
        }

        var protectedCredential = credentialProtector.ProtectStorage(authorization.CredentialJson);
        await db.ExecuteAsync(@"UPDATE attachment_storage_servers
SET is_default_write_server=FALSE,updated_by_user_id=@UserId
WHERE is_default_write_server=TRUE AND id<>@Id;",
            new { Id = authorization.StorageServerId, UserId = authorization.ActorUserId }, transaction);
        await db.ExecuteAsync(@"UPDATE attachment_storage_servers SET
storage_type=@StorageType,base_path=@FolderId,service_url=@FolderUrl,credential_cipher_text=@CredentialCipherText,
account_label=@AccountLabel,
is_read_enabled=TRUE,is_write_enabled=TRUE,is_default_write_server=TRUE,is_active=TRUE,
last_health_check_at_utc=UTC_TIMESTAMP(6),last_health_check_status='Healthy',
last_health_check_message=@HealthMessage,updated_by_user_id=@UserId
WHERE id=@Id;",
            new
            {
                Id = authorization.StorageServerId,
                StorageType = GoogleDriveOAuthService.StorageType,
                FolderId = authorization.Credential.FolderId,
                authorization.FolderUrl,
                CredentialCipherText = protectedCredential,
                AccountLabel = authorization.Credential.AccountEmail,
                HealthMessage = $"Connected to Google Drive folder '{authorization.Credential.FolderName}' for {authorization.Credential.AccountEmail}.".Trim(),
                UserId = authorization.ActorUserId
            }, transaction);
        await transaction.CommitAsync();
        return ((await GetStorageServersAsync()).FirstOrDefault(server => server.Id == authorization.StorageServerId), null);
    }

    public async Task<(GoogleDriveConnectionStatus? Status, string? Error)> GetGoogleDriveConnectionStatusAsync(long id)
    {
        var server = await GetStorageServerAsync(id, true);
        if (server is null) return (null, "Storage server was not found.");
        if (!server.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase))
            return (null, "The selected storage server is not a Google Drive connection.");
        var credential = googleDrive.TryReadCredential(server.Credential);
        var oauthConfigured = googleDrive.HasOAuthClientConfiguration(credential);
        var connected = googleDrive.IsConnected(credential);
        return (new GoogleDriveConnectionStatus
        {
            StorageServerId = server.Id,
            GoogleOAuthConfigured = oauthConfigured,
            Connected = connected,
            ConnectionStatus = googleDrive.ConnectionStatus(credential),
            AccountEmail = credential?.AccountEmail ?? "",
            AccountName = credential?.AccountName ?? "",
            FolderName = credential?.FolderName ?? "",
            FolderUrl = connected ? GoogleDriveOAuthService.FolderUrl(credential!.FolderId) : "",
            IsDefaultWriteServer = server.IsDefaultWriteServer,
            Healthy = server.LastHealthCheckStatus.Equals("Healthy", StringComparison.OrdinalIgnoreCase),
            ConnectedAtUtc = connected ? credential!.ConnectedAtUtc : null
        }, null);
    }

    public async Task<(bool Ok, string? Error)> DisconnectGoogleDriveAsync(long id, AuthUser user)
    {
        var currentServer = await GetStorageServerAsync(id, true);
        if (currentServer is not null &&
            currentServer.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase))
        {
            var currentCredential = googleDrive.TryReadCredential(currentServer.Credential);
            if (GoogleStorageMayContainData(currentServer, currentCredential))
            {
                var chatStorageBlock = await FrevoPilotStorageChangeBlockAsync(
                    currentServer,
                    "Google Drive cannot be disconnected because encrypted FrevoPilot chat history is stored there. Move the chats to another mount first.");
                if (chatStorageBlock is not null) return (false, chatStorageBlock);
            }
        }

        await using var db = Connection();
        await db.OpenAsync();
        await using var transaction = await db.BeginTransactionAsync();
        var row = await db.QueryFirstOrDefaultAsync<GoogleDriveDisconnectRow>(@"SELECT s.id Id,s.storage_type StorageType,
s.is_default_write_server IsDefaultWriteServer,s.credential_cipher_text CredentialCipherText,
(SELECT COUNT(*) FROM entity_attachments a WHERE a.storage_server_id=s.id AND a.is_deleted=FALSE) LinkedAttachmentCount
FROM attachment_storage_servers s WHERE s.id=@Id FOR UPDATE;",
            new { Id = id }, transaction);
        if (row is null || !row.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase))
        {
            await transaction.RollbackAsync();
            return (false, "Google Drive storage server was not found.");
        }
        if (row.LinkedAttachmentCount > 0)
        {
            await transaction.RollbackAsync();
            return (false, "Google Drive cannot be disconnected because existing attachments still use it. Reconnect the same account instead.");
        }

        if (row.IsDefaultWriteServer)
        {
            var replacementId = await db.ExecuteScalarAsync<long?>(@"SELECT id FROM attachment_storage_servers
WHERE id<>@Id AND is_active=TRUE AND is_write_enabled=TRUE ORDER BY priority,id LIMIT 1 FOR UPDATE;",
                new { Id = id }, transaction);
            if (!replacementId.HasValue)
            {
                await transaction.RollbackAsync();
                return (false, "Configure another active write server before disconnecting the default Google Drive.");
            }
            await db.ExecuteAsync("UPDATE attachment_storage_servers SET is_default_write_server=TRUE,updated_by_user_id=@UserId WHERE id=@Id",
                new { Id = replacementId.Value, UserId = user.Id }, transaction);
        }

        GoogleDriveCredential? credential = null;
        var credentialJson = "";
        if (!string.IsNullOrWhiteSpace(row.CredentialCipherText))
            credentialProtector.TryUnprotectStorage(row.CredentialCipherText, out credentialJson);
        if (!string.IsNullOrWhiteSpace(credentialJson)) credential = googleDrive.TryReadCredential(credentialJson);
        credential ??= new GoogleDriveCredential();
        ClearGoogleDriveConnection(credential);
        var storedOAuthConfiguration = !string.IsNullOrWhiteSpace(credential.OAuthClientId) &&
                                       !string.IsNullOrWhiteSpace(credential.OAuthClientSecret);
        var protectedCredential = storedOAuthConfiguration
            ? credentialProtector.ProtectStorage(googleDrive.SerializeCredential(credential))
            : null;
        var connectionStatus = googleDrive.HasOAuthClientConfiguration(credential) ? "Ready to connect" : "Not configured";
        var statusMessage = connectionStatus == "Ready to connect"
            ? "Google account disconnected. OAuth client is ready for another connection."
            : "Google account disconnected. Upload a Google Web OAuth client JSON before reconnecting.";

        await db.ExecuteAsync(@"UPDATE attachment_storage_servers SET credential_cipher_text=@CredentialCipherText,base_path='',service_url='',
is_read_enabled=FALSE,is_write_enabled=FALSE,is_default_write_server=FALSE,is_active=FALSE,
last_health_check_at_utc=UTC_TIMESTAMP(6),last_health_check_status=@ConnectionStatus,
last_health_check_message=@StatusMessage,updated_by_user_id=@UserId WHERE id=@Id;",
            new { Id = id, CredentialCipherText = protectedCredential, ConnectionStatus = connectionStatus, StatusMessage = statusMessage, UserId = user.Id }, transaction);
        await transaction.CommitAsync();
        return (true, null);
    }

    public async Task<IEnumerable<EntityAttachment>> GetAttachmentsAsync(string entityType, long entityId, AuthUser user)
    {
        entityType = NormalizeCode(entityType);
        var collectedDocuments = entityType == "CANDIDATE" ? await CandidateDocumentCollectionAttachmentsAsync(entityId, user) : [];
        var clientId = await GetEntityClientIdAsync(entityType, entityId);
        if (clientId is null || !await CanReadEntityAsync(user, entityType, entityId, clientId.Value)) return collectedDocuments;
        var ownerOnly = await IsEntityOwnerAsync(user, entityType, entityId);
        await using var db = Connection();
        await db.OpenAsync();
        var legacy = await db.QueryAsync<EntityAttachment>($@"{AttachmentSelect}
WHERE a.client_id=@ClientId AND a.entity_type=@EntityType AND a.entity_id=@EntityId AND a.is_current=TRUE AND a.is_deleted=FALSE
AND (@OwnerOnly=FALSE OR f.owner_can_view=TRUE)
ORDER BY f.display_order,a.uploaded_at_utc DESC;", new { ClientId = clientId.Value, EntityType = entityType, EntityId = entityId, OwnerOnly = ownerOnly });
        var visibleLegacy = new List<EntityAttachment>();
        foreach (var attachment in legacy)
            if (await DocumentCollectionAccessAsync(attachment, user) is null) visibleLegacy.Add(attachment);
        return visibleLegacy.Concat(collectedDocuments);
    }

    public async Task<(EntityAttachment? Attachment, string? Error)> UploadAsync(AttachmentUploadMetadata metadata, IFormFile file, AuthUser user, string ipAddress, string userAgent, CancellationToken cancellationToken, bool restoreMissingContent = false)
    {
        metadata.EntityType = NormalizeCode(metadata.EntityType ?? "");
        metadata.DocumentNumber = metadata.DocumentNumber?.Trim() ?? "";
        ipAddress ??= "";
        userAgent ??= "";
        var clientId = await GetEntityClientIdAsync(metadata.EntityType, metadata.EntityId);
        if (clientId is null) return (null, "Target record was not found.");
        var configurationRow = await GetEffectiveConfigurationByIdAsync(metadata.FieldConfigurationId, clientId.Value);
        if (configurationRow is null) return (null, "Attachment field configuration is inactive or not applicable.");
        if (!await CanUploadEntityAsync(user, metadata.EntityType, metadata.EntityId, clientId.Value, configurationRow))
            return (null, "You are not allowed to upload this attachment.");
        if (IsSelfProfileWrite(user, metadata.EntityType, metadata.EntityId))
        {
            await using var editDb = Connection(); await editDb.OpenAsync();
            if (!(await EssMssRepository.ProfileEditAccessAsync(editDb, (int)metadata.EntityId)).CanEdit)
                return (null, "Your profile is locked. Request edit access before uploading documents.");
        }
        var validationError = ValidateMetadata(configurationRow, metadata, file);
        if (validationError is not null) return (null, validationError);

        var inspection = await InspectFileAsync(file, cancellationToken);
        if (!inspection.Ok) return (null, inspection.Error);
        var allowedExtensions = ReadJsonList(configurationRow.AllowedExtensionsJson);
        var extension = Path.GetExtension(file.FileName).TrimStart('.').ToLowerInvariant();
        if (!allowedExtensions.Contains(extension, StringComparer.OrdinalIgnoreCase))
            return (null, $"File type .{extension} is not allowed. Allowed: {string.Join(", ", allowedExtensions.Select(value => $".{value}"))}.");
        var allowedMimeTypes = ReadJsonList(configurationRow.AllowedMimeTypesJson);
        if (allowedMimeTypes.Count > 0 && !allowedMimeTypes.Contains(inspection.DetectedMimeType, StringComparer.OrdinalIgnoreCase))
            return (null, $"Detected file type {inspection.DetectedMimeType} is not allowed.");

        if (IsSelfProfileWrite(user, metadata.EntityType, metadata.EntityId))
        {
            var documents = await GetEmployeeProfileDocumentsForUploadAsync(user);
            var existing = documents?.Attachments.Where(document => document.DisplayFieldConfigurationId == configurationRow.Id).ToArray() ?? [];
            var identical = existing.FirstOrDefault(document => document.Sha256Hash.Equals(inspection.Sha256Hash, StringComparison.OrdinalIgnoreCase));
            if (identical is not null)
            {
                var visible = await GetEmployeeProfileDocumentsAsync(user);
                return visible?.Attachments.Any(document => document.PublicId == identical.PublicId) == true
                    ? (identical, null) : (null, "This document is already available. Contact HR if it needs correction.");
            }
            var combinedError = ValidateEmployeeDocumentUpload(configurationRow, existing, file.Length);
            if (combinedError is not null) return (null, combinedError);
        }

        // A repeated upload of the exact same document to the same field is idempotent.
        // This is especially important for rerunnable bulk resume intake: candidate
        // identity and the current resume both remain single records.
        await using (var duplicateDb = Connection())
        {
            await duplicateDb.OpenAsync(cancellationToken);
            var duplicateId = await duplicateDb.ExecuteScalarAsync<long?>(@"SELECT id FROM entity_attachments
WHERE client_id=@ClientId AND entity_type=@EntityType AND entity_id=@EntityId
  AND field_configuration_id=@FieldId AND sha256_hash=@Sha256Hash
  AND is_current=TRUE AND is_deleted=FALSE
ORDER BY id DESC LIMIT 1", new
            {
                ClientId = clientId.Value,
                metadata.EntityType,
                metadata.EntityId,
                FieldId = configurationRow.Id,
                inspection.Sha256Hash
            });
            if (duplicateId.HasValue)
            {
                var duplicate = await GetAttachmentByIdAsync(duplicateId.Value);
                if (!restoreMissingContent || duplicate is null) return (duplicate, null);
                // Recovery must not deduplicate against metadata whose original bytes were lost.
                var duplicateServer = await GetStorageServerAsync(duplicate.StorageServerId, true);
                if (duplicateServer is null || !duplicateServer.IsActive || !duplicateServer.IsReadEnabled)
                    return (null, "The existing attachment storage could not be checked.");
                try
                {
                    await using var existingFile = await storageService.OpenReadAsync(duplicateServer, duplicate.StorageKey, cancellationToken);
                    return (duplicate, null);
                }
                catch (FileNotFoundException) { /* Write a new version through the configured write storage. */ }
            }
        }

        var publicId = Guid.NewGuid();
        var storedFileName = $"{Guid.NewGuid():N}.{extension}";
        var requestedStorageKey = BuildStorageKey(clientId.Value, metadata.EntityType, metadata.EntityId, configurationRow.AttributeCode, storedFileName);
        var writeResult = await WriteWithFailoverAsync(file, requestedStorageKey, cancellationToken);
        if (writeResult.Server is null) return (null, writeResult.Error);
        var server = writeResult.Server;
        var storageKey = writeResult.StorageKey;

        try
        {
            await using var db = Connection();
            await db.OpenAsync();
            await using var transaction = await db.BeginTransactionAsync();
            if(metadata.EntityType=="EMPLOYEE_COMMUNICATION_DRAFT")
            {
                var editableDraft=await db.ExecuteScalarAsync<long?>("SELECT Id FROM employee_communication_drafts WHERE Id=@Id AND ClientId=@ClientId AND CreatedByUserId=@Actor AND Status='Draft' FOR UPDATE",new{Id=metadata.EntityId,ClientId=clientId.Value,Actor=user.Id},transaction);
                if(!editableDraft.HasValue)throw new InvalidOperationException("This email attachment draft was already sent or is no longer editable. Open a new draft before uploading.");
            }
            var currentMasterId = await db.ExecuteScalarAsync<long?>("SELECT attachment_attribute_id FROM attachment_field_configurations WHERE id=@Id", new { Id = configurationRow.Id }, transaction);
            if (currentMasterId.HasValue)
                await db.ExecuteScalarAsync<long?>("SELECT id FROM attachment_attributes WHERE id=@Id LOCK IN SHARE MODE", new { Id = currentMasterId.Value }, transaction);
            // Configuration may have been consolidated while the file was being
            // inspected/stored. Lock and use the current master before writing
            // its reference; the saved storage key remains valid as written.
            var currentConfiguration = await db.QuerySingleOrDefaultAsync<AttachmentFieldConfiguration>(ConfigurationSelect + @"
WHERE f.id=@Id AND f.client_id IN(0,@ClientId) AND a.client_id IN(0,@ClientId)
AND f.is_active=TRUE AND a.is_active=TRUE
AND (f.effective_from_utc IS NULL OR f.effective_from_utc<=UTC_TIMESTAMP(6))
AND (f.effective_until_utc IS NULL OR f.effective_until_utc>=UTC_TIMESTAMP(6)) LOCK IN SHARE MODE",
                new { Id = configurationRow.Id, ClientId = clientId.Value }, transaction);
            var currentError = currentConfiguration is null ? "Document configuration changed. Please refresh and upload again."
                : ValidateMetadata(currentConfiguration, metadata, file);
            if (currentConfiguration is not null && (currentError is not null
                || !ReadJsonList(currentConfiguration.AllowedExtensionsJson).Contains(extension, StringComparer.OrdinalIgnoreCase)
                || ReadJsonList(currentConfiguration.AllowedMimeTypesJson) is var currentMimeTypes && currentMimeTypes.Count > 0 && !currentMimeTypes.Contains(inspection.DetectedMimeType, StringComparer.OrdinalIgnoreCase)
                || !await CanUploadEntityAsync(user, metadata.EntityType, metadata.EntityId, clientId.Value, currentConfiguration)))
                currentError ??= "This file is no longer permitted by the current document configuration.";
            if (currentConfiguration is null || currentError is not null)
            {
                await transaction.RollbackAsync();
                await storageService.DeleteAsync(server, storageKey, cancellationToken);
                return (null, currentError);
            }
            configurationRow = currentConfiguration;
            if (IsSelfProfileWrite(user, metadata.EntityType, metadata.EntityId))
            {
                await db.ExecuteScalarAsync<int>("SELECT Id FROM employees WHERE Id=@Id FOR UPDATE", new { Id = metadata.EntityId }, transaction);
                if (!(await EssMssRepository.ProfileEditAccessAsync(db, (int)metadata.EntityId, transaction)).CanEdit)
                {
                    await transaction.RollbackAsync();
                    await storageService.DeleteAsync(server, storageKey, cancellationToken);
                    return (null, "Your profile is locked. Request edit access before uploading documents.");
                }
                var documents = await LoadEmployeeProfileDocumentsAsync(db, transaction, user, includeHiddenAttachments: true);
                var field = documents?.Configurations.SingleOrDefault(item => item.Id == configurationRow.Id && item.OwnerCanUpload);
                var combined = documents?.Attachments.Where(document => document.DisplayFieldConfigurationId == configurationRow.Id).ToArray() ?? [];
                var combinedError = field is null ? "Document configuration changed. Please refresh and upload again."
                    : ValidateEmployeeDocumentUpload(field, combined, file.Length);
                if (combinedError is not null)
                {
                    await transaction.RollbackAsync();
                    await storageService.DeleteAsync(server, storageKey, cancellationToken);
                    return (null, combinedError);
                }
            }
            var current = (await db.QueryAsync<EntityAttachment>("SELECT id Id,version_number VersionNumber,file_size_bytes FileSizeBytes FROM entity_attachments WHERE client_id=@ClientId AND entity_type=@EntityType AND entity_id=@EntityId AND field_configuration_id=@FieldId AND is_current=TRUE AND is_deleted=FALSE FOR UPDATE",
                new { ClientId = clientId.Value, EntityType = metadata.EntityType, EntityId = metadata.EntityId, FieldId = configurationRow.Id }, transaction)).ToList();
            var isOwner = metadata.EntityType == "EMPLOYEE" && user.EmployeeId == metadata.EntityId;
            if (isOwner && !configurationRow.AllowMultiple && current.Count > 0 && !configurationRow.OwnerCanReplace)
            {
                await transaction.RollbackAsync();
                await storageService.DeleteAsync(server, storageKey, cancellationToken);
                return (null, "You are not allowed to replace this attachment.");
            }
            if (!configurationRow.AllowMultiple && current.Count > 0 && !configurationRow.VersioningEnabled)
            {
                await transaction.RollbackAsync();
                await storageService.DeleteAsync(server, storageKey, cancellationToken);
                return (null, "This field already has a file and replacement/versioning is disabled.");
            }
            if (configurationRow.AllowMultiple && current.Count >= configurationRow.MaximumFileCount)
            {
                await transaction.RollbackAsync();
                await storageService.DeleteAsync(server, storageKey, cancellationToken);
                return (null, $"Maximum {configurationRow.MaximumFileCount} files are allowed.");
            }
            var totalSize = current.Sum(row => row.FileSizeBytes) + file.Length;
            if (configurationRow.MaximumTotalSizeBytes.HasValue && totalSize > configurationRow.MaximumTotalSizeBytes.Value)
            {
                await transaction.RollbackAsync();
                await storageService.DeleteAsync(server, storageKey, cancellationToken);
                return (null, $"Combined file size must not exceed {FormatBytes(configurationRow.MaximumTotalSizeBytes.Value)}.");
            }
            var version = current.Count == 0 ? 1 : current.Max(row => row.VersionNumber) + 1;
            if (!configurationRow.AllowMultiple && current.Count > 0)
                await db.ExecuteAsync("UPDATE entity_attachments SET is_current=FALSE WHERE id IN @Ids", new { Ids = current.Select(row => row.Id).ToArray() }, transaction);
            var verificationStatus = configurationRow.RequiresVerification ? "Pending" : "NotRequired";
            var id = await db.ExecuteScalarAsync<long>(@"INSERT INTO entity_attachments
(public_id,client_id,attachment_attribute_id,field_configuration_id,storage_server_id,entity_type,entity_id,original_file_name,stored_file_name,storage_key,
file_extension,declared_mime_type,detected_mime_type,file_size_bytes,sha256_hash,version_number,document_number,issue_date,expiry_date,verification_status,
uploaded_by_user_id)
VALUES (@PublicId,@ClientId,@AttributeId,@FieldId,@StorageServerId,@EntityType,@EntityId,@OriginalFileName,@StoredFileName,@StorageKey,
@Extension,@DeclaredMimeType,@DetectedMimeType,@FileSizeBytes,@Sha256Hash,@VersionNumber,@DocumentNumber,@IssueDate,@ExpiryDate,@VerificationStatus,@UserId);
SELECT LAST_INSERT_ID();", new
            {
                PublicId = publicId.ToString(),
                ClientId = clientId.Value,
                AttributeId = configurationRow.AttachmentAttributeId,
                FieldId = configurationRow.Id,
                StorageServerId = server.Id,
                metadata.EntityType,
                metadata.EntityId,
                OriginalFileName = SafeDisplayFileName(file.FileName),
                StoredFileName = storedFileName,
                StorageKey = storageKey,
                Extension = extension,
                DeclaredMimeType = file.ContentType ?? "",
                inspection.DetectedMimeType,
                FileSizeBytes = file.Length,
                inspection.Sha256Hash,
                VersionNumber = version,
                metadata.DocumentNumber,
                metadata.IssueDate,
                metadata.ExpiryDate,
                VerificationStatus = verificationStatus,
                UserId = user.Id
            }, transaction);
            await WriteAuditAsync(db, transaction, id, clientId.Value, metadata.EntityType, metadata.EntityId, "UPLOAD", user.Id, true, "", ipAddress, userAgent, new { publicId, configurationRow.FieldKey, server.ServerCode, file.Length });
            await transaction.CommitAsync();
            return (await GetAttachmentByIdAsync(id), null);
        }
        catch
        {
            await storageService.DeleteAsync(server, storageKey, cancellationToken);
            throw;
        }
    }

    public async Task<(EntityAttachment? Attachment, AttachmentStorageServer? Server, string? Error)> GetForContentAsync(Guid publicId, AuthUser user, string action, string ipAddress, string userAgent)
    {
        var row = await GetAccessRowAsync(publicId);
        if (row is null || row.IsDeleted) return (null, null, "Attachment was not found.");
        var historicalMailAccess=!row.IsCurrent&&await CanReadHistoricalRecruitmentMailAttachmentAsync(user,row.Id,row.ClientId);
        if(!row.IsCurrent&&!historicalMailAccess)return (null,null,"Attachment was not found.");
        var isOwner = await IsEntityOwnerAsync(user, row.EntityType, row.EntityId);
        var collectionAccess = await DocumentCollectionAccessAsync(row, user);
        var employeeJoiningAccess = await CanReadEmployeeJoiningDocumentAsync(row, user);
        if (!(historicalMailAccess || employeeJoiningAccess || !await RequiresEmployeeJoiningDocumentAccessAsync(user, row)
            && (collectionAccess ?? await CanReadEntityAsync(user, row.EntityType, row.EntityId, row.ClientId, row.Id))) || (isOwner && !row.OwnerCanView))
        {
            await LogFailedAccessAsync(row, action, user.Id, "Access denied.", ipAddress, userAgent);
            return (null, null, "Attachment was not found.");
        }
        var server = await GetStorageServerAsync(row.StorageServerId, true);
        if (server is null || !server.IsActive || !server.IsReadEnabled) return (null, null, "Attachment storage is currently unavailable.");
        await LogAccessAsync(row, action, user.Id, ipAddress, userAgent);
        return (row, server, null);
    }

    // Called only after normal attachment authorization, and only when the original cannot be read.
    // Bind to the exact active attachment/candidate; never substitute another version's text.
    public async Task<string?> ReadSavedResumeTextAsync(EntityAttachment attachment, CancellationToken cancellationToken)
    {
        if (!attachment.EntityType.Equals("CANDIDATE", StringComparison.OrdinalIgnoreCase)
            || attachment.IsDeleted || !attachment.IsCurrent) return null;
        await using var db = Connection();
        await db.OpenAsync(cancellationToken);
        return await db.QueryFirstOrDefaultAsync<string>(new CommandDefinition(@"SELECT resume.ParsedText
FROM recruitment_candidate_resumes resume
JOIN entity_attachments a ON a.public_id=CAST(resume.AttachmentPublicId AS CHAR(36))
WHERE a.id=@Id AND a.public_id=@PublicId AND a.client_id=@ClientId
 AND a.entity_type='CANDIDATE' AND a.entity_id=@EntityId AND resume.CandidateId=a.entity_id
 AND a.is_current=TRUE AND a.is_deleted=FALSE AND CHAR_LENGTH(TRIM(resume.ParsedText))>0
ORDER BY resume.Id DESC LIMIT 1", new { attachment.Id, PublicId = attachment.PublicId.ToString(), attachment.ClientId, attachment.EntityId }, cancellationToken: cancellationToken));
    }

    public async Task<(EntityAttachment? Attachment, AttachmentFileHandle? Handle)> OpenForSystemDeliveryAsync(long attachmentId, CancellationToken cancellationToken,long? queueId=null)
    {
        var attachment = await GetAttachmentByIdAsync(attachmentId);
        if (attachment is null || attachment.IsDeleted) return (null, null);
        if(!attachment.IsCurrent)
        {
            if(!queueId.HasValue)return(null,null);
            await using var db=Connection();await db.OpenAsync();
            if(!await IsFrozenRecruitmentMailAttachmentAsync(db,attachmentId,queueId)
                &&!await IsFrozenMailboxAttachmentAsync(db,attachmentId,queueId))return(null,null);
        }
        var server = await GetStorageServerAsync(attachment.StorageServerId, true);
        if (server is null || !server.IsActive || !server.IsReadEnabled) return (null, null);
        return (attachment, await storageService.OpenReadAsync(server, attachment.StorageKey, cancellationToken));
    }

    public async Task<(AttachmentAccessTicket? Ticket, string? Error)> IssueAccessTicketAsync(Guid publicId, AuthUser user, string purpose, string ipAddress, string userAgent)
    {
        purpose = purpose.Equals("download", StringComparison.OrdinalIgnoreCase) ? "Download" : "Preview";
        var access = await GetForContentAsync(publicId, user, "TOKEN_ISSUED", ipAddress, userAgent);
        if (access.Attachment is null) return (null, access.Error);
        if (purpose == "Preview" && !AttachmentContentResult.CanPreview(access.Attachment.DetectedMimeType)) purpose = "Download";
        var rawToken = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        var expiresAt = DateTime.UtcNow.AddSeconds(purpose == "Download"
            ? configuration.GetValue("AttachmentStorage:DownloadTokenLifetimeSeconds", 120)
            : configuration.GetValue("AttachmentStorage:PreviewTokenLifetimeSeconds", 300));
        await using var db = Connection();
        await db.OpenAsync();
        await db.ExecuteAsync(@"INSERT INTO attachment_access_tokens
(token_hash,attachment_id,issued_to_user_id,purpose,use_policy,maximum_uses,expires_at_utc)
VALUES (@TokenHash,@AttachmentId,@UserId,@Purpose,'UntilExpiry',@MaximumUses,@ExpiresAt);",
            new { TokenHash = HashToken(rawToken), AttachmentId = access.Attachment.Id, UserId = user.Id, Purpose = purpose, MaximumUses = purpose == "Download" ? 3 : 30, ExpiresAt = expiresAt });
        return (new AttachmentAccessTicket { Url = $"/api/public/attachments/content?token={Uri.EscapeDataString(rawToken)}", ExpiresAtUtc = expiresAt, Purpose = purpose }, null);
    }

    public async Task<(EntityAttachment? Attachment, AttachmentStorageServer? Server, string? Purpose)> ConsumeAccessTicketAsync(string rawToken, string ipAddress, string userAgent)
    {
        if (string.IsNullOrWhiteSpace(rawToken)) return (null, null, null);
        await using var db = Connection();
        await db.OpenAsync();
        await using var transaction = await db.BeginTransactionAsync();
        var ticket = await db.QueryFirstOrDefaultAsync<AccessTokenRow>(@"SELECT id Id,attachment_id AttachmentId,issued_to_user_id IssuedToUserId,purpose Purpose,
maximum_uses MaximumUses,use_count UseCount FROM attachment_access_tokens
WHERE token_hash=@TokenHash AND revoked_at_utc IS NULL AND expires_at_utc>UTC_TIMESTAMP(6) AND use_count<maximum_uses FOR UPDATE",
            new { TokenHash = HashToken(rawToken) }, transaction);
        if (ticket is null) return (null, null, null);
        var row = await QueryAccessRowAsync(db, ticket.AttachmentId, transaction);
        if (row is null || row.IsDeleted || (!row.IsCurrent&&!await IsFrozenRecruitmentMailAttachmentAsync(db,row.Id,transaction:transaction)
            &&!await IsFrozenMailboxAttachmentAsync(db,row.Id,transaction:transaction)))
        {
            await transaction.RollbackAsync();
            return (null, null, null);
        }
        await db.ExecuteAsync("UPDATE attachment_access_tokens SET use_count=use_count+1,last_used_at_utc=UTC_TIMESTAMP(6) WHERE id=@Id", new { ticket.Id }, transaction);
        await WriteAuditAsync(db, transaction, row.Id, row.ClientId, row.EntityType, row.EntityId, ticket.Purpose.ToUpperInvariant(), ticket.IssuedToUserId, true, "", ipAddress, userAgent, new { tokenId = ticket.Id });
        await transaction.CommitAsync();
        var server = await GetStorageServerAsync(row.StorageServerId, true);
        return server is null || !server.IsActive || !server.IsReadEnabled ? (null, null, null) : (row, server, ticket.Purpose);
    }

    public async Task<(bool Ok, string? Error)> DeleteAsync(Guid publicId, AuthUser user, string ipAddress, string userAgent)
        => await DeleteCoreAsync(publicId, user, ipAddress, userAgent, false, CancellationToken.None);

    public async Task<(bool Ok, string? Error)> PurgeAsync(
        Guid publicId,
        AuthUser user,
        string ipAddress,
        string userAgent,
        CancellationToken cancellationToken = default)
        => await DeleteCoreAsync(publicId, user, ipAddress, userAgent, true, cancellationToken);

    private async Task<(bool Ok, string? Error)> DeleteCoreAsync(
        Guid publicId,
        AuthUser user,
        string ipAddress,
        string userAgent,
        bool purgeStoredFile,
        CancellationToken cancellationToken,
        bool storageAdministrator = false,
        long? expectedStorageServerId = null)
    {
        var row = await GetAccessRowAsync(publicId);
        if (row is null || row.IsDeleted) return (false, "Attachment was not found.");
        if (await DocumentCollectionAccessAsync(row, user, "Manage") == false) return (false, "You are not allowed to delete this attachment.");
        if (row.EntityType == ExcelOriginalEntity) return (false, "Original payroll workbooks are retained for provenance. Batch deletion removes references only.");
        if (row.EntityType == IncomingMailEntity && !NotificationRepository.CanReadCompanyMailbox(user)) return (false, "Only an unrestricted mailbox administrator can manage incoming email files.");
        if (row.EntityType == "EMPLOYEE_COMMUNICATION_DRAFT" && await MailboxDraftAccessAsync(user, row.EntityId, true) == false)
            return (false, "This mailbox attachment draft is not editable in your permitted scope.");
        if (expectedStorageServerId.HasValue && row.StorageServerId != expectedStorageServerId.Value)
            return (false, "Attachment was not found on this storage server.");
        var allowed = storageAdministrator
            ? user.ClientId is null && HasAnyPermission(user, "attachment.config.manage", "settings.manage", "security.manage")
            : await CanManageEntityAsync(user, row.EntityType, row.EntityId, row.ClientId) || (await IsEntityOwnerAsync(user, row.EntityType, row.EntityId) && row.OwnerCanDelete);
        if (!allowed) return (false, "You are not allowed to delete this attachment.");
        if (purgeStoredFile)
        {
            var server = await GetStorageServerAsync(row.StorageServerId, true);
            if (server is null) return (false, "The attachment storage server was not found; the file was not deleted.");
            try
            {
                await storageService.DeleteAsync(server, row.StorageKey, cancellationToken);
            }
            catch (Exception exception)
            {
                return (false, $"The stored file could not be deleted: {exception.Message}");
            }
        }
        await using var db = Connection();
        await db.OpenAsync();
        await using var transaction = await db.BeginTransactionAsync();
        if (!storageAdministrator && IsSelfProfileWrite(user, row.EntityType, row.EntityId))
        {
            await db.ExecuteScalarAsync<int>("SELECT Id FROM employees WHERE Id=@Id FOR UPDATE", new { Id = row.EntityId }, transaction);
            if (!(await EssMssRepository.ProfileEditAccessAsync(db, (int)row.EntityId, transaction)).CanEdit)
                return (false, "Your profile is locked. Request edit access before deleting documents.");
        }
        await db.ExecuteAsync(@"UPDATE entity_attachments SET is_deleted=TRUE,is_current=FALSE,deleted_by_user_id=@UserId,deleted_at_utc=UTC_TIMESTAMP(6)
WHERE id=@Id AND is_deleted=FALSE", new { row.Id, UserId = user.Id }, transaction);
        await WriteAuditAsync(db, transaction, row.Id, row.ClientId, row.EntityType, row.EntityId, purgeStoredFile ? "PURGE" : "DELETE", user.Id, true, "", ipAddress, userAgent, new { publicId, storedFilePurged = purgeStoredFile });
        await transaction.CommitAsync();
        return (true, null);
    }

    public async Task<(EntityAttachment? Item, string? Error)> ReviewAsync(Guid publicId, bool approve, string reason, AuthUser user, string ipAddress, string userAgent)
    {
        var row = await GetAccessRowAsync(publicId);
        if (row is null || row.IsDeleted) return (null, "Attachment was not found.");
        if (await DocumentCollectionAccessAsync(row, user, "Verify") == false) return (null, "You are not allowed to verify this attachment.");
        if (!await CanVerifyEntityAsync(user, row.EntityType, row.EntityId, row.ClientId)) return (null, "You are not allowed to verify this attachment.");
        await using var db = Connection();
        await db.OpenAsync();
        await using var transaction = await db.BeginTransactionAsync();
        await db.ExecuteAsync(@"UPDATE entity_attachments SET verification_status=@Status,verified_by_user_id=@UserId,verified_at_utc=UTC_TIMESTAMP(6),
rejection_reason=@Reason WHERE id=@Id", new { row.Id, Status = approve ? "Verified" : "Rejected", UserId = user.Id, Reason = approve ? "" : reason.Trim() }, transaction);
        await WriteAuditAsync(db, transaction, row.Id, row.ClientId, row.EntityType, row.EntityId, approve ? "VERIFY" : "REJECT", user.Id, true, "", ipAddress, userAgent, new { reason });
        await transaction.CommitAsync();
        return (await GetAttachmentByIdAsync(row.Id), null);
    }

    private async Task<AttachmentFieldConfiguration?> GetEffectiveConfigurationByIdAsync(long id, int clientId)
    {
        // Form Canvas and pipelines bind exact core configuration IDs, including
        // custom form contexts that are not entries in the settings target menu.
        // Retain the same client override and effective-date rules as normal fields.
        var configured = (await GetConfigurationsAsync(clientId)).FirstOrDefault(row => row.Id == id);
        if (configured is null) return null;
        return (await GetEffectiveConfigurationsAsync(clientId, configured.ModuleCode, configured.FormCode))
            .FirstOrDefault(row => row.Id == id);
    }

    // Use the configured global list and its default. Disabling automatic local
    // repair must not exclude an already configured API_LOCAL storage server.
    internal static List<AttachmentStorageServer> ConfiguredWriteServers(IEnumerable<AttachmentStorageServer> servers) => servers
        .Where(server=>server.IsActive&&server.IsWriteEnabled)
        .OrderByDescending(server=>server.IsDefaultWriteServer).ThenBy(server=>server.Priority).ThenBy(server=>server.ServerName).ToList();

    private async Task<(AttachmentStorageServer? Server, string StorageKey, string? Error)> WriteWithFailoverAsync(
        IFormFile file,
        string requestedStorageKey,
        CancellationToken cancellationToken, bool allowLocalFallback = true)
    {
        var servers = ConfiguredWriteServers(await GetStorageServersAsync(true));
        var capacityBlocked = false;
        foreach (var server in servers)
        {
            if (!await IsReadyForWriteAsync(server, cancellationToken)) continue;
            if (server.MaximumCapacityBytes.HasValue)
            {
                await using var capacityDb = Connection();
                await capacityDb.OpenAsync(cancellationToken);
                var storedBytes = await capacityDb.ExecuteScalarAsync<long>(
                    "SELECT COALESCE(SUM(file_size_bytes),0) FROM entity_attachments WHERE storage_server_id=@StorageServerId",
                    new { StorageServerId = server.Id });
                if (storedBytes + file.Length > server.MaximumCapacityBytes.Value)
                {
                    capacityBlocked = true;
                    continue;
                }
            }

            try
            {
                await using var source = file.OpenReadStream();
                var storageKey = await storageService.WriteAsync(server, requestedStorageKey, source, cancellationToken);
                return (server, storageKey, null);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception exception)
            {
                logger.LogWarning(exception, "Attachment write failed for storage server {ServerCode}.", server.ServerCode);
                storageWriteReadiness[server.Id] = new StorageWriteReadiness(false, DateTime.UtcNow.AddMinutes(1));
            }
        }

        if (!allowLocalFallback) return (null, "", "No configured global attachment server accepted the original workbook. The batch was not saved.");

        // API_LOCAL is a system-owned safety net. Repair a stale cross-environment
        // path (for example a Windows path restored into Linux production) and retry
        // it after any configured remote/default server fails.
        AttachmentStorageServer? localFallback = null;
        try
        {
            localFallback = await RepairLocalFallbackAsync(cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception exception)
        {
            logger.LogError(exception, "The API_LOCAL attachment fallback could not be repaired.");
        }
        if (localFallback is not null)
        {
            try
            {
                await using var source = file.OpenReadStream();
                var storageKey = await storageService.WriteAsync(localFallback, requestedStorageKey, source, cancellationToken);
                return (localFallback, storageKey, null);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception exception)
            {
                logger.LogError(exception, "The API_LOCAL attachment fallback is not writable.");
            }
        }

        return capacityBlocked
            ? (null, "", "All available attachment storage servers have reached their capacity limit.")
            : (null, "", "Attachment storage is temporarily unavailable. The local fallback could not be reached.");
    }

    private async Task<AttachmentStorageServer?> RepairLocalFallbackAsync(CancellationToken cancellationToken)
    {
        var rootPath = Path.Combine("App_Data", "attachments");

        await using var db = Connection();
        await db.OpenAsync(cancellationToken);
        await db.ExecuteAsync(new CommandDefinition(@"INSERT INTO attachment_storage_servers
(server_code,server_name,storage_type,base_path,is_read_enabled,is_write_enabled,is_default_write_server,priority,is_active)
VALUES ('API_LOCAL','API local attachment storage','LocalFileSystem',@RootPath,TRUE,TRUE,FALSE,100,TRUE)
ON DUPLICATE KEY UPDATE storage_type='LocalFileSystem',base_path=VALUES(base_path),
is_read_enabled=TRUE,is_write_enabled=TRUE,is_active=TRUE;", new { RootPath = rootPath }, cancellationToken: cancellationToken));

        return (await GetStorageServersAsync(true)).FirstOrDefault(server =>
            server.ServerCode.Equals("API_LOCAL", StringComparison.OrdinalIgnoreCase));
    }

    private async Task<bool> IsReadyForWriteAsync(AttachmentStorageServer server, CancellationToken cancellationToken)
    {
        if (!server.IsActive || !server.IsWriteEnabled) return false;
        if (server.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase))
        {
            if (!server.GoogleConnectionStatus.Equals("Connected", StringComparison.OrdinalIgnoreCase)) return false;
            return await IsRemoteWriteReadyAsync(server, cancellationToken);
        }
        if (server.StorageType.Equals("HttpFileServer", StringComparison.OrdinalIgnoreCase))
        {
            if (!Uri.TryCreate(server.ServiceUrl, UriKind.Absolute, out var uri)
                || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps)) return false;
            return await IsRemoteWriteReadyAsync(server, cancellationToken);
        }
        if (server.StorageType.Equals("LocalFileSystem", StringComparison.OrdinalIgnoreCase)
            || server.StorageType.Equals("MountedFileSystem", StringComparison.OrdinalIgnoreCase))
        {
            try
            {
                _ = storageService.ResolveRoot(server);
                return true;
            }
            catch
            {
                return false;
            }
        }
        return false;
    }

    private async Task<bool> IsRemoteWriteReadyAsync(AttachmentStorageServer server, CancellationToken cancellationToken)
    {
        if (storageWriteReadiness.TryGetValue(server.Id, out var cached) && cached.ValidUntilUtc > DateTime.UtcNow)
            return cached.Ready;
        var health = await storageService.TestAsync(server, cancellationToken);
        var ready = health.Healthy;
        storageWriteReadiness[server.Id] = new StorageWriteReadiness(
            ready,
            DateTime.UtcNow.Add(ready ? TimeSpan.FromMinutes(5) : TimeSpan.FromMinutes(1)));
        return ready;
    }

    private async Task<AttachmentStorageServer?> GetStorageServerAsync(long id, bool includeCredential)
    {
        return (await GetStorageServersAsync(includeCredential)).FirstOrDefault(row => row.Id == id);
    }

    private sealed record StorageWriteReadiness(bool Ready, DateTime ValidUntilUtc);

    private async Task<EntityAttachment?> GetAttachmentByIdAsync(long id)
    {
        await using var db = Connection();
        await db.OpenAsync();
        return await db.QueryFirstOrDefaultAsync<EntityAttachment>($@"{AttachmentSelect} WHERE a.id=@Id", new { Id = id });
    }

    private async Task<AttachmentAccessRow?> GetAccessRowAsync(Guid publicId)
    {
        await using var db = Connection();
        await db.OpenAsync();
        return await db.QueryFirstOrDefaultAsync<AttachmentAccessRow>($@"{AccessSelect} WHERE a.public_id=@PublicId", new { PublicId = publicId.ToString() });
    }

    private static Task<AttachmentAccessRow?> QueryAccessRowAsync(MySqlConnection db, long id, MySqlTransaction transaction) =>
        db.QueryFirstOrDefaultAsync<AttachmentAccessRow>($@"{AccessSelect} WHERE a.id=@Id", new { Id = id }, transaction);

    private async Task<int?> GetEntityClientIdAsync(string entityType, long entityId)
    {
        await using var db = Connection();
        await db.OpenAsync();
        if (entityType == "EMPLOYEE")
            return await db.ExecuteScalarAsync<int?>("SELECT ClientId FROM employees WHERE Id=@Id", new { Id = entityId });
        if (entityType == "CANDIDATE")
        {
            var candidateTableExists = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES
WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='recruitment_candidates';");
            if (candidateTableExists > 0)
            {
                var candidateClientId = await db.ExecuteScalarAsync<int?>("SELECT ClientId FROM recruitment_candidates WHERE Id=@Id", new { Id = entityId });
                if (candidateClientId.HasValue) return candidateClientId;
            }
            var referralTableExists = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES
WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='recruitment_employee_referrals';");
            if (referralTableExists > 0)
                return await db.ExecuteScalarAsync<int?>(@"SELECT p.ClientId FROM recruitment_employee_referrals r
JOIN recruitment_open_positions p ON p.Id=r.PositionId WHERE r.Id=@Id", new { Id = entityId });
        }
        if (entityType == "FORM_SUBMISSION")
            return await db.ExecuteScalarAsync<int?>("SELECT ClientId FROM form_submissions WHERE Id=@Id", new { Id = entityId });
        if (entityType == "RECRUITMENT_WORK_ORDER")
            return await db.ExecuteScalarAsync<int?>("SELECT ClientId FROM recruitment_work_orders WHERE Id=@Id", new { Id = entityId });
        if (entityType == "RECRUITMENT_REQUISITION")
            return await db.ExecuteScalarAsync<int?>("SELECT ClientId FROM recruitment_requisitions WHERE Id=@Id", new { Id = entityId });
        if (entityType is "RECRUITMENT_PROCESS_DOCUMENT" or "RECRUITMENT_PROCESS_SUPPORT")
            return await db.ExecuteScalarAsync<int?>("SELECT ClientId FROM recruitment_process_documents WHERE Id=@Id", new { Id = entityId });
        if (entityType == "EMPLOYEE_COMMUNICATION_DRAFT")
            return await db.ExecuteScalarAsync<int?>("SELECT ClientId FROM employee_communication_drafts WHERE Id=@Id", new { Id = entityId });
        if (entityType == IncomingMailEntity)
            return await db.ExecuteScalarAsync<int?>("SELECT COALESCE(ClientId,0) FROM notification_incoming_mail WHERE Id=@Id", new { Id = entityId });
        return null;
    }

    private static bool CanManageClient(AuthUser user, int clientId) =>
        (user.ClientId is null || user.ClientId == clientId) &&
        HasAnyPermission(user, "attachment.config.manage", "settings.manage", "security.manage");

    private static bool IsSelfProfileWrite(AuthUser user, string entityType, long entityId) => entityType == "EMPLOYEE" && user.EmployeeId == entityId && !HasAnyPermission(user, "employees.manage");

    private async Task<bool> CanReadEntityAsync(AuthUser user, string entityType, long entityId, int clientId, long? attachmentId = null)
    {
        // Raw payroll sources require the scoped Excel payslip route, not generic recruitment attachment permissions.
        if (entityType == ExcelOriginalEntity) return false;
        if (entityType == IncomingMailEntity) return await CanReadIncomingMailAttachmentAsync(user, entityId, clientId, attachmentId);
        if (entityType == "EMPLOYEE_COMMUNICATION_DRAFT" && await MailboxDraftAccessAsync(user, entityId, false) is { } mailboxAccess)
            return mailboxAccess;
        if(entityType=="EMPLOYEE_COMMUNICATION_DRAFT" && await IsRecruitmentMailDraftAsync(entityId))
            return await CanReadRecruitmentMailDraftAsync(user,entityId,clientId);
        if (await IsEntityOwnerAsync(user, entityType, entityId)) return true;
        if (!await HasEntityClientAccessAsync(user, entityType, entityId, clientId)) return false;
        if (entityType == "EMPLOYEE_COMMUNICATION_DRAFT")
            return HasAnyPermission(user, "employee.communication.view", "employee.communication.send", "settings.manage", "security.manage");
        if (entityType == "RECRUITMENT_WORK_ORDER")
            return HasAnyPermission(user, "recruitment.work-order.view", "recruitment.work-order.manage", "attachment.recruitment.view", "recruitment.manage", "settings.manage", "security.manage");
        if (entityType is "RECRUITMENT_PROCESS_DOCUMENT" or "RECRUITMENT_PROCESS_SUPPORT")
            return HasAnyPermission(user, "recruitment.document.view", "recruitment.document.manage", "recruitment.document.sign", "attachment.recruitment.view", "recruitment.manage", "settings.manage", "security.manage");
        return entityType == "EMPLOYEE"
            ? HasAnyPermission(user, "attachment.employee.view", "employees.view", "employees.manage", "settings.manage", "security.manage")
            : HasAnyPermission(user, "attachment.recruitment.view", "recruitment.manage", "security.manage");
    }

    private async Task<bool> CanUploadEntityAsync(AuthUser user, string entityType, long entityId, int clientId, AttachmentFieldConfiguration config)
    {
        if (IsSelfProfileWrite(user, entityType, entityId))
            return await CanUploadEmployeeProfileDocumentAsync(user, entityType, entityId, clientId, config);
        if (entityType == "EMPLOYEE_COMMUNICATION_DRAFT")
            return await IsEntityOwnerAsync(user, entityType, entityId) && config.OwnerCanUpload;
        if (await IsEntityOwnerAsync(user, entityType, entityId)) return config.OwnerCanUpload;
        return await CanManageEntityAsync(user, entityType, entityId, clientId);
    }

    private async Task<bool> IsEntityOwnerAsync(AuthUser user, string entityType, long entityId)
    {
        if (entityType == "EMPLOYEE_COMMUNICATION_DRAFT")
        {
            if (await MailboxDraftAccessAsync(user, entityId, true) is { } mailboxAccess) return mailboxAccess;
            await using var communicationDb = Connection();
            await communicationDb.OpenAsync();
            var recruitmentClient=await CommunicationRepository.MailTableExistsAsync(communicationDb,"recruitment_offer_mail_drafts")
                ?await communicationDb.ExecuteScalarAsync<int?>("SELECT ClientId FROM recruitment_offer_mail_drafts WHERE DraftId=@Id",new{Id=entityId}):null;
            if(recruitmentClient.HasValue && (!CanUseRecruitmentMailDraft(user,recruitmentClient.Value)))return false;
            return await communicationDb.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM employee_communication_drafts
WHERE Id=@EntityId AND CreatedByUserId=@UserId AND Status='Draft'", new { EntityId = entityId, UserId = user.Id }) > 0;
        }
        if (!user.EmployeeId.HasValue) return false;
        if (entityType == "EMPLOYEE") return user.EmployeeId.Value == entityId;
        if (entityType != "CANDIDATE") return false;
        await using var db = Connection();
        await db.OpenAsync();
        return await db.ExecuteScalarAsync<int>(@"SELECT CASE WHEN EXISTS (
    SELECT 1 FROM recruitment_candidates c WHERE c.Id=@EntityId AND c.EmployeeId=@EmployeeId
) OR EXISTS (
    SELECT 1 FROM recruitment_employee_referrals r WHERE r.CandidateId=@EntityId AND r.ReferrerEmployeeId=@EmployeeId
) THEN 1 ELSE 0 END", new { EntityId = entityId, EmployeeId = user.EmployeeId.Value }) == 1;
    }

    private async Task<bool> HasEntityClientAccessAsync(AuthUser user, string entityType, long entityId, int storedClientId)
    {
        if (!await HasRecruitmentStageAccessAsync(user, entityType, entityId)) return false;
        if (user.ClientId is null || user.ClientId == storedClientId) return true;
        if (entityType != "CANDIDATE") return false;
        await using var db = Connection();
        await db.OpenAsync();
        return await db.ExecuteScalarAsync<int>(@"SELECT CASE WHEN EXISTS (
    SELECT 1 FROM recruitment_candidate_applications a
    WHERE a.CandidateId=@EntityId AND a.ClientId=@ClientId AND a.ApplicationType='Application'
) OR EXISTS (
    SELECT 1 FROM recruitment_employee_referrals r JOIN recruitment_open_positions p ON p.Id=r.PositionId
    WHERE r.CandidateId=@EntityId AND p.ClientId=@ClientId
) THEN 1 ELSE 0 END", new { EntityId = entityId, ClientId = user.ClientId.Value }) == 1;
    }

    private async Task<bool> CanManageEntityAsync(AuthUser user, string entityType, long entityId, int clientId)
    {
        if (entityType == ExcelOriginalEntity) return false;
        if (entityType == IncomingMailEntity) return false;
        if (!await HasEntityClientAccessAsync(user, entityType, entityId, clientId)) return false;
        if (entityType == "EMPLOYEE_COMMUNICATION_DRAFT")
            return await IsEntityOwnerAsync(user, entityType, entityId);
        if (entityType == "RECRUITMENT_WORK_ORDER")
            return HasAnyPermission(user, "recruitment.work-order.manage", "attachment.recruitment.upload", "recruitment.manage", "settings.manage", "security.manage");
        if (entityType is "RECRUITMENT_PROCESS_DOCUMENT" or "RECRUITMENT_PROCESS_SUPPORT")
            return HasAnyPermission(user, "recruitment.document.manage", "attachment.recruitment.upload", "recruitment.manage", "settings.manage", "security.manage");
        return entityType == "EMPLOYEE"
            ? HasAnyPermission(user, "attachment.employee.upload", "employees.manage", "settings.manage", "security.manage")
            : HasAnyPermission(user, "attachment.recruitment.upload", "recruitment.manage", "settings.manage", "security.manage");
    }

    private async Task<bool> CanVerifyEntityAsync(AuthUser user, string entityType, long entityId, int clientId)
    {
        if (entityType == IncomingMailEntity) return NotificationRepository.CanReadCompanyMailbox(user);
        if (!await HasEntityClientAccessAsync(user, entityType, entityId, clientId)) return false;
        if (entityType == "EMPLOYEE_COMMUNICATION_DRAFT")
            return HasAnyPermission(user, "employee.communication.send", "settings.manage", "security.manage");
        if (entityType == "RECRUITMENT_WORK_ORDER")
            return HasAnyPermission(user, "recruitment.work-order.manage", "attachment.recruitment.verify", "recruitment.manage", "security.manage");
        if (entityType is "RECRUITMENT_PROCESS_DOCUMENT" or "RECRUITMENT_PROCESS_SUPPORT")
            return HasAnyPermission(user, "recruitment.document.sign", "attachment.recruitment.verify", "recruitment.manage", "security.manage");
        return entityType == "EMPLOYEE"
            ? HasAnyPermission(user, "attachment.employee.verify", "employees.manage", "security.manage")
            : HasAnyPermission(user, "attachment.recruitment.verify", "recruitment.manage", "security.manage");
    }

    private static bool HasAnyPermission(AuthUser user, params string[] permissions) =>
        permissions.Any(permission => user.Permissions.Contains(permission, StringComparer.OrdinalIgnoreCase));

    internal string? ValidateMetadata(AttachmentFieldConfiguration config, AttachmentUploadMetadata metadata, IFormFile file)
    {
        if (file.Length <= 0) return "Select a non-empty file.";
        if (file.Length > config.MaximumFileSizeBytes) return $"File exceeds the configured {FormatBytes(config.MaximumFileSizeBytes)} limit.";
        if (file.Length > GlobalMaximumBytes()) return $"File exceeds the global {FormatBytes(GlobalMaximumBytes())} limit.";
        if (config.AttachmentAttributeId <= 0) return "Attachment attribute is invalid.";
        if (config.RequiresDocumentNumber && string.IsNullOrWhiteSpace(metadata.DocumentNumber)) return "Document number is required.";
        if (config.RequiresIssueDate && !metadata.IssueDate.HasValue) return "Issue date is required.";
        if (config.RequiresExpiryDate && !metadata.ExpiryDate.HasValue) return "Expiry date is required.";
        if (metadata.ExpiryDate.HasValue && metadata.IssueDate.HasValue && metadata.ExpiryDate < metadata.IssueDate) return "Expiry date cannot be before issue date.";
        return null;
    }

    private async Task<FileInspection> InspectFileAsync(IFormFile file, CancellationToken cancellationToken)
    {
        var extension = Path.GetExtension(file.FileName).TrimStart('.').ToLowerInvariant();
        if (string.IsNullOrWhiteSpace(extension) || extension.Length > 10) return FileInspection.Fail("File extension is invalid.");
        var header = new byte[Math.Min(4096, (int)Math.Min(file.Length, 4096))];
        await using (var headerStream = file.OpenReadStream())
            _ = await headerStream.ReadAsync(header, cancellationToken);
        await using var hashStream = file.OpenReadStream();
        var hash = Convert.ToHexString(await SHA256.HashDataAsync(hashStream, cancellationToken)).ToLowerInvariant();
        var mime = DetectMimeType(header, extension);
        if (mime == "application/vnd.openxmlformats-officedocument.wordprocessingml.document" && !await IsDocxAsync(file, cancellationToken))
            return FileInspection.Fail("The uploaded ZIP content is not a valid DOCX document.");
        if (mime == "application/vnd.oasis.opendocument.text" && !await IsOdtAsync(file, cancellationToken))
            return FileInspection.Fail("The uploaded ZIP content is not a valid ODT document.");
        return mime is null ? FileInspection.Fail("File content does not match an approved PDF, image, DOC, DOCX, ODT, RTF or TXT format.") : FileInspection.Success(mime, hash);
    }

    private static async Task<bool> IsDocxAsync(IFormFile file, CancellationToken cancellationToken)
    {
        try
        {
            await using var source = file.OpenReadStream();
            Stream archiveStream = source;
            MemoryStream? copy = null;
            if (!source.CanSeek)
            {
                copy = new MemoryStream((int)Math.Min(file.Length, int.MaxValue));
                await source.CopyToAsync(copy, cancellationToken);
                copy.Position = 0;
                archiveStream = copy;
            }
            using var archive = new ZipArchive(archiveStream, ZipArchiveMode.Read, leaveOpen: true);
            var valid = archive.GetEntry("[Content_Types].xml") is not null &&
                        archive.GetEntry("_rels/.rels") is not null &&
                        archive.GetEntry("word/document.xml") is not null;
            if (copy is not null) await copy.DisposeAsync();
            return valid;
        }
        catch (InvalidDataException)
        {
            return false;
        }
    }

    private static async Task<bool> IsOdtAsync(IFormFile file, CancellationToken cancellationToken)
    {
        try
        {
            await using var source = file.OpenReadStream();
            Stream archiveStream = source;
            MemoryStream? copy = null;
            if (!source.CanSeek)
            {
                copy = new MemoryStream((int)Math.Min(file.Length, int.MaxValue));
                await source.CopyToAsync(copy, cancellationToken);
                copy.Position = 0;
                archiveStream = copy;
            }
            using var archive = new ZipArchive(archiveStream, ZipArchiveMode.Read, leaveOpen: true);
            var content = archive.GetEntry("content.xml");
            var mimeType = archive.GetEntry("mimetype");
            if (content is null || mimeType is null || mimeType.Length > 200)
            {
                if (copy is not null) await copy.DisposeAsync();
                return false;
            }
            using var reader = new StreamReader(mimeType.Open(), Encoding.ASCII, detectEncodingFromByteOrderMarks: false, leaveOpen: false);
            var declaredType = (await reader.ReadToEndAsync(cancellationToken)).Trim();
            if (copy is not null) await copy.DisposeAsync();
            return declaredType.Equals("application/vnd.oasis.opendocument.text", StringComparison.Ordinal);
        }
        catch (InvalidDataException)
        {
            return false;
        }
    }

    private static string? DetectMimeType(byte[] header, string extension)
    {
        if (header.Length >= 5 && header[0] == 0x25 && header[1] == 0x50 && header[2] == 0x44 && header[3] == 0x46 && header[4] == 0x2D && extension == "pdf") return "application/pdf";
        if (header.Length >= 3 && header[0] == 0xFF && header[1] == 0xD8 && header[2] == 0xFF && extension is "jpg" or "jpeg") return "image/jpeg";
        if (header.Length >= 8 && header.Take(8).SequenceEqual(new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A }) && extension == "png") return "image/png";
        if (header.Length >= 4 && header[0] == 0x50 && header[1] == 0x4B && header[2] is 0x03 or 0x05 or 0x07 && header[3] is 0x04 or 0x06 or 0x08 && extension == "docx")
            return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
        if (header.Length >= 4 && header[0] == 0x50 && header[1] == 0x4B && header[2] is 0x03 or 0x05 or 0x07 && header[3] is 0x04 or 0x06 or 0x08 && extension == "odt")
            return "application/vnd.oasis.opendocument.text";
        if (header.Length >= 8
            && header.Take(8).SequenceEqual(new byte[] { 0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1 })
            && extension == "doc")
            return "application/msword";
        if (extension == "rtf" && Encoding.ASCII.GetString(header).TrimStart('\uFEFF').StartsWith(@"{\rtf", StringComparison.OrdinalIgnoreCase))
            return "application/rtf";
        if (extension == "txt" && LooksLikePlainText(header)) return "text/plain";
        return null;
    }

    private static bool LooksLikePlainText(byte[] sample)
    {
        static bool ContainsOnlyTextCharacters(string text) =>
            text.All(character => character is '\t' or '\r' or '\n' or '\f' || !char.IsControl(character));

        try
        {
            if (sample.Length >= 2 && sample[0] == 0xFF && sample[1] == 0xFE)
                return ContainsOnlyTextCharacters(Encoding.Unicode.GetString(sample, 2, sample.Length - 2));
            if (sample.Length >= 2 && sample[0] == 0xFE && sample[1] == 0xFF)
                return ContainsOnlyTextCharacters(Encoding.BigEndianUnicode.GetString(sample, 2, sample.Length - 2));
            var text = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true).GetString(sample);
            return ContainsOnlyTextCharacters(text);
        }
        catch (DecoderFallbackException)
        {
            if (sample.Contains((byte)0)) return false;
            return ContainsOnlyTextCharacters(Encoding.Latin1.GetString(sample));
        }
    }

    private long GlobalMaximumBytes() => Math.Max(1024, configuration.GetValue("AttachmentStorage:GlobalMaximumFileSizeBytes", DefaultGlobalMaximumBytes));

    private static string BuildStorageKey(int clientId, string entityType, long entityId, string attributeCode, string fileName)
    {
        var segments = new[] { $"client-{clientId}", entityType.ToLowerInvariant(), entityId.ToString(), NormalizePathSegment(attributeCode), DateTime.UtcNow.ToString("yyyy"), fileName };
        return string.Join("/", segments);
    }

    private static string NormalizePathSegment(string value)
    {
        var normalized = new string(value.Where(character => char.IsLetterOrDigit(character) || character is '-' or '_').ToArray()).ToLowerInvariant();
        return string.IsNullOrWhiteSpace(normalized) ? "document" : normalized;
    }

    private static string SafeDisplayFileName(string fileName)
    {
        var safe = Path.GetFileName(fileName).Trim();
        return safe.Length <= 255 ? safe : safe[^255..];
    }

    private static string NormalizeCode(string value) =>
        string.Join("_", (value ?? "").Trim().ToUpperInvariant().Split([' ', '-', '/', '\\'], StringSplitOptions.RemoveEmptyEntries));

    private static string NormalizeChoice(string value, string[] choices, string fallback) =>
        choices.FirstOrDefault(choice => choice.Equals(value?.Trim(), StringComparison.OrdinalIgnoreCase)) ?? fallback;

    private static string NormalizeStringListJson(string value, bool extension)
    {
        var list = ReadJsonList(value)
            .Select(item => extension ? item.Trim().TrimStart('.').ToLowerInvariant() : item.Trim().ToLowerInvariant())
            .Where(item => item.Length > 0)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
        return JsonSerializer.Serialize(list);
    }

    private static List<string> ReadJsonList(string value)
    {
        if (string.IsNullOrWhiteSpace(value)) return [];
        try
        {
            if (value.TrimStart().StartsWith('['))
                return JsonSerializer.Deserialize<List<string>>(value) ?? [];
        }
        catch { }
        return value.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();
    }

    private static object ConfigParameters(AttachmentFieldConfiguration item, int userId) => new
    {
        item.Id, item.ClientId, item.AttachmentAttributeId, item.ModuleCode, item.FormCode, item.SectionCode, item.FieldKey, item.FieldLabel, item.HelpText,
        item.IsRequired, item.AllowMultiple, item.MinimumFileCount, item.MaximumFileCount, item.AllowedExtensionsJson, item.AllowedMimeTypesJson,
        item.MaximumFileSizeBytes, item.MaximumTotalSizeBytes, item.OwnerCanView, item.OwnerCanUpload, item.OwnerCanReplace, item.OwnerCanDelete,
        item.RequiresVerification, item.VersioningEnabled, item.RequirementScope, item.DisplayOrder, item.EffectiveFromUtc, item.EffectiveUntilUtc, item.IsActive,
        UserId = userId
    };

    private string? ProtectExistingStorageCredential(string? value)
    {
        if (string.IsNullOrWhiteSpace(value) || credentialProtector.IsPortableStorage(value)) return value;
        return credentialProtector.TryUnprotectStorage(value, out var plaintext)
            ? credentialProtector.ProtectStorage(plaintext)
            : value;
    }

    private async Task TryMigrateLegacyStorageCredentialAsync(MySqlConnection db, StorageServerRow row)
    {
        if (string.IsNullOrWhiteSpace(row.CredentialCipherText) || credentialProtector.IsPortableStorage(row.CredentialCipherText)) return;
        if (!credentialProtector.TryUnprotectStorage(row.CredentialCipherText, out var plaintext)) return;
        var legacyCipherText = row.CredentialCipherText;
        var portableCipherText = credentialProtector.ProtectStorage(plaintext);
        var updated = await db.ExecuteAsync(@"
UPDATE attachment_storage_servers
SET credential_cipher_text=@PortableCipherText,updated_at_utc=UTC_TIMESTAMP(6)
WHERE id=@Id AND credential_cipher_text=@LegacyCipherText", new
        {
            row.Id,
            PortableCipherText = portableCipherText,
            LegacyCipherText = legacyCipherText
        });
        if (updated > 0) row.CredentialCipherText = portableCipherText;
    }

    private async Task EnsureStorageAccountLabelColumnAsync(MySqlConnection db)
    {
        if (storageAccountLabelReady) return;
        await storageSchemaLock.WaitAsync();
        try
        {
            if (storageAccountLabelReady) return;
            var exists = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*)
FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='attachment_storage_servers' AND COLUMN_NAME='account_label';");
            if (exists == 0)
            {
                try
                {
                    await db.ExecuteAsync("ALTER TABLE attachment_storage_servers ADD COLUMN account_label VARCHAR(240) NOT NULL DEFAULT '' AFTER server_name");
                }
                catch (MySqlException exception) when (exception.Number == 1060)
                {
                    // Another API instance completed the same one-time migration.
                }
            }
            storageAccountLabelReady = true;
        }
        finally
        {
            storageSchemaLock.Release();
        }
    }

    private AttachmentStorageServer ToStorageServer(StorageServerRow row, bool includeCredential)
    {
        var credential = "";
        if (!string.IsNullOrWhiteSpace(row.CredentialCipherText) &&
            (includeCredential || row.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase)))
        {
            credentialProtector.TryUnprotectStorage(row.CredentialCipherText, out credential);
        }
        var googleCredential = row.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase)
            ? googleDrive.TryReadCredential(credential)
            : null;
        var googleOAuthConfigured = row.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase) &&
                                    googleDrive.HasOAuthClientConfiguration(googleCredential);
        var googleConnected = row.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase) &&
                              googleDrive.IsConnected(googleCredential);
        return new AttachmentStorageServer
        {
            Id = row.Id, ServerCode = row.ServerCode, ServerName = row.ServerName, AccountLabel = row.AccountLabel,
            StorageType = row.StorageType, BasePath = row.BasePath,
            ServiceUrl = row.ServiceUrl, Credential = includeCredential ? credential : "", HasCredential = !string.IsNullOrWhiteSpace(row.CredentialCipherText),
            IsReadEnabled = row.IsReadEnabled, IsWriteEnabled = row.IsWriteEnabled, IsDefaultWriteServer = row.IsDefaultWriteServer,
            Priority = row.Priority, MaximumCapacityBytes = row.MaximumCapacityBytes, WarningCapacityPercent = row.WarningCapacityPercent,
            IsActive = row.IsActive, LastHealthCheckAtUtc = row.LastHealthCheckAtUtc, LastHealthCheckStatus = row.LastHealthCheckStatus,
            LastHealthCheckMessage = row.LastHealthCheckMessage,
            GoogleAccountEmail = googleCredential?.AccountEmail ?? "",
            GoogleFolderId = googleCredential?.FolderId ?? "",
            GoogleFolderName = googleCredential?.FolderName ?? "",
            GoogleFolderUrl = googleConnected ? GoogleDriveOAuthService.FolderUrl(googleCredential!.FolderId) : "",
            GoogleOAuthConfigured = googleOAuthConfigured,
            GoogleConnectionStatus = row.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase)
                ? googleDrive.ConnectionStatus(googleCredential)
                : "",
            LinkedAttachmentCount = row.LinkedAttachmentCount,
            CreatedByUserId = row.CreatedByUserId, CreatedAtUtc = row.CreatedAtUtc, UpdatedByUserId = row.UpdatedByUserId, UpdatedAtUtc = row.UpdatedAtUtc
        };
    }

    private async Task LogAccessAsync(AttachmentAccessRow row, string action, int actorUserId, string ipAddress, string userAgent)
    {
        await using var db = Connection();
        await db.OpenAsync();
        await WriteAuditAsync(db, null, row.Id, row.ClientId, row.EntityType, row.EntityId, action, actorUserId, true, "", ipAddress, userAgent, new { row.PublicId });
    }

    private async Task LogFailedAccessAsync(AttachmentAccessRow row, string action, int actorUserId, string reason, string ipAddress, string userAgent)
    {
        await using var db = Connection();
        await db.OpenAsync();
        await WriteAuditAsync(db, null, row.Id, row.ClientId, row.EntityType, row.EntityId, action, actorUserId, false, reason, ipAddress, userAgent, new { row.PublicId });
    }

    private static Task WriteAuditAsync(MySqlConnection db, MySqlTransaction? transaction, long? attachmentId, int clientId, string entityType, long? entityId,
        string action, int? actorUserId, bool success, string failureReason, string ipAddress, string userAgent, object metadata) =>
        db.ExecuteAsync(@"INSERT INTO attachment_audit_logs
(attachment_id,client_id,entity_type,entity_id,action,actor_user_id,success,failure_reason,ip_address,user_agent,metadata_json)
VALUES (@AttachmentId,@ClientId,@EntityType,@EntityId,@Action,@ActorUserId,@Success,@FailureReason,@IpAddress,@UserAgent,@MetadataJson);",
            new { AttachmentId = attachmentId, ClientId = clientId, EntityType = entityType, EntityId = entityId, Action = action, ActorUserId = actorUserId, Success = success, FailureReason = failureReason, IpAddress = ipAddress, UserAgent = userAgent, MetadataJson = JsonSerializer.Serialize(metadata) }, transaction);

    private static bool SameGoogleAccount(GoogleDriveCredential existing, GoogleDriveCredential replacement)
    {
        if (!string.IsNullOrWhiteSpace(existing.AccountSubject) &&
            !string.IsNullOrWhiteSpace(replacement.AccountSubject))
            return existing.AccountSubject.Equals(replacement.AccountSubject, StringComparison.Ordinal);
        return !string.IsNullOrWhiteSpace(existing.AccountEmail) &&
               !string.IsNullOrWhiteSpace(replacement.AccountEmail) &&
               existing.AccountEmail.Equals(replacement.AccountEmail, StringComparison.OrdinalIgnoreCase);
    }

    private static bool SameGoogleConnection(GoogleDriveCredential? existing, GoogleDriveCredential replacement)
    {
        if (existing is null ||
            !string.Equals(existing.OAuthClientId, replacement.OAuthClientId, StringComparison.Ordinal) ||
            !string.Equals(existing.FolderId, replacement.FolderId, StringComparison.Ordinal))
            return false;
        return SameGoogleAccount(existing, replacement);
    }

    private static bool GoogleStorageMayContainData(AttachmentStorageServer server, GoogleDriveCredential? credential) =>
        !string.IsNullOrWhiteSpace(server.BasePath) || !string.IsNullOrWhiteSpace(credential?.FolderId);

    private bool StorageLocationChanges(AttachmentStorageServer existing, AttachmentStorageServer replacement)
    {
        if (!existing.StorageType.Equals(replacement.StorageType, StringComparison.OrdinalIgnoreCase)) return true;
        if (existing.StorageType is "LocalFileSystem" or "MountedFileSystem")
        {
            try
            {
                var comparison = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
                return !storageService.ResolveRoot(existing).Equals(storageService.ResolveRoot(replacement), comparison);
            }
            catch
            {
                // An unresolvable current or replacement path cannot be proven safe.
                return true;
            }
        }
        if (existing.StorageType.Equals("HttpFileServer", StringComparison.OrdinalIgnoreCase))
            return !existing.ServiceUrl.TrimEnd('/').Equals(replacement.ServiceUrl.TrimEnd('/'), StringComparison.Ordinal);
        if (existing.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase))
            return !existing.BasePath.Equals(replacement.BasePath, StringComparison.Ordinal) ||
                   !existing.ServiceUrl.TrimEnd('/').Equals(replacement.ServiceUrl.TrimEnd('/'), StringComparison.Ordinal);
        return true;
    }

    private async Task<string?> FrevoPilotStorageChangeBlockAsync(AttachmentStorageServer server, string markerMessage)
    {
        try
        {
            await using var marker = await storageService.TryOpenPathAsync(
                server,
                FrevoPilotChatStorageService.StorageMarkerPath,
                CancellationToken.None);
            return marker is null ? null : markerMessage;
        }
        catch
        {
            return "FrevoPilot chat storage could not be verified, so this potentially destructive storage change was blocked. Restore access to the current mount and try again.";
        }
    }

    private async Task<string?> VerifyFrevoPilotStorageAccessAsync(AttachmentStorageServer server)
    {
        try
        {
            await using var marker = await storageService.TryOpenPathAsync(
                server,
                FrevoPilotChatStorageService.StorageMarkerPath,
                CancellationToken.None);
            return null;
        }
        catch (Exception exception)
        {
            logger.LogWarning(exception, "Recovered Google Drive connection could not verify the existing FrevoPilot storage folder.");
            return "The Google account was authorized, but the existing HRMS Drive folder could not be verified. Reconnect the same Google account and OAuth client.";
        }
    }

    private static void ClearGoogleDriveConnection(GoogleDriveCredential credential)
    {
        credential.RefreshToken = "";
        credential.AccountSubject = "";
        credential.AccountEmail = "";
        credential.AccountName = "";
        credential.FolderId = "";
        credential.FolderName = "";
        credential.ConnectedAtUtc = default;
    }

    private static string HashToken(string token) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token))).ToLowerInvariant();
    private static string FormatBytes(long value) => value >= 1024 * 1024 ? $"{value / 1024d / 1024d:0.##} MB" : $"{value / 1024d:0.##} KB";

    private const string ConfigurationSelect = @"SELECT f.id Id,f.client_id ClientId,COALESCE(c.Name,'Global') ClientName,
f.attachment_attribute_id AttachmentAttributeId,a.attribute_code AttributeCode,a.attribute_name AttributeName,
a.data_classification DataClassification,a.requires_document_number RequiresDocumentNumber,a.requires_issue_date RequiresIssueDate,
a.requires_expiry_date RequiresExpiryDate,
f.module_code ModuleCode,f.form_code FormCode,f.section_code SectionCode,f.field_key FieldKey,f.field_label FieldLabel,f.help_text HelpText,
f.is_required IsRequired,f.allow_multiple AllowMultiple,f.minimum_file_count MinimumFileCount,f.maximum_file_count MaximumFileCount,
CAST(f.allowed_extensions_json AS CHAR) AllowedExtensionsJson,CAST(f.allowed_mime_types_json AS CHAR) AllowedMimeTypesJson,
f.maximum_file_size_bytes MaximumFileSizeBytes,f.maximum_total_size_bytes MaximumTotalSizeBytes,f.owner_can_view OwnerCanView,
f.owner_can_upload OwnerCanUpload,f.owner_can_replace OwnerCanReplace,f.owner_can_delete OwnerCanDelete,f.requires_verification RequiresVerification,
f.versioning_enabled VersioningEnabled,f.requirement_scope RequirementScope,f.display_order DisplayOrder,f.effective_from_utc EffectiveFromUtc,
f.effective_until_utc EffectiveUntilUtc,f.is_active IsActive,f.created_by_user_id CreatedByUserId,f.created_at_utc CreatedAtUtc,
f.updated_by_user_id UpdatedByUserId,f.updated_at_utc UpdatedAtUtc
FROM attachment_field_configurations f
JOIN attachment_attributes a ON a.id=f.attachment_attribute_id
LEFT JOIN clients c ON c.Id=f.client_id";

    private const string AttachmentSelect = @"SELECT a.id Id,a.public_id PublicId,a.client_id ClientId,a.attachment_attribute_id AttachmentAttributeId,
a.field_configuration_id FieldConfigurationId,a.storage_server_id StorageServerId,s.server_name StorageServerName,a.entity_type EntityType,a.entity_id EntityId,
at.attribute_code AttributeCode,at.attribute_name AttributeName,f.field_label FieldLabel,a.original_file_name OriginalFileName,a.stored_file_name StoredFileName,
a.storage_key StorageKey,a.file_extension FileExtension,a.declared_mime_type DeclaredMimeType,a.detected_mime_type DetectedMimeType,
a.file_size_bytes FileSizeBytes,a.sha256_hash Sha256Hash,a.version_number VersionNumber,a.document_number DocumentNumber,a.issue_date IssueDate,
a.expiry_date ExpiryDate,a.verification_status VerificationStatus,a.verified_by_user_id VerifiedByUserId,a.verified_at_utc VerifiedAtUtc,
a.rejection_reason RejectionReason,a.malware_scan_status MalwareScanStatus,a.malware_scanned_at_utc MalwareScannedAtUtc,a.is_current IsCurrent,
a.is_deleted IsDeleted,a.uploaded_by_user_id UploadedByUserId,COALESCE(u.DisplayName,u.Email,'') UploadedByName,a.uploaded_at_utc UploadedAtUtc,
a.deleted_by_user_id DeletedByUserId,a.deleted_at_utc DeletedAtUtc
FROM entity_attachments a
JOIN attachment_attributes at ON at.id=a.attachment_attribute_id
JOIN attachment_field_configurations f ON f.id=a.field_configuration_id
JOIN attachment_storage_servers s ON s.id=a.storage_server_id
LEFT JOIN authusers u ON u.Id=a.uploaded_by_user_id";

    private const string AccessSelect = @"SELECT a.id Id,a.public_id PublicId,a.client_id ClientId,a.attachment_attribute_id AttachmentAttributeId,
a.field_configuration_id FieldConfigurationId,a.storage_server_id StorageServerId,s.server_name StorageServerName,a.entity_type EntityType,a.entity_id EntityId,
at.attribute_code AttributeCode,at.attribute_name AttributeName,f.field_label FieldLabel,a.original_file_name OriginalFileName,a.stored_file_name StoredFileName,
a.storage_key StorageKey,a.file_extension FileExtension,a.declared_mime_type DeclaredMimeType,a.detected_mime_type DetectedMimeType,
a.file_size_bytes FileSizeBytes,a.sha256_hash Sha256Hash,a.version_number VersionNumber,a.document_number DocumentNumber,a.issue_date IssueDate,
a.expiry_date ExpiryDate,a.verification_status VerificationStatus,a.verified_by_user_id VerifiedByUserId,a.verified_at_utc VerifiedAtUtc,
a.rejection_reason RejectionReason,a.malware_scan_status MalwareScanStatus,a.malware_scanned_at_utc MalwareScannedAtUtc,a.is_current IsCurrent,
a.is_deleted IsDeleted,a.uploaded_by_user_id UploadedByUserId,COALESCE(u.DisplayName,u.Email,'') UploadedByName,a.uploaded_at_utc UploadedAtUtc,
a.deleted_by_user_id DeletedByUserId,a.deleted_at_utc DeletedAtUtc,f.owner_can_view OwnerCanView,f.owner_can_upload OwnerCanUpload,
f.owner_can_replace OwnerCanReplace,f.owner_can_delete OwnerCanDelete
FROM entity_attachments a
JOIN attachment_attributes at ON at.id=a.attachment_attribute_id
JOIN attachment_field_configurations f ON f.id=a.field_configuration_id
JOIN attachment_storage_servers s ON s.id=a.storage_server_id
LEFT JOIN authusers u ON u.Id=a.uploaded_by_user_id";

    private sealed class StorageServerRow : AttachmentStorageServer
    {
        public string CredentialCipherText { get; set; } = string.Empty;
    }

    private sealed class ExistingStorageServerRow
    {
        public string StorageType { get; set; } = "";
        public string CredentialCipherText { get; set; } = "";
    }

    private class GoogleDriveConnectRow
    {
        public long Id { get; set; }
        public string StorageType { get; set; } = "";
        public string BasePath { get; set; } = "";
        public string ServiceUrl { get; set; } = "";
        public string CredentialCipherText { get; set; } = "";
        public long LinkedAttachmentCount { get; set; }
    }

    private sealed class GoogleDriveConfigurationRow : GoogleDriveConnectRow
    {
        public bool IsDefaultWriteServer { get; set; }
    }

    private sealed class GoogleDriveDisconnectRow
    {
        public long Id { get; set; }
        public string StorageType { get; set; } = "";
        public bool IsDefaultWriteServer { get; set; }
        public string CredentialCipherText { get; set; } = "";
        public long LinkedAttachmentCount { get; set; }
    }

    private sealed class AttachmentAccessRow : EntityAttachment
    {
        public bool OwnerCanView { get; set; }
        public bool OwnerCanUpload { get; set; }
        public bool OwnerCanReplace { get; set; }
        public bool OwnerCanDelete { get; set; }
    }

    private sealed class AccessTokenRow
    {
        public long Id { get; set; }
        public long AttachmentId { get; set; }
        public int IssuedToUserId { get; set; }
        public string Purpose { get; set; } = string.Empty;
        public int MaximumUses { get; set; }
        public int UseCount { get; set; }
    }

    private sealed record FileInspection(bool Ok, string DetectedMimeType, string Sha256Hash, string Error)
    {
        public static FileInspection Success(string mime, string hash) => new(true, mime, hash, "");
        public static FileInspection Fail(string error) => new(false, "", "", error);
    }
}
