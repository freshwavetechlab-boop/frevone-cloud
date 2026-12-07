import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { File } from 'node:buffer'
import ts from 'typescript'

function load(file, dependencies = {}) {
  const exports = {}
  const code = ts.transpileModule(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
  new Function('exports', 'require', code)(exports, path => dependencies[path] || {})
  return exports
}
const inline = load('components/agentic/inlineWorkflow.ts')
const nativeRequest = load('components/RecruitmentRequisitionManager.tsx', { '../services/recruitmentOrchestrationService': {
  getRecruitmentPipelines: async clientId => [{ id: 201, clientId, isActive: true, currentPublishedVersionId: 202 }],
  getRecruitmentPipelineVersions: async () => [{ id: 202, status: 'Published', scopeType: 'Position', slaMode: 'CumulativeFromAnchor', overallSlaMinutes: 45 * 1440 }],
} })
const nativeJd = load('components/RecruitmentJobDescriptionManager.tsx', { react: { forwardRef: value => value }, '../utils/jdFieldLength': load('utils/jdFieldLength.ts') })
const requesters = load('utils/recruitmentRequesters.ts')
const requestOptions = load('utils/recruitmentRequisitionOptions.ts')
const limits = load('services/requisitionTextLimits.ts')
const apiTime = load('utils/apiDateTime.ts')
const clone = value => structuredClone(value)
const request = { ...nativeRequest.blankRequest(55), id: 41, rfrNumber: 'RFR-41', status: 'Draft', workOrderId: 21, positionTitle: 'Research officer', department: 'Research', jobLocation: 'Delhi', branchId: 11, numberOfOpenings: 2, businessJustification: 'Analyse research evidence', requiredSkills: 'SQL', openPositionId: 51 }
const order = { id: 21, clientId: 55, workOrderNumber: 'WO-21', subject: 'Research hiring', status: 'Active', lines: [] }
const position = { id: 51, clientId: 55, positionCode: 'POS-51', positionTitle: 'Research officer', requisitionId: 41, status: 'Open' }
const parsedDraft = { positionTitle: 'Parsed research officer', department: 'Parsed department', numberOfOpenings: 3, jobLocation: 'Delhi', branchId: 11, businessJustification: 'Check submitted evidence', requiredSkills: 'SQL, Writing', qualification: 'Graduate', sourceParsedJson: '{}' }
const parsed = { draft: parsedDraft, detectedFields: Object.keys(parsedDraft), warnings: [], parseMode: 'AI' }
const hiringCase = { id: 71, clientId: 55, positionId: 51, requisitionId: 41, workOrderId: 21, positionName: 'Research officer', workOrderNumber: 'WO-21', status: 'Active' }
const applications = [{ id: 901, clientId: 55, positionId: 51, candidateId: 701, candidateName: 'Candidate One', applicationCode: 'APP-901' }, { id: 902, clientId: 55, positionId: 51, candidateId: 702, candidateName: 'Candidate Two', applicationCode: 'APP-902' }, { id: 903, clientId: 99, positionId: 51, candidateId: 703, candidateName: 'Foreign candidate' }]
const batch = { id: 81, clientId: 55, hiringCaseId: 71, batchNumber: 'BATCH-81', status: 'Approved', items: [{ applicationId: 902 }], deliveries: [{ id: 1 }, { id: 2 }] }

function harness({ answer, overrides = {}, requests = [request], jdVersions = [], context = {}, permissions = ['settings.manage'], nativeOverrides = {}, operation } = {}) {
  const questions = [], calls = [], helperCalls = [], messages = []
  const capture = (name, response) => async (...args) => { calls.push({ name, args: args.map(value => typeof value === 'function' ? '[progress callback]' : clone(value)) }); return typeof response === 'function' ? response(...args) : clone(response) }
  const ok = data => ({ ok: true, data: clone(data) })
  const service = {
    getRecruitmentWorkOrders: async () => [clone(order)], getRecruitmentWorkOrder: async () => clone(order),
    saveRecruitmentWorkOrder: capture('saveWO', draft => ok({ ...draft, id: 31 })),
    getRecruitmentRequisitions: async () => clone(requests),
    getRecruitmentRequesters: async () => ok([{ userId: 81, clientId: 55, displayName: 'Requester', email: 'requester@example.test' }, { userId: 82, clientId: 99, displayName: 'Foreign', email: 'foreign@example.test' }]),
    getWorkLocations: async () => [{ id: 11, clientId: 55, name: 'Delhi', isActive: true }, { id: 12, clientId: 99, name: 'Foreign', isActive: true }],
    getEmployees: async () => [], getDropdowns: async () => [], getRecruitmentMasterOptions: async () => [],
    saveDropdown: capture('saveDropdown', ok({ id: 501 })),
    parseRecruitmentRequestDocument: capture('parse', ok(parsed)),
    saveRecruitmentRequisition: capture('saveRFR', draft => ok({ ...draft, id: 41, rfrNumber: 'RFR-41', status: 'Draft', openPositionId: 51 })),
    submitRecruitmentRequisition: capture('submitRFR', ok({ ...request, status: 'Pending Approval' })),
    getEffectiveAttachmentConfigurationsResult: capture('attachmentConfig', ok([{ id: 47, clientId: 55, attributeCode: 'RECRUITMENT_REQUEST_SOURCE', maximumFileSizeBytes: 10 * 1024 * 1024, allowedExtensionsJson: '[".pdf",".docx",".txt"]' }])),
    uploadEntityAttachment: capture('uploadSource', ok({ id: 400 })),
    getRecruitmentJobDescriptions: async () => clone(jdVersions),
    getRecruitmentJobDescription: async id => clone(jdVersions.find(row => row.id === id)),
    saveRecruitmentJobDescription: capture('saveJD', draft => ok({ ...draft, id: 61, clientId: 55, status: 'Draft' })),
    getRecruitmentOrchestrationLookups: async () => ({ workflows: [], forms: [{ id: 1, clientId: 55, currentPublishedVersionId: 66, formName: 'Application' }], attachmentFieldConfigurations: [], attachmentConfigurations: [] }),
    getRecruitmentOpenPositions: async () => [clone(position)], getRecruitmentJobPostings: async () => [],
    saveRecruitmentJobPosting: capture('savePosting', draft => ok({ ...draft, id: 91, status: 'Draft' })),
    publishRecruitmentJobPosting: capture('publishPosting', ok({ id: 91, publicTitle: 'Published title', status: 'Published' })),
    assignRecruitmentPipeline: capture('assignPipeline', ok({})),
    getRecruitmentHiringCases: async () => [clone(hiringCase)], getRecruitmentHiringCase: async () => clone(hiringCase),
    getApplications: async () => clone(applications),
    getRecruitmentProfileBatches: async () => [clone(batch)],
    createRecruitmentProfileBatch: capture('createBatch', ok({ ...batch, status: 'Draft' })),
    approveRecruitmentProfileBatch: capture('approveBatch', ok(batch)), forwardRecruitmentProfileBatch: capture('forwardBatch', ok({ ...batch, status: 'Forwarded' })),
    getJsonResult: async path => path.includes('field-limits') ? ok([]) : path.includes('budget-approvers') ? ok([{ id: 81, displayName: 'Budget approver', email: 'approver@example.test' }]) : ok([]),
    ...overrides,
  }
  const jdHelpers = Object.fromEntries(Object.entries(nativeJd).map(([key, value]) => [key, typeof value !== 'function' || key === 'default' ? value : (...args) => { helperCalls.push({ name: key, args: clone(args) }); return value(...args) }]))
  const module = load('components/agentic/workflows/recruitmentPlanningWorkflow.ts', {
    '../../RecruitmentRequisitionManager': nativeRequest,
    '../../RecruitmentJobDescriptionManager': { ...jdHelpers, ...nativeOverrides },
    '../inlineWorkflow': inline,
    '../../../utils/recruitmentRequesters': requesters,
    '../../../utils/recruitmentRequisitionOptions': requestOptions,
    '../../../services/requisitionTextLimits': limits,
    '../../../utils/requisitionAccess': { canEditHiringRequest: () => true },
    '../../../utils/apiDateTime': apiTime,
    '../../../utils/jdFieldLength': load('utils/jdFieldLength.ts'),
    ...Object.fromEntries(['recruitmentCaseService', 'recruitmentService', 'recruitmentOrchestrationService', 'attachmentService', 'settingsService', 'payrollService', 'recruitmentTalentService', 'recruitmentApplicationDecisionService', 'apiClient'].map(name => [`../../../services/${name}`, service])),
  })
  const ctx = { clientId: 55, context: { clientId: 55, ...context }, permissions, operation, user: { id: 81, permissions }, alive: () => true, status: () => {}, say: (text, tone) => messages.push({ text, tone }), ask: async q => {
    assert.ok(questions.length < 180, 'The chat must not loop without progress')
    questions.push(clone(q))
    let value = answer?.(q, questions)
    if (value === undefined) value = q.kind === 'review' ? 'confirm' : q.initialValue ?? (q.kind === 'multi' ? [] : q.choices?.[0]?.value ?? (q.required === false ? q.kind === 'number' ? null : '' : undefined))
    assert.equal(inline.inlineQuestionProblem(q, value), '', `Invalid ${JSON.stringify(value)} for ${q.title}`)
    return value
  } }
  return { run: task => module.runRecruitmentPlanningWorkflow(task, ctx), service, questions, calls, helperCalls, messages }
}

test('work order records and role lines are collected in chat, reviewed, and saved through the existing API', async () => {
  const app = harness({ answer: q => {
    const values = { 'What is the client work-order/reference number?': 'CLIENT-2026-01', 'What is this hiring instruction about?': 'Recruit research staff', 'Would you like to add role lines to this work order now?': 'yes', 'What is the role name for this line?': 'Research officer', 'How many openings are on this role line?': 3, 'Which location is this role line for?': 'Delhi', 'Which department or division is this line for?': 'Research', 'Is there a pay-band/level code?': 'L7' }
    return values[q.title]
  } })
  const result = await app.run('work-order')
  const save = app.calls.find(row => row.name === 'saveWO')
  assert.equal(save.args[0].workOrderNumber, 'CLIENT-2026-01')
  assert.deepEqual(save.args[0].lines.map(({ id, lineNumber, positionName, numberOfPositions, location, division, payBandLevelCode }) => ({ id, lineNumber, positionName, numberOfPositions, location, division, payBandLevelCode })), [{ id: 0, lineNumber: 1, positionName: 'Research officer', numberOfPositions: 3, location: 'Delhi', division: 'Research', payBandLevelCode: 'L7' }])
  assert.ok(app.questions.some(q => q.kind === 'review' && /work order/.test(q.title)))
  assert.ok(app.questions.some(q => q.title === 'Review every role line in this work order.' && q.rows[0].value.numberOfPositions === 3))
  assert.equal(result.patch.workOrderId, 31)
  const source = readFileSync(new URL('../src/components/agentic/workflows/recruitmentPlanningWorkflow.ts', import.meta.url), 'utf8')
  // Check executable code: Promise<RecruitmentRequisition> is a type, not a rendered component.
  const executable = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  assert.doesNotMatch(executable, /navigate\(|window\.location|<Recruitment|createElement\(|Drawer|Modal/)
})

test('an ineligible application remains selectable for its configured Reject decision inside the same chat', async () => {
  const row = { ...applications[0], applicationType: 'Application', currentStage: 'ATS', eligibilityStatus: 'Ineligible' }
  const app = harness({ overrides: {
    getJsonResult: async path => ({ ok: true, data: path.includes('/applications?') ? [row, { ...row, id: 999, clientId: 77 }] : [] }),
    getApplicationDecisionOptions: async selected => { assert.equal(selected.id, row.id); return { ok: true, data: [{ value: 'transition:71', transitionId: 71, label: 'Reject', requiresReason: true }] } },
    recordApplicationDecision: async (...args) => { assert.deepEqual(args, [row.id, { value: 'transition:71', transitionId: 71, label: 'Reject', requiresReason: true }, 'Mandatory evidence reviewed']); return { ok: true, data: { status: 'Applied', message: 'Rejected with recorded reason' } } },
  }, answer: q => q.kind === 'text' ? 'Mandatory evidence reviewed' : undefined })
  const result = await app.run('candidate-journey')
  assert.match(result.message, /Rejected with recorded reason/)
  const picker = app.questions.find(q => q.title.startsWith('Which candidate’s next stage'))
  assert.equal(picker.choices.length, 1); assert.match(picker.choices[0].label, /Ineligible/)
})

test('RFR uses native parser prefill, exact authorized requester and work order, reviewed edits, attachment then submit IDs', async () => {
  const source = new File(['synthetic request'], 'research-request.pdf', { type: 'application/pdf' })
  let edited = false
  const app = harness({ requests: [], context: { workOrderId: 21 }, answer: q => {
    if (q.kind === 'file') return source
    if (q.title === 'Who is requesting this hiring?') { assert.deepEqual(q.choices.map(row => row.value), [81]); return 81 }
    if (q.title === 'Review the prefilled hiring request before saving.' && !edited) { edited = true; return 'edit' }
    if (q.title === 'Which answer would you like to change?') return 'salaryMax'
    if (q.title === 'What is the maximum annual salary?') return 900000
    if (q.title === 'Keep this as a draft or submit it now?') return 'submit'
  } })
  const result = await app.run('hiring-request')
  assert.equal(app.calls.find(row => row.name === 'parse').args[1], 55)
  const save = app.calls.find(row => row.name === 'saveRFR')
  assert.equal(save.args[0].positionTitle, 'Parsed research officer')
  assert.equal(save.args[0].salaryMax, 900000)
  assert.equal(save.args[0].requesterUserId, 81)
  assert.equal(save.args[0].workOrderId, 21)
  const upload = app.calls.find(row => row.name === 'uploadSource')
  assert.deepEqual(upload.args.slice(0, 3), [47, 'RECRUITMENT_REQUISITION', 41])
  assert.deepEqual(app.calls.find(row => row.name === 'submitRFR').args, [41])
  assert.ok(app.calls.findIndex(row => row.name === 'saveRFR') < app.calls.findIndex(row => row.name === 'uploadSource'))
  assert.ok(app.calls.findIndex(row => row.name === 'uploadSource') < app.calls.findIndex(row => row.name === 'submitRFR'))
  assert.equal(result.patch.requisitionId, 41)
  assert.equal(result.pending, true)
  assert.match(result.message, /Pending Approval/)
})

test('all parsed RFR answers remain reviewable/editable before requester failure, then retry suggests the actual eligible signed-in user', async () => {
  const source = new File(['synthetic request'], 'review-request.txt', { type: 'text/plain' })
  const data = { ...parsedDraft, businessUnit: 'Projects', costCenter: 'CC-1', employmentType: 'Contract', hiringPriority: 'High', project: 'Research', preferredSkills: 'Writing', certifications: 'None required', languages: 'English', salaryMin: 100000, salaryMax: 200000, currency: 'INR', benefits: 'As approved', reasonForHiring: 'New demand', externalPositionCode: 'CLIENT-ROLE', sourceType: 'Job Description', sourceReference: 'REF-1', sourceAuthority: 'Client department', sourceNotes: 'Source retained', sourceDocumentName: source.name }
  let lookups = 0, corrected = false, reviewedFailure = false
  const app = harness({ requests: [], overrides: {
    parseRecruitmentRequestDocument: async () => ({ ok: true, data: { ...parsed, draft: data, detectedFields: Object.keys(data) } }),
    getRecruitmentRequesters: async () => ++lookups === 1 ? ({ ok: false, data: [], error: 'Temporary requester lookup failure.' }) : ({ ok: true, data: [{ userId: 80, clientId: 55, displayName: 'Other requester' }, { userId: 81, clientId: 55, displayName: 'Signed-in requester' }, { userId: 99, clientId: 99, displayName: 'Foreign requester' }] }),
  }, answer: q => {
    if (q.kind === 'file') return source
    if (q.title === 'Review the parsed hiring request before choosing the requester.') {
      assert.equal(q.rows.find(row => row.label.includes('source reference')).value, 'REF-1')
      if (!corrected) return 'edit'
    }
    if (q.title === 'Which answer would you like to change?' && !corrected) return 'department'
    if (q.title === 'Which department needs this role?') return '__frevo_enter_custom_value__'
    if (q.title.startsWith('Enter your own')) { corrected = true; return 'Reviewed department' }
    if (q.title === 'The requester list is unavailable. What would you like to do?') {
      assert.equal(corrected, true, 'parser review must be available before the requester problem')
      assert.ok(q.choices.some(row => row.value === 'review'))
      if (!reviewedFailure) { reviewedFailure = true; return 'review' }
      return 'retry'
    }
    if (q.title === 'Who is requesting this hiring?') { assert.equal(q.initialValue, 81); assert.deepEqual(q.choices.map(row => row.value), [80, 81]); return 81 }
  } })
  await app.run('hiring-request')
  const payload = app.calls.find(row => row.name === 'saveRFR').args[0]
  assert.equal(lookups, 2); assert.equal(payload.department, 'Reviewed department'); assert.equal(payload.requesterUserId, 81)
  for (const [key, value] of Object.entries(data)) if (key !== 'department') assert.equal(payload[key], value, `parsed ${key} must survive requester retry`)
  assert.ok(app.questions.findIndex(q => q.title.startsWith('Review the parsed')) < app.questions.findIndex(q => q.title.startsWith('The requester list')))
})

test('RFR editable dropdowns reuse native scoped choices, permit optional None and explicitly add allowed custom master values', async () => {
  const edits = ['employmentType', 'workMode', 'sourceType', 'department'], drops = [{ id: 1, clientId: 55, type: 'Employment Type', value: 'Consultant', isActive: true }, { id: 2, clientId: 99, type: 'Employment Type', value: 'Foreign option', isActive: true }, { id: 3, clientId: 55, type: 'Department', value: 'Research department', isActive: true }]
  let index = 0
  const app = harness({ requests: [{ ...request, requesterUserId: 81 }], overrides: { getDropdowns: async () => clone(drops) }, answer: q => {
    if (q.title === 'Create a hiring request or update an existing one?') return 41
    if (q.title === 'Review the prefilled hiring request before saving.' && index < edits.length) return 'edit'
    if (q.title === 'Which answer would you like to change?') return edits[index++]
    if (q.title.includes('employment type')) { assert.equal(q.kind, 'choice'); assert.ok(q.choices.some(row => row.value === 'Consultant')); assert.ok(!q.choices.some(row => row.value === 'Foreign option')); return '__frevo_enter_custom_value__' }
    if (q.title === 'Enter your own Employment Type.') return 'Project consultant'
    if (q.title === 'What is the work mode?') { assert.ok(q.choices.some(row => row.value === 'Hybrid')); return 'Hybrid' }
    if (q.title.includes('source type')) { assert.ok(q.choices.some(row => row.value === '')); return '' }
    if (q.title === 'Which department needs this role?') { assert.ok(q.choices.some(row => row.value === 'Research department')); return 'Research department' }
  } })
  await app.run('hiring-request')
  const master = app.calls.find(row => row.name === 'saveDropdown').args[0]
  assert.deepEqual(master, { id: 0, clientId: 55, type: 'Employment Type', value: 'Project consultant', configJson: '', isActive: true })
  const save = app.calls.find(row => row.name === 'saveRFR').args[0]
  assert.equal(save.employmentType, 'Project consultant'); assert.equal(save.workMode, 'Hybrid'); assert.equal(save.sourceType, ''); assert.equal(save.department, 'Research department')
  assert.ok(app.questions.some(q => q.kind === 'review' && q.title === "Add this Employment Type to the selected client's masters?"))
})

test('a requester failure can pause only after full parsed review and never saves a fabricated account', async () => {
  const app = harness({ requests: [], overrides: { getRecruitmentRequesters: async () => ({ ok: true, data: [] }) }, answer: q => q.kind === 'file' ? new File(['request'], 'source.txt') : q.title === 'The requester list is unavailable. What would you like to do?' ? 'pause' : undefined })
  const result = await app.run('hiring-request')
  assert.equal(result.pending, true); assert.ok(app.questions.some(q => q.title === 'Review the parsed hiring request before choosing the requester.'))
  assert.ok(!app.calls.some(row => row.name === 'saveRFR'))
})

test('JD parses with native suggestions/merge/validation, permits an inline correction and retains zero ATS weights', async () => {
  const file = new File(['synthetic JD'], 'research-jd.txt', { type: 'text/plain' })
  let edited = false
  const app = harness({ answer: q => {
    if (q.title === 'Would you like optional ATS suggestions from a document?') return 'yes'
    if (q.kind === 'file') return file
    if (q.title === 'Review every prefilled JD section before saving.' && !edited) { edited = true; return 'edit' }
    if (q.title === 'Which JD section should we correct?') return 'summary'
    if (q.title === 'What is the candidate-facing role summary?') return 'Reviewed summary supplied inside the conversation.'
  } })
  const result = await app.run('jd')
  assert.ok(app.helperCalls.some(row => row.name === 'descriptionSuggestions'))
  assert.ok(app.helperCalls.some(row => row.name === 'mergeDescriptionSuggestions'))
  assert.ok(app.helperCalls.some(row => row.name === 'validateDescription'))
  assert.ok(app.helperCalls.some(row => row.name === 'normalizeDescription'))
  const payload = app.calls.find(row => row.name === 'saveJD').args[0]
  assert.equal(payload.summary, 'Reviewed summary supplied inside the conversation.')
  assert.deepEqual(payload.skills.map(row => row.weightPercent), [0, 0])
  assert.equal(payload.requisitionId, 41)
  assert.equal(result.patch.jobDescriptionId, 61)
  assert.equal(result.pending, true)
  assert.deepEqual(app.calls.find(row => row.name === 'uploadSource').args.slice(0, 3), [47, 'RECRUITMENT_REQUISITION', 41])
})

test('guided ATS setup can save without parsing or requiring narrative JD fields', async () => {
  const app = harness({ requests: [{ ...request, businessJustification: '', reasonForHiring: '' }] })
  const result = await app.run('jd')
  const payload = app.calls.find(row => row.name === 'saveJD').args[0]
  assert.equal(payload.summary, '')
  assert.equal(payload.responsibilities.length, 0)
  assert.ok(payload.skills.some(row => row.isRequired))
  assert.equal(app.calls.some(row => row.name === 'parse'), false)
  assert.equal(app.questions.some(row => row.title === 'What is the candidate-facing role summary?'), false)
  assert.equal(result.patch.jobDescriptionId, 61)
})

test('publication asks configured parser/AI/ATS flags and reviews actual payload before assigning process and publishing saved ID', async () => {
  const app = harness({ jdVersions: [{ id: 61, clientId: 55, title: 'Approved research JD', versionNumber: 1, status: 'Approved' }], context: { pipelineVersionId: 88, positionId: 51 }, answer: q => {
    if (q.title === 'Which published candidate form should this job use?') return 66
    if (q.title === 'What title should candidates see?') return 'Research opening'
    if (q.title === 'Run ATS automatically on applications?') return 'no'
    if (q.title === 'Require email OTP from applicants?') return 'yes'
    if (q.title === 'Publish this job now or keep the saved draft?') return 'publish'
  } })
  const result = await app.run('publish-job')
  const payload = app.calls.find(row => row.name === 'savePosting').args[0]
  assert.equal(payload.positionId, 51)
  assert.equal(payload.jobDescriptionVersionId, 61)
  assert.equal(payload.applicationFormVersionId, 66)
  assert.equal(payload.enableResumeParsing, true)
  assert.equal(payload.enableAiParsing, true)
  assert.equal(payload.autoRunAts, false)
  assert.equal(payload.requireEmailOtp, true)
  const review = app.questions.find(row => row.title === 'Review these job settings before saving.')
  assert.equal(review.rows.find(row => row.label === 'AI parsing').value, true)
  assert.deepEqual(app.calls.find(row => row.name === 'assignPipeline').args[0], { positionId: 51, jobPostingId: 91, pipelineVersionId: 88 })
  assert.deepEqual(app.calls.find(row => row.name === 'publishPosting').args, [91])
  assert.equal(result.patch.jobPostingId, 91)
  assert.match(result.message, /Published/)
})

test('profile batch contains only explicitly chosen current-job applications and resets stale candidate context', async () => {
  const app = harness({ context: { candidateId: 77, applicationId: 999, offerId: 6 }, answer: q => {
    if (q.title === 'What should we do with the client profile batch?') return 'create'
    if (q.title === 'Which candidate applications belong in this batch?') { assert.deepEqual(q.choices.map(row => row.value), [901, 902]); return [902] }
  } })
  const result = await app.run('profile-batches')
  assert.deepEqual(app.calls.find(row => row.name === 'createBatch').args, [71, [902]])
  assert.equal(result.patch.workOrderId, 21)
  assert.equal(result.patch.requisitionId, 41)
  assert.equal(result.patch.positionId, 51)
  assert.equal(result.patch.candidateId, 0)
  assert.equal(result.patch.applicationId, 0)
  assert.equal(result.patch.offerId, 0)
  assert.match(result.message, /BATCH-81: Draft · 1 candidate profiles/)
  assert.equal(app.calls.filter(row => ['approveBatch', 'forwardBatch'].includes(row.name)).length, 0)
})

test('save failures and native cancellation never fabricate completion or proceed to source upload/submission', async () => {
  const answerExisting = q => q.title === 'Create a hiring request or update an existing one?' ? 41 : undefined
  const failed = harness({ overrides: { saveRecruitmentRequisition: async () => ({ ok: false, data: null, error: 'Save failed' }) }, answer: q => q.title === 'The save could not be confirmed. Shall we keep these answers and check the saved records?' ? 'pause' : answerExisting(q) })
  const result = await failed.run('hiring-request')
  assert.equal(result.pending, true)
  assert.equal(failed.calls.some(row => row.name === 'uploadSource' || row.name === 'submitRFR'), false)
  const cancelled = harness({ answer: q => { if (q.kind === 'review') throw new inline.InlineWorkflowCancelled(); return answerExisting(q) } })
  await assert.rejects(cancelled.run('hiring-request'), inline.InlineWorkflowCancelled)
  assert.equal(cancelled.calls.some(row => row.name === 'saveRFR'), false)
})

test('changing a hiring request work order clears a saved role-line number before saving', async () => {
  const app = harness({ requests: [{ ...request, workOrderLineNumber: 4 }], answer: q => {
    if (q.title === 'Create a hiring request or update an existing one?') return 41
    if (q.title === 'Which saved work order is this request against?') return 0
  } })
  await app.run('hiring-request')
  const saved = app.calls.find(row => row.name === 'saveRFR').args[0]
  assert.equal(saved.workOrderId, null)
  assert.equal(saved.workOrderLineNumber, null)
  assert.ok(!app.questions.some(q => q.title === 'Is this request for an existing role line?'))
})

test('an existing published job can be reviewed without overwriting or republishing its saved record', async () => {
  const app = harness({ jdVersions: [{ id: 61, clientId: 55, title: 'Approved JD', versionNumber: 1, status: 'Approved' }], context: { jobPostingId: 91 }, overrides: { getRecruitmentJobPostings: async () => [{ id: 91, positionId: 51, jobDescriptionVersionId: 61, publicTitle: 'Live posting', status: 'Published', enableResumeParsing: true, enableAiParsing: false, autoRunAts: false }] } })
  const result = await app.run('publish-job')
  assert.equal(app.calls.some(row => ['savePosting', 'publishPosting', 'assignPipeline'].includes(row.name)), false)
  assert.equal(result.patch.jobPostingId, 91)
  assert.match(result.message, /reviewed: Published/)
})

test('publication shares global forms, enforces parsing dependencies and retains prior answers during review corrections', async () => {
  let edit = false
  const app = harness({ jdVersions: [{ id: 61, clientId: 55, title: 'Approved JD', versionNumber: 1, status: 'Approved' }], overrides: { getRecruitmentOrchestrationLookups: async () => ({ forms: [{ id: 2, clientId: 0, currentPublishedVersionId: 67, formName: 'Shared form' }, { id: 3, clientId: 99, currentPublishedVersionId: 68, formName: 'Foreign form' }] }) }, answer: q => {
    if (q.title === 'Which published candidate form should this job use?') { assert.deepEqual(q.choices.map(row => row.value), [0, 67]); return 67 }
    if (q.title === 'Parse uploaded candidate resumes?') return 'no'
    if (q.title === 'Is there a maximum application count?') return 17
    if (q.title === 'Review these job settings before saving.' && !edit) { edit = true; return 'edit' }
    if (q.title === 'Which job setting would you like to change?') return 'publicTitle'
    if (q.title === 'What public title should candidates see?') return 'Corrected in chat'
    if (q.title === 'Publish this job now or keep the saved draft?') return 'draft'
  } })
  await app.run('publish-job')
  const payload = app.calls.find(row => row.name === 'savePosting').args[0]
  assert.equal(payload.applicationFormVersionId, 67)
  assert.equal(payload.publicTitle, 'Corrected in chat')
  assert.equal(payload.maximumApplications, 17)
  assert.equal(payload.enableResumeParsing, false)
  assert.equal(payload.enableAiParsing, false)
  assert.equal(payload.autoRunAts, false)
  assert.equal(app.questions.filter(q => q.title === 'Which approved position should we publish?').length, 1)
  assert.ok(!app.questions.some(q => q.title === 'Use the configured AI resume parser?' || q.title === 'Run ATS automatically on applications?'))
})

test('profile approval reports actual server status/count instead of inferring approval from the requested button', async () => {
  const ids = []
  const app = harness({ overrides: { approveRecruitmentProfileBatch: async id => { ids.push(id); return { ok: true, data: { ...batch, status: 'Pending Approval', items: [{ applicationId: 901 }, { applicationId: 902 }] } } } }, answer: q => q.title === 'What should we do with the client profile batch?' ? 'approve' : undefined })
  const result = await app.run('profile-batches')
  assert.deepEqual(ids, [81])
  assert.match(result.message, /BATCH-81: Pending Approval · 2 candidate profiles/)
  assert.equal(result.pending, true)
})

test('final RFR review preserves immutable requester while correcting order/replacement/budget and their dependent values', async () => {
  const changes = ['workOrderId', 'isReplacement', 'budgetAvailable', 'ctcFlexibilityPercent']
  let next = 0, orderCalls = 0, replacementCalls = 0, budgetCalls = 0
  const app = harness({ requests: [{ ...request, requesterUserId: 81, requestedByName: 'Original requester', workOrderLineNumber: 4, isReplacement: true, replacementEmployeeId: 501, budgetAvailable: true, budgetAmount: 100000, budgetApproverUserId: 81 }], overrides: {
    getRecruitmentRequesters: async () => ({ ok: true, data: [{ userId: 81, clientId: 55, displayName: 'First requester' }, { userId: 83, clientId: 55, displayName: 'Correct requester' }] }),
    getEmployees: async () => [{ id: 501, clientId: 55, firstName: 'Employee', lastName: 'One', employeeCode: 'EMP-501' }],
  }, answer: q => {
    if (q.title === 'Create a hiring request or update an existing one?') return 41
    assert.notEqual(q.title, 'Who is requesting this hiring?', 'a saved requester cannot be reassigned by the chat')
    if (q.title === 'Which saved work order is this request against?') return ++orderCalls === 1 ? 21 : 0
    if (q.title === 'Is this replacement hiring?') return ++replacementCalls === 1 ? 'yes' : 'no'
    if (q.title === 'Does this request require budget approval?') return ++budgetCalls === 1 ? 'yes' : 'no'
    if (q.title === 'Review the prefilled hiring request before saving.' && next < changes.length) return 'edit'
    if (q.title === 'Which answer would you like to change?') { assert.ok(!q.choices.some(row => row.value === 'requesterUserId')); assert.ok(q.choices.some(row => row.value === changes[next])); return changes[next++] }
    if (q.title === 'What CTC flexibility percentage is permitted?') { assert.equal(q.max, 999.99); assert.equal(q.precision, 2); return 200.55 }
  } })
  await app.run('hiring-request')
  const payload = app.calls.find(row => row.name === 'saveRFR').args[0]
  assert.equal(payload.requesterUserId, 81)
  assert.equal(payload.workOrderId, null)
  assert.equal(payload.workOrderLineNumber, null)
  assert.equal(payload.isReplacement, false)
  assert.equal(payload.replacementEmployeeId, null)
  assert.equal(payload.budgetAvailable, false)
  assert.equal(payload.budgetAmount, 0)
  assert.equal(payload.budgetApproverUserId, null)
  assert.equal(payload.ctcFlexibilityPercent, 200.55)
})

test('RFR target date reuses the published 45-day cumulative SLA, follows request-date edits and preserves an explicit manual target', async () => {
  const automatic = harness({ requests: [{ ...request, requestDate: '2026-01-01', targetJoiningDate: null }], answer: q => q.title === 'Create a hiring request or update an existing one?' ? 41 : undefined })
  await automatic.run('hiring-request')
  assert.equal(automatic.calls.find(row => row.name === 'saveRFR').args[0].targetJoiningDate, '2026-02-15')
  const edits = ['requestDate', 'targetJoiningDate', 'requestDate']
  let index = 0, requestEdits = 0
  const manual = harness({ requests: [{ ...request, requestDate: '2026-01-01', targetJoiningDate: null }], answer: q => {
    if (q.title === 'Create a hiring request or update an existing one?') return 41
    if (q.title === 'Review the prefilled hiring request before saving.') {
      if (index === 1) assert.equal(q.rows.find(row => row.label === 'Is there a target joining date?').value, '2026-03-18')
      if (index < edits.length) return 'edit'
    }
    if (q.title === 'Which answer would you like to change?') return edits[index++]
    if (q.title === 'What is the hiring request date?') return ++requestEdits === 1 ? '2026-02-01' : '2026-03-01'
    if (q.title === 'Is there a target joining date?') return '2026-05-20'
  } })
  await manual.run('hiring-request')
  const payload = manual.calls.find(row => row.name === 'saveRFR').args[0]
  assert.equal(payload.requestDate, '2026-03-01')
  assert.equal(payload.targetJoiningDate, '2026-05-20')
})

test('parsed work-order details are explicitly reviewed and editable before the nested native save', async () => {
  const workOrderReview = { clientId: 55, workOrderNumber: 'PARSED-WO', receivedAtUtc: '2026-10-01T09:00', status: 'Active', remarks: 'Parsed note' }
  let corrected = false
  const app = harness({ requests: [], overrides: { parseRecruitmentRequestDocument: async () => ({ ok: true, data: { ...parsed, draft: { ...parsedDraft, workOrderReview } } }) }, answer: q => {
    if (q.kind === 'file') return new File(['synthetic source'], 'request.pdf', { type: 'application/pdf' })
    if (q.title === 'Review the imported work order before linking it to this request.' && !corrected) { corrected = true; return 'edit' }
    if (q.title === 'Which answer would you like to change?') return 'remarks'
    if (q.title === 'Imported work-order internal note') return 'Reviewed work-order note'
  } })
  await app.run('hiring-request')
  const payload = app.calls.find(row => row.name === 'saveRFR').args[0]
  assert.ok(app.questions.some(q => q.title === 'Review the imported work order before linking it to this request.'))
  assert.equal(payload.workOrderReview.workOrderNumber, 'PARSED-WO')
  assert.equal(payload.workOrderReview.remarks, 'Reviewed work-order note')
  assert.ok(payload.workOrderReview.receivedAtUtc.endsWith('Z'))
  assert.equal(payload.workOrderId, null)
  assert.equal(payload.workOrderLineNumber, null)
  const linked = harness({ requests: [], context: { workOrderId: 21 }, overrides: { parseRecruitmentRequestDocument: async () => ({ ok: true, data: { ...parsed, draft: { ...parsedDraft, workOrderReview } } }) }, answer: q => q.kind === 'file' ? new File(['source'], 'request.pdf', { type: 'application/pdf' }) : undefined })
  await linked.run('hiring-request')
  assert.equal(linked.calls.find(row => row.name === 'saveRFR').args[0].workOrderReview, undefined)
  assert.ok(!linked.questions.some(q => q.title === 'Review the imported work order before linking it to this request.'))
})

test('source uploads and pipeline assignment pass through record-scoped mutation checkpoints', async () => {
  const checkpoints = [], operation = async (label, run, options) => { checkpoints.push({ label, options }); return run() }
  const source = harness({ requests: [], context: { workOrderId: 21 }, operation, answer: q => q.kind === 'file' ? new File(['source'], 'source-request.pdf', { type: 'application/pdf' }) : undefined })
  await source.run('hiring-request')
  assert.ok(checkpoints.some(row => row.label === 'Attach request source 41: source-request.pdf' && row.options.readOnly === false))
  const posting = harness({ operation, context: { pipelineVersionId: 88 }, jdVersions: [{ id: 61, clientId: 55, title: 'Approved JD', versionNumber: 1, status: 'Approved' }], answer: q => q.title === 'Publish this job now or keep the saved draft?' ? 'draft' : undefined })
  await posting.run('publish-job')
  assert.ok(checkpoints.some(row => row.label === 'Assign hiring process 88 to posting 91' && row.options.readOnly === false))
  assert.equal(posting.calls.filter(row => row.name === 'assignPipeline').length, 1)
})
