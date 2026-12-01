import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const source = ts.transpileModule(readFileSync(new URL('../src/pages/LeaveAttendancePage.tsx', import.meta.url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText
function mount() {
  const slots = [], effects = [], requests = [], navigations = []
  let cursor = 0, dirty = true, tree, scope, props = { activeMenu: 'Attendance Policies', onSelectMenu() {} }
  const different = (a, b) => !a || !b || a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]))
  const react = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial } },
    useMemo(fn, deps) { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value },
    useCallback(fn, deps) { return this.useMemo(fn, deps) },
    useEffect(fn, deps) { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) { const prior = slots[i]; slots[i] = { deps }; effects.push(() => { prior?.cleanup?.(); slots[i].cleanup = fn() }) } },
  }
  // Transpiled named hooks are invoked without a receiver.
  react.useCallback = (fn, deps) => react.useMemo(() => fn, deps)
  const params = new URLSearchParams(), exports = {}
  new Function('exports', 'require', source)(exports, name => {
    if (name === 'react') return react
    if (name === 'react/jsx-runtime') return jsx
    if (name === 'react-router-dom') return { useSearchParams: () => [params, (...args) => navigations.push(args)] }
    if (name === 'antd') return { Alert: 'Alert', Button: 'Button', Segmented: 'Segmented' }
    if (name === '../components/AuthGate') return { useAuthSession: () => ({ user: { id: 1, clientId: 0, permissions: ['settings.manage'] } }) }
    if (name === '../components/agentic/PayrollAgenticBridge') return { usePayrollAgenticPage: value => { scope = value } }
    if (name === '../components/ToastProvider') return { useToast: () => () => {} }
    if (name === '../components/ClientOption') return { clientChoice: value => ({ value: value.id, label: value.name }) }
    if (name === '../services/payrollService') return { getClientsResult: async (...args) => { requests.push(args); return { ok: true, data: [{ id: 51, name: 'Test', isActive: true }, { id: 52, name: 'Other Test', isActive: true }] } } }
    if (name === '../hooks/useRecruitmentPreferences') return { RecruitmentViewContext: { Provider: 'ViewProvider' }, useSessionPreference: (key, initial) => react.useState(key.startsWith('attendance.settings.client:') ? 51 : key.startsWith('attendance.settings.view:') ? 'Cards' : initial) }
    if (name === '../components/layout/AppPageHeader') return { PageHeaderPortal: 'PageHeaderPortal' }
    return { __esModule: true, default: name.replace(/^.*\//, '') }
  })
  const walk = (predicate, node) => Array.isArray(node) ? node.flatMap(child => walk(predicate, child)) : node?.props ? [...(predicate(node.props, node) ? [node] : []), ...['children', 'action'].flatMap(key => walk(predicate, node.props[key]))] : []
  const all = predicate => walk(predicate, tree)
  const render = next => { if (next) props = { ...props, ...next }; let count = 0; do { dirty = false; cursor = 0; tree = exports.default(props); effects.splice(0).forEach(fn => fn()); if (++count > 25) throw Error('Page hooks did not settle') } while (dirty) }
  render()
  return { requests, navigations, render, scope: () => scope, all,
    wrapper: () => all(p => p.style?.display === 'contents')[0],
    view: () => all((_p, node) => node.type === 'ViewProvider')[0].props.value,
    client: () => all(p => p.testId === 'attendance-client')[0].props,
    async flush() { await new Promise(resolve => setImmediate(resolve)); render() },
    close() { slots.forEach(slot => slot?.cleanup?.()) },
  }
}

test('Agentic completion refresh remounts the same policy manager without changing client, view or menu', async () => {
  const h = mount()
  try {
    await h.flush()
    const before = h.wrapper().key, beforeView = structuredClone(h.view())
    assert.equal(h.wrapper().props.children.type, 'AttendanceGroupsManager')
    assert.equal(h.wrapper().props.children.props.fixedClientId, 51)
    assert.equal(h.scope().task, 'attendance-policy')
    h.render(); await h.flush()
    assert.equal(h.wrapper().key, before, 'ordinary renders and reference loading do not refresh the native editor')
    h.scope().refresh(); h.render(); await h.flush()
    assert.notEqual(h.wrapper().key, before)
    assert.equal(h.wrapper().props.children.type, 'AttendanceGroupsManager')
    assert.equal(h.client().value, 51); assert.deepEqual(h.view(), beforeView)
    assert.equal(h.requests.length, 1, 'refresh only remounts saved settings; it does not reset/reload client scope')
    assert.deepEqual(h.navigations, [])
  } finally { h.close() }
})

test('a retained refresh from another client cannot remount the current policy editor', async () => {
  const h = mount()
  try {
    await h.flush(); const stale = h.scope().refresh
    h.client().onChange(52); h.render(); await h.flush()
    const before = h.wrapper().key
    stale(); h.render(); await h.flush()
    assert.equal(h.wrapper().key, before); assert.equal(h.client().value, 52)
    h.scope().refresh(); h.render(); await h.flush()
    assert.notEqual(h.wrapper().key, before)
    assert.equal(h.wrapper().props.children.props.fixedClientId, 52); assert.equal(h.view().view, 'Cards')
    assert.deepEqual(h.navigations, [])
  } finally { h.close() }
})

test('workflow completion refreshes only successful saves in the same page client', () => {
  const filename = new URL('../src/components/agentic/PayrollAgenticProvider.tsx', import.meta.url)
  const file = ts.createSourceFile(filename.pathname, readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let callback
  const visit = node => {
    if (ts.isVariableDeclaration(node) && node.name.getText(file) === 'done' && ts.isArrowFunction(node.initializer)) callback = node.initializer
    ts.forEachChild(node, visit)
  }
  visit(file)
  assert.ok(callback, 'exercise the actual workflow completion handler')
  const output = ts.transpileModule(`exports.done = ${callback.getText(file)}`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  for (const scenario of [
    { clientId: 51, result: { message: 'Saved' }, refreshes: 1, paused: false },
    { clientId: 51, result: { message: 'Paused', pending: true, resumeDraft: true }, refreshes: 0, paused: true },
    { clientId: 51, result: { message: 'Save failed. Review and try again.', pending: true, resumeDraft: true }, refreshes: 0, paused: true },
    { clientId: 51, result: { message: 'Cancelled', pending: true }, refreshes: 0, paused: false },
    { clientId: 52, result: { message: 'Saved for another client' }, refreshes: 0, paused: false },
  ]) {
    let refreshes = 0, task = { id: 'attendance-policy' }, phase, revision = 0
    const messages = [], module = {}
    new Function('exports', 'append', 'setTask', 'setPhase', 'setRevision', 'page', 'clientId', output)(
      module, (...args) => messages.push(args), update => { task = update(task) }, value => { phase = value }, update => { revision = update(revision) },
      { clientId: scenario.clientId, refresh: () => refreshes++ }, 51)
    module.done(scenario.result)
    assert.equal(refreshes, scenario.refreshes, scenario.result.message)
    assert.equal(Boolean(task?.paused), scenario.paused)
    assert.equal(phase, 'journey'); assert.equal(revision, 1)
    assert.equal(messages[0][2], scenario.result.pending ? 'info' : 'success')
  }
})
