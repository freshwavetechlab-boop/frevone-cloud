using System.Data;
using System.Globalization;
using System.Net.Mail;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class AuthRepository
{
    private const string EssActivationRequestMessage = "A verification code has been sent to your registered email. Check your inbox and spam folder.";
    private const string EssEmailLookupMessage = "No unique registered ESS email could be found. Please contact HR.";
    private readonly SemaphoreSlim _essActivationSchemaLock = new(1, 1);
    private bool _essActivationSchemaReady;

    private async Task EnsureEssActivationSchemaAsync(MySqlConnection db)
    {
        if (_essActivationSchemaReady) return;
        await _essActivationSchemaLock.WaitAsync();
        try
        {
            if (_essActivationSchemaReady) return;
            await db.ExecuteAsync(@"
CREATE TABLE IF NOT EXISTS auth_ess_activation_challenges (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,
 ChallengeHash CHAR(64) NOT NULL,
 Email VARCHAR(190) NOT NULL,
 EmailHash CHAR(64) NOT NULL,
 UserId INT NULL,
 EmployeeId INT NULL,
 ClientId INT NULL,
 SubjectStamp CHAR(64) NOT NULL,
 CodeHash CHAR(64) NOT NULL,
 Attempts INT NOT NULL DEFAULT 0,
 ExpiresAtUtc DATETIME(6) NOT NULL,
 VerifiedAtUtc DATETIME(6) NULL,
 GrantHash CHAR(64) NULL,
 GrantExpiresAtUtc DATETIME(6) NULL,
 ConsumedAtUtc DATETIME(6) NULL,
 CreatedAtUtc DATETIME(6) NOT NULL,
 UNIQUE KEY UX_EssActivation_Challenge (ChallengeHash),
 UNIQUE KEY UX_EssActivation_Grant (GrantHash),
 INDEX IX_EssActivation_Email (EmailHash, CreatedAtUtc),
 INDEX IX_EssActivation_User (UserId)
);
CREATE TABLE IF NOT EXISTS auth_ess_activation_limits (
 BucketKind VARCHAR(32) NOT NULL,
 BucketHash CHAR(64) NOT NULL,
 WindowStartUtc DATETIME(6) NOT NULL,
 Attempts INT NOT NULL DEFAULT 0,
 PRIMARY KEY (BucketKind, BucketHash)
);");
            _essActivationSchemaReady = true;
        }
        finally { _essActivationSchemaLock.Release(); }
    }

    public async Task<EssActivationEmailResponse> RequestEssActivationAsync(string? email, string ipAddress,
        NotificationRepository notifications, CancellationToken cancellationToken = default)
    {
        if (EssActivationEmail(email) is null) throw EssActivationRequestException.InvalidEmail();
        await using var db = CreateConnection();
        return await RequestEssActivationCoreAsync(email,
            async (address, challengeToken, code, token) =>
            {
                await db.OpenAsync(token);
                await EnsureEssActivationSchemaAsync(db);
                await PrepareEssActivationRequestAsync(db, address, ipAddress, challengeToken, code, token);
            },
            notifications.SendEssActivationCodeAsync,
            challengeToken => db.ExecuteAsync(EssActivationCommand(@"
UPDATE auth_ess_activation_challenges SET ConsumedAtUtc=UTC_TIMESTAMP(6)
WHERE ChallengeHash=@ChallengeHash AND ConsumedAtUtc IS NULL;",
                new { ChallengeHash = HashToken(challengeToken) }, null, CancellationToken.None)), cancellationToken);
    }

    // This is the request orchestration used by the endpoint. Keeping its adapters explicit lets
    // regression tests exercise delivery failure/revocation without a database or live email.
    internal static async Task<EssActivationEmailResponse> RequestEssActivationCoreAsync(string? email,
        Func<string, string, string, CancellationToken, Task> prepare,
        Func<string, string, CancellationToken, Task> send,
        Func<string, Task> revoke,
        CancellationToken cancellationToken = default)
    {
        var address = EssActivationEmail(email);
        if (address is null) throw EssActivationRequestException.InvalidEmail();
        var challengeToken = NewEssActivationToken();
        var code = RandomNumberGenerator.GetInt32(1_000_000).ToString("D6", CultureInfo.InvariantCulture);
        await prepare(address, challengeToken, code, cancellationToken);
        try
        {
            await send(address, code, cancellationToken);
        }
        catch
        {
            // The committed challenge must be unusable if SMTP did not accept its code.
            // Revocation ignores request cancellation so a disconnected client cannot leave it active.
            await revoke(challengeToken);
            cancellationToken.ThrowIfCancellationRequested();
            throw EssActivationRequestException.DeliveryFailed();
        }
        return new(challengeToken, EssActivationRequestMessage, CodeSent: true);
    }

    private async Task PrepareEssActivationRequestAsync(MySqlConnection db, string address, string ipAddress,
        string challengeToken, string code, CancellationToken cancellationToken)
    {
        var emailHash = EssActivationPrivateHash("email:" + address);
        await using (var transaction = await db.BeginTransactionAsync(IsolationLevel.Serializable, cancellationToken))
        {
            // A reverse proxy can represent many employees. Email/identifier budgets provide the narrow limits.
            var ipRetry = await TakeEssActivationLimitRetryAsync(db, transaction, "request-ip", ipAddress, 1500, TimeSpan.FromHours(1), cancellationToken);
            if (ipRetry is int retryAfterSeconds)
            {
                await transaction.CommitAsync(cancellationToken);
                throw EssActivationRequestException.RateLimited(retryAfterSeconds);
            }
            var emailRetry = await TakeEssActivationLimitRetryAsync(db, transaction, "request-email", address, 5, TimeSpan.FromHours(1), cancellationToken);
            var cooldownRetry = await TakeEssActivationLimitRetryAsync(db, transaction, "request-cooldown", address, 1, TimeSpan.FromSeconds(60), cancellationToken);
            if (emailRetry is not null || cooldownRetry is not null)
            {
                await transaction.CommitAsync(cancellationToken);
                throw EssActivationRequestException.RateLimited(Math.Max(emailRetry ?? 0, cooldownRetry ?? 0));
            }
            var subject = await ResolveEssActivationSubjectAsync(db, transaction, address, cancellationToken);
            if (subject is null)
            {
                // Rate counters apply equally to eligible and ineligible addresses.
                await transaction.CommitAsync(cancellationToken);
                throw EssActivationRequestException.IneligibleEmail();
            }
            await db.ExecuteAsync(EssActivationCommand(@"
UPDATE auth_ess_activation_challenges SET ConsumedAtUtc=UTC_TIMESTAMP(6)
WHERE EmailHash=@EmailHash AND ConsumedAtUtc IS NULL;
INSERT INTO auth_ess_activation_challenges
 (ChallengeHash,Email,EmailHash,UserId,EmployeeId,ClientId,SubjectStamp,CodeHash,ExpiresAtUtc,CreatedAtUtc)
VALUES (@ChallengeHash,@Email,@EmailHash,@UserId,@EmployeeId,@ClientId,@SubjectStamp,@CodeHash,
 DATE_ADD(UTC_TIMESTAMP(6), INTERVAL 10 MINUTE),UTC_TIMESTAMP(6));", new
                {
                    ChallengeHash = HashToken(challengeToken), Email = address, EmailHash = emailHash,
                    subject.UserId, subject.EmployeeId, subject.ClientId, subject.SubjectStamp,
                    CodeHash = EssActivationPrivateHash("code:" + challengeToken + ":" + code)
                }, transaction, cancellationToken));
            await transaction.CommitAsync(cancellationToken);
        }
    }

    public async Task<EssActivationVerifyResponse?> VerifyEssActivationAsync(EssActivationVerifyRequest request,
        string ipAddress, CancellationToken cancellationToken = default)
    {
        if (!IsEssActivationToken(request.ChallengeToken)) return null;
        var code = request.Code?.Trim() ?? "";
        await using var db = CreateConnection();
        await db.OpenAsync(cancellationToken);
        await EnsureEssActivationSchemaAsync(db);
        await using var transaction = await db.BeginTransactionAsync(IsolationLevel.Serializable, cancellationToken);
        if (!await TakeEssActivationLimitAsync(db, transaction, "verify-ip", ipAddress, 6000, TimeSpan.FromHours(1), cancellationToken))
        {
            await transaction.CommitAsync(cancellationToken);
            return null;
        }
        var challenge = await db.QuerySingleOrDefaultAsync<EssActivationChallenge>(EssActivationCommand(@"
SELECT *, (ExpiresAtUtc>UTC_TIMESTAMP(6)) AS CodeValid FROM auth_ess_activation_challenges
WHERE ChallengeHash=@ChallengeHash FOR UPDATE;", new { ChallengeHash = HashToken(request.ChallengeToken) }, transaction, cancellationToken));
        if (challenge is null || challenge.ConsumedAtUtc is not null || challenge.VerifiedAtUtc is not null
            || !challenge.CodeValid || challenge.Attempts >= 5)
        {
            await transaction.CommitAsync(cancellationToken);
            return null;
        }
        var expected = EssActivationPrivateHash("code:" + request.ChallengeToken + ":" + code);
        if (!Regex.IsMatch(code, "^[0-9]{6}$") || !FixedEssActivationHashEquals(challenge.CodeHash, expected))
        {
            await db.ExecuteAsync(EssActivationCommand(@"
UPDATE auth_ess_activation_challenges SET Attempts=Attempts+1,
ConsumedAtUtc=IF(Attempts>=5,UTC_TIMESTAMP(6),ConsumedAtUtc) WHERE Id=@Id;", new { challenge.Id }, transaction, cancellationToken));
            // Failed attempts must commit; returning from a rolled-back transaction would allow unlimited guesses.
            await transaction.CommitAsync(cancellationToken);
            return null;
        }
        var subject = await ResolveEssActivationSubjectAsync(db, transaction, challenge.Email, cancellationToken);
        if (!EssActivationSubjectMatches(challenge, subject))
        {
            await ConsumeEssActivationChallengeAsync(db, transaction, challenge.Id, cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            return null;
        }
        var resetToken = NewEssActivationToken();
        await db.ExecuteAsync(EssActivationCommand(@"
UPDATE auth_ess_activation_challenges SET VerifiedAtUtc=UTC_TIMESTAMP(6),GrantHash=@GrantHash,
GrantExpiresAtUtc=DATE_ADD(UTC_TIMESTAMP(6),INTERVAL 10 MINUTE) WHERE Id=@Id;",
            new { challenge.Id, GrantHash = HashToken(resetToken) }, transaction, cancellationToken));
        await transaction.CommitAsync(cancellationToken);
        return new(resetToken, "Email verified. Choose your ESS password.");
    }

    public async Task<EssActivationCompleteResponse?> CompleteEssActivationAsync(EssActivationCompleteRequest request,
        string ipAddress, string userAgent, CancellationToken cancellationToken = default)
    {
        var password = request.Password?.Trim() ?? "";
        if (!IsEssActivationToken(request.ResetToken) || password.Length < 8 || request.Password!.Length > 256) return null;
        await using var db = CreateConnection();
        await db.OpenAsync(cancellationToken);
        await EnsureEssActivationSchemaAsync(db);
        await using var transaction = await db.BeginTransactionAsync(IsolationLevel.Serializable, cancellationToken);
        if (!await TakeEssActivationLimitAsync(db, transaction, "complete-ip", ipAddress, 2000, TimeSpan.FromHours(1), cancellationToken))
        {
            await transaction.CommitAsync(cancellationToken);
            return null;
        }
        var grantHash = HashToken(request.ResetToken);
        var challenge = await db.QuerySingleOrDefaultAsync<EssActivationChallenge>(EssActivationCommand(@"
SELECT *, (GrantExpiresAtUtc>UTC_TIMESTAMP(6)) AS GrantValid FROM auth_ess_activation_challenges
WHERE GrantHash=@GrantHash FOR UPDATE;", new { GrantHash = grantHash }, transaction, cancellationToken));
        if (challenge is null || challenge.ConsumedAtUtc is not null || challenge.VerifiedAtUtc is null || !challenge.GrantValid
            || !FixedEssActivationHashEquals(challenge.GrantHash ?? "", grantHash))
        {
            await transaction.CommitAsync(cancellationToken);
            return null;
        }
        var subject = await ResolveEssActivationSubjectAsync(db, transaction, challenge.Email, cancellationToken);
        if (!EssActivationSubjectMatches(challenge, subject))
        {
            await ConsumeEssActivationChallengeAsync(db, transaction, challenge.Id, cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            return null;
        }
        // Expensive password hashing happens only after an eligible, verified grant is locked.
        var passwordHash = HashPassword(password);
        var userId = subject!.UserId;
        if (userId is null)
        {
            userId = await db.ExecuteScalarAsync<int>(EssActivationCommand(@"
INSERT INTO authusers (Email,DisplayName,PasswordHash,ClientId,EmployeeId,IsActive,MustChangePassword)
VALUES (@LoginId,@DisplayName,@PasswordHash,@ClientId,@EmployeeId,TRUE,FALSE);
SELECT LAST_INSERT_ID();", new { subject.LoginId, subject.DisplayName, PasswordHash = passwordHash, subject.ClientId, subject.EmployeeId }, transaction, cancellationToken));
            await db.ExecuteAsync(EssActivationCommand(@"
INSERT INTO authuserroles (UserId,RoleId) VALUES (@UserId,@RoleId);",
                new { UserId = userId, RoleId = subject.EmployeeRoleId }, transaction, cancellationToken));
            var permissions = await EssActivationPermissionsAsync(db, transaction, userId.Value, cancellationToken);
            if (!IsEssActivationPermissionSet(permissions))
            {
                await transaction.RollbackAsync(cancellationToken);
                return null;
            }
        }
        else
        {
            // Email proof recovers an existing ESS account; role grants and client links remain untouched.
            await db.ExecuteAsync(EssActivationCommand(@"
UPDATE authusers SET PasswordHash=@PasswordHash,MustChangePassword=FALSE WHERE Id=@UserId AND IsActive=TRUE;",
                new { UserId = userId, PasswordHash = passwordHash }, transaction, cancellationToken));
        }
        var consumed = await db.ExecuteAsync(EssActivationCommand(@"
UPDATE auth_ess_activation_challenges SET ConsumedAtUtc=UTC_TIMESTAMP(6)
WHERE Id=@Id AND GrantHash=@GrantHash AND ConsumedAtUtc IS NULL;",
            new { challenge.Id, GrantHash = grantHash }, transaction, cancellationToken));
        if (consumed != 1)
        {
            await transaction.RollbackAsync(cancellationToken);
            return null;
        }
        await db.ExecuteAsync(EssActivationCommand(@"
UPDATE authsessions SET RevokedAt=UTC_TIMESTAMP() WHERE UserId=@UserId AND RevokedAt IS NULL;
UPDATE auth_ess_activation_challenges SET ConsumedAtUtc=UTC_TIMESTAMP(6)
WHERE ConsumedAtUtc IS NULL AND (UserId=@UserId OR EmployeeId=@EmployeeId OR EmailHash=@EmailHash);
INSERT INTO auditlogs (UserId,UserEmail,Action,Resource,Method,Path,StatusCode,IpAddress,UserAgent,DetailsJson)
VALUES (@UserId,@LoginId,'auth.ess-email-activation','AuthUser','POST','/api/auth/ess-activation/complete',200,@IpAddress,@UserAgent,'{}');",
            new { UserId = userId, subject.EmployeeId, challenge.EmailHash, subject.LoginId,
                IpAddress = ipAddress.Length > 80 ? ipAddress[..80] : ipAddress,
                UserAgent = userAgent.Length > 500 ? userAgent[..500] : userAgent }, transaction, cancellationToken));
        await transaction.CommitAsync(cancellationToken);
        return new(subject.LoginId, "Your ESS password is ready. Sign in using your login ID and new password.");
    }

    public async Task<EssActivationEmailLookupResponse> LookupEssActivationEmailAsync(EssActivationEmailLookupRequest request,
        string ipAddress, CancellationToken cancellationToken = default)
    {
        var none = new EssActivationEmailLookupResponse(null, EssEmailLookupMessage);
        var type = request.IdentifierType ?? "";
        var identifier = (request.Identifier ?? "").Trim();
        if (identifier.Length is 0 or > 190) return none;
        string predicate;
        if (type.Equals("EmployeeCode", StringComparison.Ordinal))
        {
            identifier = identifier.ToLowerInvariant();
            predicate = "LOWER(TRIM(e.EmployeeCode))=@Identifier";
        }
        else if (type.Equals("Aadhaar", StringComparison.Ordinal))
        {
            identifier = identifier.Replace(" ", "").Replace("-", "");
            if (!Regex.IsMatch(identifier, "^[0-9]{12}$")) return none;
            predicate = @"REPLACE(REPLACE(REPLACE(CASE WHEN pd.EmployeeId IS NOT NULL THEN COALESCE(pd.AadhaarNumber,'')
ELSE COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(e.PersonalJson,'$.aadhaar')),'null'),
 NULLIF(JSON_UNQUOTE(JSON_EXTRACT(e.PersonalJson,'$.aadhaarNumber')),'null'),'') END,' ',''),'-',''),CHAR(9),'')=@Identifier";
        }
        else return none;
        await using var db = CreateConnection();
        await db.OpenAsync(cancellationToken);
        await EnsureEssActivationSchemaAsync(db);
        await using var transaction = await db.BeginTransactionAsync(IsolationLevel.Serializable, cancellationToken);
        var permitted = await TakeEssActivationLimitAsync(db, transaction, "lookup-ip", ipAddress, 1000, TimeSpan.FromMinutes(15), cancellationToken);
        if (!permitted)
        {
            await transaction.CommitAsync(cancellationToken);
            return none;
        }
        permitted &= await TakeEssActivationLimitAsync(db, transaction, "lookup-identifier", type + ":" + identifier, 8, TimeSpan.FromMinutes(15), cancellationToken);
        if (!permitted)
        {
            await transaction.CommitAsync(cancellationToken);
            return none;
        }
        // Raw Aadhaar is only a bound query parameter; only keyed hashes enter rate-limit storage.
        var matches = (await db.QueryAsync<EssActivationEmployee>(EssActivationCommand($@"
SELECT e.Id,e.ClientId,e.EmployeeCode,e.WorkEmail,e.PortalAccess,
 CONCAT_WS(' ',e.FirstName,e.LastName) AS DisplayName,
 (c.IsActive=TRUE AND {EmployeeEmploymentRules.EligibleOn("e", "@Today")}) AS Eligible
FROM employees e JOIN clients c ON c.Id=e.ClientId
LEFT JOIN employeepersonaldetails pd ON pd.EmployeeId=e.Id
WHERE {predicate} LIMIT 3 FOR UPDATE;", new { Identifier = identifier, Today = EmployeeEmploymentRules.Today }, transaction, cancellationToken))).ToList();
        if (matches.Count != 1 || !matches[0].Eligible)
        {
            await transaction.CommitAsync(cancellationToken);
            return none;
        }
        var address = EssActivationEmail(matches[0].WorkEmail);
        if (address is null)
        {
            // A user may have an actual email login even when Employee Master has no WorkEmail.
            var linkedEmails = (await db.QueryAsync<string>(EssActivationCommand(
                "SELECT Email FROM authusers WHERE EmployeeId=@Id LIMIT 3 FOR UPDATE;",
                new { matches[0].Id }, transaction, cancellationToken))).ToList();
            if (linkedEmails.Count == 1) address = EssActivationEmail(linkedEmails[0]);
        }
        var subject = address is null ? null : await ResolveEssActivationSubjectAsync(db, transaction, address, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        if (subject?.EmployeeId != matches[0].Id || address is null) return none;
        var masked = address[..2] + new string('*', address.Length - 3) + address[^1];
        return new(masked, "Use your registered email to verify and set your ESS password.");
    }

    private async Task<EssActivationSubject?> ResolveEssActivationSubjectAsync(MySqlConnection db, MySqlTransaction transaction,
        string email, CancellationToken cancellationToken)
    {
        // Do not guess when addresses are shared or the same employee has multiple linked users.
        var employees = (await db.QueryAsync<EssActivationEmployee>(EssActivationCommand($@"
SELECT e.Id,e.ClientId,e.EmployeeCode,e.WorkEmail,e.PortalAccess,
 CONCAT_WS(' ',e.FirstName,e.LastName) AS DisplayName,
 (c.IsActive=TRUE AND {EmployeeEmploymentRules.EligibleOn("e", "@Today")}) AS Eligible
FROM employees e JOIN clients c ON c.Id=e.ClientId
WHERE LOWER(TRIM(e.WorkEmail))=@Email LIMIT 3 FOR UPDATE;",
            new { Email = email, Today = EmployeeEmploymentRules.Today }, transaction, cancellationToken))).ToList();
        if (employees.Count > 1) return null;
        var matchedEmployeeId = employees.SingleOrDefault()?.Id;
        var users = (await db.QueryAsync<EssActivationUser>(EssActivationCommand(@"
SELECT u.Id,u.Email,u.DisplayName,u.ClientId,u.EmployeeId,u.IsActive,u.PasswordHash,
 (u.ClientId IS NULL OR c.IsActive=TRUE) AS ClientActive
FROM authusers u LEFT JOIN clients c ON c.Id=u.ClientId
WHERE LOWER(TRIM(u.Email))=@Email OR u.EmployeeId=@EmployeeId LIMIT 3 FOR UPDATE;",
            new { Email = email, EmployeeId = matchedEmployeeId }, transaction, cancellationToken))).ToList();
        if (users.Count > 1) return null;
        if (users.Count == 1)
        {
            var user = users[0];
            if (!user.IsActive || !user.ClientActive) return null;
            EssActivationEmployee? employee = null;
            if (user.EmployeeId is not null)
            {
                employee = await db.QuerySingleOrDefaultAsync<EssActivationEmployee>(EssActivationCommand($@"
SELECT e.Id,e.ClientId,e.EmployeeCode,e.WorkEmail,e.PortalAccess,
 CONCAT_WS(' ',e.FirstName,e.LastName) AS DisplayName,
 (c.IsActive=TRUE AND {EmployeeEmploymentRules.EligibleOn("e", "@Today")}) AS Eligible
FROM employees e JOIN clients c ON c.Id=e.ClientId WHERE e.Id=@Id FOR UPDATE;",
                    new { Id = user.EmployeeId, Today = EmployeeEmploymentRules.Today }, transaction, cancellationToken));
                if (employee is null || !employee.Eligible || (user.ClientId is not null && user.ClientId != employee.ClientId)
                    || (matchedEmployeeId is not null && matchedEmployeeId != employee.Id)) return null;
                var linkedCount = await db.ExecuteScalarAsync<int>(EssActivationCommand(
                    "SELECT COUNT(*) FROM authusers WHERE EmployeeId=@Id;", new { employee.Id }, transaction, cancellationToken));
                if (linkedCount != 1) return null;
            }
            else if (matchedEmployeeId is not null) return null;
            var permissions = await EssActivationPermissionsAsync(db, transaction, user.Id, cancellationToken);
            if (!IsEssActivationPermissionSet(permissions)) return null;
            var roles = (await db.QueryAsync<string>(EssActivationCommand(@"
SELECT r.Code FROM authuserroles ur JOIN authroles r ON r.Id=ur.RoleId
WHERE ur.UserId=@UserId FOR UPDATE;", new { UserId = user.Id }, transaction, cancellationToken))).ToList();
            var selfAccess = employee is not null && roles.Contains("employee", StringComparer.OrdinalIgnoreCase)
                && permissions.Contains("ess.self", StringComparer.OrdinalIgnoreCase);
            var managerAccess = permissions.Any(permission => permission.Equals("mss.attendance.manage", StringComparison.OrdinalIgnoreCase)
                || permission.Equals("mss.attendance.client.manage", StringComparison.OrdinalIgnoreCase));
            if (!selfAccess && !managerAccess) return null;
            return new(user.Id, employee?.Id, user.ClientId ?? employee?.ClientId, user.Email, user.DisplayName, null,
                EssActivationPrivateHash($"existing:{user.Id}:{employee?.Id}:{user.ClientId}:{user.Email}:{email}:{employee?.WorkEmail}:{user.PasswordHash}:{string.Join(',', roles.Order(StringComparer.OrdinalIgnoreCase))}:{string.Join(',', permissions.Order(StringComparer.OrdinalIgnoreCase))}"));
        }
        var candidate = employees.SingleOrDefault();
        if (candidate is null || !candidate.Eligible || !candidate.PortalAccess || string.IsNullOrWhiteSpace(candidate.EmployeeCode)) return null;
        var loginId = NormalizeLoginId(candidate.EmployeeCode);
        var codeOwners = await db.ExecuteScalarAsync<int>(EssActivationCommand(
            "SELECT COUNT(*) FROM employees WHERE LOWER(TRIM(EmployeeCode))=@LoginId;",
            new { LoginId = loginId }, transaction, cancellationToken));
        if (codeOwners != 1) return null;
        var conflict = await db.ExecuteScalarAsync<int>(EssActivationCommand(
            "SELECT COUNT(*) FROM authusers WHERE LOWER(TRIM(Email))=@LoginId OR EmployeeId=@Id;",
            new { LoginId = loginId, candidate.Id }, transaction, cancellationToken));
        if (conflict != 0 || loginId.Length > 190) return null;
        var roleId = await db.QuerySingleOrDefaultAsync<int?>(EssActivationCommand(
            "SELECT Id FROM authroles WHERE Code='employee' AND IsSystem=TRUE AND ClientId IS NULL FOR UPDATE;", null, transaction, cancellationToken));
        if (roleId is null) return null;
        var rolePermissions = (await db.QueryAsync<string>(EssActivationCommand(@"
SELECT p.Code FROM authrolepermissions rp JOIN authpermissions p ON p.Id=rp.PermissionId
WHERE rp.RoleId=@RoleId FOR UPDATE;", new { RoleId = roleId }, transaction, cancellationToken))).ToList();
        if (!rolePermissions.Contains("ess.self", StringComparer.OrdinalIgnoreCase) || !IsEssActivationPermissionSet(rolePermissions)) return null;
        return new(null, candidate.Id, candidate.ClientId, loginId, candidate.DisplayName, roleId,
            EssActivationPrivateHash($"new:{candidate.Id}:{candidate.ClientId}:{loginId}:{email}:{roleId}:{string.Join(',', rolePermissions.Order(StringComparer.OrdinalIgnoreCase))}"));
    }

    private static async Task<List<string>> EssActivationPermissionsAsync(MySqlConnection db, MySqlTransaction transaction,
        int userId, CancellationToken cancellationToken) => (await db.QueryAsync<string>(EssActivationCommand(@"
SELECT DISTINCT p.Code FROM authuserroles ur JOIN authroles r ON r.Id=ur.RoleId
JOIN authrolepermissions rp ON rp.RoleId=r.Id JOIN authpermissions p ON p.Id=rp.PermissionId
WHERE ur.UserId=@UserId FOR UPDATE;", new { UserId = userId }, transaction, cancellationToken))).ToList();

    private static bool IsEssActivationPermissionSet(List<string> permissions) =>
        !HasBackofficeAccess(new AuthUser { Permissions = permissions }) && permissions.Any(permission =>
            permission.Equals("ess.self", StringComparison.OrdinalIgnoreCase)
            || permission.Equals("mss.attendance.manage", StringComparison.OrdinalIgnoreCase)
            || permission.Equals("mss.attendance.client.manage", StringComparison.OrdinalIgnoreCase));

    private async Task<bool> TakeEssActivationLimitAsync(MySqlConnection db, MySqlTransaction transaction,
        string kind, string value, int maximum, TimeSpan window, CancellationToken cancellationToken)
        => await TakeEssActivationLimitRetryAsync(db, transaction, kind, value, maximum, window, cancellationToken) is null;

    private async Task<int?> TakeEssActivationLimitRetryAsync(MySqlConnection db, MySqlTransaction transaction,
        string kind, string value, int maximum, TimeSpan window, CancellationToken cancellationToken)
    {
        var bucketHash = EssActivationPrivateHash(kind + ":" + value);
        await db.ExecuteAsync(EssActivationCommand(@"
INSERT IGNORE INTO auth_ess_activation_limits (BucketKind,BucketHash,WindowStartUtc,Attempts)
VALUES (@Kind,@BucketHash,UTC_TIMESTAMP(6),0);", new { Kind = kind, BucketHash = bucketHash }, transaction, cancellationToken));
        var counter = await db.QuerySingleAsync<EssActivationRate>(EssActivationCommand(@"
SELECT Attempts,TIMESTAMPDIFF(SECOND,WindowStartUtc,UTC_TIMESTAMP(6)) AS Elapsed
FROM auth_ess_activation_limits WHERE BucketKind=@Kind AND BucketHash=@BucketHash FOR UPDATE;",
            new { Kind = kind, BucketHash = bucketHash }, transaction, cancellationToken));
        var expired = counter.Elapsed >= window.TotalSeconds;
        if (!expired && counter.Attempts >= maximum)
            return Math.Max(1, (int)Math.Ceiling(window.TotalSeconds - counter.Elapsed));
        await db.ExecuteAsync(EssActivationCommand(@"
UPDATE auth_ess_activation_limits SET Attempts=@Attempts,
WindowStartUtc=IF(@Expired,UTC_TIMESTAMP(6),WindowStartUtc)
WHERE BucketKind=@Kind AND BucketHash=@BucketHash;",
            new { Kind = kind, BucketHash = bucketHash, Expired = expired, Attempts = expired ? 1 : counter.Attempts + 1 }, transaction, cancellationToken));
        return null;
    }

    private string EssActivationPrivateHash(string value)
    {
        // A deployment-specific keyed hash protects low-entropy OTP/identifier material at rest.
        var secret = configuration["Authentication:EssActivationHashKey"] ?? configuration.GetConnectionString("Default")
            ?? throw new InvalidOperationException("Authentication hashing is unavailable.");
        return Convert.ToHexString(HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes(value))).ToLowerInvariant();
    }

    private static string? EssActivationEmail(string? value)
    {
        var email = (value ?? "").Trim().ToLowerInvariant();
        return email.Length is >= 5 and <= 190 && MailAddress.TryCreate(email, out var parsed)
            && parsed.Address.Equals(email, StringComparison.OrdinalIgnoreCase) && parsed.Host.Contains('.') ? email : null;
    }
    private static string NewEssActivationToken() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(32))
        .TrimEnd('=').Replace('+', '-').Replace('/', '_');
    private static bool IsEssActivationToken(string? token) => token is not null && Regex.IsMatch(token, "^[A-Za-z0-9_-]{43}$");
    private static bool FixedEssActivationHashEquals(string expected, string actual) => expected.Length == 64 && actual.Length == 64
        && CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(expected), Encoding.ASCII.GetBytes(actual));
    private static bool EssActivationSubjectMatches(EssActivationChallenge challenge, EssActivationSubject? subject) => subject is not null
        && challenge.UserId == subject.UserId && challenge.EmployeeId == subject.EmployeeId && challenge.ClientId == subject.ClientId
        && FixedEssActivationHashEquals(challenge.SubjectStamp, subject.SubjectStamp);
    private static CommandDefinition EssActivationCommand(string sql, object? parameters, MySqlTransaction? transaction, CancellationToken token) =>
        new(sql, parameters, transaction, cancellationToken: token);
    private static Task<int> ConsumeEssActivationChallengeAsync(MySqlConnection db, MySqlTransaction transaction, long id, CancellationToken token) =>
        db.ExecuteAsync(EssActivationCommand("UPDATE auth_ess_activation_challenges SET ConsumedAtUtc=UTC_TIMESTAMP(6) WHERE Id=@Id;", new { Id = id }, transaction, token));

    private sealed record EssActivationSubject(int? UserId, int? EmployeeId, int? ClientId, string LoginId, string DisplayName,
        int? EmployeeRoleId, string SubjectStamp);
    private sealed class EssActivationEmployee
    {
        public int Id { get; set; }
        public int ClientId { get; set; }
        public string EmployeeCode { get; set; } = "";
        public string WorkEmail { get; set; } = "";
        public string DisplayName { get; set; } = "";
        public bool PortalAccess { get; set; }
        public bool Eligible { get; set; }
    }
    private sealed class EssActivationUser
    {
        public int Id { get; set; }
        public string Email { get; set; } = "";
        public string DisplayName { get; set; } = "";
        public string PasswordHash { get; set; } = "";
        public int? ClientId { get; set; }
        public int? EmployeeId { get; set; }
        public bool IsActive { get; set; }
        public bool ClientActive { get; set; }
    }
    private sealed class EssActivationChallenge
    {
        public long Id { get; set; }
        public string Email { get; set; } = "";
        public string EmailHash { get; set; } = "";
        public int? UserId { get; set; }
        public int? EmployeeId { get; set; }
        public int? ClientId { get; set; }
        public string SubjectStamp { get; set; } = "";
        public string CodeHash { get; set; } = "";
        public int Attempts { get; set; }
        public DateTime? ConsumedAtUtc { get; set; }
        public DateTime? VerifiedAtUtc { get; set; }
        public string? GrantHash { get; set; }
        public bool CodeValid { get; set; }
        public bool GrantValid { get; set; }
    }
    private sealed class EssActivationRate
    {
        public int Attempts { get; set; }
        public long Elapsed { get; set; }
    }
}
