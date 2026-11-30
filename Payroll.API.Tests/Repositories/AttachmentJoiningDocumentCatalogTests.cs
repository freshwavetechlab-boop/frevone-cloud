using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public sealed class AttachmentJoiningDocumentCatalogTests
{
    [Theory]
    [InlineData("UIDAI_JOIN_DOB", "DOB")]
    [InlineData("UIDAI_JOIN_PAN", "PAN")]
    [InlineData("UIDAI_JOIN_AADHAAR", "AADHAAR")]
    [InlineData("UIDAI_JOIN_PHOTO", "PHOTO")]
    [InlineData("UIDAI_JOIN_ADDRESS", "ADDRESS")]
    [InlineData("UIDAI_JOIN_ACADEMIC", "EDUCATION")]
    [InlineData("UIDAI_JOIN_PREVIOUS_APPOINTMENT", "PREVIOUS_APPOINTMENT")]
    [InlineData("UIDAI_JOIN_RELIEVING", "EXPERIENCE")]
    [InlineData("UIDAI_JOIN_SALARY", "PAYSLIPS")]
    [InlineData("UIDAI_JOIN_REFERENCES", "REFERENCES")]
    [InlineData("UIDAI_JOIN_BANK", "BANK")]
    [InlineData("UIDAI_JOIN_UAN", "UAN")]
    [InlineData("ADHAAR_DOC", "AADHAAR")]
    [InlineData("FUTURECLIENT_JOIN_ACADEMIC", "EDUCATION")]
    [InlineData("CLIENT_JOINING_DOCUMENTS_BANK", "BANK")]
    [InlineData("RESUME", "RESUME")]
    [InlineData("CV", "RESUME")]
    [InlineData("Resume / CV", "RESUME")]
    [InlineData("Curriculum vitae", "RESUME")]
    [InlineData("CLIENT_JOINING_DOCUMENTS_CV", "RESUME")]
    public void Existing_personal_document_codes_resolve_without_new_definitions(string code, string expected)
        => Assert.Equal(expected, AttachmentRepository.JoiningDocumentKind(new() { AttributeCode = code }));

    [Fact]
    public void Shared_catalog_preserves_global_ids_and_client_overrides_without_neighboring_clients()
    {
        var global = Field(1, 0, "ADHAAR_DOC");
        var own = Field(89, 20, "UIDAI_JOIN_AADHAAR", "UIDAI_JOINING_DOCUMENTS");
        var neighbor = Field(111, 70, "AADHAAR_CARD");
        var fields = new[] { global, own, neighbor };
        Assert.Equal(89, Assert.Single(AttachmentRepository.ResolveJoiningDocuments(fields, 20, new HashSet<long> { 89 })).Id);
        Assert.Equal(1, Assert.Single(AttachmentRepository.ResolveJoiningDocuments(fields, 55, new HashSet<long> { 89 })).Id);
    }

    [Fact]
    public void Existing_published_global_binding_wins_same_kind_without_copying_its_limits()
    {
        var original = Field(88, 0, "UIDAI_JOIN_ACADEMIC", "UIDAI_JOINING_DOCUMENTS");
        original.MaximumFileSizeBytes = 3145728;
        var fallback = Field(122, 0, "EDUCATIONAL_CERTIFICATES", "PRE_ONBOARDING");
        var result = Assert.Single(AttachmentRepository.ResolveJoiningDocuments([fallback, original], 55, new HashSet<long> { 88 }));
        Assert.Same(original, result);
        Assert.Equal(3145728, result.MaximumFileSizeBytes);
        Assert.Equal("Educational Certificates", AttachmentRepository.JoiningDocumentDisplayLabel(result));
    }

    [Fact]
    public void Unrelated_sources_disabled_and_future_fields_do_not_become_requestable()
    {
        var now = new DateTime(2026, 11, 23);
        var fields = new[] { Field(1, 0, "RESUME", "WORK_ORDER"), Field(2, 0, "BANK", "CANDIDATE_APPLICATION"), Field(3, 0, "PAN_CARD"), Field(4, 0, "ADDRESS_PROOF") };
        fields[2].IsActive = false;
        fields[3].EffectiveFromUtc = now.AddDays(1);
        Assert.Empty(AttachmentRepository.ResolveJoiningDocuments(fields, 55, now: now));
        Assert.Equal(12, AttachmentRepository.JoiningDocumentDefaults.Count(item => item.SeedMissing));
    }

    [Fact]
    public void Canonical_candidate_resume_keeps_exact_binding_and_native_upload_requirements()
    {
        var resume = Field(11, 0, "RESUME", "CANDIDATE_APPLICATION");
        resume.IsRequired = true;
        resume.MinimumFileCount = resume.MaximumFileCount = 1;
        resume.AllowedExtensionsJson = "[\"pdf\",\"doc\",\"docx\",\"odt\",\"rtf\",\"txt\"]";
        resume.AllowedMimeTypesJson = "[\"application/pdf\",\"text/plain\"]";
        resume.MaximumFileSizeBytes = 3145728;
        var referral = Field(12, 0, "RESUME", "EMPLOYEE_REFERRAL");
        var unrelated = Field(13, 0, "BANK", "CANDIDATE_APPLICATION");

        var result = Assert.Single(AttachmentRepository.ResolveJoiningDocuments([resume, referral, unrelated], 55));

        Assert.Same(resume, result);
        Assert.Equal("Resume / CV", AttachmentRepository.JoiningDocumentDisplayLabel(result));
        Assert.True(result.IsRequired);
        Assert.Equal(1, result.MinimumFileCount);
        Assert.Equal(1, result.MaximumFileCount);
        Assert.Equal("[\"pdf\",\"doc\",\"docx\",\"odt\",\"rtf\",\"txt\"]", result.AllowedExtensionsJson);
        Assert.Equal("[\"application/pdf\",\"text/plain\"]", result.AllowedMimeTypesJson);
        Assert.Equal(3145728, result.MaximumFileSizeBytes);
    }

    [Fact]
    public void Published_client_resume_override_remains_one_document_and_does_not_include_neighbor()
    {
        var canonical = Field(11, 0, "RESUME", "CANDIDATE_APPLICATION");
        var own = Field(89, 20, "CV", "CLIENT_JOINING_DOCUMENTS");
        var neighbor = Field(111, 70, "CV", "CLIENT_JOINING_DOCUMENTS");
        var published = new HashSet<long> { 89, 111 };

        Assert.Same(own, Assert.Single(AttachmentRepository.ResolveJoiningDocuments([canonical, own, neighbor], 20, published)));
        Assert.Same(canonical, Assert.Single(AttachmentRepository.ResolveJoiningDocuments([canonical, own, neighbor], 55, published)));
    }

    private static AttachmentFieldConfiguration Field(long id, int client, string code, string form = "EMPLOYEE_CREATE_EDIT") => new()
    {
        Id = id, ClientId = client, AttributeCode = code, FieldKey = code, FieldLabel = code,
        ModuleCode = form == "EMPLOYEE_CREATE_EDIT" ? "EMPLOYEE" : "RECRUITMENT", FormCode = form, IsActive = true
    };
}
