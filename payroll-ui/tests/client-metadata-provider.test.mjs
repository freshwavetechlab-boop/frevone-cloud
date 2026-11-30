import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const compile = file => ts.transpileModule(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const evaluate = (file, dependencies) => { const exports = {}; new Function('exports', 'require', compile(file))(exports, name => dependencies[name] || {}); return exports }
const service = evaluate('services/clientMetadataService.ts', { './payrollService': { getClients: async () => [], getEmployeeDirectoryClients: async () => [], clearClientDirectoryCache() {} }, './clientRequestScope': { clientDirectoryScopeVersion: () => 1 } })
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes }); return { promise, resolve } }
const user = (extras = {}) => ({ id: 1, permissions: ['employees.view'], ...extras })
const empty = new Map()

function mount(initialUser, cache) {
  const slots = [], listeners = new Map(), timers = new Map(), invalidations = []
  let cursor = 0, dirty = true, effects = [], tree, sessionUser = initialUser, nextTimer = 0, employeeChanged
  const different = (a, b) => !a || !b || a.length !== b.length || a.some((value, index) => !Object.is(value, b[index]))
  const react = {
    useState: initial => { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useEffect: (fn, deps) => { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) { const old = slots[i]; slots[i] = { deps, cleanup: old?.cleanup }; effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = fn() }) } },
  }
  const previousWindow = globalThis.window
  globalThis.window = { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name), setTimeout: fn => { timers.set(++nextTimer, fn); return nextTimer }, clearTimeout: id => timers.delete(id) }
  const source = evaluate('components/ClientMetadataProvider.tsx', {
    react, 'react/jsx-runtime': jsx,
    './AuthGate': { useAuthSession: () => sessionUser ? { user: sessionUser, activeClientId: sessionUser.clientId || 0 } : null },
    '../hooks/useClientMetadata': { ClientMetadataContext: { Provider: 'MetadataProvider' }, emptyClientMetadata: empty },
    '../services/clientMetadataService': { clientMetadataScope: service.clientMetadataScope, canReadClientEmployeeCounts: service.canReadClientEmployeeCounts, clientMetadataCache: cache,
      invalidateClientMetadata: () => { invalidations.push(true); cache.clear() } },
    '../services/employeeMasterChanges': { onEmployeeMasterSaved: (id, callback) => { assert.equal(id, 0); employeeChanged = callback; return () => { employeeChanged = null } } },
  })
  const render = nextUser => { if (nextUser !== undefined) sessionUser = nextUser; let iterations = 0; do { dirty = false; cursor = 0; effects = []; tree = source.default({ children: 'Workspace' }); effects.forEach(fn => fn()); if (++iterations > 20) throw Error('Provider did not settle') } while (dirty); return tree }
  render()
  return { render, value: () => tree.props.value, invalidations, event: name => listeners.get(name)?.(), changed: () => employeeChanged?.(),
    async flush() { for (let i = 0; i < 8; i++) { await Promise.resolve(); render() } },
    runTimers() { const due = [...timers.values()]; timers.clear(); due.forEach(fn => fn()) },
    close() { slots.forEach(slot => slot?.cleanup?.()); assert.equal(listeners.size, 0); globalThis.window = previousWindow },
  }
}

test('the shell provider loads one shared pair, supplies counts/logos and ignores the previous user response', async () => {
  const clients = [], counts = []
  const cache = service.createClientMetadataCache(() => { const pending = deferred(); clients.push(pending); return pending.promise }, () => { const pending = deferred(); counts.push(pending); return pending.promise })
  const view = mount(user(), cache)
  try {
    await view.flush()
    assert.equal(clients.length, 1); assert.equal(counts.length, 1)
    view.render(user({ id: 2, clientId: 9 })); await view.flush()
    assert.equal(view.value().size, 0)
    clients[1].resolve([{ id: 9, logoDataUrl: 'current-logo' }]); counts[1].resolve([{ id: 9, activeEmployeeCount: 104 }]); await view.flush()
    assert.deepEqual(view.value().get(9), { id: 9, logoDataUrl: 'current-logo', activeEmployeeCount: 104 })
    clients[0].resolve([{ id: 8, logoDataUrl: 'old-logo' }]); counts[0].resolve([{ id: 8, activeEmployeeCount: 99 }]); await view.flush()
    assert.equal(view.value().has(8), false)
    view.event('focus'); await view.flush()
    assert.equal(clients.length, 2); assert.equal(counts.length, 2)
  } finally { view.close() }
})

test('without employee read permission only logos are requested; logout drops context immediately', async () => {
  let logos = 0, counts = 0
  const cache = service.createClientMetadataCache(async () => { logos++; return [{ id: 9, logoDataUrl: 'logo' }] }, async () => { counts++; return [{ id: 9, activeEmployeeCount: 0 }] })
  const view = mount(user({ permissions: ['workflow.manage'] }), cache)
  try {
    await view.flush()
    assert.equal(logos, 1); assert.equal(counts, 0)
    assert.equal(view.value().get(9).activeEmployeeCount, undefined)
    view.event('payroll:unauthorized'); view.render()
    assert.equal(view.value().size, 0)
    view.render(null)
    assert.equal(view.value().size, 0)
  } finally { view.close() }
})

test('save notifications debounce one refresh, reuse current authorization and unsubscribe on unmount', async () => {
  let logos = 0, counts = 0
  const cache = service.createClientMetadataCache(async () => { logos++; return [{ id: 9, logoDataUrl: `logo-${logos}` }] }, async () => { counts++; return [{ id: 9, activeEmployeeCount: counts }] })
  const view = mount(user(), cache)
  try {
    await view.flush()
    for (let i = 0; i < 20; i++) { view.changed(); view.event('hrms:actions-changed') }
    assert.equal(logos, 1); assert.equal(counts, 1)
    view.runTimers(); await view.flush()
    assert.equal(logos, 2); assert.equal(counts, 2)
    assert.equal(view.value().get(9).activeEmployeeCount, 2)
  } finally { view.close() }
})
