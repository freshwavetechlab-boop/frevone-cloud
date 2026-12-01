import { getJsonResult } from './apiClient'
import { getRecruitmentJoiningCandidates } from './recruitmentJoiningService'
import type { RecruitmentCandidateDetail, RecruitmentCandidateApplication, RecruitmentInterview, RecruitmentOffer, RecruitmentOpenPosition, RecruitmentRequisition } from '../types/payroll'
import type { RecruitmentPipelineDefinition, RecruitmentPipelineVersion, RecruitmentJobPosting } from '../types/recruitmentOrchestration'
import type { RecruitmentWorkOrder } from '../types/recruitmentCases'
import type { RecruitmentAgenticContext } from '../utils/recruitmentAgentic'
import { availableRecruitmentAgenticTasks } from '../utils/recruitmentAgentic'
import { workflowTaskClient, recruitmentWorkflowResource } from '../utils/workflowTaskScope'
import type { WorkflowTask } from '../components/WorkflowTasks'
import { recommendRecruitmentConversationTask, type RecruitmentConversationPipeline, type RecruitmentConversationReadState, type RecruitmentConversationSnapshot } from '../utils/recruitmentAgenticConversation'

const has = (permissions: readonly string[], ...required: string[]) => {
  const granted = new Set(permissions.map(value => value.toLowerCase()))
  return granted.has('settings.manage') || granted.has('recruitment.manage') || required.some(value => granted.has(value))
}
const readOptions = { loader: false, toast: false, timeoutMs: 10000 }

/** Existing GET routes only; denied/failed reads are never interpreted as empty configuration. */
export async function loadRecruitmentPipelineSnapshot(clientId: number, permissions: readonly string[], context?: RecruitmentAgenticContext): Promise<Pick<RecruitmentConversationSnapshot, 'pipelines' | 'pipelineState' | 'warnings'>> {
  const warnings: string[] = []
  if (!has(permissions, 'recruitment.configuration.manage')) return { pipelines: [], pipelineState: 'unavailable', warnings: ['Pipeline configuration is not visible with your current access. An authorized configuration user can review it.'] }
  const definitions = await getJsonResult<RecruitmentPipelineDefinition[]>(`/api/recruitment-orchestration/pipelines?clientId=${clientId}`, [], readOptions)
  if (!definitions.ok) return { pipelines: [], pipelineState: 'unavailable', warnings: ['The client pipeline could not be checked. Check the connection/access and retry.'] }
  const scoped = definitions.data.filter(row => row.clientId === clientId)
  if (!scoped.length) return { pipelines: [], pipelineState: 'missing', warnings }
  const requested = (context as (RecruitmentAgenticContext & { pipelineDefinitionId?: number }) | undefined)?.pipelineDefinitionId
  const bounded = [...scoped].sort((left, right) => Number(right.id === requested) - Number(left.id === requested)
    || Number(right.isActive) - Number(left.isActive) || Number(Boolean(right.currentPublishedVersionId)) - Number(Boolean(left.currentPublishedVersionId)) || left.id - right.id).slice(0, 12)
  if (scoped.length > bounded.length) warnings.push(`Showing ${bounded.length} of ${scoped.length} saved client pipelines. The native pipeline workspace retains the complete list.`)
  const pipelines: RecruitmentConversationPipeline[] = new Array(bounded.length)
  let cursor = 0
  await Promise.all(Array.from({ length: Math.min(4, bounded.length) }, async () => {
    for (;;) {
      const index = cursor++
      if (index >= bounded.length) return
      const definition = bounded[index]
      const versions = await getJsonResult<RecruitmentPipelineVersion[]>(`/api/recruitment-orchestration/pipelines/${definition.id}/versions`, [], readOptions)
      const rows = versions.ok ? versions.data.filter(row => row.pipelineDefinitionId === definition.id) : []
      const selected = rows.find(row => row.id === definition.currentPublishedVersionId && row.status === 'Published')
        || [...rows].sort((left, right) => right.versionNumber - left.versionNumber)[0]
      const base = { id: definition.id, name: definition.pipelineName, versionId: selected?.id || null, status: definition.isActive ? 'Draft' : 'Inactive', stages: [] }
      if (!versions.ok) { pipelines[index] = { ...base, status: 'Unavailable' }; warnings.push(`Versions for ${definition.pipelineName} could not be checked.`); continue }
      if (definition.isActive && definition.currentPublishedVersionId && !rows.some(row => row.id === definition.currentPublishedVersionId && row.status === 'Published')) {
        pipelines[index] = { ...base, status: 'Unavailable' }; warnings.push(`The current published version for ${definition.pipelineName} could not be confirmed.`); continue
      }
      if (!selected) { pipelines[index] = base; continue }
      const detailed = await getJsonResult<RecruitmentPipelineVersion | null>(`/api/recruitment-orchestration/pipeline-versions/${selected.id}`, null, readOptions)
      const version = detailed.ok && detailed.data?.pipelineDefinitionId === definition.id ? detailed.data : null
      if (!version) { pipelines[index] = { ...base, status: 'Unavailable' }; warnings.push(`Stages for ${definition.pipelineName} could not be checked.`); continue }
      pipelines[index] = { ...base, status: definition.isActive ? version.status === 'Published' && definition.currentPublishedVersionId !== version.id ? 'Not current' : version.status : 'Inactive', stages: [...version.stages].sort((a, b) => a.displayOrder - b.displayOrder)
        .map(stage => ({ name: stage.stageName || stage.stageCode, scope: stage.cardScope || version.scopeType || 'Application' })) }
    }
  }))
  const pipelineState = pipelines.some(row => row.status === 'Published') ? 'ready'
    : pipelines.some(row => row.status === 'Unavailable') ? 'unavailable'
      : pipelines.some(row => !['Inactive', 'Unavailable'].includes(row.status)) ? 'draft' : 'missing'
  return { pipelines, pipelineState, warnings }
}

export async function loadRecruitmentConversationSnapshot(clientId: number, context: RecruitmentAgenticContext, permissions: readonly string[], currentUserId?: number): Promise<RecruitmentConversationSnapshot> {
  if (!Number.isSafeInteger(clientId) || clientId <= 0 || context.clientId !== clientId)
    return { pipelines: [], pipelineState: 'unavailable', nextReason: 'Select the client before checking its hiring flow.', warnings: [] }
  const pipelineRead = loadRecruitmentPipelineSnapshot(clientId, permissions, context)
  const warnings: string[] = []
  const data: RecruitmentConversationReadState = { currentUserId }
  const allowed = new Set(availableRecruitmentAgenticTasks(permissions).map(task => task.id))
  const workItems: NonNullable<RecruitmentConversationSnapshot['workItems']> = []
  const failures = new Set<string>()
  const read = async <T,>(label: string, path: string): Promise<T | undefined> => {
    const response = await getJsonResult<T | null>(path, null, readOptions)
    if (response.ok && response.data !== null) return response.data
    failures.add(label); warnings.push(`${label} could not be checked. Its records have not been treated as missing.`)
    return undefined
  }

  const laterContext = Boolean(context.applicationId || context.interviewId || context.offerId || context.rosterId)
  const planning = laterContext ? Promise.resolve() : Promise.all([
      has(permissions, 'recruitment.work-order.view', 'recruitment.work-order.manage') ? read<RecruitmentWorkOrder[]>('Work orders', `/api/recruitment/work-orders?clientId=${clientId}`).then(rows => { data.workOrders = rows }) : undefined,
      has(permissions, 'recruitment.rfr.view', 'recruitment.rfr.create') ? read<RecruitmentRequisition[]>('Hiring requests', `/api/recruitment/requisitions?clientId=${clientId}`).then(rows => { data.requisitions = rows }) : undefined,
      has(permissions, 'recruitment.position.view', 'recruitment.position.manage', 'recruitment.publish', 'recruitment.rfr.view', 'recruitment.rfr.create') ? read<RecruitmentOpenPosition[]>('Open positions', `/api/recruitment/open-positions?clientId=${clientId}`).then(rows => { data.positions = rows }) : undefined,
      has(permissions, 'recruitment.position.view', 'recruitment.position.manage', 'recruitment.publish') ? read<RecruitmentJobPosting[]>('Job postings', `/api/recruitment-orchestration/job-postings?clientId=${clientId}`).then(rows => { data.postings = rows }) : undefined,
    ])

  await Promise.all([
    planning,
    allowed.has('approvals') ? read<WorkflowTask[]>('Assigned approvals', '/api/workflows/tasks/pending').then(rows => {
      data.approvals = rows?.filter(row => recruitmentWorkflowResource(row.resourceType) && workflowTaskClient(row) === clientId).map(row => ({ id: row.id, clientId }))
    }) : undefined,
    has(permissions, 'recruitment.interview.schedule', 'recruitment.offer.manage', 'recruitment.proposal.manage', 'recruitment.candidate.view') ? read<RecruitmentCandidateApplication[]>('Applications', `/api/recruitment/applications?clientId=${clientId}`).then(rows => { data.applications = rows }) : undefined,
    has(permissions, 'recruitment.interview.view', 'recruitment.interview.schedule', 'recruitment.interview.feedback', 'recruitment.candidate.view', 'recruitment.offer.manage') ? read<RecruitmentInterview[]>('Interviews', context.applicationId ? `/api/recruitment/interviews?applicationId=${context.applicationId}` : '/api/recruitment/interviews').then(rows => { data.interviews = rows }) : undefined,
    has(permissions, 'recruitment.offer.manage', 'recruitment.offer.issue', 'recruitment.proposal.manage', 'recruitment.proposal.approve') ? read<RecruitmentOffer[]>('Offers', context.applicationId ? `/api/recruitment/offers?applicationId=${context.applicationId}` : '/api/recruitment/offers').then(rows => { data.offers = rows }) : undefined,
    has(permissions, 'employees.manage', 'recruitment.offer.issue', 'recruitment.candidate.manage') ? getRecruitmentJoiningCandidates(clientId).then(response => {
      if (response.ok) data.joining = response.data
      else { failures.add('Joining records'); warnings.push('Joining records could not be checked. They have not been treated as missing.') }
    }) : undefined,
  ])
  const pipeline = await pipelineRead
  warnings.unshift(...pipeline.warnings)
  const result = () => ({ ...pipeline, ...recommendRecruitmentConversationTask(clientId, context, permissions, pipeline.pipelineState, data), warnings, workItems })
  const add = (key: string, label: string, task: NonNullable<RecruitmentConversationSnapshot['nextTask']>, patch: Partial<RecruitmentAgenticContext>) => {
    if (allowed.has(task)) workItems.push({ key, label, task, context: patch })
  }
  for (const offer of data.offers || []) if (offer.clientId === clientId && !['Withdrawn', 'Rejected'].includes(offer.status || '')) {
    add(`offer:${offer.id}`, `${offer.candidateName} · ${offer.offerNumber} · ${offer.status}`, ['Draft', 'Negotiation'].includes(offer.status || '') && allowed.has('offers') ? 'offers' : 'offer-release', { offerId: offer.id, applicationId: offer.applicationId })
  }
  for (const interview of data.interviews || []) if (interview.clientId === clientId && (interview.isCurrentUserFeedbackPending || interview.canRecordDecision))
    add(`interview:${interview.id}`, `${interview.candidateName} · ${interview.roundCode || 'Interview'} · ${interview.status}`, interview.isCurrentUserFeedbackPending ? 'feedback' : 'interview-decision', { interviewId: interview.id, applicationId: interview.applicationId })
  for (const app of data.applications || []) if (app.clientId === clientId && app.applicationType === 'Application' && !app.joinedEmployeeId) {
    const offer = data.offers?.find(row => row.applicationId === app.id && !['Rejected', 'Withdrawn'].includes(row.status || ''))
    const task = /offer|selected|negotiation|mom/i.test(`${app.currentStage} ${app.currentStatus}`) && allowed.has('offers') ? 'offers' : 'candidate-journey'
    add(`application:${app.id}`, `${app.candidateName} · ${app.candidateCode} · ${app.positionTitle} · ${app.currentStage}`, task, { candidateId: app.candidateId, applicationId: app.id, positionId: app.positionId, offerId: offer?.id })
  }
  for (const request of data.requisitions || []) if (request.clientId === clientId && (!currentUserId || request.requesterUserId === currentUserId))
    add(`request:${request.id}`, `${request.rfrNumber} · ${request.positionTitle} · ${request.status}`, ['Draft', 'Sent Back'].includes(request.status || '') ? 'hiring-review' : 'jd-approval', { requisitionId: request.id, workOrderId: request.workOrderId || undefined, positionId: request.openPositionId || undefined })
  const actualApplication = data.applications?.find(row => row.id === context.applicationId && row.clientId === clientId)
  const candidateId = actualApplication?.candidateId || context.candidateId
  if (candidateId && has(permissions, 'recruitment.candidate.view', 'recruitment.candidate.manage') && data.offers?.some(row => row.clientId === clientId && row.status === 'Accepted'
    && (!context.applicationId || row.applicationId === context.applicationId))) {
    const detail = await read<RecruitmentCandidateDetail>('Candidate checklist', `/api/recruitment/candidates/${candidateId}`)
    if (detail?.candidate.clientId === clientId) data.checklist = detail.checklist
  }
  if (context.offerId && failures.has('Offers') || context.applicationId && failures.has('Applications') || context.rosterId && failures.has('Joining records') || context.interviewId && failures.has('Interviews'))
    return { ...pipeline, nextReason: 'The saved record status could not be verified. Retry the read-only check before continuing this record.', warnings }
  return result()
}
