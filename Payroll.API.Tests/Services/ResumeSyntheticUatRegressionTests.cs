using System.Text;
using Microsoft.Extensions.Logging.Abstractions;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public class ResumeSyntheticUatRegressionTests
{
    private static ResumeParsingService Parser() => new(null!, null!, NullLogger<ResumeParsingService>.Instance);

    // Source checked against the supplied synthetic Test-client PDFs, including
    // their ISO year-month timelines and explicit absence of a contact number.
    private static string Source(bool trainee) => $"""
TEST CLIENT 51 | Synthetic data | No external delivery
1
TA-QA / CANDIDATE CV
Synthetic Example
Candidate reference: SYN-CANDIDATE
Synthetic UAT record - Test client only
synthetic@example.test | Noida | Available: 2026-12-15
PROFILE
{(trainee ? "Hospitality service trainee with 6 months of experience assisting guests, maintaining reservation records and responding to service requests." : "Software support engineer with 5 years of experience investigating JavaScript and SQL issues, managing customer escalations and documenting reliable fixes.")}
Total career experience
{(trainee ? "0.5" : "5")} years
Target role
Software Support Engineer
Current / expected pay
INR 30,000 / INR 35,000 per month
SKILLS
{(trainee ? "Hospitality service, Guest relations, Reservation handling, Basic spreadsheets" : "JavaScript, SQL, Customer support, REST APIs, Browser developer tools, Incident management")}
EXPERIENCE
{(trainee ? "Guest Services Trainee | TA-QA-Hospitality Training House" : "Software Support Engineer | TA-QA-CloudDesk Labs")}
{(trainee ? "2026-06" : "2024-11")} to 2026-11
- Handled application or guest requests with recorded follow-up notes.
{(trainee ? "" : "Application Support Associate | TA-QA-HelpStack Systems\n2021-11 to 2024-10\n- Used SQL and browser diagnostics to resolve data issues.")}
EDUCATION
{(trainee ? "Diploma in Hospitality Operations | TA-QA-Synthetic Hospitality Academy | 2026" : "B.Tech in Computer Science | TA-QA-Synthetic Institute of Technology | 2021")}
All names, employers, education details and achievements in this CV are synthetic. The example.com email is a
non-delivery fixture; no phone number, government ID or signature is supplied.
""";

    [Theory]
    [InlineData(false, 60, "TA-QA-CloudDesk Labs", "Software Support Engineer", "B.Tech in Computer Science")]
    [InlineData(true, 6, "TA-QA-Hospitality Training House", "Guest Services Trainee", "Diploma in Hospitality Operations")]
    public async Task Iso_month_roles_preserve_actual_profession_and_missing_phone(bool trainee, int months, string company, string title, string qualification)
    {
        var bytes = Encoding.UTF8.GetBytes(Source(trainee));
        var parsed = await Parser().ParseAsync(new MemoryStream(bytes), "synthetic-source.txt", bytes.Length, default);
        Assert.Empty(parsed.Facts.Phone);
        Assert.Equal(months, parsed.Facts.TotalExperienceMonths);
        Assert.Equal(company, parsed.Facts.CurrentCompany);
        Assert.Equal(title, parsed.Facts.CurrentTitle);
        Assert.Contains(qualification, parsed.Facts.HighestQualification);
        Assert.DoesNotContain("All names", parsed.Facts.HighestQualification, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("no phone", parsed.Facts.HighestQualification, StringComparison.OrdinalIgnoreCase);
    }

    [UatPdfSourceTheory]
    [InlineData("TA-QA-CV-Aarav.pdf", 60, "TA-QA-CloudDesk Labs", "Software Support Engineer")]
    [InlineData("TA-QA-CV-Rohan.pdf", 6, "TA-QA-Hospitality Training House", "Guest Services Trainee")]
    public async Task Original_Uat_pdf_preserves_career_and_never_invents_a_phone(string filename, int months, string company, string title)
    {
        var path = Path.Combine(Environment.GetEnvironmentVariable("HRMS_TA_UAT_SOURCE_FOLDER")!, filename);
        await using var stream = File.OpenRead(path);
        var parsed = await Parser().ParseAsync(stream, filename, stream.Length, default);
        Assert.Empty(parsed.Facts.Phone);
        Assert.Equal(months, parsed.Facts.TotalExperienceMonths);
        Assert.Equal(company, parsed.Facts.CurrentCompany);
        Assert.Equal(title, parsed.Facts.CurrentTitle);
    }

    [UatPdfSourceTheory]
    [InlineData("TA-QA-Hiring-Request.pdf")]
    [InlineData("TA-QA-JD-Software-Support-Engineer.pdf")]
    public async Task Original_Uat_hiring_documents_preserve_two_openings(string filename)
    {
        var path = Path.Combine(Environment.GetEnvironmentVariable("HRMS_TA_UAT_SOURCE_FOLDER")!, filename);
        await using var stream = File.OpenRead(path);
        var parsed = await Parser().ParseAsync(stream, filename, stream.Length, default);
        Assert.Equal(2, RecruitmentRequestDocumentParsingService.NumberOfOpenings(parsed.Text));
    }
}

public sealed class UatPdfSourceTheoryAttribute : TheoryAttribute
{
    public UatPdfSourceTheoryAttribute()
    {
        if (!Directory.Exists(Environment.GetEnvironmentVariable("HRMS_TA_UAT_SOURCE_FOLDER"))) Skip = "Set HRMS_TA_UAT_SOURCE_FOLDER to the supplied synthetic UAT PDF folder for original-file verification.";
    }
}
