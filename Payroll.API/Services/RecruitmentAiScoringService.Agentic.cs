using System.Text.Json;

namespace Payroll.API.Services;

public sealed partial class RecruitmentAiScoringService
{
    // Reuse the active global provider, quotas, credential protection, CPU admission
    // and usage ledger. This task is not analytics SQL planning or a business write.
    internal async Task<(JsonElement Payload, string Model)> GenerateAgenticSuggestionsAsync(
        string prompt, string instruction, CancellationToken ct)
    {
        var (models, autoSwitch) = await LoadProviderCandidatesAsync(GlobalClientId, null, ct);
        if (models.Count == 0 || !await EnterInferenceAsync(models, ct))
            throw new InvalidOperationException("AI suggestions are unavailable.");
        try
        {
            foreach (var model in models)
            {
                var key = TryUnprotect(model.ApiKeyCipherText);
                if (MonthlyLimitReached(model) || string.IsNullOrWhiteSpace(key))
                { if (autoSwitch) continue; break; }
                using var attempt = CancellationTokenSource.CreateLinkedTokenSource(ct);
                attempt.CancelAfter(TimeSpan.FromSeconds(12));
                try
                {
                    var sent = await SendProviderAsync(model, key, prompt, instruction, 2200, null, "", attempt.Token);
                    if (ProviderRequestWasSent(sent.Status))
                        await RecordProviderUsageAsync(model, sent.Body, sent.Success, true,
                            sent.Success ? "" : "Agentic setup suggestions unavailable.", ct);
                    if (sent.Success)
                    {
                        using var json = JsonDocument.Parse(ExtractResponseJson(sent.Body, model.ProviderCode));
                        if (json.RootElement.ValueKind == JsonValueKind.Object)
                            return (json.RootElement.Clone(), model.ModelName);
                    }
                }
                catch (JsonException) { }
                catch (OperationCanceledException) when (!ct.IsCancellationRequested) { }
                if (!autoSwitch) break;
            }
            throw new InvalidOperationException("AI suggestions are unavailable.");
        }
        finally { inferenceGate.Release(); }
    }
}
