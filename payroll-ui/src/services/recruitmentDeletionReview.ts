import { getJsonResult } from './apiClient'

export type RecruitmentDeletionKind = 'requisitions' | 'open-positions' | 'job-postings' | 'job-descriptions' |
  'candidates' | 'applications' | 'interviews' | 'offers' | 'roster-offers' | 'work-orders' | 'hiring-cases'
export type RecruitmentDeletionReview = {
  canDelete: boolean
  warning: string
  blockers: { label: string; count: number; remedy: string; href: string }[]
}
export const getRecruitmentDeletionReview = (kind: RecruitmentDeletionKind, id: number, signal?: AbortSignal) =>
  getJsonResult(`/api/recruitment/deletion-check/${kind}/${id}`, null as RecruitmentDeletionReview | null,
    { toast: false, loader: false, signal })

export function canConfirmRecruitmentDeletion(review: RecruitmentDeletionReview | null, acknowledged: boolean, busy: boolean) {
  return !busy && acknowledged && review?.canDelete === true && review.blockers.length === 0
}
