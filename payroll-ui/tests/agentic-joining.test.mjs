import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url), ts = require('typescript'), react = require('react'), jsx = require('react/jsx-runtime')
const node = name => Object.assign(() => null, { displayName: name })
const antd = Object.fromEntries(['Alert', 'Button', 'Modal', 'Segmented', 'Space', 'Tag'].map(name => [name, node(name)]))
const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
const load = path => {
  const result = {}
  new Function('exports', ts.transpileModule(readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(result)
  return result
}
const selection = load('utils/recruitmentJoiningSelection.ts')
const onboarding = load('utils/employeeOnboardingSelection.ts')
const stored = new Map()
globalThis.sessionStorage = { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) }
globalThis.window ||= { addEventListener() {}, removeEventListener() {} }

function mount(transport, initialProps = {}, choose = async request => request.choices[0]?.value) {
  let props = { clientId: 42, canAccept: true, offers: null, onChanged: async () => {}, ...initialProps }, cursor = 0, dirty = true, effects = [], output
  const tasks = new Map()
  const slots = [], completions = [], cancellations = [], prompts = []
  const hooks = { ...react,
    useState(initial) { const i = cursor++; slots[i] ||= { value: typeof initial === 'function' ? initial() : initial }; return [slots[i].value, next => { const value = typeof next === 'function' ? next(slots[i].value) : next; if (!Object.is(slots[i].value, value)) { slots[i].value = value; dirty = true } }] },
    useRef(initial) { const i = cursor++; slots[i] ||= { value: { current: initial } }; return slots[i].value },
    useMemo(factory, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { value: factory(), deps }; return slots[i].value },
    useCallback(factory, deps) { return hooks.useMemo(() => factory, deps) },
    useEffect(effect, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) { const cleanup = slots[i]?.cleanup; slots[i] = { deps }; effects.push(() => { cleanup?.(); slots[i].cleanup = effect() }) } },
  }
  const agent = { active: true, context: { clientId: 42 }, choose: async request => { prompts.push(request); return choose(request) }, complete: (...args) => completions.push(args), cancel: () => cancellations.push(true) }
  const exported = {}, code = ts.transpileModule(readFileSync(new URL('../src/components/RecruitmentOfferJoiningWorkspace.tsx', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
  new Function('exports', 'require', code)(exported, name => {
    if (name === 'react') return hooks
    if (name === 'react/jsx-runtime') return jsx
    if (name === 'antd') return antd
    if (name === '@ant-design/icons') return new Proxy({}, { get: (_, key) => node(String(key)) })
    if (name === '../services/recruitmentJoiningService') return transport
    if (name === '../utils/recruitmentJoiningSelection') return selection
    if (name === '../utils/employeeOnboardingSelection') return onboarding
    if (name === '../utils/recruitmentOfferDeletion') return { canHardDeleteRecruitmentOffers: () => false }
    if (name === 'react-router-dom') return { useNavigate: () => () => {}, useSearchParams: () => [new URLSearchParams(), () => {}] }
    if (name === './AuthGate') return { useAuthSession: () => ({ user: { id: 9100, permissions: [] } }) }
    if (name === '../hooks/useRecruitmentPreferences') return { useRecruitmentPreference: (_, initial) => hooks.useState(initial) }
    if (name === './agentic/RecruitmentAgenticContext') return { useRecruitmentAgenticTask: value => { tasks.set(value.id, value); return agent } }
    if (name === './layout/AppPageHeader') return { PageHeaderPortal: node('PageHeaderPortal') }
    if (name.endsWith('.css')) return {}
    return { __esModule: true, default: node(name) }
  })
  const render = next => {
    if (next) { props = { ...props, ...next }; dirty = true }
    for (let i = 0; dirty && i < 25; i++) { dirty = false; cursor = 0; effects = []; output = exported.default(props); effects.forEach(effect => effect()) }
    assert.equal(dirty, false, 'component settles')
  }
  const find = predicate => {
    const matches = [], walk = value => { if (Array.isArray(value)) value.forEach(walk); else if (react.isValidElement(value)) { if (predicate(value)) matches.push(value); Object.values(value.props).forEach(walk) } }
    walk(output); return matches
  }
  const settle = async () => { for (let i = 0; i < 4; i++) { await new Promise(resolve => setImmediate(resolve)); render() } }
  render()
  return { render, settle, run: context => tasks.get('joining').run(context), ready: () => tasks.get('joining').ready, agent, prompts, completions, cancellations, modal: () => find(value => value.type === antd.Modal)[0], table: () => find(value => value.type?.displayName === './DataTable')[0], button: label => find(value => value.type === antd.Button && (Array.isArray(value.props.children) ? value.props.children.join('') : String(value.props.children)) === label)[0] }
}

const row = (id, extra = {}) => ({ sourceType: 'Offer', sourceId: id, rowKey: `offer:${id}`, offerId: id, applicationId: id * 10, candidateId: id * 100, candidateCode: `C-${id}`, candidateName: `Synthetic ${id}`, clientId: 42, clientName: 'Synthetic client', positionTitle: 'Technician', jobLocation: 'Site A', proposedJoiningDate: '2026-11-30', offeredCtc: 240000, currency: 'INR', offerStatus: 'Released', acceptanceRecorded: false, importStatus: 'Pending acceptance', issue: '', ...extra })
const source = [row(7), row(0, { sourceType: 'Roster', sourceId: 7, rowKey: 'roster:7', rosterRowId: 7, applicationId: 0, candidateId: 0 }), row(8, { clientId: 99 }), row(9, { offerStatus: 'Draft' }), row(10, { acceptanceRecorded: true, offerStatus: 'Accepted' })]
const read = async () => ({ ok: true, data: structuredClone(source) })
const receipt = (value, status = 'Accepted') => ({ ok: true, data: { accepted: status === 'Accepted' ? 1 : 0, alreadyAccepted: 0, review: status === 'Review' ? 1 : 0, items: [{ ...value, status, message: status }] } })

test('agent joining asks scoped composite offers and writes only after explicit confirmation', async () => {
  const writes = []
  const host = mount({ getRecruitmentJoiningCandidates: read, acceptRecruitmentJoiningOffers: async chosen => { writes.push(chosen); return receipt(source[1]) } }, {}, async request => request.initialValue)
  await host.settle(); await host.run({ clientId: 42, rosterId: 7 }); host.render()
  assert.equal(writes.length, 0)
  assert.deepEqual(host.prompts[0].choices.map(item => item.value), ['single', 'bulk'])
  assert.deepEqual(host.prompts[1].choices.map(item => item.value), ['offer:7', 'roster:7'])
  assert.equal(host.prompts[1].initialValue, 'roster:7')
  assert.equal(host.modal().props.open, true)
  host.modal().props.onOk(); await host.settle()
  assert.deepEqual(writes, [{ clientId: 42, offerIds: [], rosterRowIds: [7] }])
  assert.equal(host.completions.length, 1)
  assert.equal(host.completions[0][1].rosterId, 7)
  assert.equal(host.completions[0][1].offerId, undefined)
  assert.equal(host.modal().props.open, false)
})

test('cancelled choice and confirmation create no acceptance and do not complete the task', async () => {
  let writes = 0
  const transport = { getRecruitmentJoiningCandidates: read, acceptRecruitmentJoiningOffers: async () => { writes++; return receipt(source[0]) } }
  const noChoice = mount(transport, {}, async () => null)
  await noChoice.settle(); await noChoice.run({ clientId: 42 }); noChoice.render()
  assert.equal(noChoice.modal().props.open, false)
  const host = mount(transport)
  await host.settle(); await host.run({ clientId: 42 }); host.render(); host.modal().props.onCancel(); host.render()
  assert.equal(host.modal().props.open, false); assert.equal(writes, 0); assert.equal(host.completions.length, 0); assert.equal(host.cancellations.length, 1)
})

test('review or failed API keeps confirmation open and never marks acceptance complete', async () => {
  for (const response of [receipt(source[0], 'Review'), { ok: false, error: 'Synthetic unavailable' }]) {
    const host = mount({ getRecruitmentJoiningCandidates: read, acceptRecruitmentJoiningOffers: async () => response })
    await host.settle(); await host.run({ clientId: 42 }); host.render(); host.modal().props.onOk(); await host.settle()
    assert.equal(host.completions.length, 0); assert.equal(host.modal().props.open, true)
  }
})

test('double confirmation submits once and a changed client discards a pending selection', async () => {
  let resolveWrite, writes = 0
  const host = mount({ getRecruitmentJoiningCandidates: read, acceptRecruitmentJoiningOffers: () => { writes++; return new Promise(resolve => { resolveWrite = resolve }) } })
  await host.settle(); await host.run({ clientId: 42 }); host.render()
  const confirm = host.modal().props.onOk; confirm(); confirm(); host.render(); assert.equal(writes, 1)
  resolveWrite(receipt(source[0])); await host.settle(); assert.equal(host.completions.length, 1)
  let resolveChoice
  const stale = mount({ getRecruitmentJoiningCandidates: read }, {}, () => new Promise(resolve => { resolveChoice = resolve }))
  await stale.settle(); const pending = stale.run({ clientId: 42 }); await stale.settle(); stale.render({ clientId: 99 }); resolveChoice('single'); await pending; stale.render()
  assert.equal(stale.modal().props.open, false); assert.equal(stale.completions.length, 0)
})

test('permission or client mismatch does not read candidate data for a task', async () => {
  let reads = 0
  const transport = { getRecruitmentJoiningCandidates: async () => { reads++; return read() } }
  const host = mount(transport, { canAccept: false }); await host.settle(); const before = reads
  assert.equal(host.ready(), false); await host.run({ clientId: 42 }); assert.equal(reads, before)
  const other = mount(transport); await other.settle(); const current = reads; await other.run({ clientId: 99 }); assert.equal(reads, current)
})

test('bulk acceptance reuses the visible native selection and never applies unselected or filtered offers', async () => {
  const writes = []
  const host = mount({ getRecruitmentJoiningCandidates: read, acceptRecruitmentJoiningOffers: async chosen => { writes.push(chosen); return receipt(source[0]) } }, {}, async () => 'bulk')
  await host.settle(); await host.run({ clientId: 42 }); host.render()
  assert.equal(host.prompts.length, 1); assert.equal(host.modal().props.open, false); assert.equal(writes.length, 0)
  assert.deepEqual(host.table().props.rowSelection.selectedRowKeys, [], 'bulk review starts without an automatic acceptance selection')
  const records = host.table().props.rows
  assert.deepEqual(records.map(row => row.id), ['offer:7', 'roster:7'])
  host.table().props.onVisibleRowsChange(records.filter(row => row.id === 'offer:7')); host.render()
  host.table().props.rowSelection.onChange(['offer:7', 'roster:7']); host.render()
  host.button('Mark selected accepted (1)').props.onClick(); await host.settle()
  assert.deepEqual(writes, [{ clientId: 42, offerIds: [7], rosterRowIds: [] }])
  assert.equal(host.completions.length, 1); assert.match(host.completions[0][0], /1 acceptances recorded/)
})
