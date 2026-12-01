import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url), ts = require('typescript'), root = fileURLToPath(new URL('../src/', import.meta.url))
const ok = data => ({ ok: true, data, status: 200, error: '' })
function harness({ answers = () => undefined, services = {}, get, post, user = { id: 1, isActive: true, mustChangePassword: false, permissions: ['settings.manage', 'employees.manage', 'payroll.run'] }, clientId = 42, payroll = {} } = {}) {
  const calls = [], questions = [], messages = [], tools = [], cache = new Map()
  const tracked = (name, fn) => async (...args) => { calls.push({ name, args }); return fn(...args) }
  const api = { getJsonResult: tracked('get', get || (async path => { throw Error(`Unexpected GET ${path}`) })), postJson: tracked('post', post || (async path => path === '/api/payroll-calculation/catalogue' ? ok(values) : Promise.reject(Error(`Unexpected POST ${path}`)))) }
  const mock = Object.fromEntries(Object.entries(services).map(([name, fn]) => [name, tracked(name, fn)]))
  const load = filename => {
    if (!filename.endsWith('.ts')) filename += '.ts'
    if (cache.has(filename)) return cache.get(filename)
    const module = {}; cache.set(filename, module)
    const code = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
    new Function('exports', 'require', code)(module, name => {
      if (name.endsWith('/apiClient')) return api
      if (name.includes('/services/')) return mock
      const local = resolve(dirname(filename), name)
      if (local.endsWith('.json')) return { __esModule: true, default: JSON.parse(readFileSync(local, 'utf8')) }
      return existsSync(local + '.ts') ? load(local) : require(name)
    })
    return module
  }
  let retained = false
  const ctx = { clientId, context: { clientId }, payroll: { clientId, period: '2026-10', ...payroll }, user, permissions: user.permissions, alive: () => true, say: (...args) => messages.push(args), status() {}, retainDraft() { retained = true },
    tool: async request => { tools.push(request); return { checked: false, message: 'Existing controls reviewed; recheck saved data.' } },
    ask: async question => {
      questions.push(question)
      const provided = answers(question, { calls, tools, questions })
      const value = provided !== undefined ? provided : question.kind === 'review' ? question.choices?.[0]?.value || 'confirm' : question.initialValue !== undefined ? question.initialValue : question.kind === 'multi' ? question.required === false ? [] : question.choices.slice(0, question.min || 1).map(row => row.value) : question.kind === 'choice' ? question.choices[0].value : question.kind === 'number' ? question.min || 0 : question.kind === 'date' ? '2026-10-01' : question.kind === 'formula' ? '0' : question.required === false ? '' : 'Synthetic value'
      assert.equal(load(resolve(root, 'components/agentic/inlineWorkflow.ts')).inlineQuestionProblem(question, value), '', question.title)
      return value
    },
  }
  return { calls, questions, messages, tools, ctx, load, retained: () => retained, run: task => load(resolve(root, 'components/agentic/workflows/payrollWorkflow.ts')).runPayrollWorkflow(task, ctx) }
}
const component = (id, code, extra = {}) => ({ id, code, name: code, category: 'Earning', componentRole: 'Regular Earning', componentType: 'Custom Allowance', statutoryType: 'None', calculationType: 'Fixed Amount', value: '0', formula: '', baseComponent: '', payType: 'Fixed Pay', taxable: true, ctc: true, proRata: true, fbp: false, restrictFbp: false, epf: 'Never', esi: false, recurring: true, scheduled: false, investmentType: '', correctionOf: '', active: true, priority: '100', ...extra })
const values = [{ token: 'PAYROLL_DAYS' }, { token: 'PAYABLE_DAYS' }, { token: 'BASIC', componentId: '1' }, { token: 'HRA', componentId: '2' }, { token: 'CTC' }, { token: 'GROSS' }].map(row => ({ meaning: row.token, source: 'Engine', unit: 'Amount', availability: 'Available', example: '', legacy: false, ...row }))
const template = { id: 10, clientId: '42', name: 'Synthetic Main', annualCtc: '', active: true, lines: [{ componentId: '1', calculationType: 'Formula', formula: '0', value: '', roundingMode: 'PreserveExisting' }] }
const setup = { salaryComponents: [component(1, 'BASIC'), component(2, 'HRA')], salaryStructures: [template] }
const employee = (id, extra = {}) => ({ id, clientId: 42, employeeCode: `SYN${id}`, firstName: 'Synthetic', lastName: String(id), isActive: true, salaryStructureId: '10', workLocationId: 5, ...extra })

test('payroll task guard rejects missing permissions, disabled logins and foreign clients before reads or writes', async () => {
  for (const user of [{ id: 1, isActive: false, permissions: ['settings.manage'] }, { id: 1, isActive: true, permissions: [] }, { id: 1, clientId: 99, isActive: true, permissions: ['settings.manage'] }]) {
    const h = harness({ user }); assert.equal((await h.run('component-master')).pending, true); assert.deepEqual(h.calls, [])
  }
})
test('component questions use native validation, preserve zero and save only after review', async () => {
  const h = harness({ get: async () => ok(setup), answers: q => q.title.startsWith('Create a salary') ? 0 : q.title.startsWith('What is this salary') ? 'Travel Allowance' : q.title.startsWith('What is its component') ? 'TRAVEL_ALLOW' : undefined, services: {
    saveSalaryComponent: async (draft, expected) => { assert.equal(draft.value, '0'); assert.equal(draft.code, 'TRAVEL_ALLOW'); assert.equal(expected, undefined); assert.ok(h.questions.some(q => q.kind === 'review')); return ok({ ...draft, id: 9 }) },
  } })
  assert.match((await h.run('component-master')).message, /TRAVEL_ALLOW/); assert.equal(h.calls.filter(row => row.name === 'saveSalaryComponent').length, 1)
  assert.equal(h.questions.some(q => /EPF eligibility|flexible benefit|Part of CTC/.test(q.title)), false)
})
test('template formula questions start at zero, offer editable examples and open the same client location grid after save', async () => {
  const h = harness({ get: async () => ok(setup), answers: q => q.title.startsWith('Create a salary template') ? 0 : q.title.startsWith('What should this') ? 'Client Main' : q.title.startsWith('Which salary components') ? ['1', '2'] : q.kind === 'formula' && q.title.includes('HRA') ? 'BASIC * 20%' : q.title.startsWith('Would you like to configure') ? 'location-rules' : undefined, services: {
    createClientSalaryTemplate: async (clientId, draft) => { assert.equal(clientId, 42); assert.equal(draft.lines[0].formula, '0'); assert.equal(draft.lines[1].formula, 'BASIC * 20%'); return ok({ ...draft, id: 12 }) },
  } })
  assert.match((await h.run('templates')).message, /Client Main/)
  const formula = h.questions.find(q => q.kind === 'formula' && q.title.includes('HRA'))
  assert.equal(formula.initialValue, '0'); assert.ok(formula.guidance.suggestions.some(row => row.value === 'BASIC * 10%'))
  assert.deepEqual(h.tools, [{ kind: 'location-rules', clientId: 42, period: '2026-10', templateId: 12 }])
})
test('updating a template preserves unrelated saved line settings and supplies the native optimistic expected snapshot', async () => {
  const h = harness({ get: async () => ok(setup), answers: q => q.title.startsWith('Create a salary template') ? 10 : q.title.startsWith('Would you like to configure') ? 'done' : undefined, services: {
    updateClientSalaryTemplate: async (clientId, draft, expected) => { assert.equal(clientId, 42); assert.deepEqual(expected, template); assert.equal(draft.lines[0].roundingMode, 'PreserveExisting'); return ok(draft) },
  } })
  await h.run('templates'); assert.equal(h.calls.filter(row => row.name === 'updateClientSalaryTemplate').length, 1)
})
test('attendance policy questions create the native location batch with explicit cycle and scoped employees', async () => {
  const h = harness({ get: async path => path.includes('/groups?') ? ok([]) : path.includes('/shifts?') ? ok([]) : path === '/api/employees' ? ok([employee(1), employee(2, { clientId: 99 })]) : path === '/api/work-locations' ? ok([{ id: 5, clientId: 42, name: 'HQ', isActive: true }]) : ok([{ type: 'Work Week', value: 'Monday to Saturday', isActive: true }]), answers: q => q.title.startsWith('What is the attendance policy name') ? 'Monthly policy' : q.title.startsWith('What is the attendance payroll cycle') ? '26-25' : q.title.startsWith('What is the working week') ? q.choices[0].value : q.title.startsWith('Which work locations') ? [5] : q.title.startsWith('Which current employees') ? 'all' : undefined, services: {
    saveAttendanceGroupBatch: async draft => { assert.deepEqual(draft.employeeIds, [1]); assert.deepEqual(draft.workLocationIds, [5]); assert.equal(draft.attendanceCycleStartDay, 26); assert.equal(draft.attendanceCycleEndDay, 25); assert.equal(draft.attendanceMode, 'Monthly'); return ok([{ ...draft, id: 8 }]) },
  } })
  assert.match((await h.run('attendance-policy')).message, /Monthly policy/)
})
test('leave questions preserve explicit zero credit and conditionally configure carry forward through existing API', async () => {
  const h = harness({ get: async () => ok([]), answers: q => q.title.startsWith('What is this leave') ? 'Casual Leave' : q.title.startsWith('What is its leave code') ? 'CL' : q.title.startsWith('Which additional leave') ? ['carry', 'allowHalfDay'] : q.title.startsWith('Carry forward') ? 'yes' : q.title.startsWith('What is the maximum carry') ? 5 : undefined, services: {
    saveLeaveType: async draft => { assert.equal(draft.clientId, 42); assert.equal(draft.entitlement, 0); assert.equal(draft.carryForwardUnusedLeaves, true); assert.equal(draft.maxCarryForwardLimit, 5); assert.equal(draft.allowHalfDay, true); return ok({ ...draft, id: 4 }) },
  } })
  assert.match((await h.run('leave-policy')).message, /Casual Leave/)
})
test('employee import and template assignment reuse native tools without bypassing identity review or creating import API writes', async () => {
  for (const task of ['employees', 'assign-template']) {
    const h = harness({ get: async () => ok(setup), answers: q => q.title.startsWith('Which salary template') ? 10 : q.title.startsWith('Would you like to add') ? 'update' : undefined })
    assert.equal((await h.run(task)).pending, true)
    assert.deepEqual(h.tools[0], { kind: 'employees', clientId: 42, period: '2026-10', templateId: 10, action: task === 'employees' ? 'update' : 'assign' })
    assert.equal(h.calls.some(row => row.name === 'post'), false)
  }
})
test('a one-employee payroll selection and a location attendance review carry the exact client and month', async () => {
  const h = harness({ get: async () => ok([employee(1), employee(2), employee(3, { clientId: 99 })]), answers: q => q.title.startsWith('Run payroll for') ? 'selected' : q.title.startsWith('Which employees') ? [2] : undefined })
  await h.run('payroll'); assert.deepEqual(h.tools[0], { kind: 'payroll', clientId: 42, period: '2026-10', employeeIds: [2] })
  const a = harness({ answers: q => q.title.startsWith('How would you like to enter') ? 'Location calendar' : undefined }); await a.run('attendance')
  assert.deepEqual(a.tools[0], { kind: 'attendance', clientId: 42, period: '2026-10', attendanceView: 'Location calendar' })
})
test('a failed component save retains answers and never retries a write automatically', async () => {
  const h = harness({ get: async () => ok(setup), answers: q => q.title.startsWith('Create a salary') ? 0 : q.title.startsWith('What is this salary') ? 'Other' : q.title.startsWith('What is its component') ? 'OTHER' : undefined, services: { saveSalaryComponent: async () => ({ ok: false, data: null, error: 'Version conflict' }) } })
  assert.equal((await h.run('component-master')).pending, true); assert.equal(h.retained(), true); assert.equal(h.calls.filter(row => row.name === 'saveSalaryComponent').length, 1)
})
test('formula, month, number and None choices validate before an answer can be submitted', () => {
  const h = harness(), { inlineQuestionProblem: problem } = h.load(resolve(root, 'components/agentic/inlineWorkflow.ts'))
  const question = { kind: 'formula', title: 'HRA formula', formulaContext: { values, includedComponentIds: ['1', '2'], excludeComponentId: '2' } }
  assert.equal(problem(question, 'ROUND(BASIC * 20%, 0)'), '')
  for (const formula of ['HRA * 20%', 'UNKNOWN * 10%', 'IF(BASIC > 1,', '']) assert.ok(problem(question, formula), formula)
  assert.ok(problem({ kind: 'number', min: 0, max: 31, precision: 2 }, 'abc'))
  assert.ok(problem({ kind: 'month' }, '2026-13')); assert.equal(problem({ kind: 'month' }, '2026-02'), '')
  assert.equal(problem({ kind: 'choice', choices: [{ value: '', label: 'Use component setting' }] }, ''), '')
  assert.ok(problem({ ...question, formulaContext: { ...question.formulaContext, includedComponentIds: ['2'] } }, 'BASIC * 20%'))
  const { guidanceForInlineQuestion: guidance } = h.load(resolve(root, 'components/agentic/inlineQuestionGuidance.ts'))
  assert.match(guidance({ kind: 'month', title: 'Which payroll month?', initialValue: '2026-10' }).hint, /previous month/)
  assert.match(guidance({ kind: 'formula', title: 'HRA formula', formulaContext: question.formulaContext }).hint, /existing formula editor/)
})

test('work-location questions reset city after a state change and persist the existing Metro classification field', async () => {
  const h = harness({ get: async path => path === '/api/work-locations' ? ok([{ id: 5, clientId: 42, name: 'HQ', state: 'Delhi', city: 'Delhi', salaryCityCategory: 'Metro' }]) : ok([{ type: 'State', value: 'Delhi', isActive: true }, { type: 'State', value: 'Haryana', isActive: true }, { type: 'City:Haryana', value: 'Gurugram', isActive: true }]), answers: q => q.title.startsWith('Create a work location') ? 5 : q.title.startsWith('Which configured state') ? 'Haryana' : q.title.startsWith('Which configured city') ? (assert.equal(q.choices.some(row => row.value === 'Delhi'), false), 'Gurugram') : undefined, services: {
    saveWorkLocation: async draft => { assert.equal(draft.city, 'Gurugram'); assert.equal(draft.state, 'Haryana'); assert.equal(draft.salaryCityCategory, 'Metro'); return ok({ id: 5 }) },
  } })
  assert.equal((await h.run('work-locations')).pending, undefined)
})

test('working-week questions save a real custom weekday configuration with no payroll write', async () => {
  const h = harness({ answers: q => q.title.startsWith('Which existing working-week') ? 'custom' : q.title.startsWith('What should this working-week') ? 'Synthetic Sunday off' : q.title.startsWith('Which weekdays') ? [1, 2, 3, 4, 5, 6] : q.title.startsWith('Which Saturdays') ? [2, 4] : undefined, services: {
    saveDropdown: async draft => { assert.equal(draft.type, 'Work Week'); assert.deepEqual(JSON.parse(draft.configJson), { workingDays: [1, 2, 3, 4, 5, 6], offSaturdays: [2, 4] }); return ok(draft) },
  } })
  assert.match((await h.run('work-week')).message, /Synthetic Sunday off/)
  assert.deepEqual(h.calls.map(row => row.name), ['saveDropdown'])
})

test('missing template component is reported rather than silently removing it during an edit', async () => {
  const h = harness({ get: async () => ok({ ...setup, salaryStructures: [{ ...template, lines: [...template.lines, { componentId: '999', formula: '1' }] }] }), answers: q => q.title.startsWith('Create a salary template') ? 10 : undefined })
  assert.match((await h.run('templates')).message, /missing component/)
  assert.equal(h.calls.some(row => row.name.includes('ClientSalaryTemplate')), false)
})

test('readiness uses active client templates and separates optional leave setup from payroll blockers', async () => {
  const h = harness({ get: async path => path === '/api/setup' ? ok(setup) : path === '/api/employees' ? ok([employee(1, { salaryStructureId: '999' })]) : path.includes('/groups?') ? ok([{ id: 7, clientId: 42, isActive: true, employeeIds: [1] }]) : ok([]) })
  const { getPayrollJourneySnapshot: snapshot } = h.load(resolve(root, 'services/payrollAgenticService.ts'))
  const context = { clientId: 42, period: '2026-10' }, allowed = ['assign-template', 'attendance-policy', 'leave-policy', 'payroll']
  assert.equal((await snapshot(context, allowed)).next, 'leave-policy')
  const afterSkip = await snapshot(context, allowed, ['leave-policy']); assert.equal(afterSkip.next, 'assign-template'); assert.match(afterSkip.reason, /available active/)
})

test('failed readiness reads remain unknown and never fabricate missing masters or employees', async () => {
  const h = harness({ get: async () => ({ ok: false, data: null, error: 'Unavailable' }) })
  const { getPayrollJourneySnapshot: snapshot } = h.load(resolve(root, 'services/payrollAgenticService.ts'))
  const result = await snapshot({ clientId: 42, period: '2026-10' }, ['components', 'work-locations', 'work-week', 'templates', 'employees', 'attendance', 'payroll'])
  assert.equal(result.next, undefined); assert.equal(result.warnings.length, 6); assert.match(result.reason, /could not be checked/)
})

const locationDocument = (rules = []) => ({ schemaVersion: 1, clientId: 42, revision: 4, locations: [], bindings: [], rules })
function componentJourney({ components = setup.salaryComponents, lines = template.lines, answers, services = {}, user } = {}) {
  const source = { ...setup, salaryComponents: components, salaryStructures: [{ ...template, lines }] }
  const h = harness({ get: async () => ok(source), user, answers: q => {
    const answer = answers?.(q)
    if (answer !== undefined) return answer
    if (q.title === 'Does this client need Basic salary?' || q.title === 'Does this client need HRA?') return 'yes'
    if (q.title === 'Does this client need EPF?' || q.title === 'Are any other salary components needed?' || q.title.startsWith('Open employee bulk') || q.title.startsWith('Would you like to review the component choices again')) return 'no'
    if (/^How should .* be calculated for this client\?$/.test(q.title)) return 'employee'
    return undefined
  }, services: {
    getLocationSalaryRules: async () => ok(locationDocument()),
    updateClientSalaryTemplate: async (_client, draft) => ok(draft),
    ...services,
  } })
  return h
}

test('component journey asks business Yes/No questions, reuses masters and sends employee-specific zero into real bulk salary mapping', async () => {
  const h = componentJourney({ answers: q => q.title.startsWith('Open employee bulk') ? 'yes' : q.title.startsWith('Add new employees or update') ? 'update' : undefined, services: {
    updateClientSalaryTemplate: async (clientId, draft, expected) => {
      assert.equal(clientId, 42); assert.deepEqual(expected, template)
      assert.equal(h.questions.some(q => q.kind === 'review'), true)
      assert.deepEqual(draft.lines.map(row => [row.componentId, row.value, row.calculationType]), [['1', '0', 'Fixed Amount'], ['2', '0', 'Fixed Amount']])
      const { employeeSalaryInputFields } = h.load(resolve(root, 'utils/employeeSalaryImport.ts'))
      assert.deepEqual(employeeSalaryInputFields(draft, setup.salaryComponents).map(row => row.code), ['SALARY_INPUT:1', 'SALARY_INPUT:2'])
      return ok(draft)
    },
  } })
  assert.match((await h.run('components')).message, /component choices saved/)
  assert.ok(h.questions.findIndex(q => q.title === 'Does this client need EPF?') < h.questions.findIndex(q => q.title === 'Does this client need HRA?'))
  assert.equal(h.calls.some(row => row.name === 'saveSalaryComponent'), false)
  assert.deepEqual(h.tools, [{ kind: 'employees', clientId: 42, period: '2026-10', templateId: 10, action: 'update' }])
})

test('location-based EPF opens the native grid with only the current component preselected before asking about HRA', async () => {
  const pf = component(3, 'EPF_EE', { name: 'Employee EPF', category: 'Deduction', componentRole: 'Statutory Deduction', statutoryType: 'PF Employee', proRata: false })
  const h = componentJourney({ components: [...setup.salaryComponents, pf], answers: q => q.title === 'Does this client need EPF?' ? 'yes' : q.title === 'Which EPF components are needed?' ? 'employee' : q.title === 'How should Employee EPF be calculated for this client?' ? 'location' : q.title === 'What is the Main fallback formula for Employee EPF?' ? 'ROUND(BASIC * 8%, 0)' : q.title === 'Does this client need HRA?' ? (assert.equal(h.tools.length, 1), 'yes') : undefined })
  const result = await h.run('components')
  assert.deepEqual(h.tools[0], { kind: 'location-rules', clientId: 42, period: '2026-10', templateId: 10, componentIds: ['3'] })
  assert.equal(result.pending, true)
  assert.equal(h.calls.filter(row => row.name === 'updateClientSalaryTemplate').length, 2)
})

test('missing EPF master is created in the chat after review, while the approved formula lives only in the client template', async () => {
  const h = componentJourney({ answers: q => q.title === 'Does this client need EPF?' ? 'yes' : q.title === 'Which EPF components are needed?' ? 'employee' : q.title === 'How should Employee EPF be calculated for this client?' ? 'formula' : q.title === 'What is the generic Employee EPF formula?' ? 'ROUND(BASIC * 8%, 0)' : undefined, services: {
    saveSalaryComponent: async draft => { assert.equal(draft.code, 'EPF_EE'); assert.equal(draft.category, 'Deduction'); assert.equal(draft.statutoryType, 'PF Employee'); assert.equal(draft.value, '0'); assert.equal(draft.formula, ''); assert.ok(h.questions.some(q => q.title === 'Review the new component master before creating it')); return ok({ ...draft, id: 3 }) },
    updateClientSalaryTemplate: async (_client, draft) => { assert.equal(draft.lines.find(row => row.componentId === '3').formula, 'ROUND(BASIC * 8%, 0)'); return ok(draft) },
  } })
  await h.run('components'); assert.equal(h.calls.filter(row => row.name === 'saveSalaryComponent').length, 1)
  assert.equal(h.questions.some(q => q.title === 'What is this new component called?'), true)
})

test('additional unsaved earning is created and its employee input stays zero rather than becoming a formula output', async () => {
  let extras = 0
  const h = componentJourney({ answers: q => q.title === 'Are any other salary components needed?' ? ++extras === 1 ? 'yes' : 'no' : q.title === 'Use another saved component, or create one that is missing?' ? 0 : q.title === 'What is this new component called?' ? 'Telephone Allowance' : q.title === 'What code should identify this new component?' ? 'TELEPHONE' : undefined, services: {
    saveSalaryComponent: async draft => ok({ ...draft, id: 5 }),
    updateClientSalaryTemplate: async (_client, draft) => { const line = draft.lines.find(row => row.componentId === '5'); assert.equal(line.value, '0'); assert.equal(line.formula, ''); assert.equal(line.calculationType, 'Fixed Amount'); return ok(draft) },
  } })
  await h.run('components')
  assert.ok(h.messages.some(([message]) => message.includes('SALARY_INPUT:5')))
  assert.equal(h.calls.filter(row => row.name === 'saveSalaryComponent').length, 1)
})

test('new Benefit can be reviewed and saved in the component journey for both employer roles using the existing service', async () => {
  for (const role of ['Employer Benefit', 'Employer Contribution']) {
    let extras = 0
    const h = componentJourney({ answers: q => q.title === 'Are any other salary components needed?' ? ++extras === 1 ? 'yes' : 'no' : q.title === 'Use another saved component, or create one that is missing?' ? 0 : q.title === 'What is this new component called?' ? 'Synthetic benefit' : q.title === 'What code should identify this new component?' ? 'SYN_BENEFIT' : q.title === 'Is the new component an earning, deduction, reimbursement, benefit or correction?' ? 'Benefit' : q.title === 'How should this new component be treated in payroll?' ? role : q.title === 'Which configured statutory type does this new component use?' ? 'PF Employer' : undefined, services: {
      saveSalaryComponent: async draft => {
        assert.equal(draft.category, 'Benefit'); assert.equal(draft.componentRole, role)
        assert.equal(draft.statutoryType, role === 'Employer Benefit' ? 'None' : 'PF Employer')
        assert.equal(draft.value, '0'); assert.ok(h.questions.some(q => q.kind === 'review'))
        return ok({ ...draft, id: 6 })
      },
    } })
    const result = await h.run('components')
    assert.match(result.message, /component choices saved/)
    assert.equal(h.calls.filter(row => row.name === 'saveSalaryComponent').length, 1)
  }
})

test('switching a component from old location overrides to a generic amount reviews and clears only its own client rules', async () => {
  const rules = [{ id: 'basic-rule', active: true, componentId: '1', workLocationId: 5, calculationType: 'Formula', formula: '100' }, { id: 'hra-rule', active: true, componentId: '2', workLocationId: 5, calculationType: 'Formula', formula: 'BASIC * 20%' }]
  const h = componentJourney({ lines: [...template.lines, { componentId: '2', value: '', formula: 'BASIC * 10%', calculationType: 'Formula' }], answers: q => q.title === 'How should HRA be calculated for this client?' ? 'existing' : undefined, services: {
    getLocationSalaryRules: async () => ok(locationDocument(rules)),
    saveLocationSalaryRules: async draft => { assert.equal(draft.revision, 4); assert.deepEqual(draft.rules, [rules[1]]); assert.ok(h.questions.find(q => q.kind === 'review' && q.rows.some(row => row.label === 'Replace earlier location rules'))); return ok({ ...draft, revision: 5 }) },
  } })
  await h.run('components'); assert.equal(h.calls.filter(row => row.name === 'saveLocationSalaryRules').length, 1)
})

test('a failed location read cannot claim that generic component setup is complete', async () => {
  const h = componentJourney({ services: { getLocationSalaryRules: async () => ({ ok: false, data: null, error: 'Location read failed' }) } })
  assert.equal((await h.run('components')).pending, true)
  assert.equal(h.calls.filter(row => row.name === 'updateClientSalaryTemplate').length, 0)
})

test('EPF No reviews exclusion of the saved PF components and administration line, without deleting shared masters', async () => {
  const components = [...setup.salaryComponents, component(3, 'EPF_ER', { category: 'Benefit', statutoryType: 'PF Employer' }), component(4, 'EPF_ADMIN', { category: 'Benefit' })]
  const h = componentJourney({ components, lines: [...template.lines, { componentId: '3', value: '100' }, { componentId: '4', value: '10' }], services: {
    updateClientSalaryTemplate: async (_client, draft) => { assert.deepEqual(draft.lines.map(line => line.componentId), ['1', '2']); const review = h.questions.find(q => q.kind === 'review' && q.rows.some(row => row.label === 'Excluded from this client template')); assert.deepEqual(review.rows.find(row => row.label === 'Excluded from this client template').value, ['EPF_ER', 'EPF_ADMIN']); return ok(draft) },
  } })
  await h.run('components'); assert.equal(h.calls.some(row => row.name === 'saveSalaryComponent'), false)
})

test('EPF No → review Edit → Yes employee-only restores the selected saved deduction and keeps unrelated line settings', async () => {
  const pf = component(3, 'EPF_EE', { name: 'Employee EPF', category: 'Deduction', componentRole: 'Statutory Deduction', statutoryType: 'PF Employee', proRata: false })
  const er = component(4, 'EPF_ER', { category: 'Benefit', componentRole: 'Employer Contribution', statutoryType: 'PF Employer' })
  const admin = component(5, 'EPF_ADMIN', { category: 'Benefit', componentRole: 'Employer Benefit' })
  const pfLine = { componentId: '3', calculationType: 'Formula', formula: 'ROUND(BASIC * 12%, 0)', value: '', proRataOverride: 'false', roundingMode: 'WholeRupee', sourceMode: 'EmployeeTemplate', locationScope: 'OncePerMonth' }
  const hraLine = { componentId: '2', calculationType: 'Formula', formula: 'BASIC * 20%', value: '', proRataOverride: 'true', roundingMode: 'PreserveExisting' }
  const lines = [structuredClone(template.lines[0]), pfLine, { componentId: '4', calculationType: 'Formula', formula: 'BASIC * 12%', value: '' }, { componentId: '5', calculationType: 'Formula', formula: '100', value: '' }, hraLine]
  let epfQuestions = 0, reviews = 0, saved = 0
  const reviewed = []
  const h = componentJourney({ components: [...setup.salaryComponents, pf, er, admin], lines, answers: q => {
    if (q.title === 'Does this client need EPF?') return ++epfQuestions === 1 ? 'no' : 'yes'
    if (q.title === 'Which EPF components are needed?') return 'employee'
    if (/^How should .* be calculated for this client\?$/.test(q.title)) return 'existing'
    if (q.title === 'Review the chosen salary components and calculation rules') {
      reviewed.push(structuredClone(q.rows))
      return ++reviews === 1 ? 'edit' : 'confirm'
    }
    return undefined
  }, services: {
    updateClientSalaryTemplate: async (_client, draft, expected) => {
      saved++
      assert.deepEqual(expected.lines, lines, 'rejected review must not mutate the optimistic saved snapshot')
      assert.deepEqual(draft.lines.map(line => line.componentId), ['1', '3', '2'])
      assert.deepEqual(draft.lines.find(line => line.componentId === '3'), pfLine)
      assert.deepEqual(draft.lines.find(line => line.componentId === '2'), hraLine)
      return ok(draft)
    },
  } })
  assert.match((await h.run('components')).message, /component choices saved/)
  assert.equal(epfQuestions, 2); assert.equal(reviews, 2); assert.equal(saved, 1)
  assert.ok(reviewed[0].find(row => row.label === 'Excluded from this client template').value.includes('Employee EPF'))
  assert.deepEqual(reviewed[1].find(row => row.label === 'Excluded from this client template').value, ['EPF_ER', 'EPF_ADMIN'])
  assert.equal(h.calls.some(row => row.name === 'saveSalaryComponent' || row.name === 'saveLocationSalaryRules'), false)
})

test('real journal replays EPF No → Edit → Yes employee-only and resumes the corrected second review without restoring the stale exclusion', async () => {
  const pf = component(3, 'EPF_EE', { name: 'Employee EPF', category: 'Deduction', componentRole: 'Statutory Deduction', statutoryType: 'PF Employee', proRata: false })
  const er = component(4, 'EPF_ER', { category: 'Benefit', componentRole: 'Employer Contribution', statutoryType: 'PF Employer' })
  const pfLine = { componentId: '3', calculationType: 'Formula', formula: 'ROUND(BASIC * 12%, 0)', value: '', roundingMode: 'WholeRupee', proRataOverride: 'false' }
  const hraLine = { componentId: '2', calculationType: 'Formula', formula: 'BASIC * 20%', value: '', proRataOverride: 'true' }
  const lines = [structuredClone(template.lines[0]), pfLine, { componentId: '4', calculationType: 'Formula', formula: 'BASIC * 12%', value: '' }, hraLine]
  let epfQuestions = 0, reviewAnswers = 0, saves = 0
  const h = componentJourney({ components: [...setup.salaryComponents, pf, er], lines, answers: q => {
    if (q.title === 'Does this client need EPF?') return ++epfQuestions === 1 ? 'no' : 'yes'
    if (q.title === 'Which EPF components are needed?') return 'employee'
    if (/^How should .* be calculated for this client\?$/.test(q.title)) return 'existing'
    if (q.title === 'Review the chosen salary components and calculation rules') return ++reviewAnswers === 1 ? 'edit' : 'confirm'
    return undefined
  }, services: {
    updateClientSalaryTemplate: async (_client, draft, expected) => {
      saves++; assert.deepEqual(expected.lines, lines)
      assert.deepEqual(draft.lines.map(line => line.componentId), ['1', '3', '2'])
      assert.deepEqual(draft.lines.find(line => line.componentId === '3'), pfLine)
      assert.deepEqual(draft.lines.find(line => line.componentId === '2'), hraLine)
      return ok(draft)
    },
  } })
  const { createInlineResumeController } = h.load(resolve(root, 'components/agentic/inlineResumeController.ts'))
  const storageValues = new Map(), storage = { getItem: key => storageValues.get(key) ?? null, setItem: (key, value) => storageValues.set(key, value) }
  const identity = { scope: 'synthetic-epf-review-user', clientId: 42, conversationId: 'epf-edit', task: 'components', sessionId: 'epf-edit-session' }
  const askLive = h.ctx.ask, paused = new Error('Synthetic pause at corrected EPF review')
  let controller = createInlineResumeController(storage, identity), firstRun = true, reviewQuestions = 0, correctedRows
  h.ctx.operation = (label, run, options) => controller.operation(label, run, options)
  h.ctx.ask = async question => {
    const prepared = controller.prepare(question)
    if (prepared.replay) return prepared.value
    if (question.title === 'Review the chosen salary components and calculation rules' && firstRun && ++reviewQuestions === 2) {
      correctedRows = structuredClone(question.rows); controller.pause(); throw paused
    }
    const value = await askLive(question)
    controller.answer(prepared.key, prepared.ordinal, prepared.question, value)
    return value
  }
  await assert.rejects(h.run('components'), error => error === paused)
  assert.equal(saves, 0, 'neither the rejected first review nor pending corrected review may write')
  assert.deepEqual(correctedRows.find(row => row.label === 'Excluded from this client template').value, ['EPF_ER'])
  assert.ok(correctedRows.find(row => row.label === 'Components').value.some(row => row.Component === 'Employee EPF · EPF_EE' && row.Calculation === pfLine.formula))
  firstRun = false; controller = createInlineResumeController(storage, identity)
  assert.match((await h.run('components')).message, /component choices saved/)
  assert.equal(epfQuestions, 2, 'both EPF choices were replayed, not silently replaced')
  assert.equal(reviewAnswers, 2); assert.equal(saves, 1)
  assert.equal(h.calls.filter(row => row.name === 'get').length, 1, 'the original master/template snapshot remains stable through resume')
  assert.equal(h.calls.some(row => row.name === 'saveSalaryComponent' || row.name === 'saveLocationSalaryRules'), false)
})
