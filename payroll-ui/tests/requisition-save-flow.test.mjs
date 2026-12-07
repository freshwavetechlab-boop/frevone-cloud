import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../src/components/RecruitmentRequisitionManager.tsx', import.meta.url), 'utf8')
const helpers = {}
new Function('exports', ts.transpileModule(readFileSync(new URL('../src/utils/requisitionOperationError.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(helpers)
for (const file of ['recruitmentWorkOrderPolicy', 'requisitionEditConfirmation']) {
  new Function('exports', ts.transpileModule(readFileSync(new URL(`../src/utils/${file}.ts`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(helpers)
}
const functions = source.slice(source.indexOf('  function reportSaveFailure('), source.indexOf('  async function openSubmissionReview('))
  + source.slice(source.indexOf('  async function saveRequest('), source.indexOf('  async function submitSelectedRequest('))

function harness(overrides = {}) {
  let values = { id: 123, clientId: 55, positionTitle: 'Synthetic role', sourceParsedJson: 'PRIVATE_SOURCE_SENTINEL', workOrderReview: { clientId: 55, receivedAtUtc: '2026-11-23T10:00:00Z', workOrderNumber: 'SYNTHETIC-WO' } }
  const state = { dialog: true }, calls = { save: 0, upload: 0, submit: 0, snapshots: [], changed: [], hiringCompletions: [], jdCompletions: [] }
  const record = { ...values, workOrderReview: undefined, rfrNumber: 'RFR-SYN-2026-00065', isReplacement: false, budgetAvailable: false, status: 'Draft' }
  const setters = ['SaveError', 'SaveFailure', 'Saving', 'ActiveRequest', 'WatchedForm', 'ReviewDraft', 'JdOpen', 'AdvancedOpen', 'EmbeddedJdRefreshKey', 'SourceUploadProgress', 'SourceFile', 'AttachmentRefresh', 'DialogOpen']
  const context = vm.createContext({
    Error, Number, Date, ...helpers,
    pendingJdRef: { current: null }, validateDescription: () => '', normalizeDescription: value => value,
    workOrderProcessEnabled: true, showFieldCorrections: async () => {},
    getRecruitmentRequisitionEditImpact: async () => ({ ok: true, data: { hasPublishedJobs: false } }),
    Modal: { confirm: options => options.onCancel() },
    saving: false, sourceParsing: false, sourcePrefillLoading: false, requesterUnresolved: false,
    saveInFlight: { current: false }, watchedForm: { id: 123 }, embeddedJdRef: { current: null }, activeRequest: record,
    session: { user: { id: 81 } }, activeBrowserDraftKey: { current: 'old-browser-draft' }, sourceFileRef: { current: null },
    window: { localStorage: { removeItem() {} } }, message: { error() {}, warning() {}, success() {} },
    canCreateHiringRequests: () => true, canEditHiringRequest: () => true,
    form: { validateFields: async () => {}, getFieldsValue: () => values, setFieldsValue: next => { values = { ...values, ...next } } },
    persistBrowserDraft: snapshot => { calls.snapshots.push(JSON.parse(JSON.stringify(snapshot || values))); return true },
    checkTextLengths: () => true, normalize: value => value, fromRow: row => row,
    saveRecruitmentRequisition: async () => { calls.save++; return { ok: true, data: record, status: 200, error: '' } },
    getEffectiveAttachmentConfigurationsResult: async () => ({ ok: true, data: [{ id: 47, attributeCode: 'RECRUITMENT_REQUEST_SOURCE' }], status: 200 }),
    uploadEntityAttachment: async () => { calls.upload++; return { ok: true, status: 200 } },
    submitRecruitmentRequisition: async () => { calls.submit++; return { ok: true, data: { ...record, status: 'Pending Approval' }, status: 200 } },
    onChanged: row => calls.changed.push(row), refreshRows: async () => ({ ok: true, data: [], status: 200 }), applyDraft: next => { values = { ...values, ...next } },
    clearBrowserDraft() {}, submissionSuccess: () => 'Submitted',
    agenticHiring: { active: false, complete: (...args) => calls.hiringCompletions.push(args) },
    agenticJd: { active: false, complete: (...args) => calls.jdCompletions.push(args) },
    ...Object.fromEntries(setters.map(name => ['set' + name, value => { state[name] = typeof value === 'function' ? value(state[name]) : value }])),
    ...overrides,
  })
  if (context.embeddedJdRef.current) context.embeddedJdRef.current = {
    getDraftDescription: () => null, hasDraftEdits: () => false, getCurrentDescription: () => null,
    ...context.embeddedJdRef.current,
  }
  vm.runInContext(ts.transpileModule(functions, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context)
  return { context, state, calls, record, values: () => values }
}

test('an unconfirmed request save retains fields/source and never proceeds to upload or submission', async () => {
  const h = harness({ saveRecruitmentRequisition: async () => ({ ok: false, data: null, status: 0, error: 'Failed to fetch' }) })
  h.context.sourceFileRef.current = { name: 'synthetic.pdf' }
  await h.context.saveRequest(true)
  assert.match(h.state.SaveFailure.title, /save was not confirmed/)
  assert.equal(h.values().sourceParsedJson, 'PRIVATE_SOURCE_SENTINEL')
  assert.equal(h.context.sourceFileRef.current.name, 'synthetic.pdf')
  assert.equal(h.calls.upload, 0); assert.equal(h.calls.submit, 0)
  assert.equal(h.context.saveInFlight.current, false)
  assert.doesNotMatch(JSON.stringify(h.state.SaveFailure), /PRIVATE_SOURCE_SENTINEL/)
})

test('a required or invalid dropdown shows its exact field error before any save request', async () => {
  for (const [field, error] of [['clientId', 'Select the hiring client.'], ['experienceRange', 'Select an active experience for this client, or clear this optional field.']]) {
    const h = harness()
    let revealed
    h.context.form.validateFields = async () => { throw { errorFields: [{ name: [field], errors: [error] }] } }
    h.context.showFieldCorrections = async issues => { revealed = issues }
    await h.context.saveRequest(false)
    assert.equal(h.calls.save, 0)
    assert.equal(h.state.SaveError, error)
    assert.equal(revealed[0].name[0], field)
    assert.equal(revealed[0].errors[0], error)
  }
})

test('an attachment failure keeps the confirmed request ID and reviewed fields without a submission', async () => {
  const h = harness({ uploadEntityAttachment: async () => ({ ok: false, status: 400, error: 'File exceeds 10 MB.' }) })
  h.context.sourceFileRef.current = { name: 'synthetic.pdf' }
  await h.context.saveRequest(true)
  assert.equal(h.values().id, 123)
  assert.equal(h.values().workOrderReview.workOrderNumber, 'SYNTHETIC-WO')
  assert.equal(h.context.sourceFileRef.current.name, 'synthetic.pdf')
  assert.match(h.state.SaveFailure.title, /Request saved; source/)
  assert.match(h.state.SaveError, /File exceeds 10 MB/)
  assert.equal(h.calls.submit, 0)
  assert.match(h.context.activeBrowserDraftKey.current, /request:81:123$/)
})

test('a source-configuration network failure is not misreported as missing configuration', async () => {
  const h = harness({ getEffectiveAttachmentConfigurationsResult: async () => ({ ok: false, status: 0, error: 'Failed to fetch', data: [] }) })
  h.context.sourceFileRef.current = { name: 'synthetic.pdf' }
  await h.context.saveRequest(true)
  assert.match(h.state.SaveFailure.diagnostics, /Source attachment setup.*No HTTP response/)
  assert.doesNotMatch(h.state.SaveError, /not configured/)
  assert.equal(h.calls.submit, 0)
})

test('linked JD failure stops the request mutation and keeps its actual status/reference', async () => {
  const h = harness({ embeddedJdRef: { current: { saveDraftIfNeeded: async () => false, getLastSaveFailure: () => ({ status: 0, error: 'Failed to fetch', requestId: 'syn-reference' }) } } })
  await h.context.saveRequest(false)
  assert.equal(h.calls.save, 0)
  assert.match(h.state.SaveFailure.title, /Linked JD/)
  assert.match(h.state.SaveFailure.diagnostics, /job-descriptions.*syn-reference/)
  assert.equal(h.context.saveInFlight.current, false)
})

test('submission failure keeps the saved draft and does not clear the browser snapshot', async () => {
  const h = harness({ submitRecruitmentRequisition: async () => ({ ok: false, status: 0, error: 'Failed to fetch' }) })
  await h.context.saveRequest(true)
  assert.equal(h.values().id, 123)
  assert.match(h.state.SaveFailure.title, /submission was not confirmed/)
  assert.equal(h.state.DialogOpen, undefined)
  assert.ok(h.calls.snapshots.length)
})

test('a failed post-save list refresh never says the confirmed request failed to save', async () => {
  const h = harness({ refreshRows: async () => { throw new Error('Failed to fetch') } })
  await h.context.saveRequest(false)
  assert.match(h.state.SaveFailure.title, /Request saved; list refresh/)
  assert.equal(h.calls.changed[0].id, 123)
  assert.equal(h.context.saveInFlight.current, false)
})

test('a second Save click cannot start another mutation while the first is waiting for the API', async () => {
  let finish, calls = 0
  const pending = new Promise(resolve => { finish = resolve })
  const h = harness({ saveRecruitmentRequisition: async () => { calls++; return pending } })
  const first = h.context.saveRequest(false)
  await Promise.resolve(); await Promise.resolve()
  await h.context.saveRequest(false)
  assert.equal(calls, 1)
  finish({ ok: true, data: h.record, status: 200 })
  await first
  assert.equal(h.context.saveInFlight.current, false)
})

test('guided hiring completes only the explicit confirmed save and reports Draft without implying approval', async () => {
  const h = harness()
  h.context.agenticHiring.active = true
  assert.equal(h.calls.hiringCompletions.length, 0)
  await h.context.saveRequest(false)
  assert.equal(h.calls.save, 1)
  assert.equal(h.calls.hiringCompletions.length, 1)
  assert.match(h.calls.hiringCompletions[0][0], /saved \(Draft\)/)
  assert.equal(h.calls.hiringCompletions[0][1].requisitionId, 123)
  assert.equal(h.state.DialogOpen, false)
  assert.equal(h.calls.submit, 0)
  assert.equal(h.state.SaveFailure, null)
})

test('guided JD waits for the same linked-JD saver, then carries its confirmed ID after explicit review/save', async () => {
  let finish
  const linked = new Promise(resolve => { finish = resolve })
  const h = harness({ embeddedJdRef: { current: {
    saveDraftIfNeeded: () => linked,
    getLastSaveFailure: () => null,
    getCurrentDescription: () => ({ id: 402, requisitionId: 123, status: 'Draft' }),
  } } })
  h.context.agenticJd.active = true
  const pending = h.context.saveRequest(false)
  await Promise.resolve(); await Promise.resolve()
  assert.equal(h.calls.save, 0)
  assert.equal(h.calls.jdCompletions.length, 0)
  finish(true)
  await pending
  assert.equal(h.calls.save, 1)
  assert.equal(h.calls.jdCompletions.length, 1)
  assert.equal(h.calls.jdCompletions[0][1].jobDescriptionId, 402)
  assert.match(h.calls.jdCompletions[0][0], /Draft.*approval controls/)
  assert.equal(h.calls.hiringCompletions.length, 0)
  assert.equal(h.state.SaveFailure, null)
})

test('guided save keeps the pending step when native source storage or JD save fails', async () => {
  for (const linkedFailure of [false, true]) {
    const h = harness(linkedFailure
      ? { embeddedJdRef: { current: { saveDraftIfNeeded: async () => false, getLastSaveFailure: () => ({ error: 'Source document is pending.' }) } } }
      : { uploadEntityAttachment: async () => ({ ok: false, status: 400, error: 'Source upload failed.' }) })
    h.context.agenticJd.active = true
    h.context.sourceFileRef.current = { name: 'synthetic.pdf' }
    await h.context.saveRequest(false)
    assert.equal(h.calls.jdCompletions.length, 0)
    assert.equal(h.calls.hiringCompletions.length, 0)
    assert.ok(h.state.SaveFailure)
    assert.equal(h.state.DialogOpen, undefined)
  }
})

test('guided submission keeps the native approval wait and never reports the request as approved', async () => {
  const h = harness()
  h.context.agenticHiring.active = true
  await h.context.saveRequest(true)
  assert.equal(h.calls.submit, 1)
  assert.equal(h.calls.hiringCompletions.length, 1)
  assert.match(h.calls.hiringCompletions[0][0], /Pending Approval.*configured approver/)
  assert.equal(h.calls.hiringCompletions[0][2].suggestNext, false)
  assert.equal(h.state.SaveFailure, null)
})

test('published request cancellation stops JD save, request save, source upload and submission', async () => {
  let jdSaves = 0, confirmations = 0
  const h = harness({
    getRecruitmentRequisitionEditImpact: async () => ({ ok: true, data: { hasPublishedJobs: true } }),
    Modal: { confirm: options => { confirmations++; options.onCancel() } },
    embeddedJdRef: { current: { saveDraftIfNeeded: async () => { jdSaves++; return true } } },
  })
  await h.context.saveRequest(true)
  assert.equal(confirmations, 1); assert.equal(jdSaves, 0)
  assert.equal(h.calls.save, 0); assert.equal(h.calls.upload, 0); assert.equal(h.calls.submit, 0)
  assert.equal(h.context.saveInFlight.current, false)
})

test('each published update requires a fresh acknowledgement and never stores it in the browser draft', async () => {
  let confirmations = 0
  const payloads = []
  const h = harness({
    getRecruitmentRequisitionEditImpact: async () => ({ ok: true, data: { hasPublishedJobs: true } }),
    Modal: { confirm: options => { confirmations++; options.onOk() } },
    saveRecruitmentRequisition: async value => { payloads.push(value); return { ok: true, data: h.record } },
  })
  await h.context.saveRequest(false)
  await h.context.saveRequest(false)
  assert.equal(confirmations, 2); assert.equal(payloads.length, 2)
  assert.ok(payloads.every(value => value.confirmPublishedChanges === true))
  assert.ok(h.calls.snapshots.every(value => value.confirmPublishedChanges !== true))
})

test('failed publication lookup prevents saving while unpublished requests need no confirmation', async () => {
  const blocked = harness({ getRecruitmentRequisitionEditImpact: async () => ({ ok: false, data: null, error: 'Lookup failed' }) })
  await blocked.context.saveRequest(false)
  assert.equal(blocked.calls.save, 0); assert.match(blocked.state.SaveError, /Lookup failed/)
  let confirmations = 0
  const open = harness({ Modal: { confirm: () => { confirmations++ } } })
  await open.context.saveRequest(false)
  assert.equal(confirmations, 0); assert.equal(open.calls.save, 1)
})
