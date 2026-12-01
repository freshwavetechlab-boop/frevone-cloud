using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public class MailBodyFormattingTests
{
    private const string Acceptance = "Thank you. I accept the offer.\r\n\r\nOn Thu, Nov 19, 2026 GA Digital HRMS <mailbox@example.invalid> wrote:\r\n> Dear Candidate,\r\n>\r\n> Offer reference: *GAD/HR/2026/SYNTHETIC*\r\n> Please upload the documents.\r\n>> Earlier quoted message";

    [Fact]
    public void PlainOnlyAcceptanceRendersItsEmailHistoryAsNestedQuotes()
    {
        var html = IncomingMailContent.PlainTextHtml(Acceptance);
        Assert.Contains("<div>Thank you. I accept the offer.</div>", html);
        Assert.Contains("<blockquote><div>Dear Candidate,</div>", html);
        Assert.Contains("<strong>GAD/HR/2026/SYNTHETIC</strong>", html);
        Assert.Contains("<blockquote><div>Earlier quoted message</div></blockquote></blockquote>", html);
        Assert.DoesNotContain("&gt; Dear Candidate", html);
        Assert.DoesNotContain("*GAD/HR", html);
    }

    [Fact]
    public void ComparisonsAndTheCandidatesOwnAsterisksStayLiteral()
    {
        const string text = "I *accept* subject to CTC > 50000.\n> 5 years\n> 10 percent\n>5 is a comparison\n2 * 3 * 4";
        var html = IncomingMailContent.PlainTextHtml(text);
        Assert.DoesNotContain("<blockquote>", html);
        Assert.DoesNotContain("<strong>", html);
        Assert.Contains("I *accept* subject to CTC &gt; 50000.", html);
        Assert.Contains("&gt; 5 years", html);
        Assert.Contains("&gt;5 is a comparison", html);
        Assert.Contains("2 * 3 * 4", html);
    }

    [Fact]
    public void PlainHistoryCannotIntroduceHtmlOrMarkdownLinks()
    {
        const string text = "On Thursday someone wrote:\n> Hello\n> *<script>alert(1)</script>*\n> [open](javascript:alert(1))";
        var html = IncomingMailContent.PlainTextHtml(text);
        Assert.DoesNotContain("<script>", html);
        Assert.DoesNotContain("href=", html);
        Assert.Contains("&lt;script&gt;", html);
        Assert.Contains("[open](javascript:alert(1))", html);
    }

    [Fact]
    public void WrappedReplyHeadersStillRecognizeQuotedHistory()
    {
        var html = IncomingMailContent.PlainTextHtml("Accepted.\n\nOn Thu, Nov 19, 2026 GA Digital HRMS\n<mailbox@example.invalid> wrote:\n> Dear Candidate,");
        Assert.Contains("<blockquote><div>Dear Candidate,</div></blockquote>", html);
    }

    [Fact]
    public void ComparisonAtTheStartOfQuotedContentDoesNotBecomeAnotherQuoteLevel()
    {
        var html = IncomingMailContent.PlainTextHtml("On Thursday someone wrote:\n> >5 years of experience\n> Salary > 50000");
        Assert.Contains("<blockquote><div>&gt;5 years of experience</div>", html);
        Assert.Contains("Salary &gt; 50000", html);
        Assert.Equal(1, html.Split("<blockquote>", StringSplitOptions.None).Length - 1);
    }

    [Theory]
    [InlineData("Reply")]
    [InlineData("ReplyAll")]
    [InlineData("Forward")]
    public void MailDraftRepliesStartEmptyAndForwardKeepsPlainHistoryFormatting(string mode)
    {
        var source = new CommunicationMailboxMessage { Direction = "Inbound", FromAddress = "candidate@example.invalid",
            ToAddresses = ["mailbox@example.invalid"], Subject = "Acceptance", BodyText = Acceptance,
            DateUtc = new DateTime(2026, 11, 20, 10, 0, 0, DateTimeKind.Utc) };
        var draft = CommunicationRepository.MailboxDraftDefaults(mode, source, "mailbox@example.invalid");
        if (mode == "Forward")
        {
            Assert.Contains("<strong>GAD/HR/2026/SYNTHETIC</strong>", draft.Body);
            Assert.DoesNotContain("&gt; Dear Candidate", draft.Body);
        }
        else Assert.Empty(draft.Body);
        Assert.Equal(Acceptance, source.BodyText);
    }

    [Fact]
    public void PlainAlternativeKeepsParagraphsListsLinksAndQuotedHistoryReadable()
    {
        const string html = "<p>Dear Candidate,</p><p>Your offer is ready.</p><ol><li>PAN</li><li>Aadhaar</li></ol><p><a href='https://example.invalid/candidate-documents/token'>Upload documents</a></p><blockquote><p>Earlier message</p><blockquote><p>Older message</p></blockquote></blockquote>";
        var plain = IncomingMailContent.PlainText(html);
        Assert.Contains("Dear Candidate,\nYour offer is ready.", plain);
        Assert.Contains("1. PAN\n2. Aadhaar", plain);
        Assert.Contains("Upload documents (https://example.invalid/candidate-documents/token)", plain);
        Assert.Contains("> Earlier message\n>> Older message", plain);
        Assert.DoesNotContain("<blockquote>", plain);
    }
}
