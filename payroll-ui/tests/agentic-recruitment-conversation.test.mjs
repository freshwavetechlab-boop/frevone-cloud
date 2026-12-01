import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const evaluate = (file, dependencies = {}) => {
  const exports = {}
  const code = ts.transpileModule(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  new Function('exports', 'require', code)(exports, name => dependencies[name] || {})
  return exports
}
const tasks = evaluate('utils/recruitmentAgentic.ts')
const workflowScope = evaluate('utils/workflowTaskScope.ts')
const model = evaluate('utils/recruitmentAgenticConversation.ts', { './recruitmentAgentic': tasks })
const admin = ['settings.manage'], context = { clientId: 55 }
const recommend = (data, patch = {}, permissions = admin, pipeline = 'ready') => model.recommendRecruitmentConversationTask(55, { ...context, ...patch }, permissions, pipeline, data)
const request = extra => ({ id: 4, clientId: 55, status: 'Draft', ...extra })
const application = extra => ({ id: 9, clientId: 55, candidateId: 13, positionId: 5, applicationType: 'Application', currentStage: 'New', currentStatus: 'New', ...extra })

test('beginning follows actual pipeline/order/request state without selecting a candidate', () => {
  assert.equal(recommend({}, {}, admin, 'missing').nextTask, 'pipeline-setup')
  assert.equal(recommend({}, {}, admin, 'draft').nextTask, 'pipeline-setup')
  assert.equal(recommend({ workOrders: [], requisitions: [], positions: [] }).nextTask, 'work-order')
  assert.equal(recommend({ workOrders: [{ id: 1, clientId: 55, status: 'Active' }], requisitions: [], positions: [] }).nextTask, 'hiring-request')
  assert.equal(recommend({ requisitions: [request({ jobDescriptionStatus: 'Not Started' })] }).nextTask, 'jd')
  assert.equal(recommend({ requisitions: [request({ latestJobDescriptionVersionId: 8, jobDescriptionStatus: 'Draft' })] }).nextTask, 'hiring-review')
})

test('saved workflow states recommend their native approval review rather than inventing approval', () => {
  assert.equal(recommend({ requisitions: [request({ status: 'Pending Approval' })] }).nextTask, 'approvals')
  assert.equal(recommend({ requisitions: [request({ status: 'Approved', latestJobDescriptionVersionId: 8, jobDescriptionStatus: 'Draft' })] }).nextTask, 'jd-approval')
  assert.equal(recommend({ requisitions: [request({ status: 'Approved', latestJobDescriptionVersionId: 8, jobDescriptionStatus: 'Pending Approval' })] }).nextTask, 'approvals')
  assert.equal(recommend({ offers: [{ id: 20, clientId: 55, applicationId: 9, status: 'Accepted', finalApprovalStatus: 'Pending Approval' }] }, { offerId: 20 }).nextTask, 'approvals')
})

test('screening and interviews follow actual readiness and assigned decisions; score alone never fabricates readiness', () => {
  assert.equal(recommend({ applications: [application({ atsScore: 99, eligibilityStatus: 'Unknown' })] }, { applicationId: 9 }).nextTask, 'screening')
  assert.equal(recommend({ applications: [application({ isInterviewReady: true })] }, { applicationId: 9 }).nextTask, 'interview')
  assert.equal(recommend({ interviews: [{ id: 12, clientId: 55, applicationId: 9, status: 'Scheduled', result: '', canRecordDecision: true }] }, { interviewId: 12 }).nextTask, 'interview-decision')
  assert.equal(recommend({ interviews: [{ id: 12, clientId: 55, applicationId: 9, status: 'Scheduled', result: '', isCurrentUserFeedbackPending: true }] }, { interviewId: 12 }).nextTask, 'feedback')
})

test('stale/cross-client saved IDs never fall through to another person and completed onboarding has no automatic next action', () => {
  assert.equal(recommend({ applications: [application({ id: 10 })] }, { applicationId: 9 }).nextTask, undefined)
  assert.match(recommend({ applications: [application({ clientId: 77 })] }, { applicationId: 9 }).nextReason, /no longer visible/)
  assert.equal(recommend({ applications: [application({ joinedEmployeeId: 100 })] }, { applicationId: 9 }).nextTask, undefined)
  const bulk = recommend({ positions: [{ id: 5, clientId: 55, requisitionId: 4, status: 'Open' }], applications: [application(), application({ id: 10 })] })
  assert.equal(bulk.nextTask, 'screening')
  assert.equal(bulk.applicationId, undefined)
  assert.equal(bulk.candidateId, undefined)
})

test('a selected vacancy ignores another role’s offers and draft requests in the same client', () => {
  const result = recommend({
    positions: [{ id: 5, clientId: 55, requisitionId: 4, status: 'Open' }],
    requisitions: [request({ status: 'Approved', latestJobDescriptionVersionId: 8, jobDescriptionStatus: 'Approved' }), request({ id: 99, jobDescriptionStatus: 'Not Started' })],
    postings: [{ id: 15, clientId: 55, positionId: 5, status: 'Published' }], applications: [application({ id: 50, positionId: 99 })],
    offers: [{ id: 20, clientId: 55, applicationId: 50, status: 'Draft' }],
  }, { positionId: 5 })
  assert.equal(result.nextTask, 'resumes')
})

test('mandatory documents and configured final letters remain native gates before conversion', () => {
  const offers = [{ id: 20, clientId: 55, applicationId: 9, status: 'Accepted' }]
  assert.equal(recommend({ offers, checklist: [{ applicationId: 9, mandatory: true, status: 'Pending' }] }, { offerId: 20 }).nextTask, 'documents')
  assert.equal(recommend({ offers: [{ ...offers[0], canRequestFinalOffer: true }], checklist: [] }, { offerId: 20 }).nextTask, 'final-offer')
  assert.equal(recommend({ offers, checklist: [] }, { offerId: 20 }).nextTask, 'onboarding')
  assert.equal(recommend({ offers, checklist: [] }, { offerId: 20 }, ['recruitment.offer.issue']).nextTask, undefined)
})

test('predefined conversation asks at most three contextual choices and unread records are not called empty', () => {
  const unknown = recommend({})
  assert.equal(unknown.nextTask, undefined)
  assert.doesNotMatch(unknown.nextReason, /No active work order/)
  const question = model.recruitmentConversationEntryQuestion({ pipelines: [], pipelineState: 'ready', nextTask: 'screening', nextReason: 'Applications are saved.', warnings: [] })
  assert.deepEqual(question.choices.map(choice => choice.id), ['continue', 'start-fresh', 'resume-existing'])
  assert.ok(question.choices.length <= 3)
})

function serviceHarness(routes, permissions = admin) {
  const calls = []
  const get = async (path, fallback) => {
    calls.push(path)
    if (!(path in routes)) return { ok: false, data: fallback, status: 503, error: 'Unavailable synthetic route' }
    const value = routes[path]
    return value?.ok === false ? { data: fallback, ...value } : { ok: true, data: value, status: 200 }
  }
  const service = evaluate('services/recruitmentAgenticConversation.ts', {
    './apiClient': { getJsonResult: get },
    './recruitmentJoiningService': { getRecruitmentJoiningCandidates: clientId => get(`/api/recruitment/joining-candidates?clientId=${clientId}`, []) },
    '../utils/recruitmentAgenticConversation': model,
    '../utils/recruitmentAgentic': tasks,
    '../utils/workflowTaskScope': workflowScope,
  })
  return { calls, service, load: patch => service.loadRecruitmentConversationSnapshot(55, { ...context, ...patch }, permissions) }
}
const pipelineRoutes = {
  '/api/recruitment-orchestration/pipelines?clientId=55': [{ id: 1, clientId: 55, pipelineName: 'Existing process', isActive: true, currentPublishedVersionId: 7 }],
  '/api/recruitment-orchestration/pipelines/1/versions': [{ id: 7, pipelineDefinitionId: 1, versionNumber: 2, status: 'Published' }],
  '/api/recruitment-orchestration/pipeline-versions/7': { id: 7, pipelineDefinitionId: 1, status: 'Published', scopeType: 'Hybrid', stages: [{ stageName: 'Client demand', cardScope: 'Position', displayOrder: 1 }] },
}

test('read-only loader checks existing candidate work before recommending a planning action', async () => {
  const h = serviceHarness({ ...pipelineRoutes, '/api/recruitment/work-orders?clientId=55': [], '/api/recruitment/requisitions?clientId=55': [], '/api/recruitment/open-positions?clientId=55': [] })
  const snapshot = await h.load()
  assert.equal(snapshot.pipelineState, 'ready')
  assert.equal(snapshot.pipelines[0].versionId, 7)
  assert.deepEqual(snapshot.pipelines[0].stages, [{ name: 'Client demand', scope: 'Position' }])
  assert.equal(snapshot.nextTask, 'work-order')
  assert.ok(h.calls.includes('/api/recruitment/offers'))
  assert.ok(h.calls.every(path => !/import|parse|submit|publish|save/.test(path)))
})

test('network/authorization failure never means missing pipeline or triggers setup creation', async () => {
  const network = serviceHarness({ '/api/recruitment-orchestration/pipelines?clientId=55': { ok: false, status: 503, error: 'Timeout' } })
  const failed = await network.load()
  assert.equal(failed.pipelineState, 'unavailable')
  assert.equal(failed.nextTask, undefined)
  assert.ok(network.calls.includes('/api/recruitment/offers'), 'a setup read failure cannot hide an existing authorized draft')
  const denied = serviceHarness({}, ['recruitment.interview.view'])
  const snapshot = await denied.service.loadRecruitmentPipelineSnapshot(55, ['recruitment.interview.view'])
  assert.equal(snapshot.pipelineState, 'unavailable')
  assert.equal(denied.calls.length, 0)
  assert.match(snapshot.warnings[0], /access/)
})

test('New Chat with selected candidates and a draft prioritizes the offer over job publication', async () => {
  const h = serviceHarness({ ...pipelineRoutes,
    '/api/recruitment/work-orders?clientId=55': [], '/api/recruitment/requisitions?clientId=55': [],
    '/api/recruitment/open-positions?clientId=55': [{ id: 5, clientId: 55, requisitionId: 4, status: 'Open' }],
    '/api/recruitment-orchestration/job-postings?clientId=55': [],
    '/api/recruitment/applications?clientId=55': [application({ currentStage: 'Selected', candidateName: 'Synthetic A' })],
    '/api/recruitment/offers': [{ id: 20, clientId: 55, applicationId: 9, status: 'Draft', candidateName: 'Synthetic A', offerNumber: 'SYN-20' }],
  })
  const snapshot = await h.load()
  assert.equal(snapshot.nextTask, 'offer-release')
  assert.equal(snapshot.workItems.find(item => item.key === 'offer:20').task, 'offers')
  assert.deepEqual(snapshot.workItems.find(item => item.key === 'offer:20').context, { offerId: 20, applicationId: 9 })
})

test('offer-only access can work on a saved draft without pipeline configuration permission', async () => {
  const h = serviceHarness({ '/api/recruitment/applications?clientId=55': [], '/api/recruitment/offers': [{ id: 20, clientId: 55, applicationId: 9, status: 'Draft' }], '/api/recruitment/interviews': [] }, ['recruitment.offer.manage'])
  const snapshot = await h.load()
  assert.equal(snapshot.nextTask, 'offers'); assert.equal(snapshot.pipelineState, 'unavailable')
  assert.equal(h.calls.some(path => /pipelines|work-orders/.test(path)), false)
})

test('assigned approvals and interviewer feedback take priority over unrelated upstream vacancies', () => {
  const data = { approvals: [{ id: 18, clientId: 55 }], offers: [{ id: 20, clientId: 55, applicationId: 9, status: 'Draft' }] }
  assert.equal(recommend(data).nextTask, 'approvals')
  assert.equal(recommend({ interviews: [{ id: 12, clientId: 55, applicationId: 9, status: 'Scheduled', result: '', isCurrentUserFeedbackPending: true }] }, {}, ['recruitment.interview.feedback'], 'unavailable').nextTask, 'feedback')
})

test('retired/noncurrent published history and unread version pointers do not masquerade as an active published process', async () => {
  const stale = serviceHarness({ ...pipelineRoutes, '/api/recruitment-orchestration/pipelines?clientId=55': [{ id: 1, clientId: 55, pipelineName: 'Existing process', isActive: true, currentPublishedVersionId: null }] })
  const snapshot = await stale.load()
  assert.equal(snapshot.pipelineState, 'draft')
  assert.equal(snapshot.pipelines[0].status, 'Not current')
  assert.equal(snapshot.nextTask, 'pipeline-setup')
  const wrong = serviceHarness({ ...pipelineRoutes, '/api/recruitment-orchestration/pipeline-versions/7': { id: 7, pipelineDefinitionId: 99, status: 'Published', stages: [] } })
  assert.equal((await wrong.load()).pipelineState, 'unavailable')
})
