namespace Payroll.API.Tests.Repositories;
public class TrackingPinResetBoundaryTests
{
    private static string Root()
    {
        var directory=new DirectoryInfo(AppContext.BaseDirectory);
        while(directory is not null && !File.Exists(Path.Combine(directory.FullName,"Payroll.API","Program.cs"))) directory=directory.Parent;
        return directory?.FullName ?? throw new InvalidOperationException("Repository root not found.");
    }
    [Fact]
    public void DeploymentSqlAndInitializerStayEquivalentAndOnlyAddTheNewTable()
    {
        var root=Root();
        var sql=File.ReadAllText(Path.Combine(root,"Payroll.API/Database/Migrations/20261208_tracking_pin_reset.sql")).Trim();
        var source=File.ReadAllText(Path.Combine(root,"Payroll.API/Repositories/RecruitmentFormRepository.TrackingPinReset.cs"));
        Assert.Contains(sql,source);Assert.StartsWith("CREATE TABLE IF NOT EXISTS recruitment_tracking_pin_resets",sql);
        Assert.DoesNotContain("ALTER TABLE",sql);Assert.DoesNotContain("DROP",sql);Assert.DoesNotContain("UPDATE",sql);
    }
    [Fact]
    public void ConfirmationIsScopedAndAtomicAndNeverUsesRequestEmailAsTheRecipient()
    {
        var source=File.ReadAllText(Path.Combine(Root(),"Payroll.API/Repositories/RecruitmentFormRepository.TrackingPinReset.cs"));
        Assert.Contains("p.PublicSlug=@Slug FOR UPDATE",source);
        Assert.Contains("p.ClientId=r.ClientId",source);
        Assert.Contains("SHA2(s.NormalizedEmail,256)=@EmailHash FOR UPDATE",source);
        Assert.Contains("a.Id=@ApplicationId",source);
        Assert.Contains("WHERE CandidateId=@CandidateId AND ClientId=@ClientId",source);
        Assert.Contains("trackingSession.RevokedAtUtc=UTC_TIMESTAMP(6)",source);
        Assert.Contains("SET ConsumedAtUtc=UTC_TIMESTAMP(6)",source);
        Assert.Contains("AttemptCount=AttemptCount+1",source);
        Assert.Contains("notifications.SendDirectAsync(subject.Email",source);
        var confirm=source[source.IndexOf("public async Task<string> ConfirmTrackingPinResetAsync")..];
        Assert.Contains("await db.BeginTransactionAsync(ct)",confirm);
        Assert.Contains("await tx.CommitAsync(ct)",confirm);
        Assert.DoesNotContain("InitializeTrackingPinResetSchemaAsync",confirm);
    }
}
