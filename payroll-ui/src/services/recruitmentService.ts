import { apiRequest, deleteJson, getJson, getJsonResult, postEmpty, postForm, postJson } from './apiClient'
import type { RecruitmentRequester } from '../utils/recruitmentRequesters'
import type { RecruitmentDashboard, RecruitmentOpenPosition, RecruitmentOperationsOptions, RecruitmentPositionDetail, RecruitmentRequisition, RecruitmentRequestDocumentParseResult, SaveRecruitmentRequisition } from '../types/payroll'

const emptyDashboard: RecruitmentDashboard = { drafts: 0, pendingApproval: 0, approved: 0, rejected: 0, returned: 0, withdrawn: 0, openPositions: 0, filledPositions: 0, cancelledPositions: 0, onHoldPositions: 0, remainingPositions: 0, averageApprovalHours: 0, departmentWiseHiring: [], companyWiseHiring: [], priorityWiseHiring: [], upcomingJoiningTargets: [] }

export const getRecruitmentRequesters = (clientId: number, signal?: AbortSignal) =>
  getJsonResult<RecruitmentRequester[]>(`/api/recruitment/requesters?clientId=${clientId}`, [], { signal, toast: false, loader: false })

export const getRecruitmentDashboard = (clientId = 0) => getJson<RecruitmentDashboard>(`/api/recruitment/dashboard${clientId ? `?clientId=${clientId}` : ''}`, emptyDashboard)
export const getRecruitmentRequisitionApprovalMode = (clientId = 0) =>
  getJson<{ workflowEnabled: boolean }>(`/api/recruitment/requisitions/approval-mode${clientId ? `?clientId=${clientId}` : ''}`, { workflowEnabled: false })

export const getRecruitmentRequisitions = (filters: { clientId?: number; status?: string; query?: string; department?: string; hiringType?: string; employmentType?: string; priority?: string; businessUnit?: string; positionCategory?: string; experience?: string; location?: string; project?: string; replacementHiring?: boolean; budgetMin?: number; budgetMax?: number; dateFrom?: string; dateTo?: string; recruiterUserId?: number }) => {
  const params = new URLSearchParams()
  Object.entries(filters).forEach(([key, value]) => { if (value !== undefined && value !== null && String(value)) params.set(key, String(value)) })
  return getJson<RecruitmentRequisition[]>(`/api/recruitment/requisitions?${params.toString()}`, [])
}

export const getRecruitmentRequisitionsResult = (filters: Parameters<typeof getRecruitmentRequisitions>[0]) => {
  const params = new URLSearchParams()
  Object.entries(filters).forEach(([key, value]) => { if (value !== undefined && value !== null && String(value)) params.set(key, String(value)) })
  return getJsonResult<RecruitmentRequisition[]>(`/api/recruitment/requisitions?${params.toString()}`, [], { toast: false, loader: false })
}

export const saveRecruitmentRequisition = (request: SaveRecruitmentRequisition) =>
  postJson<SaveRecruitmentRequisition, RecruitmentRequisition | null>('/api/recruitment/requisitions', request, null, { toast: false })

export const parseRecruitmentRequestDocument = (file: File, clientId = 0) => {
  const body = new FormData()
  body.append('file', file)
  body.append('clientId', String(clientId || 0))
  return postForm<RecruitmentRequestDocumentParseResult>('/api/recruitment/requisitions/parse-source', body, { status: 'NeedsReview', parserName: '', parserVersion: '', originalFileName: file.name, draft: {} as SaveRecruitmentRequisition, detectedFields: [], reviewFields: [], warnings: [] }, {
    timeoutMs: 660_000,
    timeoutMessage: 'Job-document parsing took too long. No job description was saved by this preview. The file is still selected; continue manually or retry.',
    toast: false,
  })
}

export const submitRecruitmentRequisition = (id: number) =>
  postEmpty<RecruitmentRequisition | null>(`/api/recruitment/requisitions/${id}/submit`, null, { toast: false })

export const deleteRecruitmentRequisition = (id: number) =>
  deleteJson(`/api/recruitment/requisitions/${id}`, null, { successMessage: 'Requisition deleted.' })

export const getRecruitmentOpenPositions = (clientId = 0) => getJson<RecruitmentOpenPosition[]>(`/api/recruitment/open-positions${clientId ? `?clientId=${clientId}` : ''}`, [])
export const deleteRecruitmentOpenPosition = (id: number) =>
  deleteJson(`/api/recruitment/open-positions/${id}`, null, { successMessage: 'Open position deleted.' })
export const getRecruitmentOperationsOptions = () => getJson<RecruitmentOperationsOptions>('/api/recruitment/operations/options', { allowMultipleRecruiters: false, enableVendorHiring: false, enableConsultantHiring: false, enableInternalHiring: false, enableReferralHiring: false, enableDocumentVerification: false, recruiters: [], vendors: [], consultants: [], positionStatuses: [], publishingChannels: [], assignmentPriorities: [] })
export const getRecruitmentMasterOptions = (masterType: string) => getJson<string[]>(`/api/recruitment/masters/${encodeURIComponent(masterType)}`, [])
export const getRecruitmentOpenPositionDetail = (id: number) => getJson<RecruitmentPositionDetail | null>(`/api/recruitment/open-positions/${id}`, null)
export const saveRecruitmentPositionNote = (id: number, request: { noteType: string; noteText: string }) => apiRequest(`/api/recruitment/open-positions/${id}/notes`, { method: 'POST', body: JSON.stringify(request) })
export const updateRecruitmentPositionStatus = (id: number, request: { status: string; comment: string }) => apiRequest(`/api/recruitment/open-positions/${id}/status`, { method: 'POST', body: JSON.stringify(request) })
const postPositionAction = (id: number, path: string, request: unknown) => apiRequest(`/api/recruitment/open-positions/${id}/${path}`, { method: 'POST', body: JSON.stringify(request) })
export const assignRecruiter = (id: number, request: { primaryRecruiterUserId: number; secondaryRecruiterUserId: number; assignmentReason: string }) => postPositionAction(id, 'assign-recruiter', request)
export const assignVendor = (id: number, request: { partnerId: number; priority: string; dueDate?: string; expectedProfiles: number; remarks: string }) => postPositionAction(id, 'vendors', request)
export const assignConsultant = (id: number, request: { partnerId: number; priority: string; dueDate?: string; expectedProfiles: number; remarks: string }) => postPositionAction(id, 'consultants', request)
export const publishPosition = (id: number, request: { channel: string; publishingDate?: string; expiryDate?: string; status: string; remarks: string }) => postPositionAction(id, 'publish', request)
export const createReferralCampaign = (id: number, request: { campaignName: string; startDate: string; endDate: string; referralReward: number; visibilityDepartment: string; visibilityBusinessUnit: string; visibilityLocation: string; visibilityEmploymentType: string; status: string }) => postPositionAction(id, 'referral-campaigns', request)

export const getRecruitmentRequisitionEditImpact = (id: number) =>
  getJsonResult<import('../utils/requisitionEditConfirmation').RequisitionEditImpact | null>(`/api/recruitment/requisitions/${id}/edit-impact`, null, { toast: false, loader: false })
