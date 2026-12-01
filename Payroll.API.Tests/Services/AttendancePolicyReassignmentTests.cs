using System.Text.Json;
using Dapper;
using Microsoft.Extensions.Configuration;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Services;

public sealed class AttendancePolicyReassignmentValidationTests
{
    private static AttendancePolicyReassignment Move(int employeeId, params int[] from) => new() { EmployeeId = employeeId, FromGroupIds = from.ToList() };
    [Fact]
    public void Exact_source_set_accepts_only_selected_employees_and_active_destination()
    {
        Assert.Null(LeaveAttendanceRepository.ValidateReviewedPolicyReassignments([Move(1, 10), Move(2, 11, 12)], [1, 2, 3], true, [(1, 10), (2, 11), (2, 12)]));
        Assert.NotNull(LeaveAttendanceRepository.ValidateReviewedPolicyReassignments([Move(1, 10)], [2, 3], true, [(1, 10)]));
        Assert.NotNull(LeaveAttendanceRepository.ValidateReviewedPolicyReassignments([Move(1, 10)], [1], false, [(1, 10)]));
    }
    [Fact]
    public void Changed_missing_added_or_foreign_sources_require_a_new_review()
    {
        foreach (var current in new (int, int)[][] { [], [(1, 11)], [(1, 10), (1, 11)], [(1, 10), (2, 12)] })
            Assert.Contains("changed since review", LeaveAttendanceRepository.ValidateReviewedPolicyReassignments([Move(1, 10)], [1, 2], true, current));
    }
    [Fact]
    public void Invalid_duplicate_and_empty_confirmation_shapes_are_rejected()
    {
        foreach (var moves in new AttendancePolicyReassignment[][] { [Move(1)], [Move(1, 0)], [Move(1, 10, 10)], [Move(1, 10), Move(1, 10)], [Move(0, 10)] })
            Assert.NotNull(LeaveAttendanceRepository.ValidateReviewedPolicyReassignments(moves, [1, 2], true, [(1, 10)]));
        Assert.Null(LeaveAttendanceRepository.ValidateReviewedPolicyReassignments([], [1], true, [(1, 10)]));
    }
}

// Opt-in integration runs target only a freshly created, sentinel-owned test
// container. They never read the application's connection profile or start API.
public sealed class AttendancePolicyReassignmentTests : IAsyncLifetime
{
    private const int Client = 101, Foreign = 102, Target = 10, Source = 20;
    private readonly string? connection = Environment.GetEnvironmentVariable("FREVO_POLICY_REASSIGN_TEST_DB");
    private sealed class IsolatedFactAttribute : FactAttribute
    {
        public IsolatedFactAttribute() { if (Environment.GetEnvironmentVariable("FREVO_POLICY_REASSIGN_TEST_DB") is null) Skip = "Explicit disposable policy reassignment database required."; }
    }
    private sealed class IsolatedTheoryAttribute : TheoryAttribute
    {
        public IsolatedTheoryAttribute() { if (Environment.GetEnvironmentVariable("FREVO_POLICY_REASSIGN_TEST_DB") is null) Skip = "Explicit disposable policy reassignment database required."; }
    }
    private async Task<MySqlConnection> OpenAsync()
    {
        var builder = new MySqlConnectionStringBuilder(connection ?? throw new InvalidOperationException("No isolated policy test database configured."));
        if (builder.Server != "127.0.0.1" || builder.Port == 3306 || builder.Database != "codex_policy_reassign_test")
            throw new InvalidOperationException("Only the explicitly owned loopback policy test database is permitted.");
        var host = Environment.GetEnvironmentVariable("FREVO_POLICY_REASSIGN_TEST_HOSTNAME");
        var guard = Environment.GetEnvironmentVariable("FREVO_POLICY_REASSIGN_TEST_GUARD");
        if (string.IsNullOrWhiteSpace(host) || string.IsNullOrWhiteSpace(guard)) throw new InvalidOperationException("Test ownership guards are required.");
        var db = new MySqlConnection(connection); await db.OpenAsync();
        try
        {
            if (await db.ExecuteScalarAsync<string>("SELECT DATABASE()") != "codex_policy_reassign_test"
                || await db.ExecuteScalarAsync<string>("SELECT @@hostname") != host
                || await db.ExecuteScalarAsync<string>("SELECT guard_value FROM codex_test_database_guard WHERE owner_scope='policy-reassign-20261201'") != guard)
                throw new InvalidOperationException("Policy test database ownership did not match. No writes are allowed.");
            return db;
        }
        catch { await db.DisposeAsync(); throw; }
    }
    private LeaveAttendanceRepository Repository => new(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["ConnectionStrings:Default"] = connection }).Build());
    public async Task InitializeAsync()
    {
        if (connection is null) return;
        await using var db = await OpenAsync();
        await db.ExecuteAsync("""
CREATE TABLE IF NOT EXISTS clients(Id INT PRIMARY KEY,Name VARCHAR(100));
CREATE TABLE IF NOT EXISTS worklocations(Id INT PRIMARY KEY,ClientId INT,Name VARCHAR(100),IsActive BOOLEAN);
CREATE TABLE IF NOT EXISTS employees(Id INT PRIMARY KEY,ClientId INT,EmployeeCode VARCHAR(50),FirstName VARCHAR(50),LastName VARCHAR(50),Department VARCHAR(50),Designation VARCHAR(50),WorkLocationId INT,IsActive BOOLEAN,ReportingManagerUserId INT NULL);
CREATE TABLE IF NOT EXISTS attendance_groups(id INT PRIMARY KEY AUTO_INCREMENT,client_id INT,policy_batch_id VARCHAR(80),name VARCHAR(100),work_location_id INT,department VARCHAR(50),designation VARCHAR(50),work_week VARCHAR(80),attendance_cycle_start_day INT,attendance_cycle_end_day INT,payroll_report_generation_day INT,is_active BOOLEAN,shift_id INT NULL,attendance_mode VARCHAR(30),allowed_shift_ids_json JSON,created_at DATETIME DEFAULT CURRENT_TIMESTAMP,updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS attendance_group_employees(attendance_group_id INT,employee_id INT,PRIMARY KEY(attendance_group_id,employee_id),FOREIGN KEY(attendance_group_id) REFERENCES attendance_groups(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS attendance_shifts(id INT PRIMARY KEY,client_id INT,shift_name VARCHAR(100),is_active BOOLEAN);
CREATE TABLE IF NOT EXISTS attendance_shift_assignments(id INT PRIMARY KEY,client_id INT,employee_id INT,shift_id INT,effective_to DATE,is_active BOOLEAN);
DELETE FROM attendance_shift_assignments;
DELETE FROM attendance_group_employees;
DELETE FROM attendance_groups;
DELETE FROM attendance_shifts;
DELETE FROM employees;
DELETE FROM worklocations;
DELETE FROM clients;
INSERT INTO clients VALUES(101,'Synthetic client'),(102,'Foreign client');
INSERT INTO worklocations VALUES(1,101,'Site One',TRUE),(2,102,'Foreign Site',TRUE);
INSERT INTO employees VALUES(1,101,'EMP1','Synthetic','One','Ops','Staff',1,TRUE,NULL),(2,101,'EMP2','Synthetic','Two','Ops','Staff',1,TRUE,NULL),(3,101,'EMP3','Synthetic','Three','Ops','Staff',1,TRUE,NULL),(4,101,'EMP4','Synthetic','Four','Ops','Staff',1,TRUE,NULL),(5,102,'FOREIGN','Foreign','Employee','Ops','Staff',2,TRUE,NULL);
INSERT INTO attendance_groups(id,client_id,policy_batch_id,name,work_location_id,department,designation,work_week,attendance_cycle_start_day,attendance_cycle_end_day,payroll_report_generation_day,is_active,shift_id,attendance_mode,allowed_shift_ids_json)
VALUES(10,101,'target-batch','Monthly policy',0,'All','All','Sunday off',1,31,3,TRUE,NULL,'Monthly',JSON_ARRAY()),
(20,101,'source-batch','Daily policy',0,'All','All','Sunday off',1,31,3,TRUE,NULL,'Legacy',JSON_ARRAY()),
(30,102,'foreign-batch','Foreign policy',2,'All','All','Sunday off',1,31,3,TRUE,NULL,'Monthly',JSON_ARRAY());
INSERT INTO attendance_group_employees VALUES(10,2),(20,1),(20,3),(30,5);
""");
    }
    public Task DisposeAsync() => Task.CompletedTask;
    private static AttendancePolicyReassignment Move(int id = 1, params int[] from) => new() { EmployeeId = id, FromGroupIds = from.Length == 0 ? [Source] : from.ToList() };
    private static SaveAttendanceGroupRequest Request(params AttendancePolicyReassignment[] moves) => new()
    {
        Id = Target, ClientId = Client, PolicyBatchId = "target-batch", Name = "Monthly policy", WorkLocationId = 0,
        Department = "", Designation = "", WorkWeek = "Sunday off", AttendanceCycleStartDay = 1, AttendanceCycleEndDay = 31,
        PayrollReportGenerationDay = 3, AttendanceMode = "Monthly", IsActive = true, EmployeeIds = [1, 2], Reassignments = moves.ToList()
    };
    private async Task<string> SnapshotAsync()
    {
        await using var db = await OpenAsync();
        return JsonSerializer.Serialize(new { Groups = await db.QueryAsync("SELECT * FROM attendance_groups ORDER BY id"), Members = await db.QueryAsync("SELECT * FROM attendance_group_employees ORDER BY attendance_group_id,employee_id") });
    }
    [IsolatedFact]
    public async Task Confirmed_single_save_moves_only_the_reviewed_employee_and_preserves_destination_identity()
    {
        await using var db = await OpenAsync();
        var sourceBefore = JsonSerializer.Serialize(await db.QuerySingleAsync("SELECT * FROM attendance_groups WHERE id=20"));
        var (saved, error) = await Repository.SaveAttendanceGroupAsync(Request(Move()));
        Assert.Null(error); Assert.NotNull(saved); Assert.Equal(Target, saved.Id);
        Assert.Equal(new[] { 1, 2 }, (await db.QueryAsync<int>("SELECT employee_id FROM attendance_group_employees WHERE attendance_group_id=10 ORDER BY employee_id")).ToArray());
        Assert.Equal(new[] { 3 }, (await db.QueryAsync<int>("SELECT employee_id FROM attendance_group_employees WHERE attendance_group_id=20")).ToArray());
        Assert.Equal(sourceBefore, JsonSerializer.Serialize(await db.QuerySingleAsync("SELECT * FROM attendance_groups WHERE id=20")));
        Assert.Equal(3, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attendance_groups"));
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attendance_group_employees WHERE attendance_group_id=30 AND employee_id=5"));
    }
    [IsolatedFact]
    public async Task Missing_confirmation_rejects_overlap_without_changing_either_mapping()
    {
        var before = await SnapshotAsync(); var result = await Repository.SaveAttendanceGroupAsync(Request());
        Assert.Null(result.Group); Assert.Contains("already mapped", result.Error); Assert.Equal(before, await SnapshotAsync());
    }
    [IsolatedTheory]
    [InlineData(null)]
    [InlineData("")]
    public async Task Missing_employee_display_name_cannot_bypass_an_unconfirmed_overlap(string? lastName)
    {
        await using var db = await OpenAsync(); await db.ExecuteAsync("UPDATE employees SET FirstName='',LastName=@LastName WHERE Id=1", new { LastName = lastName });
        var before = await SnapshotAsync(); var result = await Repository.SaveAttendanceGroupAsync(Request());
        Assert.Null(result.Group); Assert.Contains("EMP1 is already mapped", result.Error); Assert.Equal(before, await SnapshotAsync());
    }
    [IsolatedTheory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task After_a_confirmed_move_the_destination_can_be_saved_again_without_another_move(bool lastSourceMember)
    {
        await using var db = await OpenAsync();
        if (lastSourceMember) await db.ExecuteAsync("DELETE FROM attendance_group_employees WHERE attendance_group_id=20 AND employee_id=3");
        Assert.Null((await Repository.SaveAttendanceGroupAsync(Request(Move()))).Error);
        var result = await Repository.SaveAttendanceGroupAsync(Request());
        Assert.Null(result.Error); Assert.Equal(Target, result.Group?.Id);
        Assert.Equal(lastSourceMember ? 0 : 1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attendance_group_employees WHERE attendance_group_id=20"));
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attendance_groups WHERE id=20 AND is_active=TRUE AND name='Daily policy'"));
    }
    [IsolatedTheory]
    [InlineData("wrong-source")]
    [InlineData("foreign-source")]
    [InlineData("extra-member")]
    [InlineData("missing-source")]
    public async Task Stale_or_unreviewed_sources_are_rejected_without_partial_changes(string scenario)
    {
        await using var db = await OpenAsync(); var request = Request(Move());
        if (scenario == "wrong-source") request.Reassignments = [Move(1, 999)];
        if (scenario == "foreign-source") request.Reassignments = [Move(1, 30)];
        if (scenario == "extra-member") await db.ExecuteAsync("INSERT INTO attendance_group_employees VALUES(20,2)");
        if (scenario == "missing-source") await db.ExecuteAsync("DELETE FROM attendance_group_employees WHERE attendance_group_id=20 AND employee_id=1");
        var before = await SnapshotAsync(); var result = await Repository.SaveAttendanceGroupAsync(request);
        Assert.Null(result.Group); Assert.Contains("changed since review", result.Error); Assert.Equal(before, await SnapshotAsync());
    }
    [IsolatedFact]
    public async Task A_later_roster_validation_failure_rolls_back_source_removal_and_destination_update()
    {
        await using var db = await OpenAsync();
        await db.ExecuteAsync("INSERT INTO attendance_shifts VALUES(50,101,'Synthetic Shift',TRUE); UPDATE attendance_groups SET attendance_mode='Punch',allowed_shift_ids_json=JSON_ARRAY(50) WHERE id=20; INSERT INTO attendance_shift_assignments VALUES(1,101,1,50,DATE_ADD(CURRENT_DATE(),INTERVAL 5 DAY),TRUE)");
        var before = await SnapshotAsync(); var result = await Repository.SaveAttendanceGroupAsync(Request(Move()));
        Assert.Null(result.Group); Assert.Contains("roster assignments", result.Error); Assert.Equal(before, await SnapshotAsync());
    }
    [IsolatedFact]
    public async Task Batch_save_reassigns_in_the_same_transaction_and_leaves_other_source_members_in_place()
    {
        var single = Request(Move());
        var result = await Repository.SaveAttendanceGroupBatchAsync(new() { ClientId = Client, PolicyBatchId = single.PolicyBatchId, Name = single.Name, WorkWeek = single.WorkWeek,
            AttendanceCycleStartDay = 1, AttendanceCycleEndDay = 31, PayrollReportGenerationDay = 3, AttendanceMode = "Monthly", IsActive = true, EmployeeIds = [1, 2], Reassignments = single.Reassignments });
        Assert.Null(result.Error); Assert.Single(result.Groups);
        await using var db = await OpenAsync();
        Assert.Equal(new[] { 3 }, (await db.QueryAsync<int>("SELECT employee_id FROM attendance_group_employees WHERE attendance_group_id=20")).ToArray());
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attendance_group_employees m JOIN attendance_groups g ON g.id=m.attendance_group_id WHERE g.policy_batch_id='target-batch' AND m.employee_id=1"));
    }
    [IsolatedFact]
    public async Task Legacy_broad_destination_without_batch_id_is_updated_in_place_not_duplicated()
    {
        await using var db = await OpenAsync(); await db.ExecuteAsync("UPDATE attendance_groups SET policy_batch_id='' WHERE id=10");
        var request = Request(Move()); request.PolicyBatchId = "";
        var result = await Repository.SaveAttendanceGroupAsync(request);
        Assert.Null(result.Error); Assert.Equal(Target, result.Group?.Id);
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attendance_groups WHERE client_id=101 AND name='Monthly policy'"));
    }
    [IsolatedTheory]
    [InlineData("inactive-destination")]
    [InlineData("foreign-employee")]
    [InlineData("foreign-destination")]
    [InlineData("missing-destination")]
    [InlineData("changed-destination")]
    [InlineData("inactive-source")]
    public async Task Invalid_destination_or_client_scope_never_removes_a_source_membership(string scenario)
    {
        await using var db = await OpenAsync(); var request = Request(Move());
        if (scenario == "inactive-destination") request.IsActive = false;
        if (scenario == "foreign-employee") { request.EmployeeIds = [1, 5]; request.Reassignments.Add(Move(5, 30)); }
        if (scenario == "foreign-destination") request.Id = 30;
        if (scenario == "missing-destination") request.Id = 999;
        if (scenario == "changed-destination") request.PolicyBatchId = "unreviewed-batch";
        if (scenario == "inactive-source") await db.ExecuteAsync("UPDATE attendance_groups SET is_active=FALSE WHERE id=20");
        var before = await SnapshotAsync(); var result = await Repository.SaveAttendanceGroupAsync(request);
        Assert.Null(result.Group); Assert.NotNull(result.Error); Assert.Equal(before, await SnapshotAsync());
    }
    [IsolatedFact]
    public async Task Batch_roster_failure_rolls_back_deleted_destination_and_removed_source_membership()
    {
        await using var db = await OpenAsync();
        await db.ExecuteAsync("INSERT INTO attendance_shifts VALUES(50,101,'Synthetic Shift',TRUE); UPDATE attendance_groups SET attendance_mode='Punch',allowed_shift_ids_json=JSON_ARRAY(50) WHERE id=20; INSERT INTO attendance_shift_assignments VALUES(1,101,1,50,DATE_ADD(CURRENT_DATE(),INTERVAL 5 DAY),TRUE)");
        var before = await SnapshotAsync();
        var result = await Repository.SaveAttendanceGroupBatchAsync(new() { ClientId = Client, PolicyBatchId = "target-batch", Name = "Monthly policy", WorkWeek = "Sunday off",
            AttendanceCycleStartDay = 1, AttendanceCycleEndDay = 31, PayrollReportGenerationDay = 3, AttendanceMode = "Monthly", IsActive = true, EmployeeIds = [1, 2], Reassignments = [Move()] });
        Assert.Empty(result.Groups); Assert.Contains("roster assignments", result.Error); Assert.Equal(before, await SnapshotAsync());
    }
    [IsolatedFact]
    public async Task Simultaneous_reviewed_moves_serialize_and_the_second_snapshot_is_rejected()
    {
        SaveAttendanceGroupRequest NewTarget(string name) { var request = Request(Move()); request.Id = 0; request.PolicyBatchId = ""; request.Name = name; request.EmployeeIds = [1]; return request; }
        var results = await Task.WhenAll(Repository.SaveAttendanceGroupAsync(NewTarget("Concurrent A")), Repository.SaveAttendanceGroupAsync(NewTarget("Concurrent B")));
        Assert.Single(results, result => result.Error is null);
        Assert.Single(results, result => result.Error?.Contains("changed since review") == true);
        await using var db = await OpenAsync();
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attendance_group_employees m JOIN attendance_groups g ON g.id=m.attendance_group_id WHERE g.client_id=101 AND g.is_active=TRUE AND m.employee_id=1"));
        Assert.Equal(new[] { 3 }, (await db.QueryAsync<int>("SELECT employee_id FROM attendance_group_employees WHERE attendance_group_id=20")).ToArray());
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attendance_group_employees WHERE attendance_group_id=10 AND employee_id=2"));
    }
}
