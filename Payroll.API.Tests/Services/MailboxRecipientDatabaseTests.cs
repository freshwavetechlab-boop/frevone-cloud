using System.Text.Json;
using Dapper;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Services;

[Collection("Mailbox incoming database")]
public sealed class MailboxRecipientDatabaseTests
{
    private sealed class IsolatedFactAttribute : FactAttribute
    {
        public IsolatedFactAttribute()
        {
            if (Environment.GetEnvironmentVariable("FREVO_ROSTER_TEST_DB") is null)
                Skip = "An explicit task-owned localhost mailbox database is required.";
        }
    }

    private static (string Connection, IConfiguration Configuration, CommunicationRepository Repository) Fixture()
    {
        var connection = Environment.GetEnvironmentVariable("FREVO_ROSTER_TEST_DB")!;
        var target = new MySqlConnectionStringBuilder(connection);
        Assert.Equal("127.0.0.1", target.Server); Assert.Equal((uint)33319, target.Port); Assert.Equal("roster_mail_test", target.Database);
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        { ["ConnectionStrings:Default"] = connection, ["OutboundDelivery:Suppressed"] = "true" }).Build();
        return (connection, configuration, new(configuration, new EphemeralDataProtectionProvider(), [], NullLogger<CommunicationRepository>.Instance));
    }

    [IsolatedFact]
    public async Task Header_counts_include_unindexed_large_messages_and_match_all_folders_and_per_user_states()
    {
        var fixture = Fixture(); await using var db = new MySqlConnection(fixture.Connection); await db.OpenAsync();
        var token = Guid.NewGuid().ToString("N");
        var actor = await User(db, token + "-counts"); var otherActor = await User(db, token + "-other");
        var user = new AuthUser { Id = actor, IsActive = true, Permissions = ["settings.manage"] };
        var other = new AuthUser { Id = otherActor, IsActive = true, Permissions = ["settings.manage"] };
        var baseline = (await fixture.Repository.MailboxSetupAsync(user)).Folders.Single(folder => folder.Name == "Inbox");
        var incoming = await db.ExecuteScalarAsync<long>("""
INSERT INTO notification_incoming_mail(MailboxKey,MessageKey,MessageId,Sender,Subject,BodyText,ReceivedAt,ToJson,CcJson,Direction,BodyStatus,AttachmentStatus)
VALUES(@Hash,@Hash,@Message,'synthetic@example.invalid','Large synthetic message',@Body,UTC_TIMESTAMP(),'[]','[]','Inbound','Saved','Saved');SELECT LAST_INSERT_ID();
""", new { Hash = token.PadRight(64, '0'), Message = token + "@example.invalid", Body = new string('x', 6000) + token });
        var fresh = (await fixture.Repository.MailboxSetupAsync(user)).Folders.Single(folder => folder.Name == "Inbox");
        Assert.Equal(baseline.Total + 1, fresh.Total); Assert.Equal(baseline.Unread + 1, fresh.Unread);
        Assert.Equal(0, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM communication_mailbox_links WHERE SourceKind='Incoming' AND SourceId=@Id", new { Id = incoming }));
        var page = await fixture.Repository.ListMailboxAsync(user, new() { Folder = "Inbox", Search = token });
        var listed = Assert.Single(page.Items); Assert.Equal(incoming, listed.Id);
        Assert.Empty(listed.Body); Assert.Empty(listed.BodyText); Assert.True(listed.Preview.Length <= 500);

        var ownDraft = await fixture.Repository.CreateMailboxDraftAsync(user, new() { Subject = token + " own draft" });
        var otherDraft = await fixture.Repository.CreateMailboxDraftAsync(other, new() { Subject = token + " private draft" });
        Assert.Contains((await fixture.Repository.ListMailboxAsync(user, new() { Folder = "Drafts", Search = token })).Items, row => row.Id == ownDraft.Id);
        Assert.DoesNotContain((await fixture.Repository.ListMailboxAsync(user, new() { Folder = "Drafts", Search = token })).Items, row => row.Id == otherDraft.Id);
        await fixture.Repository.MailboxStateAsync(user, "Incoming", incoming, new() { IsRead = true, IsStarred = true, IsArchived = true });
        Assert.DoesNotContain((await fixture.Repository.ListMailboxAsync(user, new() { Folder = "Inbox", Search = token })).Items, row => row.Id == incoming);
        Assert.Equal(incoming, Assert.Single((await fixture.Repository.ListMailboxAsync(user, new() { Folder = "Archived", Search = token, StarredOnly = true })).Items).Id);
        Assert.False((await fixture.Repository.MailboxMessageAsync(other, "Incoming", incoming)).IsRead);
        foreach (var folder in (await fixture.Repository.MailboxSetupAsync(user)).Folders)
        {
            Assert.Equal((await fixture.Repository.ListMailboxAsync(user, new() { Folder = folder.Name, PageSize = 1 })).Total, folder.Total);
            Assert.Equal((await fixture.Repository.ListMailboxAsync(user, new() { Folder = folder.Name, PageSize = 1, UnreadOnly = true })).Total, folder.Unread);
        }
    }

    [IsolatedFact]
    public async Task Recipient_directory_reuses_contacts_and_typed_history_without_other_client_location_or_blind_copy_leaks()
    {
        var fixture = Fixture(); await using var db = new MySqlConnection(fixture.Connection); await db.OpenAsync();
        var token = Guid.NewGuid().ToString("N")[..12];
        var client = await Client(db, token + "a"); var otherClient = await Client(db, token + "b");
        var location = await Location(db, client); var hiddenLocation = await Location(db, client); var otherLocation = await Location(db, otherClient);
        var actor = await User(db, token + "-actor"); var sender = await User(db, token + "-sender");
        var user = new AuthUser { Id = actor, IsActive = true, ClientAccessMode = "Selected", AssignedClientIds = [client], RecruitmentScopeMode = "Client", Permissions = ["recruitment.offer.issue"] };
        var rosterRepository = new RecruitmentDocumentRepository(fixture.Configuration, null!, new()); await rosterRepository.RowsAsync(client, user);
        var allowedEmployee = token + "-allowed@example.invalid"; var hiddenEmployee = token + "-hidden@example.invalid"; var otherEmployee = token + "-other@example.invalid";
        await Employee(db, client, location, token + "a", allowedEmployee); await Employee(db, client, hiddenLocation, token + "b", hiddenEmployee); await Employee(db, otherClient, otherLocation, token + "c", otherEmployee);
        var clientOnlyUser = token + "-client-user@example.invalid";
        await User(db, token + "-client-user", client);
        var candidate = await Roster(db, client, location, token + "-candidate");
        var hiddenCandidate = await Roster(db, client, hiddenLocation, token + "-hidden-candidate");
        var outsideCandidate = await Roster(db, otherClient, otherLocation, token + "-outside-candidate");
        var cc = token + "-copied@example.invalid"; var blind = token + "-blind@example.invalid";
        async Task<long> History((long Row, long Candidate, string Email) target, int targetClient)
        {
            var queue = await db.ExecuteScalarAsync<long>("""
INSERT INTO notification_queue(EventCode,ResourceType,ResourceId,ClientId,ToJson,CcJson,BccJson,Subject,BodyHtml,Status,SentAt)
VALUES('SYNTHETIC.TEST','RecruitmentRosterOffer','0',@Client,@To,@Cc,@Bcc,'Synthetic directory history','<p>Recorded, never sent.</p>','Sent',UTC_TIMESTAMP());SELECT LAST_INSERT_ID();
""", new { Client = targetClient, To = JsonSerializer.Serialize(new[] { target.Email }), Cc = JsonSerializer.Serialize(new[] { cc }), Bcc = JsonSerializer.Serialize(new[] { blind }) });
            await using var tx = await db.BeginTransactionAsync();
            await CommunicationRepository.RecordRecruitmentMailAsync(db, tx, targetClient, target.Candidate, target.Row, null, queue, target.Email, "Synthetic directory history", "<p>Recorded, never sent.</p>", sender, new() { Cc = [cc], Bcc = [blind] }, []);
            await tx.CommitAsync(); return queue;
        }
        await History(candidate, client);
        await History(outsideCandidate, otherClient);
        var scope = await fixture.Repository.ResolveMailboxScopeAsync("Roster", candidate.Row, client, user);
        var suggestions = await fixture.Repository.MailboxRecipientsAsync(user, token, 50, scope);
        Assert.Contains(suggestions, row => row.Email == allowedEmployee); Assert.Contains(suggestions, row => row.Email == candidate.Email); Assert.Contains(suggestions, row => row.Email == cc);
        Assert.DoesNotContain(suggestions, row => row.Email == hiddenEmployee || row.Email == otherEmployee || row.Email == hiddenCandidate.Email || row.Email == outsideCandidate.Email || row.Email == clientOnlyUser || row.Email == blind);
        var global = new AuthUser { Id = actor, IsActive = true, Permissions = ["settings.manage"] };
        Assert.Contains(await fixture.Repository.MailboxRecipientsAsync(global, token, 50), row => row.Email == otherEmployee);
        var clientWide = await fixture.Repository.RecruitmentMailRecipientsAsync(client, user, token, 50);
        Assert.Contains(clientWide, row => row.Email == hiddenEmployee); Assert.Contains(clientWide, row => row.Email == clientOnlyUser); Assert.DoesNotContain(clientWide, row => row.Email == otherEmployee || row.Email == blind);
        user.RecruitmentScopeMode = "SelectedLocations"; user.RecruitmentLocationIds = [location];
        var limited = await fixture.Repository.RecruitmentMailRecipientsAsync(client, user, token, 50);
        Assert.Contains(limited, row => row.Email == allowedEmployee); Assert.DoesNotContain(limited, row => row.Email == hiddenEmployee || row.Email == clientOnlyUser || row.Email == otherEmployee);
        user.Id = sender;
        Assert.Contains(await fixture.Repository.MailboxRecipientsAsync(user, token, 50, scope), row => row.Email == blind);
        user.RecruitmentLocationIds = [hiddenLocation];
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => fixture.Repository.MailboxRecipientsAsync(user, token, 50, scope));
    }

    private static Task<int> User(MySqlConnection db, string key, int? client = null) => db.ExecuteScalarAsync<int>("INSERT INTO authusers(Email,DisplayName,PasswordHash,ClientId,IsActive,MustChangePassword) VALUES(@Email,@Name,'synthetic-not-a-login',@Client,TRUE,FALSE);SELECT LAST_INSERT_ID();", new { Email = key + "@example.invalid", Name = key, Client = client });
    private static Task<int> Client(MySqlConnection db, string key) => db.ExecuteScalarAsync<int>("INSERT INTO clients(Name,Code,IsActive) VALUES(@Name,@Code,TRUE);SELECT LAST_INSERT_ID();", new { Name = "Synthetic directory " + key, Code = "DIR" + key });
    private static Task<int> Location(MySqlConnection db, int client) => db.ExecuteScalarAsync<int>("INSERT INTO worklocations(Name,ClientId,IsActive) VALUES('Synthetic directory location',@Client,TRUE);SELECT LAST_INSERT_ID();", new { Client = client });
    private static Task Employee(MySqlConnection db, int client, int location, string code, string email) => db.ExecuteAsync("INSERT INTO employees(ClientId,WorkLocationId,EmployeeCode,FirstName,LastName,WorkEmail,SalaryJson,PersonalJson,PaymentJson,IsActive) VALUES(@Client,@Location,@Code,'Synthetic','Directory employee',@Email,'{}','{}','{}',TRUE)", new { Client = client, Location = location, Code = code, Email = email });
    private static async Task<(long Row, long Candidate, string Email)> Roster(MySqlConnection db, int client, int location, string key)
    {
        var email = key + "@example.invalid";
        var candidate = await db.ExecuteScalarAsync<long>("INSERT INTO recruitment_candidates(CandidateCode,ClientId,FirstName,LastName,Email,Phone,PreferredLocationsJson,CreatedByUserId) VALUES(@Code,@Client,'Synthetic','Directory candidate',@Email,'','[]',1);SELECT LAST_INSERT_ID();", new { Code = "DIR-" + key, Client = client, Email = email });
        var row = await db.ExecuteScalarAsync<long>("INSERT INTO recruitment_document_roster(ClientId,CandidateId,TemplateId,WorkLocationId,SourceGroup,SourceFileName,SourceFileHash,SourceSheetName,SourceRow,TemplateHash,ValuesJson,SourceValuesJson,CreatedByUserId,UpdatedByUserId) VALUES(@Client,@Candidate,0,@Location,'Synthetic','synthetic.xlsx',@Hash,'Employees',1,@Hash,'{}','{}',1,1);SELECT LAST_INSERT_ID();", new { Client = client, Candidate = candidate, Location = location, Hash = new string('a', 64) });
        return (row, candidate, email);
    }
}
