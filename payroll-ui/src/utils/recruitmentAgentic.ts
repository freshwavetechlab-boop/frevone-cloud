export type RecruitmentAgenticContext = {
  clientId: number
  pipelineDefinitionId?: number
  pipelineVersionId?: number
  workOrderId?: number
  requisitionId?: number
  positionId?: number
  jobDescriptionId?: number
  jobPostingId?: number
  candidateId?: number
  applicationId?: number
  interviewId?: number
  offerId?: number
  rosterId?: number
}

export const recruitmentAgenticTasks = [
  { id: 'pipeline-setup', title: 'Hiring process', description: 'Review and configure the existing hiring pipeline.', route: 'hiring-pipeline', permissions: ['recruitment.configuration.manage'] },
  { id: 'offer-templates', title: 'Offer templates', description: 'Create, preview, activate and map an offer template inside this conversation.', route: 'hiring-pipeline', permissions: ['recruitment.configuration.manage'] },
  { id: 'work-order', title: 'Work order', description: 'Register or review the client hiring demand.', route: 'work-orders-and-sla', permissions: ['recruitment.work-order.manage'] },
  { id: 'hiring-request', title: 'Hiring request', description: 'Prepare the request and use its existing approval flow.', route: 'requisitions', permissions: ['recruitment.rfr.create'] },
  { id: 'hiring-review', title: 'Hiring request · submit review', description: 'Review the saved request and submit through its configured approval flow.', route: 'requisitions', permissions: ['recruitment.rfr.create'] },
  { id: 'approvals', title: 'Workflow approvals · My Tasks', description: 'Review and action recruitment approvals assigned to you.', route: 'requisitions', permissions: ['workflow.approve', 'recruitment.view', 'recruitment.interview.view', 'recruitment.rfr.create', 'recruitment.offer.issue'] },
  { id: 'jd', title: 'JD · parse and review', description: 'Upload the JD, reuse the parser and review its prefilled fields.', route: 'requisitions', permissions: ['recruitment.rfr.create'] },
  { id: 'jd-approval', title: 'JD · approval', description: 'Open the existing JD approval controls and current status.', route: 'requisitions', permissions: ['recruitment.rfr.create'] },
  { id: 'publish-job', title: 'Job · review and publish', description: 'Review the job and publish with the existing readiness checks.', route: 'job-postings', permissions: ['recruitment.publish'] },
  { id: 'resumes', title: 'Resumes · parse and review', description: 'Upload resumes, review parsed drafts and confirm final upload.', route: 'applications', permissions: ['recruitment.candidate.manage'] },
  { id: 'bulk-resume-bank', title: 'Bulk resumes · Talent Pool', description: 'Upload multiple resumes through the existing global Resume Bank.', route: 'talent-pool', permissions: ['recruitment.candidate.manage'] },
  { id: 'bulk-ats', title: 'Bulk ATS · Resume Bank', description: 'Match the existing Resume Bank against an approved job.', route: 'talent-pool', permissions: [] },
  { id: 'bulk-interviews', title: 'Bulk interview scheduling', description: 'Review selected applications and schedule through the existing batch editor.', route: 'interviews', permissions: ['recruitment.interview.schedule'] },
  { id: 'bulk-candidate-return', title: 'Bulk candidate return', description: 'Return selected rejected applications to the Talent Pool.', route: 'applications', permissions: [] },
  { id: 'bulk-offer-import', title: 'Bulk employee-list upload', description: 'Upload and review employee-list offer records.', route: 'offers-and-pre-onboarding', permissions: ['recruitment.candidate.manage'] },
  { id: 'bulk-offer-update', title: 'Bulk employee-list update', description: 'Review corrections to existing employee-list records.', route: 'offers-and-pre-onboarding', permissions: ['employees.manage'] },
  { id: 'bulk-offer-release', title: 'Bulk offer-letter release', description: 'Review selected employee-list letters and send through the existing release flow.', route: 'offers-and-pre-onboarding', permissions: ['recruitment.offer.issue'] },
  { id: 'profile-batches', title: 'Bulk client profiles', description: 'Create, review, approve or forward a candidate submission batch.', route: 'work-orders-and-sla', permissions: ['recruitment.hiring-case.manage'] },
  { id: 'application', title: 'Create application', description: 'Match an existing candidate with an open position.', route: 'applications', permissions: ['recruitment.candidate.manage'] },
  { id: 'screening', title: 'ATS screening', description: 'Run the current ATS engine and review its result.', route: 'applications', permissions: ['recruitment.candidate.manage'] },
  { id: 'hiring-journey', title: 'Hiring journey & MoM', description: 'Review required stage documents, MoM and the permitted next action.', route: 'work-orders-and-sla', permissions: ['recruitment.hiring-case.manage'] },
  { id: 'candidate-journey', title: 'Candidate · next stage', description: 'Review the configured transition and its required evidence before moving.', route: 'hiring-pipeline', permissions: ['recruitment.pipeline.move', 'recruitment.candidate.manage'] },
  { id: 'interview', title: 'Schedule interview', description: 'Choose an application and use the current scheduling flow.', route: 'interviews', permissions: ['recruitment.interview.schedule'] },
  { id: 'feedback', title: 'Interview feedback', description: 'Record real panel feedback using the existing review.', route: 'interviews', permissions: ['recruitment.interview.feedback', 'recruitment.interview.view'] },
  { id: 'interview-decision', title: 'Interview decision', description: 'Review the interview and record the permitted selection decision.', route: 'interviews', permissions: ['recruitment.interview.view', 'recruitment.interview.schedule'] },
  { id: 'negotiation', title: 'Negotiation & MoM', description: 'Review the candidate terms and the existing approval evidence.', route: 'mom-and-negotiation', permissions: ['recruitment.offer.manage', 'recruitment.proposal.manage'] },
  { id: 'offers', title: 'Prepare offer', description: 'Create or edit the compensation and joining-date draft.', route: 'offers-and-pre-onboarding', permissions: ['recruitment.offer.manage', 'recruitment.proposal.manage'] },
  { id: 'offer-release', title: 'Release offer', description: 'Review the letter, mail and requested documents before sending.', route: 'offers-and-pre-onboarding', permissions: ['recruitment.offer.issue'] },
  { id: 'documents', title: 'Documents · review', description: 'Open the candidate documents and verification checklist.', route: 'offers-and-pre-onboarding', permissions: ['recruitment.candidate.manage'] },
  { id: 'joining', title: 'Confirm joining', description: 'Review released offers and the existing joining selection.', route: 'offers-and-pre-onboarding', permissions: ['recruitment.offer.issue'] },
  { id: 'final-offer', title: 'Final offer · approval', description: 'Review the existing final approval and signed-letter actions.', route: 'offers-and-pre-onboarding', permissions: ['recruitment.offer.issue'] },
  { id: 'onboarding', title: 'Final onboarding', description: 'Review Employee Master conversion and save the employee.', route: 'offers-and-pre-onboarding', permissions: ['employees.manage'] },
  { id: 'roster-onboarding', title: 'Employee list · onboarding', description: 'Review imported offer-list records and import them into Employee Master.', route: 'offers-and-pre-onboarding', permissions: ['employees.manage'] },
] as const

export type RecruitmentAgenticTaskId = (typeof recruitmentAgenticTasks)[number]['id']
const contextKeys = ['pipelineDefinitionId', 'pipelineVersionId', 'workOrderId', 'requisitionId', 'positionId', 'jobDescriptionId', 'jobPostingId', 'candidateId', 'applicationId', 'interviewId', 'offerId', 'rosterId'] as const
export function recruitmentAgenticContext(clientId: number, patch: Partial<RecruitmentAgenticContext> = {}): RecruitmentAgenticContext {
  const next: RecruitmentAgenticContext = { clientId: Number.isSafeInteger(clientId) && clientId > 0 ? clientId : 0 }
  if (!next.clientId) return next
  if (patch.clientId && patch.clientId !== clientId) return next
  for (const key of contextKeys) if (Number.isSafeInteger(patch[key]) && Number(patch[key]) > 0) next[key] = patch[key]
  return next
}

/** A newly selected source must not carry a previous candidate's later records. */
export function mergeRecruitmentAgenticContext(previous: RecruitmentAgenticContext, patch: Partial<RecruitmentAgenticContext>): RecruitmentAgenticContext {
  if (patch.clientId && patch.clientId !== previous.clientId) return previous
  const next = { ...previous }
  const descendants: Partial<Record<keyof RecruitmentAgenticContext, readonly (typeof contextKeys)[number][]>> = {
    workOrderId: ['requisitionId', 'positionId', 'jobDescriptionId', 'jobPostingId', 'applicationId', 'interviewId', 'offerId', 'rosterId'],
    requisitionId: ['positionId', 'jobDescriptionId', 'jobPostingId', 'applicationId', 'interviewId', 'offerId', 'rosterId'],
    positionId: ['jobDescriptionId', 'jobPostingId', 'applicationId', 'interviewId', 'offerId', 'rosterId'],
    jobDescriptionId: ['jobPostingId'],
    candidateId: ['applicationId', 'interviewId', 'offerId', 'rosterId'],
    applicationId: ['interviewId', 'offerId', 'rosterId'],
    interviewId: ['offerId', 'rosterId'],
    offerId: ['rosterId'],
    rosterId: ['offerId'],
  }
  for (const key of contextKeys) if (patch[key] !== undefined && patch[key] !== previous[key]) {
    for (const child of descendants[key] || []) delete next[child]
  }
  return recruitmentAgenticContext(previous.clientId, { ...next, ...patch })
}

export function recruitmentAgenticPath(taskId: RecruitmentAgenticTaskId, context: RecruitmentAgenticContext) {
  const task = recruitmentAgenticTasks.find(item => item.id === taskId)!
  const params = new URLSearchParams({ clientId: String(context.clientId) })
  if (taskId === 'hiring-request' && context.workOrderId) { params.set('new', '1'); params.set('workOrderId', String(context.workOrderId)) }
  if (['jd', 'jd-approval', 'hiring-review'].includes(taskId) && context.requisitionId) params.set('requisitionId', String(context.requisitionId))
  if (taskId === 'publish-job' && context.positionId) params.set('positionId', String(context.positionId))
  if (taskId === 'negotiation') params.set('section', 'negotiation')
  if (taskId === 'candidate-journey') { params.set('flow', 'candidates'); if (context.positionId) params.set('positionId', String(context.positionId)) }
  if (taskId === 'bulk-resume-bank') params.set('pool', 'global')
  if (taskId === 'bulk-ats') { params.set('pool', 'matches'); if (context.positionId) params.set('positionId', String(context.positionId)) }
  return `/recruitment/${task.route}?${params}`
}

export function availableRecruitmentAgenticTasks(permissions: readonly string[]) {
  const granted = new Set(permissions.map(value => value.toLowerCase()))
  return recruitmentAgenticTasks.filter(task => task.id === 'bulk-offer-update'
    ? granted.has('settings.manage') || granted.has('employees.manage') && ['recruitment.manage', 'recruitment.candidate.manage', 'recruitment.offer.manage', 'recruitment.offer.issue'].some(permission => granted.has(permission))
    : granted.has('settings.manage') || !['onboarding', 'roster-onboarding'].includes(task.id) && granted.has('recruitment.manage')
      || task.permissions.some(permission => granted.has(permission)))
}

export function nextRecruitmentAgenticTask(taskId: RecruitmentAgenticTaskId, available: readonly RecruitmentAgenticTaskId[]) {
  if (taskId === 'onboarding' || taskId === 'roster-onboarding' || taskId === 'approvals') return undefined
  if (taskId === 'hiring-review') return available.includes('jd') ? 'jd' : undefined
  if (taskId === 'resumes' || taskId === 'application') return available.includes('screening') ? 'screening' : undefined
  const index = recruitmentAgenticTasks.findIndex(item => item.id === taskId)
  return recruitmentAgenticTasks.slice(index + 1).find(item => available.includes(item.id))?.id
}
