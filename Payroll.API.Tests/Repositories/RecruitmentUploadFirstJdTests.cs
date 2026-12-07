using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public sealed class RecruitmentUploadFirstJdTests
{
    private static RecruitmentJobDescriptionVersion Criteria() => new()
    {
        Title = "Synthetic role",
        Summary = "",
        Responsibilities = [],
        Skills = [new() { SkillName = "Research", IsRequired = true, MinimumYears = 2, WeightPercent = 100 }]
    };

    [Fact]
    public void Reviewed_ats_criteria_can_be_approved_without_retyping_the_uploaded_jd()
    {
        Assert.Equal("", RecruitmentPipelineRepository.ValidateJobDescriptionCompleteness(Criteria()));
    }

    [Fact]
    public void Upload_first_does_not_bypass_skill_or_weight_validation()
    {
        var row = Criteria();
        row.Skills = [];
        Assert.Contains("skill", RecruitmentPipelineRepository.ValidateJobDescriptionCompleteness(row));
        row = Criteria(); row.Skills[0].IsRequired = false;
        Assert.Contains("must-have", RecruitmentPipelineRepository.ValidateJobDescriptionCompleteness(row));
        row = Criteria(); row.Skills[0].MinimumYears = -1;
        Assert.NotEmpty(RecruitmentPipelineRepository.ValidateJobDescriptionCompleteness(row));
        row = Criteria(); row.Skills[0].WeightPercent = 101;
        Assert.NotEmpty(RecruitmentPipelineRepository.ValidateJobDescriptionCompleteness(row));
    }

    [Fact]
    public void Existing_narrative_content_is_preserved_by_validation()
    {
        var row = Criteria();
        row.Summary = "Existing detailed summary";
        row.Responsibilities = [new() { ResponsibilityText = "Existing responsibility" }];
        Assert.Empty(RecruitmentPipelineRepository.ValidateJobDescriptionCompleteness(row));
        Assert.Equal("Existing detailed summary", row.Summary);
        Assert.Equal("Existing responsibility", Assert.Single(row.Responsibilities).ResponsibilityText);
    }
}
