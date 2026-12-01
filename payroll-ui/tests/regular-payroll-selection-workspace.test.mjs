import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const src = fileURLToPath(new URL('../src/', import.meta.url))
const panelFile = resolve(src, 'components/PayRunsPanel.tsx')
const compile = file => ts.transpileModule(readFileSync(file, 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const employee = (id, clientId = 7, workLocationId = id === 2 ? 20 : 10) => ({ id, clientId, employeeCode: `EMP${id}`, firstName: `Employee ${id}`, lastName: 'Synthetic', isActive: true, workLocationId, annualCtc: 120000 })
const group = (id, clientId, policyBatchId, employeeIds, workLocationId = 0) => ({ id, clientId, policyBatchId, name: `Policy ${policyBatchId} - Group ${id}`, employeeIds, employeeCount: employeeIds.length, isActive: true, workLocationId, workLocationName: 'All locations', workWeek: '', attendanceMode: 'Monthly' })
const savedRun = (id = 17, selectedIds = [1], extra = {}) => ({ id, clientId: 7, clientName: 'Client 7', payPeriod: '2026-10', payDate: '2026-10-28', totalWorkingDays: 31, runType: 'Regular', status: 'Approved', attendancePolicyBatchId: 'P1', runCode: `REG-B-TEST-E-${id}`, runName: 'Saved payroll', employeeCount: selectedIds.length, payrollCost: 100, netPay: 90, requestJson: JSON.stringify({ includedEmployeeIds: selectedIds }), employees: selectedIds.map(employeeId => ({ employeeId, employeeCode: `EMP${employeeId}`, employeeName: `Employee ${employeeId}`, isSkipped: false, grossPay: 100, netPay: 90, detailsJson: '[]' })), ...extra })
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? ['children', 'notice', 'message', 'description'].map(key => text(node.props[key])).join(' ') : ''

// Actual PayRunsPanel hooks and command construction; API services are synthetic
// transports and no application, payroll worker or database is started.
function mount({ runs = [], adjustments = [], auth = { user: { id: 9, clientId: null, isActive: true, roles: ['super_admin'], permissions: ['payroll.run', 'security.manage'] } }, extraPolicy = false, missingAttendance = [], workspaceResult } = {}) {
  const slots = [], effects = [], detailRequests = [], creates = [], retries = [], forbiddenWrites = [], locationReads = []
  const employees = [employee(1), employee(2), employee(3, 8, 30), ...(extraPolicy ? [employee(4, 7, 20)] : [])]
  const groups = [group(11, 7, 'P1', [1, 2]), group(21, 8, 'P3', [3]), ...(extraPolicy ? [group(12, 7, 'P2', [4])] : [])]
  const clients = [{ id: 7, name: 'Client 7', code: 'C007', isActive: true }, { id: 8, name: 'Client 8', code: 'C008', isActive: true }]
  const locations = [{ id: 10, clientId: 7, name: 'HQ', isActive: true }, { id: 20, clientId: 7, name: 'Site', isActive: true }, { id: 30, clientId: 8, name: 'Other client HQ', isActive: true }]
  const cache = new Map()
  let cursor = 0, dirty = true, tree
  const search = new URLSearchParams()
  const changed = (a, b) => !a || !b || a.length !== b.length || a.some((value, index) => !Object.is(value, b[index]))
  const react = {
    useState: initial => { const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial; return [slots[index], next => { const value = typeof next === 'function' ? next(slots[index]) : next; if (!Object.is(value, slots[index])) { slots[index] = value; dirty = true } }] },
    useRef: initial => { const index = cursor++; return slots[index] ||= { current: initial } },
    useMemo: (build, deps) => { const index = cursor++; if (!slots[index] || changed(slots[index].deps, deps)) slots[index] = { deps, value: build() }; return slots[index].value },
    useEffect: (effect, deps) => { const index = cursor++; if (!slots[index] || changed(slots[index].deps, deps)) { const previous = slots[index]; slots[index] = { deps, cleanup: previous?.cleanup }; effects.push(() => { slots[index].cleanup?.(); slots[index].cleanup = effect() }) } },
  }
  const noWrite = name => (...args) => { forbiddenWrites.push([name, ...args]); throw Error(`Unexpected ${name} operation`) }
  const services = {
    getClients: async () => clients,
    getPayrollEmployeeOptions: async () => employees,
    getPayRuns: async () => runs,
    getPayrollAdjustments: async () => adjustments,
    getPayRun: id => { const pending = deferred(); detailRequests.push({ id, ...pending }); return pending.promise },
    getPayRunDiagnostics: async id => ({ payRunId: id, stepLogs: [], validationIssues: [], exceptions: [], calculationTraces: [], reconciliationResults: [] }),
    createPayRun: body => { const pending = deferred(); creates.push({ body: structuredClone(body), ...pending }); return pending.promise },
    retryPayRun: (...args) => { const pending = deferred(); retries.push({ args, ...pending }); return pending.promise },
    createSelectedPayRunDraft: noWrite('held draft'), cancelPayrollAdjustment: noWrite('cancel adjustment'), deletePayRun: noWrite('delete payroll'),
    runPayRunAction: noWrite('payroll action'), savePayrollAdjustment: noWrite('save adjustment'), exportPayRunUrl: id => `mock-export-${id}`,
  }
  const defaults = {
    tax: {}, schedule: { salaryDays: 'Actual days', fixedDays: '' }, statutory: {}, salaryComponents: [], salaryStructures: [], payslipTemplates: [],
  }
  function dependency(request, owner) {
    if (request === 'react') return react
    if (request === 'react/jsx-runtime') return jsx
    if (request === 'antd' || request === '@ant-design/icons') return new Proxy({}, { get: (_, name) => String(name) })
    if (request === 'react-router-dom') return { Link: 'Link', useSearchParams: () => [search, () => { throw Error('Unexpected route write') }] }
    if (request.endsWith('.css')) return {}
    if (request === '../services/payrollService') return services
    if (request === '../services/payrollWorkspaceService') return { getPayrollWorkspaceResult: async (_locations, forceRefresh) => workspaceResult ? workspaceResult(forceRefresh, { clients, employees, runs, setup: defaults, adjustments, groups, locations }) : ({ ok: true, data: { clients, employees, runs, setup: defaults, adjustments, groups, locations } }) }
    if (request === '../services/settingsService') return { getSetup: async () => defaults, getWorkLocations: async () => locations }
    if (request === '../services/leaveAttendanceService') return {
      getAttendanceGroups: async () => groups,
      getMonthlyAttendance: async (clientId, month) => employees.filter(row => row.clientId === clientId && !missingAttendance.includes(row.id)).map(row => ({ employeeId: row.id, employeeCode: row.employeeCode, employeeName: `${row.firstName} ${row.lastName}`, month, workingDays: 31, presentDays: 31, payableDays: 31, lopDays: 0, remarks: '', sourceType: 'Monthly' })),
    }
    if (request === '../services/payrollLocationService') return { getPayrollLocationAttendance: async (clientId, month, policyBatchId, groupIds) => {
      locationReads.push({ clientId, month, policyBatchId, groupIds })
      const ids = new Set(groups.filter(row => groupIds.includes(row.id) && row.clientId === clientId).flatMap(row => row.employeeIds))
      return { ok: true, data: { clientId, month, policyBatchId, groupIds, storageAvailable: false, version: `scope-${clientId}-${policyBatchId}`, rows: employees.filter(row => ids.has(row.id) && row.clientId === clientId).map(row => ({ key: `employee:${row.id}`, employeeId: row.id, workLocationId: row.workLocationId, workLocationName: locations.find(location => location.id === row.workLocationId)?.name, nativePart: false, recorded: true, issue: '' })) } }
    } }
    if (request === './AuthGate') return { useAuthSession: () => auth }
    if (request === './agentic/PayrollAgenticBridge') return { usePayrollNativeTool: () => null, usePayrollNativeState() {}, usePayrollAgenticPage() {} }
    if (request === '../hooks/useRecruitmentPreferences') return { useSessionPreference: (key, initial) => react.useState(key.startsWith('payroll.context.client:') ? 7 : key.startsWith('payroll.context.period:') ? '2026-10' : initial) }
    if (request === '../data/payrollDefaults') return { setup0: defaults }
    if (request === './ClientOption') return { clientChoice: row => ({ value: row.id, label: row.name, code: row.code }) }
    if (request === '../utils/salary') return { money: value => `INR ${Number(value || 0)}` }
    if (request === '../utils/payrollFormulaWorkbook') return { preparePayrollFormulaWorkbookRequest: (clientId, period, policy, ids) => {
      if (!clientId || !policy || !ids.length) throw Error('Choose employees')
      return { clientId, period, ids }
    }, buildPayrollFormulaWorkbook: noWrite('formula download') }
    if (request === '../services/payrollCalculationService') return { getPayrollFormulaWorkbook: noWrite('formula request') }
    if (request === '../features/payroll/adjustmentImport') return { componentToAdjustmentType: () => 'Earning', prepareAdjustmentImports: noWrite('adjustment import') }
    if (request === '../utils/xlsx') return { downloadXlsx: noWrite('download') }
    if (request.startsWith('../utils/')) return load(resolve(dirname(owner), request + '.ts'))
    return { default: request.replace(/^.*\//, ''), PageHeaderPortal: 'PageHeaderPortal' }
  }
  function load(file) {
    if (cache.has(file)) return cache.get(file)
    if (!existsSync(file)) throw Error(`Missing test dependency ${file}`)
    const exports = {}; cache.set(file, exports)
    new Function('exports', 'require', compile(file))(exports, request => dependency(request, file))
    return exports
  }
  const panel = load(panelFile).default
  const all = (predicate, node) => {
    if (Array.isArray(node)) return node.flatMap(child => all(predicate, child))
    if (!node?.props) return []
    return [...(predicate(node.props, node) ? [node.props] : []), ...['children', 'action', 'notice', 'footer', 'message', 'description'].flatMap(key => all(predicate, node.props[key]))]
  }
  const render = () => {
    let iterations = 0
    do { dirty = false; cursor = 0; tree = panel({}); const current = effects.splice(0); current.forEach(effect => effect()); if (++iterations > 40) throw Error('PayRunsPanel hooks did not settle') } while (dirty)
  }
  render()
  const one = predicate => all(predicate, tree)[0]
  return { render, creates, retries, detailRequests, forbiddenWrites, locationReads, one, text: () => text(tree),
    picker: () => one(props => Array.isArray(props.includedIds) && typeof props.onChange === 'function' && props.clientId !== undefined),
    action: () => one(props => props['data-testid'] === 'regular-run-payroll'),
    journey: () => one(props => typeof props.preparation === 'boolean' && Array.isArray(props.steps)),
    client: () => one(props => props.ariaLabel === 'Client'), location: () => one(props => props.ariaLabel === 'Location'),
    policy: () => one(props => props.optionFilterProp === 'label' && props.options?.some(option => option.value === 'P1' || option.value === 'P2')),
    nav: label => one(props => props.type === 'button' && text(props.children) === label),
    retry: () => one(props => props['data-testid'] === 'retry-failed-payroll'),
    unmount: () => slots.forEach(slot => slot?.cleanup?.()) }
}
const flush = async h => { for (let i = 0; i < 12; i++) { await Promise.resolve(); h.render() } }

test('first-screen single employee choice queues only that employee and explicitly excludes the others', async () => {
  const h = mount(); await flush(h)
  assert.deepEqual(h.picker().employees.map(row => row.id), [1, 2])
  h.picker().onChange([1]); h.render(); await flush(h)
  assert.equal(h.action().disabled, false)
  h.action().onClick(); await flush(h)
  assert.equal(h.creates.length, 1)
  assert.deepEqual(h.creates[0].body.includedEmployeeIds, [1])
  assert.deepEqual(h.creates[0].body.excludedEmployeeIds, [2])
  assert.equal(h.creates[0].body.clientId, 7)
  assert.equal(h.creates[0].body.payPeriod, '2026-10')
  assert.deepEqual(h.forbiddenWrites, [])
})

test('a payroll data failure cannot display false empty roster/policy facts and Retry restores the existing employee picker', async () => {
  const h = mount({ workspaceResult: (forceRefresh, data) => forceRefresh ? { ok: true, data } : { ok: false, data: null, error: 'Attendance policies could not be loaded. Synthetic timeout.' } })
  await flush(h)
  assert.match(h.text(), /Payroll data unavailable.*Synthetic timeout/)
  assert.doesNotMatch(h.text(), /No policy configured|0 employees/)
  assert.equal(h.picker(), undefined); assert.equal(h.action(), undefined)
  const retry = h.one(props => typeof props.onClick === 'function' && text(props.children) === 'Retry payroll data')
  assert.ok(retry); retry.onClick(); await flush(h)
  assert.deepEqual(h.picker().employees.map(row => row.id), [1, 2])
  assert.doesNotMatch(h.text(), /Payroll data unavailable/)
  assert.equal(h.creates.length, 0); assert.deepEqual(h.forbiddenWrites, [])
})

test('clearing the first-screen selection never queues the whole roster', async () => {
  const h = mount(); await flush(h)
  h.picker().onChange([]); h.render(); await flush(h)
  assert.deepEqual(h.picker().includedIds, [])
  assert.ok(!h.action() || h.action().disabled)
  h.action()?.onClick(); await flush(h)
  assert.equal(h.creates.length, 0)
  assert.deepEqual(h.forbiddenWrites, [])
})

test('a one-person request includes only that employee’s approved current-period Regular adjustments', async () => {
  const adjustment = (id, employeeId, extra = {}) => ({ id, clientId: 7, employeeId, employeeName: `Employee ${employeeId}`, employeeCode: `EMP${employeeId}`,
    componentId: 0, componentCode: 'TRAVEL', componentName: 'Travel allowance', adjustmentType: 'Earning', amount: 100, payPeriod: '2026-10',
    payRunType: 'Regular', reasonCode: 'Manual', notes: 'Synthetic adjustment', taxable: false, status: 'Approved', payRunId: null, ...extra })
  const adjustments = [adjustment(101, 1), adjustment(102, 2), adjustment(103, 3, { clientId: 8 }),
    adjustment(104, 2, { payPeriod: '2026-09' }), adjustment(105, 2, { payRunType: 'Off Cycle' }), adjustment(106, 2, { status: 'Cancelled' })]
  const before = JSON.stringify(adjustments), h = mount({ adjustments }); await flush(h)
  h.picker().onChange([2]); h.render(); await flush(h)
  h.action().onClick(); await flush(h)
  assert.equal(h.creates.length, 1)
  assert.deepEqual(h.creates[0].body.includedEmployeeIds, [2])
  assert.deepEqual(h.creates[0].body.excludedEmployeeIds, [1])
  assert.deepEqual(h.creates[0].body.adjustmentIds, [102])
  assert.equal(JSON.stringify(adjustments), before)
  assert.deepEqual(h.forbiddenWrites, [])
})

test('choosing B while viewing saved A prepares B without reopening or changing A', async () => {
  const oldRun = savedRun(), before = JSON.stringify(oldRun), h = mount({ runs: [oldRun] }); await flush(h)
  assert.equal(h.detailRequests.length, 1)
  h.detailRequests[0].resolve(oldRun); await flush(h)
  assert.equal(h.journey().preparation, false)
  h.picker().onChange([2]); h.render(); await flush(h)
  assert.deepEqual(h.picker().includedIds, [2])
  assert.equal(h.journey().preparation, true)
  assert.equal(h.detailRequests.length, 1)
  h.action().onClick(); await flush(h)
  assert.deepEqual(h.creates[0].body.includedEmployeeIds, [2])
  assert.deepEqual(h.creates[0].body.excludedEmployeeIds, [1])
  assert.equal(JSON.stringify(oldRun), before)
  assert.deepEqual(h.forbiddenWrites, [])
})

test('a late saved A response cannot replace an explicit B payroll selection', async () => {
  const oldRun = savedRun(), h = mount({ runs: [oldRun] }); await flush(h)
  assert.equal(h.detailRequests.length, 1)
  h.picker().onChange([2]); h.render(); await flush(h)
  h.detailRequests[0].resolve(oldRun); await flush(h)
  assert.equal(h.journey().preparation, true)
  assert.deepEqual(h.picker().includedIds, [2])
  h.action().onClick(); await flush(h)
  assert.deepEqual(h.creates[0].body.includedEmployeeIds, [2])
  assert.deepEqual(h.forbiddenWrites, [])
})

test('a failed B creation keeps the B preparation instead of opening an unrelated saved A', async () => {
  const oldRun = savedRun(), h = mount({ runs: [oldRun] }); await flush(h)
  h.detailRequests[0].resolve(oldRun); await flush(h)
  h.picker().onChange([2]); h.render(); await flush(h)
  h.action().onClick(); await flush(h)
  h.creates[0].resolve({ ok: false, data: null, error: 'Synthetic B validation error' }); await flush(h)
  assert.equal(h.journey().preparation, true)
  assert.deepEqual(h.picker().includedIds, [2])
  assert.equal(h.detailRequests.length, 1)
  assert.match(h.text(), /Synthetic B validation error/)
  assert.deepEqual(h.forbiddenWrites, [])
})

test('client, policy and location changes constrain the same first-screen picker', async () => {
  const h = mount({ extraPolicy: true }); await flush(h)
  h.location().onChange(10); h.render(); await flush(h)
  assert.deepEqual(h.picker().employees.map(row => row.id), [1])
  h.location().onChange(0); h.render(); await flush(h)
  h.policy().onChange('P2'); h.render(); await flush(h)
  h.nav('Run payroll').onClick(); h.render(); await flush(h)
  assert.deepEqual(h.picker().employees.map(row => row.id), [4])
  h.client().onChange(8); h.render(); await flush(h)
  assert.equal(h.picker().clientId, 8)
  assert.deepEqual(h.picker().employees.map(row => row.id), [3])
  assert.deepEqual(h.creates, [])
  assert.deepEqual(h.forbiddenWrites, [])
})

test('unauthorized and busy states cannot change the payroll selection or create another request', async () => {
  const denied = mount({ auth: { user: { id: 9, clientId: null, isActive: true, roles: [], permissions: [] } } }); await flush(denied)
  const before = [...denied.picker().includedIds]
  assert.equal(denied.picker().disabled, true)
  denied.picker().onChange([2]); denied.render(); await flush(denied)
  assert.deepEqual(denied.picker().includedIds, before)
  denied.action()?.onClick(); await flush(denied)
  assert.equal(denied.creates.length, 0)

  const h = mount(); await flush(h)
  h.picker().onChange([1]); h.render(); await flush(h)
  h.action().onClick(); await flush(h)
  assert.equal(h.picker().disabled, true)
  h.picker().onChange([2]); h.render(); await flush(h)
  h.action()?.onClick(); await flush(h)
  assert.deepEqual(h.picker().includedIds, [1])
  assert.equal(h.creates.length, 1)
  assert.deepEqual(h.forbiddenWrites, [])
})

async function openFailedReview(options = {}) {
  const failed = savedRun(99, [1], { status: 'Failed' }), h = mount({ runs: [failed], ...options })
  await flush(h)
  h.detailRequests[0].resolve(failed); await flush(h)
  h.nav('Review & correct').onClick(); h.render(); await flush(h)
  return { h, failed }
}

test('Failed run Retry posts the saved ID once, independently of the next employee picker and its attendance', async () => {
  const { h, failed } = await openFailedReview({ missingAttendance: [2] })
  try {
    h.nav('Run payroll').onClick(); h.render(); await flush(h)
    h.picker().onChange([2]); h.render(); await flush(h)
    assert.deepEqual(h.picker().includedIds, [2])
    h.nav('Run history').onClick(); h.render(); await flush(h)
    const opened = h.one(p => typeof p.openRun === 'function').openRun(failed)
    h.render(); h.detailRequests.at(-1).resolve(failed); await opened; await flush(h)
    assert.deepEqual(h.picker().includedIds, [2])
    h.nav('Review & correct').onClick(); h.render(); await flush(h)
    assert.equal(h.retry().disabled, false, 'unrelated next-selection readiness must not replace the saved retry scope')
    const retryClick = h.retry().onClick
    retryClick(); retryClick(); h.render(); await flush(h)
    assert.deepEqual(h.retries.map(row => row.args), [[99]])
    assert.deepEqual(h.creates, []); assert.deepEqual(h.forbiddenWrites, [])
    assert.equal(h.retry().disabled, true)
    h.retries[0].resolve({ ok: false, data: null, error: 'Saved request requires an attendance correction.' }); await flush(h)
    assert.match(h.text(), /Saved request requires an attendance correction/)
    assert.equal(h.one(p => p.type === 'error' && p.showIcon).message, 'Saved request requires an attendance correction.')
    assert.equal(h.retry().disabled, false)
  } finally { h.unmount() }
})

test('retry guards inactive/unauthorized users, changed clients and stale non-Failed records without posting', async () => {
  for (const user of [{ id: 9, clientId: null, roles: [], isActive: false, permissions: ['payroll.run'] }, { id: 9, clientId: null, roles: [], isActive: true, permissions: [] }]) {
    const { h } = await openFailedReview({ auth: { user } })
    try { assert.equal(h.retry().disabled, true); h.retry().onClick(); await flush(h); assert.deepEqual(h.retries, []) } finally { h.unmount() }
  }
  const { h, failed } = await openFailedReview()
  try {
    const staleClick = h.retry().onClick
    h.client().onChange(8); h.render(); await flush(h)
    staleClick(); await flush(h)
    assert.deepEqual(h.retries, [])
    h.client().onChange(7); h.render(); await flush(h)
    h.detailRequests.at(-1).resolve({ ...failed, status: 'Draft' }); await flush(h)
    staleClick(); await flush(h)
    assert.deepEqual(h.retries, []); assert.deepEqual(h.creates, [])
  } finally { h.unmount() }
})

test('an accepted retry refreshes the same queued run and existing polling advances its saved review', async () => {
  const previousWindow = globalThis.window, timers = new Map(); let nextTimer = 0
  globalThis.window = { setInterval: fn => { timers.set(++nextTimer, fn); return nextTimer }, clearInterval: id => timers.delete(id) }
  const { h, failed } = await openFailedReview()
  try {
    h.retry().onClick(); h.render()
    h.retries[0].resolve({ ok: true, data: { ...failed, status: 'Queued' } }); await flush(h)
    assert.equal(timers.size, 1)
    assert.match(h.text(), /under process/)
    assert.equal(h.one(p => p.selected?.id === 99 && p.materialVarianceCount !== undefined).selected.status, 'Queued')
    const polling = [...timers.values()][0]()
    assert.equal(h.detailRequests.at(-1).id, 99)
    h.detailRequests.at(-1).resolve({ ...failed, status: 'Draft' }); await polling; await flush(h)
    assert.equal(h.one(p => p.selected?.id === 99 && p.materialVarianceCount !== undefined).selected.status, 'Draft')
    assert.equal(timers.size, 0)
    assert.match(h.text(), /Payroll draft is ready for review/)
    assert.deepEqual(h.retries.map(row => row.args), [[99]])
    assert.deepEqual(h.creates, []); assert.deepEqual(h.forbiddenWrites, [])
  } finally { h.unmount(); globalThis.window = previousWindow }
})

test('mismatched retry responses and transport failures stay visible in Review without opening another run', async () => {
  for (const response of [{ ok: true, data: savedRun(100, [2], { status: 'Queued' }) }, Error('Synthetic retry connection failure')]) {
    const { h } = await openFailedReview()
    try {
      h.retry().onClick(); h.render()
      if (response instanceof Error) h.retries[0].reject(response)
      else h.retries[0].resolve(response)
      await flush(h)
      assert.equal(h.one(p => p.selected?.id === 99 && p.materialVarianceCount !== undefined).selected.id, 99)
      assert.match(h.one(p => p.type === 'error' && p.showIcon).message, response instanceof Error ? /Synthetic retry connection failure/ : /did not match this saved payroll run/)
      assert.deepEqual(h.creates, [])
    } finally { h.unmount() }
  }
})

test('a late retry response cannot reopen a saved run after the user changes client scope', async () => {
  const { h, failed } = await openFailedReview()
  try {
    h.retry().onClick(); h.render()
    h.client().onChange(8); h.render(); await flush(h)
    h.retries[0].resolve({ ok: true, data: { ...failed, status: 'Queued' } }); await flush(h)
    assert.equal(h.client().value, 8)
    assert.equal(h.one(p => p.selected?.id === 99 && p.materialVarianceCount !== undefined), undefined)
    assert.equal(h.one(p => p.type === 'error' && p.showIcon), undefined)
    assert.deepEqual(h.creates, [])
  } finally { h.unmount() }
})
