using Dapper;
using MySqlConnector;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    private sealed class JoiningDateRow { public int Id { get; set; } public string SalaryStructureId { get; set; } = ""; public string EmployeeCode { get; set; } = ""; public string JoiningDate { get; set; } = ""; public bool BeforeJoiningAllowed { get; set; } }
    private static async Task<string?> BeforeJoiningEmployeeErrorAsync(MySqlConnection db, MySqlTransaction tx,
        int clientId, int employeeId, string month)
    {
        var row = await db.QuerySingleOrDefaultAsync<JoiningDateRow>(@"SELECT e.EmployeeCode,DATE_FORMAT(e.DateOfJoining,'%Y-%m-%d') JoiningDate," + AttendanceJoiningDateOverride.AllowedSql("e", "@Month") + @" BeforeJoiningAllowed
FROM employees e WHERE e.ClientId=@ClientId AND e.Id=@EmployeeId", new { ClientId = clientId, EmployeeId = employeeId, Month = month }, tx);
        return row is null || row.BeforeJoiningAllowed ? null : EmployeeEmploymentRules.BeforeJoiningPayrollError(row.JoiningDate, month, row.EmployeeCode);
    }
    private static async Task<string?> BeforeJoiningTemplateErrorAsync(MySqlConnection db, MySqlTransaction tx,
        int clientId, string? templateId, string month, string search)
    {
        var rows = (await db.QueryAsync<JoiningDateRow>(@"SELECT e.Id,e.SalaryStructureId,e.EmployeeCode,DATE_FORMAT(e.DateOfJoining,'%Y-%m-%d') JoiningDate," + AttendanceJoiningDateOverride.AllowedSql("e", "@Month") + @" BeforeJoiningAllowed
FROM employees e WHERE e.ClientId=@ClientId AND e.IsActive=TRUE
AND (@Search='' OR e.EmployeeCode LIKE @Pattern OR CONCAT(e.FirstName,' ',e.LastName) LIKE @Pattern)",
            new { ClientId = clientId, Search = search, Pattern = "%" + search + "%", Month = month }, tx)).ToArray();
        if (templateId is not null)
        {
            var policies = await EmployeeRepository.ReadTemplatePoliciesAsync(db, clientId, rows.Select(row => row.Id).ToArray(), tx);
            rows = rows.Where(row => policies.GetValueOrDefault(row.Id, row.SalaryStructureId) == templateId).ToArray();
        }
        if (rows.Length == 0 || rows.Any(row => row.BeforeJoiningAllowed || EmployeeEmploymentRules.BeforeJoiningPayrollError(row.JoiningDate, month) is null)) return null;
        var earliest = rows.OrderBy(row => row.JoiningDate, StringComparer.Ordinal).First();
        return EmployeeEmploymentRules.BeforeJoiningPayrollError(earliest.JoiningDate, month, rows.Length == 1 ? earliest.EmployeeCode : null);
    }
}
