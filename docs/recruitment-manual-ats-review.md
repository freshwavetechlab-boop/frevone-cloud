# Manual review when ATS is unavailable

In Talent Acquisition > Applications, a recruitment administrator can use **Approve without ATS** beside **Review decision** when an application has no current ATS score.

1. Open the uploaded resume and compare it with the approved role/JD.
2. Select **Approve without ATS**, confirm that the resume and all mandatory requirements were reviewed, and record supporting evidence. Explicitly explain any eligibility exceptions in the reason (15-800 characters).
3. Save the approval. Then use **Review decision > Move to Interview** and save the decision. Normal stage permissions, documents, interview rounds and approval workflows still apply.
4. **Review manual approval** shows who approved it and why, and allows withdrawal with a reason.

Saving or withdrawing requires `recruitment.manage` or `settings.manage` and the user's existing client, location and stage access. The approval is a separate HR activity event with actor, timestamp, reason and a context fingerprint. It does not create an ATS assessment, change a score or rewrite candidate facts.

The approval applies to the current application, attached resume, candidate record and role/JD. Changes to that context invalidate it; vacancy counter changes do not. A current ATS score restores normal eligibility and cutoff checks. For an existing score, use **Review eligibility** and the existing score override instead.

Manual approval substitutes only for the ATS/eligibility gate, explicit ATS score transition rules and blocking `RUN_ATS_SCORE` actions. It does not mark those automated actions completed, skip unrelated requirements or move the candidate automatically.

No database migration is required; the approval uses the existing HR activity audit table. Creating or testing this feature does not approve any existing candidate automatically.
