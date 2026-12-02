using System.Data;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class AuthRepository
{
    private readonly SemaphoreSlim _sessionSchemaLock = new(1, 1);
    private bool _sessionSchemaReady;

    private async Task EnsureSessionOwnershipSchemaAsync(MySqlConnection connection)
    {
        if (_sessionSchemaReady) return;
        await _sessionSchemaLock.WaitAsync();
        try
        {
            if (_sessionSchemaReady) return;
            await EnsureColumnAsync(connection, "authsessions", "SessionOwnerId", "CHAR(64) NULL");
            await EnsureColumnAsync(connection, "authusers", "AllowMultipleSessions", "BOOLEAN NOT NULL DEFAULT FALSE");
            _sessionSchemaReady = true;
        }
        finally { _sessionSchemaLock.Release(); }
    }

    public static bool IsValidClientSessionId(string? value) => string.IsNullOrEmpty(value)
        || Regex.IsMatch(value, "^[A-Za-z0-9_-]{32,128}$");

    public async Task<LoginAttemptResult> LoginWithSessionPolicyAsync(LoginRequest request, string ipAddress, string userAgent, int? tenantClientId = null, bool enforceWorkspace = false)
    {
        if (string.IsNullOrWhiteSpace(request.Email) || string.IsNullOrWhiteSpace(request.Password)
            || !IsValidClientSessionId(request.ClientSessionId)) return new();
        await using var connection = CreateConnection();
        await connection.OpenAsync();
        await EnsureSessionOwnershipSchemaAsync(connection);
        var row = await connection.QueryFirstOrDefaultAsync<AuthUserRecord>(
            "SELECT * FROM authusers WHERE Email=@Email", new { Email = NormalizeEmail(request.Email) });
        // A code/email match retains priority over ESS phone fallback, including a wrong password.
        var phoneLogin = row is null && IsEmployeePhoneLoginPortal(request.Portal);
        if (phoneLogin) row = await FindEmployeePhoneLoginAsync(connection, request.Email);
        if (row is null || !row.IsActive || !VerifyPassword(request.Password, row.PasswordHash)) return new();

        await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.Serializable);
        var locked = await connection.QuerySingleOrDefaultAsync<AuthUserRecord>(
            "SELECT * FROM authusers WHERE Id=@Id FOR UPDATE", new { row.Id }, transaction);
        if (locked is null || !locked.IsActive || !string.Equals(locked.PasswordHash, row.PasswordHash, StringComparison.Ordinal))
            return new();
        if (phoneLogin)
        {
            var phoneOwner = await FindEmployeePhoneLoginAsync(connection, request.Email, transaction);
            if (phoneOwner?.Id != locked.Id) return new();
        }
        var user = await BuildUserAsync(connection, locked.Id, transaction);
        if (user is null || !user.IsActive) return new();
        // Authorize the workspace before exposing a session conflict or revoking/issuing sessions.
        if ((enforceWorkspace || tenantClientId.HasValue)
            && !Payroll.API.Services.TenantSubdomain.CanLoginToWorkspace(user, tenantClientId)) return new();
        if (phoneLogin && (user.EmployeeId is null || !user.Permissions.Contains("ess.self", StringComparer.OrdinalIgnoreCase))) return new();
        if (string.Equals(request.Portal, "Admin", StringComparison.OrdinalIgnoreCase) && !HasBackofficeAccess(user)) return new();

        List<SessionPolicyRow> sessions = locked.AllowMultipleSessions ? [] : (await connection.QueryAsync<SessionPolicyRow>(@"
SELECT Id,TokenHash,CreatedAt,ExpiresAt,COALESCE(UserAgent,'') UserAgent
FROM authsessions WHERE UserId=@UserId AND RevokedAt IS NULL AND ExpiresAt>UTC_TIMESTAMP()
ORDER BY Id FOR UPDATE", new { UserId = locked.Id }, transaction)).ToList();
        if (!locked.AllowMultipleSessions && sessions.Count > 0 && (!request.TerminateExistingSession
            || !IsCurrentSessionConflictToken(request.SessionConflictToken, locked.Id, request, sessions)))
        {
            var conflict = CreateSessionConflict(locked.Id, request, sessions);
            await transaction.CommitAsync();
            return new(Conflict: conflict);
        }

        var token = Convert.ToBase64String(RandomNumberGenerator.GetBytes(TokenBytes));
        var expiresAt = DateTime.UtcNow.AddHours(12);
        var ownerHash = string.IsNullOrEmpty(request.ClientSessionId) ? null : HashToken(request.ClientSessionId);
        await connection.ExecuteAsync(@"
UPDATE authsessions SET RevokedAt=UTC_TIMESTAMP() WHERE UserId=@UserId AND RevokedAt IS NULL AND @AllowMultipleSessions=FALSE;
INSERT INTO authsessions (UserId,TokenHash,SessionOwnerId,IpAddress,UserAgent,ExpiresAt)
VALUES (@UserId,@TokenHash,@SessionOwnerId,@IpAddress,@UserAgent,@ExpiresAt);
UPDATE authusers SET LastLoginAt=UTC_TIMESTAMP() WHERE Id=@UserId;
INSERT INTO auditlogs (UserId,UserEmail,Action,Resource,Method,Path,StatusCode,IpAddress,UserAgent,DetailsJson)
VALUES (@UserId,@Email,'auth.login','AuthSession','POST','/api/auth/login',200,@IpAddress,@UserAgent,'{}');", new
        {
            UserId = locked.Id, locked.Email, locked.AllowMultipleSessions, TokenHash = HashToken(token), SessionOwnerId = ownerHash,
            IpAddress = ipAddress.Length > 80 ? ipAddress[..80] : ipAddress,
            UserAgent = userAgent.Length > 500 ? userAgent[..500] : userAgent, ExpiresAt = expiresAt
        }, transaction);
        await transaction.CommitAsync();
        return new(Response: new LoginResponse { Token = token, ExpiresAt = expiresAt, User = user });
    }

    // The caller holds this user's authusers row lock, shared with LoginWithSessionPolicyAsync.
    // Switching back to one session never removes history or affects any other account.
    private static async Task RetainNewestActiveSessionAsync(MySqlConnection connection, MySqlTransaction transaction, int userId)
    {
        var keepId = await connection.ExecuteScalarAsync<long?>(@"
SELECT Id FROM authsessions WHERE UserId=@UserId AND RevokedAt IS NULL AND ExpiresAt>UTC_TIMESTAMP()
ORDER BY CreatedAt DESC,Id DESC LIMIT 1 FOR UPDATE;", new { UserId = userId }, transaction);
        if (keepId is null) return;
        await connection.ExecuteAsync(@"
UPDATE authsessions SET RevokedAt=UTC_TIMESTAMP()
WHERE UserId=@UserId AND Id<>@KeepId AND RevokedAt IS NULL AND ExpiresAt>UTC_TIMESTAMP();",
            new { UserId = userId, KeepId = keepId.Value }, transaction);
    }

    private LoginSessionConflict CreateSessionConflict(int userId, LoginRequest request, List<SessionPolicyRow> sessions)
    {
        var latest = sessions[^1];
        var expires = DateTimeOffset.UtcNow.AddMinutes(5).ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture);
        var fingerprint = SessionConflictSignature(userId, request, sessions, expires);
        return new("ACTIVE_SESSION_EXISTS", "This account is already signed in. End the existing session to continue here.",
            expires + "." + fingerprint, new(DateTime.SpecifyKind(latest.CreatedAt, DateTimeKind.Utc),
                DateTime.SpecifyKind(latest.ExpiresAt, DateTimeKind.Utc), SessionDeviceLabel(latest.UserAgent)));
    }

    private bool IsCurrentSessionConflictToken(string? token, int userId, LoginRequest request, List<SessionPolicyRow> sessions)
    {
        if (string.IsNullOrEmpty(token) || token.Length > 100) return false;
        var parts = token.Split('.');
        if (parts.Length != 2 || parts[1].Length != 64 || !long.TryParse(parts[0], out var expires)) return false;
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        if (expires <= now || expires > now + 300) return false;
        var expected = SessionConflictSignature(userId, request, sessions, parts[0]);
        return CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(expected), Encoding.ASCII.GetBytes(parts[1]));
    }

    private string SessionConflictSignature(int userId, LoginRequest request, List<SessionPolicyRow> sessions, string expires)
    {
        var snapshot = string.Join(";", sessions.Select(session => $"{session.Id}:{session.TokenHash}:{session.ExpiresAt.Ticks}"));
        var secret = configuration["Authentication:SessionConflictHashKey"] ?? configuration.GetConnectionString("Default")
            ?? throw new InvalidOperationException("Session confirmation is unavailable.");
        var payload = $"session-replace-v1:{userId}:{request.Portal?.Trim().ToLowerInvariant()}:{request.ClientSessionId}:{expires}:{snapshot}";
        return Convert.ToHexString(HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes(payload))).ToLowerInvariant();
    }

    private static string SessionDeviceLabel(string userAgent)
    {
        var platform = userAgent.Contains("Android", StringComparison.OrdinalIgnoreCase) ? "Android"
            : userAgent.Contains("iPhone", StringComparison.OrdinalIgnoreCase) || userAgent.Contains("iPad", StringComparison.OrdinalIgnoreCase) ? "iOS"
            : userAgent.Contains("Windows", StringComparison.OrdinalIgnoreCase) ? "Windows"
            : userAgent.Contains("Macintosh", StringComparison.OrdinalIgnoreCase) ? "Mac"
            : userAgent.Contains("Linux", StringComparison.OrdinalIgnoreCase) ? "Linux" : "Another device";
        var browser = userAgent.Contains("Edg/", StringComparison.OrdinalIgnoreCase) ? "Edge"
            : userAgent.Contains("Chrome/", StringComparison.OrdinalIgnoreCase) ? "Chrome"
            : userAgent.Contains("Firefox/", StringComparison.OrdinalIgnoreCase) ? "Firefox"
            : userAgent.Contains("Safari/", StringComparison.OrdinalIgnoreCase) ? "Safari" : "";
        return browser.Length == 0 ? platform : browser + " on " + platform;
    }

    private static bool SessionOwnerMatches(string ownerHash, string owner) => ownerHash.Length == 64
        && CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(ownerHash), Encoding.ASCII.GetBytes(HashToken(owner)));

    private sealed class BoundAuthSession
    {
        public int UserId { get; set; }
        public string? SessionOwnerId { get; set; }
    }

    private sealed class SessionPolicyRow
    {
        public long Id { get; set; }
        public string TokenHash { get; set; } = "";
        public string UserAgent { get; set; } = "";
        public DateTime CreatedAt { get; set; }
        public DateTime ExpiresAt { get; set; }
    }
}
