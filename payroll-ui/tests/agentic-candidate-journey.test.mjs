import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url), ts = require('typescript'), react = require('react'), jsx = require('react/jsx-runtime')
const node = name => Object.assign(() => null, { displayName: name })
const antd = Object.fromEntries(['Badge', 'Button', 'Card', 'Checkbox', 'Drawer', 'Empty', 'Form', 'Input', 'Modal', 'Popconfirm', 'Select', 'Space', 'Tag'].map(name => [name, node(name)]))
antd.Form.Item = node('Form.Item'); antd.Input.TextArea = node('Input.TextArea'); antd.Empty.PRESENTED_IMAGE_SIMPLE = 'empty'; antd.message = { success() {}, warning() {} }
const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
const windows = new Map()
globalThis.window ||= {}
window.localStorage ||= { getItem: key => windows.get(key) ?? null, setItem: (key, value) => windows.set(key, value) }
const card = (applicationId, candidateId = applicationId * 10) => ({ applicationId, candidateId, positionId: 11, applicationCode: `APP-${applicationId}`, candidateName: `Synthetic candidate ${candidateId}`, candidateEmail: 'synthetic@example.test', stageStatus: 'Active', elapsedSeconds: 0 })
const board = { clientId: 42, pipelineVersionId: 7, positionId: 11, positionTitle: 'Technician', lanes: [{ stageId: 3, stageCode: 'SCREENING', stageName: 'Screening', stageType: 'Screening', stageScope: 'Application', displayOrder: 1, slaWarningMinutes: 0, processDocumentRequirements: [], applications: [card(101), card(102)] }] }
const targets = { postings: [], positions: [{ id: 11, clientId: 42, clientName: 'Synthetic client', positionCode: 'SYN-11', positionTitle: 'Technician', candidateCount: 2 }, { id: 99, clientId: 99, clientName: 'Other client', positionCode: 'OTHER-99', positionTitle: 'Other position', candidateCount: 1 }] }
const transitions = [{ id: 31, actionLabel: 'Send for panel review', requiresReason: true }, { id: 32, actionLabel: 'Return for review', requiresReason: false }]

function mount(extra = {}, choose = async question => question.choices[0]?.value) {
  let cursor = 0, dirty = true, effects = [], output, task
  const slots = [], completions = [], cancellations = [], prompts = [], writes = [], reads = []
  const hooks = { ...react,
    useState(initial) { const i = cursor++; slots[i] ||= { value: typeof initial === 'function' ? initial() : initial }; return [slots[i].value, next => { const value = typeof next === 'function' ? next(slots[i].value) : next; if (!Object.is(slots[i].value, value)) { slots[i].value = value; dirty = true } }] },
    useRef(initial) { const i = cursor++; slots[i] ||= { value: { current: initial } }; return slots[i].value },
    useMemo(factory, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { value: factory(), deps }; return slots[i].value },
    useCallback(factory, deps) { return hooks.useMemo(() => factory, deps) },
    useEffect(effect, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) { const cleanup = slots[i]?.cleanup; slots[i] = { deps }; effects.push(() => { cleanup?.(); slots[i].cleanup = effect() }) } },
  }
  const transport = {
    getRecruitmentPipelineTargets: async () => structuredClone(targets), getRecruitmentWorkLocations: async () => [], getRecruitmentPipelineBoard: async () => structuredClone(board),
    getRecruitmentApplicationTransitions: async id => { reads.push(id); return structuredClone(transitions) },
    transitionRecruitmentApplication: async (...args) => { writes.push(args); return { ok: true, data: { status: 'Pending Approval', message: 'Approval requested from the configured panel.' } } }, ...extra,
  }
  const agent = { active: true, context: { clientId: 42 }, choose: async question => { prompts.push(question); return choose(question) }, complete: (...args) => completions.push(args), cancel: () => cancellations.push(true) }
  const exported = {}, code = ts.transpileModule(readFileSync(new URL('../src/components/RecruitmentPipelineBoard.tsx', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
  new Function('exports', 'require', code)(exported, name => {
    if (name === 'react') return hooks
    if (name === 'react/jsx-runtime') return jsx
    if (name === 'antd') return antd
    if (name === '@ant-design/icons') return new Proxy({}, { get: (_, key) => node(String(key)) })
    if (name === '../services/recruitmentOrchestrationService') return transport
    if (name === './AuthGate') return { useAuthSession: () => ({ user: { id: 9100, permissions: ['settings.manage'] } }) }
    if (name === './agentic/RecruitmentAgenticContext') return { useRecruitmentAgenticTask: value => { task = value; return agent } }
    if (name === '../hooks/useRecruitmentPreferences') return { useSessionPreference: (_, initial) => hooks.useState(initial) }
    if (name === '../utils/recruitmentWorkLocation') return { matchesRecruitmentWorkLocation: () => true, recruitmentWorkLocationLabel: () => '' }
    if (name === '../utils/usePipelineClock') return { usePipelineClock: () => 0 }
    if (name === '../utils/usePipelineScroller') return { usePipelineScroller: () => ({ ref: { current: null }, onKeyDown() {} }) }
    if (name.endsWith('.css')) return {}
    return { __esModule: true, default: node(name) }
  })
  const render = () => {
    for (let i = 0; dirty && i < 25; i++) { dirty = false; cursor = 0; effects = []; output = exported.default({ initialClientId: 42, availableClients: [{ value: 42, label: 'Synthetic client' }], displayMode: 'table' }); effects.forEach(effect => effect()) }
    assert.equal(dirty, false, 'pipeline component settles')
  }
  const find = predicate => { const matches = [], walk = value => { if (Array.isArray(value)) value.forEach(walk); else if (react.isValidElement(value)) { if (predicate(value)) matches.push(value); Object.values(value.props).forEach(walk) } }; walk(output); return matches }
  const settle = async () => { for (let i = 0; i < 5; i++) { await new Promise(resolve => setImmediate(resolve)); render() } }
  render()
  return { render, settle, run: context => task.run(context), prompts, completions, cancellations, reads, writes, modal: () => find(value => value.type === antd.Modal && String(value.props.title).includes('Send for panel review'))[0], reason: () => find(value => value.type === antd.Input.TextArea && value.props.placeholder === 'Add a clear decision note.')[0] }
}

test('candidate journey lists only selected-client positions and current permitted transitions; opening is read-only', async () => {
  const host = mount(); await host.settle(); await host.run({ clientId: 42 }); host.render()
  assert.deepEqual(host.prompts[0].choices.map(item => item.value), ['position:11'])
  assert.deepEqual(host.prompts[1].choices.map(item => item.value), [101, 102])
  assert.deepEqual(host.prompts[2].choices.map(item => item.value), [31, 32])
  assert.deepEqual(host.reads, [101]); assert.equal(host.writes.length, 0); assert.equal(host.completions.length, 0)
  assert.equal(host.modal().props.open, true); assert.equal(host.modal().props.okButtonProps.disabled, true)
})

test('existing context skips redundant record choices; native reason and successful pending-approval receipt are preserved', async () => {
  const host = mount(); await host.settle(); await host.run({ clientId: 42, positionId: 11, applicationId: 102 }); host.render()
  assert.equal(host.prompts.length, 1); assert.equal(host.prompts[0].title, 'Which configured action should we review?')
  host.reason().props.onChange({ target: { value: 'Reviewed the real interview evidence.' } }); host.render()
  assert.equal(host.modal().props.okButtonProps.disabled, false); host.modal().props.onOk(); await host.settle()
  assert.deepEqual(host.writes, [[102, 31, 'Reviewed the real interview evidence.']])
  assert.deepEqual(host.completions, [['Approval requested from the configured panel.', { candidateId: 1020, applicationId: 102, positionId: 11 }, { suggestNext: false }]])
})

test('failed candidate transition remains in native confirmation and never completes', async () => {
  const host = mount({ transitionRecruitmentApplication: async () => ({ ok: false, error: 'Required evidence missing.' }) }); await host.settle(); await host.run({ clientId: 42, positionId: 11, applicationId: 101 }); host.render()
  host.reason().props.onChange({ target: { value: 'Please review.' } }); host.render(); host.modal().props.onOk(); await host.settle()
  assert.equal(host.modal().props.open, true); assert.equal(host.completions.length, 0)
})

test('duplicate native confirmation sends once and cancelled review creates no success receipt', async () => {
  let resolveWrite, writes = 0
  const host = mount({ transitionRecruitmentApplication: () => { writes++; return new Promise(resolve => { resolveWrite = resolve }) } }); await host.settle(); await host.run({ clientId: 42, positionId: 11, applicationId: 101 }); host.render()
  host.reason().props.onChange({ target: { value: 'Confirmed with the panel.' } }); host.render()
  const submit = host.modal().props.onOk; submit(); submit(); host.render(); assert.equal(writes, 1)
  resolveWrite({ ok: true, data: { status: 'Moved', message: 'Candidate moved to the configured next stage.' } }); await host.settle(); assert.equal(host.completions.length, 1)
  const cancelled = mount(); await cancelled.settle(); await cancelled.run({ clientId: 42, positionId: 11, applicationId: 101 }); cancelled.render(); cancelled.modal().props.onCancel(); cancelled.render()
  assert.equal(cancelled.cancellations.length, 1); assert.equal(cancelled.writes.length, 0); assert.equal(cancelled.completions.length, 0)
})
