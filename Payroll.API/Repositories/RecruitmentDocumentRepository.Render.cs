using System.Globalization;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentRepository
{
    public async Task<byte[]> PreviewCurrentOfferAsync(int clientId, long id, bool applySignature, string? revision, AuthUser user)
    {
        IssueAccess(user, clientId);
        await using var db = Db(); await db.OpenAsync(); await EnsureAsync(db);
        await using var tx = await db.BeginTransactionAsync();
        var documents = await ReleaseDocumentsInTransactionAsync(db, tx, clientId, new()
        {
            Ids = [id], ApplySignature = applySignature,
            Revisions = revision is null ? null : new() { [id.ToString(CultureInfo.InvariantCulture)] = revision },
        }, user, persist: false);
        return documents[0].Bytes;
    }

    private static string OfferRenderSetupHash(string template, byte[]? logo, byte[]? signature) =>
        Hash(string.Join("|", Hash(template), logo is null ? "" : BytesHash(logo), signature is null ? "" : BytesHash(signature)));

    // Old rows retain their original bytes. New rows pin the offer values and
    // a shared immutable rendering setup so a queued or historic email cannot
    // pick up later edits to an employee, template, logo or stamp.
    internal static async Task<byte[]> MaterializeOfferPdfAsync(MySqlConnection db, long releaseId, int clientId,
        byte[] legacyBytes, string integrityHash, MySqlTransaction? tx = null)
    {
        if (legacyBytes.Length > 0)
        {
            if (!IsOfferPdf(legacyBytes) || BytesHash(legacyBytes) != integrityHash)
                throw new InvalidOperationException("The saved offer PDF failed its integrity check.");
            return legacyBytes;
        }

        var snapshot = await db.QuerySingleOrDefaultAsync<OfferRenderSnapshot>("""
SELECT input.SetupHash,input.ValuesJson,setup.TemplateBody,setup.LogoBytes,setup.SignatureBytes
FROM recruitment_document_offer_render_inputs input
JOIN recruitment_document_offer_render_setups setup ON setup.ClientId=input.ClientId AND setup.SetupHash=input.SetupHash
WHERE input.ReleaseId=@ReleaseId AND input.ClientId=@ClientId
""", new { ReleaseId = releaseId, ClientId = clientId }, tx);
        if (snapshot is null || Hash(snapshot.SetupHash + "|" + snapshot.ValuesJson) != integrityHash
            || OfferRenderSetupHash(snapshot.TemplateBody, snapshot.LogoBytes, snapshot.SignatureBytes) != snapshot.SetupHash)
            throw new InvalidOperationException("The saved offer inputs could not be verified.");

        var result = new LayoutDocumentPdfService().Create(snapshot.TemplateBody, ReadValues(snapshot.ValuesJson),
            snapshot.LogoBytes, draft: false, signatureAndStamp: snapshot.SignatureBytes);
        if (result.Bytes is null || !IsOfferPdf(result.Bytes))
            throw new InvalidOperationException("The saved offer PDF could not be generated. " + result.Error);
        return result.Bytes;
    }

    private static bool IsOfferPdf(byte[] bytes) => bytes.Length is >= 8 and <= 10 * 1024 * 1024 && bytes.AsSpan(0, 5).SequenceEqual("%PDF-"u8);

    private sealed class OfferRenderSnapshot
    {
        public string SetupHash { get; set; } = "";
        public string ValuesJson { get; set; } = "";
        public string TemplateBody { get; set; } = "";
        public byte[]? LogoBytes { get; set; }
        public byte[]? SignatureBytes { get; set; }
    }
}
