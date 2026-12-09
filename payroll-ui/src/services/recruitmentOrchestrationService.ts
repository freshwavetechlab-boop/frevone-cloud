import { apiRequest, apiUrl, deleteJson, getJson, getJsonResult, postFormWithProgress, postJson, putJson, readError, type ApiOptions } from './apiClient'
import { currentRecruitmentJobPostings } from './recruitmentJobVersions'
import type { RecruitmentOpenPosition, WorkLocation } from '../types/payroll'
export { normalizePublicCareerUrl } from './publicCareerUrl'
import type {
  CandidateActionDecision,
  DynamicFormDefinition,
  DynamicFormVersion,
  DynamicLookupOption,
  PublicApplicationSession,
  PublicApplicationProcessingStatus,
  PublicApplicationTrackingSession,
  PublicCandidateApplicationTracker,
  PublicApplicationVerification,
  PublicCandidateActionContext,
  PublicFormValue,
  PublicRecruitmentJob,
  PublicUploadedFile,
  PublicUploadMetadata,
  RecruitmentApplicationStageInstance,
  RecruitmentApplicationStageTimelineItem,
  RecruitmentCandidateActionSession,
  RecruitmentJobDescriptionVersion,
  RecruitmentJobPosting,
  RecruitmentOrchestrationLookups,
  RecruitmentPipelineBoard,
  RecruitmentPipelineDefinition,
  RecruitmentPipelineDetail,
  RecruitmentPipelineWorkspace,
  RecruitmentPipelineTransition,
  RecruitmentPipelineTransitionResult,
  RecruitmentPipelineVersion,
  RecruitmentPositionPipelineAssignment,
  AssignRecruitmentPipelineRequest,
  SaveDynamicFormDefinition,
  SaveRecruitmentJobDescriptionVersion,
  SaveRecruitmentJobPosting,
  SaveRecruitmentPipelineDefinition,
  StartPublicApplicationRequest,
} from '../types/recruitmentOrchestration'

const internalBase = '/api/recruitment-orchestration'
const publicBase = '/api/public/recruitment'

const emptyLookups: RecruitmentOrchestrationLookups = {
  lookupSources: [], attachmentConfigurations: [], attachmentFieldConfigurations: [], workflows: [], forms: [], positions: [], atsProfiles: [],
}

export const normalizeRecruitmentOrchestrationLookups = (response: RecruitmentOrchestrationLookups, clientId: number): RecruitmentOrchestrationLookups => ({
    ...emptyLookups,
    ...response,
    workflows: (response.workflows ?? []).filter(row => row.isActive && (!row.clientId || row.clientId === clientId)),
    attachmentFieldConfigurations: response.attachmentFieldConfigurations ?? response.attachmentConfigurations ?? [],
    atsProfiles: response.atsProfiles ?? (response.atsScoringProfiles ?? []).map(row => ({ id: row.id, profileCode: row.positionCategory || `PROFILE_${row.id}`, profileName: row.profileName, isActive: row.isActive })),
  })

export const getRecruitmentOrchestrationLookups = async (clientId = 0, base = internalBase) =>
  normalizeRecruitmentOrchestrationLookups(await getJson<RecruitmentOrchestrationLookups>(`${base}/lookups?clientId=${clientId}`, emptyLookups), clientId)

export const getRecruitmentForms = (clientId = 0, base = internalBase) =>
  getJson<DynamicFormDefinition[]>(`${base}/forms${clientId || base !== internalBase ? `?clientId=${clientId}` : ''}`, [])

export const getRecruitmentForm = (id: number, base = internalBase) =>
  getJson<DynamicFormDefinition | null>(`${base}/forms/${id}`, null)

export const createSimilarRecruitmentForm = (definitionId: number, request: { sourceVersionId?: number; targetClientId: number; formName: string; formCode: string }) =>
  postJson(`${internalBase}/forms/${definitionId}/create-similar`, request, null as { definition: DynamicFormDefinition; version: DynamicFormVersion; warnings: string[] } | null, { successMessage: 'Form copied. Review the draft before publishing.' })

export const saveRecruitmentFormDefinition = (definition: SaveDynamicFormDefinition, base = internalBase, options: ApiOptions = {}) =>
  postJson(`${base}/forms`, definition, null as DynamicFormDefinition | null, { successMessage: base === internalBase ? 'Form definition saved.' : undefined, ...options })

export const deleteRecruitmentFormDefinition = (id: number, clientId?: number) =>
  deleteJson(`${internalBase}/forms/${id}${clientId ? `?clientId=${clientId}` : ''}`, null, { successMessage: 'Form definition deleted.' })

export const saveRecruitmentFormVersion = (definitionId: number, version: DynamicFormVersion, base = internalBase, clientId?: number, options: ApiOptions = {}) =>
  postJson(`${base}/forms/${definitionId}/versions${base === internalBase && clientId ? `?clientId=${clientId}` : ''}`, {
    id: version.id,
    formDefinitionId: definitionId,
    sections: version.sections,
  }, null as DynamicFormVersion | null, { successMessage: base === internalBase ? 'Form draft saved.' : undefined, ...options })

export const publishRecruitmentFormVersion = (versionId: number, base = internalBase, definitionId?: number, clientId?: number, options: ApiOptions = {}) => {
  const query = new URLSearchParams()
  if (definitionId) query.set('definitionId', String(definitionId))
  if (base === internalBase && clientId) query.set('clientId', String(clientId))
  return postJson(`${base}/form-versions/${versionId}/publish${query.size ? `?${query}` : ''}`, {}, null as DynamicFormVersion | null, { successMessage: base === internalBase ? 'Form version published.' : undefined, ...options })
}

export const loadInternalSelectOptions = (sourceCode: string, search: string, clientId: number) => {
  const query = new URLSearchParams({ clientId: String(clientId), search })
  return getJson<DynamicLookupOption[]>(`${internalBase}/lookups/${encodeURIComponent(sourceCode)}/options?${query}`, [])
}

export const getRecruitmentPipelines = (clientId = 0) =>
  getJson<RecruitmentPipelineDefinition[]>(`${internalBase}/pipelines${clientId > 0 ? `?clientId=${clientId}` : ''}`, [])

export const saveRecruitmentInterviewCompetency = (request: { id: number; clientId: number; competencyCode: string; competencyName: string; description: string; isActive: boolean }) =>
  postJson(`${internalBase}/interview-competencies`, request, null as { id: number; clientId: number; competencyCode: string; competencyName: string; description: string; isActive: boolean } | null, { successMessage: 'Interview score component saved.' })

export const getRecruitmentPipeline = (id: number) =>
  getJson<RecruitmentPipelineDetail | null>(`${internalBase}/pipelines/${id}`, null)

export const getRecruitmentPipelineVersions = (definitionId: number) =>
  getJson<RecruitmentPipelineVersion[]>(`${internalBase}/pipelines/${definitionId}/versions`, [])

export const getRecruitmentPipelineVersion = (versionId: number) =>
  getJson<RecruitmentPipelineVersion | null>(`${internalBase}/pipeline-versions/${versionId}`, null)

export const saveRecruitmentPipelineDefinition = (definition: SaveRecruitmentPipelineDefinition) =>
  postJson(`${internalBase}/pipelines`, definition, null as RecruitmentPipelineDefinition | null, { successMessage: 'Pipeline definition saved.' })

export const deleteRecruitmentPipelineDefinition = (id: number, clientId?: number | null) =>
  deleteJson(`${internalBase}/pipelines/${id}${Number.isInteger(clientId) && Number(clientId) > 0 ? `?clientId=${clientId}` : ''}`, null, { successMessage: 'Pipeline definition deleted.' })

export const saveRecruitmentPipelineVersion = (definitionId: number, version: RecruitmentPipelineVersion) =>
  postJson(`${internalBase}/pipelines/${definitionId}/versions`, {
    id: version.id,
    pipelineDefinitionId: definitionId,
    scopeType: version.scopeType ?? 'Application',
    slaMode: version.slaMode ?? 'StageEntry',
    overallSlaMinutes: version.overallSlaMinutes ?? 0,
      allRejectedRollback: version.allRejectedRollback ?? { enabled: false, targetStageCode: '' },
    acknowledgeCloneWarnings: version.acknowledgeCloneWarnings === true,
    stages: version.stages,
    transitions: version.transitions,
  }, null as RecruitmentPipelineVersion | null, { successMessage: 'Pipeline draft saved.' })

export const publishRecruitmentPipelineVersion = (versionId: number) =>
  postJson(`${internalBase}/pipeline-versions/${versionId}/publish`, {}, null as RecruitmentPipelineVersion | null, { successMessage: 'Pipeline version published.' })

export const createSimilarRecruitmentPipeline = (definitionId: number, request: { sourceVersionId: number; targetClientId: number; pipelineCode: string; pipelineName: string; description?: string }) =>
  postJson(`${internalBase}/pipelines/${definitionId}/create-similar`, request, null as { definition: RecruitmentPipelineDefinition; version: RecruitmentPipelineVersion; warnings: string[] } | null, { successMessage: 'Pipeline copied. Review and save to use it.' })

export const saveRecruitmentPipelineConfiguration = (request: { definition: SaveRecruitmentPipelineDefinition; configuration: RecruitmentPipelineVersion; expectedConfigurationHash?: string }) =>
  postJson(`${internalBase}/pipeline-configurations`, request, null as { definition: RecruitmentPipelineDefinition; version: RecruitmentPipelineVersion } | null, { successMessage: 'Pipeline saved.' })

export const getRecruitmentWorkLocations = (clientId: number) => getJson<WorkLocation[]>(`/api/recruitment/work-locations?clientId=${clientId}`, [])
export const getRecruitmentPipelineTargets = (clientId = 0, workLocationId = 0) => {
  const query = new URLSearchParams()
  if (clientId) query.set('clientId', String(clientId))
  if (workLocationId) query.set('workLocationId', String(workLocationId))
  return getJson<{ positions: RecruitmentOpenPosition[]; postings: RecruitmentJobPosting[] }>('/api/recruitment/pipeline-targets' + (query.size ? `?${query}` : ''), { positions: [], postings: [] })
}
export const getRecruitmentPipelineBoard = (positionId: number, jobPostingId?: number, workLocationId = 0) => {
  const query = new URLSearchParams({ positionId: String(positionId) })
  if (jobPostingId) query.set('jobPostingId', String(jobPostingId))
  if (workLocationId) query.set('workLocationId', String(workLocationId))
  return getJson<RecruitmentPipelineBoard | null>(`${internalBase}/pipeline-board?${query}`, null)
}

export const getRecruitmentPipelineWorkspace = (clientId = 0, positionId = 0, jobPostingId = 0, workLocationId = 0) => {
  const query = new URLSearchParams()
  if (clientId) query.set('clientId', String(clientId))
  if (positionId) query.set('positionId', String(positionId))
  if (jobPostingId) query.set('jobPostingId', String(jobPostingId))
  if (workLocationId) query.set('workLocationId', String(workLocationId))
  return getJson<RecruitmentPipelineWorkspace>('/api/recruitment/pipeline-workspace' + (query.size ? `?${query}` : ''), { clientId, lanes: [], unassignedDemandCards: [] })
}

export const getRecruitmentApplicationTransitions = (applicationId: number) =>
  getJson<RecruitmentPipelineTransition[]>(`${internalBase}/applications/${applicationId}/transitions`, [])

export const getRecruitmentApplicationStageHistory = (applicationId: number) =>
  getJson<RecruitmentApplicationStageTimelineItem[]>(`${internalBase}/applications/${applicationId}/stage-history`, [])

export const transitionRecruitmentApplication = (applicationId: number, transitionId: number, reason: string) =>
  postJson(`${internalBase}/applications/${applicationId}/transitions/${transitionId}`, { transitionId, reason }, null as RecruitmentPipelineTransitionResult | null, { successMessage: 'Candidate moved to the next stage.' })

export const transitionRecruitmentApplicationSilently = (applicationId: number, transitionId: number, reason: string) =>
  postJson(`${internalBase}/applications/${applicationId}/transitions/${transitionId}`, { transitionId, reason }, null as RecruitmentPipelineTransitionResult | null, { toast: 'error-only' })

export const pauseRecruitmentApplication = (applicationId: number, reason: string) =>
  postJson(`${internalBase}/applications/${applicationId}/pause`, { reason }, null as RecruitmentApplicationStageInstance | null, { successMessage: 'Pipeline SLA paused.' })

export const resumeRecruitmentApplication = (applicationId: number) =>
  postJson(`${internalBase}/applications/${applicationId}/resume`, {}, null as RecruitmentApplicationStageInstance | null, { successMessage: 'Pipeline SLA resumed.' })

export const getRecruitmentCandidateActions = (applicationId: number) =>
  getJson<RecruitmentCandidateActionSession[]>(`${internalBase}/applications/${applicationId}/candidate-actions`, [])

export const createCurrentStageCandidateAction = (applicationId: number) =>
  postJson(`${internalBase}/applications/${applicationId}/candidate-actions/current-stage`, {}, null as RecruitmentCandidateActionSession | null, { successMessage: 'Secure candidate action link generated.' })

export const revokeRecruitmentCandidateAction = (id: number) =>
  postJson(`${internalBase}/candidate-actions/${id}/revoke`, {}, null as unknown, { toast: 'error-only' })

export const getRecruitmentJobPostings = async (clientId = 0, includeHistory = false) => {
  const rows = await getJson<RecruitmentJobPosting[]>(`${internalBase}/job-postings${clientId > 0 ? `?clientId=${clientId}` : ''}`, [])
  return includeHistory ? rows : currentRecruitmentJobPostings(rows)
}

export const getRecruitmentJobPosting = (id: number) =>
  getJson<RecruitmentJobPosting | null>(`${internalBase}/job-postings/${id}`, null)

export const saveRecruitmentJobPosting = (posting: SaveRecruitmentJobPosting) =>
  postJson(`${internalBase}/job-postings`, posting, null as RecruitmentJobPosting | null, { successMessage: 'Job posting saved.' })

export const publishRecruitmentJobPosting = (id: number) =>
  postJson(`${internalBase}/job-postings/${id}/publish`, {}, null as RecruitmentJobPosting | null, { toast: false })

export const updateRecruitmentJobPostingAutomation = (
  id: number,
  settings: Pick<RecruitmentJobPosting, 'autoRunAts' | 'enableResumeParsing' | 'enableAiParsing' | 'requireEmailOtp'>,
) => postJson(`${internalBase}/job-postings/${id}/auto-run-ats`, settings, null as RecruitmentJobPosting | null, { successMessage: 'Application automation updated.', timeoutMs: 180000 })

export const closeRecruitmentJobPosting = (id: number) =>
  postJson(`${internalBase}/job-postings/${id}/close`, {}, null as unknown, { toast: false })

export const deleteRecruitmentJobPosting = (id: number) =>
  deleteJson(`${internalBase}/job-postings/${id}`, null, { successMessage: 'Job posting deleted.' })

export const getRecruitmentJobDescriptions = (requisitionId: number) =>
  getJson<RecruitmentJobDescriptionVersion[]>(`${internalBase}/job-descriptions?requisitionId=${requisitionId}`, [])

export const getRecruitmentJobDescription = (id: number) =>
  getJson<RecruitmentJobDescriptionVersion | null>(`${internalBase}/job-descriptions/${id}`, null)

export const deleteRecruitmentJobDescription = (id: number) =>
  deleteJson(`${internalBase}/job-descriptions/${id}`, null, { successMessage: 'Job-description version deleted.' })

export const saveRecruitmentJobDescription = (description: SaveRecruitmentJobDescriptionVersion) =>
  postJson(`${internalBase}/job-descriptions`, description, null as RecruitmentJobDescriptionVersion | null, { successMessage: 'Job-description draft saved.' })

export const submitRecruitmentJobDescription = (id: number, workflowId: number) =>
  postJson(`${internalBase}/job-descriptions/${id}/submit?workflowId=${workflowId}`, {}, null as RecruitmentJobDescriptionVersion | null, { successMessage: 'Job description sent for approval.' })

export const approveRecruitmentJobDescriptionDirectly = (id: number) =>
  postJson(`${internalBase}/job-descriptions/${id}/approve-direct`, {}, null as RecruitmentJobDescriptionVersion | null, { successMessage: 'Job description approved with an audit record.' })

export const assignRecruitmentPipeline = (request: AssignRecruitmentPipelineRequest) =>
  postJson(`${internalBase}/pipeline-assignments`, request, null as RecruitmentPositionPipelineAssignment | null, { successMessage: 'Hiring pipeline assigned.' })

export const getRecruitmentPositionPipelineAssignment = (positionId: number) =>
  getJson<RecruitmentPositionPipelineAssignment | null>(`${internalBase}/pipeline-assignments/${positionId}`, null)

export const getPublicCareerJob = (slug: string) =>
  getJson<PublicRecruitmentJob | null>(`${publicBase}/jobs/${encodeURIComponent(slug)}`, null)

export const getPublicCareerJobResult = (slug: string) =>
  getJsonResult<PublicRecruitmentJob | null>(`${publicBase}/jobs/${encodeURIComponent(slug)}`, null, { toast: false, loader: false })

export const requestPublicApplicationVerification = (slug: string, email: string, phone: string) =>
  postJson(`${publicBase}/jobs/${encodeURIComponent(slug)}/verification`, { email, phone, consentAccepted: true }, null as PublicApplicationVerification | null, { toast: false, loader: false })

export const createPublicApplicationSession = (slug: string, request: StartPublicApplicationRequest) =>
  postJson(`${publicBase}/jobs/${encodeURIComponent(slug)}/sessions`, request, null as PublicApplicationSession | null, { toast: false, loader: false })

export const createInternalApplicationSession = (postingId: number, request: StartPublicApplicationRequest) =>
  postJson(`${internalBase}/job-postings/${postingId}/application-sessions`, request, null as PublicApplicationSession | null, { toast: 'error-only' })

export const savePublicApplicationValues = (token: string, values: PublicFormValue[]) =>
  putJson(`${publicBase}/sessions/${encodeURIComponent(token)}/values`, { values }, null as unknown)

export const uploadPublicApplicationFile = (token: string, fieldId: number, file: File, metadata: PublicUploadMetadata, onProgress: (percent: number) => void) => {
  const body = new FormData()
  body.append('file', file)
  appendUploadMetadata(body, metadata)
  return postFormWithProgress<PublicUploadedFile>(`${publicBase}/sessions/${encodeURIComponent(token)}/files/${fieldId}`, body, null as unknown as PublicUploadedFile, onProgress,
    660000, 'File upload or resume parsing took too long. Check the attachment already shown in your application before uploading again.')
}

export const fetchPublicApplicationFile = (token: string, fieldId: number, publicId: string) =>
  apiRequest(`${publicBase}/sessions/${encodeURIComponent(token)}/files/${fieldId}/${encodeURIComponent(publicId)}/content`, { loader: false })

export const deletePublicApplicationFile = (token: string, fieldId: number, publicId: string) =>
  deleteJson(`${publicBase}/sessions/${encodeURIComponent(token)}/files/${fieldId}/${encodeURIComponent(publicId)}`, null, { toast: false, loader: false })

export const submitPublicApplication = (token: string) =>
  postJson(`${publicBase}/sessions/${encodeURIComponent(token)}/submit`, {}, null as { applicationCode: string; message: string; status?: string } | null, { toast: false, loader: false })

export const getPublicApplicationProcessingStatus = (token: string) =>
  getJsonResult<PublicApplicationProcessingStatus | null>(`${publicBase}/sessions/${encodeURIComponent(token)}/processing-status`, null, { toast: false, loader: false })

export const createPublicApplicationTrackingSession = (slug: string, applicationCode: string, pin: string) =>
  postJson(`${publicBase}/jobs/${encodeURIComponent(slug)}/tracking-sessions`, { applicationCode, pin }, null as PublicApplicationTrackingSession | null, { toast: false, loader: false })

export const getPublicApplicationTracker = (token: string) =>
  getJsonResult<PublicCandidateApplicationTracker | null>(`${publicBase}/tracking/${encodeURIComponent(token)}`, null, { toast: false, loader: false })

export const getPublicCandidateAction = async (token: string) => {
  const row = await getJson<PublicCandidateActionContext | null>(`${publicBase}/actions/${encodeURIComponent(token)}`, null)
  if (!row) return null
  const purpose = row.purposeCode === 'OFFER_RESPONSE' ? 'OfferResponse' : row.purposeCode === 'DOCUMENT_REQUEST' ? 'DocumentRequest' : 'ProfileUpdate'
  const offer = row.offer?.documentUrl ? { ...row.offer, documentUrl: apiUrl(row.offer.documentUrl) } : row.offer
  return { ...row, offer, purpose, message: row.message || row.instructions || '' } as PublicCandidateActionContext
}

export const savePublicCandidateActionValues = (token: string, values: PublicFormValue[]) =>
  putJson(`${publicBase}/actions/${encodeURIComponent(token)}/values`, { values }, null as unknown)

export const uploadPublicCandidateActionFile = (token: string, fieldId: number, file: File, metadata: PublicUploadMetadata, onProgress: (percent: number) => void) => {
  const body = new FormData()
  body.append('file', file)
  appendUploadMetadata(body, metadata)
  return postFormWithProgress<PublicUploadedFile>(`${publicBase}/actions/${encodeURIComponent(token)}/files/${fieldId}`, body, null as unknown as PublicUploadedFile, onProgress)
}

function appendUploadMetadata(body: FormData, metadata: PublicUploadMetadata) {
  if (metadata.documentNumber.trim()) body.append('documentNumber', metadata.documentNumber.trim())
  if (metadata.issueDate) body.append('issueDate', metadata.issueDate)
  if (metadata.expiryDate) body.append('expiryDate', metadata.expiryDate)
}

export const completePublicCandidateAction = (token: string, values: PublicFormValue[], decision?: CandidateActionDecision, remarks = '') =>
  postJson(`${publicBase}/actions/${encodeURIComponent(token)}`, { values, decision, remarks }, null as { status: string; message: string } | null, { toast: false, loader: false })

export async function loadPublicCandidateActionOptions(token: string, fieldId: number, search: string) {
  const query = new URLSearchParams({ search })
  try {
    const response = await apiRequest(`${publicBase}/actions/${encodeURIComponent(token)}/fields/${fieldId}/options?${query}`, { loader: false })
    if (!response.ok) return [] as DynamicLookupOption[]
    return await response.json() as DynamicLookupOption[]
  } catch {
    return [] as DynamicLookupOption[]
  }
}

export async function loadPublicSelectOptions(sessionToken: string, fieldId: number, search: string) {
  const query = new URLSearchParams({ search })
  try {
    const response = await apiRequest(`${publicBase}/sessions/${encodeURIComponent(sessionToken)}/fields/${fieldId}/options?${query}`, { loader: false })
    if (!response.ok) return [] as DynamicLookupOption[]
    return await response.json() as DynamicLookupOption[]
  } catch {
    return [] as DynamicLookupOption[]
  }
}

export async function publicRequestError(response: Response) {
  return response.ok ? '' : await readError(response)
}

export type TrackingPinResetChallenge = { resetToken: string; expiresAtUtc: string; resendAfterSeconds: number; message: string }
export const requestTrackingPinReset = (slug: string, applicationCode: string, email: string) =>
  postJson(`${publicBase}/jobs/${encodeURIComponent(slug)}/tracking-pin-reset`, { applicationCode, email }, null as TrackingPinResetChallenge | null, { toast: false, loader: false })
export const confirmTrackingPinReset = (slug: string, resetToken: string, code: string, newPin: string, confirmPin: string) =>
  postJson(`${publicBase}/jobs/${encodeURIComponent(slug)}/tracking-pin-reset/confirm`, { resetToken, code, newPin, confirmPin }, null as { message: string } | null, { toast: false, loader: false })
