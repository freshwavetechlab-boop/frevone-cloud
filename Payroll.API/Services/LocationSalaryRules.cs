using System.Text.Json;
using System.Text.RegularExpressions;
using Payroll.API.Models;

namespace Payroll.API.Services;

public static class LocationSalaryRules
{
    public const string ModuleCode = "payroll-location-salary-rules";
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private static readonly HashSet<string> ReadPermissions = new(StringComparer.OrdinalIgnoreCase)
        { "settings.manage", "client.settings.manage", "employees.manage", "payroll.run", "payroll.approve" };

    public static bool CanRead(AuthUser actor, int clientId) => actor.Id > 0 && actor.IsActive && !actor.MustChangePassword
        && SelectedClientAccess.Allows(actor, clientId) && actor.Permissions.Any(ReadPermissions.Contains);
    public static bool CanManage(AuthUser actor, int clientId) => actor.Id > 0 && actor.IsActive && !actor.MustChangePassword
        && SelectedClientAccess.Allows(actor, clientId) && actor.Permissions.Any(p => p.Equals("settings.manage", StringComparison.OrdinalIgnoreCase)
            || p.Equals("client.settings.manage", StringComparison.OrdinalIgnoreCase));

    public static string OperandToken(string componentCode, string calculationType) =>
        "LOCATION_" + componentCode.ToUpperInvariant() + (calculationType == "Percent" ? "_RATE" : "_VALUE");

    public static bool IsReservedOperandToken(string? token) => Regex.IsMatch(token ?? "", @"\ALOCATION_[A-Z0-9_]+_(?:RATE|VALUE)\z", RegexOptions.IgnoreCase);

    public static bool IsAutomaticRule(LocationSalaryRule rule) => rule.Active && rule.CalculationType == "Formula" && !string.IsNullOrWhiteSpace(rule.Formula);
    public static bool UsesFormulaRules(LocationSalaryRulesDocument document) => document.FormulaRulesEnabled || document.Rules.Any(rule => rule.CalculationType == "Formula");
    public static bool HasAutomaticRules(LocationSalaryRulesDocument document, IReadOnlyCollection<string>? componentIds = null) =>
        document.Rules.Any(rule => IsAutomaticRule(rule) && (componentIds is null || componentIds.Contains(rule.ComponentId)));

    public static IReadOnlyList<string> FormulaReferences(string formula) => Regex.Matches(formula.ToUpperInvariant(), @"\b[A-Z_][A-Z0-9_]*\b")
        .Select(match => match.Value).Where(token => token is not ("MIN" or "MAX" or "ROUND" or "ROUNDDOWN" or "ROUNDUP" or "SUM" or "IF" or "IFERROR" or "AND" or "OR" or "ABS" or "TRUE" or "FALSE" or "OF" or "FIXED" or "EARNINGS" or "BEFORE" or "THIS"))
        .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();

    internal static string BaseToken(string token) => token.EndsWith("_EARNED", StringComparison.OrdinalIgnoreCase) ? token[..^7]
        : token.EndsWith("_MONTHLY", StringComparison.OrdinalIgnoreCase) ? token[..^8] : token;

    public static ResolvedLocationSalaryRule? ResolveAutomatic(LocationSalaryRulesDocument document, string componentId, int workLocationId, string? templateId = null)
    {
        var numericExact = document.Rules.Any(rule => rule.Active && rule.ComponentId == componentId && rule.WorkLocationId == workLocationId && rule.CalculationType != "Formula");
        if (numericExact && templateId is not null && document.Bindings.Any(binding => binding.TemplateId == templateId && binding.ComponentId == componentId && binding.Source == "LocationRule")) return null;
        var category = document.Locations.SingleOrDefault(location => location.WorkLocationId == workLocationId)?.CityCategory ?? "";
        var candidates = document.Rules.Where(rule => IsAutomaticRule(rule) && rule.ComponentId == componentId).ToArray();
        var exact = candidates.Where(rule => rule.WorkLocationId == workLocationId).ToArray();
        var matches = exact.Length > 0 ? exact : candidates.Where(rule => rule.WorkLocationId is null && category.Length > 0 && string.Equals(rule.CityCategory, category, StringComparison.OrdinalIgnoreCase)).ToArray();
        if (matches.Length > 1) throw new InvalidOperationException($"Component {componentId}: ambiguous formula for work location {workLocationId}.");
        return matches.Length == 0 ? null : new(matches[0], category);
    }

    public static HashSet<string> AutomaticComponentIds(LocationSalaryRulesDocument document, IReadOnlyCollection<string> componentIds,
        IReadOnlyCollection<int> workLocationIds, bool requireAllLocations = true, string? templateId = null)
    {
        var locations = workLocationIds.Where(id => id > 0).Distinct().ToArray();
        if (locations.Length == 0) return [];
        return componentIds.Where(componentId => requireAllLocations ? locations.All(id => ResolveAutomatic(document, componentId, id, templateId) is not null)
            : locations.Any(id => ResolveAutomatic(document, componentId, id, templateId) is not null)).ToHashSet(StringComparer.Ordinal);
    }

    public static HashSet<string> LegacyComponentIds(LocationSalaryRulesDocument document, string templateId,
        IReadOnlyCollection<string> componentIds, IReadOnlyCollection<int>? workLocationIds = null)
    {
        var locations = workLocationIds?.Where(id => id > 0).Distinct().ToArray() ?? [];
        return document.Bindings.Where(binding => binding.TemplateId == templateId && binding.Source == "LocationRule" && componentIds.Contains(binding.ComponentId))
            .Where(binding => !UsesFormulaRules(document) || (locations.Length == 0
                ? document.Rules.Any(rule => rule.Active && rule.ComponentId == binding.ComponentId && rule.CalculationType != "Formula")
                : locations.All(id => ResolveCandidate(document, binding.ComponentId, id)?.Rule.CalculationType is "MonthlyAmount" or "DailyRate" or "Percent")))
            .Select(binding => binding.ComponentId).ToHashSet(StringComparer.Ordinal);
    }

    // Declarations are derived from exact server-owned component IDs/codes and
    // this client's document, never from a caller-supplied token prefix. A draft
    // may reference configured rules before its first saved template ID exists.
    public static IReadOnlyList<PayrollValueDefinition> DeclaredOperandDefinitions(LocationSalaryRulesDocument document,
        IReadOnlyDictionary<string, string> componentCodes, IReadOnlyCollection<string>? includedComponentIds = null)
    {
        var result = document.Rules.Where(r => r.Active && r.CalculationType != "Formula" && componentCodes.ContainsKey(r.ComponentId)
            && (includedComponentIds is null || includedComponentIds.Contains(r.ComponentId)))
            .Select(r => new { r.ComponentId, r.CalculationType }).Distinct()
            .Select(item => new PayrollValueDefinition(OperandToken(componentCodes[item.ComponentId], item.CalculationType),
                $"{componentCodes[item.ComponentId]} location {(item.CalculationType == "Percent" ? "percentage points" : item.CalculationType == "DailyRate" ? "daily rate" : "full-month amount")}; not a separate earning.",
                "Selected client/location salary rule", item.CalculationType == "Percent" ? "PercentPoints" : "Amount",
                item.CalculationType == "Percent" ? "20 means 20%; divide by 100 in the formula" : "Explicit location amount; zero remains zero",
                "Retained numeric location mapping; enter a complete location formula/value when changing this rule", false, item.ComponentId)).ToArray();
        if (result.Any(item => componentCodes.Values.Contains(item.Token, StringComparer.OrdinalIgnoreCase)))
            throw new InvalidOperationException("A salary component code conflicts with a reserved location-rule operand. Review the component code before configuring this rule.");
        return result;
    }

    public static IReadOnlySet<string> DeclaredOperandTokens(LocationSalaryRulesDocument document,
        IReadOnlyDictionary<string, string> componentCodes, IReadOnlyCollection<string>? includedComponentIds = null) =>
        DeclaredOperandDefinitions(document, componentCodes, includedComponentIds).Select(d => d.Token).ToHashSet(StringComparer.OrdinalIgnoreCase);

    public static IReadOnlyList<string> ReferencedOperands(IEnumerable<string> expressions) => expressions
        .Where(expression => !string.IsNullOrWhiteSpace(expression)).SelectMany(expression => Regex.Matches(expression,
            @"\bLOCATION_[A-Z0-9_]+_(?:RATE|VALUE)\b", RegexOptions.IgnoreCase).Select(match => match.Value.ToUpperInvariant())).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();

    public static void RequireDeclaredOperands(IEnumerable<string> expressions, IReadOnlySet<string>? allowed)
    {
        foreach (var expression in expressions.Where(e => !string.IsNullOrWhiteSpace(e)))
        {
            var referenced = ReferencedOperands([expression]);
            if (referenced.Count == 0) continue;
            PayrollFormulaEvaluator.Validate(expression);
            foreach (var token in referenced)
                if (allowed is null || !allowed.Contains(token)) throw new InvalidOperationException($"{token}: no matching active location salary rule is declared for this client and component. Configure the location rule before using this formula operand.");
        }
    }

    public static IReadOnlyList<PayrollValueDefinition> OperandDefinitions(LocationSalaryRulesDocument document, string templateId,
        IReadOnlyDictionary<string, string> componentCodes)
    {
        return document.Bindings.Where(b => b.TemplateId == templateId && b.Source == "LocationRule")
            .SelectMany(binding => document.Rules.Where(rule => rule.Active && rule.CalculationType != "Formula" && rule.ComponentId == binding.ComponentId)
                .Select(rule => rule.CalculationType).Distinct(StringComparer.Ordinal)
                .Select(type => new { binding.ComponentId, Type = type }))
            .Where(item => componentCodes.ContainsKey(item.ComponentId))
            .Select(item => new PayrollValueDefinition(OperandToken(componentCodes[item.ComponentId], item.Type),
                $"{componentCodes[item.ComponentId]} location {(item.Type == "Percent" ? "percentage points" : item.Type == "DailyRate" ? "daily rate" : "full-month amount")}; not a separate earning.",
                "Selected client/location salary rule", item.Type == "Percent" ? "PercentPoints" : "Amount",
                item.Type == "Percent" ? "20 means 20%; divide by 100 in the formula" : "Explicit location amount; zero remains zero",
                "Location rule required for the selected location", false, item.ComponentId)).ToArray();
    }

    // Missing configuration is never silently converted to a zero payment.
    // Calling payroll paths supply their exact template and location ownership.
    public static ResolvedLocationSalaryRule? Resolve(LocationSalaryRulesDocument document, string templateId, string componentId, int workLocationId)
    {
        var automatic = ResolveAutomatic(document, componentId, workLocationId, templateId);
        if (automatic is not null) return automatic;
        var binding = document.Bindings.SingleOrDefault(b => b.TemplateId == templateId && b.ComponentId == componentId);
        if (binding is null || binding.Source == "Template") return null;
        var candidate = ResolveCandidate(document, componentId, workLocationId);
        if (candidate is not null) return candidate;
        if (UsesFormulaRules(document)) return null;
        throw new InvalidOperationException($"Component {componentId}: no salary rule for work location {workLocationId}. Configure the location rule; no zero or other location is substituted.");
    }

    private static ResolvedLocationSalaryRule? ResolveCandidate(LocationSalaryRulesDocument document, string componentId, int workLocationId)
    {
        var category = document.Locations.SingleOrDefault(l => l.WorkLocationId == workLocationId)?.CityCategory ?? "";
        var candidates = document.Rules.Where(r => r.Active && r.ComponentId == componentId && (r.CalculationType != "Formula" || !string.IsNullOrWhiteSpace(r.Formula))).ToArray();
        var exact = candidates.Where(r => r.WorkLocationId == workLocationId).ToArray();
        var matches = exact.Length > 0 ? exact : candidates.Where(r => r.WorkLocationId is null && !string.IsNullOrEmpty(category)
            && string.Equals(r.CityCategory, category, StringComparison.OrdinalIgnoreCase)).ToArray();
        if (matches.Length > 1) throw new InvalidOperationException($"Component {componentId}: ambiguous salary rule for work location {workLocationId}.");
        return matches.Length == 0 ? null : new(matches[0], category);
    }

    internal static void RequireRevision(long actual, long expected)
    {
        if (expected != actual) throw new System.Data.DBConcurrencyException("Location formulas or Work Location categories changed. Reload the current configuration and review before saving; no changes were overwritten.");
    }

    internal static void DetachTemplateBinding(LocationSalaryRulesDocument document, string templateId, string componentId, int actorId, DateTime nowUtc)
    {
        var matches = document.Bindings.Where(b => b.TemplateId == templateId && b.ComponentId == componentId).ToArray();
        if (matches.Length != 1) throw new InvalidOperationException("The location salary mapping changed. Recheck its current configuration.");
        var revision = checked(document.Revision + 1);
        document.Bindings.Remove(matches[0]); document.Revision = revision;
        document.UpdatedAtUtc = nowUtc; document.UpdatedBy = actorId.ToString(System.Globalization.CultureInfo.InvariantCulture);
    }

    internal static bool ReferencesComponent(LocationSalaryRulesDocument document, string componentId, string componentCode) =>
        document.Rules.Any(rule => rule.ComponentId == componentId || rule.BaseComponentCode?.Equals(componentCode, StringComparison.OrdinalIgnoreCase) == true
            || rule.CalculationType == "Formula" && FormulaReferences(rule.Formula ?? "").Any(token => BaseToken(token).Equals(componentCode, StringComparison.OrdinalIgnoreCase)))
        || document.Bindings.Any(binding => binding.ComponentId == componentId);

    public static void Validate(SaveLocationSalaryRulesRequest request, int clientId, string setupJson, IReadOnlyCollection<int> activeLocationIds)
    {
        if (clientId <= 0 || request is null || request.ExpectedRevision < 0 || request.Locations is null || request.Rules is null || request.Bindings is null
            || request.Locations.Count > 2000 || request.Rules.Count > 10000 || request.Bindings.Count > 5000
            || request.Locations.Any(l => l is null) || request.Rules.Any(r => r is null) || request.Bindings.Any(b => b is null))
            throw new InvalidOperationException("Review a bounded client location salary-rule configuration.");
        if (request.Locations.Select(l => l.WorkLocationId).Distinct().Count() != request.Locations.Count
            || request.Locations.Any(l => !activeLocationIds.Contains(l.WorkLocationId) || !ValidCategory(l.CityCategory)))
            throw new InvalidOperationException("Select each active work location belonging to this client once and enter a city category (maximum 60 characters).");
        if (request.Rules.Select(r => r.Id).Distinct(StringComparer.OrdinalIgnoreCase).Count() != request.Rules.Count
            || request.Rules.Any(r => !Regex.IsMatch(r.Id ?? "", @"\A[A-Za-z0-9_-]{1,80}\z")))
            throw new InvalidOperationException("Every location salary rule needs a unique identifier (maximum 80 letters, digits, hyphens or underscores).");

        using var setup = JsonDocument.Parse(setupJson);
        if (!setup.RootElement.TryGetProperty("salaryComponents", out var components) || components.ValueKind != JsonValueKind.Array
            || !setup.RootElement.TryGetProperty("salaryStructures", out var structures) || structures.ValueKind != JsonValueKind.Array)
            throw new InvalidOperationException("Load the saved salary component masters and templates first.");
        var masters = components.EnumerateArray().Where(Active).ToDictionary(c => Text(c, "id"), StringComparer.Ordinal);
        var templates = structures.EnumerateArray().Where(Active).Where(t => BelongsToClient(t, clientId)).ToDictionary(t => Text(t, "id"), StringComparer.Ordinal);
        var selectors = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var rule in request.Rules)
        {
            if (!masters.TryGetValue(rule.ComponentId ?? "", out var master) || string.IsNullOrWhiteSpace(Text(master, "code")))
                throw new InvalidOperationException("Every location rule must use an active saved salary component master.");
            if (IsReservedOperandToken(Text(master, "code")))
                throw new InvalidOperationException("LOCATION_<component>_RATE and LOCATION_<component>_VALUE are reserved for formula operands, not salary component master codes.");
            var hasLocation = rule.WorkLocationId.HasValue;
            var hasCategory = !string.IsNullOrWhiteSpace(rule.CityCategory);
            if (hasLocation == hasCategory || hasLocation && !activeLocationIds.Contains(rule.WorkLocationId!.Value)
                || hasCategory && !ValidCategory(rule.CityCategory!))
                throw new InvalidOperationException($"{Text(master, "name")}: select exactly one client work location or city category.");
            var selector = hasLocation ? "location:" + rule.WorkLocationId : "category:" + rule.CityCategory!.Trim();
            if (!selectors.Add(rule.ComponentId + ":" + selector)) throw new InvalidOperationException($"{Text(master, "name")}: duplicate rules for the same location/category are not allowed.");
            if (rule.CalculationType == "Formula")
            {
                if (rule.Formula is null || rule.Formula.Length > PayrollFormulaEvaluator.MaximumExpressionLength || rule.Value is not null || !string.IsNullOrWhiteSpace(rule.BaseComponentCode))
                    throw new InvalidOperationException($"{Text(master, "name")}: enter one formula or value (maximum 4096 characters). Blank inherits the Main template.");
                if (!string.IsNullOrWhiteSpace(rule.Formula))
                {
                    PayrollFormulaEvaluator.Validate(rule.Formula);
                    var codes = masters.Values.Select(component => Text(component, "code")).ToHashSet(StringComparer.OrdinalIgnoreCase);
                    foreach (var token in FormulaReferences(rule.Formula))
                    {
                        if (BaseToken(token).Equals(Text(master, "code"), StringComparison.OrdinalIgnoreCase))
                            throw new InvalidOperationException($"{Text(master, "name")}: circular salary formula dependency. A component cannot calculate from itself.");
                        if (IsReservedOperandToken(token) || !PayrollValueCatalogue.Names.Contains(token) && !codes.Contains(BaseToken(token)))
                            throw new InvalidOperationException($"{Text(master, "name")}: {token} is not an active salary component or supported payroll value. Use the same component codes and formula syntax as Main.");
                    }
                }
                continue;
            }
            if (rule.CalculationType is not ("MonthlyAmount" or "DailyRate" or "Percent") || rule.Value is null || rule.Value < 0
                || rule.Value > (rule.CalculationType == "Percent" ? 1000m : 1_000_000_000m) || decimal.Round(rule.Value.Value, 4) != rule.Value)
                throw new InvalidOperationException($"{Text(master, "name")}: enter an explicit non-negative amount/rate with up to four decimal places; zero is valid. Percentages cannot exceed 1000.");
            if (!string.IsNullOrWhiteSpace(rule.BaseComponentCode) && (rule.CalculationType != "Percent"
                || !masters.Values.Any(c => Text(c, "code").Equals(rule.BaseComponentCode, StringComparison.OrdinalIgnoreCase))))
                throw new InvalidOperationException($"{Text(master, "name")}: select an active base component for percentage guidance only. The Main template formula controls the calculation.");
        }
        var mixed = request.Rules.Where(rule => rule.Active && rule.CalculationType != "Formula").GroupBy(rule => rule.ComponentId, StringComparer.Ordinal)
            .FirstOrDefault(group => group.Select(rule => rule.CalculationType).Distinct(StringComparer.Ordinal).Count() > 1);
        if (mixed is not null)
            throw new InvalidOperationException($"{Text(masters[mixed.Key], "name")}: use one input type across its active location/category rules. Monthly amounts, daily rates and percentages have different units; the Main formula must keep one explicit meaning.");
        var bindingKeys = new HashSet<string>(StringComparer.Ordinal);
        foreach (var binding in request.Bindings)
        {
            if (!bindingKeys.Add(binding.TemplateId + ":" + binding.ComponentId) || !masters.ContainsKey(binding.ComponentId ?? "")
                || !templates.TryGetValue(binding.TemplateId ?? "", out var template) || !template.TryGetProperty("lines", out var lines)
                || lines.ValueKind != JsonValueKind.Array || !lines.EnumerateArray().Any(l => Text(l, "componentId") == binding.ComponentId))
                throw new InvalidOperationException("Map each component once, to a saved active template belonging to this client and containing that component.");
            if (binding.Source is not ("Template" or "LocationRule") || binding.Scope is not ("PerLocation" or "Monthly"))
                throw new InvalidOperationException("A retained legacy location mapping is invalid. Reload its configuration before saving; enter complete formulas/values in the location rules grid for new rules.");
            foreach (var rule in request.Rules.Where(r => r.Active && r.ComponentId == binding.ComponentId && !string.IsNullOrWhiteSpace(r.BaseComponentCode)))
            {
                if (!lines.EnumerateArray().Any(l => masters.TryGetValue(Text(l, "componentId"), out var m)
                    && Text(m, "code").Equals(rule.BaseComponentCode, StringComparison.OrdinalIgnoreCase)))
                    throw new InvalidOperationException("The percentage guidance base must also be present in the mapped salary template.");
            }
        }
    }

    private static bool ValidCategory(string value) => !string.IsNullOrWhiteSpace(value) && value.Length <= 60 && value == value.Trim() && !value.Any(char.IsControl);
    private static bool Active(JsonElement value) => !value.TryGetProperty("active", out var active) || active.ValueKind != JsonValueKind.False;
    private static string Text(JsonElement value, string key) => value.TryGetProperty(key, out var item) ? item.ToString() : "";
    private static bool BelongsToClient(JsonElement template, int clientId) => Text(template, "clientId").Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
        .Any(value => value.Split(':')[0] == clientId.ToString(System.Globalization.CultureInfo.InvariantCulture));
}
