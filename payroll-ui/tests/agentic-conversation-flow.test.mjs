import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const file = new URL('../src/components/agentic/RecruitmentAgenticConversation.tsx', import.meta.url)
const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const inline = {}, guidance = {}
const conversationModel = {}
new Function('exports', 'require', ts.transpileModule(readFileSync(new URL('../src/utils/recruitmentAgenticConversation.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(conversationModel, () => ({}))
const compileDependency = path => ts.transpileModule(readFileSync(new URL(`../src/components/agentic/${path}`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
new Function('exports', 'require', compileDependency('inlineWorkflow.ts'))(inline, () => ({}))
new Function('exports', 'require', compileDependency('inlineQuestionGuidance.ts'))(guidance, name => name === './inlineWorkflow' ? inline : {})
const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]))
const process = { id: 1, name: 'Saved client process', versionId: 7, status: 'Published', stages: [{ name: 'Native intake', scope: 'Position' }, { name: 'Native interview', scope: 'Application' }] }
const missing = () => ({ pipelines: [], pipelineState: 'missing', nextTask: 'pipeline-setup', nextReason: 'No active published pipeline.', warnings: [] })
const ready = () => ({ pipelines: [process], pipelineState: 'ready', nextTask: 'work-order', nextReason: 'Start with the client hiring demand.', warnings: [] })

function harness(options = {}) {
  let index = 0, dirty = true, tree, props
  const hooks = [], effects = [], preferences = options.preferences || new Map(), calls = { checks: [], saves: [], starts: [], patches: [] }
  const useState = initial => {
    const id = index++
    if (!hooks[id]) {
      const slot = { value: typeof initial === 'function' ? initial() : initial }
      slot.set = next => { const value = typeof next === 'function' ? next(slot.value) : next; if (!Object.is(value, slot.value)) { slot.value = value; dirty = true } }
      hooks[id] = slot
    }
    return [hooks[id].value, hooks[id].set]
  }
  const useRef = initial => { const id = index++; if (!hooks[id]) hooks[id] = { current: initial }; return hooks[id] }
  const useCallback = (callback, deps) => { const id = index++; if (!hooks[id] || !same(hooks[id].deps, deps)) hooks[id] = { value: callback, deps }; return hooks[id].value }
  const useEffect = (effect, deps) => {
    const id = index++
    if (!hooks[id] || !same(hooks[id].deps, deps)) {
      const previous = hooks[id]
      hooks[id] = { deps, cleanup: previous?.cleanup }
      effects.push(() => { previous?.cleanup?.(); hooks[id].cleanup = effect() })
    }
  }
  const useSessionPreference = (key, fallback) => {
    const [entry, setEntry] = useState(() => ({ key, value: preferences.has(key) ? preferences.get(key) : fallback }))
    if (entry.key !== key) setEntry({ key, value: preferences.has(key) ? preferences.get(key) : fallback })
    const setValue = useCallback(next => setEntry(current => {
      const previous = current.key === key ? current.value : preferences.has(key) ? preferences.get(key) : fallback
      const value = typeof next === 'function' ? next(previous) : next
      preferences.set(key, value)
      return Object.is(previous, value) && current.key === key ? current : { key, value }
    }), [key])
    return [entry.key === key ? entry.value : preferences.has(key) ? preferences.get(key) : fallback, setValue]
  }
  const exports = {}
  const modules = {
    react: { useState, useRef, useCallback, useEffect }, 'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    antd: { Button: 'Button', Drawer: 'Drawer', Tag: 'Tag' }, '@ant-design/icons': {},
    './AgenticChat': { __esModule: true, default: 'AgenticChat' }, '../../hooks/useRecruitmentPreferences': { useSessionPreference },
    './InlineRecruitmentWorkflow': { __esModule: true, default: 'InlineWorkflow' },
    './inlineQuestionGuidance': guidance,
    '../../utils/recruitmentAgenticConversation': conversationModel,
    '../../services/recruitmentAgenticConversation': { loadRecruitmentConversationSnapshot: async (...args) => { calls.checks.push(args); return options.load ? options.load(...args) : ready() } },
    '../../services/recruitmentOfferSetupService': {
      getOfferSetupOptions: async () => options.copyOptions || ({ ok: true, data: { pipelines: [{ id: 2, versionId: 8, name: 'Other saved process', clientName: 'Other allowed client' }] } }),
      ensureOfferSetupPipeline: async (...args) => { calls.saves.push(args); return options.save ? options.save(...args) : { ok: true, data: { pipelineId: 1, versionId: 7, name: args[1].name, warnings: [] } } },
    },
  }
  new Function('exports', 'require', 'localStorage', 'sessionStorage', code)(exports, name => modules[name] || {}, options.localStorage || { getItem: () => null }, options.sessionStorage || { getItem: () => null })
  props = {
    open: true, clientId: 55, clientName: 'Synthetic client', clients: [{ id: 55, name: 'Synthetic client' }, { id: 77, name: 'Other client' }], scope: 'actor', permissions: ['settings.manage'], context: { clientId: 55 },
    available: [{ id: 'pipeline-setup', title: 'Hiring process' }, { id: 'work-order', title: 'Work order' }, { id: 'offers', title: 'Prepare offer' }], attempt: null, choice: null,
    onStart: (...args) => calls.starts.push(args), onPatch: patch => { calls.patches.push(patch); props = { ...props, context: { ...props.context, ...patch } }; dirty = true },
    onClientChange: clientId => { props = { ...props, clientId, clientName: 'Other client', context: { clientId } }; dirty = true }, onAnswerChoice() {}, onCancelTask() {}, onClose() {},
    ...options.props,
  }
  const findChat = node => node?.type === 'AgenticChat' ? node.props : Array.isArray(node) ? node.map(findChat).find(Boolean) : node?.props ? findChat(node.props.children) : undefined
  const flush = async () => {
    for (let step = 0; step < 30; step++) {
      if (dirty) { dirty = false; index = 0; tree = exports.default(props); while (effects.length) effects.shift()() }
      await Promise.resolve()
    }
    return findChat(tree)
  }
  return { calls, preferences, flush, get tree() { return tree }, question: () => findChat(tree)?.question, chat: () => findChat(tree), setProps: patch => { props = { ...props, ...patch }; dirty = true },
    remount: async patch => { hooks.forEach(slot => slot?.cleanup?.()); hooks.length = 0; effects.length = 0; props = { ...props, ...patch }; dirty = true; return flush() },
    answer: async value => { findChat(tree).onAnswer(value); return flush() } }
}

const nodes = (node, predicate) => Array.isArray(node) ? node.flatMap(child => nodes(child, predicate)) : node?.props ? [...(predicate(node) ? [node] : []), ...['children', 'extra', 'footer'].flatMap(key => nodes(node.props[key], predicate))] : []
const nodeText = node => typeof node === 'string' ? node : Array.isArray(node) ? node.map(nodeText).join('') : node?.props ? nodeText(node.props.children) : ''

test('an existing published client process is checked and previewed with no setup mutation', async () => {
  const h = harness()
  await h.flush()
  assert.equal(h.calls.checks.length, 1)
  assert.match(h.question().description, /Saved client process.*Native intake.*Native interview/s)
  assert.ok(h.question().choices.some(choice => choice.value === 'task:work-order'))
  assert.equal(h.calls.saves.length, 0)
})

test('creating a separate custom process clears the saved process selection and remains an inline task', async () => {
  const h = harness({ props: { context: { clientId: 55, pipelineDefinitionId: 1, pipelineVersionId: 7 } } })
  await h.flush(); await h.answer('method')
  assert.doesNotMatch(h.question().description, /no saved hiring process/i)
  await h.answer('custom')
  assert.deepEqual(h.calls.starts, [['pipeline-setup', { pipelineDefinitionId: 0, pipelineVersionId: 0 }]])
  assert.equal(h.calls.saves.length, 0)
})

test('a partial receipt offers the same pending step without recommending the next step', async () => {
  const h = harness({ props: { latestReceipt: { id: 'pending:1', task: 'offers', message: 'Offer approval is pending.', suggestNext: false } } })
  await h.flush()
  assert.ok(h.question().choices.some(choice => choice.value === 'task:offers' && /Review pending/.test(choice.label)))
  assert.ok(!h.question().choices.some(choice => /Continue ·/.test(choice.label)))
  await h.answer('task:offers')
  assert.deepEqual(h.calls.starts, [['offers']])
})

test('a missing process asks predefined method, name and final review before one existing setup call', async () => {
  let saved = false
  const h = harness({ load: () => saved ? ready() : missing(), save: async (...args) => { saved = true; return { ok: true, data: { pipelineId: 1, versionId: 7, name: args[1].name, warnings: [] } } } })
  await h.flush()
  assert.match(h.question().title, /handle the complete hiring process/)
  assert.equal(h.calls.saves.length, 0)
  await h.answer('standard')
  assert.equal(h.question().input, 'text')
  await h.answer('Synthetic hiring process')
  assert.match(h.question().title, /save this hiring process/)
  assert.equal(h.calls.saves.length, 0)
  await h.answer('save-process')
  assert.equal(h.calls.saves.length, 1)
  assert.equal(h.calls.saves[0][1].name, 'Synthetic hiring process')
  assert.match(h.question().description, /saved process/i)
})

test('process-name text cannot be dispatched as a task or an internal command', async () => {
  for (const name of ['task:offers', 'copy', 'save-process', 'retry']) {
    const h = harness({ load: missing })
    await h.flush(); await h.answer('standard'); await h.answer(name)
    assert.equal(h.calls.starts.length, 0, name)
    assert.equal(h.calls.saves.length, 0, name)
    assert.match(h.question().title, /save this hiring process/, name)
    assert.match(h.question().description, new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), name)
  }
})

test('a new persisted receipt starts only one pending setup check', async () => {
  let finish
  const pending = new Promise(resolve => { finish = resolve })
  const h = harness({ props: { latestReceipt: { id: 'saved:1', task: 'work-order', message: 'Work order saved.' } }, load: () => pending })
  await h.flush()
  assert.equal(h.calls.checks.length, 1)
  finish(ready()); await h.flush()
  assert.equal(h.calls.checks.length, 1)
})

test('a late previous-client check cannot alter the new client conversation or process selection', async () => {
  let finishOld
  const old = new Promise(resolve => { finishOld = resolve })
  const h = harness({ load: clientId => clientId === 55 ? old : { ...missing(), nextReason: 'Other client has no process.' } })
  await h.flush()
  h.setProps({ clientId: 77, clientName: 'Other client', context: { clientId: 77 } }); await h.flush()
  finishOld(ready()); await h.flush()
  assert.match(h.question().title, /Other client/)
  assert.equal(h.calls.patches.length, 0)
  assert.deepEqual(h.calls.checks.map(call => call[0]), [55, 77])
})

test('explicit copy-save retry reuses the accepted source and edited name', async () => {
  const h = harness({ load: missing, save: async () => ({ ok: false, error: 'Synthetic save unavailable' }) })
  await h.flush(); await h.answer('copy'); await h.answer(2); await h.answer('Retained copy name'); await h.answer('save-process')
  assert.equal(h.calls.saves.length, 1)
  assert.match(h.chat().error, /Synthetic save unavailable/)
  h.chat().onRetry(); await h.flush()
  assert.equal(h.calls.saves.length, 2)
  assert.deepEqual(h.calls.saves[1], h.calls.saves[0])
  const draft = h.preferences.get('recruitment.agentic-chat:actor:55:main:process')
  assert.equal(draft.mode, 'Copy')
  assert.equal(draft.sourcePipelineId, 2)
  assert.equal(draft.sourceVersionId, 8)
  assert.equal(draft.name, 'Retained copy name')
})

test('duplicate final-save clicks call the existing setup API once while its confirmation is pending', async () => {
  let finish, saved = false
  const pending = new Promise(resolve => { finish = resolve })
  const h = harness({ load: () => saved ? ready() : missing(), save: () => pending })
  await h.flush(); await h.answer('standard'); await h.answer('One confirmed process')
  h.chat().onAnswer('save-process'); h.chat().onAnswer('save-process'); await h.flush()
  assert.equal(h.calls.saves.length, 1)
  saved = true; finish({ ok: true, data: { pipelineId: 1, versionId: 7, name: 'One confirmed process', warnings: [] } }); await h.flush()
  assert.equal(h.calls.saves.length, 1)
})

test('conversation history restores distinct messages, process answers and phase for each chat', async () => {
  const h = harness({ load: missing })
  await h.flush(); await h.answer('standard'); await h.answer('First process draft')
  assert.match(h.question().description, /First process draft/)
  await h.remount({ conversationId: 'chat-second', context: { clientId: 55 } })
  assert.equal(h.chat().messages.length, 0)
  await h.answer('standard'); await h.answer('Second process draft')
  assert.match(h.question().description, /Second process draft/)
  assert.ok(!h.chat().messages.some(row => row.text.includes('First process draft')))
  await h.remount({ conversationId: 'main', context: { clientId: 55 } })
  assert.match(h.question().title, /save this hiring process/)
  assert.match(h.question().description, /First process draft/)
  assert.ok(!h.chat().messages.some(row => row.text.includes('Second process draft')))
  assert.equal(h.preferences.get('recruitment.agentic-chat:actor:55:main:process').name, 'First process draft')
  assert.equal(h.preferences.get('recruitment.agentic-chat:actor:55:chat-second:process').name, 'Second process draft')
  await h.remount({ scope: 'another-actor', conversationId: 'main', context: { clientId: 55 } })
  assert.equal(h.chat().messages.length, 0)
  assert.equal(h.preferences.get('recruitment.agentic-chat:another-actor:55:main:process'), undefined)
  assert.equal(h.calls.saves.length, 0)
})

test('a late previous-chat setup response cannot replace a new chat draft, receipt or selected process', async () => {
  let finish
  const pending = new Promise(resolve => { finish = resolve })
  const h = harness({ load: missing, save: () => pending })
  await h.flush(); await h.answer('standard'); await h.answer('Previous chat process'); await h.answer('save-process')
  assert.equal(h.calls.saves.length, 1)
  await h.remount({ conversationId: 'chat-second', context: { clientId: 55 } })
  await h.answer('standard'); await h.answer('Current chat process')
  finish({ ok: true, data: { pipelineId: 99, versionId: 199, name: 'Previous chat process', warnings: [] } }); await h.flush()
  assert.match(h.question().description, /Current chat process/)
  assert.equal(h.calls.patches.length, 0)
  assert.ok(!h.chat().messages.some(row => /Previous chat process|saved\./.test(row.text)))
  assert.equal(h.preferences.get('recruitment.agentic-chat:actor:55:chat-second:process').name, 'Current chat process')
  assert.equal(h.calls.saves.length, 1)
})

test('New chat, History selection and Resume draft are real conversation controls without native screens', async () => {
  const selected = [], completed = []; let fresh = 0, resumed = 0
  const h = harness({ props: { conversationId: 'main', history: [{ id: 'main', title: 'Current conversation', updatedAt: '2026-12-01T09:00:00Z' }, { id: 'second', title: 'Another saved conversation', updatedAt: '2026-12-01T10:00:00Z' }], onNewConversation: () => fresh++, onSelectConversation: id => selected.push(id), onResumeTask: () => resumed++, onInlineDone: result => completed.push(result) } })
  await h.flush()
  nodes(h.tree, node => node.type === 'Button' && nodeText(node) === 'New chat')[0].props.onClick()
  assert.equal(fresh, 1)
  nodes(h.tree, node => node.type === 'Button' && nodeText(node) === 'History')[0].props.onClick(); await h.flush()
  const current = nodes(h.tree, node => node.type === 'button' && node.props['aria-current'] === 'true')
  assert.equal(current.length, 1)
  assert.match(nodeText(current[0]), /Current conversation/)
  nodes(h.tree, node => node.type === 'button' && nodeText(node).includes('Another saved conversation'))[0].props.onClick(); await h.flush()
  assert.deepEqual(selected, ['second'])
  assert.equal(nodes(h.tree, node => node.type === 'nav' && node.props['aria-label'] === 'Conversation history').length, 0)
  const task = { id: 'work-order', sessionId: 'retained-session', context: { clientId: 55 }, suspended: true }
  h.setProps({ inlineTask: task }); await h.flush()
  nodes(h.tree, node => node.type === 'Button' && nodeText(node) === 'Resume draft')[0].props.onClick()
  assert.equal(resumed, 1)
  h.setProps({ inlineTask: { ...task, suspended: false } }); await h.flush()
  const inline = nodes(h.tree, node => node.type === 'InlineWorkflow')[0]
  assert.equal(inline.props.sessionId, 'retained-session')
  assert.deepEqual(inline.props.journalIdentity, { scope: 'actor', clientId: 55, conversationId: 'main', task: 'work-order', sessionId: 'retained-session' })
  inline.props.onDone({ message: 'Confirmed save.', patch: { workOrderId: 21 } })
  assert.equal(completed.length, 1)
  assert.equal(h.calls.saves.length, 0)
  assert.equal(h.calls.starts.length, 0)
})

test('legacy messages and process draft migrate only into main for the explicit legacy scope and client', async () => {
  const old = new Map([
    ['recruitment.agentic-chat:legacy-81:55:messages', JSON.stringify([{ id: 'legacy', role: 'user', text: 'Legacy client message' }])],
    ['recruitment.agentic-chat:legacy-81:55:process', JSON.stringify({ mode: 'Standard', name: 'Legacy process draft' })],
  ])
  const h = harness({ load: missing, localStorage: { getItem: key => old.get(key) ?? null }, props: { scope: '81', legacyScope: 'legacy-81' } })
  await h.flush(); assert.ok(h.chat().messages.some(row => row.text === 'Legacy client message'))
  await h.answer('standard'); assert.equal(h.question().initialValue, 'Legacy process draft')
  await h.remount({ conversationId: 'new-chat' })
  assert.equal(h.chat().messages.length, 0)
  await h.answer('standard'); assert.notEqual(h.question().initialValue, 'Legacy process draft')
  await h.remount({ scope: '82', legacyScope: 'legacy-82', conversationId: 'main' })
  assert.equal(h.chat().messages.length, 0)
  await h.remount({ scope: '81', legacyScope: 'legacy-81', clientId: 77, context: { clientId: 77 } })
  assert.equal(h.chat().messages.length, 0)
  assert.equal(h.calls.saves.length, 0)
})

test('the primary TA conversation opens directly while other modules retain their shared task dropdown', () => {
  let conversation = 0, oldSetup = 0
  const registry = { actions: [{ id: 'old-import-setup', title: 'Imported setup', run: () => oldSetup++ }, { id: 'full-ta', title: 'Talent Acquisition', primary: true, run: () => conversation++ }] }
  const exports = {}
  const providerCode = ts.transpileModule(readFileSync(new URL('../src/components/agentic/AgenticModeProvider.tsx', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
  const modules = { react: { createContext: () => ({}), useContext: () => registry }, 'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) }, antd: { Button: 'Button', Dropdown: 'Dropdown', Tooltip: 'Tooltip' }, '@ant-design/icons': {} }
  new Function('exports', 'require', providerCode)(exports, name => modules[name] || {})
  const direct = exports.AgenticModeButton()
  assert.equal(direct.type, 'Tooltip')
  direct.props.children.props.onClick()
  assert.equal(conversation, 1)
  assert.equal(oldSetup, 0)
  registry.actions[1].primary = false
  assert.equal(exports.AgenticModeButton().type, 'Dropdown')
  registry.actions = []
  assert.equal(exports.AgenticModeButton(), null)
})
