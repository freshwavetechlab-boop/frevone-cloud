using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

// Pure classification only. A preview cannot establish absence from a partial
// file, resolve an identity conflict, generate a code or authorize a resignation.
internal static class EmployeeRosterReconciliation
{
    internal sealed record Result(List<EmployeeRosterReconciliationRow> Rows,
        List<EmployeeRosterMissingEmployee> MissingEmployees, EmployeeRosterReconciliationCounts Counts, bool CanResign);

    internal static Result Build(IReadOnlyList<EmployeeImportPreflightRow> rows, IReadOnlyList<Employee> existing,
        IReadOnlySet<int> activeAsOf, bool completeRoster)
    {
        ArgumentNullException.ThrowIfNull(rows);
        ArgumentNullException.ThrowIfNull(existing);
        ArgumentNullException.ThrowIfNull(activeAsOf);
        if (existing.Any(employee => employee.Id <= 0) || existing.Select(employee => employee.Id).Distinct().Count() != existing.Count)
            throw new InvalidOperationException("The current employee roster has invalid or repeated identities. Refresh the client roster.");

        var byId = existing.ToDictionary(employee => employee.Id);
        var repeatedTargets = rows.Where(row => row.MatchedEmployeeId.HasValue)
            .GroupBy(row => row.MatchedEmployeeId!.Value).Where(group => group.Count() > 1).Select(group => group.Key).ToHashSet();
        var repeatedCodes = rows.Where(row => !string.IsNullOrWhiteSpace(row.ProposedEmployeeCode))
            .GroupBy(row => row.ProposedEmployeeCode.Trim(), StringComparer.OrdinalIgnoreCase)
            .Where(group => group.Count() > 1).Select(group => group.Key).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var protectedIds = new HashSet<int>();
        var result = new List<EmployeeRosterReconciliationRow>(rows.Count);
        var unresolvedCode = false;
        foreach (var row in rows)
        {
            if (row.MatchedEmployeeId is int matchedId && byId.ContainsKey(matchedId)) protectedIds.Add(matchedId);
            foreach (var candidate in row.CandidateEmployees ?? [])
                if (byId.ContainsKey(candidate.EmployeeId)) protectedIds.Add(candidate.EmployeeId);
            foreach (var hint in row.CodeSuggestions ?? [])
                if (byId.ContainsKey(hint.EmployeeId)) protectedIds.Add(hint.EmployeeId);
            foreach (var evidence in row.IdentityEvidence ?? [])
                foreach (var candidate in evidence.Candidates)
                    if (byId.ContainsKey(candidate.EmployeeId)) protectedIds.Add(candidate.EmployeeId);

            var matched = row.MatchedEmployeeId is int id ? byId.GetValueOrDefault(id) : null;
            var candidateIds = (row.CandidateEmployees ?? []).Select(candidate => candidate.EmployeeId)
                .Concat((row.IdentityEvidence ?? []).SelectMany(evidence => evidence.Candidates.Select(candidate => candidate.EmployeeId))).Distinct().ToArray();
            var unmatchedHints = row.MatchedEmployeeId is null && (row.CodeSuggestions?.Count > 0 || candidateIds.Length > 0)
                || (row.CodeSuggestions ?? []).Any(hint => hint.EmployeeId != row.MatchedEmployeeId);
            var needsCode = row.CanGenerateEmployeeCode && row.MatchedEmployeeId is null && !unmatchedHints
                && string.IsNullOrWhiteSpace(row.ProposedEmployeeCode) && row.BlockingReasons.Count == 1
                && row.BlockingReasons[0].StartsWith("Employee Code is required for a new employee.", StringComparison.Ordinal);
            var isMatch = row.MatchStatus is "MatchedByEmployeeId" or "MatchedByEmployeeCode" or "MatchedByIdentifiers";
            var conflict = row.CanResolveConflict || row.DuplicateGroup is not null || unmatchedHints
                || repeatedCodes.Contains(row.ProposedEmployeeCode.Trim())
                || row.MatchedEmployeeId.HasValue && (matched is null || !isMatch || repeatedTargets.Contains(row.MatchedEmployeeId.Value))
                || candidateIds.Any(candidate => !row.MatchedEmployeeId.HasValue || candidate != row.MatchedEmployeeId.Value)
                || row.BlockingReasons.Count > 0 && !needsCode
                || !row.MatchedEmployeeId.HasValue && string.IsNullOrWhiteSpace(row.ProposedEmployeeCode) && !needsCode
                || !row.MatchedEmployeeId.HasValue && row.MatchStatus != "New" && !needsCode;
            var reasons = row.BlockingReasons.Concat(row.MatchReasons).Where(reason => !string.IsNullOrWhiteSpace(reason))
                .Distinct(StringComparer.Ordinal).ToList();
            string classification;
            if (conflict)
            {
                classification = "Conflict";
                if (repeatedTargets.Contains(row.MatchedEmployeeId ?? 0)) reasons.Add("More than one uploaded row targets this employee. Resolve the duplicate rows before treating the list as complete.");
                if (repeatedCodes.Contains(row.ProposedEmployeeCode.Trim())) reasons.Add("The employee code is repeated in this upload. Review which source row to retain before treating the list as complete.");
                if (unmatchedHints) reasons.Add("Possible existing employee matches require identity review. Name hints cannot establish a new employee or an absence.");
                if (matched is null && row.MatchedEmployeeId.HasValue) reasons.Add("The matched employee is no longer in the current client roster. Preview the list again.");
            }
            else if (matched is not null && !matched.IsActive)
            {
                classification = "Returning";
                reasons.Add("This employee is inactive. Review the dated rehire action; this is not a new employee.");
            }
            else if (matched is not null && !activeAsOf.Contains(matched.Id))
            {
                classification = "Conflict";
                reasons.Add("This employee is outside the active employment scope on the reviewed date. Review joining, exit or rehire dates.");
            }
            else if (matched is not null) classification = "Existing";
            else
            {
                classification = "New";
                unresolvedCode |= needsCode || string.IsNullOrWhiteSpace(row.ProposedEmployeeCode);
            }
            result.Add(new(row.Sheet, row.RowNumber, classification, matched?.Id,
                matched?.EmployeeCode ?? row.MatchedEmployeeCode ?? row.ProposedEmployeeCode,
                matched is not null ? $"{matched.FirstName} {matched.LastName}".Trim() : row.MatchedEmployeeName ?? "", reasons));
        }

        var missing = completeRoster ? existing.Where(employee => employee.IsActive && activeAsOf.Contains(employee.Id) && !protectedIds.Contains(employee.Id))
            .OrderBy(employee => employee.EmployeeCode, StringComparer.OrdinalIgnoreCase).ThenBy(employee => employee.Id)
            .Select(employee => new EmployeeRosterMissingEmployee(employee.Id, employee.EmployeeCode, $"{employee.FirstName} {employee.LastName}".Trim())).ToList() : [];
        var counts = new EmployeeRosterReconciliationCounts(result.Count(row => row.Classification == "Existing"),
            result.Count(row => row.Classification == "New"), result.Count(row => row.Classification == "Returning"),
            result.Count(row => row.Classification == "Conflict"), missing.Count);
        return new(result, missing, counts, completeRoster && rows.Count > 0 && missing.Count > 0
            && counts.Conflicts == 0 && counts.Returning == 0 && !unresolvedCode);
    }
}
