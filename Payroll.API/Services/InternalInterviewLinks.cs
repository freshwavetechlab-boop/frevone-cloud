using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Payroll.API.Models;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Services;

public sealed class InternalInterviewLinks(IDataProtectionProvider provider, IConfiguration configuration, TimeProvider time)
{
    private readonly IDataProtector protector = provider.CreateProtector("HRMS.InternalInterview.Candidate.v1");
    private readonly IDataProtector recordingProtector = provider.CreateProtector("HRMS.InternalInterview.RecordingPlayback.v1");

    // Browser media elements cannot add the tab-owned bearer headers. Keep those
    // credentials encrypted in a short-lived, resource-specific media capability.
    internal string CreateRecordingPlaybackTicket(long interviewId, string recordingId, int clientId, string sessionToken, string sessionOwnerId)
    {
        Require(interviewId > 0 && clientId > 0 && !string.IsNullOrEmpty(recordingId) && recordingId.Length <= 100
            && !string.IsNullOrWhiteSpace(sessionToken) && sessionToken.Length <= 1024 && sessionOwnerId.Length <= 128,
            "A valid signed-in session is required for recording replay.", 401);
        var ticket = new RecordingPlaybackTicket(interviewId, recordingId, clientId, sessionToken, sessionOwnerId,
            time.GetUtcNow().UtcDateTime.AddHours(2));
        return recordingProtector.Protect(JsonSerializer.Serialize(ticket));
    }

    internal RecordingPlaybackTicket ReadRecordingPlaybackTicket(string? value, long interviewId, string recordingId)
    {
        Require(!string.IsNullOrWhiteSpace(value) && value.Length <= 8192, "The recording playback link is invalid or expired.", 401);
        try
        {
            var ticket = JsonSerializer.Deserialize<RecordingPlaybackTicket>(recordingProtector.Unprotect(value!));
            Require(ticket is not null && ticket.InterviewId == interviewId && ticket.RecordingId == recordingId
                && ticket.ClientId > 0 && ticket.ExpiresAtUtc > time.GetUtcNow().UtcDateTime
                && !string.IsNullOrWhiteSpace(ticket.SessionToken) && ticket.SessionToken.Length <= 1024
                && ticket.SessionOwnerId is not null && ticket.SessionOwnerId.Length <= 128,
                "The recording playback link is invalid or expired.", 401);
            return ticket!;
        }
        catch (Exception error) when (error is CryptographicException or JsonException or FormatException)
        { throw new InternalInterviewException(401, "The recording playback link is invalid or expired."); }
    }

    internal sealed record RecordingPlaybackTicket(long InterviewId, string RecordingId, int ClientId,
        string SessionToken, string SessionOwnerId, DateTime ExpiresAtUtc);

    public Uri PortalOrigin()
    {
        var baseUrl = configuration["InternalInterviews:PublicPortalBaseUrl"] ?? configuration["PublicPortal:BaseUrl"];
        Require(Uri.TryCreate(baseUrl, UriKind.Absolute, out var origin) && origin.UserInfo == ""
            && (origin.Scheme == "https" || (origin.Scheme == "http" && origin.IsLoopback)),
            "Configure the internal interview portal HTTPS base URL (localhost HTTP is allowed for testing).", 503);
        return origin!;
    }

    public InterviewLink Create(InternalInterviewSession session)
    {
        var origin = PortalOrigin();
        var ticket = new InterviewCandidateTicket(session.InterviewId, session.LinkVersion, session.LinkExpiresAtUtc);
        var token = protector.Protect(JsonSerializer.Serialize(ticket));
        // Fragments are not sent to the web server or Referer. The client exchanges this via a header.
        return new($"{origin!.GetLeftPart(UriPartial.Authority)}/interview/{session.InterviewId}#access={Uri.EscapeDataString(token)}", session.LinkExpiresAtUtc);
    }

    public InterviewCandidateTicket Read(string? token)
    {
        Require(!string.IsNullOrWhiteSpace(token) && token.Length <= 4096, "A valid candidate interview link is required.", 401);
        try
        {
            var ticket = JsonSerializer.Deserialize<InterviewCandidateTicket>(protector.Unprotect(token!));
            Require(ticket is not null && ticket.InterviewId > 0 && Guid.TryParseExact(ticket.LinkVersion, "N", out _)
                && ticket.ExpiresAtUtc > time.GetUtcNow().UtcDateTime, "The candidate interview link is invalid or expired.", 401);
            return ticket!;
        }
        catch (Exception error) when (error is CryptographicException or JsonException or FormatException)
        { throw new InternalInterviewException(401, "The candidate interview link is invalid or expired."); }
    }
}
