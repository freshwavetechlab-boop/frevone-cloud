using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public sealed class PublicTrackingReferenceTests
{
    [Theory]
    [InlineData("APP_SYNTHETIC_CLIENT-000001")]
    [InlineData("APP-SYNTHETIC_CLIENT-000001")]
    [InlineData("APP-SYNTHETIC-000001")]
    [InlineData("  app-synthetic_client-000001  ")]
    public void Accepts_generated_client_references_including_underscores(string reference)
        => Assert.True(RecruitmentFormRepository.IsValidPublicTrackingReference(reference));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("APP-1")]
    [InlineData("APP CLIENT-000001")]
    [InlineData("APP-CLIENT/000001")]
    [InlineData("APP-CLIENT' OR 1=1--")]
    [InlineData("APP-CLIENT\n000001")]
    public void Rejects_missing_malformed_or_unsafe_references(string? reference)
        => Assert.False(RecruitmentFormRepository.IsValidPublicTrackingReference(reference));

    [Fact]
    public void Keeps_the_existing_database_reference_length_limit()
    {
        Assert.True(RecruitmentFormRepository.IsValidPublicTrackingReference("APP-" + new string('A', 76)));
        Assert.False(RecruitmentFormRepository.IsValidPublicTrackingReference("APP-" + new string('A', 77)));
    }
}
