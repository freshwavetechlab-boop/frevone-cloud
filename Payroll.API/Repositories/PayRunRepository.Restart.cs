using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

// Restart is a real write that closes its old approval, rather than starting a new one.
public sealed class PayrollRunRestartWorkflowReset { }

public partial class PayRunRepository
{
    public async Task<PayRun?> RestartAsync(int id, int expectedClientId, int actorId, string actor, bool canRecallApproval)
    {
        if (id <= 0 || expectedClientId <= 0 || actorId <= 0)
            throw new InvalidOperationException("Select an existing payroll run and client before restarting.");
        await using var db = CreateConnection();
        await db.OpenAsync();
        var lockName = await db.ExecuteScalarAsync<string>("SELECT CONCAT('payroll:',MD5(DATABASE()),':',@Id)", new { Id = id });
        // Same connection-scoped lock as the payroll worker: never reset a live calculation.
        if (await db.ExecuteScalarAsync<int?>("SELECT GET_LOCK(@Name,0)", new { Name = lockName }) != 1)
            throw new InvalidOperationException("Payroll is currently calculating. Wait for calculation to finish, then restart this run.");
        try
        {
            await using var tx = await db.BeginTransactionAsync(System.Data.IsolationLevel.Serializable);
            var run = await db.QuerySingleOrDefaultAsync<PayRun>(
                "SELECT * FROM payruns WHERE Id=@Id AND ClientId=@ClientId FOR UPDATE",
                new { Id = id, ClientId = expectedClientId }, tx);
            if (run is null) return null;
            if (run.Status == "Restarted") { await tx.CommitAsync(); return await GetAsync(id); }
            if (run.RunType != "Regular") throw new InvalidOperationException("Restart is available for a Regular payroll run.");
            if (run.Status is "Paid" or "Partially Paid")
                throw new InvalidOperationException("A paid or partially paid payroll cannot be restarted.");
            if (run.Status is ("Approved" or "Pending Approval") && !canRecallApproval)
                throw new UnauthorizedAccessException("Payroll approval permission is required to restart an approved or approval-pending run.");
            if (run.Status is not ("Draft" or "Pending Approval" or "Approved" or "Failed" or "Queued" or "Processing" or "AwaitingProcessing"))
                throw new InvalidOperationException("This payroll state cannot be restarted. Refresh the saved run.");
            var employees = (await db.QueryAsync<PayRunEmployee>(
                "SELECT * FROM payrunemployees WHERE PayRunId=@Id ORDER BY Id FOR UPDATE", new { Id = id }, tx)).ToList();
            if (employees.Any(employee => employee.PaymentStatus is not ("" or "Pending") || employee.PaymentDate is not null))
                throw new InvalidOperationException("A payment is recorded or in progress for this payroll. Restart is unavailable.");

            await CancelRestartNotificationsAsync(db, tx, run);
            await ResetRestartWorkflowAsync(db, tx, run, actorId);
            // Restore applied adjustments and expense claims before removing derived calculation rows.
            await ClearPayRunDetailsAsync(db, tx, id);
            if (await TableExistsAsync(db, tx, "tax_computation_snapshots"))
                await db.ExecuteAsync("DELETE FROM tax_computation_snapshots WHERE pay_run_id=@Id", new { Id = id }, tx);
            if (await TableExistsAsync(db, tx, "modulesettings"))
                await db.ExecuteAsync("DELETE FROM modulesettings WHERE client_id=@ClientId AND ModuleCode IN @Codes",
                    new { run.ClientId, Codes = new[] { CurrencyPointerCode(id), "prfi:run:" + id.ToString(CultureInfo.InvariantCulture) } }, tx);

            // Retain the old header/request and a restart audit; release its unique run code for a fresh calculation.
            await db.ExecuteAsync(@"UPDATE payruns SET Status='Restarted',RunCode=@RunCode,PayrollCost=0,NetPay=0,
ProcessingStartedAt=NULL,ProcessingCompletedAt=NULL,ProcessingError=''
WHERE Id=@Id AND ClientId=@ClientId", new { Id = id, run.ClientId, RunCode = "RESTARTED-" + id.ToString(CultureInfo.InvariantCulture) }, tx);
            await db.ExecuteAsync(@"INSERT INTO payrun_step_logs
(PayRunId,StepNumber,StepName,StartTime,EndTime,InputJson,OldValueJson,NewValueJson,OutputJson,Status,PerformedBy,MachineName)
VALUES(@Id,0,'Payroll restarted',UTC_TIMESTAMP(),UTC_TIMESTAMP(),@Input,@Before,@After,@After,'Success',@Actor,@Machine)",
                new
                {
                    Id = id,
                    Input = JsonSerializer.Serialize(new { ActorId = actorId, Scope = "Exact saved payroll run", SavedInputsRetained = true }),
                    Before = JsonSerializer.Serialize(new { run.Status, run.RunCode, run.PayrollCost, run.NetPay, EmployeeCount = employees.Count }),
                    After = JsonSerializer.Serialize(new { Status = "Restarted", SavedSalaryInputsRetained = true, AttendanceRetained = true, CalculationStarted = false }),
                    Actor = Trunc(actor, 120), Machine = Trunc(Environment.MachineName, 120)
                }, tx);
            await tx.CommitAsync();
            return await GetAsync(id);
        }
        finally { await db.ExecuteAsync("SELECT RELEASE_LOCK(@Name)", new { Name = lockName }); }
    }

    private static async Task CancelRestartNotificationsAsync(MySqlConnection db, MySqlTransaction tx, PayRun run)
    {
        if (!await TableExistsAsync(db, tx, "notification_queue")) return;
        // Lock candidates before the worker claims them; already-sent mail and its logs remain history.
        var rows = (await db.QueryAsync<RestartNotification>(@"SELECT q.Id,q.Status,q.SentAt
FROM notification_queue q
WHERE (q.ClientId=@ClientId OR q.ClientId IS NULL) AND (
 (q.ResourceType IN ('PayRun','PayrollRun') AND BINARY q.ResourceId=BINARY @ResourceId)
 OR (q.EventCode='PAYSLIP.SEND' AND q.ResourceType='PayRunEmployee'
     AND q.ResourceId IN (SELECT CAST(p.Id AS CHAR) FROM payrunemployees p WHERE p.PayRunId=@Id AND p.ClientId=@ClientId))
 OR (q.EventCode=@PdfEvent AND q.ResourceType=@PdfResource AND q.ResourceId LIKE @PdfPrefix))
ORDER BY q.Id FOR UPDATE", new { run.ClientId, run.Id, ResourceId = run.Id.ToString(CultureInfo.InvariantCulture), PdfPrefix = run.Id + ":%",
            PdfEvent = NotificationRepository.RegisterPdfEvent, PdfResource = NotificationRepository.RegisterPdfResource }, tx)).ToList();
        if (rows.Any(row => row.Status is "Processing" or "Sending"))
            throw new InvalidOperationException("An email for this payroll is currently sending. Wait for delivery to finish, then restart.");
        var ids = rows.Where(row => row.SentAt is null && row.Status is ("Pending" or "Retry" or "PayslipPdfPending" or "PayslipPdfRetry" or "Failed"))
            .Select(row => row.Id).ToArray();
        if (ids.Length > 0)
            await db.ExecuteAsync("UPDATE notification_queue SET Status='Cancelled',ErrorMessage='Payroll restarted; superseded delivery cancelled.' WHERE Id IN @Ids AND SentAt IS NULL",
                new { Ids = ids }, tx);
    }

    private static async Task ResetRestartWorkflowAsync(MySqlConnection db, MySqlTransaction tx, PayRun run, int actorId)
    {
        var args = new { ResourceId = run.Id.ToString(CultureInfo.InvariantCulture), Actor = actorId };
        if (await TableExistsAsync(db, tx, "workflowinstances"))
        {
            var instances = (await db.QueryAsync<long>("SELECT Id FROM workflowinstances WHERE ResourceType IN ('PayRun','PayrollRun') AND ResourceId=@ResourceId ORDER BY Id FOR UPDATE", args, tx)).ToArray();
            if (instances.Length > 0)
            {
                var update = new { Ids = instances, Actor = actorId };
                if (await TableExistsAsync(db, tx, "workflowhistory"))
                    await db.ExecuteAsync(@"INSERT INTO workflowhistory(InstanceId,TaskId,Action,ActorUserId,Comment)
SELECT Id,NULL,'Payroll Restarted',@Actor,'Saved payroll reset; old approval cannot authorize a new calculation.'
FROM workflowinstances WHERE Id IN @Ids", update, tx);
                if (await TableExistsAsync(db, tx, "workflowtasks"))
                    await db.ExecuteAsync(@"UPDATE workflowtasks SET Status='Cancelled',ActionedAt=UTC_TIMESTAMP(),Comment='Payroll restarted.'
WHERE InstanceId IN @Ids AND Status='Pending'", update, tx);
                await db.ExecuteAsync("UPDATE workflowinstances SET Status='Cancelled',CompletedAt=UTC_TIMESTAMP() WHERE Id IN @Ids AND Status='Pending'", update, tx);
            }
        }
        if (await TableExistsAsync(db, tx, "ResourceStates"))
            await db.ExecuteAsync(@"UPDATE ResourceStates SET CurrentState='Draft',WorkflowInstanceId=NULL,ModifiedBy=@Actor,ModifiedOn=CURRENT_TIMESTAMP
WHERE ResourceType IN ('PayRun','PayrollRun') AND ResourceId=@ResourceId", args, tx);
    }

    private sealed class RestartNotification
    {
        public long Id { get; set; }
        public string Status { get; set; } = "";
        public DateTime? SentAt { get; set; }
    }
}
