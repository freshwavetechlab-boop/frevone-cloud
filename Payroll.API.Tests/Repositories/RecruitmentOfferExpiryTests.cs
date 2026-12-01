using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public class RecruitmentOfferExpiryTests
{
    [Fact]
    public void Reviewed_expiry_is_preserved_when_pipeline_has_a_different_default()
    {
        var today = new DateTime(2026, 11, 30);
        var joining = new DateTime(2026, 12, 15);
        var reviewed = new DateTime(2026, 12, 10);
        var saved = RecruitmentTalentRepository.ResolveOfferExpiry(joining, reviewed, 7, today);
        Assert.Equal(reviewed, saved);
        Assert.Equal(reviewed, RecruitmentTalentRepository.ResolveOfferExpiry(joining, saved, 7, today.AddDays(3)));
    }

    [Fact]
    public void Only_unset_expiry_uses_the_configured_default_and_never_exceeds_joining()
    {
        var today = new DateTime(2026, 11, 30);
        Assert.Equal(new DateTime(2026, 12, 7), RecruitmentTalentRepository.ResolveOfferExpiry(new DateTime(2026, 12, 15), null, 7, today));
        Assert.Equal(new DateTime(2026, 12, 3), RecruitmentTalentRepository.ResolveOfferExpiry(new DateTime(2026, 12, 3), null, 7, today));
        Assert.Null(RecruitmentTalentRepository.ResolveOfferExpiry(new DateTime(2026, 12, 15), null, null, today));
    }
}
