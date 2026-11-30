import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const compile = path => ts.transpileModule(readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const refreshCode = compile('hooks/useRecruitmentRefresh.ts')
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
const equal = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]))

function hooksFixture() {
  const slots = []; let cursor = 0, effects = [], dirty = true
  const hooks = {
    useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial } },
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useEffect(fn, deps) { const i = cursor++; if (!slots[i] || !equal(slots[i].deps, deps)) { const old = slots[i]; slots[i] = { deps, cleanup: old?.cleanup }; effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = fn() }) } },
    useMemo(fn, deps) { const i = cursor++; if (!slots[i] || !equal(slots[i].deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value },
    useCallback(fn, deps) { const i = cursor++; if (!slots[i] || !equal(slots[i].deps, deps)) slots[i] = { deps, value: fn }; return slots[i].value },
  }
  return { hooks, render(fn) { let count = 0; do { dirty = false; cursor = 0; effects = []; fn(); effects.forEach(effect => effect()); if (++count > 40) throw Error('Refresh fixture did not settle') } while (dirty) }, unmount() { slots.forEach(slot => slot?.cleanup?.()) } }
}
function environment() {
  const previous = globalThis.window, events = [], target = new EventTarget()
  const dispatch = target.dispatchEvent.bind(target); target.dispatchEvent = event => { events.push(event); return dispatch(event) }
  globalThis.window = target
  return { events, restore: () => { globalThis.window = previous } }
}
const flush = async render => { for (let i = 0; i < 16; i++) { await Promise.resolve(); render?.() } }

test('refresh coalesces same-client events, defers during editing, and discards old-client pending work', async () => {
  const env = environment(), view = hooksFixture(), module = {}
  new Function('exports', 'require', refreshCode)(module, () => view.hooks)
  let clientId = 55, enabled = false, calls = 0
  const render = () => view.render(() => module.useRecruitmentRefresh(clientId, () => { calls++ }, enabled))
  render()
  module.notifyRecruitmentChanged({ clientId: 70 }); module.notifyRecruitmentChanged({ clientId: 55 }); module.notifyRecruitmentChanged({ clientId: 55 }); await flush(render)
  assert.equal(calls, 0)
  enabled = true; render(); await flush(render); assert.equal(calls, 1)
  enabled = false; render(); module.notifyRecruitmentChanged({ clientId: 55 }); await flush(render)
  clientId = 70; enabled = true; render(); await flush(render); assert.equal(calls, 1)
  module.notifyRecruitmentChanged({ clientId: 70 }); await flush(render); assert.equal(calls, 2)
  view.unmount(); module.notifyRecruitmentChanged({ clientId: 70 }); await flush(); assert.equal(calls, 2); env.restore()
})

test('editing that begins while a reader is in flight preserves the form and refreshes only after it is safe', async () => {
  const env = environment(), view = hooksFixture(), module = {}, gate = deferred()
  new Function('exports', 'require', refreshCode)(module, () => view.hooks)
  let enabled = true, reads = 0, applied = 0
  const render = () => view.render(() => module.useRecruitmentRefresh(55, async safe => { if (++reads === 1) await gate.promise; if (!safe()) return false; applied++ }, enabled))
  render(); module.notifyRecruitmentChanged({ clientId: 55 }); await flush(render); assert.equal(reads, 1)
  enabled = false; render(); gate.resolve(); await flush(render); assert.equal(applied, 0)
  enabled = true; render(); await flush(render); assert.equal(reads, 2); assert.equal(applied, 1)
  view.unmount(); env.restore()
})

test('notifications reuse roster, employee and action refresh events without exposing any business payload', () => {
  const env = environment(), module = {}; new Function('exports', 'require', refreshCode)(module, () => ({}))
  module.notifyRecruitmentChanged({ clientId: 55, taskId: 'onboarding' })
  assert.deepEqual(env.events.map(event => event.type), ['recruitment:changed', 'recruitment:roster-changed', 'employees:changed', 'hrms:actions-changed'])
  assert.deepEqual(env.events[0].detail, { clientId: 55, taskId: 'onboarding' })
  module.notifyRecruitmentChanged({ clientId: 0 }); assert.equal(env.events.length, 4); env.restore()
})

test('the actual PipelineWorkspace event refresh reads new demand without automatically starting a hiring case', async () => {
  const env = environment(), view = hooksFixture(), refresh = {}, component = {}, starts = []
  window.location = { search: '', pathname: '/recruitment/hiring-pipeline' }; window.localStorage = { getItem: () => null, setItem() {} }; window.setInterval = () => 1; window.clearInterval = () => {}
  new Function('exports', 'require', refreshCode)(refresh, () => view.hooks)
  let added = false, reads = 0
  const payload = () => ({ clientId: 55, lanes: [], unassignedDemandCards: added ? [{ id: 8, hasWorkOrder: true, hiringCaseId: 0, requisitionId: 4, pipelineVersionId: 3, needsPipelineSelection: false, status: 'Active', workOrderLineId: 9 }] : [] })
  new Function('exports', 'require', compile('components/RecruitmentPipelineWorkspace.tsx'))(component, name => {
    if (name === 'react') return view.hooks
    if (name === 'react/jsx-runtime') return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) }
    if (name === '../hooks/useRecruitmentRefresh') return refresh
    if (name === './AuthGate') return { useAuthSession: () => ({ user: { id: 1, clientId: null, permissions: ['settings.manage'] } }) }
    if (name === '../hooks/useRecruitmentPreferences') return { useRecruitmentView: () => 'Cards', useRecruitmentPipelineDisplay: () => 'pipeline', useSessionPreference: (_, initial) => view.hooks.useState(initial) }
    if (name === 'react-router-dom') return { useNavigate: () => () => {} }
    if (name === '../services/recruitmentOrchestrationService') return { getRecruitmentPipelineWorkspace: async () => { reads++; return payload() }, getRecruitmentWorkLocations: async () => [] }
    if (name === '../services/recruitmentCaseService') return { startRecruitmentHiringCase: async (...args) => { starts.push(args); return { ok: true } } }
    if (name === '../utils/recruitmentPipelineJourney') return { recruitmentJourneyLanes: () => [] }
    if (name === '../utils/recruitmentPipelineOwnership') return { pipelineOwnershipLegend: [] }
    if (name === '../types/recruitmentPipelineView') return { recruitmentPipelineDisplayOptions: [] }
    if (name === './agentic/RecruitmentAgenticContext') return { useRecruitmentAgenticTask: () => ({ active: false }) }
    if (name === 'antd' || name === '@ant-design/icons') return new Proxy({}, { get: (_, key) => String(key) })
    return { __esModule: true, default: name }
  })
  const render = () => view.render(() => component.default({ initialClientId: 55 }))
  render(); await flush(render); assert.deepEqual(starts, [])
  const before = reads; added = true; refresh.notifyRecruitmentChanged({ clientId: 55, taskId: 'work-order' }); await flush(render)
  assert.equal(reads, before + 1); assert.deepEqual(starts, [], 'event path must disable native automatic-start writes')
  view.unmount(); env.restore()
})
