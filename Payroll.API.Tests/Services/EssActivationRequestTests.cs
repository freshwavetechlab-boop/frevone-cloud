using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class EssActivationRequestTests
{
    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("employee-code")]
    [InlineData("Someone <employee@example.test>")]
    [InlineData("employee@example.test,other@example.test")]
    public async Task InvalidEmailFailsAtTheFirstStepWithoutPreparingOrSending(string? email)
    {
        var adapters = new RequestAdapters();
        var result = await RequestAsync(email, adapters);

        Assert.Equal(400, result.Context.Response.StatusCode);
        Assert.Equal("ESS_ACTIVATION_INVALID_EMAIL", result.Body.GetProperty("errorCode").GetString());
        AssertFailedWithoutChallenge(result.Body);
        Assert.Empty(adapters.Events);
    }

    [Fact]
    public async Task IneligibleDecisionFailsWithoutSendingOrReturningAChallenge()
    {
        var adapters = new RequestAdapters { PreparationError = EssActivationRequestException.IneligibleEmail() };
        var result = await RequestAsync("employee@example.test", adapters);

        Assert.Equal(400, result.Context.Response.StatusCode);
        Assert.Equal("ESS_ACTIVATION_INELIGIBLE_EMAIL", result.Body.GetProperty("errorCode").GetString());
        Assert.Contains("User not found or ESS access is not enabled", result.Body.GetProperty("error").GetString());
        AssertFailedWithoutChallenge(result.Body);
        Assert.Equal(new[] { "prepare" }, adapters.Events);
        Assert.Null(adapters.ActiveChallenge);
    }

    [Fact]
    public async Task RateLimitReturnsRetryHintWithoutReplacingAnExistingChallenge()
    {
        var adapters = new RequestAdapters
        {
            PreparationError = EssActivationRequestException.RateLimited(47),
            ActiveChallenge = "existing-challenge"
        };
        var result = await RequestAsync("employee@example.test", adapters);

        Assert.Equal(429, result.Context.Response.StatusCode);
        Assert.Equal("ESS_ACTIVATION_RATE_LIMITED", result.Body.GetProperty("errorCode").GetString());
        Assert.Equal(47, result.Body.GetProperty("retryAfterSeconds").GetInt32());
        Assert.Equal("47", result.Context.Response.Headers.RetryAfter);
        AssertFailedWithoutChallenge(result.Body);
        Assert.Equal(new[] { "prepare" }, adapters.Events);
        Assert.Equal("existing-challenge", adapters.ActiveChallenge);
    }

    [Fact]
    public async Task SuccessWaitsForSmtpAcceptanceAndReturnsOnlyTheChallenge()
    {
        var accepted = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var adapters = new RequestAdapters { Acceptance = accepted.Task };
        var request = RequestAsync("  Employee@Example.Test  ", adapters);

        Assert.False(request.IsCompleted);
        Assert.Equal(new[] { "prepare", "send" }, adapters.Events);
        accepted.SetResult();
        var result = await request;

        Assert.Equal(200, result.Context.Response.StatusCode);
        Assert.True(result.Body.GetProperty("codeSent").GetBoolean());
        var token = result.Body.GetProperty("challengeToken").GetString();
        Assert.Matches("^[A-Za-z0-9_-]{43}$", token!);
        Assert.Equal(adapters.ActiveChallenge, token);
        Assert.Equal("employee@example.test", adapters.Address);
        Assert.Matches("^[0-9]{6}$", adapters.Code!);
        Assert.Equal(60, result.Body.GetProperty("retryAfterSeconds").GetInt32());
        Assert.Contains("has been sent", result.Body.GetProperty("message").GetString());
        Assert.DoesNotContain(adapters.Code!, result.Body.GetRawText());
        Assert.Equal("no-store", result.Context.Response.Headers.CacheControl);
        Assert.Equal("no-cache", result.Context.Response.Headers.Pragma);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task DeliveryFailureRevokesChallengeAndDoesNotExposeCodeOrSmtpDetails(bool timeout)
    {
        var adapters = new RequestAdapters
        {
            SendError = timeout ? new OperationCanceledException("smtp-host secret") : new IOException("smtp-host secret")
        };
        var result = await RequestAsync("employee@example.test", adapters);

        Assert.Equal(503, result.Context.Response.StatusCode);
        Assert.Equal("ESS_ACTIVATION_DELIVERY_FAILED", result.Body.GetProperty("errorCode").GetString());
        AssertFailedWithoutChallenge(result.Body);
        Assert.Null(adapters.ActiveChallenge);
        Assert.Equal(new[] { "prepare", "send", "revoke" }, adapters.Events);
        Assert.DoesNotContain("smtp-host", result.Body.GetRawText());
        Assert.DoesNotContain(adapters.Code!, result.Body.GetRawText());
        Assert.DoesNotContain(adapters.PreparedChallenge!, result.Body.GetRawText());
    }

    [Fact]
    public async Task CancelledRequestStillRevokesItsCommittedChallenge()
    {
        using var cancelled = new CancellationTokenSource();
        var adapters = new RequestAdapters
        {
            SendAction = () => { cancelled.Cancel(); throw new OperationCanceledException(cancelled.Token); }
        };
        var context = Context();
        context.RequestAborted = cancelled.Token;
        var result = await EssActivationEndpoints.ExecuteAsync(context, async () => Results.Ok(
            await AuthRepository.RequestEssActivationCoreAsync("employee@example.test",
                adapters.PrepareAsync, adapters.SendAsync, adapters.RevokeAsync, cancelled.Token)));
        await result.ExecuteAsync(context);

        Assert.Equal(499, context.Response.StatusCode);
        Assert.Null(adapters.ActiveChallenge);
        Assert.Equal(new[] { "prepare", "send", "revoke" }, adapters.Events);
    }

    [Fact]
    public async Task RevocationFailureStillReturnsNoChallengeOrInternalDetails()
    {
        var adapters = new RequestAdapters
        {
            SendError = new IOException("smtp-secret"), RevokeError = new IOException("database-secret")
        };
        var result = await RequestAsync("employee@example.test", adapters);

        Assert.Equal(503, result.Context.Response.StatusCode);
        AssertFailedWithoutChallenge(result.Body);
        Assert.Equal(new[] { "prepare", "send", "revoke" }, adapters.Events);
        Assert.DoesNotContain("secret", result.Body.GetRawText());
        Assert.DoesNotContain(adapters.PreparedChallenge!, result.Body.GetRawText());
    }

    [Fact]
    public void ResponseRequiresAnExplicitSuccessfulDeliveryFlag() =>
        Assert.False(new EssActivationEmailResponse("challenge", "message").CodeSent);

    private static void AssertFailedWithoutChallenge(JsonElement body)
    {
        Assert.False(body.GetProperty("codeSent").GetBoolean());
        Assert.False(body.TryGetProperty("challengeToken", out _));
        Assert.False(body.TryGetProperty("code", out _));
    }

    private static DefaultHttpContext Context()
    {
        var context = new DefaultHttpContext
        {
            RequestServices = new ServiceCollection().AddLogging().BuildServiceProvider()
        };
        context.Response.Body = new MemoryStream();
        return context;
    }

    private static async Task<(DefaultHttpContext Context, JsonElement Body)> RequestAsync(string? email, RequestAdapters adapters)
    {
        var context = Context();
        var result = await EssActivationEndpoints.ExecuteAsync(context, async () => Results.Ok(
            await AuthRepository.RequestEssActivationCoreAsync(email,
                adapters.PrepareAsync, adapters.SendAsync, adapters.RevokeAsync)));
        await result.ExecuteAsync(context);
        context.Response.Body.Position = 0;
        using var document = await JsonDocument.ParseAsync(context.Response.Body);
        return (context, document.RootElement.Clone());
    }

    private sealed class RequestAdapters
    {
        internal List<string> Events { get; } = [];
        internal Exception? PreparationError { get; init; }
        internal Exception? SendError { get; init; }
        internal Exception? RevokeError { get; init; }
        internal Action? SendAction { get; init; }
        internal Task? Acceptance { get; init; }
        internal string? ActiveChallenge { get; set; }
        internal string? PreparedChallenge { get; private set; }
        internal string? Address { get; private set; }
        internal string? Code { get; private set; }

        internal Task PrepareAsync(string address, string challenge, string code, CancellationToken token)
        {
            Events.Add("prepare");
            if (PreparationError is not null) throw PreparationError;
            Address = address;
            ActiveChallenge = PreparedChallenge = challenge;
            Code = code;
            return Task.CompletedTask;
        }

        internal async Task SendAsync(string address, string code, CancellationToken token)
        {
            Events.Add("send");
            Assert.Equal(Address, address);
            Assert.Equal(Code, code);
            Assert.NotNull(ActiveChallenge);
            SendAction?.Invoke();
            if (SendError is not null) throw SendError;
            if (Acceptance is not null) await Acceptance;
        }

        internal Task RevokeAsync(string challenge)
        {
            Events.Add("revoke");
            Assert.Equal(ActiveChallenge, challenge);
            if (RevokeError is not null) throw RevokeError;
            ActiveChallenge = null;
            return Task.CompletedTask;
        }
    }
}
