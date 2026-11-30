using Dapper;
using MySqlConnector;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentTalentRepository
{
    // Both authenticated intake and offer-document collection register the same stored
    // attachment. The caller owns the transaction; collection does not parse or mutate a profile.
    internal static async Task<long> RegisterResumeAttachmentAsync(MySqlConnection db, MySqlTransaction transaction,
        long candidateId, Guid attachmentPublicId, int versionNumber, ResumeParseResult? parse = null)
    {
        var publicId = attachmentPublicId.ToString();
        var conflictingOwner = await db.ExecuteScalarAsync<int>(
            "SELECT COUNT(*) FROM recruitment_candidate_resumes WHERE AttachmentPublicId=@PublicId AND CandidateId<>@CandidateId",
            new { PublicId = publicId, CandidateId = candidateId }, transaction);
        if (conflictingOwner > 0)
            throw new InvalidOperationException("The selected resume document is already linked to another candidate profile.");
        if (parse is null)
        {
            var existing = await db.ExecuteScalarAsync<long?>(
                "SELECT Id FROM recruitment_candidate_resumes WHERE AttachmentPublicId=@PublicId AND CandidateId=@CandidateId",
                new { PublicId = publicId, CandidateId = candidateId }, transaction);
            if (existing.HasValue) return existing.Value;
        }
        await db.ExecuteAsync("UPDATE recruitment_candidate_resumes SET IsPrimary=FALSE WHERE CandidateId=@CandidateId",
            new { CandidateId = candidateId }, transaction);
        return await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_candidate_resumes
(CandidateId,AttachmentPublicId,VersionNumber,IsPrimary,ParsingStatus,ParsedText,ParsedJson,ParserName,ParserVersion,ParsedAt,ParsingError)
VALUES(@CandidateId,@PublicId,@Version,TRUE,@Status,@Text,'{}',@Parser,@ParserVersion,@ParsedAt,@Error)
ON DUPLICATE KEY UPDATE Id=LAST_INSERT_ID(Id),IsPrimary=TRUE,ParsingStatus=VALUES(ParsingStatus),
ParsedText=VALUES(ParsedText),ParsedJson='{}',ParserName=VALUES(ParserName),ParserVersion=VALUES(ParserVersion),
ParsedAt=VALUES(ParsedAt),ParsingError=VALUES(ParsingError);SELECT LAST_INSERT_ID();",
            new { CandidateId = candidateId, PublicId = publicId, Version = versionNumber,
                Status = parse?.Status ?? "NeedsReview", Text = parse?.Text, Parser = parse?.ParserName ?? "",
                ParserVersion = parse?.ParserVersion ?? "", ParsedAt = parse is null ? (DateTime?)null : DateTime.UtcNow,
                Error = parse?.Error ?? "Resume uploaded through offer documents; parsing has not been run." }, transaction);
    }
}
