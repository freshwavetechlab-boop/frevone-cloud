# Shared Agentic mode

`AgenticModeProvider` lives in the application shell. A module registers a scoped task with
`useRegisterAgenticAction({ id, title, description, disabled, run })`; cleanup removes that
task when its module/client context changes. The shell button discovers registered tasks.
Keep IDs unique within a mounted workspace and register only tasks the current user can use.

`AgenticAssistant` is independent of recruitment and API routes. Its typed questions support
choices, Other/free text, searchable choices, text, numbers, conditional steps and at most
two inputs per question. It freezes accepted defaults, supports optional skipping, and ends
with a read-only review before `onComplete` executes the module's handler.

The first adapter is `RecruitmentOfferSetupAssistant`. It collects answers before import,
retains the successful import receipt, then prepares the pipeline and grouped hiring records.
A retry reuses saved IDs; it does not automatically repeat an uncertain import. Optional
setup failures expose profiles-only save and explicit refresh of saved hiring choices.

AI suggestions use `/api/agentic/suggestions` and the existing active provider/admission/usage
layer. Its module allowlist and authorization are server-owned. Models can suggest bounded
names and draft text, never record IDs, staffing counts, approvals, publication or executable
actions. A new module needs its own authorized context adapter and domain save APIs; adding
a question to this shared UI does not grant permission to write any business record.

Reuse the existing Frevo drawer and design tokens. Keep source data and confirmed answers
separate from late AI suggestions, show partial outcomes accurately, and verify keyboard,
small-screen scrolling, duplicate submission and client-switch behavior for every adapter.

## Talent Acquisition journey

`RecruitmentAgenticProvider` hosts one conversation for the selected client. Starting a task
creates an inline workflow session; it does not navigate, open a native editor or close the
chat. The normal Talent Acquisition screens remain available independently.

`InlineRecruitmentWorkflow` runs the question workflows in `workflows/`. Each `ctx.ask()`
awaits one typed answer inside `AgenticChat`: a choice, text, number, date, file, multiple
records or a read-only review. Parsed values prefill subsequent questions and can be edited
before saving. Native JD/resume parsers, AI flags, validation helpers, attachment services,
ATS, interview, approval, mail, offer and employee APIs are reused. The chat adds no API
routes or tables. Pipeline creation, including custom stages, also stays in the conversation.

Number questions use a native numeric input with domain min/max/precision checks before
resolving an answer. They retain invalid edits rather than clamping them on blur or sending
a previous prefilled value. Use `suggestions` for meaningful numeric presets; keep a custom
entry available. Stage-name questions use native stage suggestions plus an explicit custom
name, and stage purposes use the existing allowed choices.

Every question also receives contextual guidance from `inlineQuestionGuidance`: an input
hint, format examples and suitable editable answer suggestions. It uses the current client,
the current value and answers already confirmed in that workflow. A suggestion only fills
the input; Send remains explicit. Record choices come from the actual allowed options, and
personal data, amounts and evidence use verified values or format examples. File and review
guidance cannot manufacture an upload or confirm a decision. Authors can set `guidance` on
an `InlineQuestion` to provide more specific wording and validated presets.

The initial conversation checks the client's actual published process and saved progress
before recommending the next question. It offers existing bulk actions in their relevant
branches. Suggestions do not select an arbitrary candidate, approve a pending task or
replace required evidence. Every final mutation follows an explicit in-chat review.

An inline session owns its question IDs and client scope. Duplicate/stale answers cannot
resolve the next question, rerenders do not rerun a save, and a client change cancels pending
questions. Pause stops the session. Closing the outer chat preserves an active session for
reopening. A failed or uncertain mutation is never retried automatically; partial outcomes
and outstanding approvals remain visible as pending.

Confirmed task receipts notify the existing client-scoped readers through
`useRecruitmentRefresh`. Readers defer while ordinary forms contain edits; refreshes do
not remount those forms. The pipeline's chat refresh explicitly disables its ordinary
automatic-start behavior, so refreshing a list cannot create a hiring case.

Legacy ordinary-screen adapters use `useRecruitmentAgenticTask({ id, clientId, enabled, ready, run })`.
`choose` returns an explicit authorized record choice; `complete` accepts a real success
receipt plus native IDs; `cancel` never marks the step complete. Use the optional third
argument `{ suggestNext: false }` when approval, evidence or other prerequisites remain.
Parser prefill, background autosave and assigning an approver are not final-decision receipts.

Selection is local to the current user/client session. Client/permission changes invalidate
pending questions and delayed callbacks. Changing the source candidate/application clears
its old downstream interview/offer IDs. Bulk resume receipts do not select the first person.
New adapters must preserve native confirmations, approver ownership, failure/retry behavior
and review eligibility; the guide cannot make an unauthorized or incomplete action valid.
New chat tasks belong in the inline workflow dispatcher, not in a route or native-form launcher.

## Browser recovery and employee import review

The browser runner uses `createInlineResumeControllerAsync`. Small checkpoints keep the
existing local journal format; larger checkpoints and quota failures use scoped IndexedDB
recovery. Payroll chat/task locators have their own scoped recovery manifests, and must
finish restoring before a saved task starts. No unrelated browser records are cleared.
Files remain metadata-only and must be reattached after reload.

Question drafts and reads can remain available in the current tab when persistence fails.
Server mutations still require a durable write-ahead checkpoint. An uncertain request is
never replayed automatically, and losing receipt storage after a successful request does
not turn that success into a fresh write. Memory-only progress shows a save/recovery notice.

Employee import mapping reports source rows as **loaded**, not ready merely because they
exist. Its Review button, click handler and visible prerequisite message share one readiness
rule. Each explicit reopen mounts a fresh mapper; AI, required-field, template and effective
date checks still apply. Blank cells, explicit zero amounts and the final import confirmation
retain their existing behavior. Browser re-upload and blank-preservation checks must be
reported separately from source review; a disabled Review gate cannot be attributed to
journal quota without evidence.
