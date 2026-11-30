namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    private static void ReviewDuplicateImportRows(List<EmployeeImportPreflightRow> reviews,
        Dictionary<string, List<int>> identifiers, List<List<string>> sourceRows, Dictionary<string, int> headers, bool allowChoice)
    {
        var repeated = identifiers.Where(item => item.Value.Distinct().Count() > 1).ToArray();
        var neighbours = new Dictionary<int, HashSet<int>>();
        foreach (var item in repeated)
        {
            var indexes = item.Value.Distinct().ToArray();
            foreach (var index in indexes)
            {
                if (!neighbours.TryGetValue(index, out var linked)) neighbours[index] = linked = [];
                linked.Add(indexes[0]);
                if (!neighbours.TryGetValue(indexes[0], out var first)) neighbours[indexes[0]] = first = [];
                first.Add(index);
            }
        }

        var visited = new HashSet<int>();
        var selectable = new HashSet<int>();
        foreach (var start in neighbours.Keys)
        {
            if (!visited.Add(start)) continue;
            var component = new List<int>();
            var remaining = new Stack<int>(); remaining.Push(start);
            while (remaining.TryPop(out var current))
            {
                component.Add(current);
                foreach (var next in neighbours[current]) if (visited.Add(next)) remaining.Push(next);
            }
            var first = reviews[component[0]];
            if (!allowChoice || first.MatchedEmployeeId is not > 0 || component.Any(index =>
                    reviews[index].MatchedEmployeeId != first.MatchedEmployeeId
                    || reviews[index].BlockingReasons.Count > 0 || reviews[index].CanResolveConflict
                    || reviews[index].MatchStatus is not ("MatchedByEmployeeId" or "MatchedByEmployeeCode" or "MatchedByIdentifiers")))
                continue;

            var groupRows = component.Select(index => reviews[index]).OrderBy(row => row.RowNumber).Select(row => {
                var source = sourceRows[row.RowNumber - 1];
                var uploadedName = $"{Cell(source, headers, "First Name")} {Cell(source, headers, "Last Name")}".Trim();
                return new EmployeeImportDuplicateRow(row.RowNumber, row.Sheet,
                    string.IsNullOrWhiteSpace(Cell(source, headers, "Employee Code")) ? row.MatchedEmployeeCode ?? "" : Cell(source, headers, "Employee Code"),
                    uploadedName.Length > 0 ? uploadedName : row.MatchedEmployeeName ?? "");
            }).ToArray();
            var group = new EmployeeImportDuplicateGroup($"employee:{first.MatchedEmployeeId}", first.MatchedEmployeeId.Value,
                first.MatchedEmployeeCode ?? first.ProposedEmployeeCode, first.MatchedEmployeeName ?? "", groupRows);
            var message = $"Duplicate upload for {group.EmployeeName} ({group.EmployeeCode}) in rows {string.Join(", ", groupRows.Select(row => row.RowNumber))}. Choose one row to keep and skip the others, or skip all.";
            foreach (var index in component)
            {
                selectable.Add(index);
                reviews[index] = reviews[index] with { MatchStatus = "DuplicateWorkbookRows", DuplicateGroup = group,
                    MatchReasons = reviews[index].MatchReasons.Append(message).ToList(), CanGenerateEmployeeCode = false };
            }
        }

        // A repeated value shared by different or unresolved people remains an
        // identity conflict; selecting a duplicate row cannot resolve it.
        foreach (var duplicate in repeated)
        {
            var label = duplicate.Key[..duplicate.Key.IndexOf(':')];
            foreach (var index in duplicate.Value.Distinct().Where(index => !selectable.Contains(index)))
            {
                var row = reviews[index];
                var otherRows = duplicate.Value.Distinct().Where(other => other != index).Select(other => reviews[other].RowNumber).Order();
                reviews[index] = row with { MatchStatus = "Blocked", BlockingReasons = row.BlockingReasons
                    .Append($"{label} is also supplied on workbook row(s) {string.Join(", ", otherRows)}. One person must not be inserted or updated twice.")
                    .Distinct(StringComparer.OrdinalIgnoreCase).ToList(), CanResolveConflict = false, CanGenerateEmployeeCode = false };
            }
        }
    }

    // Configured fields and salary rules are reviewed after identity grouping.
    // Any additional blocker keeps the whole group out of the keep-row shortcut.
    internal static void FinalizeImportDuplicateGroups(List<EmployeeImportPreflightRow> reviews)
    {
        var invalid = reviews.Where(row => row.DuplicateGroup is not null).GroupBy(row => row.DuplicateGroup!.Key)
            .Where(group => group.Any(row => row.BlockingReasons.Count > 0 || row.MatchStatus != "DuplicateWorkbookRows"
                || row.MatchedEmployeeId != row.DuplicateGroup!.EmployeeId)).Select(group => group.Key).ToHashSet();
        for (var index = 0; index < reviews.Count; index++)
        {
            var row = reviews[index];
            if (row.DuplicateGroup is not { } duplicate || !invalid.Contains(duplicate.Key)) continue;
            var reason = $"Duplicate upload for {duplicate.EmployeeName} ({duplicate.EmployeeCode}) in rows {string.Join(", ", duplicate.Rows.Select(item => item.RowNumber))}. Correct the additional row validation errors before choosing a retained row.";
            reviews[index] = row with { MatchStatus = "Blocked", DuplicateGroup = null, CanResolveConflict = false,
                CanGenerateEmployeeCode = false, BlockingReasons = row.BlockingReasons.Append(reason).Distinct().ToList() };
        }
    }

    private static List<string> ValidateDuplicateImportChoices(IReadOnlyList<EmployeeImportPreflightRow> rows,
        IReadOnlyDictionary<string, EmployeeImportDecision> decisions)
    {
        var errors = new List<string>();
        foreach (var members in rows.Where(row => row.DuplicateGroup is not null).GroupBy(row => row.DuplicateGroup!.Key))
        {
            var duplicate = members.First().DuplicateGroup!;
            var prefix = $"Duplicate upload for {duplicate.EmployeeName} ({duplicate.EmployeeCode}), rows {string.Join(", ", duplicate.Rows.Select(row => row.RowNumber))}";
            var updates = new List<int>();
            foreach (var row in members)
            {
                decisions.TryGetValue($"{Norm(row.Sheet)}:{row.RowNumber}", out var decision);
                var action = decision?.Action?.Trim().ToLowerInvariant();
                if (action == "skip") continue;
                if (action != "update") { errors.Add($"{prefix}: explicitly choose one row to update and skip the others, or skip all."); continue; }
                if (row.BlockingReasons.Count > 0 || row.MatchedEmployeeId != duplicate.EmployeeId
                    || decision?.EmployeeId is int target && target != duplicate.EmployeeId)
                    errors.Add($"{prefix}: row {row.RowNumber} no longer has the reviewed employee target.");
                updates.Add(row.RowNumber);
            }
            if (updates.Count > 1) errors.Add($"{prefix}: rows {string.Join(", ", updates)} were both retained. Keep only one row.");
        }
        return errors.Distinct().ToList();
    }
}
