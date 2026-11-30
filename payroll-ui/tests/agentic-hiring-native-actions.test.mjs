import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

function functionSource(file, start, end) {
  const source = readFileSync(new URL(`../src/components/${file}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
  return ts.transpileModule(source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start))), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText
}

function approvalHarness(mode = 'direct', response = { ok: true, data: { id: 90, requisitionId: 42, status: 'Approved' } }) {
  const calls = { direct: [], workflow: [], loaded: [], changed: [] }
  const context = vm.createContext({
    draft: { id: 90, requisitionId: 42 }, readOnly: false, approvalMode: mode, workflowId: 18,
    setSaving() {}, setApprovalOpen() {}, setWorkflowId() {},
    approveRecruitmentJobDescriptionDirectly: async id => { calls.direct.push(id); return response },
    submitRecruitmentJobDescription: async (...args) => { calls.workflow.push(args); return response },
    loadVersions: async (...args) => calls.loaded.push(args),
    onApprovalChanged: value => calls.changed.push(value),
  })
  vm.runInContext(functionSource('RecruitmentJobDescriptionManager.tsx', '  async function completeApprovalRoute()', '  const versionHistory'), context)
  return { context, calls }
}

test('guided JD approval retains the native explicit direct/workflow choice and actual returned status', async () => {
  const direct = approvalHarness()
  assert.equal(direct.calls.direct.length, 0)
  await direct.context.completeApprovalRoute()
  assert.deepEqual(direct.calls.direct, [90])
  assert.equal(direct.calls.workflow.length, 0)
  assert.equal(direct.calls.changed[0].status, 'Approved')
  const workflow = approvalHarness('workflow', { ok: true, data: { id: 90, requisitionId: 42, status: 'Pending Approval' } })
  await workflow.context.completeApprovalRoute()
  assert.equal(workflow.calls.direct.length, 0)
  assert.deepEqual(workflow.calls.workflow, [[90, 18]])
  assert.equal(workflow.calls.changed[0].status, 'Pending Approval')
})

test('missing workflow, read-only JD and rejected native approval never produce an approval receipt', async () => {
  const missing = approvalHarness('workflow'); missing.context.workflowId = undefined
  await missing.context.completeApprovalRoute()
  assert.equal(missing.calls.workflow.length, 0)
  const readOnly = approvalHarness(); readOnly.context.readOnly = true
  await readOnly.context.completeApprovalRoute()
  assert.equal(readOnly.calls.direct.length, 0)
  const failed = approvalHarness('direct', { ok: false, error: 'Not permitted' })
  await failed.context.completeApprovalRoute()
  assert.equal(failed.calls.changed.length, 0)
  assert.equal(failed.calls.loaded.length, 0)
})

function journeyHarness(response) {
  const calls = { moves: [], receipts: [], errors: [] }
  const row = { id: 51, clientId: 55, workOrderId: 12, requisitionId: 42, positionId: 63 }
  const context = vm.createContext({
    selectedCase: row, caseTransitions: [{ outcomeCode: 'ADVANCE', requiresReason: false }], selectedCaseOutcome: 'ADVANCE', caseActionReason: 'Reviewed evidence',
    setCaseDialogError: value => { if (value) calls.errors.push(value) }, setCaseActionBusy() {}, setCaseActionError() {},
    setCaseActionDialog() {}, setSelectedCase() {}, setCaseTransitions() {}, setSelectedCaseOutcome() {}, setCaseSyncedAt() {},
    advanceRecruitmentHiringCase: async (...args) => { calls.moves.push(args); return response },
    getRecruitmentHiringCaseTransitions: async () => [], load: async () => {},
    message: { info() {}, success() {} },
    agenticJourney: { active: true, complete: (...args) => calls.receipts.push(args) },
  })
  vm.runInContext(functionSource('RecruitmentWorkOrderWorkspace.tsx', '  const submitAdvance = async () =>', '  const reloadProfileBatches'), context)
  vm.runInContext('this.runAdvance = submitAdvance', context)
  return { context, calls, row }
}

test('guided hiring movement uses the same native evidence gate and never advances on an API failure', async () => {
  const h = journeyHarness({ ok: false, error: 'Required MoM signatures are incomplete.' })
  assert.equal(h.calls.moves.length, 0)
  await h.context.runAdvance()
  assert.deepEqual(h.calls.moves, [[51, 'Reviewed evidence', 'ADVANCE']])
  assert.equal(h.calls.receipts.length, 0)
  assert.match(h.calls.errors[0], /MoM signatures/)
  h.context.caseTransitions = [{ outcomeCode: 'ADVANCE', requiresReason: true }]
  h.context.caseActionReason = 'x'
  await h.context.runAdvance()
  assert.equal(h.calls.moves.length, 1)
})

test('pending hiring-stage approval is reported as pending and preserves real source identities', async () => {
  const h = journeyHarness({ ok: true, data: { id: 51, workOrderId: 12, requisitionId: 42, positionId: 63, advanceStatus: 'Pending Approval', status: 'Active' } })
  await h.context.runAdvance()
  assert.equal(h.calls.receipts.length, 1)
  assert.match(h.calls.receipts[0][0], /pending.*workflow approval/)
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls.receipts[0][1])), { workOrderId: 12, requisitionId: 42, positionId: 63 })
  assert.equal(h.calls.receipts[0][2].suggestNext, false)
})

function profileBatchHarness(overrides = {}) {
  const calls = { choices: [], reads: [], writes: [], receipts: [], cancelled: 0 }, state = {}
  const current = { id: 51, clientId: 55, workOrderId: 12, requisitionId: 42, positionId: 63, status: 'Active', positionName: 'Synthetic job', workOrderNumber: 'Synthetic order' }
  let registration
  const controls = { active: true, choose: async question => { calls.choices.push(question); return 51 }, cancel: () => calls.cancelled++, complete: (...args) => calls.receipts.push(args) }
  const setters = ['CaseActionError', 'SelectedCase', 'CaseSyncedAt', 'ProcessDocuments', 'ProfileBatches', 'CandidateApplications', 'SelectedApplicationIds', 'CaseTransitions', 'SelectedCaseOutcome', 'BatchSaving', 'StageLogOpen', 'CaseActionDialog', 'CaseDialogError']
  const context = vm.createContext({
    clientId: 55, selectedCase: current, selectedApplicationIds: [9, 10], postInterview: false,
    currentCases: [current, { ...current, id: 52, clientId: 77 }, { ...current, id: 53, status: 'Superseded' }],
    session: { user: { permissions: ['settings.manage'] } }, agenticContextReady: true, batchSaving: false, batchInFlight: { current: false },
    hasRecruitmentPermission: () => true, useRecruitmentAgenticTask: options => { registration = options; return controls },
    getRecruitmentHiringCase: async id => { calls.reads.push(['case', id]); return current },
    getRecruitmentProcessDocuments: async id => { calls.reads.push(['documents', id]); return [] },
    getRecruitmentProfileBatches: async id => { calls.reads.push(['batches', id]); return [] },
    getRecruitmentHiringCaseTransitions: async id => { calls.reads.push(['transitions', id]); return [] },
    getApplications: async request => { calls.reads.push(['applications', request.positionId]); return [] },
    createRecruitmentProfileBatch: async (...args) => { calls.writes.push(['create', ...args]); return { ok: true } },
    approveRecruitmentProfileBatch: async id => { calls.writes.push(['approve', id]); return { ok: true } },
    forwardRecruitmentProfileBatch: async id => { calls.writes.push(['forward', id]); return { ok: true } },
    message: { warning() {} }, agenticJourney: { cancel() {} },
    ...Object.fromEntries(setters.map(name => [`set${name}`, value => { state[name] = value }])),
    ...overrides,
  })
  vm.runInContext(functionSource('RecruitmentWorkOrderWorkspace.tsx', '  const viewCase = async', '  const agenticJourney ='), context)
  vm.runInContext(functionSource('RecruitmentWorkOrderWorkspace.tsx', '  const profileBatchTask =', '  useEffect(() => {\n    const key = requestedHiringCaseId'), context)
  vm.runInContext(functionSource('RecruitmentWorkOrderWorkspace.tsx', '  const reloadProfileBatches =', '  const activeStage ='), context)
  vm.runInContext('this.createBatch = createProfileBatch; this.approveBatch = approveProfileBatch; this.forwardBatch = forwardProfileBatch', context)
  return { context, calls, state, current, controls, registration: () => registration }
}

test('bulk profile guidance chooses only a current client case and opens the native review with empty selection, without writes', async () => {
  const h = profileBatchHarness()
  await h.registration().run({ clientId: 55, positionId: 63 })
  assert.deepEqual(h.calls.choices[0].choices.map(item => item.value), [51])
  assert.equal(h.calls.choices[0].initialValue, 51)
  assert.equal(h.state.SelectedCase.id, 51)
  assert.equal(h.state.SelectedApplicationIds.length, 0)
  assert.equal(h.calls.writes.length, 0)
  assert.equal(h.calls.receipts.length, 0)
  h.controls.choose = async () => 52
  await h.registration().run({ clientId: 55 })
  assert.equal(h.calls.cancelled, 1)
  assert.equal(h.calls.writes.length, 0)
})

test('profile create, approve and forward stay separate native actions and failures never complete guidance', async () => {
  for (const [method, expected] of [['createBatch', 'create'], ['approveBatch', 'approve'], ['forwardBatch', 'forward']]) {
    const h = profileBatchHarness()
    await h.context[method](71)
    assert.equal(h.calls.writes.length, 1)
    assert.equal(h.calls.writes[0][0], expected)
    assert.equal(h.calls.receipts.length, 1)
    assert.deepEqual(JSON.parse(JSON.stringify(h.calls.receipts[0][1])), { workOrderId: 12, requisitionId: 42, positionId: 63,
      candidateId: 0, applicationId: 0, interviewId: 0, offerId: 0, rosterId: 0 })
    assert.equal(h.calls.receipts[0][2].suggestNext, false)
    assert.equal(h.state.SelectedCase, null)
  }
  for (const method of ['createBatch', 'approveBatch', 'forwardBatch']) {
    const h = profileBatchHarness({ createRecruitmentProfileBatch: async () => ({ ok: false }), approveRecruitmentProfileBatch: async () => ({ ok: false }), forwardRecruitmentProfileBatch: async () => ({ ok: false }) })
    await h.context[method](71)
    assert.equal(h.calls.receipts.length, 0)
    assert.equal(h.state.SelectedCase, undefined)
    assert.equal(h.state.BatchSaving, false)
  }
})

test('a pending bulk batch save serializes the other native actions and closing its review cancels without a receipt', async () => {
  let finish, writes = 0
  const h = profileBatchHarness({ createRecruitmentProfileBatch: () => { writes++; return new Promise(resolve => { finish = resolve }) } })
  const first = h.context.createBatch()
  await h.context.createBatch(); await h.context.approveBatch(71); await h.context.forwardBatch(71)
  assert.equal(writes, 1)
  assert.equal(h.calls.writes.length, 0)
  finish({ ok: false }); await first
  assert.equal(h.calls.receipts.length, 0)
  const source = readFileSync(new URL('../src/components/RecruitmentWorkOrderWorkspace.tsx', import.meta.url), 'utf8')
  const drawer = source.slice(source.indexOf('<Drawer rootClassName="hiring-journey-drawer"'))
  const close = drawer.slice(drawer.indexOf('onClose={() => {') + 'onClose={() => {'.length, drawer.indexOf(' }} extra='))
  vm.runInContext(ts.transpileModule(`function closeNative() { ${close} }`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, h.context)
  h.context.closeNative()
  assert.equal(h.calls.cancelled, 1)
  assert.equal(h.calls.receipts.length, 0)
})
