using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Xunit;

namespace Payroll.API.Tests.Services;

public class PayRunFailedRetryTests
{
    private static CreatePayRunRequest Request() => new()
    {
        ClientId = 7, PayPeriod = "2026-09", PayDate = new(2026, 9, 30), TotalWorkingDays = 30,
        RunType = "Regular", IncludedEmployeeIds = [11], ExcludedEmployeeIds = [12, 13],
        AttendanceGroupId = 15, AttendanceGroupIds = [15], AttendancePolicyBatchId = "saved-policy", AdjustmentIds = []
    };
    private static PayRun Run(CreatePayRunRequest? request = null, string status = "Failed")
    {
        request ??= Request();
        return new() { Id = 99, ClientId = 7, PayPeriod = "2026-09", PayDate = new(2026, 9, 30), TotalWorkingDays = 30,
            RunType = "Regular", RunCode = PayRunRepository.FailedRetryRequestCode(request), AttendancePolicyBatchId = "saved-policy", Status = status,
            RequestJson = JsonSerializer.Serialize(request, new JsonSerializerOptions { WriteIndented = true }), ProcessingError = "Retained original failure",
            ProcessingStartedAt = new(2026, 10, 1), ProcessingCompletedAt = new(2026, 10, 1, 0, 1, 0) };
    }

    [Theory]
    [InlineData("Queued")]
    [InlineData("Processing")]
    public async Task RepeatedRetryReturnsSameActiveRunWithoutAnotherValidationOrQueue(string status)
    {
        var run = Run(status: status); var calls = 0;
        var result = await PayRunRepository.TransitionFailedRetryAsync(99, 7, run,
            _ => { calls++; return Task.CompletedTask; }, _ => { calls++; return Task.FromResult(true); }, () => Task.FromResult<PayRun?>(run));
        Assert.Same(run, result.Run); Assert.False(result.Queued); Assert.Equal(0, calls);
    }

    [Theory]
    [InlineData("Draft")]
    [InlineData("Pending Approval")]
    [InlineData("Approved")]
    [InlineData("Partially Paid")]
    [InlineData("Paid")]
    [InlineData("Recalled")]
    [InlineData("Cancelled")]
    [InlineData("AwaitingProcessing")]
    public void OnlyFailedCanTransitionAndRetainedApprovalPaymentStatesAreRejected(string status) =>
        Assert.Throws<PayRunRetryConflictException>(() => PayRunRepository.RequiresFailedRetryQueue(Run(status: status), 99, 7));

    [Theory]
    [InlineData(98, 7)]
    [InlineData(99, 8)]
    [InlineData(0, 7)]
    public async Task ExplicitIdAndClientCannotFallBackToAnotherRun(int requestedId, int clientId)
    {
        var calls = 0;
        await Assert.ThrowsAsync<PayRunRetryConflictException>(() => PayRunRepository.TransitionFailedRetryAsync(requestedId, clientId, Run(),
            _ => { calls++; return Task.CompletedTask; }, _ => { calls++; return Task.FromResult(true); }, () => Task.FromResult<PayRun?>(Run())));
        Assert.Equal(0, calls);
    }

    [Fact]
    public async Task SavedOneEmployeeAndDisjointExcludedComplementAreReusedWithoutRewritingJsonOrFailureHistory()
    {
        var request = Request(); request.IncludedEmployeeIds = [7]; request.ExcludedEmployeeIds = [8, 9];
        var run = Run(request); var raw = run.RequestJson;
        var result = await PayRunRepository.TransitionFailedRetryAsync(99, 7, run, saved =>
        {
            var exact = PayRunRepository.ReadFailedRetryRequest(saved);
            Assert.Equal([7], exact.IncludedEmployeeIds); Assert.Equal([8, 9], exact.ExcludedEmployeeIds);
            Assert.Equal("saved-policy", exact.AttendancePolicyBatchId); Assert.Equal([15], exact.AttendanceGroupIds);
            return Task.CompletedTask;
        }, saved => { Assert.Equal(99, saved.Id); return Task.FromResult(true); }, () => Task.FromResult<PayRun?>(null));
        Assert.True(result.Queued); Assert.Equal("Queued", result.Run.Status); Assert.Equal(raw, result.Run.RequestJson);
        Assert.Equal("Retained original failure", result.Run.ProcessingError); Assert.NotNull(result.Run.ProcessingCompletedAt);
    }

    [Theory]
    [InlineData("")]
    [InlineData("{}")]
    [InlineData("null")]
    [InlineData("[]")]
    [InlineData("{broken")]
    [InlineData("{\"ClientId\":7,\"clientId\":8}")]
    public void MissingOrInvalidSavedRequestCannotBeReconstructed(string raw)
    {
        var run = Run(); run.RequestJson = raw;
        Assert.Throws<PayRunRetryConflictException>(() => PayRunRepository.ReadFailedRetryRequest(run));
    }

    [Theory]
    [InlineData("client")]
    [InlineData("month")]
    [InlineData("divisor")]
    [InlineData("pay-date")]
    [InlineData("type")]
    [InlineData("batch")]
    [InlineData("code")]
    [InlineData("implicit-employees")]
    [InlineData("duplicate-employees")]
    [InlineData("overlapping-exclusions")]
    [InlineData("duplicate-exclusions")]
    [InlineData("invalid-exclusions")]
    [InlineData("ambiguous-groups")]
    public void SavedIdentityAndScopeAreValidatedBeforeQueue(string change)
    {
        var request = Request(); var run = Run(request);
        switch (change)
        {
            case "client": request.ClientId = 8; break;
            case "month": request.PayPeriod = "2026-10"; break;
            case "divisor": request.TotalWorkingDays = 31; break;
            case "pay-date": request.PayDate = request.PayDate.AddDays(1); break;
            case "type": request.RunType = "Off Cycle"; break;
            case "batch": request.AttendancePolicyBatchId = "different-policy"; break;
            case "code": run.RunCode = "different-code"; break;
            case "implicit-employees": request.IncludedEmployeeIds = []; break;
            case "duplicate-employees": request.IncludedEmployeeIds = [11, 11]; break;
            case "overlapping-exclusions": request.ExcludedEmployeeIds = [11]; break;
            case "duplicate-exclusions": request.ExcludedEmployeeIds = [12, 12]; break;
            case "invalid-exclusions": request.ExcludedEmployeeIds = [-1]; break;
            case "ambiguous-groups": request.AttendanceGroupIds = [16]; break;
        }
        run.RequestJson = JsonSerializer.Serialize(request);
        Assert.Throws<PayRunRetryConflictException>(() => PayRunRepository.ReadFailedRetryRequest(run));
    }

    [Fact]
    public async Task ConcurrentCompareAndQueueAllowsOnlyOneTransitionAndSecondCallerGetsSameQueuedId()
    {
        var state = 0; var validations = 0; var writes = 0;
        var both = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        async Task Validate(PayRun run) { _ = PayRunRepository.ReadFailedRetryRequest(run); if (Interlocked.Increment(ref validations) == 2) both.SetResult(); await both.Task; }
        Task<bool> Queue(PayRun _) { var won = Interlocked.CompareExchange(ref state, 1, 0) == 0; if (won) Interlocked.Increment(ref writes); return Task.FromResult(won); }
        Task<PayRun?> Reload() => Task.FromResult<PayRun?>(Run(status: state == 1 ? "Queued" : "Failed"));
        var results = await Task.WhenAll(PayRunRepository.TransitionFailedRetryAsync(99, 7, Run(), Validate, Queue, Reload),
            PayRunRepository.TransitionFailedRetryAsync(99, 7, Run(), Validate, Queue, Reload));
        Assert.Equal(1, writes); Assert.Single(results, result => result.Queued);
        Assert.All(results, result => { Assert.Equal(99, result.Run.Id); Assert.Equal("Queued", result.Run.Status); });
    }

    [Fact]
    public async Task StateChangeToApprovedDuringClaimIsNotRequeued()
    {
        var current = Run(status: "Approved");
        await Assert.ThrowsAsync<PayRunRetryConflictException>(() => PayRunRepository.TransitionFailedRetryAsync(99, 7, Run(),
            _ => Task.CompletedTask, _ => Task.FromResult(false), () => Task.FromResult<PayRun?>(current)));
        Assert.Equal("Approved", current.Status);
    }

    private static PayrollAdjustment Adjustment(int id = 101) => new() { Id = id, EmployeeId = 11, ClientId = 7, PayPeriod = "2026-09",
        PayRunType = "Regular", Status = "Approved", ComponentCode = "NDA", ComponentName = "Night duty", Amount = 100, AdjustmentType = "Earning" };

    [Fact]
    public void MissingImplicitForeignAndUnselectedRunBoundAdjustmentsAreBlocked()
    {
        var run = Run(); var request = Request(); var selected = Adjustment();
        Assert.Throws<PayRunRetryConflictException>(() => PayRunRepository.RequireFailedRetryAdjustments(run, request, [], [selected]));
        request.AdjustmentIds = [101];
        PayRunRepository.RequireFailedRetryAdjustments(run, request, [selected], [selected]);
        var extra = Adjustment(102); extra.Status = "Applied"; extra.PayRunId = 99; extra.EmployeeId = 999;
        Assert.Throws<PayRunRetryConflictException>(() => PayRunRepository.RequireFailedRetryAdjustments(run, request, [selected], [selected, extra]));
        selected.PayRunId = 100; selected.Status = "Applied";
        Assert.Throws<PayRunRetryConflictException>(() => PayRunRepository.RequireFailedRetryAdjustments(run, request, [selected], [selected]));
        selected.PayRunId = 99;
        PayRunRepository.RequireFailedRetryAdjustments(run, request, [selected], [selected]);
    }

    [Fact]
    public void AdjustmentProofDetectsChangedAmountsButRetainsOwnBindingUntilNormalWorkerReset()
    {
        var row = Adjustment(); var before = PayRunRepository.FailedRetryAdjustmentHash([row]);
        row.Amount = 101;
        Assert.NotEqual(before, PayRunRepository.FailedRetryAdjustmentHash([row]));
        row.Amount = 100; row.Status = "Applied"; row.PayRunId = 99;
        Assert.Equal(before, PayRunRepository.FailedRetryAdjustmentHash([row]));
    }
}
