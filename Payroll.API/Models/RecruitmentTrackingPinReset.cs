using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
namespace Payroll.API.Models;

public sealed class RequestTrackingPinReset
{
    public string ApplicationCode { get; set; } = "";
    public string Email { get; set; } = "";
}
public sealed class ConfirmTrackingPinReset
{
    public string ResetToken { get; set; } = "";
    public string Code { get; set; } = "";
    public string NewPin { get; set; } = "";
    public string ConfirmPin { get; set; } = "";
}
public sealed class TrackingPinResetChallenge
{
    public string ResetToken { get; set; } = "";
    public DateTime ExpiresAtUtc { get; set; }
    public int ResendAfterSeconds { get; set; } = 60;
    public string Message { get; set; } = "If the application reference and registered email match, a reset code will be sent. Check your inbox and spam folder.";
}
public static class TrackingPinResetPolicy
{
    public static string TokenHash(string token) => Hash("tracking-pin-reset:" + token);
    public static string CodeHash(string token, string code) => Hash("tracking-pin-reset-code:" + token + ":" + code);
    public static string Hash(string value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value))).ToLowerInvariant();
    public static bool IsSixDigits(string? value) => value is not null && value.Length == 6 && Regex.IsMatch(value, "^[0-9]{6}$", RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(100));
    public static string Validate(ConfirmTrackingPinReset request)
    {
        if (string.IsNullOrWhiteSpace(request.ResetToken) || request.ResetToken.Length > 200 || !IsSixDigits(request.Code)) return "Enter the 6-digit reset code from your email.";
        if (!IsSixDigits(request.NewPin)) return "Choose a 6-digit tracking PIN.";
        if (request.NewPin != request.ConfirmPin) return "The new PIN and confirmation must match.";
        return "";
    }
    public static bool CanVerify(DateTime expires, DateTime? consumed, int attempts, DateTime now) => consumed is null && expires > now && attempts < 5;
}
