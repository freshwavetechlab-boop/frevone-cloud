namespace Payroll.API.Models;

public sealed class EssActivationEmailRequest
{
    public string Email { get; set; } = "";
}

public sealed class EssActivationVerifyRequest
{
    public string ChallengeToken { get; set; } = "";
    public string Code { get; set; } = "";
}

public sealed class EssActivationCompleteRequest
{
    public string ResetToken { get; set; } = "";
    public string Password { get; set; } = "";
}

public sealed class EssActivationEmailLookupRequest
{
    public string IdentifierType { get; set; } = "";
    public string Identifier { get; set; } = "";
}

public sealed record EssActivationEmailResponse(string ChallengeToken, string Message, int RetryAfterSeconds = 60, bool CodeSent = false);
public sealed record EssActivationVerifyResponse(string ResetToken, string Message);
public sealed record EssActivationCompleteResponse(string LoginId, string Message);
public sealed record EssActivationEmailLookupResponse(string? MaskedEmail, string Message);

// Only these controlled messages may cross the anonymous activation endpoint boundary.
internal sealed class EssActivationRequestException : Exception
{
    private EssActivationRequestException(int statusCode, string errorCode, string message, int? retryAfterSeconds = null) : base(message)
    {
        StatusCode = statusCode;
        ErrorCode = errorCode;
        RetryAfterSeconds = retryAfterSeconds;
    }

    internal int StatusCode { get; }
    internal string ErrorCode { get; }
    internal int? RetryAfterSeconds { get; }
    internal static EssActivationRequestException InvalidEmail() => new(400, "ESS_ACTIVATION_INVALID_EMAIL", "Enter a valid registered ESS email address.");
    internal static EssActivationRequestException IneligibleEmail() => new(400, "ESS_ACTIVATION_INELIGIBLE_EMAIL",
        "User not found or ESS access is not enabled for this email. Please contact HR.");
    internal static EssActivationRequestException RateLimited(int retryAfterSeconds) => new(429, "ESS_ACTIVATION_RATE_LIMITED",
        $"Too many verification requests. Please try again after {retryAfterSeconds} seconds.", retryAfterSeconds);
    internal static EssActivationRequestException DeliveryFailed() => new(503, "ESS_ACTIVATION_DELIVERY_FAILED",
        "We could not send the verification code. Please try again later or contact HR.");
}
