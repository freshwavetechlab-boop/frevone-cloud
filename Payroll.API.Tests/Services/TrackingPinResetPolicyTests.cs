using Payroll.API.Models;
namespace Payroll.API.Tests.Services;
public class TrackingPinResetPolicyTests
{
    [Theory]
    [InlineData("012345",true)]
    [InlineData("123456",true)]
    [InlineData("12345",false)]
    [InlineData("1234567",false)]
    [InlineData("123456\n",false)]
    [InlineData(" 123456",false)]
    [InlineData("ABCDEF",false)]
    [InlineData(null,false)]
    public void OnlySixAsciiDigitsAreValid(string? value,bool valid) => Assert.Equal(valid,TrackingPinResetPolicy.IsSixDigits(value));
    [Fact]
    public void ResetProofCannotBeReusedAsAnApplicationOtpOrTrackingToken()
    {
        const string token="opaque-random-token";
        Assert.NotEqual(TrackingPinResetPolicy.Hash(token),TrackingPinResetPolicy.TokenHash(token));
        Assert.NotEqual(TrackingPinResetPolicy.Hash(token+":123456"),TrackingPinResetPolicy.CodeHash(token,"123456"));
        Assert.NotEqual(TrackingPinResetPolicy.CodeHash(token,"123456"),TrackingPinResetPolicy.CodeHash("another-token","123456"));
        Assert.NotEqual(TrackingPinResetPolicy.CodeHash(token,"123456"),TrackingPinResetPolicy.CodeHash(token,"654321"));
    }
    [Fact]
    public void RequiresMatchingNewPinAndValidEmailCode()
    {
        var request=new ConfirmTrackingPinReset {ResetToken="opaque",Code="123456",NewPin="012345",ConfirmPin="012345"};
        Assert.Empty(TrackingPinResetPolicy.Validate(request));
        request.ConfirmPin="999999";Assert.NotEmpty(TrackingPinResetPolicy.Validate(request));
        request.ConfirmPin=request.NewPin;request.Code="12345";Assert.NotEmpty(TrackingPinResetPolicy.Validate(request));
        request.Code="123456";request.NewPin="1234567";Assert.NotEmpty(TrackingPinResetPolicy.Validate(request));
        request.NewPin="012345";request.ResetToken=new string('x',201);Assert.NotEmpty(TrackingPinResetPolicy.Validate(request));
    }
    [Fact]
    public void CodeExpiresAtBoundaryAndCannotBeReplayedOrBruteForced()
    {
        var now=new DateTime(2026,12,8,12,0,0,DateTimeKind.Utc);
        Assert.True(TrackingPinResetPolicy.CanVerify(now.AddMinutes(1),null,0,now));
        Assert.True(TrackingPinResetPolicy.CanVerify(now.AddMinutes(1),null,4,now));
        Assert.False(TrackingPinResetPolicy.CanVerify(now,null,0,now));
        Assert.False(TrackingPinResetPolicy.CanVerify(now.AddMinutes(-1),null,0,now));
        Assert.False(TrackingPinResetPolicy.CanVerify(now.AddMinutes(1),now,0,now));
        Assert.False(TrackingPinResetPolicy.CanVerify(now.AddMinutes(1),null,5,now));
    }
    [Fact]
    public void RequestResponseDoesNotRevealWhetherAnIdentityExistsOrReturnACode()
    {
        var response=new TrackingPinResetChallenge {ResetToken="opaque"};
        Assert.StartsWith("If the application reference and registered email match",response.Message);
        var json=System.Text.Json.JsonSerializer.Serialize(response);
        Assert.DoesNotContain("EmailHash",json);Assert.DoesNotContain("CodeHash",json);
        Assert.Equal(60,response.ResendAfterSeconds);
    }
}
