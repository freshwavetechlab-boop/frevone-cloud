import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = ts.transpileModule(readFileSync(new URL('../src/components/RecruitmentGlobalTalentPool.tsx', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'Fragment' }
const walk = (node, predicate) => Array.isArray(node) ? node.flatMap(child => walk(child, predicate)) : node?.props ? [...(predicate(node.props, node) ? [node.props] : []), ...['children'].flatMap(key => walk(node.props[key], predicate))] : []

function mount({ activeTab = 'matches', userClient = null, permissions = ['settings.manage'], externalPositions = true } = {}) {
  const slots = [], tasks = new Map(), completed = [], questions = [], calls = []; let cursor = 0, dirty = true, effects = [], tree, active = '', answers = []
  let positions = [{ id: 9, clientId: 55, positionCode: 'POS9', positionTitle: 'Synthetic officer', status: 'Open', jobDescriptionStatus: 'Approved' }, { id: 10, clientId: 70, positionCode: 'OTHER', positionTitle: 'Other client role', status: 'Open', jobDescriptionStatus: 'Approved' }], refresh, positionReads = 0
  const different = (a, b) => !a || !b || a.length !== b.length || a.some((value, index) => !Object.is(value, b[index]))
  const hooks = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial } },
    useEffect(fn, deps) { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) { const old = slots[i]; slots[i] = { deps, cleanup: old?.cleanup }; effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = fn() }) } },
    useMemo(fn, deps) { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value },
    useCallback(fn, deps) { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) slots[i] = { deps, value: fn }; return slots[i].value },
  }
  const previousWindow = globalThis.window; globalThis.window = { setTimeout: fn => { void Promise.resolve().then(fn); return 1 }, clearTimeout() {} }
  const exported = {}
  new Function('exports', 'require', source)(exported, name => {
    if (name === 'react') return hooks
    if (name === 'react/jsx-runtime') return jsx
    if (name === './AuthGate') return { useAuthSession: () => ({ user: { clientId: userClient, permissions } }) }
    if (name === '../hooks/useRecruitmentPreferences') return { useRecruitmentView: () => 'Cards', useRecruitmentPreference: (_, initial) => hooks.useState(initial) }
    if (name === '../hooks/useRecruitmentRefresh') return { useRecruitmentRefresh(_, callback) { refresh = callback } }
    if (name === '../services/recruitmentService') return { getRecruitmentOpenPositions: async () => { positionReads++; return positions } }
    if (name === './agentic/RecruitmentAgenticContext') return { useRecruitmentAgenticTask: task => { tasks.set(task.id, task); return { active: active === task.id, choose: async choice => { questions.push(choice); return answers.shift() ?? null }, complete: (message, patch, options) => { if (active === task.id) completed.push({ message, patch, options }) }, cancel() {} } } }
    if (name === '../services/recruitmentTalentService') return { getGlobalTalentPoolCandidates: async () => [], getTalentPoolMatches: async () => [], runTalentPoolMatch: async positionId => { calls.push(positionId); return { ok: true, data: { scored: 2, queued: 1, skipped: 0, warnings: [], matches: [] } } } }
    if (name === 'antd' || name === '@ant-design/icons') return new Proxy({}, { get: (_, key) => String(key) })
    return { __esModule: true, default: name }
  })
  const render = () => { let count = 0; do { dirty = false; cursor = 0; effects = []; tree = exported.default({ activeTab, clientId: 55, initialPositionId: 9, contextPositions: externalPositions ? positions : undefined, onViewCandidate() {} }); effects.forEach(fn => fn()); if (++count > 30) throw Error('Global pool fixture did not settle') } while (dirty) }
  const flush = async () => { for (let i = 0; i < 12; i++) { await Promise.resolve(); render() } }
  render()
  return { tasks, completed, questions, calls, flush,
    async run(id, context, selected = []) { active = id; answers = selected; await flush(); assert.equal(tasks.get(id).enabled, true); await tasks.get(id).run({ clientId: 55, ...context }); await flush() },
    child: name => walk(tree, (_, node) => node.type === name)[0],
    setPositions: rows => { positions = rows }, positionReads: () => positionReads,
    refresh: async (safe = () => true) => { await refresh(safe); await flush() },
    cleanup() { slots.forEach(slot => slot?.cleanup?.()); globalThis.window = previousWindow },
  }
}

test('standalone pool refresh updates vacancy options while inherited positions avoid duplicate HR reads', async () => {
  const view = mount({ externalPositions: false })
  try {
    await view.flush(); assert.equal(view.positionReads(), 1)
    view.setPositions([{ id: 12, clientId: 55, positionCode: 'NEW12', positionTitle: 'New role', status: 'Open', jobDescriptionStatus: 'Approved' }])
    await view.refresh(() => false)
    await view.run('bulk-ats', {}, [9, 'cancel']); assert.deepEqual(view.questions[0].choices.map(row => row.value), [9])
    await view.refresh(); await view.run('bulk-ats', {}, [12, 'cancel'])
    assert.deepEqual(view.questions.at(-2).choices.map(row => row.value), [12])
  } finally { view.cleanup() }
  const inherited = mount()
  try { await inherited.refresh(); assert.equal(inherited.positionReads(), 0) } finally { inherited.cleanup() }
})

test('bulk bank upload opens existing global resume parser and completes only final successful receipt', async () => {
  const view = mount({ activeTab: 'resumes' })
  try {
    await view.run('bulk-resume-bank', {})
    const parser = view.child('./RecruitmentResumeIntake')
    assert.equal(parser.open, true); assert.equal(parser.initialMode, 'bulk'); assert.equal(parser.talentPoolOnly, true)
    assert.deepEqual(view.calls, []); assert.equal(view.completed.length, 0)
    await parser.onCompleted({ imported: 2, items: [{ success: true }, { success: true }] })
    assert.match(view.completed[0].message, /2 reviewed resume/); assert.equal(view.completed[0].patch.applicationId, 0)
  } finally { view.cleanup() }
})

test('bulk ATS uses exact native engine only after scoped job and explicit scope confirmation', async () => {
  const view = mount()
  try {
    assert.deepEqual(view.calls, [])
    await view.run('bulk-ats', { positionId: 10 }, [9, 'run'])
    assert.deepEqual(view.questions[0].choices.map(choice => choice.value), [9])
    assert.match(view.questions[1].description, /global Resume Bank/)
    assert.deepEqual(view.calls, [9]); assert.match(view.completed[0].message, /2 scored · 1 queued/)
    assert.equal(view.completed[0].options.suggestNext, false)
  } finally { view.cleanup() }
})

test('client-bound or candidate-only users cannot start administrative bulk ATS', async () => {
  for (const access of [{ userClient: 55 }, { permissions: ['recruitment.candidate.manage'] }]) {
    const view = mount(access)
    try { await view.flush(); assert.equal(view.tasks.get('bulk-ats').enabled, false); assert.deepEqual(view.calls, []) }
    finally { view.cleanup() }
  }
})
