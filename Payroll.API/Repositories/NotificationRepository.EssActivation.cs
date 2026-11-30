using Dapper;
using MailKit.Net.Smtp;
using MailKit.Security;
using MimeKit;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class NotificationRepository
{
    // Authentication secrets must never enter notification_queue, templates or logs.
    // The message exists only in memory and in the sender/recipient mailboxes.
    internal async Task SendEssActivationCodeAsync(string email, string code, CancellationToken cancellationToken)
    {
        if (DeliverySuppressed) throw new InvalidOperationException("Authentication email delivery is unavailable.");
        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var setting = await db.QuerySingleOrDefaultAsync<NotificationSmtpSetting>(
            new CommandDefinition("SELECT * FROM notification_smtp_settings WHERE Id=1", cancellationToken: cancellationToken));
        if (setting is null || !setting.IsEnabled || setting.DeliveryPaused || string.IsNullOrWhiteSpace(setting.Host)
            || setting.Port is < 1 or > 65535 || !MailboxAddress.TryParse(setting.FromEmail, out var from)
            || !MailboxAddress.TryParse(email, out var recipient))
            throw new InvalidOperationException("Authentication email delivery is unavailable.");

        var message = new MimeMessage();
        message.From.Add(new MailboxAddress(setting.FromName ?? "", from.Address));
        message.To.Add(recipient);
        message.Subject = "Your ESS email verification code";
        message.Body = new BodyBuilder
        {
            TextBody = $"Your ESS verification code is {code}. It expires in 10 minutes. Do not share this code. If you did not request it, ignore this email.",
            HtmlBody = $"<p>Your ESS verification code:</p><p style=\"font-size:28px;font-weight:700;letter-spacing:5px\">{code}</p><p>It expires in 10 minutes. Do not share this code.</p><p>If you did not request it, ignore this email.</p>"
        }.ToMessageBody();

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(30));
        using var smtp = new SmtpClient { Timeout = 30000 };
        var security = setting.EnableSsl
            ? setting.Port == 465 ? SecureSocketOptions.SslOnConnect : SecureSocketOptions.StartTls
            : SecureSocketOptions.None;
        await smtp.ConnectAsync(setting.Host.Trim(), setting.Port, security, timeout.Token);
        if (!string.IsNullOrWhiteSpace(setting.UserName))
            await smtp.AuthenticateAsync(setting.UserName, setting.Password, timeout.Token);
        await NotificationMailDelivery.SendAsync(setting, message,
            async token => { await smtp.SendAsync(message, token); }, timeout.Token,
            sentCopyTimeout: TimeSpan.FromSeconds(5));
        // An SMTP-accepted message remains sent even if disconnect or Sent-copy archival fails.
        try { await smtp.DisconnectAsync(true, timeout.Token); }
        catch { }
    }
}
