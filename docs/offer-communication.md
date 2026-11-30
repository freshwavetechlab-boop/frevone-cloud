# Offer email communication

Talent Acquisition uses the existing Communication email composer and conversation components for both employee-list offers and pipeline offers. The recipient stays bound to the selected candidate. Cc/Bcc, saved email templates, subject, rich text, secured attachments and replies use the shared Communication infrastructure.

## Apply the additive migration

Run from the checked-out application directory using the deployment's configured connection string:

```powershell
Set-Location D:\FrevOHRMS\hrms
dotnet run --project .\Payroll.API\Payroll.API.csproj --no-launch-profile -p:UseAppHost=false -- prod --migrate-recruitment-offer-mail
```

For an already published deployment, run from its application directory:

```powershell
dotnet .\Payroll.API.dll prod --migrate-recruitment-offer-mail
```

This command prepares the shared Communication schema, adds candidate/offer context and mail receipt fields, and imports existing durable offer email queue receipts into conversations. It exits before starting the web host or background workers. It does not send mail, regenerate released letters, change approval status or run the general payroll migration. Re-running it imports only receipts that do not already have a Communication message.

Existing global Communication attachment configuration is reused. No client-specific attachment master or separate messaging module is created.

## User flow

1. Open **Offers & Pre-boarding** or **Employee lists & offer letters** and select the required offers.
2. Open the email action. Add **Cc/Bcc** if needed, choose a saved message or edit the subject/body, and add optional files. Each selected candidate receives a separate email.
3. Choose the documents to request and their mandatory settings, then confirm sending. The server adds the secure candidate document-upload link. Native pipeline offers also retain their review/respond link.
4. Open **Conversation** on the offer to see the sent messages and their original attachments, delivery state and replies. Follow-up replies use the same thread and attachment service.

Pipeline drafts that require approval show **Submit for approval** first. They collect the email details after approval, when **Release** will actually send. Drafts whose existing policy permits direct release show the email composer immediately. Loading or failing to resolve that policy prevents submission.

The release request also carries the expected approval requirement. If that requirement changes before the server resolves the workflow, the action stops and asks the user to reopen the dialog; it does not silently send a message from an approval-only screen or discard a composed message into approval.

## Native API and delivery behavior

- `GET /api/recruitment/offers/{id}/release-intent` reads the existing global/pipeline/variance approval policy without changing the offer.
- `POST /api/recruitment/offers/{id}/status` retains the existing approval/release flow and accepts optional `compose: { cc, bcc, subject, body, draftId }` alongside the existing document selections.
- `GET /api/recruitment/offers/{id}/conversation?clientId={clientId}` reads the shared conversation.
- `POST /api/recruitment/offers/{id}/conversation/reply?clientId={clientId}` sends a shared conversation reply.

These endpoints require offer-issue permission and verify the exact native offer through the existing client and pipeline-stage access rules. Shared attachment drafts remain bound to their client and creator.

The employee-list flow uses `/api/recruitment/document-roster/mail-compose`, `/mail-drafts`, and `/rows/{id}/conversation` (with `/reply` for follow-ups), each with the selected `clientId`. Its existing `/mail-jobs` send request accepts the same `compose` object. Conversation reads and attachment previews verify the exact roster row and permitted work location. Existing employee conversations remain under their original employee permissions.

On native release, the candidate queue, lifecycle delivery reservation, current offer PDF, additional draft attachments, Communication message and draft consumption commit together. An uncertain response can be retried without creating another candidate email. Cc/Bcc and custom candidate text apply only to the candidate message; existing internal stakeholder notifications retain their own recipients and text.

History backfill imports original queue subjects, bodies, recipients, timestamps and status. It does not attach a newer PDF to an older message or create a send that never happened. Internal stakeholder notices are excluded from candidate conversations.

For a bulk send, **To** remains one candidate per email. Common Cc/Bcc addresses receive a copy of each selected offer; review those addresses before sending. The released offer PDF is included automatically and cannot be removed in the composer. Optional files use the existing secured Communication attachment configuration.

## Shared mail workspace

**SMTP and IMAP stay together in the existing Channels → Email / SMTP & IMAP configuration card.** Save both with its existing **Save email settings** action. Connection testing, sync status and errors belong to that same email configuration. Mail viewers contain no host, username or password form.

- **Employee Communication → Mailbox** opens the shared company mailbox for an unrestricted account with `settings.manage`.
- The existing email-settings **Mailbox** tab opens the same workspace.
- **Offers → Conversation** and the employee-list mail icon open the same component through an adapter restricted to that exact offer/row, client, location and pipeline access. Initial offer release retains its existing approval, released PDF and document-request rules.

The workspace provides Inbox, Sent, Outbox, saved Drafts and Archived messages; full email threads; Reply, Reply All and Forward; To/Cc/Bcc; secured attachments; search, date/status filters, pagination, read/unread and stars. Forwarded originals are separate draft references: removing one does not delete the source file. An uncertain send reuses the same saved draft and request ID.

To/Cc/Bcc share the same email suggestion input. Suggestions include permitted system contacts and previously used addresses, with manual typing/pasted lists available even when lookup fails. Offer conversations use their exact record adapter; initial offer copies use the selected client's authorized directory. A scoped lookup never falls back to the company directory.

The notification bell lists unread, unarchived incoming emails using the existing per-user mailbox state. An unrestricted email administrator sees the company inbox; offer users see only mail linked to currently permitted client/location/pipeline records. Click a notice to open that exact email in the same MailWorkspace, including older mail outside page one. Reading or archiving a message removes its notice on refresh, without changing server IMAP flags. The feed is paginated and refreshes with the existing bell polling and actions-changed event.

Plain-text quoted history is rendered as safe nested quote blocks rather than literal `>` prefixes; incoming source text stays unchanged. Existing HTML remains sanitized. Reply/forward drafts use the same conversion, and outgoing plain-text alternatives preserve paragraphs, lists and actual link targets. Original sent emails are not rewritten or resent.

Folder counts use one envelope/state summary instead of repeatedly loading full message bodies. Message pagination fetches full summary details only for the selected page. If settings/counts fail, the message list remains usable and unknown counts show `—` with a Retry action, rather than showing false zero totals.

These formatting, suggestions, notification-feed and count fixes add no database tables or migrations. After the two migrations above have already succeeded, deploy/restart the updated API with the matching UI; do not rerun general payroll migrations for these fixes.

Inbox and the existing server Sent folder use the saved IMAP account with independent cursors. Initial sync imports the latest messages first, then fills older history in bounded batches while prioritizing new mail. Existing HRMS Sent copies are deduplicated by their actual Message-ID. Read/unread, stars and archive are HRMS preferences per user; the IMAP import opens folders read-only. An attachment blocked by the global file policy or a temporary storage error shows its status and reason, with **Retry files** available for an authorized message. Remote images and active HTML content are blocked in the mail viewer.

Apply the additive mailbox migration from the application checkout:

```powershell
Set-Location D:\FrevOHRMS\hrms
dotnet run --project .\Payroll.API\Payroll.API.csproj --no-launch-profile -p:UseAppHost=false -- prod --migrate-communication-mailbox
```

For a published deployment:

```powershell
dotnet .\Payroll.API.dll prod --migrate-communication-mailbox
```

The command prepares mail storage and imports existing message/thread associations without sending email. Apply the offer-email migration above as well when upgrading from a version that predates offer CC/BCC. Restart the updated API and deploy the matching UI after migration.

Other module interfaces reuse `MailWorkspace` with an explicit, memoized `MailWorkspaceAdapter`. They must supply their own authorized server scope; a failed scoped request never falls back to the company inbox. The shared mailbox API does not expose or duplicate email credentials.
