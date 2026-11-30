using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class LeaveAttendanceRepository
{
    private static async Task<int?> CanonicalMonthlyPayrollLockAsync(MySqlConnection db, MySqlTransaction tx,
        int clientId, string month, int[] employeeIds)
    {
        if (employeeIds.Length == 0 || await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM information_schema.tables
WHERE table_schema=DATABASE() AND table_name IN ('payruns','payrunemployees')", transaction: tx) != 2) return null;
        return await db.ExecuteScalarAsync<int?>(@"SELECT r.Id FROM payruns r WHERE r.ClientId=@ClientId AND r.PayPeriod=@Month
AND r.RunType='Regular' AND (r.Status IN ('AwaitingProcessing','Queued','Processing')
OR (r.Status IN ('Draft','Pending Approval','Approved','Partially Paid','Paid')
AND EXISTS(SELECT 1 FROM payrunemployees p WHERE p.PayRunId=r.Id AND p.ClientId=@ClientId AND p.EmployeeId IN @Ids AND p.IsSkipped=FALSE)))
ORDER BY r.Id DESC LIMIT 1", new { ClientId = clientId, Month = month, Ids = employeeIds }, tx);
    }

}
