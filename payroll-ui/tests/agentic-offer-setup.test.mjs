import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const evaluate = (path, dependencies = {}) => {
  const source = ts.transpileModule(readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const exports = {}
  new Function('exports', 'require', source)(exports, name => dependencies[name] || {})
  return exports
}
const flow = evaluate('components/agentic/agenticFlow.ts')
const helpers = evaluate('utils/recruitmentOfferSetup.ts', { '../components/agentic/agenticFlow': flow })
const options = (extra = {}) => ({
  clientName: 'Research client', canCreateHiring: true, canConfigurePipelines: true,
  pipelines: [{ id: 4, clientId: 55, versionId: 8, name: 'Existing client journey', clientName: 'Research client' }], workOrders: [], warnings: [],
  groups: [{ key: 'role-delhi', sourceRows: [2, 3], rosterIds: [], roleTitle: 'Technical Support', workLocation: 'Delhi', project: 'Research project', candidateCount: 2, suggestedJdName: 'Technical Support · Delhi', existingJds: [] }],
  ...extra,
})
const answer = (question, value) => ({ [question]: { answer: { value } } })

test('known pipelines skip configuration questions and role/location groups share one JD and openings answer', () => {
  const prepared = options()
  const questions = helpers.offerSetupQuestions(55, prepared)
  assert.equal(questions.some(question => question.id.startsWith('pipeline-')), false)
  assert.ok(questions.every(question => question.fields.length <= 2))
  assert.equal(questions.filter(question => question.id.endsWith(':openings')).length, 1)
  assert.deepEqual(helpers.offerSetupPipeline(55, prepared, {}), { mode: 'Existing', pipelineVersionId: 8 })
  assert.deepEqual(helpers.offerSetupGroups(prepared, {})[0], {
    key: 'role-delhi', sourceRows: [2, 3], title: 'Technical Support · Delhi', description: '', openings: 2, mode: 'Historical', publish: false,
  })
})

test('new-client setup asks for a copy source only after Copy and historical mode ignores old publish answers', () => {
  const prepared = options({ pipelines: [{ id: 9, clientId: 70, versionId: 11, name: 'Shared example', clientName: 'Other client' }] })
  const questions = helpers.offerSetupQuestions(55, prepared)
  assert.equal(flow.visibleAgenticQuestions(questions, {}).some(question => question.id === 'pipeline-source'), false)
  const copy = { ...answer('pipeline-mode', 'Copy'), ...answer('pipeline-source', '11') }
  assert.equal(flow.visibleAgenticQuestions(questions, copy).some(question => question.id === 'pipeline-source'), true)
  assert.deepEqual(helpers.offerSetupPipeline(55, prepared, copy), { mode: 'Copy', sourcePipelineId: 9, sourceVersionId: 11, name: 'Research client Hiring Journey' })
  const historical = { ...answer('purpose', 'Historical'), ...answer('publish', 'Yes') }
  assert.equal(flow.visibleAgenticQuestions(questions, historical).some(question => question.id === 'publish'), false)
  assert.equal(helpers.offerSetupGroups(prepared, historical)[0].publish, false)
})

test('custom answers require text, validate whole openings, and materialization excludes hidden questions', () => {
  const question = { id: 'name', title: 'Name?', fields: [{ id: 'answer', label: 'JD name', kind: 'choice', choices: [{ value: 'Suggested', label: 'Suggested' }], allowOther: true }] }
  const emptyOther = answer('name', flow.agenticOtherChoice)
  assert.match(flow.validateAgenticQuestion(question, emptyOther), /JD name/i)
  const typed = flow.answerAgenticQuestion(emptyOther, 'name', 'answer', { value: flow.agenticOtherChoice, other: '  My project JD  ' })
  assert.equal(flow.validateAgenticQuestion(question, typed), '')
  assert.equal(flow.agenticResolvedValue(typed.name.answer), 'My project JD')
  const number = { id: 'openings', fields: [{ id: 'answer', label: 'Openings', kind: 'number', minimum: 1, precision: 0 }] }
  assert.match(flow.validateAgenticQuestion(number, answer('openings', 2.5)), /whole number/)
  const materialized = flow.materializeAgenticAnswers([{ ...question }, { id: 'hidden', fields: [], when: () => false }], { ...typed, hidden: { answer: { value: 'stale' } } })
  assert.equal(materialized.hidden, undefined)
  assert.equal(materialized.name.answer.other, '  My project JD  ')
})

test('a user without hiring configuration access can save profiles without a forced setup question', () => {
  const questions = helpers.offerSetupQuestions(55, options({ canCreateHiring: false }))
  assert.deepEqual(questions.map(question => question.id), ['save-only'])
})

test('late AI suggestions keep accepted names and work-order choices and skipped JD details stay blank', () => {
  const prepared = options({ pipelines: [] })
  const original = helpers.offerSetupQuestions(55, prepared)
  const names = ['pipeline-name', 'work-order', 'group:role-delhi:name']
  const accepted = flow.materializeAgenticAnswers(original.filter(question => names.includes(question.id)), {})
  accepted['group:role-delhi:description'] = { answer: { value: null } }
  const ai = { source: 'ai', model: 'Synthetic model', pipelineNames: ['Late AI journey'], workOrderNames: ['Late AI order'], groups: [{ key: 'role-delhi', jdNames: ['Late AI JD'], description: 'AI draft details' }] }
  const updated = helpers.offerSetupQuestions(55, prepared, ai, accepted)
  for (const name of names) {
    const question = updated.find(item => item.id === name)
    assert.equal(flow.validateAgenticQuestion(question, accepted), '')
    assert.equal(flow.agenticFieldValue(question, question.fields[0], accepted).value, accepted[name].answer.value)
  }
  assert.equal(helpers.offerSetupGroups(prepared, accepted, ai)[0].description, '')
  assert.equal(helpers.offerSetupGroups(prepared, accepted, ai)[0].title, 'Technical Support · Delhi')
})

test('30 groups use one bulk question and freeze accepted defaults against late AI while keeping per-group review available', () => {
  const prepared = options()
  prepared.groups = Array.from({ length: 30 }, (_, index) => ({ ...prepared.groups[0], key: `group-${index}`, roleTitle: `Role ${index}`, suggestedJdName: `Role ${index} · Delhi`, sourceRows: [index + 2] }))
  const questions = helpers.offerSetupQuestions(55, prepared)
  const visible = flow.visibleAgenticQuestions(questions, {})
  assert.deepEqual(visible.map(question => question.id), ['work-order', 'purpose', 'group-review'])
  const accepted = answer('group-review', 'Suggested')
  const frozen = helpers.freezeOfferSetupDefaults(prepared, accepted)
  const lateAi = { source: 'ai', pipelineNames: [], workOrderNames: [], groups: [{ key: 'group-0', jdNames: ['Late AI changed title'], description: 'Late draft' }] }
  const plans = helpers.offerSetupGroups(prepared, accepted, lateAi, frozen)
  assert.equal(plans.length, 30)
  assert.equal(plans[0].title, 'Role 0 · Delhi'); assert.equal(plans[0].description, '')
  assert.equal(plans.at(-1).openings, 2)
  const each = answer('group-review', 'Each')
  assert.ok(flow.visibleAgenticQuestions(helpers.offerSetupQuestions(55, prepared, lateAi, each, frozen), each).length > 30)
  const mixed = { ...accepted, ...answer('purpose', 'Mixed') }
  assert.equal(flow.visibleAgenticQuestions(questions, mixed).filter(question => question.id.endsWith(':purpose')).length, 30)
})

test('switching back to bulk review keeps an explicitly selected new JD instead of reusing the suggested existing one', () => {
  const prepared = options()
  prepared.groups[0].existingJds = [{ id: 17, title: 'Existing role JD' }]
  const accepted = { ...answer('group:role-delhi:jd', 'New'), ...answer('group:role-delhi:name', 'My new role JD') }
  const frozen = helpers.freezeOfferSetupDefaults(prepared, accepted)
  const final = helpers.offerSetupGroups(prepared, answer('group-review', 'Suggested'), null, frozen)[0]
  assert.equal(final.existingJdId, undefined)
  assert.equal(final.title, 'My new role JD')
})

test('existing JDs are suggested only for a unique exact location, full project and selected work-order match', () => {
  const prepared = options({ workOrders: [{ id: 10, label: 'Order A' }, { id: 20, label: 'Order B' }] })
  const group = prepared.groups[0]
  group.workLocationId = 3; group.project = 'Full research project A'
  group.existingJds = [
    { id: 1, title: 'Same role, wrong project', workLocationId: 3, project: 'Full research project B', workOrderId: 10 },
    { id: 2, title: 'Same role, unknown scope' },
    { id: 3, title: 'Same role, wrong location', workLocationId: 4, project: group.project, workOrderId: 10 },
    { id: 4, title: 'Order A exact JD', workLocationId: 3, project: group.project, workOrderId: 10 },
    { id: 5, title: 'Order B exact JD', workLocationId: 3, project: group.project, workOrderId: 20 },
  ]
  const orderA = answer('work-order', 'existing:10'), orderB = answer('work-order', 'existing:20')
  assert.equal(helpers.selectedExistingDefault(prepared, {}, group), undefined)
  assert.equal(helpers.selectedExistingDefault(prepared, orderA, group).id, 4)
  assert.equal(helpers.offerSetupGroups(prepared, orderA)[0].existingJdId, 4)
  const frozen = helpers.freezeOfferSetupDefaults(prepared, orderA)
  assert.equal(helpers.offerSetupGroups(prepared, orderB, null, frozen)[0].existingJdId, 5, 'changing the actual order cannot retain a different order’s automatic match')
  group.existingJds = group.existingJds.filter(jd => jd.id !== 4)
  assert.equal(helpers.offerSetupGroups(prepared, orderA)[0].existingJdId, undefined, 'role-only candidates never default to the first JD')
  const explicit = { ...orderA, ...answer('group:role-delhi:jd', 'existing:1') }
  assert.equal(helpers.offerSetupGroups(prepared, explicit)[0].existingJdId, 1, 'manual selection is retained for explicit review')
  group.existingJds.push({ id: 4, title: 'Exact A', workLocationId: 3, project: group.project, workOrderId: 10 }, { id: 6, title: 'Second exact A', workLocationId: 3, project: group.project, workOrderId: 10 })
  assert.equal(helpers.selectedExistingDefault(prepared, orderA, group), undefined, 'multiple exact matches require an explicit choice')
})

function mountAdapter(service, props) {
  const slots = []
  let cursor = 0, dirty = true, effects = [], tree
  const react = {
    useState(initial) { const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial; return [slots[index], next => { const updated = typeof next === 'function' ? next(slots[index]) : next; if (!Object.is(updated, slots[index])) { slots[index] = updated; dirty = true } }] },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial } },
    useEffect(run, dependencies) { const index = cursor++, previous = slots[index]; if (!previous || dependencies.some((item, i) => !Object.is(item, previous.dependencies[i]))) { slots[index] = { dependencies, cleanup: previous?.cleanup }; effects.push(() => { previous?.cleanup?.(); slots[index].cleanup = run() }) } },
  }
  const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) }
  const source = evaluate('components/RecruitmentOfferSetupAssistant.tsx', {
    react, 'react/jsx-runtime': jsx, antd: { Alert: 'Alert', Button: 'Button', Tag: 'Tag' },
    './agentic/AgenticAssistant': { __esModule: true, default: 'AgenticAssistant' }, '../services/recruitmentOfferSetupService': service,
    '../utils/recruitmentOfferSetup': helpers,
  })
  const walk = (node, type) => {
    if (!node || typeof node !== 'object') return null
    if (node.type === type) return node
    const children = node.props?.children
    for (const child of Array.isArray(children) ? children : [children]) { const found = walk(child, type); if (found) return found }
    return null
  }
  const button = (node, label) => {
    if (!node || typeof node !== 'object') return null
    if (node.type === 'Button' && node.props.children === label) return node
    const children = node.props?.children
    for (const child of Array.isArray(children) ? children : [children]) { const found = button(child, label); if (found) return found }
    return null
  }
  const render = () => { do { cursor = 0; dirty = false; effects = []; tree = source.default(props); effects.forEach(run => run()) } while (dirty); return tree }
  render()
  return { render, assistant: () => walk(tree, 'AgenticAssistant'), button: label => button(tree, label), tree: () => tree,
    async flush() { for (let i = 0; i < 12; i++) { await Promise.resolve(); render() } },
    close() { slots.forEach(slot => slot?.cleanup?.()) },
  }
}

test('preview is read-only; setup retry reuses imported profiles and prepared pipeline instead of importing or cloning again', async () => {
  const calls = [], prepared = options({ pipelines: [] })
  let attempts = 0, imports = 0
  const service = {
    getOfferSetupOptions: async (...args) => { calls.push(['options', ...args]); return { ok: true, data: prepared } },
    getAgenticOfferSuggestions: async () => ({ ok: false }),
    ensureOfferSetupPipeline: async (...args) => { calls.push(['pipeline', ...args]); return { ok: true, data: { versionId: 81, name: 'Research client Hiring Journey', warnings: [] } } },
    previewOfferSetup: async plan => { calls.push(['preview', plan]); return { ok: true, data: { previewToken: `proof-${attempts}` } } },
    applyOfferSetup: async (plan, proof) => { calls.push(['apply', plan, proof]); return ++attempts === 1 ? { ok: false, error: 'Synthetic retry required' } : { ok: true, data: { message: 'Saved', groups: [] } } },
  }
  const previousWindow = globalThis.window
  globalThis.window = { dispatchEvent() {} }
  const view = mountAdapter(service, { clientId: 55, rows: [{ sourceRow: 2, values: { positionTitle: 'Technical Support' } }],
    onImport: async () => { imports++; return [100, 101] }, onCancel() {}, onDone() {} })
  try {
    await view.flush()
    assert.deepEqual(calls.map(call => call[0]), ['options'])
    await view.assistant().props.onComplete({})
    view.render()
    assert.match(view.assistant().props.error, /retry/)
    await view.assistant().props.onComplete({})
    view.render()
    assert.equal(imports, 1)
    assert.equal(calls.filter(call => call[0] === 'pipeline').length, 1)
    assert.equal(calls.filter(call => call[0] === 'apply').length, 2)
    const plan = calls.find(call => call[0] === 'apply')[1]
    assert.deepEqual(plan.rosterIds, [100, 101]); assert.equal(plan.clientId, 55)
    assert.equal(plan.pipelineVersionId, 81); assert.equal(plan.groups[0].publish, false)
    assert.equal(view.assistant(), null, 'successful setup shows the result rather than offering a second save')
  } finally { view.close(); globalThis.window = previousWindow }
})

test('unavailable hiring setup never blocks the reviewed profile import and the explicit fallback saves once', async () => {
  let imports = 0, done = 0
  const service = { getOfferSetupOptions: async () => ({ ok: false, error: 'Synthetic setup service unavailable' }) }
  const view = mountAdapter(service, { clientId: 55, rows: [{ sourceRow: 2, values: { positionTitle: 'Technical Support' } }],
    onImport: async () => { imports++; return [100] }, onCancel() {}, onDone: result => { assert.equal(result, null); done++ } })
  try {
    await view.flush()
    const fallback = view.button('Save profiles without hiring setup')
    assert.ok(fallback)
    fallback.props.onClick(); fallback.props.onClick()
    await view.flush()
    assert.equal(imports, 1); assert.equal(done, 1)
  } finally { view.close() }
})

test('refresh after a saved import reloads actual roster IDs and remaps changed groups without importing twice', async () => {
  const calls = []
  let imports = 0, attempt = 0
  const prepared = options({ pipelines: [] })
  const service = {
    getOfferSetupOptions: async (client, rows, ids) => {
      calls.push(['options', client, rows, ids])
      return { ok: true, data: ids.length ? { ...prepared, groups: [{ ...prepared.groups[0], key: 'saved-location-key' }] } : prepared }
    },
    getAgenticOfferSuggestions: async () => ({ ok: false }),
    ensureOfferSetupPipeline: async () => ({ ok: true, data: { versionId: 81, name: 'Prepared', warnings: [] } }),
    previewOfferSetup: async plan => { calls.push(['preview', plan]); return { ok: true, data: { previewToken: 'fresh' } } },
    applyOfferSetup: async () => ++attempt === 1 ? { ok: false, error: 'Saved location grouping changed' } : { ok: true, data: { groups: [] } },
  }
  const previousWindow = globalThis.window
  globalThis.window = { dispatchEvent() {} }
  const view = mountAdapter(service, { clientId: 55, rows: [{ sourceRow: 2, values: { positionTitle: 'Technical Support' } }], onImport: async () => { imports++; return [100, 101] }, onCancel() {}, onDone() {} })
  try {
    await view.flush()
    await view.assistant().props.onComplete({}); view.render()
    view.button('Refresh hiring choices').props.onClick()
    await view.flush()
    assert.deepEqual(calls.filter(call => call[0] === 'options').at(-1).slice(1), [55, [], [100, 101]])
    await view.assistant().props.onComplete({}); view.render()
    assert.equal(imports, 1)
    assert.equal(calls.filter(call => call[0] === 'preview').at(-1)[1].groups[0].key, 'saved-location-key')
  } finally { view.close(); globalThis.window = previousWindow }
})

test('suggestions expose only role/location/project counts while final writes retain explicit scope and proof', () => {
  const calls = []
  const service = evaluate('services/recruitmentOfferSetupService.ts', { './apiClient': { postJson: (...args) => { calls.push(args); return {} } } })
  const prepared = options()
  prepared.groups[0].candidateName = 'Private candidate'
  prepared.groups[0].email = 'private@example.invalid'
  service.getAgenticOfferSuggestions(55, prepared)
  const [url, payload] = calls.pop()
  assert.equal(url, '/api/agentic/suggestions')
  assert.equal(payload.clientId, 55)
  assert.equal(JSON.stringify(payload).includes('Private candidate'), false)
  assert.equal(JSON.stringify(payload).includes('private@example.invalid'), false)
  prepared.groups = Array.from({ length: 30 }, (_, index) => ({ ...prepared.groups[0], key: `long-group-${index}`, roleTitle: 'R'.repeat(400), workLocation: 'L'.repeat(400), project: 'P'.repeat(2000) }))
  service.getAgenticOfferSuggestions(55, prepared)
  const limited = calls.pop()[1]
  assert.equal(limited.groups.length, 12)
  assert.equal(limited.groups[0].roleTitle.length, 180); assert.equal(limited.groups[0].workLocation.length, 180); assert.equal(limited.groups[0].project.length, 350)
  assert.equal(prepared.groups[0].project.length, 2000, 'only inference metadata is shortened')
  const plan = { clientId: 55, rosterIds: [100], groups: [{ key: 'group', sourceRows: [2], mode: 'Historical', publish: false }] }
  service.applyOfferSetup(plan, 'server-proof')
  assert.deepEqual(calls.pop().slice(0, 2), ['/api/recruitment/document-roster/setup/apply', { ...plan, previewToken: 'server-proof' }])
})
