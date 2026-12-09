# Forgot / reset application tracking PIN

## Candidate steps

Open the employer's careers page, choose **Track your application**, then **Forgot / reset tracking PIN**.
Enter the APP reference and the email used for that application. If they match, a code is sent to the registered email address.
Enter the email code, choose a new six-digit tracking PIN and confirm it. Return to tracking sign-in and use the APP reference with the new PIN.

A reset request does not change the current PIN. A successful reset replaces the PIN for the candidate's applications with that employer, clears tracking login lockouts and revokes the candidate's previous tracking sessions for that employer. It does not change the application, ATS result or hiring stage. The reset is recorded in the HR activity history without the code or PIN.

## Deployment

Deploy both API and UI. Run the focused additive migration once against the configured database:

```powershell
dotnet Payroll.API.dll prod --migrate-tracking-pin-reset --Database:AutoMigrate=false --BackgroundWorkers:Enabled=false --EngineHistory:Enabled=false --EngineActivity:Enabled=false --LocalLlmLearning:Enabled=false
```

Alternatively, apply `Payroll.API/Database/Migrations/20261208_tracking_pin_reset.sql`. Both create only `recruitment_tracking_pin_resets` when absent. The normal explicit database setup also includes the table. No request runs DDL, and auto-migration need not be enabled. Existing PINs are preserved by schema installation.

The feature uses existing SMTP configuration and `NotificationRepository.SendDirectAsync`, like application verification emails. Outbound delivery must be enabled on the serving API; no new SMTP setting or template is required. If the schema is missing, public responses show a plain temporary-unavailability message. SMTP failure does not expose provider details or reveal whether the submitted identity exists; operators can inspect normal notification delivery records.

## Security behavior

- The request response is the same for matching and unknown reference/email combinations. Unknown requests still count toward rate limits.
- A reset token is random and is hashed with a reset-specific purpose. Email code hashes are also bound to that token. Application OTPs and tracking tokens cannot substitute for reset proof.
- Codes expire in ten minutes, allow five wrong attempts, and are consumed on success. Resending invalidates the previous request for the same employer/email. Requests require a 60-second pause and are limited to five per email and fifty per connecting IP over fifteen minutes. IPs are hashed; no untrusted forwarded header is used.
- Confirmation checks the exact posting link, client, application, candidate subject and current registered email. PIN update, reset consumption, session revocation and HR audit are one transaction.
- Successful reset synchronizes linked portal identities for the same candidate/client; it does not affect another client's PIN or sessions.
- New PINs and codes are never returned by the API or stored in browser storage. The reset code is emailed; the chosen PIN is not.

Automated tests cover input/proof/expiry policies and candidate UI interactions. Live SMTP delivery and an actual candidate reset require a deliberate end-to-end test with a controlled test account.
