using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public class RecruitmentRequestOpeningCountTests
{
    [Theory]
    [InlineData("Role: Support Engineer\nOpenings: 2\nExperience: 3 years", 2)]
    [InlineData("No. of openings: 2", 2)]
    [InlineData("Vacancies | 5", 5)]
    [InlineData("Positions = 12", 12)]
    [InlineData("We need 2 openings in the team", 2)]
    [InlineData("Openings / employment\n2 / Full-time\nLocation\nNoida / remote", 2)]
    [InlineData("Support Engineer with 2 years experience", null)]
    [InlineData("Openings: 0", null)]
    public void Reads_explicit_openings_without_substituting_experience_or_the_default(string source, int? expected) =>
        Assert.Equal(expected, RecruitmentRequestDocumentParsingService.NumberOfOpenings(source));
}
