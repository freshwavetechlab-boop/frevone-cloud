import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const compile = path => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const utilities = {}
new Function('exports', compile('../src/utils/payrollAttendanceNavigation.ts'))(utilities)
const scope = { clientId: 7, period: '2026-10', groupIds: [151], policyBatchId: 'batch-1', employeeIds: [1, 2], workLocationId: 10 }
const batches = [{ id: 'batch-1', groupIds: [151, 152], employeeIds: [1, 2, 3] }]

test('payroll return links round-trip the full attendance scope and explicit empty selection', () => {
  for (const step of ['employees', 'run']) for (const employeeIds of [[2], []]) {
    const url = new URL(utilities.attendancePayrollUrl({ ...scope, employeeIds }, step), 'http://localhost')
    assert.equal(url.pathname, '/payroll/regular')
    const result = utilities.readAttendancePayrollReturn(url.searchParams)
    assert.deepEqual(result, { ...scope, employeeIds, step })
    assert.equal(utilities.resolveAttendancePayrollBatch(result, batches, [1, 2, 3]).batch.id, 'batch-1')
  }
})

test('stale groups, policy, employee membership and malformed return links never select a broader payroll roster', () => {
  const route = { ...scope, step: 'run' }
  for (const patch of [{ groupIds: [999] }, { policyBatchId: 'old-batch' }, { employeeIds: [999] }]) {
    const result = utilities.resolveAttendancePayrollBatch({ ...route, ...patch }, batches, [1, 2, 3])
    assert.equal(result.batch, null); assert.ok(result.error)
  }
  assert.equal(utilities.resolveAttendancePayrollBatch(route, batches, [1]).batch, null)
  for (const query of ['source=attendance-review&clientId=7&period=2026-10', 'source=attendance-review&clientId=7&period=2026-13&employeeIds=1', 'source=attendance-review&clientId=7&period=2026-10&employeeIds=-1', 'source=employee-links'])
    assert.equal(utilities.readAttendancePayrollReturn(new URLSearchParams(query)), null)
})

test('a manually chosen attendance group resolves only its unique containing payroll policy', () => {
  const route = { ...scope, policyBatchId: '', employeeIds: [2], step: 'run' }
  assert.equal(utilities.resolveAttendancePayrollBatch(route, batches, [1, 2, 3]).batch.id, 'batch-1')
  assert.equal(utilities.resolveAttendancePayrollBatch(route, [...batches, { id: 'another', groupIds: [151, 155], employeeIds: [2] }], [2]).batch, null)
})

function navigation(initial) {
  let state = null, previousDeps, props = initial, tree
  const component = {}
  new Function('exports', 'require', compile('../src/components/AttendancePayrollNavigation.tsx'))(component, path => {
    if (path === 'react') return { useState: () => [state, next => { state = next }], useEffect: (effect, deps) => { if (!previousDeps || deps.some((x, i) => x !== previousDeps[i])) { previousDeps = deps; effect() } } }
    if (path === 'react/jsx-runtime') return jsx
    if (path === 'antd' || path === '@ant-design/icons') return new Proxy({}, { get: (_, name) => String(name) })
    return {}
  })
  const render = patch => { props = { ...props, ...patch }; tree = component.default(props); return tree }
  const find = (node, predicate) => Array.isArray(node) ? node.flatMap(child => find(child, predicate)) : node?.props ? [...(predicate(node.props) ? [node.props] : []), ...find(node.props.children, predicate)] : []
  render(); render()
  return { render, one: predicate => find(tree, predicate)[0] }
}

test('Back and Continue require explicit discard of unsaved edits and do not run or save payroll', () => {
  const calls = [], h = navigation({ onNavigate: (...args) => calls.push(args), month: '2026-10', workLocationId: 10, hasUnsavedChanges: true, busy: false, canContinue: true })
  h.one(p => p['data-testid'] === 'attendance-next-payroll').onClick(); h.render()
  assert.equal(calls.length, 0); assert.equal(h.one(p => p.title === 'Leave unsaved attendance edits?').open, true)
  h.one(p => p.title === 'Leave unsaved attendance edits?').onCancel(); h.render()
  assert.equal(calls.length, 0)
  h.one(p => p['data-testid'] === 'attendance-back-payroll').onClick(); h.render()
  h.one(p => p.title === 'Leave unsaved attendance edits?').onOk(); h.render()
  assert.deepEqual(calls, [['employees', { month: '2026-10', workLocationId: 10 }]])
})

test('saving disables both navigation actions and loading disables Continue while Back remains available', () => {
  const calls = [], h = navigation({ onNavigate: (...args) => calls.push(args), month: '2026-10', workLocationId: 10, hasUnsavedChanges: false, busy: true, canContinue: true })
  for (const testId of ['attendance-back-payroll', 'attendance-next-payroll']) { const button = h.one(p => p['data-testid'] === testId); assert.equal(button.disabled, true); button.onClick() }
  assert.equal(calls.length, 0)
  h.render({ busy: false, canContinue: false })
  h.one(p => p['data-testid'] === 'attendance-next-payroll').onClick(); assert.equal(calls.length, 0)
  h.one(p => p['data-testid'] === 'attendance-back-payroll').onClick(); assert.equal(calls.length, 1)
})

test('navigation carries only the displayed cohort, including an explicitly empty cohort', () => {
  const calls = [], h = navigation({ onNavigate: (...args) => calls.push(args), month: '2026-10', workLocationId: 10, employeeIds: [2], hasUnsavedChanges: false, busy: false, canContinue: true })
  h.one(p => p['data-testid'] === 'attendance-next-payroll').onClick()
  assert.deepEqual(calls[0][1].employeeIds, [2])
  h.render({ employeeIds: [], canContinue: false })
  h.one(p => p['data-testid'] === 'attendance-back-payroll').onClick()
  assert.deepEqual(calls[1][1].employeeIds, [])
})
