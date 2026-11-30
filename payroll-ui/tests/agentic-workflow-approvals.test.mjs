import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const read = file => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
const transpile = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
const scope = {}
new Function('exports', transpile(read('utils/workflowTaskScope.ts')))(scope)
const row = (id, extra = {}) => ({ id, instanceId: 10 + id, resourceType: 'RecruitmentRequisition', resourceId: String(20 + id), payloadJson: '{}', ...extra })

test('client approvals include only confirmed selected-client recruitment tasks, including native global snapshots', async () => {
  const result = await scope.scopedWorkflowTasks([
    row(1, { clientId: 55 }), row(2, { clientId: 77 }), row(3, { resourceType: 'PayRun', clientId: 55 }),
    row(4, { payloadJson: '{"ClientId":55}' }), row(5, { resourceType: 'RecruitmentJobDescription', payloadJson: '{"Client":{"Id":55}}' }), row(6),
  ], { clientId: 55, recruitmentOnly: true })
  assert.deepEqual(result.rows.map(item => item.id), [1, 4, 5])
  assert.ok(result.rows.every(item => item.clientId === 55))
  assert.equal(result.unscopedCount, 1)
})

test('conflicting workflow/snapshot clients stay excluded; ambiguous legacy tasks never inherit the selected client', async () => {
  let lookups = 0
  const result = await scope.scopedWorkflowTasks([row(1, { clientId: 55, payloadJson: '{"ClientId":77}' }), row(2)],
    { clientId: 55, recruitmentOnly: true }, async () => { lookups++; return null })
  assert.equal(result.rows.length, 0)
  assert.equal(result.unscopedCount, 2)
  assert.equal(lookups, 1)
})

test('existing-owner fallback is bounded and never includes another client; explicit all-assigned scope preserves authorized client variety', async () => {
  let active = 0, maximum = 0
  const rows = Array.from({ length: 14 }, (_, index) => row(index + 1))
  const result = await scope.scopedWorkflowTasks(rows, { clientId: 55, recruitmentOnly: true }, async item => {
    maximum = Math.max(maximum, ++active); await Promise.resolve(); active--
    return item.id % 2 ? 55 : 77
  })
  assert.ok(maximum <= 4)
  assert.equal(result.rows.length, 7)
  const all = await scope.scopedWorkflowTasks([row(1, { clientId: 55 }), row(2, { clientId: 77 }), row(3, { resourceType: 'PayRun', clientId: 77 })], { recruitmentOnly: true })
  assert.deepEqual(all.rows.map(item => item.clientId), [55, 77])
})

function actionHarness(overrides = {}) {
  const calls = { writes: [], receipts: [], loads: 0 }, state = {}
  const context = vm.createContext({
    selected: row(1, { clientId: 55 }), actionInFlight: { current: false }, clientId: 55, recruitmentOnly: true,
    scopeKey: '55:true', currentScope: { current: '55:true' }, remark: 'Reviewed source evidence',
    recruitmentWorkflowResource: scope.recruitmentWorkflowResource,
    postJson: async (...args) => { calls.writes.push(args); return { ok: true, data: null, status: 204 } },
    load: async () => { calls.loads++ }, onActionRecorded: receipt => calls.receipts.push(receipt),
    ...Object.fromEntries(['ActionBusy', 'Message', 'Selected', 'PayRun', 'Diagnostics', 'LoadingPayRun', 'JobDescription', 'LoadingJobDescription', 'Remark'].map(name => [`set${name}`, value => { state[name] = value }])),
    ...overrides,
  })
  const source = read('components/WorkflowTasks.tsx')
  vm.runInContext(transpile(source.slice(source.indexOf('  const action = async'), source.indexOf('  const openTask ='))), context)
  vm.runInContext('this.perform = action', context)
  return { context, calls, state }
}

test('native workflow receipt occurs only after the existing assigned-task action confirms success', async () => {
  const h = actionHarness()
  assert.equal(h.calls.writes.length, 0)
  await h.context.perform('Approved')
  assert.equal(h.calls.writes.length, 1)
  assert.equal(h.calls.writes[0][0], '/api/workflows/tasks/1/Approved')
  assert.equal(h.calls.writes[0][1].comment, 'Reviewed source evidence')
  assert.equal(h.calls.receipts.length, 1)
  assert.equal(h.calls.receipts[0].action, 'Approved')
  assert.equal(h.calls.receipts[0].workflowStatus, undefined)
  assert.equal(h.state.ActionBusy, false)
})

test('native failure, wrong client, unrelated resource and invalid action never produce a success receipt', async () => {
  const failed = actionHarness({ postJson: async () => ({ ok: false, status: 403, error: 'Not the assigned approver' }) })
  await failed.context.perform('Approved')
  assert.equal(failed.calls.receipts.length, 0)
  assert.match(failed.state.Message, /assigned approver/)
  for (const patch of [{ selected: row(1, { clientId: 77 }) }, { selected: row(1, { clientId: 55, resourceType: 'PayRun' }) }]) {
    const h = actionHarness(patch); await h.context.perform('Approved'); assert.equal(h.calls.writes.length, 0)
  }
  const invalid = actionHarness(); await invalid.context.perform('AutoApproveEverything'); assert.equal(invalid.calls.writes.length, 0)
})

test('duplicate task clicks serialize and a changed client suppresses a stale action receipt', async () => {
  let finish, count = 0
  const h = actionHarness({ postJson: () => { count++; return new Promise(resolve => { finish = resolve }) } })
  const first = h.context.perform('Approved')
  await h.context.perform('Rejected')
  assert.equal(count, 1)
  h.context.currentScope.current = '77:true'
  finish({ ok: true, status: 204 })
  await first
  assert.equal(h.calls.receipts.length, 0)
  assert.equal(h.context.actionInFlight.current, false)
})

test('returning from the native approvals drawer cancels guidance without action or fake approval', () => {
  const calls = { cancelled: 0, receipts: [], open: [] }
  const context = vm.createContext({ busy: false, setOpen: value => calls.open.push(value), task: { cancel: () => calls.cancelled++, complete: (...args) => calls.receipts.push(args) } })
  const source = read('components/RecruitmentAgenticApprovals.tsx')
  vm.runInContext(transpile(source.slice(source.indexOf('  const close ='), source.indexOf('  const recorded ='))), context)
  vm.runInContext('close()', context)
  assert.equal(calls.cancelled, 1)
  assert.equal(calls.receipts.length, 0)
  context.busy = true; vm.runInContext('close()', context)
  assert.equal(calls.cancelled, 1)
})
