import { availableRecruitmentAgenticTasks, type RecruitmentAgenticContext, type RecruitmentAgenticTaskId } from './recruitmentAgentic'

export type RecruitmentConversationPipeline = { id: number; name: string; versionId: number | null; status: string; stages: Array<{ name: string; scope: string }> }
export type RecruitmentConversationSnapshot = {
  pipelines: RecruitmentConversationPipeline[]
  pipelineState: 'ready' | 'missing' | 'draft' | 'unavailable'
  nextTask?: RecruitmentAgenticTaskId
  nextReason: string
  warnings: string[]
  workItems?: RecruitmentConversationWorkItem[]
}
export type RecruitmentConversationWorkItem = { key: string; label: string; task: RecruitmentAgenticTaskId; context: Partial<RecruitmentAgenticContext> }

/** Only saved, authorized records are searchable; an ambiguous name still needs selection. */
export function matchRecruitmentWorkItems(query: string, items: RecruitmentConversationWorkItem[]) {
  const normalize = (text: string) => text.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{M}\p{N}-]+/gu, ' ').trim()
  const ignored = new Set(['offer', 'offers', 'candidate', 'application', 'edit', 'create', 'make', 'prepare', 'show', 'for', 'the', 'please', 'का', 'की', 'को', 'करो', 'बनाओ', 'ऑफर'])
  const tokens = normalize(query).split(/\s+/).filter(token => token && !ignored.has(token))
  return tokens.length ? items.filter(item => tokens.every(token => normalize(item.label).includes(token))) : []
}
type Owned = { id: number; clientId: number; status?: string }
export type RecruitmentConversationReadState = {
  currentUserId?: number
  approvals?: Array<{ id: number; clientId: number }>
  workOrders?: Owned[]
  requisitions?: Array<Owned & { rfrNumber?: string; positionTitle?: string; requesterUserId?: number | null; workOrderId?: number | null; openPositionId?: number | null; latestJobDescriptionVersionId?: number | null; jobDescriptionStatus?: string }>
  positions?: Array<Owned & { requisitionId: number; jobDescriptionStatus?: string }>
  postings?: Array<Owned & { positionId: number }>
  applications?: Array<Owned & { candidateName?: string; candidateCode?: string; positionTitle?: string; candidateId: number; positionId: number; joinedEmployeeId?: number | null; applicationType: string; currentStage: string; currentStatus: string; atsScore?: number | null; atsShortlistThreshold?: number; eligibilityStatus?: string; isInterviewReady?: boolean }>
  interviews?: Array<Owned & { candidateName?: string; roundCode?: string; applicationId: number; result: string; canRecordDecision?: boolean; isCurrentUserFeedbackPending?: boolean }>
  offers?: Array<Owned & { candidateName?: string; offerNumber?: string; applicationId: number; finalApprovalStatus?: string; finalApprovalWorkflowInstanceId?: number | null; finalOfferLetterAttachmentPublicId?: string | null; canRequestFinalOffer?: boolean }>
  joining?: Array<{ clientId: number; sourceType: string; sourceId: number; offerId: number; applicationId: number; acceptanceRecorded: boolean; importStatus: string; employeeId?: number | null }>
  checklist?: Array<{ applicationId: number; mandatory: boolean; status: string }>
}
const active = (row: { status?: string }) => !['Cancelled', 'Closed', 'Withdrawn', 'Rejected', 'Filled', 'Completed'].includes(row.status || '')
const isPending = (value?: string) => /pending.*approval|awaiting.*approval/i.test(value || '')

/** Recommends a task, never a candidate ID or a business transition. Missing reads remain unknown. */
export function recommendRecruitmentConversationTask(clientId: number, context: RecruitmentAgenticContext, permissions: readonly string[],
  pipelineState: RecruitmentConversationSnapshot['pipelineState'], data: RecruitmentConversationReadState): Pick<RecruitmentConversationSnapshot, 'nextTask' | 'nextReason'> {
  const allowed = new Set<string>(availableRecruitmentAgenticTasks(permissions).map(task => task.id))
  const recommend = (task: string, reason: string) => allowed.has(task) ? { nextTask: task as RecruitmentAgenticTaskId, nextReason: reason }
    : { nextReason: `${reason} This step needs an authorized team member.` }
  if (!Number.isSafeInteger(clientId) || clientId <= 0 || context.clientId !== clientId) return { nextReason: 'Select the client before checking its hiring flow.' }
  const owned = <T extends { clientId: number }>(rows: T[] | undefined) => rows?.filter(row => row.clientId === clientId)
  const allApplications = owned(data.applications)?.filter(row => row.applicationType === 'Application')
  const relevantPositionIds = context.positionId ? [context.positionId] : context.requisitionId
    ? owned(data.positions)?.filter(row => row.requisitionId === context.requisitionId).map(row => row.id) : undefined
  const hasRoleContext = Boolean(context.positionId || context.requisitionId)
  const matchingApplicationIds = allApplications?.filter(row => (!hasRoleContext || Boolean(relevantPositionIds?.includes(row.positionId)))
    && (!context.candidateId || row.candidateId === context.candidateId)).map(row => row.id)
  const relevantApplication = (row: { applicationId: number }) => context.applicationId ? row.applicationId === context.applicationId
    : hasRoleContext || context.candidateId ? Boolean(matchingApplicationIds?.includes(row.applicationId)) : true
  const focusedApplication = context.applicationId ? allApplications?.find(row => row.id === context.applicationId) : undefined
  const applications = allApplications?.filter(row => !context.applicationId || row.id === context.applicationId)
    .filter(row => !context.positionId || row.positionId === context.positionId)
    .filter(row => !context.candidateId || row.candidateId === context.candidateId)
  const offers = owned(data.offers)?.filter(row => context.offerId ? row.id === context.offerId : relevantApplication(row))
  const interviews = owned(data.interviews)?.filter(row => context.interviewId ? row.id === context.interviewId : relevantApplication(row))
  const joining = owned(data.joining)?.filter(row => context.rosterId ? row.sourceType === 'Roster' && row.sourceId === context.rosterId
    : context.offerId ? row.sourceType === 'Offer' && row.offerId === context.offerId : relevantApplication(row))
  const laterContext = Boolean(context.applicationId || context.offerId || context.interviewId || context.rosterId)

  if (context.applicationId && data.applications && !focusedApplication) return { nextReason: 'The saved application is no longer visible in this client. Choose the current record to resume.' }
  if (context.offerId && data.offers && !offers?.length) return { nextReason: 'The saved offer is no longer visible in this client. Choose a current offer to resume.' }
  if (context.rosterId && data.joining && !joining?.length) return { nextReason: 'The saved employee-list record is no longer available for joining. Review its current status before continuing.' }

  const recommendLater = () => {
    if (focusedApplication?.joinedEmployeeId || context.rosterId && joining?.some(row => row.importStatus === 'Imported' || row.employeeId))
      return { nextReason: 'This record is already linked to Employee Master. Start a fresh hiring journey or resume another record.' }
    if (!laterContext && interviews?.some(row => row.isCurrentUserFeedbackPending) && allowed.has('feedback')) return recommend('feedback', 'Your assigned interview is waiting for your panel feedback.')
    if (offers?.some(row => isPending(row.status) || isPending(row.finalApprovalStatus))) return recommend('approvals', 'A saved offer is waiting for workflow approval. Review approvals assigned to you; other approvers remain responsible for their stages.')
    if (offers?.some(row => ['Draft', 'Approved', 'Negotiation'].includes(row.status || ''))) return allowed.has('offer-release')
      ? recommend('offer-release', 'A saved offer is ready for its letter/release review. Review the PDF, approval and delivery separately.')
      : recommend('offers', 'An existing offer draft needs your compensation and joining-date review. Its saved hiring demand will be reused.')
    if (joining?.some(row => !row.acceptanceRecorded && row.importStatus !== 'Imported') || offers?.some(row => ['Pending Candidate', 'Released'].includes(row.status || '')))
      return recommend('joining', 'Released offers are awaiting recorded candidate acceptance. Confirm only after the candidate has accepted.')
    if (joining?.some(row => row.sourceType === 'Roster' && row.acceptanceRecorded && row.importStatus !== 'Imported')) return recommend('roster-onboarding', 'Accepted employee-list records are waiting for Employee Master review and import.')
    const accepted = offers?.filter(row => row.status === 'Accepted')
    if (accepted?.length) {
      const relevantChecklist = data.checklist?.filter(item => accepted.some(offer => offer.applicationId === item.applicationId))
      if (relevantChecklist?.some(item => item.mandatory && item.status !== 'Completed')) return recommend('documents', 'Mandatory pre-onboarding checklist items are still incomplete. Review the saved documents and verification requirements.')
      if (accepted.some(row => (row.canRequestFinalOffer || row.finalApprovalWorkflowInstanceId || row.finalApprovalStatus) && !row.finalOfferLetterAttachmentPublicId))
        return recommend('final-offer', 'The accepted offer still needs its configured final-offer approval or signed letter. Use the existing final-offer controls.')
      if (relevantChecklist === undefined && allowed.has('documents')) return recommend('documents', 'The offer is accepted. Review its mandatory documents before final onboarding; the existing checklist decides readiness.')
      return recommend('onboarding', 'An accepted offer is waiting for final Employee Master conversion. Review identity and joining details before saving.')
    }
    if (interviews?.some(row => row.canRecordDecision && !['Completed', 'Cancelled', 'No Show'].includes(row.status || '')))
      return recommend('interview-decision', 'An interview is ready for your permitted final decision. Review the actual panel feedback first.')
    if (interviews?.some(row => row.isCurrentUserFeedbackPending)) return recommend('feedback', 'An assigned interview is waiting for your panel feedback.')
    if (interviews?.some(row => !['Completed', 'Cancelled', 'No Show'].includes(row.status || '')))
      return recommend('feedback', 'An interview is in progress. Review its panel feedback and decision readiness; no decision will be invented.')
    if (interviews?.some(row => row.status === 'Completed' && row.result === 'Selected')) {
      if (applications?.some(row => /offer|terms.*(?:agreed|approved|confirmed)/i.test(`${row.currentStage} ${row.currentStatus}`))) return recommend('offers', 'The selected candidate has progressed to offer preparation. Review the offer terms and joining date.')
      return recommend('negotiation', 'An interview has a recorded Selected result. Review and confirm the candidate terms in the native negotiation flow.')
    }
    if (applications?.some(row => !/reject|withdraw|joined/i.test(`${row.currentStage} ${row.currentStatus}`))) {
      const eligible = applications.filter(row => !/reject|withdraw|joined/i.test(`${row.currentStage} ${row.currentStatus}`))
      if (eligible.some(row => row.isInterviewReady === true)) return recommend('interview', 'An application is marked interview-ready by the existing recruitment engine. Review its next interview round.')
      if (eligible.some(row => /offer|negotiation|mom|selected/i.test(`${row.currentStage} ${row.currentStatus}`)))
        return allowed.has('offers') ? recommend('offers', 'A selected candidate is ready for offer preparation. Reuse the existing application and review its terms.')
          : recommend('candidate-journey', 'A candidate is already in a configured selection stage. Review its actual permitted transition and required evidence.')
      return recommend('screening', 'Candidate applications are saved. Run or review their existing ATS evidence and eligibility before scheduling.')
    }
    if (context.candidateId && !applications?.length) return recommend('application', 'The candidate profile is available; select its job and review the application link.')
    return undefined
  }
  if (laterContext) {
    const later = recommendLater()
    return later || { nextReason: 'The current record needs a fresh status review before another step can be recommended. Resume the relevant existing record.' }
  }

  if (data.approvals?.some(row => row.clientId === clientId) && allowed.has('approvals')) return recommend('approvals', 'You have recruitment approvals assigned to you for this client. Review those tasks first.')
  // Existing work takes precedence over unrelated setup/publication, including
  // offer-only and interviewer accounts which cannot configure a pipeline.
  if (!context.workOrderId && !context.requisitionId && !context.positionId) {
    const currentWork = recommendLater()
    if (currentWork) return currentWork
  }
  if (pipelineState === 'unavailable' && allowed.has('pipeline-setup')) return { nextReason: 'The client pipeline could not be confirmed. Retry the read-only check before creating or changing its process.' }
  if (pipelineState === 'missing' || pipelineState === 'draft') return recommend('pipeline-setup', pipelineState === 'missing'
    ? 'This client has no active published pipeline. Review a standard or custom pipeline first.'
    : 'This client has a saved pipeline, but no confirmed active published version. Review its stages before starting hiring.')

  const relevantRequisitionId = context.requisitionId || (context.positionId ? owned(data.positions)?.find(row => row.id === context.positionId)?.requisitionId : undefined)
  const scopedRequests = owned(data.requisitions)
  const personalRequests = !relevantRequisitionId && data.currentUserId ? scopedRequests?.filter(row => row.requesterUserId === data.currentUserId && active(row)) : undefined
  const requests = (personalRequests?.length ? personalRequests : scopedRequests)?.filter(row => !relevantRequisitionId || row.id === relevantRequisitionId)
    .filter(row => !context.workOrderId || row.workOrderId === context.workOrderId)
  const positions = owned(data.positions)?.filter(row => !context.positionId || row.id === context.positionId)
    .filter(row => !context.requisitionId || row.requisitionId === context.requisitionId).filter(active)
  const orders = owned(data.workOrders)?.filter(row => !context.workOrderId || row.id === context.workOrderId).filter(active)
  if (context.requisitionId && data.requisitions && !requests?.length) return { nextReason: 'The saved hiring request is no longer available in this client. Resume a current request.' }
  if (requests?.some(row => isPending(row.status) || isPending(row.jobDescriptionStatus))) return recommend('approvals', 'A hiring request or JD is pending its configured workflow. Review approvals assigned to you before proceeding.')
  if (!context.positionId && requests?.some(row => active(row) && !row.latestJobDescriptionVersionId && !/approved|draft|pending|sent back/i.test(row.jobDescriptionStatus || '')))
    return recommend('jd', 'A hiring request is saved but its JD has not been prepared. Upload the JD and review the existing parser prefill.')
  if (requests?.some(row => ['Draft', 'Sent Back'].includes(row.status || ''))) return recommend('hiring-review', 'A hiring-request draft exists. Review and submit it through the existing approval route.')
  if (requests?.some(row => row.status === 'Approved' && row.jobDescriptionStatus !== 'Approved')) return recommend('jd-approval', 'The hiring request is approved; its JD still needs the native preparation/approval review.')
  if (positions?.length) {
    const postings = owned(data.postings)?.filter(row => positions.some(position => position.id === row.positionId))
    if (data.postings && !postings?.some(row => row.status === 'Published') && allowed.has('publish-job')) return recommend('publish-job', 'An approved vacancy exists but no current published posting was found for it. Review job publication or continue with internal resume intake.')
    const later = recommendLater()
    if (later) return later
    if (data.applications) return recommend('resumes', 'The approved role is ready for candidates. Upload one or bulk resumes, then review parsed drafts before Final upload.')
    return { nextReason: 'Checking the candidate and interview state for the approved hiring demand.' }
  }
  if (requests && !requests.length && orders?.length) return recommend('hiring-request', 'The client work order is saved. Prepare its role-wise hiring request next.')
  if (requests && !requests.length && orders && !orders.length) return recommend('work-order', 'No active work order or hiring request was found for this client. Start with the client hiring demand.')
  const later = recommendLater()
  if (later) return later
  return { nextReason: 'Choose an existing authorized record to resume, or start a fresh hiring request. Unread data is not assumed to be missing.' }
}

export type RecruitmentConversationEntryQuestion = { id: string; prompt: string; choices: Array<{ id: 'continue' | 'start-fresh' | 'resume-existing' | 'retry'; label: string; taskId?: RecruitmentAgenticTaskId }> }
export function recruitmentConversationEntryQuestion(snapshot: RecruitmentConversationSnapshot): RecruitmentConversationEntryQuestion {
  if (snapshot.pipelineState === 'unavailable' && !snapshot.nextTask) return { id: 'recheck', prompt: snapshot.nextReason, choices: [{ id: 'retry', label: 'Check again' }, { id: 'resume-existing', label: 'Resume an existing record' }] }
  return { id: 'begin', prompt: snapshot.nextReason, choices: [
    ...(snapshot.nextTask ? [{ id: 'continue' as const, label: 'Continue with this step', taskId: snapshot.nextTask }] : []),
    { id: 'start-fresh' as const, label: 'Start a fresh hiring journey' }, { id: 'resume-existing' as const, label: 'Resume existing work' },
  ].slice(0, 3) }
}
