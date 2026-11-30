using MailKit.Security;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public class IncomingMailContentTests
{
    [Fact]
    public void MessageHtmlRetainsUsefulFormattingAndSafeLinksWithoutLoadingRemoteContent()
    {
        var html = IncomingMailContent.SafeHtml("<p>Hello <strong>candidate</strong></p><a href='https://example.invalid/document'>Read</a><img src='https://tracker.invalid/pixel' onerror='alert(1)'><div style='background:url(https://tracker.invalid/bg)'>Details</div>");
        Assert.Contains("<strong>candidate</strong>", html);
        Assert.Contains("https://example.invalid/document", html);
        Assert.Contains("noopener noreferrer", html);
        Assert.DoesNotContain("tracker.invalid", html);
        Assert.DoesNotContain("onerror", html, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("style=", html, StringComparison.OrdinalIgnoreCase);
    }

    [Theory]
    [InlineData("<script>alert(1)</script><p>Safe</p>")]
    [InlineData("<form action='https://outside.invalid'><input name='secret'></form><p>Safe</p>")]
    [InlineData("<svg><a href='javascript:alert(1)'>attack</a></svg><p>Safe</p>")]
    public void ActiveContentDoesNotSurviveIncomingHtmlDisplay(string source)
    {
        var html = IncomingMailContent.SafeHtml(source);
        Assert.Contains("Safe", html);
        foreach (var forbidden in new[] { "<script", "<form", "<svg", "javascript:", "outside.invalid" })
            Assert.DoesNotContain(forbidden, html, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void HtmlEntityEncodedJavascriptLinksAreRejected()
    {
        var html = IncomingMailContent.SafeHtml("<a href='java&#x73;cript:alert(1)' onclick='steal()'>Click</a>");
        Assert.DoesNotContain("href=", html, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("onclick", html, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("Click", html);
    }

    [Theory]
    [InlineData("../../salary.pdf", "salary.pdf")]
    [InlineData("C:\\Users\\employee\\salary.pdf", "salary.pdf")]
    [InlineData("name\r\n.pdf", "name.pdf")]
    [InlineData("", "attachment.pdf")]
    public void ImportedFilenamesCannotEscapeStorageOrInjectDisplayLines(string input, string expected)
        => Assert.Equal(expected, IncomingMailContent.SafeFileName(input, "attachment.pdf"));

    [Fact]
    public async Task MimeDecodingStopsAtItsMemoryLimit()
    {
        await using var bytes = new IncomingMailContent.BoundedMemoryStream(4);
        await bytes.WriteAsync(new byte[] { 1, 2, 3, 4 });
        await Assert.ThrowsAsync<IncomingMailFileRejectedException>(async () => await bytes.WriteAsync(new byte[] { 5 }));
        Assert.Equal(4, bytes.Length);
    }

    [Theory]
    [InlineData(143, SecureSocketOptions.StartTls)]
    [InlineData(993, SecureSocketOptions.SslOnConnect)]
    public void IncomingMailNeverFallsBackToUnencryptedTransport(int port, SecureSocketOptions expected)
        => Assert.Equal(expected, NotificationRepository.ImapSocketOptions(port));

    [Fact]
    public void RawMailboxAccessDoesNotBecomeAClientScopedSettingsPrivilege()
    {
        var admin = new AuthUser { Id = 4, IsActive = true, Permissions = ["settings.manage"], ClientAccessMode = "Legacy" };
        Assert.True(NotificationRepository.CanReadCompanyMailbox(admin));
        admin.ClientAccessMode = "Selected";
        Assert.False(NotificationRepository.CanReadCompanyMailbox(admin));
        admin.ClientAccessMode = "Unrestricted"; admin.ClientId = 55;
        Assert.False(NotificationRepository.CanReadCompanyMailbox(admin));
        admin.ClientId = null; admin.Permissions = ["recruitment.offer.issue"];
        Assert.False(NotificationRepository.CanReadCompanyMailbox(admin));
    }
}
