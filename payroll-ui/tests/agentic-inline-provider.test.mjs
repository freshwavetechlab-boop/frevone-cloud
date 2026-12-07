import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const compile = path => ts.transpileModule(readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const evaluate = (path, require = () => ({}), environment = {}) => { const exported = {}; new Function('exports', 'require', 'localStorage', 'sessionStorage', 'window', compile(path))(exported, require, environment.localStorage, environment.sessionStorage, environment.window); return exported }
const model = evaluate('utils/recruitmentAgentic.ts')
const walk = (node, predicate) => Array.isArray(node) ? node.flatMap(child => walk(child, predicate)) : node?.props ? [...(predicate(node.props, node) ? [node.props] : []), ...['children'].flatMap(key => walk(node.props[key], predicate))] : []
const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]))

function provider(options = {}) {
  let policy = options.policy || { agenticModeEnabled: true, pipelineAgentEnabled: true }
  const slots = [], preferences = new Map(), local = options.local || new Map(), session = options.session || new Map(), notifications = [], navigation = []; let cursor = 0, effects = [], dirty = true, tree, action
  const environment = { localStorage: { getItem: key => local.get(key) ?? null, setItem: (key, value) => local.set(key, value) }, sessionStorage: { getItem: key => session.get(key) ?? null, setItem: (key, value) => session.set(key, value) } }
  let props = { clientId: 55, scope: 'actor', permissions: ['settings.manage'], clients: [{ id: 55, name: 'Synthetic client' }, { id: 70, name: 'Other client' }], onNavigate: (...args) => navigation.push(args), onClientChange() {}, children: 'Native workspace remains mounted', ...options.props }
  const hooks = {
    createContext: () => ({ Provider: 'ContextProvider' }),
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial } },
    useEffect(fn, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) { const old = slots[i]; slots[i] = { deps, cleanup: old?.cleanup }; effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = fn() }) } },
    useMemo(fn, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value },
    useCallback(fn, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { deps, value: fn }; return slots[i].value },
  }
  let useSessionPreference = (key, fallback) => {
    const [entry, setEntry] = hooks.useState(() => ({ key, value: preferences.get(key) ?? fallback }))
    if (entry.key !== key) setEntry({ key, value: preferences.get(key) ?? fallback })
    const setValue = hooks.useCallback(next => setEntry(current => { const previous = current.key === key ? current.value : preferences.get(key) ?? fallback; const value = typeof next === 'function' ? next(previous) : next; preferences.set(key, value); return { key, value } }), [key])
    return [entry.key === key ? entry.value : preferences.get(key) ?? fallback, setValue]
  }
  if (options.realPreferences) useSessionPreference = evaluate('hooks/useRecruitmentPreferences.ts', name => name === 'react' ? hooks : {}, environment).useSessionPreference
  const module = evaluate('components/agentic/RecruitmentAgenticContext.tsx', name => {
    if (name === '../../hooks/useClientAssistantPolicy') return { useClientAssistantPolicy: () => policy }
    if (name === 'react') return hooks
    if (name === 'react/jsx-runtime') return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) }
    if (name === '../../utils/recruitmentAgentic') return model
    if (name === '../../hooks/useRecruitmentPreferences') return { useSessionPreference }
    if (name === '../../hooks/useRecruitmentRefresh') return { notifyRecruitmentChanged: detail => notifications.push(detail) }
    if (name === './AgenticModeProvider') return { useRegisterAgenticAction: value => { action = value } }
    if (name === './RecruitmentAgenticConversation') return { __esModule: true, default: 'Conversation' }
    if (name === 'antd' || name === '@ant-design/icons') return new Proxy({}, { get: (_, key) => String(key) })
    return { __esModule: true, default: name }
  }, environment)
  const render = next => { props = { ...props, ...next }; let count = 0; do { dirty = false; cursor = 0; effects = []; tree = module.RecruitmentAgenticProvider(props); effects.forEach(fn => fn()); if (++count > 30) throw Error('Provider did not settle') } while (dirty) }
  const conversation = () => walk(tree, (_, node) => node.type === 'Conversation')[0]
  render()
  return { notifications, navigation, preferences, local, session, render, conversation, setPolicy(value) { policy = value; render() }, action: () => action, open() { action.run(); render() }, unmount() { slots.forEach(slot => slot?.cleanup?.()) } }
}

test('client policy removes the assistant and suspends its mounted conversation without deleting drafts', () => {
  const view = provider()
  view.open(); view.conversation().onStart('work-order'); view.render()
  const sessionId = view.conversation().inlineTask.sessionId
  view.setPolicy({ agenticModeEnabled: false, pipelineAgentEnabled: true })
  assert.equal(view.action(), null)
  assert.equal(view.conversation(), undefined)
  view.setPolicy({ agenticModeEnabled: true, pipelineAgentEnabled: false })
  assert.equal(view.conversation().inlineTask.sessionId, sessionId)
  assert.ok(!view.conversation().available.some(task => task.id === 'pipeline-setup'))
  assert.ok(view.conversation().available.some(task => task.id === 'work-order'))
})

test('every allowed catalogue task launches inline in the same chat without navigation or legacy adapters', () => {
  for (const task of model.recruitmentAgenticTasks) {
    const view = provider(); view.open(); view.conversation().onStart(task.id); view.render()
    assert.equal(view.conversation().inlineTask.id, task.id)
    assert.equal(view.conversation().inlineTask.context.clientId, 55)
    assert.equal(view.conversation().attempt, null)
    assert.deepEqual(view.navigation, [], task.id)
    view.unmount()
  }
})

test('close and reopen preserve one inline session; partial completion publishes scoped reader refresh', () => {
  const view = provider(); view.open(); view.conversation().onStart('resumes'); view.render()
  const session = view.conversation().inlineTask.sessionId
  view.conversation().onClose(); view.render(); assert.equal(view.conversation().open, false)
  view.open(); assert.equal(view.conversation().inlineTask.sessionId, session)
  view.conversation().onInlineDone({ message: 'One saved; another needs review.', patch: { applicationId: 7, candidateId: 1 }, pending: true }); view.render()
  assert.equal(view.conversation().inlineTask, null); assert.equal(view.conversation().context.applicationId, 7)
  assert.equal(view.conversation().latestReceipt.suggestNext, false)
  assert.deepEqual(view.notifications, [{ clientId: 55, taskId: 'resumes' }]); assert.deepEqual(view.navigation, []); view.unmount()
})

test('client switch clears the active inline task and never carries selected candidate IDs into another client', () => {
  const view = provider(); view.open(); view.conversation().onPatch({ candidateId: 1, applicationId: 7 }); view.render()
  view.conversation().onStart('screening'); view.render(); assert.equal(view.conversation().inlineTask.context.applicationId, 7)
  view.render({ clientId: 70 }); assert.equal(view.conversation().inlineTask, null); assert.deepEqual(view.conversation().context, { clientId: 70 })
  view.conversation().onStart('resumes'); view.render(); assert.equal(view.conversation().inlineTask.context.clientId, 70)
  assert.equal(view.conversation().inlineTask.context.applicationId, undefined); assert.deepEqual(view.navigation, []); view.unmount()
})

test('new chat separates persisted context/tasks and a previous API completion cannot fill the new conversation', () => {
  const view = provider({ realPreferences: true, props: { user: { id: 81 } } })
  view.open(); view.conversation().onStart('resumes', { candidateId: 1, applicationId: 7 }); view.render()
  const finishOld = view.conversation().onInlineDone
  const oldSession = view.conversation().inlineTask.sessionId
  view.conversation().onNewConversation(); view.render()
  const newId = view.conversation().conversationId
  assert.notEqual(newId, 'main')
  assert.equal(view.conversation().inlineTask, null)
  assert.deepEqual(view.conversation().context, { clientId: 55 })
  assert.equal(view.conversation().latestReceipt, undefined)
  view.conversation().onStart('work-order', { workOrderId: 44 }); view.render()
  const newSession = view.conversation().inlineTask.sessionId
  finishOld({ message: 'Old upload actually saved.', patch: { candidateId: 10, applicationId: 77 } }); view.render()
  assert.equal(view.conversation().conversationId, newId)
  assert.equal(view.conversation().inlineTask.sessionId, newSession)
  assert.deepEqual(view.conversation().context, { clientId: 55, workOrderId: 44 })
  assert.equal(view.conversation().latestReceipt, undefined)
  view.conversation().onSelectConversation('main'); view.render()
  assert.equal(view.conversation().inlineTask, null)
  assert.equal(view.conversation().context.applicationId, 77)
  assert.equal(view.conversation().latestReceipt.message, 'Old upload actually saved.')
  assert.notEqual(oldSession, newSession)
  view.conversation().onSelectConversation(newId); view.render()
  assert.equal(view.conversation().inlineTask.sessionId, newSession)
  assert.deepEqual(view.navigation, [])
})

test('an unfinished inline task survives provider remount and pause/resume keeps its exact session', () => {
  const view = provider({ realPreferences: true, props: { user: { id: 81 } } })
  view.open(); view.conversation().onStart('hiring-request', { workOrderId: 21 }); view.render()
  const sessionId = view.conversation().inlineTask.sessionId
  view.conversation().onInlineCancel(); view.render()
  assert.equal(view.conversation().inlineTask.suspended, true)
  view.unmount()
  const next = provider({ realPreferences: true, local: view.local, props: { user: { id: 81 }, scope: 'same-actor-different-module-scope' } })
  assert.equal(next.conversation().inlineTask.sessionId, sessionId)
  assert.equal(next.conversation().inlineTask.suspended, true)
  assert.equal(next.conversation().inlineTask.context.workOrderId, 21)
  next.conversation().onResumeTask(); next.render()
  assert.equal(next.conversation().inlineTask.sessionId, sessionId)
  assert.equal(next.conversation().inlineTask.suspended, false)
  assert.deepEqual(next.navigation, [])
})

test('changing candidate or task parks the exact paused draft and can resume it after remount', () => {
  const view = provider({ realPreferences: true, props: { user: { id: 81 } } })
  view.open(); view.conversation().onStart('offers', { candidateId: 1, applicationId: 7, offerId: 9 }); view.render()
  const originalSession = view.conversation().inlineTask.sessionId
  view.conversation().onInlineCancel(); view.render(); view.conversation().onExitTask('Original candidate · Original draft'); view.render()
  assert.equal(view.conversation().inlineTask, null)
  assert.equal(view.conversation().pausedTasks[0].sessionId, originalSession)
  view.conversation().onStart('offers', { candidateId: 2, applicationId: 8, offerId: 10 }); view.render()
  view.conversation().onInlineDone({ message: 'Other draft saved.' }); view.render(); view.unmount()
  const next = provider({ realPreferences: true, local: view.local, props: { user: { id: 81 } } })
  assert.equal(next.conversation().pausedTasks[0].recordLabel, 'Original candidate · Original draft')
  next.conversation().onResumePausedTask(originalSession); next.render()
  assert.equal(next.conversation().inlineTask.sessionId, originalSession)
  assert.equal(next.conversation().inlineTask.suspended, false)
  assert.equal(next.conversation().context.offerId, 9)
  assert.equal(next.conversation().context.candidateId, 1)
  assert.equal(next.conversation().pausedTasks.length, 0)
  next.render({ clientId: 70 }); assert.equal(next.conversation().pausedTasks.length, 0)
  assert.deepEqual(next.navigation, [])
})

test('legacy main history migrates only for its actor/client and does not populate a new chat or another actor', () => {
  const scope = 'legacy-user-81', session = new Map([
    [`recruitment.agentic:${scope}:55:context`, JSON.stringify({ clientId: 55, workOrderId: 21 })],
    [`recruitment.agentic:${scope}:55:receipts`, JSON.stringify([{ task: 'work-order', message: 'Legacy work order saved.' }])],
  ])
  const view = provider({ realPreferences: true, session, props: { user: { id: 81 }, scope } })
  assert.equal(view.conversation().conversationId, 'main')
  assert.equal(view.conversation().context.workOrderId, 21)
  assert.equal(view.conversation().latestReceipt.message, 'Legacy work order saved.')
  view.conversation().onNewConversation(); view.render()
  assert.deepEqual(view.conversation().context, { clientId: 55 })
  assert.equal(view.conversation().latestReceipt, undefined)
  view.render({ clientId: 70 })
  assert.deepEqual(view.conversation().context, { clientId: 70 })
  assert.equal(view.conversation().latestReceipt, undefined)
  view.render({ clientId: 55, user: { id: 82 }, scope: 'legacy-user-82' })
  assert.deepEqual(view.conversation().context, { clientId: 55 })
  assert.equal(view.conversation().latestReceipt, undefined)
  view.render({ user: { id: 81 }, scope }); view.conversation().onSelectConversation('main'); view.render()
  assert.equal(view.conversation().context.workOrderId, 21)
  assert.ok(view.local.has('recruitment.agentic:81:55:main:context'))
  assert.ok(!view.local.has('recruitment.agentic:82:55:main:receipts') || JSON.parse(view.local.get('recruitment.agentic:82:55:main:receipts')).length === 0)
})

test('a hidden saved task cannot block a currently permitted task after scope or permissions change', () => {
  const scoped = provider({ realPreferences: true, props: { user: { id: 81 } } })
  scoped.open(); scoped.conversation().onStart('bulk-resume-bank'); scoped.render()
  const previous = scoped.conversation().inlineTask.sessionId
  scoped.render({ allowGlobalTalent: false })
  assert.equal(scoped.conversation().inlineTask, null)
  assert.ok(!scoped.conversation().available.some(task => task.id === 'bulk-resume-bank'))
  scoped.conversation().onStart('work-order'); scoped.render()
  assert.equal(scoped.conversation().inlineTask.id, 'work-order')
  assert.notEqual(scoped.conversation().inlineTask.sessionId, previous)

  const permissions = provider({ realPreferences: true, props: { user: { id: 82 } } })
  permissions.open(); permissions.conversation().onStart('work-order'); permissions.render()
  permissions.render({ permissions: ['recruitment.interview.view'] })
  assert.equal(permissions.conversation().inlineTask, null)
  assert.ok(!permissions.conversation().available.some(task => task.id === 'work-order'))
  assert.ok(permissions.conversation().available.some(task => task.id === 'feedback'))
  permissions.conversation().onStart('feedback'); permissions.render()
  assert.equal(permissions.conversation().inlineTask.id, 'feedback')
  assert.deepEqual(permissions.navigation, [])
})

test('catalogue and dispatcher cover every task with exactly one inline workflow owner', async () => {
  const calls = [], domains = {
    './recruitmentPipelineWorkflow': { runRecruitmentPipelineWorkflow: async ctx => { calls.push(['pipeline', ctx.clientId]); return { message: 'pipeline' } } },
    './recruitmentOfferTemplateWorkflow': { runRecruitmentOfferTemplateWorkflow: async ctx => { calls.push(['template', ctx.clientId]); return { message: 'template' } } },
    './recruitmentCandidateWorkflow': { runRecruitmentCandidateWorkflow: async task => { calls.push(['candidate', task]); return { message: 'candidate' } } },
    './recruitmentClosingWorkflow': { runRecruitmentClosingWorkflow: async task => { calls.push(['closing', task]); return { message: 'closing' } } },
    './recruitmentPlanningWorkflow': { runRecruitmentPlanningWorkflow: async task => { calls.push(['planning', task]); return { message: 'planning' } } },
  }
  const dispatcher = evaluate('components/agentic/workflows/index.ts', name => domains[name] || {})
  const owners = {
    pipeline: ['pipeline-setup'], template: ['offer-templates'], candidate: ['resumes', 'application', 'screening', 'interview', 'feedback', 'interview-decision', 'bulk-resume-bank', 'bulk-ats', 'bulk-interviews', 'bulk-candidate-return'],
    closing: ['negotiation', 'offers', 'offer-release', 'documents', 'joining', 'final-offer', 'onboarding', 'roster-onboarding', 'bulk-offer-import', 'bulk-offer-update', 'bulk-offer-release', 'approvals'],
    planning: ['work-order', 'hiring-request', 'hiring-review', 'jd', 'jd-approval', 'publish-job', 'hiring-journey', 'candidate-journey', 'profile-batches'],
  }
  for (const task of model.recruitmentAgenticTasks) {
    const before = calls.length, expected = Object.entries(owners).find(([, ids]) => ids.includes(task.id))?.[0]
    assert.ok(expected, `No inline owner declared for ${task.id}`)
    const result = await dispatcher.runRecruitmentInlineWorkflow(task.id, { clientId: 55 })
    assert.equal(result.message, expected, task.id); assert.equal(calls.length, before + 1)
  }
})
