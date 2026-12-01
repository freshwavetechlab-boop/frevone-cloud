import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const root = fileURLToPath(new URL('../src/', import.meta.url))
const compile = file => ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText
const ok = data => ({ ok: true, data, status: 200, error: '' })
const member = (id, extra = {}) => ({ id, clientId: 51, firstName: `Synthetic ${id}`, lastName: 'Employee', employeeCode: `SYN${id}`, isActive: true, workLocationId: id <= 3 ? 769 : 770, department: id % 2 ? 'Operations' : 'Engineering', designation: 'Staff', ...extra })
const employees = Array.from({ length: 9 }, (_, i) => member(i + 1))
const policy = (extra = {}) => ({ id: 12, clientId: 51, clientName: 'Test', name: 'Synthetic saved monthly policy', policyBatchId: 'saved-batch', isActive: true, attendanceMode: 'Monthly', workLocationId: 0, workLocationName: 'All locations', department: 'All', designation: 'All', employeeIds: employees.slice(0, 8).map(row => row.id), employeeCount: 8, workWeek: 'Sunday off', attendanceCycleStartDay: 1, attendanceCycleEndDay: 31, payrollReportGenerationDay: 5, allowedShiftIds: [], ...extra })
const locations = [769, 770].map(id => ({ id, clientId: 51, name: `Location ${id}`, isActive: true }))
const drops = [{ id: 1, type: 'Work Week', value: 'Sunday off', isActive: true, configJson: '{"workingDays":[1,2,3,4,5,6],"offSaturdays":[]}' }]

function modules(mocks = {}) {
  const cache = new Map()
  function load(file) {
    if (cache.has(file)) return cache.get(file)
    const exports = {}; cache.set(file, exports)
    new Function('exports', 'require', compile(file))(exports, name => {
      if (name in mocks) return mocks[name]
      if (name === 'react/jsx-runtime') return jsx
      const local = resolve(dirname(file), name)
      if (name.endsWith('.json')) return { __esModule: true, default: JSON.parse(readFileSync(local, 'utf8')) }
      if (existsSync(local + '.ts')) return load(local + '.ts')
      if (name.endsWith('.css')) return {}
      throw Error(`Unexpected dependency ${name} from ${file}`)
    })
    return exports
  }
  return file => load(resolve(root, file))
}

async function runPolicy({ saved = policy(), policies = [saved], roster = employees, answer = () => undefined, write = async row => ok(row), journalState } = {}) {
  const questions = [], messages = [], writes = []
  let load
  const services = { saveAttendanceGroup: async draft => { writes.push(draft); return write(draft) }, saveAttendanceGroupBatch: async draft => { writes.push(draft); return write(draft) } }
  load = modules({
    '../../../services/apiClient': { getJsonResult: async path => ok(path.includes('/groups?') ? policies : path === '/api/employees' ? roster : path === '/api/work-locations' ? locations : path === '/api/dropdowns' ? drops : []) },
    '../../../services/leaveAttendanceService': services,
    '../../../services/settingsService': {}, '../../../services/payrollCalculationService': {},
    './payrollComponentJourney': {},
  })
  const workflow = load('components/agentic/workflows/payrollWorkflow.ts')
  const controller = journalState ? load('components/agentic/inlineResumeController.ts').createInlineResumeController(journalState.storage, journalState.identity) : null
  let retained = false
  const ctx = { clientId: 51, payroll: { clientId: 51, period: '2026-12' }, user: { id: 1, isActive: true, permissions: ['attendance.manage'] }, permissions: ['attendance.manage'], alive: () => true, status() {}, retainDraft() { retained = true; controller?.retainForRetry() }, say: (...args) => messages.push(args), tool: async () => { throw Error('Unexpected native tool') }, ask: async q => {
    const prepared = controller?.prepare(q)
    if (prepared?.replay) return prepared.value
    questions.push(q); if (questions.length > 50) throw Error('Question loop did not settle')
    const provided = answer(q)
    const value = provided !== undefined ? provided : q.title === 'Create an attendance policy, or update one?' ? saved.id : q.kind === 'review' ? q.choices?.[0]?.value || 'confirm' : q.initialValue !== undefined ? q.initialValue : q.kind === 'multi' ? [] : q.choices?.[0]?.value
    assert.equal(load('components/agentic/inlineWorkflow.ts').inlineQuestionProblem(q, value), '', q.title)
    if (prepared) controller.answer(prepared.key, prepared.ordinal, prepared.question, value)
    return value
  } }
  if (controller) ctx.operation = (label, run, options) => controller.operation(label, run, options)
  return { result: await workflow.runPayrollWorkflow('attendance-policy', ctx), questions, messages, writes, retained }
}

test('no-change agentic save turns saved All sentinels into unfiltered scope and preserves all eight assignments', async () => {
  const saved = policy(), before = structuredClone(saved)
  const result = await runPolicy({ saved, write: async draft => {
    assert.equal(draft.department, ''); assert.equal(draft.designation, '')
    assert.deepEqual(draft.employeeIds, before.employeeIds)
    return ok(draft)
  } })
  assert.equal(result.writes.length, 1)
  assert.match(result.result.message, /saved/)
  assert.deepEqual(saved, before)
  const choice = result.questions.find(q => q.title === 'Which current employees should be assigned to this policy?')
  assert.match(choice.choices[0].label, /All 9 employees/)
  assert.equal(choice.initialValue, 'keep')
})

test('explicitly choosing All does not become a literal department or designation filter', async () => {
  const h = await runPolicy({ saved: policy({ department: ' all ', designation: 'ALL' }), answer: q => q.title === 'Which current employees should be assigned to this policy?' ? 'all' : undefined })
  assert.deepEqual(h.writes[0].employeeIds, employees.map(row => row.id))
  assert.equal(h.writes[0].department, ''); assert.equal(h.writes[0].designation, '')
})

test('real saved department/designation values remain offered even when no dropdown master supplied them', async () => {
  const scoped = employees.filter(row => row.department === 'Engineering')
  const h = await runPolicy({ saved: policy({ department: 'Engineering', designation: 'Staff', employeeIds: scoped.map(row => row.id) }) })
  assert.deepEqual(h.writes[0].employeeIds, scoped.map(row => row.id))
  assert.equal(h.writes[0].department, 'Engineering'); assert.equal(h.writes[0].designation, 'Staff')
  assert.ok(h.questions.find(q => q.title.startsWith('Which departments')).choices.some(row => row.value === 'Engineering'))
})

const transferReview = q => q.kind === 'review' && q.choices?.some(choice => choice.label === 'Confirm move and save')
const dailyPolicy = (extra = {}) => policy({ id: 61, name: 'Synthetic Daily policy', policyBatchId: 'daily-batch', attendanceMode: 'Punch', employeeIds: [1], employeeCount: 1, ...extra })

test('confirmed Daily to Monthly move reviews the employee/code and both policies then sends one atomic destination save', async () => {
  const saved = policy(), previous = dailyPolicy(), before = structuredClone([saved, previous])
  const h = await runPolicy({ saved, policies: [saved, previous], write: async draft => {
    assert.deepEqual(draft.reassignments, [{ employeeId: 1, fromGroupIds: [61] }])
    assert.deepEqual(draft.employeeIds, saved.employeeIds)
    return ok(draft)
  } })
  const question = h.questions.find(transferReview)
  assert.match(question.title, /SYN1.*Synthetic 1 Employee.*Synthetic Daily policy.*Move to Monthly/)
  assert.match(question.description, /mappings and save this policy together/)
  assert.deepEqual(question.choices.map(choice => choice.label), ['Confirm move and save', 'Edit employee assignment', 'Pause and keep existing mappings'])
  const movement = question.rows.find(row => row.label === 'SYN1 · Synthetic 1 Employee').value
  assert.deepEqual(movement.currentPolicies, ['Synthetic Daily policy · Daily'])
  assert.equal(movement.destinationPolicy, 'Synthetic saved monthly policy · Monthly')
  assert.deepEqual(movement.fromGroupIds, [61])
  assert.equal(h.writes.length, 1); assert.match(h.result.message, /1 employee\(s\) moved/)
  assert.deepEqual([saved, previous], before, 'the client never mutates/deletes the old source policy itself')
})

test('pausing or cancelling a conflict confirmation cannot save the policy or change existing mappings', async () => {
  const saved = policy(), previous = dailyPolicy(), policies = [saved, previous], before = structuredClone(policies)
  const h = await runPolicy({ policies, answer: q => transferReview(q) ? 'pause' : undefined })
  assert.equal(h.result.pending, true); assert.equal(h.retained, true); assert.equal(h.writes.length, 0)
  let writes = 0
  await assert.rejects(runPolicy({ policies, answer: q => { if (transferReview(q)) throw Error('Synthetic user cancelled confirmation') }, write: async draft => { writes++; return ok(draft) } }), /user cancelled/)
  assert.equal(writes, 0); assert.deepEqual(policies, before)
})

test('editing the conflict employee selection rechecks mappings and requires the ordinary final review before saving', async () => {
  const h = await runPolicy({ policies: [policy(), dailyPolicy()], answer: q => transferReview(q) ? 'edit' : q.title === 'Select the employees to include before reviewing the policy move.' ? [2, 3] : undefined })
  assert.deepEqual(h.writes[0].employeeIds, [2, 3]); assert.equal(h.writes[0].reassignments, undefined)
  assert.equal(h.questions.at(-1).title, 'Review the attendance policy and employee scope')
  assert.equal(h.writes.length, 1)
})

test('same destination batch, inactive policies and other clients never become reassignment sources', async () => {
  const saved = policy()
  const h = await runPolicy({ saved, policies: [saved, dailyPolicy({ id: 62, policyBatchId: saved.policyBatchId }), dailyPolicy({ id: 63, isActive: false }), dailyPolicy({ id: 64, clientId: 99 })] })
  assert.equal(h.questions.some(transferReview), false); assert.equal(h.writes[0].reassignments, undefined)
  const inactiveTarget = await runPolicy({ saved: policy({ isActive: false }), policies: [policy({ isActive: false }), dailyPolicy()] })
  assert.equal(inactiveTarget.questions.some(transferReview), false); assert.equal(inactiveTarget.writes[0].reassignments, undefined)
})

test('creating a policy carries all reviewed employee/source IDs in one batch request without separate removals', async () => {
  const source = dailyPolicy({ employeeIds: [1, 2] })
  const h = await runPolicy({ policies: [source], answer: q => q.title === 'Create an attendance policy, or update one?' ? 0 : q.title === 'What is the attendance policy name?' ? 'New synthetic Monthly policy' : undefined })
  assert.equal(h.writes.length, 1)
  assert.deepEqual(h.writes[0].reassignments, [{ employeeId: 1, fromGroupIds: [61] }, { employeeId: 2, fromGroupIds: [61] }])
  assert.deepEqual(h.writes[0].workLocationIds, []); assert.equal(h.writes[0].id, 0)
  assert.match(h.questions.find(transferReview).title, /Move 2 employees/)
})

test('changed source mappings invalidate an old conflict confirmation and a resumed failed draft must review the new source', async () => {
  const data = new Map(), journalState = { storage: { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) }, identity: { scope: 'synthetic-reassignment-user', clientId: 51, conversationId: 'reassignment', task: 'attendance-policy', sessionId: 'reassignment-session' } }
  const saved = policy()
  const first = await runPolicy({ saved, policies: [saved, dailyPolicy()], journalState, write: async () => ({ ok: false, status: 400, error: 'Source policy mapping changed; refresh and confirm again.' }) })
  assert.equal(first.writes.length, 1); assert.equal(first.retained, true)
  const second = await runPolicy({ saved, policies: [saved, dailyPolicy({ id: 65 })], journalState })
  const reviewAgain = second.questions.find(transferReview)
  assert.ok(reviewAgain, 'a refreshed source with the same name still needs another explicit confirmation')
  assert.deepEqual(second.writes[0].reassignments, [{ employeeId: 1, fromGroupIds: [65] }])
  const key = modules()('components/agentic/inlineWorkflowJournal.ts').questionKey
  assert.notEqual(key(first.questions.find(transferReview)), key(reviewAgain), 'exact source IDs are part of reviewed evidence even though names are displayed')
})

test('existing attendance save transports forward the reviewed reassignment snapshot without issuing deletion calls', async () => {
  const writes = [], movement = [{ employeeId: 1, fromGroupIds: [61, 62] }]
  const service = modules({ './apiClient': { postJson: async (path, body) => { writes.push({ path, body }); return ok(body) } } })('services/leaveAttendanceService.ts')
  await service.saveAttendanceGroup({ ...policy(), reassignments: movement })
  await service.saveAttendanceGroupBatch({ ...policy(), workLocationIds: [], departments: [], designations: [], reassignments: movement })
  assert.deepEqual(writes.map(row => row.path), ['/api/leave-attendance/groups', '/api/leave-attendance/groups/batch'])
  assert.ok(writes.every(row => row.body.reassignments === movement))
})

test('a stale or foreign saved assignment is reported without dropping its ID or posting a partial policy', async () => {
  const h = await runPolicy({ saved: policy({ employeeIds: [1, 2, 800] }) })
  assert.equal(h.result.pending, true); assert.match(h.result.message, /800.*no saved assignment has been removed/)
  assert.equal(h.writes.length, 0)
})

test('pausing corrective assignment review resumes at that review and explicitly chosen employees still require final confirmation', async () => {
  const values = new Map(), journalState = { storage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }, identity: { scope: 'synthetic-policy-review-user', clientId: 51, conversationId: 'assignment-review', task: 'attendance-policy', sessionId: 'assignment-review-session' } }
  const saved = policy({ employeeIds: [1, 2, 800] }), before = structuredClone(saved)
  const first = await runPolicy({ saved, journalState })
  assert.equal(first.result.pending, true); assert.equal(first.retained, true); assert.equal(first.writes.length, 0)
  const corrective = first.questions.find(q => q.title === 'Review the attendance policy assignment before continuing')
  assert.equal(corrective.kind, 'review'); assert.equal(corrective.choices[0].value, 'pause')
  assert.deepEqual(corrective.rows.find(row => row.label === 'Currently selected employee IDs').value, [1, 2, 800])
  const second = await runPolicy({ saved, journalState, answer: q => q.title === corrective.title ? 'employees' : q.title === 'Choose the current employees to replace the reviewed policy assignment.' ? [1, 2, 3] : undefined })
  assert.equal(second.questions[0].title, corrective.title, 'Resume re-asks the corrective review instead of replaying a dead-end keep choice')
  assert.equal(second.questions.at(-1).title, 'Review the attendance policy and employee scope')
  assert.equal(second.writes.length, 1); assert.deepEqual(second.writes[0].employeeIds, [1, 2, 3])
  assert.deepEqual(saved, before)
})

test('corrective Review filters returns to the policy questions and preserves original assignments until final review', async () => {
  let restrictionQuestions = 0
  const saved = policy({ department: 'Engineering', designation: 'All', employeeIds: [1, 3] }), before = structuredClone(saved)
  const h = await runPolicy({ saved, answer: q => {
    if (q.title === 'Would you like to restrict this policy by department or designation?' && ++restrictionQuestions === 2) return 'no'
    if (q.title === 'Review the attendance policy assignment before continuing') return 'filters'
  } })
  assert.equal(restrictionQuestions, 2)
  assert.equal(h.writes.length, 1); assert.deepEqual(h.writes[0].employeeIds, [1, 3])
  assert.equal(h.writes[0].department, '')
  assert.ok(h.questions.findIndex(q => q.title === 'Review the attendance policy assignment before continuing') < h.questions.findIndex(q => q.title === 'Review the attendance policy and employee scope'))
  assert.deepEqual(saved, before)
})

test('empty employee scope corrective review can pause or review filters but cannot choose nonexistent employees', async () => {
  const h = await runPolicy({ saved: policy({ employeeIds: [] }), roster: [] })
  const corrective = h.questions.find(q => q.title === 'Review the attendance policy assignment before continuing')
  assert.deepEqual(corrective.choices.map(row => row.value), ['pause', 'filters'])
  assert.equal(h.retained, true); assert.equal(h.result.pending, true); assert.equal(h.writes.length, 0)
})

const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? ['children', 'message', 'description', 'title', 'extra'].map(key => text(node.props[key])).join(' ') : ''
const walk = (node, predicate) => Array.isArray(node) ? node.flatMap(child => walk(child, predicate)) : node?.props ? [...(predicate(node.props, node) ? [node.props] : []), ...['children', 'message', 'description', 'title', 'extra'].flatMap(key => walk(node.props[key], predicate))] : []
function nativePolicy({ roster = employees, groups = [policy()], save = async draft => ok([policy(draft)]) } = {}) {
  const slots = [], writes = [], messages = []; let cursor = 0, dirty = true, effects = [], tree
  const different = (a, b) => !a || !b || a.length !== b.length || a.some((value, index) => !Object.is(value, b[index]))
  const hooks = {
    useState: initial => { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useMemo: (fn, deps) => { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value },
    useEffect: (fn, deps) => { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) { const previous = slots[i]; slots[i] = { deps }; effects.push(() => { previous?.cleanup?.(); slots[i].cleanup = fn() }) } },
  }
  const load = modules({ react: hooks, antd: { Alert: 'Alert', Button: 'Button', Card: 'Card', Checkbox: 'Checkbox', Col: 'Col', Divider: 'Divider', Drawer: 'Drawer', Form: { Item: 'FormItem' }, Input: 'Input', Row: 'Row', Select: 'Select', Space: 'Space' },
    '../services/payrollService': { getClients: async () => [{ id: 51, isActive: true }], getEmployees: async () => roster },
    '../services/settingsService': { getWorkLocations: async () => locations, getDropdowns: async () => drops },
    '../services/leaveAttendanceService': { getAttendanceGroups: async () => groups, saveAttendanceGroupBatch: async draft => { writes.push(draft); return save(draft) } },
    './ClientOption': { clientChoice: row => ({ value: row.id, label: 'Test' }) },
    './RecruitmentRecordList': { default: 'RecordList' }, './layout/AppPageHeader': { PageHeaderPortal: 'PageHeaderPortal' },
    './SearchSelect': { default: 'SearchSelect', selectOptions: rows => rows.map(row => ({ value: row, label: String(row) })) }, './AttendancePolicyShiftFields': { default: 'ShiftFields' },
  })
  const component = load('components/AttendanceGroupsManager.tsx').default
  const render = () => { let count = 0; do { cursor = 0; dirty = false; effects = []; tree = component({ fixedClientId: 51, onMessage: message => messages.push(message) }); effects.forEach(fn => fn()); if (++count > 25) throw Error('Hooks did not settle') } while (dirty) }
  const all = predicate => walk(tree, predicate)
  const button = label => all(p => typeof p.onClick === 'function' && text(p.children).trim() === label)[0]
  render()
  return { render, writes, messages, button, all, text: () => text(tree), async flush() { await new Promise(resolve => setImmediate(resolve)); render() }, edit() { const table = all(p => p.exportFileName === 'attendance-policies')[0]; walk(table.actions(table.rows.find(row => row.id === 12)), p => text(p.children).trim() === 'Edit')[0].onClick(); render() }, close() { slots.forEach(slot => slot?.cleanup?.()) } }
}

test('native Edit displays all eight saved in-scope members even when another active policy also lists five', async () => {
  const h = nativePolicy({ groups: [policy(), policy({ id: 99, policyBatchId: 'other-batch', name: 'Other saved policy', employeeIds: [4, 5, 6, 7, 8, 9] })] })
  try {
    await h.flush(); h.edit()
    assert.ok(h.all(p => p.title === 'Employees (8/8)').length)
    assert.match(h.text(), /Also assigned to Other saved policy/)
    assert.equal(h.all(p => p.type === 'checkbox' && p.checked === true).length, 8)
    h.button('Update policy').onClick(); await h.flush()
    assert.deepEqual(h.writes[0].employeeIds, [1, 2, 3, 4, 5, 6, 7, 8])
  } finally { h.close() }
})

test('native Edit explicitly shows unavailable saved members and never prunes them into a successful partial save', async () => {
  const h = nativePolicy({ roster: employees.filter(row => row.id <= 3), groups: [policy()] })
  try {
    await h.flush(); h.edit()
    assert.ok(h.all(p => p.title === 'Employees (8/3)').length)
    assert.match(h.text(), /Saved assignments need review/)
    h.button('Update policy').onClick(); await h.flush()
    assert.equal(h.writes.length, 0); assert.match(h.messages.at(-1), /5 selected employee.*none have been removed automatically/)
    for (const id of [4, 5, 6, 7, 8]) {
      const label = h.all((p, node) => node.type === 'label' && text(p.children).trim() === `Employee ID ${id}`)[0]
      assert.ok(label); walk({ props: label }, p => p.type === 'checkbox')[0].onChange(); h.render()
    }
    h.button('Update policy').onClick(); await h.flush()
    assert.deepEqual(h.writes[0].employeeIds, [1, 2, 3], 'only an explicit checkbox decision may remove a saved assignment')
  } finally { h.close() }
})

test('native Add policy offers only unassigned employees and does not inherit the previous edit selection', async () => {
  const h = nativePolicy()
  try {
    await h.flush(); h.edit(); h.button('Reset').onClick(); h.render()
    assert.ok(h.all(p => p.title === 'Employees (1/1)').length)
    assert.equal(h.all(p => p.type === 'checkbox' && p.checked === true).length, 1)
  } finally { h.close() }
})
