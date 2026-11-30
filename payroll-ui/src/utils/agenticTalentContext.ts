import type { RecruitmentCandidateApplication, RecruitmentResumeIntakeResult } from '../types/payroll'

/** Only an explicitly carried, still-authorized record may bypass the agent picker. */
export function agenticContextRow<T extends { id: number; clientId: number }>(rows: readonly T[], id: number | undefined, clientId: number) {
  return clientId > 0 && Number.isSafeInteger(id) && Number(id) > 0
    ? rows.find(row => row.id === id && row.clientId === clientId) : undefined
}

export function agenticApplicationContext(row: RecruitmentCandidateApplication) {
  return { clientId: row.clientId, candidateId: row.candidateId, applicationId: row.id, positionId: row.positionId,
    jobPostingId: row.jobPostingId || undefined, interviewId: undefined, offerId: undefined }
}

/** A bulk receipt must not silently select the first person or retain an older person. */
export function agenticResumeReceiptContext(result: RecruitmentResumeIntakeResult, clientId: number) {
  const saved = result.items.filter(item => item.success && item.application?.clientId === clientId)
  return saved.length === 1 && saved[0].application ? agenticApplicationContext(saved[0].application)
    : { clientId, candidateId: 0, applicationId: 0, interviewId: 0, offerId: 0, rosterId: 0 }
}
