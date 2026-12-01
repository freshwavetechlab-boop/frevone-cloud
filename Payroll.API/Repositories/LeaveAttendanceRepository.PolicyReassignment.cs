using System.Data;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class LeaveAttendanceRepository
{
    internal static string? ValidateReviewedPolicyReassignments(IReadOnlyList<AttendancePolicyReassignment>? reviewed,
        int[] destinationEmployeeIds, bool destinationActive, IReadOnlyCollection<(int EmployeeId, int GroupId)> current)
    {
        if (reviewed is null || reviewed.Count == 0) return null;
        var selected = destinationEmployeeIds.ToHashSet();
        if (!destinationActive || reviewed.Count > selected.Count || reviewed.Any(row => row is null || row.EmployeeId <= 0
            || !selected.Contains(row.EmployeeId) || row.FromGroupIds is null || row.FromGroupIds.Count == 0
            || row.FromGroupIds.Count > 1000 || row.FromGroupIds.Any(id => id <= 0)
            || row.FromGroupIds.Distinct().Count() != row.FromGroupIds.Count)
            || reviewed.Select(row => row.EmployeeId).Distinct().Count() != reviewed.Count)
            return "Confirm valid employee policy reassignments for the selected active destination policy.";
        var expected = reviewed.SelectMany(row => row.FromGroupIds.Select(groupId => (row.EmployeeId, GroupId: groupId))).ToHashSet();
        return expected.SetEquals(current) ? null
            : "Attendance policy assignments changed since review. Refresh and confirm the employee move again; no mappings were changed.";
    }

    private static async Task LockPolicyEmployeesAsync(MySqlConnection db, IDbTransaction tx, int clientId, int[] employeeIds)
    {
        if (employeeIds.Length > 0) await db.QueryAsync<int>("SELECT Id FROM employees WHERE ClientId=@ClientId AND Id IN @Ids ORDER BY Id FOR UPDATE",
            new { ClientId = clientId, Ids = employeeIds }, tx);
    }

    // The caller owns the client lock and transaction. No source row is removed
    // until the complete current source set matches the user's reviewed move.
    private static async Task<string?> ApplyReviewedPolicyReassignmentsAsync(MySqlConnection db,
        IDbTransaction tx, int clientId, string batchId, int targetGroupId, int[] employeeIds, bool destinationActive,
        List<AttendancePolicyReassignment>? reviewed)
    {
        if (reviewed is null || reviewed.Count == 0) return null;
        (int EmployeeId, int GroupId)[] current = employeeIds.Length == 0 ? [] : (await db.QueryAsync<(int EmployeeId, int GroupId)>(@"SELECT age.employee_id EmployeeId,age.attendance_group_id GroupId
FROM attendance_group_employees age JOIN attendance_groups g ON g.id=age.attendance_group_id
WHERE g.client_id=@ClientId AND g.is_active=TRUE AND age.employee_id IN @Ids AND g.id<>@TargetGroupId
AND (@BatchId='' OR COALESCE(g.policy_batch_id,'')<>@BatchId)
ORDER BY age.employee_id,g.id FOR UPDATE", new { ClientId = clientId, BatchId = batchId, TargetGroupId = targetGroupId, Ids = employeeIds }, tx)).ToArray();
        var error = ValidateReviewedPolicyReassignments(reviewed, employeeIds, destinationActive, current);
        if (error is not null) return error;
        var sourceIds = reviewed.SelectMany(row => row.FromGroupIds).Distinct().ToArray();
        // The complete current set was checked above; this bounded delete is
        // exactly those reviewed pairs, even when several source groups differ.
        await db.ExecuteAsync(@"DELETE age FROM attendance_group_employees age JOIN attendance_groups g ON g.id=age.attendance_group_id
WHERE g.client_id=@ClientId AND g.is_active=TRUE AND age.employee_id IN @MovedIds AND age.attendance_group_id IN @FromGroupIds",
            new { ClientId = clientId, MovedIds = reviewed.Select(row => row.EmployeeId).ToArray(), FromGroupIds = sourceIds }, tx);
        return null;
    }
}
