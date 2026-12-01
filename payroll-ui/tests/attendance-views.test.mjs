import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const source = ts.transpileModule(readFileSync(new URL('../src/components/ManualAttendanceManager.tsx', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes }); return { promise, resolve } }
const context = (extras = {}) => ({ hasLocationRules: false, document: { clientId: 7, month: '2026-10', rows: [] }, ...extras })
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' ? node : node?.props ? text(node.props.children) : ''

// Keep child components as leaves: exercise the actual view router and its
// callbacks without mounting inactive fetches, portals or any server writes.
function mount(extra = {}) {
  const slots = [], loads = []
  let cursor = 0, dirty = true, effects = [], tree
  let props = { clientId: 7, reviewMonth: '2026-10', group: { id: 3, attendanceMode: 'Monthly', employeeIds: [1] }, monthlyInputRows: [{ employeeId: 1 }], onMessage() {}, ...extra }
  const different = (a, b) => !a || !b || a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]))
  const react = {
    useState: initial => { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useRef: initial => { const i = cursor++; return slots[i] ||= { current: initial } },
    useMemo: (build, deps) => { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) slots[i] = { deps, value: build() }; return slots[i].value },
    useEffect: (fn, deps) => { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) { const old = slots[i]; slots[i] = { deps, cleanup: old?.cleanup }; effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = fn() }) } },
    useCallback: (fn, deps) => react.useMemo(() => fn, deps),
  }
  const output = {}
  new Function('exports', 'require', source)(output, name => {
    if (name === 'react') return react
    if (name === 'react/jsx-runtime') return jsx
    if (name === 'antd') return { Button: 'Button' }
    if (name === '@ant-design/icons') return new Proxy({}, { get: (_, key) => String(key) })
    if (name === './agentic/PayrollAgenticBridge') return { usePayrollNativeTool: () => null, usePayrollNativeState() {} }
    if (name === '../services/manualLocationAttendanceService') return { getManualLocationAttendance: (...args) => { const pending = deferred(); loads.push({ args, ...pending }); return pending.promise } }
    return { __esModule: true, default: name }
  })
  const render = next => { if (next) props = { ...props, ...next }; let count = 0; do { dirty = false; cursor = 0; effects = []; tree = output.default(props); effects.forEach(fn => fn()); if (++count > 25) throw Error('View router did not settle') } while (dirty); return tree }
  const walk = (predicate, node) => Array.isArray(node) ? node.flatMap(item => walk(predicate, item)) : node?.props ? [...(predicate(node.props) ? [node.props] : []), ...['children', 'viewControls'].flatMap(key => walk(predicate, node.props[key]))] : []
  const all = predicate => walk(predicate, tree)
  render()
  return { render, loads, active: () => tree, kind: () => typeof tree.type === 'function' ? tree.type.name : tree.type,
    tabs: () => all(p => p.role === 'tab'), tab: name => all(p => p.role === 'tab' && text(p.children).trim() === name)[0],
    selected: () => all(p => p.role === 'tab' && p['aria-selected'])[0],
    text: () => text(tree.props.viewControls), report(state) { tree.props.onViewStateChange(state); render() },
    async flush() { for (let i = 0; i < 5; i++) { await Promise.resolve(); render() } },
    close() { slots.forEach(slot => slot?.cleanup?.()) },
  }
}

test('Views retains Monthly inputs, the original date calendar and location calendar with only the active child mounted', async () => {
  const view = mount()
  try {
    assert.match(view.kind(), /MonthlyAttendanceInputs/)
    assert.equal(view.tabs().length, 3)
    assert.equal(text(view.selected().children).trim(), 'Monthly inputs')
    view.tab('Date calendar').onClick(); view.render()
    assert.equal(view.kind(), 'AttendanceCalendar')
    assert.equal(text(view.selected().children).trim(), 'Date calendar')
    view.tab('Location calendar').onClick(); view.render()
    assert.match(view.kind(), /ManualLocationAttendanceGrid/)
    assert.equal(view.active().props.initialContext, null)
    view.tab('Monthly inputs').onClick(); view.render()
    assert.match(view.kind(), /MonthlyAttendanceInputs/)
    assert.deepEqual(view.active().props.metadata, [{ employeeId: 1 }])
    assert.ok(view.active().props.viewControls)
    assert.equal(typeof view.active().props.onViewStateChange, 'function')
  } finally { view.close() }
})

test('policy controls the default view while monthly metadata remains available to date-wise policies', async () => {
  const daily = mount({ group: { id: 3, attendanceMode: 'Date-wise', employeeIds: [1] } })
  const missing = mount({ monthlyInputRows: undefined })
  try {
    assert.equal(daily.kind(), 'AttendanceCalendar')
    assert.equal(daily.tab('Monthly inputs').disabled, false)
    daily.tab('Monthly inputs').onClick(); daily.render()
    assert.match(daily.kind(), /MonthlyAttendanceInputs/)
    assert.equal(missing.kind(), 'AttendanceCalendar')
    assert.equal(missing.tab('Monthly inputs').disabled, true)
    missing.tab('Monthly inputs').onClick(); missing.render()
    assert.equal(missing.kind(), 'AttendanceCalendar')
  } finally { daily.close(); missing.close() }
})

test('dirty edits, open review and upload/save busy states disable switching and preserve the active child', () => {
  const view = mount()
  try {
    const staleClick = view.tab('Date calendar').onClick
    for (const state of [{ dirty: true, busy: false }, { dirty: false, busy: true }, { dirty: true, busy: true }]) {
      view.report(state)
      assert.ok(view.tabs().every(tab => tab.disabled))
      assert.match(view.text(), /before changing view/)
      staleClick(); view.render()
      assert.match(view.kind(), /MonthlyAttendanceInputs/)
    }
    view.report({ dirty: false, busy: false })
    assert.ok(view.tabs().every(tab => !tab.disabled))
    view.tab('Date calendar').onClick(); view.render()
    assert.equal(view.kind(), 'AttendanceCalendar')
  } finally { view.close() }
})

test('location defaults respect rules or existing documents, but returning after another view always fetches fresh inputs', async () => {
  for (const ctx of [context({ hasLocationRules: true }), context({ document: { clientId: 7, month: '2026-10', rows: [{ employeeId: 1 }] } })]) {
    const view = mount()
    try {
      view.loads[0].resolve({ ok: true, data: ctx }); await view.flush()
      assert.match(view.kind(), /ManualLocationAttendanceGrid/)
      assert.equal(view.active().props.initialContext, ctx)
      view.tab('Monthly inputs').onClick(); view.render()
      const oldReport = view.active().props.onViewStateChange
      view.tab('Location calendar').onClick(); view.render()
      assert.equal(view.active().props.initialContext, null)
      oldReport({ dirty: true, busy: true }); view.render()
      assert.ok(view.tabs().every(tab => !tab.disabled))
    } finally { view.close() }
  }
})

test('late auto-location reads cannot discard selected/edited views, and client/month changes reset guards and stale reports', async () => {
  const view = mount()
  try {
    view.report({ dirty: true, busy: false })
    view.loads[0].resolve({ ok: true, data: context({ hasLocationRules: true }) }); await view.flush()
    assert.match(view.kind(), /MonthlyAttendanceInputs/)
    const oldReport = view.active().props.onViewStateChange
    view.render({ clientId: 8, reviewMonth: '2026-11' })
    oldReport({ dirty: true, busy: true }); view.render()
    assert.ok(view.tabs().every(tab => !tab.disabled))
    assert.deepEqual(view.loads.at(-1).args, [8, '2026-11'])
    view.tab('Date calendar').onClick(); view.render()
    view.loads.at(-1).resolve({ ok: true, data: context({ hasLocationRules: true }) }); await view.flush()
    assert.equal(view.kind(), 'AttendanceCalendar')
  } finally { view.close() }
})
