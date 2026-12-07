using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class RecruitmentRequisitionEditTests
{
    private static AuthUser Creator() => new() { Id = 81, ClientId = 55, Permissions = ["recruitment.rfr.create"] };
    private static RecruitmentRequisition Request(string status = "Approved") => new() { ClientId = 55, RequestedByUserId = 81, RequesterUserId = 99, Status = status };

    [Theory]
    [InlineData("Draft", true)]
    [InlineData("Sent Back", true)]
    [InlineData("Approved", true)]
    [InlineData("Pending Approval", false)]
    [InlineData("Rejected", false)]
    [InlineData("Withdrawn", false)]
    public void CreatorCanEditOwnApprovedRequestButCannotChangeAnActiveApproval(string status, bool expected) =>
        Assert.Equal(expected, RecruitmentPermissions.CanEditRequisition(Creator(), Request(status)));

    [Fact]
    public void ActualCreatorIdentityDoesNotExpandOtherRecruitersOrSelectedRequesterRights()
    {
        var user = Creator();
        var row = Request();
        row.RequestedByUserId = 99; row.RequesterUserId = user.Id;
        Assert.False(RecruitmentPermissions.CanEditRequisition(user, row));
        user.Permissions = ["recruitment.manage"];
        Assert.False(RecruitmentPermissions.CanEditRequisition(user, row));
        user.Permissions = ["settings.manage"];
        Assert.True(RecruitmentPermissions.CanEditRequisition(user, row));
    }

    [Fact]
    public void CreatorStillNeedsCreationPermissionAndClientScope()
    {
        var user = Creator();
        user.Permissions = ["recruitment.rfr.view"];
        Assert.False(RecruitmentPermissions.CanEditRequisition(user, Request()));
        user = Creator(); user.ClientId = 66;
        Assert.False(RecruitmentPermissions.CanEditRequisition(user, Request()));
        user.ClientId = null; user.ClientAccessMode = "Selected"; user.AssignedClientIds = [66];
        Assert.False(RecruitmentPermissions.CanEditRequisition(user, Request()));
        user.AssignedClientIds = [55];
        Assert.True(RecruitmentPermissions.CanEditRequisition(user, Request()));
    }

    [Theory]
    [InlineData(false, false, false)]
    [InlineData(false, true, false)]
    [InlineData(true, false, true)]
    [InlineData(true, true, false)]
    public void PublishedChangesNeedExplicitConfirmationAtTheServer(bool published, bool confirmed, bool blocked) =>
        Assert.Equal(blocked, RecruitmentRequisitionEditPolicy.ValidateConfirmation(new(published), confirmed).Length > 0);
}
