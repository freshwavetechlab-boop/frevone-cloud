using Microsoft.Extensions.Logging.Abstractions;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public class RecruitmentAtsEvidenceSourceTests
{
    [Theory]
    [InlineData("Noida / remote", "Noida", "", 1)]
    [InlineData("Delhi or Noida", "Noida", "", 1)]
    [InlineData("Noida / remote", "Pune", "Previous employer in Noida", 0)]
    [InlineData("Noida", "GreaterNoidaTech", "", 0)]
    public void Alternative_job_locations_match_the_candidate_city_at_word_boundaries(string expected, string actual, string text, decimal ratio) =>
        Assert.Equal(ratio, RecruitmentTalentRepository.LocationCriterionRatio(expected, actual, text));

    [Fact]
    public void Role_and_qualification_semantics_never_use_the_resume_header_or_declaration()
    {
        var service = new RecruitmentSemanticScoringService(null!, NullLogger<RecruitmentSemanticScoringService>.Instance);
        RecruitmentResumeSection[] sections = [
            new() { SectionCode = "GENERAL", Content = "Synthetic Example\nResume\nI hereby declare that the above qualifications and employment details are true." },
            new() { SectionCode = "EXPERIENCE", Content = "Support Engineer | Example Laboratory\nMaintained support workflows." },
            new() { SectionCode = "EDUCATION", Content = "Bachelor of Engineering | Example University\nAll names, employers, education details and achievements in this CV are synthetic.\nThe example.com email is a non-delivery fixture; no phone number, government ID or signature is supplied." }
        ];
        var role = service.CreateCriterionDocument("roleSimilarity", sections, "Support Engineer");
        Assert.Contains("Support Engineer | Example Laboratory", role.Chunks);
        Assert.DoesNotContain(role.Chunks, chunk => chunk.Contains("declare") || chunk.Contains("Synthetic Example") || chunk.Contains("Bachelor"));
        var qualification = service.CreateCriterionDocument("qualification", sections, "Bachelor of Engineering");
        Assert.Contains("Bachelor of Engineering | Example University", qualification.Chunks);
        Assert.DoesNotContain(qualification.Chunks, chunk => chunk.Contains("declare") || chunk.Contains("Synthetic Example") || chunk.Contains("Support Engineer") || chunk.Contains("All names") || chunk.Contains("fixture"));
        Assert.Empty(service.CreateCriterionDocument("certifications", sections, "").Chunks);
        Assert.Empty(service.CreateDocument("Resume\nI hereby declare that the above details are true.", "Curriculum Vitae").Chunks);
    }
}
