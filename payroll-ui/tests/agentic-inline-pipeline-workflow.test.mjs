import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const load = (file, dependencies = {}) => {
  const exports = {}
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  new Function('exports', 'require', compiled)(exports, name => dependencies[name] || {})
  return exports
}
const inline = load('components/agentic/inlineWorkflow.ts')
const native = load('utils/recruitmentPipelineValidation.ts')
const ownership = load('utils/recruitmentPipelineOwnership.ts')
const { normalizeRecruitmentOrchestrationLookups } = load('services/recruitmentOrchestrationService.ts')
const clone = value => structuredClone(value)
const definition = { id: 22, clientId: 55, clientName: 'Test client', pipelineCode: 'TEST', pipelineName: 'Test process', description: 'Existing configuration', isActive: true, currentPublishedVersionId: 88 }
const stage = (id, terminal = false) => ({ id, pipelineVersionId: 88, stageCode: terminal ? 'COMPLETED' : 'INTAKE', stageName: terminal ? 'Completed' : 'Intake', stageType: terminal ? 'Completed' : 'Screening', cardScope: 'Application', stageNumber: terminal ? 2 : 1, displayOrder: terminal ? 2 : 1, slaDurationMinutes: 2880, slaWarningMinutes: 240, targetOffsetMinutes: null, stakeholderCode: '', allowPause: true, pauseBehavior: 'ShiftStageAndOverall', approvalWorkflowId: null, requiresApproval: false, calendarEnabled: false, allowSkip: false, isInitial: !terminal, isTerminal: terminal, isActive: true, actions: [], atsConfiguration: null, externalFormConfiguration: null, attachmentRequirements: [], processDocumentRequirements: [], offerConfiguration: null, interviewConfiguration: null, defaultPanelMembers: [] })
const version = () => ({ id: 88, pipelineDefinitionId: 22, versionNumber: 2, status: 'Published', configurationHash: 'concurrency-2', scopeType: 'Application', slaMode: 'StageEntry', overallSlaMinutes: 28800, allRejectedRollback: { enabled: false, targetStageCode: '' }, stages: [stage(101), stage(102, true)], transitions: [{ id: 300, pipelineVersionId: 88, fromStageId: 101, toStageId: 102, fromStageCode: 'INTAKE', toStageCode: 'COMPLETED', outcomeCode: 'COMPLETE', actionLabel: 'Complete', approvalWorkflowId: null, requiresReason: false, isActive: true, displayOrder: 1, rules: [] }] })
const lookups = { workflows: [], forms: [], atsProfiles: [], attachmentFieldConfigurations: [], interviewCompetencies: [{ id: 71, competencyName: 'Technical', isActive: true }], templates: [{ id: 65, templateName: 'Interview mail', templateCode: 'MAIL', templateType: 'Notification', isActive: true }] }

function harness({ definitions = [], current = version(), answer, save, copyProcess, routes = {}, context = {}, permissions = ['settings.manage'], operation } = {}) {
  const questions = [], messages = [], saves = [], copies = [], reads = []
  let live = true, reviewed = false
  const workflow = load('components/agentic/workflows/recruitmentPipelineWorkflow.ts', {
    '../inlineWorkflow': inline,
    '../../../utils/recruitmentPipelineValidation': native,
    '../../../utils/recruitmentPipelineOwnership': ownership,
    '../../../services/apiClient': { getJsonResult: async path => {
      reads.push(path)
      if (path in routes) return typeof routes[path] === 'function' ? routes[path]() : { ok: true, data: clone(routes[path]) }
      if (path === '/api/recruitment-orchestration/pipelines?clientId=55') return { ok: true, data: clone(definitions) }
      if (path === '/api/recruitment-orchestration/pipelines') return { ok: true, data: clone(definitions) }
      if (path === '/api/recruitment-orchestration/pipelines/22') return { ok: true, data: { definition: clone(definition), versions: [clone(current)] } }
      if (path === '/api/recruitment-orchestration/pipeline-versions/88') return { ok: true, data: clone(current) }
      if (path === '/api/recruitment-orchestration/lookups?clientId=55') return { ok: true, data: clone(lookups) }
      if (path === '/api/security/users') return { ok: true, data: [{ id: 8, clientId: 55, isActive: true, displayName: 'Panel user', email: 'panel@example.test' }, { id: 9, clientId: 99, isActive: true, displayName: 'Foreign user', email: 'other@example.test' }] }
      if (path === '/api/security/roles') return { ok: true, data: [{ code: 'HR', name: 'HR' }] }
      throw new Error(`Unexpected read ${path}`)
    } },
    '../../../services/recruitmentOrchestrationService': {
      normalizeRecruitmentOrchestrationLookups,
      saveRecruitmentPipelineConfiguration: async payload => {
        assert.ok(reviewed, 'A full inline review must precede the mutation')
        saves.push(clone(payload))
        if (save) return save(payload, saves.length)
        return { ok: true, data: { definition: { ...clone(payload.definition), id: 22 }, version: { ...clone(payload.configuration), id: 88, pipelineDefinitionId: 22, status: 'Published' } } }
      },
      createSimilarRecruitmentPipeline: async (id, payload) => {
        assert.ok(questions.some(question => question.kind === 'review' && question.title === 'Create this separate process draft?'))
        copies.push({ id, payload: clone(payload) })
        if (copyProcess) return copyProcess(id, payload, copies.length)
        return { ok: true, data: { definition: clone(definition), version: clone(current), warnings: [] } }
      },
    },
  })
  const ctx = {
    clientId: 55, context: { clientId: 55, ...context }, permissions, operation,
    alive: () => live, status: () => {}, say: (text, tone) => messages.push({ text, tone }),
    ask: async question => {
      assert.ok(questions.length < 250, 'Conversation must not loop without a useful editable answer')
      questions.push(clone(question))
      let value = answer?.(question, questions)
      if (value === undefined) value = question.kind === 'review' ? 'confirm' : question.initialValue ?? question.choices?.[0]?.value
      const problem = inline.inlineQuestionProblem(question, value)
      assert.equal(problem, '', `Invalid answer ${JSON.stringify(value)} for ${question.title}`)
      if (question.kind === 'review' && ['Review the full hiring process before applying it', 'Save this pipeline?'].includes(question.title) && value === 'confirm') reviewed = true
      return value
    },
  }
  return { run: options => workflow.runRecruitmentPipelineWorkflow(ctx, options), questions, messages, saves, copies, reads, cancel: () => { live = false } }
}

function newAnswers(question, questions) {
  if (question.title === 'Which name should this hiring stage use?') return '__custom__'
  if (question.title === 'What is the hiring process name?') return 'Research hiring'
  if (question.title === 'Does this process cover hiring demand, candidates, or both?') return 'Application'
  if (question.title === 'What is this stage called?') return questions.filter(row => row.title === question.title).length === 1 ? 'Intake' : 'Completed'
  if (question.title.endsWith('what kind of step is it?')) return question.title.startsWith('Completed:') ? 'Completed' : 'Screening'
}

test('pipeline-only setup keeps the default or opens customization according to the selected option', async () => {
  for (const choice of ['default', 'custom']) {
    const app = harness({ answer: question => {
      if (question.title === 'Keep this pipeline or customize it?') return choice
      if (question.title === 'Which parts of this process would you like to edit?') return ['definition']
      if (question.title === 'What is the hiring process name?') return 'Customized process'
    } })
    await app.run({ pipelineOnly: true, initialDraft: { definition, version: version() } })

    const prompt = app.questions.find(question => question.title === 'Keep this pipeline or customize it?')
    assert.deepEqual(prompt.choices.map(option => option.value), ['default', 'custom'])
    assert.equal(prompt.initialValue, 'default')
    assert.equal(app.questions.some(question => question.title === 'Which parts of this process would you like to edit?'), choice === 'custom')
    assert.equal(app.saves.length, 1)
    assert.equal(app.saves[0].definition.pipelineName, choice === 'custom' ? 'Customized process' : definition.pipelineName)
  }
})

test('custom process asks and reviews all essential settings inline, then uses the existing atomic API', async () => {
  const app = harness({ answer: newAnswers })
  const result = await app.run()
  assert.equal(app.saves.length, 1)
  const { definition, configuration } = app.saves[0]
  assert.equal(definition.pipelineName, 'Research hiring')
  assert.equal(definition.pipelineCode, 'RESEARCH_HIRING')
  assert.equal(configuration.scopeType, 'Application')
  assert.deepEqual(configuration.stages.map(row => [row.stageCode, row.stageType, row.isInitial, row.isTerminal]), [['INTAKE', 'Screening', true, false], ['COMPLETED', 'Completed', false, true]])
  assert.equal(configuration.transitions[0].fromStageCode, 'INTAKE')
  assert.equal(configuration.transitions[0].toStageCode, 'COMPLETED')
  assert.equal(native.validateRecruitmentPipelineConfiguration({ ...definition, id: 0, clientName: '' }, configuration), '')
  assert.deepEqual(result.patch, { pipelineDefinitionId: 22, pipelineVersionId: 88 })
  assert.equal(result.pending, false)
  assert.ok(app.questions.some(row => row.kind === 'review' && row.rows.some(item => item.label === 'Stage 1 · Intake')))
  const source = readFileSync(new URL('../src/components/agentic/workflows/recruitmentPipelineWorkflow.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /navigate\(|window\.location|Drawer|Modal|recruitment\/.*route/)
})

test('advanced interview, access, SLA, docs, actions and recipients become exact native payload fields', async () => {
  const opened = new Set()
  const app = harness({ answer: (q, all) => {
    if (q.title === 'What is this stage called?') return all.filter(row => row.title === q.title).length === 1 ? 'Technical interview' : 'Completed'
    if (q.title.endsWith('what kind of step is it?')) return q.title.startsWith('Technical interview:') ? 'Interview' : 'Completed'
    if (q.title.startsWith('Technical interview: which additional settings')) return ['controls', 'access', 'purpose', 'documents', 'actions']
    if (q.title === 'Technical interview: which team owns this stage?') return 'Shared'
    if (q.title === 'Technical interview: restrict access to assigned roles or users?') return 'yes'
    if (q.title === 'Technical interview: which roles are allowed?') return ['HR']
    if (q.title === 'Technical interview: which users are allowed?') { assert.ok(!q.choices.some(row => row.value === 9)); return [8] }
    if (q.title.startsWith('What would you like to change in') && /scoring competencies|default panel|process documents|Technical interview actions|notification recipients/.test(q.title)) {
      if (!opened.has(q.title)) { opened.add(q.title); return 'add' }
      return 'done'
    }
    if (q.title === 'Which interview score component should be used?') return 71
    if (q.title === 'What weight (%) should this component carry?') return 100
    if (q.title === 'Which user is on the default panel?' || q.title === 'Which user should receive the notification?') return 8
    if (q.title === 'Which process document is required?') return 'MOM'
    if (q.title === 'When should this action run?') return 'OnInterviewScheduled'
    if (q.title === 'Which notification template should be used?') return 65
    if (q.title === 'Who should receive this stage notification?') return 'SpecificUser'
    return newAnswers(q, all)
  } })
  await app.run()
  const first = app.saves[0].configuration.stages[0]
  assert.equal(first.calendarEnabled, true, 'Native Interview stage defaults are shared')
  assert.deepEqual(first.accessPolicy, { ownerType: 'Shared', departmentLabel: '', restricted: true, allowedRoleCodes: ['HR'], allowedUserIds: [8] })
  assert.equal(first.interviewConfiguration.competencies[0].weightPercent, 100)
  assert.equal(first.defaultPanelMembers[0].panelUserId, 8)
  assert.equal(first.processDocumentRequirements[0].documentType, 'MOM')
  assert.equal(first.actions[0].triggerEvent, 'OnInterviewScheduled')
  assert.equal(first.actions[0].templateId, 65)
  assert.equal(first.actions[0].recipients[0].userId, 8)
  assert.ok(!app.questions.some(row => row.title.includes('Technical interview candidate documents')))
})

test('editing a saved process preserves untouched nested values and the concurrency hash; failed save requires explicit retry', async () => {
  const current = version()
  current.stages[0].processDocumentRequirements = [{ id: 909, pipelineStageId: 101, documentType: 'MOM', templateId: null, isRequired: true, requiresSignature: true, displayOrder: 1 }]
  const app = harness({ definitions: [definition], current, context: { pipelineDefinitionId: 22, pipelineVersionId: 88 }, answer: q => {
    if (q.title === 'Which parts of this process would you like to edit?') return ['definition']
    if (q.title === 'What is the hiring process name?') return 'Revised research process'
    if (q.title === 'How would you like to continue with these answers?') return 'retry'
  }, save: (payload, count) => count === 1 ? { ok: false, error: 'Temporary outage' } : { ok: true, data: { definition: { ...payload.definition }, version: { ...payload.configuration, status: 'Draft' } } } })
  const result = await app.run()
  assert.equal(app.saves.length, 2)
  assert.deepEqual(app.saves[0], app.saves[1], 'Retry carries the identical reviewed draft')
  assert.equal(app.saves[0].expectedConfigurationHash, 'concurrency-2')
  assert.deepEqual(app.saves[0].configuration.stages[0].processDocumentRequirements, current.stages[0].processDocumentRequirements)
  assert.equal(app.questions.filter(row => row.title === 'What is the hiring process name?').length, 1)
  assert.equal(result.pending, true)
  assert.match(result.message, /Draft/)
})

test('copy is reviewed inline and retains its chosen source, name and code through a thrown request failure', async () => {
  const app = harness({ definitions: [definition], answer: q => {
    if (q.title.startsWith('Would you like to create')) return 'copy'
    if (q.title === 'What should the copied process be called?') return 'Custom copied process'
    if (q.title === 'What code should identify this copied process?') return 'CUSTOM_COPY'
    if (q.title === 'Which parts of this process would you like to edit?') return []
    if (q.title === 'Retry the copy with the same reviewed details?') return 'retry'
  }, copyProcess: (id, payload, count) => {
    if (count === 1) throw new Error('Disconnected')
    return { ok: true, data: { definition: { ...definition, pipelineName: payload.pipelineName, pipelineCode: payload.pipelineCode }, version: version(), warnings: [] } }
  } })
  const result = await app.run()
  assert.equal(app.copies.length, 2)
  assert.deepEqual(app.copies[0], app.copies[1])
  assert.equal(app.copies[1].payload.pipelineName, 'Custom copied process')
  assert.equal(app.copies[1].payload.pipelineCode, 'CUSTOM_COPY')
  assert.equal(app.saves.length, 1)
  assert.equal(result.patch.pipelineVersionId, 88)
})

test('native validation blocks the save, chat keeps its answers, and cancellation never emits a success', async () => {
  const app = harness({ answer: (q, all) => {
    if (q.title === 'Which stages finish the process?') return [q.choices[0].value]
    if (q.title === 'Connect the stages in their displayed sequence?') return 'no'
    if (q.title === 'Which parts of this process would you like to edit?') throw new inline.InlineWorkflowCancelled()
    return newAnswers(q, all)
  } })
  await assert.rejects(app.run(), inline.InlineWorkflowCancelled)
  assert.equal(app.saves.length, 0)
  assert.ok(app.messages.some(row => /outgoing transition/.test(row.text)))
  assert.equal(app.copies.length, 0)
})

test('client/permission mismatches fail before any read or write, and failed reads do not become missing configuration', async () => {
  const forbidden = harness({ permissions: [] })
  await assert.rejects(forbidden.run(), /configuration access/)
  assert.equal(forbidden.reads.length, 0)
  const wrongClient = harness({ context: { clientId: 99 } })
  await assert.rejects(wrongClient.run(), /Select the client/)
  assert.equal(wrongClient.reads.length, 0)
  const app = harness({ routes: { '/api/recruitment-orchestration/pipelines?clientId=55': () => ({ ok: false, error: 'Connection unavailable', data: null }) }, answer: () => 'cancel' })
  await assert.rejects(app.run(), inline.InlineWorkflowCancelled)
  assert.equal(app.questions.length, 1)
  assert.equal(app.questions[0].title, 'Shall we retry this configuration check?')
  assert.equal(app.saves.length, 0)
})

test('suggested stage names prefill references and keep stage type as a choice', async () => {
  let names = 0
  const app = harness({ answer: (q, all) => {
    if (q.title === 'Which name should this hiring stage use?') {
      assert.equal(q.kind, 'choice')
      assert.ok(q.choices.some(row => row.value === 'Application Screening'))
      assert.ok(q.choices.some(row => row.value === 'Hired'))
      assert.ok(q.choices.some(row => row.label === 'Other / use my own name'))
      return ++names === 1 ? 'Application Screening' : 'Hired'
    }
    if (q.title.endsWith('what kind of step is it?')) {
      assert.equal(q.kind, 'choice')
      assert.equal(q.initialValue, q.title.startsWith('Hired:') ? 'Completed' : 'Screening')
      return q.initialValue
    }
    return newAnswers(q, all)
  } })
  await app.run()
  const stages = app.saves[0].configuration.stages
  assert.deepEqual(stages.map(row => [row.stageName, row.stageCode, row.stageType]), [['Application Screening', 'APPLICATION_SCREENING', 'Screening'], ['Hired', 'HIRED', 'Completed']])
  assert.ok(!app.questions.some(q => q.title === 'What is this stage called?' || q.title.startsWith('What short reference')))
})

test('Other keeps an editable stage name and suggested reference; invalid punctuation cannot become an empty saved reference', async () => {
  let references = 0
  const app = harness({ answer: (q, all) => {
    if (q.title === 'Intake: keep the suggested stage reference?') {
      assert.equal(q.initialValue, 'suggested')
      assert.equal(q.choices[0].label, 'Use INTAKE')
      return 'custom'
    }
    if (q.title === 'What short reference should identify Intake?') {
      assert.equal(q.initialValue, 'INTAKE')
      return ++references === 1 ? '%%%' : 'MY_SCREENING_STEP'
    }
    return newAnswers(q, all)
  } })
  await app.run()
  assert.equal(references, 2)
  assert.equal(app.saves[0].configuration.stages[0].stageName, 'Intake')
  assert.equal(app.saves[0].configuration.stages[0].stageCode, 'MY_SCREENING_STEP')
  assert.equal(app.saves[0].configuration.transitions[0].fromStageCode, 'MY_SCREENING_STEP')
  assert.ok(app.messages.some(row => /at least one letter or number/.test(row.text)))
})

test('actual stage-count and SLA questions use numeric input constraints and reject missing, negative, fractional or nonnumeric counts', async () => {
  const app = harness({ answer: newAnswers })
  await app.run()
  const count = app.questions.find(q => q.title === 'How many stages should the process have?')
  const hours = app.questions.find(q => q.title === 'Intake: complete within how many hours?')
  const type = app.questions.find(q => q.title === 'Intake: what kind of step is it?')
  assert.equal(count.kind, 'number')
  assert.equal(count.min, 2)
  assert.equal(count.precision, 0)
  assert.deepEqual(count.suggestions, [2, 3, 5, 10])
  for (const invalid of ['', -1, 1, 2.5, 'two', Number.NaN]) assert.notEqual(inline.inlineQuestionProblem(count, invalid), '', `${String(invalid)} must not advance the stage count question`)
  assert.equal(hours.kind, 'number')
  assert.equal(hours.min, 0)
  assert.ok(hours.suggestions.includes(24))
  assert.notEqual(inline.inlineQuestionProblem(hours, -1), '')
  assert.equal(inline.inlineQuestionProblem(hours, 0), '')
  assert.notEqual(inline.inlineQuestionProblem(type, 'InventedStageType'), '')
})

test('pipeline copy/save use mutation checkpoints and a cancelled checkpoint cannot become a retry or second write', async () => {
  const checkpoints = []
  const app = harness({ definitions: [definition], answer: q => q.title.startsWith('Would you like to create') ? 'copy' : q.title === 'Which parts of this process would you like to edit?' ? [] : undefined,
    operation: async (label, run, options) => { checkpoints.push({ label, options }); return run() } })
  await app.run()
  assert.equal(app.copies.length, 1)
  assert.equal(app.saves.length, 1)
  assert.ok(checkpoints.some(row => row.label.startsWith('Copy hiring process 22 to client 55:')))
  assert.ok(checkpoints.some(row => row.label === 'Save hiring process 22'))
  assert.ok(checkpoints.every(row => row.options.readOnly === false))
  const cancelled = harness({ answer: newAnswers, operation: async () => { throw new inline.InlineWorkflowCancelled() } })
  await assert.rejects(cancelled.run(), inline.InlineWorkflowCancelled)
  assert.equal(cancelled.saves.length, 0)
  assert.ok(!cancelled.questions.some(q => q.title === 'How would you like to continue with these answers?'))
})
