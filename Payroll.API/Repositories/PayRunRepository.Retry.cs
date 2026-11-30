using System.Data;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed class PayRunRetryConflictException(string message) : InvalidOperationException(message);

public partial class PayRunRepository
{
    private const string FailedRetryStep = "Failed payroll retry queued";
    internal sealed record FailedRetryProof(int Version, int PayRunId, int ClientId, string PayPeriod, string RequestHash, string AdjustmentHash);
    internal sealed record FailedRetryTransition(PayRun Run, bool Queued);
    private static string RetryHash(string text) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text))).ToLowerInvariant();

    internal static bool RequiresFailedRetryQueue(PayRun run, int requestedId, int clientId)
    {
        if (requestedId <= 0 || clientId <= 0 || run.Id != requestedId || run.ClientId != clientId)
            throw new PayRunRetryConflictException("The saved payroll does not match this exact run and client. Refresh before retrying.");
        if (run.Status is "Queued" or "Processing") return false;
        if (run.Status != "Failed") throw new PayRunRetryConflictException("Only a Failed payroll can be retried. Existing results, approvals and payments are retained.");
        return true;
    }

    internal static CreatePayRunRequest ReadFailedRetryRequest(PayRun run)
    {
        CreatePayRunRequest request;
        try
        {
            using var json = JsonDocument.Parse(run.RequestJson);
            if (json.RootElement.ValueKind != JsonValueKind.Object || json.RootElement.EnumerateObject().Select(p => p.Name).Distinct(StringComparer.OrdinalIgnoreCase).Count() != json.RootElement.EnumerateObject().Count())
                throw new JsonException();
            request = JsonSerializer.Deserialize<CreatePayRunRequest>(run.RequestJson, new JsonSerializerOptions { PropertyNameCaseInsensitive = true }) ?? throw new JsonException();
        }
        catch (Exception error) when (error is JsonException or ArgumentException)
        { throw new PayRunRetryConflictException("This failed run has no valid saved payroll request. Its scope cannot be reconstructed. Review the retained diagnostics and create an explicitly selected payroll attempt."); }
        if (run.RunType != "Regular" || request.RunType != "Regular")
            throw new PayRunRetryConflictException("This retry action supports a saved failed Regular payroll only. Use the reviewed off-cycle process for adjustments.");
        if (request.ClientId != run.ClientId || request.PayPeriod != run.PayPeriod
            || !Regex.IsMatch(request.PayPeriod ?? "", @"^\d{4}-(0[1-9]|1[0-2])$")
            || request.TotalWorkingDays is < 1 or > 31 || request.TotalWorkingDays != run.TotalWorkingDays
            || request.PayDate != DateOnly.FromDateTime(run.PayDate))
            throw new PayRunRetryConflictException("The saved payroll request does not match this run's client, month, pay date or divisor. No retry was queued.");
        if (request.IncludedEmployeeIds is null || request.ExcludedEmployeeIds is null || request.AdjustmentIds is null || request.AttendanceGroupIds is null
            || request.IncludedEmployeeIds.Count is < 1 or > 10000 || request.IncludedEmployeeIds.Any(id => id <= 0)
            || request.IncludedEmployeeIds.Distinct().Count() != request.IncludedEmployeeIds.Count || request.ExcludedEmployeeIds.Count > 10000
            || request.ExcludedEmployeeIds.Any(id => id <= 0) || request.ExcludedEmployeeIds.Distinct().Count() != request.ExcludedEmployeeIds.Count
            || request.ExcludedEmployeeIds.Intersect(request.IncludedEmployeeIds).Any()
            || request.AdjustmentIds.Any(id => id <= 0) || request.AdjustmentIds.Distinct().Count() != request.AdjustmentIds.Count
            || request.AttendanceGroupIds.Any(id => id <= 0) || request.AttendanceGroupIds.Distinct().Count() != request.AttendanceGroupIds.Count)
            throw new PayRunRetryConflictException("Retry requires the original explicit employee and adjustment selections. An implicit all-employees, overlapping or invalid exclusion request cannot be retried.");
        var groups = SelectedPayRunDraft.Groups(request);
        if (request.AttendanceGroupId < 0 || request.AttendanceGroupId > 0 && !groups.Contains(request.AttendanceGroupId)
            || groups.Length == 0 && string.IsNullOrWhiteSpace(request.AttendancePolicyBatchId)
            || !string.Equals(request.AttendancePolicyBatchId?.Trim() ?? "", run.AttendancePolicyBatchId?.Trim() ?? "", StringComparison.Ordinal)
            || !string.Equals(RegularRunCode(request), run.RunCode, StringComparison.Ordinal))
            throw new PayRunRetryConflictException("The original attendance-policy and employee scope does not match this saved run. Review its exact selection; retry does not choose another policy or location.");
        if (request.SelectedAdjustmentReviews is { Count: > 0 } || request.SourceReviewAttestation is not null)
            throw new PayRunRetryConflictException("This failed run used separately reviewed source processing. Its review cannot be downgraded into a normal queue retry. Review that retained source attempt.");
        return request;
    }

    // The transaction/advisory lock is supplied by the repository. The compare
    // and swap also makes a duplicate request harmless if state changed first.
    internal static async Task<FailedRetryTransition> TransitionFailedRetryAsync(int id, int clientId, PayRun run,
        Func<PayRun, Task> validate, Func<PayRun, Task<bool>> compareAndQueue, Func<Task<PayRun?>> reload)
    {
        if (!RequiresFailedRetryQueue(run, id, clientId)) return new(run, false);
        await validate(run);
        if (!await compareAndQueue(run))
        {
            var current = await reload();
            if (current is not null && !RequiresFailedRetryQueue(current, id, clientId)) return new(current, false);
            throw new PayRunRetryConflictException("The failed payroll changed before it could be queued. Refresh its retained result; no duplicate retry was created.");
        }
        run.Status = "Queued";
        return new(run, true);
    }

    public async Task<PayRun?> RetryFailedAsync(int id, int expectedClientId, string performedBy = "System")
    {
        if (id <= 0 || expectedClientId <= 0) throw new PayRunRetryConflictException("Select the exact failed payroll run before retrying.");
        await using var db = CreateConnection(); await db.OpenAsync();
        var lockName = await db.ExecuteScalarAsync<string>("SELECT CONCAT('payroll:',MD5(DATABASE()),':',@Id)", new { Id = id });
        if (await db.ExecuteScalarAsync<int?>("SELECT GET_LOCK(@Name,1)", new { Name = lockName }) != 1)
        {
            var current = await db.QuerySingleOrDefaultAsync<PayRun>("SELECT * FROM payruns WHERE Id=@Id AND ClientId=@ClientId", new { Id = id, ClientId = expectedClientId });
            if (current is not null && !RequiresFailedRetryQueue(current, id, expectedClientId)) return current;
            throw new PayRunRetryConflictException("This exact payroll is still finishing another operation. Refresh its state before retrying.");
        }
        try
        {
            await using var tx = await db.BeginTransactionAsync(IsolationLevel.Serializable);
            var active = await db.ExecuteScalarAsync<int?>("SELECT IsActive FROM clients WHERE Id=@ClientId FOR UPDATE", new { ClientId = expectedClientId }, tx);
            if (active != 1) throw new PayRunRetryConflictException("The payroll client is missing or inactive. No retry was queued.");
            var run = await db.QuerySingleOrDefaultAsync<PayRun>("SELECT * FROM payruns WHERE Id=@Id AND ClientId=@ClientId FOR UPDATE", new { Id = id, ClientId = expectedClientId }, tx);
            if (run is null) return null;
            FailedRetryProof? proof = null;
            var transition = await TransitionFailedRetryAsync(id, expectedClientId, run, async saved =>
            {
                var request = ReadFailedRetryRequest(saved);
                proof = await ValidateFailedRetryScopeAsync(db, tx, saved, request);
            }, async saved => await db.ExecuteAsync("UPDATE payruns SET Status='Queued' WHERE Id=@Id AND ClientId=@ClientId AND PayPeriod=@PayPeriod AND Status='Failed'",
                new { saved.Id, saved.ClientId, saved.PayPeriod }, tx) == 1,
                () => db.QuerySingleOrDefaultAsync<PayRun>("SELECT * FROM payruns WHERE Id=@Id AND ClientId=@ClientId FOR UPDATE", new { Id = id, ClientId = expectedClientId }, tx));
            if (transition.Queued)
            {
                // Do not clear the failed diagnostics or rewrite RequestJson.
                // The normal worker resets details only after rechecking this proof.
                await db.ExecuteAsync(@"INSERT INTO payrun_step_logs
(PayRunId,StepNumber,StepName,StartTime,EndTime,InputJson,OldValueJson,NewValueJson,OutputJson,Status,PerformedBy,MachineName)
VALUES(@Id,0,@Step,UTC_TIMESTAMP(),UTC_TIMESTAMP(),@Proof,@Before,@After,@After,'Success',@Actor,@Machine)",
                    new { Id = id, Step = FailedRetryStep, Proof = JsonSerializer.Serialize(proof),
                        Before = JsonSerializer.Serialize(new { Status = "Failed", run.ProcessingError, run.ProcessingStartedAt, run.ProcessingCompletedAt }),
                        After = JsonSerializer.Serialize(new { Status = "Queued", PayRunId = id }), Actor = performedBy, Machine = Environment.MachineName }, tx);
            }
            transition.Run.Employees = (await db.QueryAsync<PayRunEmployee>("SELECT * FROM payrunemployees WHERE PayRunId=@Id ORDER BY EmployeeName", new { Id = id }, tx)).ToList();
            transition.Run.EmployeeCount = transition.Run.Employees.Count(employee => !employee.IsSkipped);
            if (transition.Run.EmployeeCount == 0 && proof is not null) transition.Run.EmployeeCount = ReadFailedRetryRequest(transition.Run).IncludedEmployeeIds.Count;
            await tx.CommitAsync();
            return transition.Run;
        }
        finally { await db.ExecuteAsync("SELECT RELEASE_LOCK(@Name)", new { Name = lockName }); }
    }

    private static Task<bool> HasFailedRetryProofAsync(MySqlConnection db, int id) => db.ExecuteScalarAsync<bool>(
        "SELECT EXISTS(SELECT 1 FROM payrun_step_logs WHERE PayRunId=@Id AND StepName=@Step)", new { Id = id, Step = FailedRetryStep });

    private async Task RequireFailedRetryScopeAsync(MySqlConnection db, MySqlTransaction tx, PayRun run, CreatePayRunRequest request)
    {
        var json = await db.ExecuteScalarAsync<string?>("SELECT CAST(InputJson AS CHAR) FROM payrun_step_logs WHERE PayRunId=@Id AND StepName=@Step ORDER BY Id DESC LIMIT 1 FOR UPDATE",
            new { run.Id, Step = FailedRetryStep }, tx);
        if (json is null) return;
        FailedRetryProof proof;
        try { proof = JsonSerializer.Deserialize<FailedRetryProof>(json) ?? throw new JsonException(); }
        catch (JsonException) { throw new PayRunRetryConflictException("The saved retry scope proof is invalid. Existing failure history is retained."); }
        _ = ReadFailedRetryRequest(run);
        var current = await ValidateFailedRetryScopeAsync(db, tx, run, request);
        if (proof != current) throw new PayRunRetryConflictException("Employee, policy or adjustment inputs changed after retry was queued. Review this exact failed run before retrying again.");
    }

    private async Task<FailedRetryProof> ValidateFailedRetryScopeAsync(MySqlConnection db, MySqlTransaction tx, PayRun run, CreatePayRunRequest request)
    {
        if (await db.ExecuteScalarAsync<int?>("SELECT IsActive FROM clients WHERE Id=@ClientId FOR UPDATE", new { run.ClientId }, tx) != 1)
            throw new PayRunRetryConflictException("The payroll client is missing or inactive. No retry calculation was started.");
        var ids = request.IncludedEmployeeIds.ToArray();
        var eligible = (await db.QueryAsync<int>("SELECT e.Id FROM employees e WHERE e.ClientId=@ClientId AND e.Id IN @Ids AND "
            + EmployeeEmploymentRules.EligibleInPolicyCycle("e", "@PayPeriod") + " ORDER BY e.Id FOR UPDATE", new { run.ClientId, run.PayPeriod, Ids = ids }, tx)).ToHashSet();
        if (!eligible.SetEquals(ids)) throw new PayRunRetryConflictException("A saved selected employee is missing, outside this client or ineligible for this month. Retry will not silently remove or add employees.");
        var other = await db.QueryFirstOrDefaultAsync<int?>(@"SELECT Id FROM payruns WHERE Id<>@Id AND ClientId=@ClientId AND PayPeriod=@PayPeriod
AND RunType='Regular' AND Status IN ('AwaitingProcessing','Queued','Processing') LIMIT 1", new { run.Id, run.ClientId, run.PayPeriod }, tx);
        if (other.HasValue) throw new PayRunRetryConflictException($"Payroll {other} is already queued or processing for this client/month. Refresh that run before retrying this one.");
        var covered = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM payrunemployees e JOIN payruns r ON r.Id=e.PayRunId
WHERE r.Id<>@Id AND r.ClientId=@ClientId AND r.PayPeriod=@PayPeriod AND r.RunType='Regular'
AND r.Status IN ('Draft','Pending Approval','Approved','Partially Paid','Paid') AND e.IsSkipped=FALSE AND e.EmployeeId IN @Ids", new { run.Id, run.ClientId, run.PayPeriod, Ids = ids }, tx);
        if (covered > 0) throw new PayRunRetryConflictException("A selected employee is already covered by another retained payroll. Retry cannot overwrite or silently omit that employee.");
        var groups = SelectedPayRunDraft.Groups(request);
        var policyRows = (await db.QueryAsync<RetryPolicyGroup>(@"SELECT id Id,COALESCE(policy_batch_id,'') BatchId FROM attendance_groups
WHERE client_id=@ClientId AND is_active=TRUE AND " + (groups.Length > 0 ? "id IN @Groups" : "COALESCE(policy_batch_id,'')=@Batch") + " FOR UPDATE",
            new { run.ClientId, Groups = groups, Batch = request.AttendancePolicyBatchId?.Trim() ?? "" }, tx)).ToArray();
        if (policyRows.Length == 0 || groups.Length > 0 && !groups.ToHashSet().SetEquals(policyRows.Select(group => group.Id))
            || policyRows.Any(group => group.BatchId != (request.AttendancePolicyBatchId?.Trim() ?? "")))
            throw new PayRunRetryConflictException("The saved attendance policy groups or batch changed. Retry does not select another policy or location.");
        var members = (await db.QueryAsync<int>("SELECT DISTINCT employee_id FROM attendance_group_employees WHERE attendance_group_id IN @Groups AND employee_id IN @Ids FOR UPDATE",
            new { Groups = policyRows.Select(group => group.Id).ToArray(), Ids = ids }, tx)).ToHashSet();
        if (!members.SetEquals(ids)) throw new PayRunRetryConflictException("A saved employee no longer belongs to the selected attendance policy/location scope. Review that exact assignment before retrying.");
        await AttendanceApprovalStore.RequireApprovedAsync(db, tx, run.ClientId, run.PayPeriod, ids);
        var cohort = (await db.QueryAsync<PayRunEmployee>("SELECT * FROM payrunemployees WHERE PayRunId=@Id FOR UPDATE", new { run.Id }, tx)).ToArray();
        if (cohort.Any(employee => employee.ClientId != run.ClientId || !ids.Contains(employee.EmployeeId)
            || employee.PaymentStatus is not ("" or "Pending") || employee.PaymentDate is not null))
            throw new PayRunRetryConflictException("The failed run contains foreign employee or payment evidence. Retry cannot clear payment or unrelated payroll history.");
        if (await TableExistsAsync(db, tx, "workflowinstances") && await db.ExecuteScalarAsync<int>(
            "SELECT COUNT(*) FROM workflowinstances WHERE ResourceType='PayRun' AND ResourceId=@Id AND Status IN ('Pending','Pending Approval','Approved')",
            new { Id = run.Id.ToString(CultureInfo.InvariantCulture) }, tx) > 0)
            throw new PayRunRetryConflictException("This payroll has approval workflow evidence. Resolve its reviewed approval before retrying; it cannot be bypassed.");
        if (await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM modulesettings WHERE client_id=@ClientId AND ModuleCode=@Code",
            new { run.ClientId, Code = CurrencyPointerCode(run.Id) }, tx) > 0)
            throw new PayRunRetryConflictException("This failed run has a protected currency capture. Use its reviewed correction process; retry cannot replace that evidence.");
        var selected = request.AdjustmentIds.Count == 0 ? [] : (await db.QueryAsync<PayrollAdjustment>(
            "SELECT * FROM payrolladjustments WHERE Id IN @Ids ORDER BY Id FOR UPDATE", new { Ids = request.AdjustmentIds }, tx)).ToArray();
        var applicable = (await db.QueryAsync<PayrollAdjustment>(@"SELECT * FROM payrolladjustments WHERE
(ClientId=@ClientId AND PayPeriod=@PayPeriod AND EmployeeId IN @Ids AND PayRunType='Regular' AND Status='Approved')
OR PayRunId=@Id ORDER BY Id FOR UPDATE",
            new { run.Id, run.ClientId, run.PayPeriod, Ids = ids }, tx)).ToArray();
        RequireFailedRetryAdjustments(run, request, selected, applicable);
        return new(1, run.Id, run.ClientId, run.PayPeriod, RetryHash(run.RequestJson), FailedRetryAdjustmentHash(selected));
    }

    private sealed record RetryPolicyGroup(int Id, string BatchId);
    internal static string FailedRetryRequestCode(CreatePayRunRequest request) => RegularRunCode(request);
    internal static string FailedRetryAdjustmentHash(IEnumerable<PayrollAdjustment> rows) => RetryHash(JsonSerializer.Serialize(rows.OrderBy(row => row.Id).Select(row => new
    { row.Id, row.EmployeeId, row.ClientId, row.PayPeriod, row.PayRunType, row.ComponentId, row.ComponentCode, row.ComponentName, row.AdjustmentType, row.Amount, row.Taxable, row.ReasonCode, row.Notes })));
    internal static void RequireFailedRetryAdjustments(PayRun run, CreatePayRunRequest request, IReadOnlyCollection<PayrollAdjustment> selected, IReadOnlyCollection<PayrollAdjustment> applicable)
    {
        if (!request.AdjustmentIds.ToHashSet().SetEquals(selected.Select(row => row.Id))
            || request.AdjustmentIds.Count == 0 && applicable.Count > 0
            || applicable.Any(row => row.PayRunId == run.Id && !request.AdjustmentIds.Contains(row.Id)))
            throw new PayRunRetryConflictException("The saved adjustment selection is missing or implicit while approved adjustments exist. Review an explicitly selected attempt; retry cannot consume new adjustments.");
        if (selected.Any(row => row.ClientId != run.ClientId || row.PayPeriod != run.PayPeriod || row.PayRunType != "Regular" || !request.IncludedEmployeeIds.Contains(row.EmployeeId)
            || !(row.Status == "Approved" && row.PayRunId is null || row.Status == "Applied" && row.PayRunId == run.Id)))
            throw new PayRunRetryConflictException("A selected adjustment is no longer approved/unbound or belongs to another payroll scope. No adjustment was reset or moved.");
    }
}
