using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public sealed class EmployeeProfileDocumentTests
{
    private static readonly DateTime Now = new(2026, 11, 29, 12, 0, 0, DateTimeKind.Utc);

    [Fact]
    public void Direct_bulk_employee_gets_shared_personal_and_custom_employee_documents_without_talent_record()
    {
        var aadhaar = Field(1, "AADHAAR_CARD", employee: true);
        var bank = Field(2, "BANK_PASS_BOOK"); bank.IsRequired = true;
        var custom = Field(3, "CUSTOM_MEDICAL_DECLARATION", employee: true); custom.IsRequired = true;
        var result = Build([aadhaar, bank, custom]);
        Assert.Equal(new long[] { 1, 2, 3 }, result.Configurations.Select(field => field.Id));
        Assert.True(result.Configurations.Single(field => field.Id == 2).OwnerCanUpload);
        Assert.True(result.Configurations.Single(field => field.Id == 3).IsRequired);
        Assert.Empty(result.Attachments);
    }

    [Fact]
    public void Custom_required_preonboarding_master_is_available_without_alias_or_talent_record()
    {
        var required = Field(1, "SITE_MEDICAL_FITNESS"); required.IsRequired = true;
        var unrelated = Field(2, "SITE_MEDICAL_FITNESS", form: "WORK_ORDER"); unrelated.IsRequired = true;
        var optional = Field(3, "OPTIONAL_PRE_DOCUMENT");
        var result = Build([required, unrelated, optional]);
        Assert.Equal(1, Assert.Single(result.Configurations).Id);
        Assert.True(Assert.Single(result.Configurations).IsRequired);
    }

    [Fact]
    public void Completed_exact_custom_personal_collection_is_visible_but_uncollected_custom_candidate_document_is_hidden()
    {
        var custom = Field(1, "SITE_MEDICAL_FITNESS");
        var collected = File(1, "CANDIDATE", 901); Complete(collected);
        var uncollected = File(1, "CANDIDATE", 901);
        var result = Build([custom], [collected, uncollected], linked: [901]);
        Assert.Equal(1, Assert.Single(result.Configurations).Id);
        Assert.Equal(collected.PublicId, Assert.Single(result.Attachments).PublicId);
    }

    [Fact]
    public void Linked_offer_files_keep_original_identity_and_map_aliases_to_one_tile()
    {
        var global = Field(1, "AADHAAR_CARD", employee: true);
        var published = Field(89, "UIDAI_JOIN_AADHAAR", client: 20, form: "UIDAI_JOINING_DOCUMENTS");
        var candidate = File(89, "CANDIDATE", 901, hash: "SAME"); Complete(candidate);
        var employeeDuplicate = File(1, "EMPLOYEE", 10, hash: "SAME");
        var result = Build([global, published], [candidate, employeeDuplicate], linked: [901], published: [89]);
        var field = Assert.Single(result.Configurations);
        var file = Assert.Single(result.Attachments);
        Assert.Equal(89, field.Id);
        Assert.Equal(candidate.PublicId, file.PublicId);
        Assert.Equal(89, file.FieldConfigurationId);
        Assert.Equal(89, file.DisplayFieldConfigurationId);
        Assert.Equal("CANDIDATE", file.EntityType);
        Assert.Equal(901, file.EntityId);
        Assert.True(file.FromOfferDocuments);
        Assert.True(file.ReadOnly);
        Assert.False(employeeDuplicate.ReadOnly);
    }

    [Fact]
    public void Existing_noncanonical_source_configuration_id_is_never_rewritten()
    {
        var global = Field(1, "AADHAAR_CARD", employee: true);
        var own = Field(89, "CLIENT_JOINING_DOCUMENTS_AADHAAR", client: 20);
        var original = File(1, "CANDIDATE", 901);
        var result = Build([global, own], [original], linked: [901]);
        var file = Assert.Single(result.Attachments);
        Assert.Equal(1, file.FieldConfigurationId);
        Assert.Equal(89, file.DisplayFieldConfigurationId);
    }

    [Fact]
    public void Wrong_employee_neighboring_client_and_referral_only_candidate_are_excluded()
    {
        var field = Field(1, "BANK_PASS_BOOK");
        var own = File(1, "CANDIDATE", 901);
        var neighboring = File(1, "CANDIDATE", 901); neighboring.ClientId = 30;
        var anotherEmployee = File(1, "EMPLOYEE", 11);
        var referred = File(1, "CANDIDATE", 902);
        var result = Build([field], [own, neighboring, anotherEmployee, referred], linked: [901]);
        Assert.Equal(own.PublicId, Assert.Single(result.Attachments).PublicId);
        Assert.True(AttachmentRepository.IsEssOnlyCandidateDocumentAccess(Actor(), referred));
    }

    [Fact]
    public void Completed_collection_must_match_client_candidate_and_original_field()
    {
        var field = Field(1, "PAN_CARD");
        var cases = Enumerable.Range(0, 5).Select(_ => File(1, "CANDIDATE", 901)).ToArray();
        foreach (var file in cases) Complete(file);
        cases[1].CollectionStatus = "Open";
        cases[2].CollectionClientId = 30;
        cases[3].CollectionCandidateId = 902;
        cases[4].CollectionFieldConfigurationId = 2;
        Assert.Equal(cases[0].PublicId, Assert.Single(Build([field], cases, linked: [901]).Attachments).PublicId);
    }

    [Fact]
    public void Signed_offer_upload_can_be_read_but_uncollected_offer_pdf_process_and_resume_are_hidden()
    {
        var offer = Field(1, "OFFER_LETTER");
        var process = Field(2, "BANK", form: "WORK_ORDER");
        var resume = Field(3, "RESUME", form: "CANDIDATE_APPLICATION");
        var collected = File(1, "CANDIDATE", 901); Complete(collected);
        var generated = File(1, "CANDIDATE", 901);
        var result = Build([offer, process, resume], [collected, generated, File(2, "CANDIDATE", 901), File(3, "CANDIDATE", 901)], linked: [901]);
        Assert.Single(result.Configurations);
        Assert.Equal(collected.PublicId, Assert.Single(result.Attachments).PublicId);
        Assert.False(AttachmentRepository.IsEssOnlyCandidateDocumentAccess(Actor(), new EntityAttachment { EntityType = "CANDIDATE", AttributeCode = "RESUME" }));
    }

    [Fact]
    public void Completed_collected_resume_is_readonly_without_inheriting_native_required_or_upload_flags()
    {
        var resume = Field(3, "RESUME", form: "CANDIDATE_APPLICATION");
        resume.IsRequired = true; resume.MinimumFileCount = 1;
        resume.OwnerCanReplace = resume.OwnerCanDelete = true;
        var collected = File(3, "CANDIDATE", 901); Complete(collected);
        var uncollected = File(3, "CANDIDATE", 901);
        var result = Build([resume], [collected, uncollected], linked: [901], hasRequest: true,
            requirements: [new() { FieldConfigurationId = 3, Required = false }]);

        var field = Assert.Single(result.Configurations);
        var file = Assert.Single(result.Attachments);
        Assert.Equal(collected.PublicId, file.PublicId);
        Assert.True(file.FromOfferDocuments);
        Assert.True(file.ReadOnly);
        Assert.False(field.IsRequired);
        Assert.Equal(0, field.MinimumFileCount);
        Assert.False(field.OwnerCanUpload);
        Assert.False(field.OwnerCanReplace);
        Assert.False(field.OwnerCanDelete);
        Assert.True(resume.IsRequired);
        Assert.True(resume.OwnerCanUpload);
        Assert.True(resume.OwnerCanReplace);
        Assert.True(resume.OwnerCanDelete);
    }

    [Theory]
    [InlineData("Open", 20, 901, 3)]
    [InlineData("Completed", 30, 901, 3)]
    [InlineData("Completed", 20, 902, 3)]
    [InlineData("Completed", 20, 901, 4)]
    public void Resume_collection_must_be_completed_for_exact_client_candidate_and_configuration(string status, int client, long candidate, long configuration)
    {
        var resume = Field(3, "RESUME", form: "CANDIDATE_APPLICATION");
        var file = File(3, "CANDIDATE", 901); Complete(file);
        file.CollectionStatus = status; file.CollectionClientId = client;
        file.CollectionCandidateId = candidate; file.CollectionFieldConfigurationId = configuration;

        var result = Build([resume], [file], linked: [901]);

        Assert.Empty(result.Configurations);
        Assert.Empty(result.Attachments);
    }

    [Fact]
    public void Explicit_employee_resume_configuration_retains_existing_self_upload_and_required_rules()
    {
        var resume = Field(3, "RESUME", employee: true); resume.IsRequired = true; resume.OwnerCanReplace = true;

        var field = Assert.Single(Build([resume]).Configurations);

        Assert.True(field.IsRequired);
        Assert.True(field.OwnerCanUpload);
        Assert.True(field.OwnerCanReplace);
    }

    [Fact]
    public void Resume_only_becomes_required_from_its_actual_public_request_requirement()
    {
        var resume = Field(3, "RESUME", form: "CANDIDATE_APPLICATION");
        var file = File(3, "CANDIDATE", 901); Complete(file);

        var field = Assert.Single(Build([resume], [file], linked: [901], hasRequest: true,
            requirements: [new() { FieldConfigurationId = 3, Required = true }]).Configurations);

        Assert.True(field.IsRequired);
        Assert.Equal(1, field.MinimumFileCount);
        Assert.False(field.OwnerCanUpload);
        Assert.False(resume.IsRequired);
    }

    [Fact]
    public void Hidden_inactive_expired_future_and_other_client_configurations_do_not_leak()
    {
        var hidden = Field(1, "PAN_CARD"); hidden.OwnerCanView = false; hidden.OwnerCanUpload = false;
        var inactive = Field(2, "BANK"); inactive.IsActive = false;
        var expired = Field(3, "ADDRESS_PROOF"); expired.EffectiveUntilUtc = Now.AddMinutes(-1);
        var future = Field(4, "EDUCATIONAL_CERTIFICATES"); future.EffectiveFromUtc = Now.AddMinutes(1);
        var otherClient = Field(5, "AADHAAR_CARD", client: 30);
        var result = Build([hidden, inactive, expired, future, otherClient],
            Enumerable.Range(1, 5).Select(id => File(id, "CANDIDATE", 901)), linked: [901]);
        Assert.Empty(result.Configurations);
        Assert.Empty(result.Attachments);
    }

    [Fact]
    public void Request_requirements_add_mandatory_flags_without_hiding_newly_mandatory_masters_or_mutating_catalog()
    {
        var requested = Field(1, "PAN_CARD");
        var mandatory = Field(2, "BANK"); mandatory.IsRequired = true;
        var optional = Field(3, "ADDRESS_PROOF");
        var result = Build([requested, mandatory, optional], requirements:
            [new() { FieldConfigurationId = 1, Required = true }, new() { FieldConfigurationId = 2, Required = false }], hasRequest: true);
        Assert.Equal(new long[] { 1, 2 }, result.Configurations.Select(field => field.Id));
        Assert.All(result.Configurations, field => { Assert.True(field.IsRequired); Assert.True(field.MinimumFileCount >= 1); });
        Assert.False(requested.IsRequired);
        Assert.Equal(0, requested.MinimumFileCount);
    }

    [Fact]
    public void Requested_alias_maps_required_flag_to_existing_canonical_configuration()
    {
        var global = Field(1, "PAN_CARD");
        var own = Field(2, "CLIENT_JOIN_PAN", client: 20);
        var result = Build([global, own], requirements: [new() { FieldConfigurationId = 1, Required = true }], hasRequest: true);
        var field = Assert.Single(result.Configurations);
        Assert.Equal(2, field.Id);
        Assert.True(field.IsRequired);
    }

    [Fact]
    public void Required_effective_alias_minimum_is_preserved_when_canonical_master_has_no_minimum()
    {
        var canonical = Field(1, "PAN_CARD");
        var requiredAlias = Field(2, "CLIENT_JOIN_PAN", employee: true); requiredAlias.IsRequired = true; requiredAlias.MinimumFileCount = 3;
        var result = Build([canonical, requiredAlias]);
        var field = Assert.Single(result.Configurations);
        Assert.Equal(1, field.Id);
        Assert.True(field.IsRequired);
        Assert.Equal(3, field.MinimumFileCount);
    }

    [Fact]
    public void Conflicting_nonnull_candidate_or_same_client_roster_employee_links_are_rejected()
    {
        var candidates = new AttachmentRepository.EmployeeDocumentLink[]
        {
            new() { CandidateId = 901, EmployeeId = 10 }, new() { CandidateId = 902, EmployeeId = 11 },
            new() { CandidateId = 903, EmployeeId = 10 }, new() { CandidateId = 904, EmployeeId = null }
        };
        var roster = new AttachmentRepository.EmployeeDocumentLink[]
        {
            new() { CandidateId = 901, EmployeeId = 10 }, new() { CandidateId = 902, EmployeeId = 10 },
            new() { CandidateId = 903, EmployeeId = 11 }, new() { CandidateId = 904, EmployeeId = 10 },
            new() { CandidateId = 905, EmployeeId = 10 }, new() { CandidateId = 905, EmployeeId = 11 },
            new() { CandidateId = 906, EmployeeId = null }
        };
        Assert.Equal(new long[] { 901, 904 }, AttachmentRepository.ResolveEmployeeDocumentCandidateLinks(candidates, roster, 10).Order());
    }

    [Fact]
    public void Upload_only_field_keeps_its_tile_without_exposing_existing_files_and_hidden_files_still_limit_upload()
    {
        var field = Field(1, "PAN_CARD"); field.OwnerCanView = false; field.MaximumFileCount = 1; field.AllowMultiple = true;
        var existing = File(1, "CANDIDATE", 901);
        var visible = Build([field], [existing], linked: [901]);
        Assert.True(Assert.Single(visible.Configurations).OwnerCanUpload);
        Assert.Empty(visible.Attachments);
        var forUpload = AttachmentRepository.BuildEmployeeProfileDocuments([field], new HashSet<long>(), 10, 20,
            new HashSet<long> { 901 }, [], false, [existing], Now, includeHiddenAttachments: true);
        Assert.Single(forUpload.Attachments);
        Assert.Contains("Maximum 1", AttachmentRepository.ValidateEmployeeDocumentUpload(field, forUpload.Attachments, 10));
    }

    [Fact]
    public void Owner_upload_policy_and_limits_survive_projection_and_source_metadata_is_not_serialized()
    {
        var field = Field(1, "PAN_CARD"); field.OwnerCanUpload = false; field.MaximumFileSizeBytes = 1234;
        var file = File(1, "CANDIDATE", 901); Complete(file);
        var result = Build([field], [file], linked: [901]);
        Assert.False(Assert.Single(result.Configurations).OwnerCanUpload);
        Assert.Equal(1234, Assert.Single(result.Configurations).MaximumFileSizeBytes);
        var json = JsonSerializer.Serialize(result, new JsonSerializerOptions(JsonSerializerDefaults.Web));
        Assert.Contains("displayFieldConfigurationId", json);
        Assert.DoesNotContain("collectionStatus", json);
        Assert.DoesNotContain("sha256Hash", json);
        Assert.DoesNotContain("storageKey", json);
    }

    [Fact]
    public void Existing_joining_files_prevent_single_slot_duplicates_and_count_toward_multiple_file_limits()
    {
        var field = Field(1, "PAN_CARD"); field.OwnerCanReplace = true;
        var candidate = File(1, "CANDIDATE", 901); candidate.ReadOnly = true; candidate.FileSizeBytes = 70;
        Assert.Contains("joining documents", AttachmentRepository.ValidateEmployeeDocumentUpload(field, [candidate], 10));
        field.AllowMultiple = true; field.MaximumFileCount = 1;
        Assert.Contains("Maximum 1", AttachmentRepository.ValidateEmployeeDocumentUpload(field, [candidate], 10));
        field.MaximumFileCount = 3; field.MaximumTotalSizeBytes = 100;
        Assert.Contains("Combined file size", AttachmentRepository.ValidateEmployeeDocumentUpload(field, [candidate], 40));
        Assert.Null(AttachmentRepository.ValidateEmployeeDocumentUpload(field, [candidate], 30));
    }

    [Fact]
    public void Self_scope_requires_active_ess_permission_exact_employee_and_allowed_client()
    {
        var user = Actor();
        Assert.True(AttachmentRepository.EmployeeDocumentClientAllowed(user, 10, 20));
        Assert.False(AttachmentRepository.EmployeeDocumentClientAllowed(user, 11, 20));
        Assert.False(AttachmentRepository.EmployeeDocumentClientAllowed(user, 10, 30));
        user.ClientAccessMode = "Selected"; user.AssignedClientIds = [30];
        Assert.False(AttachmentRepository.EmployeeDocumentClientAllowed(user, 10, 20));
        user.AssignedClientIds = [20];
        Assert.True(AttachmentRepository.EmployeeDocumentClientAllowed(user, 10, 20));
        user.MustChangePassword = true;
        Assert.False(AttachmentRepository.EmployeeDocumentClientAllowed(user, 10, 20));
        user.MustChangePassword = false; user.Permissions = ["employees.manage"];
        Assert.False(AttachmentRepository.EmployeeDocumentClientAllowed(user, 10, 20));
    }

    private static EmployeeProfileDocuments Build(IEnumerable<AttachmentFieldConfiguration> fields,
        IEnumerable<AttachmentRepository.EmployeeDocumentAttachmentRow>? files = null, long[]? linked = null, long[]? published = null,
        AttachmentRepository.EmployeeDocumentRequirement[]? requirements = null, bool hasRequest = false) =>
        AttachmentRepository.BuildEmployeeProfileDocuments(fields, (published ?? []).ToHashSet(), 10, 20, (linked ?? []).ToHashSet(),
            requirements ?? [], hasRequest, files ?? [], Now);

    private static AuthUser Actor() => new() { Id = 7, IsActive = true, EmployeeId = 10, ClientId = 20, Permissions = ["ess.self"] };

    private static AttachmentFieldConfiguration Field(long id, string code, int client = 0, bool employee = false, string? form = null) => new()
    {
        Id = id, ClientId = client, AttachmentAttributeId = id + 100, AttributeCode = code, FieldKey = code, FieldLabel = code,
        ModuleCode = employee ? "EMPLOYEE" : "RECRUITMENT", FormCode = form ?? (employee ? "EMPLOYEE_PROFILE" : "PRE_ONBOARDING"),
        IsActive = true, OwnerCanView = true, OwnerCanUpload = true, DisplayOrder = (int)id
    };

    private static AttachmentRepository.EmployeeDocumentAttachmentRow File(long field, string entity, long entityId, string hash = "") => new()
    {
        Id = field, PublicId = Guid.NewGuid(), ClientId = 20, FieldConfigurationId = field, EntityType = entity, EntityId = entityId,
        IsCurrent = true, Sha256Hash = hash, AttributeCode = "BANK_PASS_BOOK", UploadedAtUtc = Now
    };

    private static void Complete(AttachmentRepository.EmployeeDocumentAttachmentRow file)
    {
        file.CollectionRequestId = 55; file.CollectionFieldConfigurationId = file.FieldConfigurationId;
        file.CollectionClientId = file.ClientId; file.CollectionCandidateId = file.EntityId; file.CollectionStatus = "Completed";
    }
}
