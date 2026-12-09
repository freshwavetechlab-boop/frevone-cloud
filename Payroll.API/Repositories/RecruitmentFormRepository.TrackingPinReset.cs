using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentFormRepository
{
    private const string PinResetUnavailable = "PIN reset is temporarily unavailable. Please contact the hiring team.";
    private const string InvalidResetCode = "The reset code is invalid or expired. Request a new code and try again.";
    private static Task InitializeTrackingPinResetSchemaAsync(MySqlConnection db) => db.ExecuteAsync(@"CREATE TABLE IF NOT EXISTS recruitment_tracking_pin_resets (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,
 TokenHash CHAR(64) NOT NULL,
 ClientId INT NOT NULL,
 PostingId BIGINT NOT NULL,
 ApplicationId BIGINT NULL,
 ExternalSubjectId BIGINT NULL,
 EmailHash CHAR(64) NOT NULL,
 IpHash CHAR(64) NOT NULL,
 CodeHash CHAR(64) NOT NULL,
 AttemptCount INT NOT NULL DEFAULT 0,
 ExpiresAtUtc DATETIME(6) NOT NULL,
 ConsumedAtUtc DATETIME(6) NULL,
 CreatedAtUtc DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
 UNIQUE KEY UX_tracking_pin_reset_token (TokenHash),
 INDEX IX_tracking_pin_reset_email (EmailHash,CreatedAtUtc),
 INDEX IX_tracking_pin_reset_ip (IpHash,CreatedAtUtc),
 INDEX IX_tracking_pin_reset_subject (ExternalSubjectId,ConsumedAtUtc)
);");

    public async Task InitializeTrackingPinResetAsync()
    {
        await using var db = Db(); await db.OpenAsync();
        await InitializeTrackingPinResetSchemaAsync(db);
    }

    public async Task<(TrackingPinResetChallenge? Row, string Error)> RequestTrackingPinResetAsync(string slug,
        RequestTrackingPinReset request, string ipAddress, CancellationToken ct)
    {
        var reference = (request.ApplicationCode ?? "").Trim().ToUpperInvariant();
        var email = NormalizeEmail(request.Email);
        if (!IsValidPublicTrackingReference(reference) || email.Length > 190 || !ValidEmail(email)) return (null, "Enter your APP reference and registered email address.");
        if (!ValidPublicSlug(slug)) return (null, PinResetUnavailable);
        // Dedicated connections ensure advisory rate-limit locks cannot leak into the pool.
        var builder = new MySqlConnectionStringBuilder(configuration.GetConnectionString("Default") ?? throw new InvalidOperationException("Recruitment database is not configured.")) { Pooling = false };
        await using var db = new MySqlConnection(builder.ConnectionString); await db.OpenAsync(ct);
        var posting = await db.QueryFirstOrDefaultAsync<ResetPosting>("SELECT Id,ClientId FROM recruitment_job_postings WHERE PublicSlug=@Slug LIMIT 1", new { Slug = slug });
        if (posting is null) return (null, PinResetUnavailable);
        var emailHash = TrackingPinResetPolicy.Hash(email);
        var ipHash = TrackingPinResetPolicy.Hash(ipAddress ?? "");
        var locks = new[] { "pin-reset-email:" + emailHash[..32], "pin-reset-ip:" + ipHash[..32] }.OrderBy(x => x).ToArray();
        var held = new List<string>();
        try
        {
            foreach (var key in locks)
            {
                if (await db.ExecuteScalarAsync<int>("SELECT GET_LOCK(@Key,2)", new { Key = key }) != 1) return (null, "A reset request is already in progress. Please wait a moment.");
                held.Add(key);
            }
            var rate = await db.QuerySingleAsync<ResetRate>(@"SELECT COALESCE(SUM(EmailHash=@EmailHash),0) EmailCount,COALESCE(SUM(IpHash=@IpHash),0) IpCount,MAX(CASE WHEN EmailHash=@EmailHash THEN CreatedAtUtc END) Latest
FROM recruitment_tracking_pin_resets WHERE (EmailHash=@EmailHash OR IpHash=@IpHash) AND CreatedAtUtc>DATE_SUB(UTC_TIMESTAMP(6),INTERVAL 15 MINUTE)", new { EmailHash = emailHash, IpHash = ipHash });
            if (rate.EmailCount >= 5 || rate.IpCount >= 50) return (null, "Too many reset requests. Please wait 15 minutes before trying again.");
            if (rate.Latest.HasValue && rate.Latest.Value > DateTime.UtcNow.AddSeconds(-60)) return (null, "Please wait 60 seconds before requesting another reset code.");
            var subject = await db.QueryFirstOrDefaultAsync<ResetSubject>(@"SELECT s.Id,s.CandidateId,s.Email,a.Id ApplicationId FROM external_portal_subjects s
JOIN recruitment_candidate_applications a ON a.CandidateId=s.CandidateId AND a.ClientId=s.ClientId
WHERE a.ClientId=@ClientId AND a.ApplicationCode=@Reference AND s.NormalizedEmail=@Email
ORDER BY s.UpdatedAtUtc DESC,s.Id DESC LIMIT 1", new { posting.ClientId, Reference = reference, Email = email });
            var token = RandomToken();
            var code = RandomNumberGenerator.GetInt32(100000,1000000).ToString(CultureInfo.InvariantCulture);
            var expires = DateTime.UtcNow.AddMinutes(10);
            await using (var tx = await db.BeginTransactionAsync(ct))
            {
                await db.ExecuteAsync(@"UPDATE recruitment_tracking_pin_resets SET ConsumedAtUtc=UTC_TIMESTAMP(6)
WHERE ClientId=@ClientId AND EmailHash=@EmailHash AND ConsumedAtUtc IS NULL", new { posting.ClientId, EmailHash = emailHash }, tx);
                await db.ExecuteAsync(@"INSERT INTO recruitment_tracking_pin_resets
(TokenHash,ClientId,PostingId,ApplicationId,ExternalSubjectId,EmailHash,IpHash,CodeHash,ExpiresAtUtc)
VALUES (@TokenHash,@ClientId,@PostingId,@ApplicationId,@ExternalSubjectId,@EmailHash,@IpHash,@CodeHash,@Expires)", new {
                    TokenHash = TrackingPinResetPolicy.TokenHash(token), posting.ClientId, PostingId = posting.Id,
                    ApplicationId = subject?.ApplicationId, ExternalSubjectId = subject?.Id, EmailHash = emailHash, IpHash = ipHash,
                    CodeHash = TrackingPinResetPolicy.CodeHash(token,code), Expires = expires }, tx);
                await tx.CommitAsync(ct);
            }
            // Persisted rate counters are now visible; do not hold shared-IP locks during SMTP delivery.
            foreach (var key in held.AsEnumerable().Reverse()) await db.ExecuteAsync("SELECT RELEASE_LOCK(@Key)", new { Key = key });
            held.Clear();
            if (subject is not null)
            {
                var sent = false;
                try
                {
                    var result = await notifications.SendDirectAsync(subject.Email, "Reset your application tracking PIN",
                        $"<p>You requested a new application tracking PIN.</p><p>Your reset code is <strong>{WebUtility.HtmlEncode(code)}</strong>. It expires in 10 minutes.</p><p>Enter it in the tracking page, then choose a new 6-digit PIN. This code alone does not change your PIN.</p><p>Your new PIN will apply to your applications with this employer. If you did not request this, ignore this email; your existing PIN still works.</p>",
                        new NotificationEvent { EventCode = "RECRUITMENT.TRACKING_PIN_RESET", ResourceType = "TrackingPinReset", ResourceId = subject.ApplicationId.ToString(CultureInfo.InvariantCulture), ClientId = posting.ClientId, ActorEmail = subject.Email }, ct);
                    sent = result.Item1;
                }
                catch (Exception ex) when (ex is not OperationCanceledException) { logger.LogWarning("Tracking PIN reset email could not be delivered ({Type}).", ex.GetType().Name); }
                if (!sent)
                    await db.ExecuteAsync("UPDATE recruitment_tracking_pin_resets SET ConsumedAtUtc=UTC_TIMESTAMP(6) WHERE TokenHash=@Hash", new { Hash = TrackingPinResetPolicy.TokenHash(token) });
            }
            // Same payload for matching and unknown identities; never return the code or a masked email.
            return (new TrackingPinResetChallenge { ResetToken = token, ExpiresAtUtc = expires }, "");
        }
        catch (MySqlException ex) when (ex.Number == 1146)
        { logger.LogWarning("Tracking PIN reset schema is not installed."); return (null, PinResetUnavailable); }
        finally
        {
            foreach (var key in held.AsEnumerable().Reverse())
                try { await db.ExecuteAsync("SELECT RELEASE_LOCK(@Key)", new { Key = key }); }
                catch (Exception ex) { logger.LogWarning("Tracking reset lock release failed ({Type}); the dedicated session will close.", ex.GetType().Name); }
        }
    }

    public async Task<string> ConfirmTrackingPinResetAsync(string slug, ConfirmTrackingPinReset request, CancellationToken ct)
    {
        var error = TrackingPinResetPolicy.Validate(request);
        if (error.Length > 0) return error;
        if (!ValidPublicSlug(slug)) return InvalidResetCode;
        await using var db = Db(); await db.OpenAsync(ct);
        try
        {
            await using var tx = await db.BeginTransactionAsync(ct);
            var challenge = await db.QueryFirstOrDefaultAsync<ResetChallenge>(@"SELECT r.* FROM recruitment_tracking_pin_resets r
JOIN recruitment_job_postings p ON p.Id=r.PostingId AND p.ClientId=r.ClientId
WHERE r.TokenHash=@Hash AND p.PublicSlug=@Slug FOR UPDATE", new { Hash = TrackingPinResetPolicy.TokenHash(request.ResetToken), Slug = slug }, tx);
            if (challenge is null || !TrackingPinResetPolicy.CanVerify(challenge.ExpiresAtUtc, challenge.ConsumedAtUtc, challenge.AttemptCount, DateTime.UtcNow)) return InvalidResetCode;
            if (!SecureHashEquals(challenge.CodeHash, TrackingPinResetPolicy.CodeHash(request.ResetToken,request.Code)))
            {
                await db.ExecuteAsync("UPDATE recruitment_tracking_pin_resets SET AttemptCount=AttemptCount+1 WHERE Id=@Id", new { challenge.Id }, tx);
                await tx.CommitAsync(ct); return InvalidResetCode;
            }
            var subject = await db.QueryFirstOrDefaultAsync<ResetSubject>(@"SELECT s.Id,s.CandidateId,s.Email,a.Id ApplicationId FROM external_portal_subjects s
JOIN recruitment_candidate_applications a ON a.CandidateId=s.CandidateId AND a.ClientId=s.ClientId
WHERE s.Id=@SubjectId AND s.ClientId=@ClientId AND a.Id=@ApplicationId AND SHA2(s.NormalizedEmail,256)=@EmailHash FOR UPDATE",
                new { SubjectId = challenge.ExternalSubjectId, challenge.ClientId, challenge.ApplicationId, challenge.EmailHash }, tx);
            if (subject is null) return InvalidResetCode;
            await db.ExecuteAsync(@"UPDATE external_portal_subjects SET TrackingPinHash=@PinHash,TrackingPinFailedAttempts=0,TrackingPinLockedUntilUtc=NULL WHERE CandidateId=@CandidateId AND ClientId=@ClientId",
                new { PinHash = Hash(request.NewPin), subject.CandidateId, challenge.ClientId }, tx);
            await db.ExecuteAsync(@"UPDATE recruitment_candidate_tracking_sessions trackingSession
JOIN external_portal_subjects subject ON subject.Id=trackingSession.ExternalSubjectId AND subject.ClientId=trackingSession.ClientId
SET trackingSession.RevokedAtUtc=UTC_TIMESTAMP(6)
WHERE subject.CandidateId=@CandidateId AND subject.ClientId=@ClientId AND trackingSession.RevokedAtUtc IS NULL", new { subject.CandidateId, challenge.ClientId }, tx);
            await db.ExecuteAsync(@"UPDATE recruitment_tracking_pin_resets SET ConsumedAtUtc=UTC_TIMESTAMP(6)
WHERE ClientId=@ClientId AND ExternalSubjectId IN (SELECT Id FROM external_portal_subjects WHERE CandidateId=@CandidateId AND ClientId=@ClientId)
AND ConsumedAtUtc IS NULL", new { subject.CandidateId, challenge.ClientId }, tx);
            await db.ExecuteAsync(@"INSERT INTO person_activity_events
(ClientId,CandidateId,ModuleCode,EventType,EventTitle,EventSummary,ResourceType,ResourceId,Visibility,IsSensitive,MetadataJson,OccurredAt)
VALUES (@ClientId,@CandidateId,'RECRUITMENT','TRACKING_PIN_RESET','Candidate reset tracking PIN','Email verification completed; previous tracking sessions revoked.','RecruitmentApplication',@ApplicationId,'HR',FALSE,'{}',UTC_TIMESTAMP())",
                new { challenge.ClientId, subject.CandidateId, ApplicationId = subject.ApplicationId.ToString(CultureInfo.InvariantCulture) }, tx);
            await tx.CommitAsync(ct);
            return "";
        }
        catch (MySqlException ex) when (ex.Number == 1146)
        { logger.LogWarning("Tracking PIN reset schema is not installed."); return PinResetUnavailable; }
    }
    private sealed class ResetPosting { public long Id { get; set; } public int ClientId { get; set; } }
    private sealed class ResetRate { public int EmailCount { get; set; } public int IpCount { get; set; } public DateTime? Latest { get; set; } }
    private sealed class ResetSubject { public long Id { get; set; } public long CandidateId { get; set; } public long ApplicationId { get; set; } public string Email { get; set; } = ""; }
    private sealed class ResetChallenge
    {
        public long Id { get; set; } public int ClientId { get; set; } public long? ExternalSubjectId { get; set; } public long? ApplicationId { get; set; }
        public string EmailHash { get; set; } = ""; public string CodeHash { get; set; } = "";
        public int AttemptCount { get; set; } public DateTime ExpiresAtUtc { get; set; } public DateTime? ConsumedAtUtc { get; set; }
    }
}
