using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;

namespace Payroll.API.Services;

// Explicit monthly attendance consent is scoped to one client, employee, period
// and the recorded joining date. A later Master correction invalidates the consent.
internal static class AttendanceJoiningDateOverride
{
    private const string Prefix = "attendance-prejoin:";
    private static string Code(int clientId, int employeeId, string month) =>
        $"{Prefix}{clientId.ToString(CultureInfo.InvariantCulture)}:{month}:{employeeId.ToString(CultureInfo.InvariantCulture)}";

    internal static string AllowedSql(string alias, string monthExpression) => $@"EXISTS(
SELECT 1 FROM modulesettings joining_consent
WHERE joining_consent.client_id={alias}.ClientId
AND joining_consent.ModuleCode=CONCAT('{Prefix}',{alias}.ClientId,':',{monthExpression},':',{alias}.Id)
AND joining_consent.IsEnabled=TRUE
AND JSON_UNQUOTE(JSON_EXTRACT(joining_consent.SettingsJson,'$.schemaVersion'))='1'
AND JSON_UNQUOTE(JSON_EXTRACT(joining_consent.SettingsJson,'$.clientId'))=CAST({alias}.ClientId AS CHAR)
AND JSON_UNQUOTE(JSON_EXTRACT(joining_consent.SettingsJson,'$.employeeId'))=CAST({alias}.Id AS CHAR)
AND JSON_UNQUOTE(JSON_EXTRACT(joining_consent.SettingsJson,'$.month'))={monthExpression}
AND JSON_UNQUOTE(JSON_EXTRACT(joining_consent.SettingsJson,'$.recordedJoiningDate'))=DATE_FORMAT({alias}.DateOfJoining,'%Y-%m-%d')
AND JSON_UNQUOTE(JSON_EXTRACT(joining_consent.SettingsJson,'$.confirmedByUserId')) REGEXP '^[1-9][0-9]*$'
AND CAST(JSON_UNQUOTE(JSON_EXTRACT(joining_consent.SettingsJson,'$.confirmedByUserId')) AS UNSIGNED) BETWEEN 1 AND 2147483647)";

    internal static string EffectiveJoiningSql(string alias, string monthExpression, string cycleStart, bool allowBeforeJoiningDate = false) =>
        allowBeforeJoiningDate ? cycleStart : $"(CASE WHEN {AllowedSql(alias, monthExpression)} THEN {cycleStart} ELSE DATE({alias}.DateOfJoining) END)";

    internal static async Task SaveAsync(MySqlConnection db, MySqlTransaction tx, int clientId, string month, IEnumerable<int> employeeIds, int actorId)
    {
        if (actorId <= 0) throw new InvalidOperationException("Sign in again before confirming attendance before the recorded joining date.");
        var ids = employeeIds.Distinct().ToArray();
        if (ids.Length == 0) return;
        var cycle = EmployeeEmploymentRules.PolicyCycleSql("e", "@Month");
        var people = await db.QueryAsync<JoiningConsentEmployee>(@"SELECT e.Id,DATE_FORMAT(e.DateOfJoining,'%Y-%m-%d') JoiningDate," + cycle.Start + @" CycleStart
FROM employees e WHERE e.ClientId=@ClientId AND e.Id IN @Ids ORDER BY e.Id FOR UPDATE", new { ClientId = clientId, Month = month, Ids = ids }, tx);
        foreach (var employee in people)
        {
            if (!DateTime.TryParseExact(employee.JoiningDate, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var joined)
                || employee.CycleStart is null || joined.Date <= employee.CycleStart.Value.Date) continue;
            var json = JsonSerializer.Serialize(new
            {
                schemaVersion = 1, clientId, employeeId = employee.Id, month,
                recordedJoiningDate = employee.JoiningDate, confirmedByUserId = actorId,
                confirmedAtUtc = DateTime.UtcNow, reason = "Employee worked before the recorded joining date; monthly attendance explicitly confirmed."
            });
            var args = new { ClientId = clientId, Code = Code(clientId, employee.Id, month), Json = json };
            var owners = (await db.QueryAsync<int>("SELECT client_id FROM modulesettings WHERE ModuleCode=@Code FOR UPDATE", args, tx)).ToArray();
            if (owners.Any(owner => owner != clientId)) throw new InvalidOperationException("The joining-date confirmation belongs to another client. Refresh before saving.");
            if (owners.Length == 0)
                await db.ExecuteAsync(@"INSERT INTO modulesettings(client_id,ModuleCode,IsEnabled,SettingsJson)
VALUES(@ClientId,@Code,TRUE,CAST(@Json AS JSON))", args, tx);
            else
                await db.ExecuteAsync("UPDATE modulesettings SET IsEnabled=TRUE,SettingsJson=CAST(@Json AS JSON) WHERE client_id=@ClientId AND ModuleCode=@Code", args, tx);
        }
    }

    private sealed class JoiningConsentEmployee
    {
        public int Id { get; set; }
        public string JoiningDate { get; set; } = "";
        public DateTime? CycleStart { get; set; }
    }
}
