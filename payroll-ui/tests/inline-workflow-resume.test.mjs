import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url), ts = require('typescript'), root = fileURLToPath(new URL('../src/components/agentic/', import.meta.url)), cache = new Map()
function load(path) {
  if (cache.has(path)) return cache.get(path)
  const exported = {}; cache.set(path, exported)
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  new Function('exports', 'require', code)(exported, name => { const local = resolve(dirname(path), `${name}.ts`); return existsSync(local) ? load(local) : require(name) })
  return exported
}
const { createInlineResumeController } = load(resolve(root, 'inlineResumeController.ts'))
const { createInlineJournal, saveInlineJournal, loadInlineJournal, inlineJournalStorageKey } = load(resolve(root, 'inlineWorkflowJournal.ts'))
const identity = { scope: 'synthetic-user42', clientId: 7, conversationId: 'conversation1', task: 'pipeline-setup', sessionId: 'runtime1' }
const memory = () => { const data = new Map(); return { data, getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) } }
const name = { kind: 'text', title: 'What is this process called?' }
const count = { kind: 'number', title: 'How many stages?', min: 0, max: 100, precision: 0 }
const review = { kind: 'review', title: 'Review these exact records.', rows: [{ label: 'Record', value: 42 }] }
function enter(controller, question, value) { const prepared = controller.prepare(question); assert.equal(prepared.replay, false); controller.answer(prepared.key, prepared.ordinal, prepared.question, value); return prepared }

test('Keep answers after a rejected offer save retains CTC/dates but requires fresh review before retry', async () => {
  const storage = memory(), first = createInlineResumeController(storage, identity)
  const ctc = { kind: 'number', title: 'Annual CTC', min: 0 }, joining = { kind: 'date', title: 'Joining date' }, expiry = { kind: 'date', title: 'Expiry date' }
  enter(first, ctc, 420000); enter(first, joining, '2026-12-15'); enter(first, expiry, '2026-12-10'); enter(first, review, 'confirm')
  await first.operation('Saving offer draft', async () => ({ ok: false, error: 'Setup is not ready' }))
  enter(first, { kind: 'choice', title: 'Retry or keep answers?', choices: [{ value: 'pause', label: 'Keep answers' }] }, 'pause')
  first.retainForRetry()
  const resumed = createInlineResumeController(storage, identity)
  assert.equal(resumed.prepare(ctc).value, 420000); assert.equal(resumed.prepare(joining).value, '2026-12-15'); assert.equal(resumed.prepare(expiry).value, '2026-12-10')
  const confirmation = resumed.prepare(review); assert.equal(confirmation.replay, false)
  resumed.answer(confirmation.key, confirmation.ordinal, review, 'confirm')
  let writes = 0
  assert.equal((await resumed.operation('Saving offer draft', async () => { writes++; return { ok: true, data: { id: 23 } } })).ok, true)
  assert.equal(writes, 1)
})

test('Cancel at a validation failure then History/Resume requires confirmation and can retry the unchanged policy draft once', async () => {
  const storage = memory(), first = createInlineResumeController(storage, identity)
  enter(first, name, 'Synthetic attendance policy'); enter(first, review, 'confirm')
  await first.operation('Saving the reviewed attendance policy', async () => ({ ok: false, status: 400, data: null, error: '8 employees invalid' }))
  const failedQuestion = { kind: 'choice', title: 'Keep these answers and check saved records?', choices: [{ value: 'pause', label: 'Keep answers' }] }
  first.prepare(failedQuestion)
  // Cancel unmounts the runner and calls pause(), rather than retainForRetry().
  first.pause()
  const resumed = createInlineResumeController(storage, identity)
  assert.equal(resumed.prepare(name).replay, true); assert.equal(resumed.prepare(review).replay, true)
  assert.equal(resumed.needsConfirmation('Saving the reviewed attendance policy'), true)
  let writes = 0
  assert.equal(writes, 0, 'opening History/Resume alone must not repeat a write')
  resumed.confirmContinuation()
  assert.equal((await resumed.operation('Saving the reviewed attendance policy', async () => { writes++; return { ok: true, status: 200, data: { id: 12 } } })).data.id, 12)
  assert.equal(writes, 1)
  const again = createInlineResumeController(storage, identity)
  again.prepare(name); again.prepare(review)
  assert.equal(again.needsConfirmation('Saving the reviewed attendance policy'), false)
  await again.operation('Saving the reviewed attendance policy', async () => { writes++; throw Error('Do not repeat a confirmed policy update') })
  assert.equal(writes, 1)
})

test('known validation rejections explain the needed confirmation instead of claiming a successful prior save', async () => {
  const storage = memory(), first = createInlineResumeController(storage, identity)
  enter(first, review, 'confirm')
  await first.operation('Save policy', async () => ({ ok: false, status: 400, error: 'Invalid scope' })); first.pause()
  const resumed = createInlineResumeController(storage, identity); resumed.prepare(review)
  await assert.rejects(resumed.operation('Save policy', async () => { throw Error('Must not run before confirmation') }), /was rejected.*Confirm the reviewed action again/)
})

test('a returned timeout, unreadable success or server failure remains uncertain even after manual confirmation', async () => {
  for (const status of [0, 200, 408, 500, 503]) {
    const storage = memory(), first = createInlineResumeController(storage, identity)
    enter(first, review, 'confirm')
    await first.operation('Save policy', async () => ({ ok: false, status, data: null, error: 'Synthetic unconfirmed outcome' })); first.pause()
    const resumed = createInlineResumeController(storage, identity); resumed.prepare(review)
    assert.equal(resumed.needsConfirmation('Save policy'), false)
    resumed.confirmContinuation()
    await assert.rejects(resumed.operation('Save policy', async () => { throw Error('Must not repeat an uncertain write') }), /not confirmed.*saved record/)
  }
})

test('a newly returned unknown mutation outcome also blocks another review loop or action in the same open run', async () => {
  const storage = memory(), first = createInlineResumeController(storage, identity); let writes = 0
  enter(first, review, 'confirm')
  await first.operation('Save policy', async () => { writes++; return { ok: false, status: 0, error: 'Connection was lost after sending' } })
  assert.throws(() => first.prepare(review), /could not be confirmed/)
  await assert.rejects(first.operation('Save policy', async () => { writes++; return { ok: true } }), /could not be confirmed/)
  assert.equal(writes, 1)
  const entry = loadInlineJournal(storage, identity).journal.entries.find(row => row.kind === 'operation')
  assert.equal(entry.status, 'uncertain')
})

test('a returned unknown read outcome can still be refreshed without blocking the guided conversation', async () => {
  const storage = memory(), first = createInlineResumeController(storage, identity)
  await first.operation('Read policies', async () => ({ ok: false, status: 0, error: 'Read timed out' }), { readOnly: true })
  enter(first, name, 'Fresh explicit answer')
  assert.deepEqual(await first.operation('Read policies', async () => ({ ok: true, data: [] }), { readOnly: true }), { ok: true, data: [] })
})

test('resume refreshes record reads while retaining parser prefill and confirmed writes', async () => {
  const storage = memory(), first = createInlineResumeController(storage, identity)
  await first.operation('Checking current offers', async () => ({ ok: true, data: [] }), { readOnly: true })
  await first.operation('Parsing resume document', async () => ({ ok: true, data: { title: 'Reviewed title' } }), { readOnly: true })
  const resumed = createInlineResumeController(storage, identity); let reads = 0
  assert.deepEqual(await resumed.operation('Checking current offers', async () => { reads++; return { ok: true, data: [{ id: 23 }] } }, { readOnly: true }), { ok: true, data: [{ id: 23 }] })
  assert.deepEqual(await resumed.operation('Parsing resume document', async () => { throw new Error('Parser must not repeat') }, { readOnly: true }), { ok: true, data: { title: 'Reviewed title' } })
  assert.equal(reads, 1)
})

test('component draft snapshots keep the starting choices stable after a reviewed master was created, while ordinary reads still refresh', async () => {
  const storage = memory(), first = createInlineResumeController(storage, identity)
  await first.operation('Read component journey starting records', async () => ({ ok: true, data: { salaryComponents: [] } }), { readOnly: true, cacheRead: true })
  enter(first, name, 'Telephone Allowance')
  await first.operation('Create reviewed component master TELEPHONE', async () => ({ ok: true, data: { id: 71, code: 'TELEPHONE' } }))
  const resumed = createInlineResumeController(storage, identity)
  const snapshot = await resumed.operation('Read component journey starting records', async () => { throw Error('Do not reinterpret a partly completed component draft using its own newly created master') }, { readOnly: true, cacheRead: true })
  assert.deepEqual(snapshot.data.salaryComponents, [])
  assert.equal(resumed.prepare(name).value, 'Telephone Allowance')
  assert.equal((await resumed.operation('Create reviewed component master TELEPHONE', async () => { throw Error('Never create the confirmed master twice') })).data.id, 71)
})

test('reload replays confirmed answers including numeric zero and false without asking them again', () => {
  const storage = memory(), first = createInlineResumeController(storage, identity)
  enter(first, name, 'Synthetic process'); enter(first, count, 0)
  enter(first, { kind: 'choice', title: 'Enabled?', choices: [{ value: 0, label: 'No' }, { value: 1, label: 'Yes' }] }, 0)
  // The journal codec also retains falsy generic values; current question validation remains authoritative.
  const draft = first.prepare({ kind: 'number', title: 'Optional amount', min: 0, required: false }); first.draft(draft.key, draft.question, 0)
  const next = createInlineResumeController(storage, identity)
  assert.equal(next.prepare(name).value, 'Synthetic process'); assert.deepEqual(next.prepare(count).value, 0)
  assert.equal(next.prepare({ kind: 'choice', title: 'Enabled?', choices: [{ value: 0, label: 'No' }, { value: 1, label: 'Yes' }] }).replay, true)
  const pending = next.prepare({ kind: 'number', title: 'Optional amount', min: 0, required: false })
  assert.equal(pending.replay, false); assert.equal(pending.value, 0)
})

test('unsent pending text edits persist, pause and reload at the same question', () => {
  const storage = memory(), first = createInlineResumeController(storage, identity)
  enter(first, name, 'Synthetic process')
  const q = { kind: 'text', title: 'Describe this process', required: false }, pending = first.prepare(q)
  first.draft(pending.key, q, 'Unsent description edited by the user'); first.pause()
  const resumed = createInlineResumeController(storage, identity)
  assert.equal(resumed.prepare(name).replay, true)
  const current = resumed.prepare(q); assert.equal(current.replay, false); assert.equal(current.value, 'Unsent description edited by the user')
})

test('confirmed operation results replay once without a second service invocation', async () => {
  const storage = memory(), first = createInlineResumeController(storage, identity); let saves = 0
  enter(first, name, 'Synthetic process'); enter(first, count, 0)
  const execute = async () => { saves++; return { id: 44, parsedFields: { summary: 'Saved parser prefill', currentCtc: 0, active: false } } }
  assert.equal((await first.operation('Save reviewed process', execute)).id, 44)
  first.prepare({ kind: 'file', title: 'Attach the original source', required: false })
  const resumed = createInlineResumeController(storage, identity); resumed.prepare(name); resumed.prepare(count)
  assert.deepEqual(await resumed.operation('Save reviewed process', execute), { id: 44, parsedFields: { summary: 'Saved parser prefill', currentCtc: 0, active: false } })
  assert.equal(saves, 1)
  assert.equal(resumed.prepare({ kind: 'file', title: 'Attach the original source', required: false }).replay, false)
})

test('confirmed successful204 is replayed and never mistaken for an unsaved operation', async () => {
  const storage = memory(), first = createInlineResumeController(storage, identity); let writes = 0
  const execute = async () => { writes++; return undefined }
  await first.operation('Approve assigned task', execute)
  const resumed = createInlineResumeController(storage, identity)
  assert.equal(await resumed.operation('Approve assigned task', execute), undefined); assert.equal(writes, 1)
})

test('refresh while a write is running blocks another invocation instead of automatically retrying', async () => {
  const storage = memory(), first = createInlineResumeController(storage, identity); let release, writes = 0
  const inFlight = first.operation('Queue offer emails', () => { writes++; return new Promise(resolve => { release = resolve }) })
  const resumed = createInlineResumeController(storage, identity)
  await assert.rejects(resumed.operation('Queue offer emails', async () => { writes++; return { id: 2 } }), /not confirmed.*will not be sent again/)
  assert.equal(writes, 1)
  release({ id: 1 }); await inFlight
})

test('failed uncertain write blocks the current run and all later reload attempts', async () => {
  const storage = memory(), first = createInlineResumeController(storage, identity); let writes = 0
  const execute = async () => { writes++; throw new Error('Connection lost after sending') }
  await assert.rejects(first.operation('Release letter', execute), /Connection lost/)
  await assert.rejects(first.operation('Release letter', execute), /could not be confirmed/)
  const resumed = createInlineResumeController(storage, identity)
  await assert.rejects(resumed.operation('Release letter', execute), /not confirmed/); assert.equal(writes, 1)
})

test('changed evidence never replays an old review confirmation or silently mutates the prior target', async () => {
  const storage = memory(), first = createInlineResumeController(storage, identity)
  enter(first, review, 'confirm'); await first.operation('Approve record', async () => ({ id: 42 }))
  const resumed = createInlineResumeController(storage, identity), changed = { ...review, rows: [{ label: 'Record', value: 99 }] }
  const pending = resumed.prepare(changed); assert.equal(pending.replay, false)
  resumed.answer(pending.key, pending.ordinal, changed, 'confirm')
  await assert.rejects(resumed.operation('Approve record', async () => { throw new Error('MUST NOT RUN') }), /different reviewed answers/)
})

test('a changed or removed choice is reviewed again even when the question title is unchanged', () => {
  const storage = memory(), first = createInlineResumeController(storage, identity)
  enter(first, { kind: 'choice', title: 'Which candidate?', choices: [{ value: 1, label: 'Synthetic one' }] }, 1)
  const resumed = createInlineResumeController(storage, identity)
  const current = resumed.prepare({ kind: 'choice', title: 'Which candidate?', choices: [{ value: 2, label: 'Synthetic two' }] })
  assert.equal(current.replay, false)
})

test('reattached original File restores cached parsed review and never repeats its confirmed parser operation', async () => {
  const storage = memory(), first = createInlineResumeController(storage, identity), question = { kind: 'file', title: 'Upload the candidate resume', accept: '.pdf' }
  const original = new File(['Synthetic content'], 'synthetic.pdf', { type: 'application/pdf', lastModified: 123 })
  enter(first, question, original); let parses = 0
  await first.operation('Parse selected resume', async () => { parses++; return { firstName: 'Synthetic', annualCtc: 0, reviewed: false, file: original } }, { readOnly: true })
  const parsedName = { kind: 'text', title: 'Review the parsed first name' }, edited = first.prepare(parsedName)
  first.draft(edited.key, parsedName, 'Corrected synthetic first name')
  const resumed = createInlineResumeController(storage, identity), pending = resumed.prepare(question)
  assert.equal(pending.replay, false); assert.match(pending.question.description, /Reattach the original file.*parsed review/)
  const reattached = new File(['Synthetic content'], 'synthetic.pdf', { type: 'application/pdf', lastModified: 123 })
  resumed.answer(pending.key, pending.ordinal, pending.question, reattached)
  const cached = await resumed.operation('Parse selected resume', async () => { parses++; throw new Error('MUST NOT PARSE AGAIN') }, { readOnly: true })
  assert.equal(parses, 1); assert.equal(cached.file, reattached); assert.equal(cached.firstName, 'Synthetic'); assert.equal(cached.annualCtc, 0); assert.equal(cached.reviewed, false)
  assert.equal(resumed.prepare(parsedName).value, 'Corrected synthetic first name', 'an unsent parsed-field correction survives file reattachment and cached parser recovery')
})

test('a different file cannot automatically repeat a previously confirmed upload', async () => {
  const storage = memory(), first = createInlineResumeController(storage, identity), q = { kind: 'file', title: 'Upload source' }
  enter(first, q, new File(['Original'], 'source.pdf', { lastModified: 123 })); let uploads = 0
  await first.operation('Upload selected source', async () => { uploads++; return { publicId: 'saved-source' } })
  const resumed = createInlineResumeController(storage, identity), pending = resumed.prepare(q)
  resumed.answer(pending.key, pending.ordinal, pending.question, new File(['Different content'], 'source.pdf', { lastModified: 124 }))
  await assert.rejects(resumed.operation('Upload selected source', async () => { uploads++; return {} }), /different reviewed answers/); assert.equal(uploads, 1)
})

test('another user, client or conversation never receives the previous pending answer', () => {
  const storage = memory(), first = createInlineResumeController(storage, identity), pending = first.prepare(name); first.draft(pending.key, name, 'Only this user/client/chat')
  for (const patch of [{ scope: 'synthetic-user99' }, { clientId: 99 }, { conversationId: 'new-chat' }]) {
    const other = createInlineResumeController(storage, { ...identity, ...patch }), current = other.prepare(name)
    assert.equal(current.replay, false); assert.equal(current.value, undefined)
  }
})

test('storage failure before a mutation prevents the native service from being invoked', async () => {
  const storage = memory(), controller = createInlineResumeController(storage, identity); let writes = 0
  storage.setItem = () => { throw new Error('Quota exceeded') }
  await assert.rejects(controller.operation('Save request', async () => { writes++; return {} }), /Quota exceeded/)
  assert.equal(writes, 0)
})

test('a resumed review without a receipt needs fresh confirmation; the manual flag resets on remount', () => {
  const storage = memory(), first = createInlineResumeController(storage, identity)
  enter(first, review, 'confirm')
  const resumed = createInlineResumeController(storage, identity); assert.equal(resumed.prepare(review).replay, true)
  assert.equal(resumed.needsConfirmation('Save reviewed record'), true)
  assert.equal(resumed.needsConfirmation('Read parser preview', { readOnly: true }), false)
  resumed.confirmContinuation(); assert.equal(resumed.needsConfirmation('Save reviewed record'), false)
  const remounted = createInlineResumeController(storage, identity); remounted.prepare(review)
  assert.equal(remounted.needsConfirmation('Save reviewed record'), true, 'transient confirmation never substitutes for a saved native receipt')
  enter(remounted, { kind: 'text', title: 'A newly reviewed answer' }, 'Actual manual answer')
  assert.equal(remounted.needsConfirmation('Save reviewed record'), false)
})

test('confirmed operation needs no new-action confirmation and skips the native call after reload', async () => {
  const storage = memory(), first = createInlineResumeController(storage, identity); let writes = 0
  enter(first, review, 'confirm'); await first.operation('Save reviewed record', async () => { writes++; return { id: 42 } })
  const resumed = createInlineResumeController(storage, identity); resumed.prepare(review)
  assert.equal(resumed.needsConfirmation('Save reviewed record'), false)
  assert.deepEqual(await resumed.operation('Save reviewed record', async () => { writes++; return { id: 99 } }), { id: 42 })
  assert.equal(writes, 1); assert.equal(resumed.needsConfirmation('A different new write'), true)
})
