import { getJsonResult } from './apiClient'
import { changeApplicationStage } from './recruitmentTalentService'
import { transitionRecruitmentApplicationSilently } from './recruitmentOrchestrationService'
import type { RecruitmentCandidateApplication } from '../types/payroll'
import type { RecruitmentPipelineTransition } from '../types/recruitmentOrchestration'

export type ApplicationDecisionOption = { value: string; label: string; requiresReason: boolean; transitionId?: number; stage?: string }
const read = { loader: false, toast: false }

export async function getApplicationDecisionOptions(application: Pick<RecruitmentCandidateApplication, 'id' | 'clientId' | 'pipelineInstanceId'>) {
  const transitions = await getJsonResult<RecruitmentPipelineTransition[]>(`/api/recruitment-orchestration/applications/${application.id}/transitions`, [], read)
  if (!transitions.ok) return { ...transitions, data: [] as ApplicationDecisionOption[] }
  if (application.pipelineInstanceId || transitions.data.length) return { ...transitions, data: transitions.data.map(row => ({ value: `transition:${row.id}`, transitionId: row.id, label: row.actionLabel, requiresReason: row.requiresReason })) as ApplicationDecisionOption[] }
  // An empty transition list alone may be a restricted stage, never permission
  // to bypass that process through a legacy status update.
  const history = await getJsonResult<unknown[]>(`/api/recruitment-orchestration/applications/${application.id}/stage-history`, [], read)
  if (!history.ok) return { ...history, data: [] as ApplicationDecisionOption[] }
  if (history.data.length) return { ...history, data: [] as ApplicationDecisionOption[] }
  const masters = await getJsonResult<string[]>('/api/recruitment/masters/Candidate%20Status', [], read)
  return { ...masters, data: masters.ok ? masters.data.filter(value => /^(Rejected|Withdrawn|On Hold|Hold|Returned)$/i.test(value)).map(stage => ({ value: `status:${stage}`, label: stage, stage, requiresReason: true })) : [] }
}

export const recordApplicationDecision = (applicationId: number, option: ApplicationDecisionOption, reason: string) => option.transitionId
  ? transitionRecruitmentApplicationSilently(applicationId, option.transitionId, reason)
  : option.stage ? changeApplicationStage(applicationId, option.stage, reason) : Promise.reject(new Error('Choose a configured application decision.'))
