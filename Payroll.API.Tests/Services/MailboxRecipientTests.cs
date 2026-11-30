using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Services;

public sealed class MailboxRecipientTests
{
    [Fact]
    public void Recipient_suggestions_keep_manual_emails_unique_and_search_named_contacts_after_an_unnamed_history_entry()
    {
        var source=new CommunicationMailboxRecipient[]{new("person@example.invalid","","Recent mail"),new("PERSON@example.invalid","Archeesha Sharma","User"),new("not an email","Bad entry","History"),new("other@example.invalid","Other person","Employee")};
        var named=Assert.Single(CommunicationRepository.RecipientOptions(source,"archeesha",25));Assert.Equal("Archeesha Sharma",named.DisplayName);Assert.Equal("User",named.Source);
        Assert.Equal(2,CommunicationRepository.RecipientOptions(source,"",25).Count);
        Assert.Single(CommunicationRepository.RecipientOptions(source,"",1));
    }

    [Fact]
    public async Task Recipient_directory_guards_global_and_initial_client_access_before_database_io()
    {
        var repository=new CommunicationRepository(new ConfigurationBuilder().Build(),new EphemeralDataProtectionProvider(),[],NullLogger<CommunicationRepository>.Instance);
        var user=new AuthUser{Id=1,IsActive=true,ClientAccessMode="Selected",AssignedClientIds=[7],Permissions=["settings.manage"]};
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.MailboxRecipientsAsync(user,"test"));
        user.Permissions=["recruitment.offer.issue"];
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.RecruitmentMailRecipientsAsync(8,user,"test"));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.MailboxRecipientsAsync(user,"test",25,new("Roster",1,8,2,"other@example.invalid")));
        user.Permissions=["employee.communication.send"];
        await Assert.ThrowsAsync<UnauthorizedAccessException>(()=>repository.RecruitmentMailRecipientsAsync(7,user,"test"));
        user.ClientAccessMode="Legacy";user.Permissions=["settings.manage"];
        await Assert.ThrowsAsync<InvalidOperationException>(()=>repository.MailboxRecipientsAsync(user,new string('x',201)));
        await Assert.ThrowsAsync<InvalidOperationException>(()=>repository.MailboxRecipientsAsync(user,"",51));
    }
}
