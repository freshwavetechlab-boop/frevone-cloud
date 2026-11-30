LOCAL ONLY - Offer Communication and Mail Workspace UI QA
Start: node tools/test-offer-communication-ui.mjs
Reusable mail workspace (75 messages, injected browser-memory adapter): http://127.0.0.1:5193/mail-workspace
Offer composer: http://127.0.0.1:5193/offer-communication
Uncertain response: http://127.0.0.1:5193/offer-communication?uncertain=1
Read-only offer API state: http://127.0.0.1:5193/__fixture/state
Mail workspace payloads: use the Read-only local payloads button on that page.
Sample attachment: D:\FrevOHRMS\hrms\outputs\offer-communication-20261128\LOCAL-extra-attachment.pdf
Only fake @example.invalid recipients. All requests use fixture memory; no SMTP, database, or upstream API.
Stop: Ctrl+C in the serving terminal (or terminate only this fixture process after verifying its command line).
