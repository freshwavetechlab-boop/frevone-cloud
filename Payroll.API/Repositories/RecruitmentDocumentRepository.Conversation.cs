using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentRepository
{
    public async Task<RecruitmentOfferMailComposeDefaults> OfferMailComposeAsync(int clientId,AuthUser user)
    {
        MailAccess(user,clientId);await using var db=Db();await db.OpenAsync();await EnsureAsync(db);
        return await CommunicationRepository.ReadRecruitmentComposeDefaultsAsync(db,clientId);
    }

    public async Task<EmployeeCommunicationDraft> CreateOfferMailDraftAsync(int clientId,AuthUser user)
    {
        MailAccess(user,clientId);await using var db=Db();await db.OpenAsync();await EnsureAsync(db);
        return await CommunicationRepository.CreateRecruitmentMailDraftAsync(db,clientId,user.Id);
    }

    private static async Task<RecruitmentDocumentRosterRow> RequireMailRowAsync(MySqlConnection db,int clientId,long id,AuthUser user)
    {
        var row=await db.QuerySingleOrDefaultAsync<RecruitmentDocumentRosterRow>("SELECT r.Id,r.ClientId,r.CandidateId,r.WorkLocationId,c.Email FROM recruitment_document_roster r JOIN recruitment_candidates c ON c.Id=r.CandidateId AND c.ClientId=r.ClientId WHERE r.Id=@Id AND r.ClientId=@ClientId AND c.ProfileStatus<>'Archived'",new{Id=id,ClientId=clientId})??throw new UnauthorizedAccessException();
        await RequireLocationAsync(db,user,clientId,row.WorkLocationId);return row;
    }

    public async Task<EmployeeCommunicationConversation?> OfferConversationAsync(int clientId,long id,AuthUser user)
    {
        MailAccess(user,clientId);await using var db=Db();await db.OpenAsync();await EnsureAsync(db);
        _=await RequireMailRowAsync(db,clientId,id,user);await CommunicationRepository.EnsureRecruitmentMailSchemaAsync(db);
        await CommunicationRepository.BackfillRecruitmentMailHistoryAsync(db,clientId,id);
        return await CommunicationRepository.ReadRecruitmentConversationAsync(db,clientId,id,null);
    }

    public async Task<EmployeeCommunicationConversation> ReplyOfferConversationAsync(int clientId,long id,CommunicationConversationReplyRequest request,AuthUser user)
    {
        MailAccess(user,clientId);await using var db=Db();await db.OpenAsync();await EnsureAsync(db);
        var row=await RequireMailRowAsync(db,clientId,id,user);await CommunicationRepository.EnsureRecruitmentMailSchemaAsync(db);
        await CommunicationRepository.BackfillRecruitmentMailHistoryAsync(db,clientId,id);
        return await CommunicationRepository.ReplyRecruitmentConversationAsync(db,clientId,row.CandidateId,id,null,row.Email,request,user.Id,configuration.GetValue<bool>("OutboundDelivery:Suppressed"));
    }

    public async Task<(byte[] Bytes,string FileName)> ReleasedOfferPdfAsync(int clientId,long id,long releaseId,AuthUser user)
    {
        MailAccess(user,clientId);await using var db=Db();await db.OpenAsync();await EnsureAsync(db);
        _=await RequireMailRowAsync(db,clientId,id,user);
        var release=await db.QuerySingleOrDefaultAsync<SavedConversationPdf>("SELECT PdfBytes Bytes,FileName,PdfHash FROM recruitment_document_roster_releases WHERE Id=@ReleaseId AND RosterId=@Id AND ClientId=@ClientId",new{ReleaseId=releaseId,Id=id,ClientId=clientId})??throw new InvalidOperationException("The released offer PDF is unavailable.");
        if(release.Bytes.Length<8||Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(release.Bytes)).ToLowerInvariant()!=release.PdfHash)throw new InvalidOperationException("The released offer PDF failed its integrity check.");
        return(release.Bytes,SafeFileName(release.FileName));
    }
    private sealed class SavedConversationPdf{public byte[] Bytes{get;set;}=[];public string FileName{get;set;}="";public string PdfHash{get;set;}="";}
}
