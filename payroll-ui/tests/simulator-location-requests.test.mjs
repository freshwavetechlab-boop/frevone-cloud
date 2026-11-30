import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const compile = file => ts.transpileModule(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const utility = file => { const output = {}; new Function('exports', compile(`utils/${file}.ts`))(output); return output }
const location = utility('locationSimulation'), attendance = utility('employeePresentSimulation'), employeeInput = utility('employeeSimulationInput'), formula = utility('payrollFormula')
const template = { id: 100, clientId: '42', name: 'Synthetic Main', annualCtc: '', active: true, lines: [{ componentId: '1', value: '0', calculationType: 'Fixed Amount' }, { componentId: '2', value: '', calculationType: 'Formula', formula: 'BASIC*LOCATION_HRA_RATE/100' }] }
const components = [{ id: 1, code: 'BASIC', name: 'Basic', category: 'Earning', active: true, calculationType: 'Fixed Amount', value: '0' }, { id: 2, code: 'HRA', name: 'HRA', category: 'Earning', active: true, calculationType: 'Formula', formula: '' }]
const bindings = [{ templateId: '100', componentId: '2', source: 'LocationRule', scope: 'PerLocation' }]
const part = (id, days) => ({ workLocationId: id, presentDays: String(days), payableDays: String(days) })
const base = { clientId: 42, employeeId: 11, employeeCode: 'EMP11', employeeName: 'Synthetic Employee', mode: 'EmployeeTemplate', payPeriod: '2026-10', templateId: '100', workLocationId: 2, employee: 'Synthetic Employee', complete: true, coverage: '', issues: [], inputs: [{ name: 'PAYROLL_DAYS', value: 31 }, { name: 'PRESENT_DAYS', value: 31 }, { name: 'PAYABLE_DAYS', value: 31 }], locationInputs: [{ workLocationId: 1, presentDays: 15, payableDays: 15 }, { workLocationId: 2, presentDays: 16, payableDays: 16 }], locationComponentIds: ['2'], lines: [], gross: 1, deductions: 0, benefits: 0, net: 1 }
const nodes = node => Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children), ...nodes(node.props.footer)] : []

function mount(file, name, initial, simulate, context = {}) {
  const slots = [], timers = new Map(), reports = [], calls = [], contextCalls = []
  let cursor = 0, dirty = false, pending = [], tree, props = { ...initial, onState: state => reports.push(state) }, nextTimer = 0
  const different = (a, b) => !a || !b || a.length !== b.length || a.some((value, index) => !Object.is(value, b[index]))
  const react = {
    useState(initial) { const index = cursor++; if (!(index in slots)) slots[index] = { value: typeof initial === 'function' ? initial() : initial }; return [slots[index].value, next => { const value = typeof next === 'function' ? next(slots[index].value) : next; if (!Object.is(value, slots[index].value)) { slots[index].value = value; dirty = true } }] },
    useRef(initial) { const index = cursor++; return (slots[index] ||= { current: initial }) },
    useEffect(effect, deps) { const index = cursor++; if (!slots[index] || different(slots[index].deps, deps)) { slots[index]?.cleanup?.(); slots[index] = { deps }; pending.push(() => { slots[index].cleanup = effect() }) } },
  }
  const oldWindow = globalThis.window
  globalThis.window = { setTimeout: callback => { timers.set(++nextTimer, callback); return nextTimer }, clearTimeout: id => timers.delete(id) }
  const output = {}
  new Function('exports', 'require', compile(`components/${file}.tsx`) + `\nexports.TestTarget=${name};`)(output, path => {
    if (path === 'react') return react
    if (path === 'react/jsx-runtime') return jsx
    if (path === 'antd') return { Alert: 'Alert', Button: 'Button', Collapse: { Panel: 'Collapse.Panel' }, Modal: 'Modal', Select: 'Select', Spin: 'Spin', Tag: 'Tag' }
    if (path === './ClientOption') return { clientChoice: row => row, clientSelectProps: () => ({}) }
    if (path === '../utils/employeePresentSimulation') return attendance
    if (path === '../utils/employeeSimulationInput') return employeeInput
    if (path === '../utils/locationSimulation') return location
    if (path === '../utils/payrollFormula') return formula
    if (path === '../utils/salarySimulationWorksheet') return { simulationUsesCtc: () => false }
    if (path === '../services/payrollCalculationService') return { simulateSalary: async request => { calls.push(structuredClone(request)); return simulate(request) } }
    if (path === '../services/payrollService') return {}
    if (path === './LocationSimulationControls') return { __esModule: true, default: 'LocationSimulationControls', LocationSimulationBreakdown: 'LocationSimulationBreakdown', useLocationSimulationContext: (...args) => { contextCalls.push(args); return { enabled: true, locationComponentIds: ['2'], locations: [{ id: 1, clientId: 42, name: 'A' }, { id: 2, clientId: 42, name: 'B' }], revision: 1, loading: false, error: '', reload() {}, ...context } } }
    if (path.endsWith('.css')) return {}
    return { __esModule: true, default: path.split('/').at(-1) }
  })
  const render = () => {
    let iterations = 0
    do { dirty = false; pending = []; cursor = 0; tree = output.TestTarget(props); pending.forEach(run => run()); if (++iterations > 30) throw Error('Hooks did not settle') } while (dirty)
  }
  const flush = async () => {
    for (let count = 0; count < 20; count++) {
      await Promise.resolve()
      if (dirty) render()
      const due = [...timers.values()]; timers.clear(); due.forEach(run => run())
    }
  }
  render()
  return { calls, reports, contextCalls, flush, render, update: next => { props = { ...props, ...next }; render() }, find: predicate => nodes(tree).find(predicate)?.props, close: () => { slots.forEach(slot => slot?.cleanup?.()); globalThis.window = oldWindow } }
}
const result = request => ({ ok: true, data: { ...base, mode: request.mode, clientId: request.clientId, employeeId: request.employeeId, payPeriod: request.payPeriod, locationInputs: request.locationInputs || base.locationInputs } })

test('template draft waits for explicit locations, sends split attendance totals once and marks changed results stale', async () => {
  const view = mount('PayrollSimulation', 'TemplatePayrollSimulation', { template, components, clients: [], fixedClientId: 42, locationBindings: bindings, onClose() {} }, async request => result(request))
  try {
    await view.flush(); assert.equal(view.calls.length, 0)
    view.find(node => node.props['aria-label'] === 'Template simulation month').onChange({ target: { value: '2026-10' } })
    view.find(node => node.type === 'LocationSimulationControls').onChange([part(1, 15.5), part(2, 15.5)])
    await view.flush()
    const request = view.calls.at(-1)
    assert.equal(request.payrollDays, 31)
    assert.equal(request.presentDays, 31)
    assert.equal(request.payableDays, 31)
    assert.deepEqual(request.locationInputs, [{ workLocationId: 1, presentDays: 15.5, payableDays: 15.5 }, { workLocationId: 2, presentDays: 15.5, payableDays: 15.5 }])
    assert.deepEqual(request.locationBindings, bindings)
    assert.equal(request.workLocationId, undefined, 'multiple locations never pick a reference silently')
    view.find(node => node.type === 'LocationSimulationControls').onChange([part(1, 15), part(2, 16)])
    view.render()
    assert.equal(view.find(node => node.type === 'SalarySimulationPayslipPreview').current, false)
    await view.flush()
    assert.equal(view.calls.at(-1).locationInputs[1].payableDays, 16)
  } finally { view.close() }
})

test('source-proof template scenarios do not load or submit new location bindings', async () => {
  const sourceScenario = { annualCtc: 120000, payrollDays: 30, presentDays: 19, payableDays: 19, payPeriod: '2026-10', amountOverrides: { 1: 29033 }, snapshot: { lines: template.lines } }
  const view = mount('PayrollSimulation', 'TemplatePayrollSimulation', { template, components, clients: [], fixedClientId: 42, locationBindings: bindings, sourceScenario, onClose() {} }, async request => result(request))
  try {
    await view.flush()
    assert.ok(view.calls.length)
    const request = view.calls.at(-1)
    assert.equal(request.payrollDays, 30)
    assert.equal(request.presentDays, 19)
    assert.equal(request.payableDays, 19)
    assert.equal(request.locationBindings, undefined)
    assert.equal(request.locationInputs, undefined)
    assert.equal(view.contextCalls[0][0], undefined)
    assert.equal(view.find(node => node.type === 'LocationSimulationControls'), undefined)
  } finally { view.close() }
})

test('employee what-if retains each location part, overrides aggregate days and filters controlled salary amounts', async () => {
  const view = mount('EmployeePayrollSimulation', 'EmployeeRowCalculation', { mode: 'EmployeeTemplate', clientId: 42, employeeId: 11, payPeriod: '2026-10', template, components, edits: {}, locationBindings: bindings, locationRulesRevision: 1, locationComponentIds: ['2'] }, async request => result(request))
  try {
    await view.flush()
    view.update({ edits: { LOCATION_INPUTS: JSON.stringify([part(1, 15.5), part(2, 15.5)]), 'COMPONENT:1': '31000', 'COMPONENT:2': '999999' } })
    await view.flush()
    const request = view.calls.at(-1)
    assert.deepEqual(request.amountOverrides, { 1: 31000 })
    assert.equal(request.presentDays, 31)
    assert.equal(request.payableDays, 31)
    assert.equal(request.workLocationId, 2, 'native monthly reference is retained')
    assert.deepEqual(request.locationInputs, [{ workLocationId: 1, presentDays: 15.5, payableDays: 15.5 }, { workLocationId: 2, presentDays: 15.5, payableDays: 15.5 }])
    assert.deepEqual(request.locationBindings, bindings)
    const before = view.calls.length
    view.update({ edits: { LOCATION_INPUTS: JSON.stringify([part(1, 15), part(2, '')]) } })
    await view.flush()
    assert.equal(view.calls.length, before)
    assert.equal(view.reports.at(-1).current, false)
    assert.match(view.reports.at(-1).error, /blank remains pending/)
  } finally { view.close() }
})

test('saved-employee requests never submit draft location bindings but can test temporary split days', async () => {
  const view = mount('EmployeePayrollSimulation', 'EmployeeRowCalculation', { mode: 'Employee', clientId: 42, employeeId: 11, payPeriod: '2026-10', template, components, edits: {}, locationBindings: bindings }, async request => result(request))
  try {
    await view.flush()
    assert.equal(view.calls[0].locationBindings, undefined)
    view.update({ edits: { LOCATION_INPUTS: JSON.stringify([part(1, 0), part(2, 19)]) } })
    await view.flush()
    const request = view.calls.at(-1)
    assert.equal(request.locationBindings, undefined)
    assert.equal(request.presentDays, 19)
    assert.equal(request.payableDays, 19)
    assert.deepEqual(request.locationInputs, [{ workLocationId: 1, presentDays: 0, payableDays: 0 }, { workLocationId: 2, presentDays: 19, payableDays: 19 }])
  } finally { view.close() }
})

test('automatic location formulas retain a Main amount for locations that inherit employee input', async () => {
  const view = mount('EmployeePayrollSimulation', 'EmployeeRowCalculation', { mode: 'EmployeeTemplate', clientId: 42, employeeId: 11, payPeriod: '2026-10', template, components, edits: {}, locationComponentIds: [] }, async request => ({ ok: true, data: { ...base, locationComponentIds: [], mode: request.mode, clientId: request.clientId, employeeId: request.employeeId, payPeriod: request.payPeriod } }))
  try {
    await view.flush()
    view.update({ edits: { LOCATION_INPUTS: JSON.stringify([part(1, 15), part(2, 16)]), 'COMPONENT:2': '500' } })
    await view.flush()
    assert.deepEqual(view.calls.at(-1).amountOverrides, { 2: 500 })
    assert.equal(view.calls.at(-1).locationBindings, undefined, 'new formulas need no per-template mappings')
  } finally { view.close() }
})

test('changing locations does not keep an old native read-only binding on a newly inherited Main input', async () => {
  const view = mount('EmployeePayrollSimulation', 'EmployeeRowCalculation', { mode: 'EmployeeTemplate', clientId: 42, employeeId: 11, payPeriod: '2026-10', template, components, edits: {}, locationComponentIds: [] }, async request => result(request))
  try {
    await view.flush()
    assert.deepEqual(view.reports.at(-1).baseline.locationComponentIds, ['2'])
    view.update({ edits: { LOCATION_INPUTS: JSON.stringify([part(2, 31)]), 'COMPONENT:2': '500' } })
    await view.flush()
    assert.deepEqual(view.calls.at(-1).amountOverrides, { 2: 500 })
  } finally { view.close() }
})

test('an incomplete stale-proof baseline keeps nullable location days editable and uses the selected month fallback', async () => {
  const pending = { ...base, complete: false, inputs: [{ name: 'PAYROLL_DAYS', value: null }, { name: 'PRESENT_DAYS', value: null }, { name: 'PAYABLE_DAYS', value: null }], locationInputs: [{ workLocationId: 1, presentDays: null, payableDays: null }, { workLocationId: 2, presentDays: null, payableDays: null }], issues: [{ severity: 'Error', component: 'Attendance', message: 'Saved attendance needs review.' }] }
  const view = mount('EmployeePayrollSimulation', 'EmployeeRowCalculation', { mode: 'EmployeeTemplate', clientId: 42, employeeId: 11, payPeriod: '2026-11', template, components, edits: {}, locationBindings: bindings, locationComponentIds: ['2'] }, async request => ({ ok: true, data: { ...(request.locationInputs ? base : pending), mode: request.mode, clientId: request.clientId, employeeId: request.employeeId, payPeriod: request.payPeriod } }))
  try {
    await view.flush()
    assert.equal(view.reports.at(-1).baseline.complete, false)
    assert.equal(view.reports.at(-1).baseline.locationInputs[0].presentDays, null)
    view.update({ edits: { LOCATION_INPUTS: JSON.stringify([part(1, 15), part(2, 15)]) } })
    await view.flush()
    const request = view.calls.at(-1)
    assert.equal(view.calls.length, 2)
    assert.equal(request.payrollDays, null, 'no stale saved divisor is resubmitted; the server resolves this month’s default')
    assert.equal(request.presentDays, 30)
    assert.equal(request.payableDays, 30)
    assert.deepEqual(request.locationInputs, [{ workLocationId: 1, presentDays: 15, payableDays: 15 }, { workLocationId: 2, presentDays: 15, payableDays: 15 }])
    assert.equal(view.reports.at(-1).current, true)
  } finally { view.close() }
})
