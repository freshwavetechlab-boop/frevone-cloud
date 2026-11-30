import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url), ts = require('typescript'), journal = {}
const source = readFileSync(new URL('../src/components/agentic/inlineWorkflowJournal.ts', import.meta.url), 'utf8')
new Function('exports', ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(journal)
const { createInlineJournal, loadInlineJournal, saveInlineJournal, inlineJournalStorageKey, packJournalValue, unpackJournalValue, questionKey } = journal
const identity = { scope: 'synthetic-org:user42', userKey: '42', clientId: 7, conversationId: 'chat:1', task: 'pipeline-setup', sessionId: 'session:1' }
const memory = () => { const data = new Map(); return { data, getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) } }
const answer = (key, value, extra = {}) => ({ kind: 'answer', key, title: 'Synthetic answer', questionKind: 'text', value: packJournalValue(value).value, ...extra })
const operation = (key, value, status = 'confirmed') => ({ kind: 'operation', key, label: 'Synthetic operation', status, ...(status === 'confirmed' ? { result: packJournalValue(value).value } : {}) })

test('identity keys isolate authenticated scope/user, client, conversation, task and runtime session', () => {
  const identities = [identity, { ...identity, scope: 'synthetic-org:user99' }, { ...identity, userKey: '99' }, { ...identity, clientId: 99 }, { ...identity, conversationId: 'chat:2' }, { ...identity, task: 'offers' }, { ...identity, sessionId: 'session:2' }]
  assert.equal(new Set(identities.map(inlineJournalStorageKey)).size, identities.length)
  assert.throws(() => createInlineJournal({ ...identity, clientId: 0 }), /scope, client/)
  assert.throws(() => createInlineJournal({ ...identity, scope: '' }), /scope, client/)
  assert.doesNotThrow(() => createInlineJournal({ ...identity, scope: JSON.stringify([42, null, Array.from({ length: 300 }, (_, index) => `synthetic.permission.${index}`)]) }))
})

test('codec losslessly retains primitives, zero, false, nested undefined and real dates', () => {
  const value = { zero: 0, falseValue: false, blank: '', nil: null, missing: undefined, values: [0, false, undefined, 'text'], date: new Date('2026-11-30T00:00:00Z') }
  const packed = packJournalValue(value), restored = unpackJournalValue(JSON.parse(JSON.stringify(packed.value)))
  assert.deepEqual(restored, { value, needsReattach: false }); assert.equal(packed.needsReattach, false)
  assert.equal(unpackJournalValue(packJournalValue(undefined).value).value, undefined)
})

test('codec escapes plain objects that resemble its own file or undefined markers', () => {
  const value = JSON.parse('{"$journal":"file","name":"literal record","__proto__":{"polluted":true},"nested":{"$journal":"undefined"}}')
  assert.deepEqual(unpackJournalValue(packJournalValue(value).value), { value, needsReattach: false })
  assert.equal({}.polluted, undefined)
})

test('File and Blob bytes are never silently replaced by valid upload objects after reload', () => {
  const file = new File(['PRIVATE_SYNTHETIC_FILE_BYTES'], 'synthetic-cv.pdf', { type: 'application/pdf', lastModified: 123456 })
  const packed = packJournalValue({ parsedDraft: { firstName: 'Synthetic', skills: ['Testing'] }, files: [file], blob: new Blob(['blob bytes'], { type: 'application/octet-stream' }) })
  assert.equal(packed.needsReattach, true)
  const raw = JSON.stringify(packed.value); assert.equal(raw.includes('PRIVATE_SYNTHETIC_FILE_BYTES'), false); assert.equal(raw.includes('blob bytes'), false)
  const restored = unpackJournalValue(JSON.parse(raw))
  assert.equal(restored.needsReattach, true); assert.deepEqual(restored.value.parsedDraft, { firstName: 'Synthetic', skills: ['Testing'] })
  assert.deepEqual(restored.value.files[0], { needsReattach: true, name: 'synthetic-cv.pdf', size: file.size, type: file.type, lastModified: 123456, blob: false })
  assert.equal(restored.value.files[0] instanceof File, false); assert.equal(restored.value.blob.blob, true)
})

test('codec rejects circular/nonfinite/executable/unsupported objects rather than dropping them', () => {
  const circular = {}; circular.self = circular
  for (const value of [circular, NaN, Infinity, () => {}, 1n, new Map([['key', 'value']])]) assert.throws(() => packJournalValue(value))
  assert.throws(() => unpackJournalValue({ $journal: 'file', name: 'bad', size: -1 }), /metadata/)
  assert.throws(() => unpackJournalValue({ $journal: 'unknown' }), /not supported/)
})

test('saved ordered answers, parsed operation results and pending edits restore without losing data', () => {
  const storage = memory(), value = createInlineJournal(identity)
  value.entries = [answer('answer:1', 'Synthetic hiring process'), operation('operation:2', { id: 123, fields: { summary: 'Parsed source summary', annualCtc: 0 } }), answer('answer:3', 0, { questionKind: 'number' })]
  value.pendingQuestion = { key: 'answer:4', title: 'Describe the process', kind: 'text', value: packJournalValue('Unsent edited description').value }
  assert.equal(saveInlineJournal(storage, value).ok, true)
  const loaded = loadInlineJournal(storage, identity); assert.equal(loaded.ok, true)
  assert.deepEqual(loaded.journal.entries, value.entries); assert.deepEqual(loaded.journal.pendingQuestion, value.pendingQuestion)
  assert.deepEqual(unpackJournalValue(loaded.journal.entries[1].result).value, { id: 123, fields: { summary: 'Parsed source summary', annualCtc: 0 } })
})

test('interrupted running operations become uncertain, confirmed204 receipt remains confirmed', () => {
  const storage = memory(), value = createInlineJournal(identity)
  value.entries = [operation('operation:1', undefined, 'running'), operation('operation:2', { id: 2 }, 'uncertain'), operation('operation:3', undefined)]
  assert.equal(saveInlineJournal(storage, value).ok, true)
  const restored = loadInlineJournal(storage, identity).journal
  assert.deepEqual(restored.entries.map(entry => entry.status), ['uncertain', 'uncertain', 'confirmed'])
  assert.equal(unpackJournalValue(restored.entries[2].result).value, undefined)
  assert.equal(restored.entries[0].result, undefined)
})

test('forged cross-scope content is rejected even when stored under a valid current-user key', () => {
  const storage = memory(), value = createInlineJournal({ ...identity, clientId: 99 })
  storage.setItem(inlineJournalStorageKey(identity), JSON.stringify(value))
  const loaded = loadInlineJournal(storage, identity)
  assert.equal(loaded.ok, false); assert.match(loaded.error, /another user, client/); assert.equal(storage.data.size, 1)
})

test('corrupt/unsupported journals remain stored and produce explicit restore errors', () => {
  for (const raw of ['not json', JSON.stringify({ ...createInlineJournal(identity), version: 2 }), JSON.stringify({ ...createInlineJournal(identity), entries: [operation('op', undefined), operation('op', 1)] })]) {
    const storage = memory(); storage.setItem(inlineJournalStorageKey(identity), raw)
    assert.equal(loadInlineJournal(storage, identity).ok, false)
    assert.equal(storage.getItem(inlineJournalStorageKey(identity)), raw)
  }
})

test('quota/storage errors preserve previously saved records and never report successful retention', () => {
  const storage = memory(), value = createInlineJournal(identity); assert.equal(saveInlineJournal(storage, value).ok, true)
  const previous = storage.getItem(inlineJournalStorageKey(identity))
  storage.setItem = () => { throw new Error('Quota exceeded') }
  const result = saveInlineJournal(storage, { ...value, entries: [answer('new', 'New answer')] })
  assert.equal(result.ok, false); assert.match(result.error, /Quota exceeded/); assert.equal(storage.getItem(inlineJournalStorageKey(identity)), previous)
  assert.equal(loadInlineJournal({ getItem() { throw new Error('Storage denied') } }, identity).ok, false)
})

test('confirmed operations require a result marker and malformed pending questions cannot replace a good journal', () => {
  const storage = memory(), value = createInlineJournal(identity); assert.equal(saveInlineJournal(storage, value).ok, true)
  const previous = storage.getItem(inlineJournalStorageKey(identity))
  assert.equal(saveInlineJournal(storage, { ...value, entries: [{ kind: 'operation', key: 'op', label: 'Save', status: 'confirmed' }] }).ok, false)
  assert.equal(saveInlineJournal(storage, { ...value, pendingQuestion: { key: '', title: 'Invalid', kind: 'number' } }).ok, false)
  assert.equal(storage.getItem(inlineJournalStorageKey(identity)), previous)
})

test('question identity ignores refreshed options/prefill but changes for bounds and reviewed evidence', () => {
  const original = { kind: 'choice', title: 'Which work order?', choices: [{ value: 'new', label: 'New' }], initialValue: 'new' }
  assert.equal(questionKey(original), questionKey({ ...original, choices: [...original.choices, { value: 123, label: 'Saved work order' }], initialValue: 123 }))
  assert.notEqual(questionKey({ kind: 'number', title: 'Count', min: 1 }), questionKey({ kind: 'number', title: 'Count', min: 2 }))
  assert.notEqual(questionKey({ kind: 'review', title: 'Approve?', rows: [{ label: 'Target', value: 1 }] }), questionKey({ kind: 'review', title: 'Approve?', rows: [{ label: 'Target', value: 2 }] }))
  assert.equal(questionKey({ kind: 'review', title: 'Review', rows: [{ label: 'Record', value: { a: 1, b: 2 } }] }), questionKey({ kind: 'review', title: 'Review', rows: [{ label: 'Record', value: { b: 2, a: 1 } }] }))
})

test('future unsent drafts persist alongside a temporarily pending file reattachment', () => {
  const storage = memory(), value = createInlineJournal(identity)
  value.drafts = { 'answer:2:name': packJournalValue('Corrected parsed name').value, 'answer:3:amount': packJournalValue(0).value, 'answer:4:option': packJournalValue(false).value }
  value.pendingQuestion = { key: 'answer:0:file', title: 'Reattach original source', kind: 'file' }
  assert.equal(saveInlineJournal(storage, value).ok, true)
  const restored = loadInlineJournal(storage, identity).journal
  assert.deepEqual(unpackJournalValue(restored.drafts['answer:2:name']).value, 'Corrected parsed name')
  assert.equal(unpackJournalValue(restored.drafts['answer:3:amount']).value, 0)
  assert.equal(unpackJournalValue(restored.drafts['answer:4:option']).value, false)
})

test('invalid or oversized draft maps cannot overwrite the previous retained journal', () => {
  const storage = memory(), value = createInlineJournal(identity); assert.equal(saveInlineJournal(storage, value).ok, true)
  const previous = storage.getItem(inlineJournalStorageKey(identity))
  assert.equal(saveInlineJournal(storage, { ...value, drafts: { bad: { $journal: 'unsupported' } } }).ok, false)
  assert.equal(saveInlineJournal(storage, { ...value, drafts: Object.fromEntries(Array.from({ length: 1001 }, (_, index) => [`answer:${index}`, 'text'])) }).ok, false)
  assert.equal(storage.getItem(inlineJournalStorageKey(identity)), previous)
})
