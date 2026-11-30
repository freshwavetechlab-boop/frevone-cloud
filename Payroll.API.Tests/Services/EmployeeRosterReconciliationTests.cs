using System.Data;
using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class EmployeeRosterReconciliationTests
{
    private static Employee Master(int id, bool active = true) => new() { Id = id, ClientId = 7,
        EmployeeCode = $"SYN{id:000000}", FirstName = "Synthetic", LastName = $"Person {id}", IsActive = active };
    private static EmployeeImportPreflightRow Match(int id, int row = 2, string status = "MatchedByEmployeeCode") =>
        new(row, "Employees", $"SYN{id:000000}", status, id, $"SYN{id:000000}", $"Synthetic Person {id}", ["Exact Employee Code"], [], []);
    private static EmployeeImportPreflightRow New(int row = 2, string code = "NEW001") =>
        new(row, "Employees", code, "New", null, null, null, [], [], []);
    private static EmployeeImportCandidate Candidate(int id) => new(id, $"SYN{id:000000}", $"Synthetic Person {id}", ["Exact Mobile"], []);
    private static HashSet<int> Active(IEnumerable<Employee> employees) => employees.Where(employee => employee.IsActive).Select(employee => employee.Id).ToHashSet();

    [Fact]
    public void Full_snapshot_separates_495_existing_three_new_and_five_missing_without_mutating_inputs()
    {
        var employees = Enumerable.Range(1, 500).Select(id => Master(id)).ToList();
        var rows = Enumerable.Range(1, 495).Select(id => Match(id, id + 1))
            .Concat(Enumerable.Range(1, 3).Select(index => New(index + 496, $"NEW{index:000}"))).ToList();
        var before = JsonSerializer.Serialize(new { employees, rows });
        var result = EmployeeRosterReconciliation.Build(rows, employees, Active(employees), true);
        Assert.Equal(new EmployeeRosterReconciliationCounts(495, 3, 0, 0, 5), result.Counts);
        Assert.Equal(Enumerable.Range(496, 5), result.MissingEmployees.Select(employee => employee.Id));
        Assert.True(result.CanResign);
        Assert.Equal(498, result.Rows.Count);
        Assert.Equal(before, JsonSerializer.Serialize(new { employees, rows }));
    }

    [Fact]
    public void Partial_lists_never_supply_a_missing_cohort_or_resignation_authority()
    {
        var employees = Enumerable.Range(1, 5).Select(id => Master(id)).ToList();
        var result = EmployeeRosterReconciliation.Build([Match(1)], employees, Active(employees), false);
        Assert.Empty(result.MissingEmployees); Assert.Equal(0, result.Counts.Missing); Assert.False(result.CanResign);
        Assert.Equal("Existing", Assert.Single(result.Rows).Classification);
    }

    [Fact]
    public void Inactive_exact_match_requires_rehire_and_future_active_master_is_not_current_existing()
    {
        var employees = new[] { Master(1, false), Master(2), Master(3) };
        var result = EmployeeRosterReconciliation.Build([Match(1), Match(2, 3)], employees, new HashSet<int> { 3 }, true);
        Assert.Equal(new[] { "Returning", "Conflict" }, result.Rows.Select(row => row.Classification));
        Assert.Equal(new[] { 3 }, result.MissingEmployees.Select(employee => employee.Id));
        Assert.False(result.CanResign);
        Assert.Contains("rehire", result.Rows[0].Reasons.Last());
    }

    [Fact]
    public void Identity_conflict_protects_all_candidates_from_false_missing_and_disables_resignation()
    {
        var employees = Enumerable.Range(1, 4).Select(id => Master(id)).ToList();
        var row = New() with { MatchStatus = "IdentityConflict", CanResolveConflict = true,
            BlockingReasons = ["Identifiers point to different employees; review masked evidence."], CandidateEmployees = [Candidate(1), Candidate(2)] };
        var result = EmployeeRosterReconciliation.Build([row], employees, Active(employees), true);
        Assert.Equal("Conflict", Assert.Single(result.Rows).Classification);
        Assert.Equal(new[] { 3, 4 }, result.MissingEmployees.Select(employee => employee.Id));
        Assert.False(result.CanResign);
    }

    [Fact]
    public void Name_only_code_hints_cannot_create_a_new_identity_or_mark_suggested_employee_missing()
    {
        var employees = new[] { Master(1), Master(2) };
        var row = New(code: "") with { MatchStatus = "Blocked", CanGenerateEmployeeCode = true,
            BlockingReasons = ["Employee Code is required for a new employee. Generate or map a code before confirmation."],
            CodeSuggestions = [new(1, employees[0].EmployeeCode, "Synthetic Person 1", "***001", "***123", ["Same normalized name · verify details"])] };
        var result = EmployeeRosterReconciliation.Build([row], employees, Active(employees), true);
        Assert.Equal("Conflict", Assert.Single(result.Rows).Classification);
        Assert.Equal(2, Assert.Single(result.MissingEmployees).Id); Assert.False(result.CanResign);
        var json = JsonSerializer.Serialize(result);
        Assert.DoesNotContain("***001", json); Assert.DoesNotContain("***123", json);
    }

    [Fact]
    public void Only_verified_missing_code_blocker_is_new_and_cannot_authorize_missing_resign_until_resolved()
    {
        var employees = new[] { Master(1) };
        var row = New(code: "") with { MatchStatus = "Blocked", CanGenerateEmployeeCode = true,
            BlockingReasons = ["Employee Code is required for a new employee. Generate or map a code before confirmation."] };
        var pending = EmployeeRosterReconciliation.Build([row], employees, Active(employees), true);
        Assert.Equal("New", Assert.Single(pending.Rows).Classification); Assert.False(pending.CanResign);
        var resolved = EmployeeRosterReconciliation.Build([New(code: "NEW002")], employees, Active(employees), true);
        Assert.Equal("New", Assert.Single(resolved.Rows).Classification); Assert.True(resolved.CanResign);
        var otherError = row with { BlockingReasons = ["Review invalid salary data."] };
        Assert.Equal("Conflict", Assert.Single(EmployeeRosterReconciliation.Build([otherError], employees, Active(employees), true).Rows).Classification);
    }

    [Fact]
    public void Repeated_employee_targets_are_conflicts_even_without_a_preflight_duplicate_group()
    {
        var employees = new[] { Master(1), Master(2) };
        var result = EmployeeRosterReconciliation.Build([Match(1), Match(1, 3, "MatchedByIdentifiers")], employees, Active(employees), true);
        Assert.All(result.Rows, row => Assert.Equal("Conflict", row.Classification));
        Assert.Equal(2, result.Counts.Conflicts); Assert.Equal(2, Assert.Single(result.MissingEmployees).Id); Assert.False(result.CanResign);
        var repeatedNew = EmployeeRosterReconciliation.Build([New(2, "NEW001"), New(3, " new001 ")], employees, Active(employees), true);
        Assert.All(repeatedNew.Rows, row => Assert.Equal("Conflict", row.Classification)); Assert.False(repeatedNew.CanResign);
    }

    [Fact]
    public void Invalid_or_stale_matched_ids_and_unknown_statuses_never_become_new_or_existing()
    {
        var employees = new[] { Master(1) };
        foreach (var row in new[] { Match(999), Match(1, status: "ProbableDuplicate"), New() with { MatchStatus = "Unknown" }, New(code: "") })
        {
            var result = EmployeeRosterReconciliation.Build([row], employees, Active(employees), true);
            Assert.Equal("Conflict", Assert.Single(result.Rows).Classification); Assert.False(result.CanResign);
        }
    }

    [Fact]
    public void Evidence_only_candidates_are_protected_and_proofs_are_not_exposed_in_result()
    {
        var employees = new[] { Master(1), Master(2) };
        var row = New() with { MatchStatus = "Blocked", BlockingReasons = ["Review identity evidence."],
            IdentityEvidence = [new("mobile", "Mobile", "masked-source", true, [new(1, employees[0].EmployeeCode, "Synthetic Person 1", "masked-current")])] };
        var result = EmployeeRosterReconciliation.Build([row], employees, Active(employees), true);
        Assert.Equal(2, Assert.Single(result.MissingEmployees).Id); Assert.False(result.CanResign);
        Assert.DoesNotContain("masked-source", JsonSerializer.Serialize(result)); Assert.DoesNotContain("masked-current", JsonSerializer.Serialize(result));
        var contradictory = Match(1) with { IdentityEvidence = [new("mobile", "Mobile", "masked-source", true,
            [new(2, employees[1].EmployeeCode, "Synthetic Person 2", "masked-current")])] };
        var defended = EmployeeRosterReconciliation.Build([contradictory], employees, Active(employees), true);
        Assert.Equal("Conflict", Assert.Single(defended.Rows).Classification); Assert.False(defended.CanResign);
    }

    [Fact]
    public void Empty_full_snapshot_and_no_missing_cohort_cannot_offer_resignation()
    {
        var employees = new[] { Master(1) };
        Assert.False(EmployeeRosterReconciliation.Build([], employees, Active(employees), true).CanResign);
        var complete = EmployeeRosterReconciliation.Build([Match(1)], employees, Active(employees), true);
        Assert.Empty(complete.MissingEmployees); Assert.False(complete.CanResign);
    }

    [Fact]
    public void Missing_excludes_inactive_and_not_yet_eligible_employees_and_is_deterministically_ordered()
    {
        var employees = new[] { Master(4), Master(1, false), Master(3), Master(2) };
        var result = EmployeeRosterReconciliation.Build([New()], employees, new HashSet<int> { 1, 3, 4 }, true);
        Assert.Equal(new[] { 3, 4 }, result.MissingEmployees.Select(employee => employee.Id));
    }

    [Fact]
    public void Five_thousand_roster_rows_remain_bounded_and_preserve_stable_identity_with_small_missing_tail()
    {
        var employees = Enumerable.Range(1, 5000).Select(id => Master(id)).Reverse().ToArray();
        var rows = Enumerable.Range(1, 4995).Select(id => Match(id, id + 1)).ToArray();
        var result = EmployeeRosterReconciliation.Build(rows, employees, Active(employees), true);
        Assert.Equal(new EmployeeRosterReconciliationCounts(4995, 0, 0, 0, 5), result.Counts);
        Assert.Equal(Enumerable.Range(4996, 5), result.MissingEmployees.Select(employee => employee.Id));
        Assert.True(result.CanResign); Assert.Equal(4995, result.Rows.Count);
    }

    private static EmployeeImportWorkbook Workbook(params string[] codes) => new(new() { ["Employees"] =
        [new() { "Employee Code", "First Name" }, ..codes.Select((code, index) => new List<string> { code, $"Synthetic {index + 1}" })] });
    private static EmployeeImportPreflightRow NeedsCode(int row) => New(row, "") with { MatchStatus = "Blocked", CanGenerateEmployeeCode = true,
        BlockingReasons = ["Employee Code is required for a new employee. Generate or map a code before confirmation."] };

    [Fact]
    public void Code_generation_reserves_active_inactive_and_supplied_codes_without_mutating_workbook_or_employees()
    {
        var employees = new[] { Master(1), Master(2, false) };
        employees[0].EmployeeCode = "SYN0007"; employees[1].EmployeeCode = "syn0009";
        var workbook = Workbook("", "SYN0011", "");
        var rows = new[] { NeedsCode(2), New(3, "SYN0011"), NeedsCode(4) };
        var before = JsonSerializer.Serialize(new { workbook, employees, rows });
        var resolutions = EmployeeRepository.ResolveRosterCodes(workbook, rows, employees, "SYN");
        Assert.Equal(new[] { "SYN0012", "SYN0013" }, resolutions.Select(resolution => resolution.EmployeeCode));
        Assert.All(resolutions, resolution => Assert.Equal("Generated", resolution.Kind));
        Assert.Equal(before, JsonSerializer.Serialize(new { workbook, employees, rows }));
    }

    [Fact]
    public void Code_recovery_uses_a_single_verified_existing_identity_and_preserves_supplied_codes()
    {
        var employees = new[] { Master(1) };
        var workbook = Workbook("", "CLIENT-PROVIDED");
        var rows = new[] { Match(1), Match(1, 3) with { ProposedEmployeeCode = "CLIENT-PROVIDED" } };
        // Repeated targets are not an automatic code repair.
        Assert.Empty(EmployeeRepository.ResolveRosterCodes(workbook, rows, employees, "SYN"));
        var recovered = Assert.Single(EmployeeRepository.ResolveRosterCodes(workbook, [Match(1)], employees, "SYN"));
        Assert.Equal("Recovered", recovered.Kind); Assert.Equal(employees[0].EmployeeCode, recovered.EmployeeCode);
    }

    [Fact]
    public void Name_hints_candidate_conflicts_or_blocked_matches_never_receive_an_automatic_code()
    {
        var employees = new[] { Master(1) };
        var workbook = Workbook("", "", "");
        var rows = new[] {
            NeedsCode(2) with { CodeSuggestions = [new(1, employees[0].EmployeeCode, "Synthetic", "***", "***", ["Same normalized name"])] },
            NeedsCode(3) with { CandidateEmployees = [Candidate(1)] },
            Match(1, 4) with { BlockingReasons = ["Identity review required."] }
        };
        Assert.Empty(EmployeeRepository.ResolveRosterCodes(workbook, rows, employees, "SYN"));
    }

    [Fact]
    public void Code_prefix_inference_requires_a_unique_majority_and_big_sequences_keep_every_digit()
    {
        var employees = new[] { Master(1), Master(2), Master(3) };
        employees[0].EmployeeCode = "SYN0001"; employees[1].EmployeeCode = "SYN0002"; employees[2].EmployeeCode = "OTHER0010";
        Assert.Equal("SYN0003", Assert.Single(EmployeeRepository.ResolveRosterCodes(Workbook(""), [NeedsCode(2)], employees, null)).EmployeeCode);
        Assert.Empty(EmployeeRepository.ResolveRosterCodes(Workbook(""), [NeedsCode(2)], [employees[0], employees[2]], null));
        employees[0].EmployeeCode = "BIG9007199254740993";
        Assert.Equal("BIG9007199254740994", Assert.Single(EmployeeRepository.ResolveRosterCodes(Workbook(""), [NeedsCode(2)], [employees[0]], "BIG")).EmployeeCode);
    }

    [Theory]
    [InlineData("invalid prefix")]
    [InlineData("invalid\nprefix")]
    [InlineData("ABCDEFGHIJKLMNOPQRSTUVWXYZABCDEFGHIJKLMNO")]
    public void Invalid_prefix_is_rejected_before_codes_can_be_proposed(string prefix) =>
        Assert.Throws<InvalidOperationException>(() => EmployeeRepository.ResolveRosterCodes(Workbook(""), [NeedsCode(2)], [], prefix));

    [Fact]
    public void Roster_hash_is_order_stable_and_changes_on_identity_or_lifecycle_not_salary_outputs()
    {
        var employees = new[] { Master(1), Master(2) };
        var lifecycle = new[] { "1:10:Rehire:2026-01-01:Active", "2:12:Resign:2026-12-01:Active" };
        var before = JsonSerializer.Serialize(employees);
        var original = EmployeeRepository.RosterIdentityHash(employees, lifecycle, "2026-11-01");
        Assert.Equal(original, EmployeeRepository.RosterIdentityHash(employees.Reverse(), lifecycle.Reverse(), "2026-11-01"));
        Assert.Equal(before, JsonSerializer.Serialize(employees));
        Assert.NotEqual(original, EmployeeRepository.RosterIdentityHash(employees, lifecycle, "2026-11-02"));
        Assert.NotEqual(original, EmployeeRepository.RosterIdentityHash(employees, [..lifecycle, "1:13:Resign:2026-11-02:Active"], "2026-11-01"));
        foreach (var mutate in new Action<Employee>[] { employee => employee.EmployeeCode += "A", employee => employee.IsActive = false,
            employee => employee.DateOfJoining = "2026-12-01", employee => employee.PersonalDetails.Mobile = "9000000001",
            employee => employee.PaymentDetails.BankAccountNo = "00000123", employee => employee.WorkEmail = "synthetic@example.invalid" })
        {
            var changed = JsonSerializer.Deserialize<Employee[]>(before)!;
            mutate(changed[0]);
            Assert.NotEqual(original, EmployeeRepository.RosterIdentityHash(changed, lifecycle, "2026-11-01"));
        }
        employees[0].AnnualCtc = 123; employees[0].SalaryComponents["SYNTHETIC"] = 0;
        Assert.Equal(original, EmployeeRepository.RosterIdentityHash(employees, lifecycle, "2026-11-01"));
    }

    [Fact]
    public void Absence_proof_requires_same_actor_client_unexpired_lifetime_and_subset_without_duplicates()
    {
        var allowed = new HashSet<int> { 1, 2 };
        var expires = DateTime.UtcNow.AddMinutes(5);
        EmployeeRepository.RequireRosterProof(7, 9, expires, allowed, 7, 9, [2]);
        Assert.Throws<UnauthorizedAccessException>(() => EmployeeRepository.RequireRosterProof(7, 9, expires, allowed, 8, 9, [1]));
        Assert.Throws<UnauthorizedAccessException>(() => EmployeeRepository.RequireRosterProof(7, 9, expires, allowed, 7, 10, [1]));
        Assert.Throws<DBConcurrencyException>(() => EmployeeRepository.RequireRosterProof(7, 9, DateTime.UtcNow.AddSeconds(-1), allowed, 7, 9, [1]));
        foreach (var selection in new List<int>?[] { null, [], [1, 1], [3], Enumerable.Range(1, 1001).ToList() })
            Assert.Throws<InvalidOperationException>(() => EmployeeRepository.RequireRosterProof(7, 9, expires, allowed, 7, 9, selection));
    }

    [Fact]
    public void Client_roster_permission_requires_active_authenticated_employee_manager_and_authorized_client()
    {
        AuthUser Allowed() => new() { Id = 9, IsActive = true, Permissions = ["employees.manage"], ClientAccessMode = "Selected", AssignedClientIds = [7] };
        Assert.True(EmployeeRepository.CanManageClientRoster(Allowed(), 7));
        Assert.False(EmployeeRepository.CanManageClientRoster(Allowed(), 8)); Assert.False(EmployeeRepository.CanManageClientRoster(Allowed(), 0));
        foreach (var mutate in new Action<AuthUser>[] { actor => actor.Id = 0, actor => actor.IsActive = false,
            actor => actor.MustChangePassword = true, actor => actor.Permissions.Clear(), actor => actor.AssignedClientIds.Clear() })
        {
            var actor = Allowed(); mutate(actor); Assert.False(EmployeeRepository.CanManageClientRoster(actor, 7));
        }
        var legacy = Allowed(); legacy.ClientAccessMode = "Legacy"; legacy.ClientId = 7;
        Assert.True(EmployeeRepository.CanManageClientRoster(legacy, 7)); Assert.False(EmployeeRepository.CanManageClientRoster(legacy, 8));
    }

    [Fact]
    public void Actual_preflight_identity_conflicts_and_name_hints_stay_protected_in_roster_classification()
    {
        var employees = new[] { Master(1), Master(2), Master(3) };
        employees[0].PersonalDetails.Mobile = "9000000001";
        employees[1].PaymentDetails.BankAccountNo = "0000000000001234";
        var source = Master(0); source.EmployeeCode = "";
        source.FirstName = "Synthetic"; source.LastName = "Person 3";
        var hinted = EmployeeRepository.BuildImportIdentityPreflightRows(EmployeeRepository.RecruitmentIdentityWorkbook([source]), "upsert", employees);
        var hintedResult = EmployeeRosterReconciliation.Build(hinted, employees, Active(employees), true);
        Assert.Equal("Conflict", Assert.Single(hintedResult.Rows).Classification);
        Assert.DoesNotContain(hintedResult.MissingEmployees, employee => employee.Id == 3);
        Assert.False(hintedResult.CanResign);

        source.FirstName = "New synthetic"; source.LastName = "Person";
        source.PersonalDetails.Mobile = "9000000001"; source.PaymentDetails.BankAccountNo = "0000000000001234";
        var conflict = EmployeeRepository.BuildImportIdentityPreflightRows(EmployeeRepository.RecruitmentIdentityWorkbook([source]), "upsert", employees);
        var conflictResult = EmployeeRosterReconciliation.Build(conflict, employees, Active(employees), true);
        Assert.Equal("Conflict", Assert.Single(conflictResult.Rows).Classification);
        Assert.Equal(3, Assert.Single(conflictResult.MissingEmployees).Id); Assert.False(conflictResult.CanResign);
    }

    [Fact]
    public void Due_exit_is_returning_after_read_only_employment_projection_and_is_never_a_missing_active_employee()
    {
        var employees = new[] { Master(1), Master(2) };
        EmployeeRepository.ApplyEmploymentStatus(employees, [new EmployeeRepository.LifecycleAction {
            Id = 10, ClientId = 7, EmployeeId = 1, ActionType = "Resign", EffectiveFrom = new DateTime(2026, 10, 16)
        }], new DateTime(2026, 11, 1));
        Assert.False(employees[0].IsActive); Assert.Equal("2026-10-15", employees[0].LastWorkingDate);
        var matched = EmployeeRosterReconciliation.Build([Match(1)], employees, new HashSet<int> { 2 }, true);
        Assert.Equal("Returning", Assert.Single(matched.Rows).Classification); Assert.False(matched.CanResign);
        var absent = EmployeeRosterReconciliation.Build([Match(2)], employees, new HashSet<int> { 2 }, true);
        Assert.Empty(absent.MissingEmployees); Assert.False(absent.CanResign);
    }

    [Fact]
    public void Actual_shared_preflight_keeps_incomplete_onboarding_ctc_separate_from_identity_new_and_existing()
    {
        var employees = new[] { Master(1), Master(2) };
        var workbook = new EmployeeImportWorkbook(new() { ["Employees"] = [
            ["Employee Code", "First Name", "Last Name", "Annual CTC"],
            ["NEW001", "New synthetic", "Person", "not-a-number"],
            [employees[0].EmployeeCode, "Synthetic", "Person 1", "not-a-number"]
        ] });
        var before = JsonSerializer.Serialize(new { workbook, employees });
        var onboarding = EmployeeRepository.BuildImportIdentityPreflightRows(workbook, "upsert", employees, includeFieldChanges: true);
        Assert.All(onboarding, row => { Assert.Equal("Blocked", row.MatchStatus); Assert.NotEmpty(row.BlockingReasons); });
        var identity = EmployeeRepository.BuildImportIdentityPreflightRows(workbook, "upsert", employees, includeFieldChanges: false);
        var result = EmployeeRosterReconciliation.Build(identity, employees, Active(employees), true);
        Assert.Equal(new[] { "New", "Existing" }, result.Rows.Select(row => row.Classification));
        Assert.Equal(2, Assert.Single(result.MissingEmployees).Id);
        Assert.Equal(new EmployeeRosterReconciliationCounts(1, 1, 0, 0, 1), result.Counts);
        Assert.All(onboarding, row => Assert.NotEmpty(row.BlockingReasons)); // The full onboarding review still blocks Apply.
        Assert.Equal(before, JsonSerializer.Serialize(new { workbook, employees }));
    }
}
