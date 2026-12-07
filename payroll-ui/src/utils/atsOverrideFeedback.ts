import type { EligibilityReviewContext } from '../types/recruitmentEligibilityReview'

export function atsOverrideFeedback(review: EligibilityReviewContext | null, cutoff: number) {
  if (!review) return { type: 'warning' as const, text: 'Score override saved. Progression status could not be refreshed. Review eligibility before moving this candidate forward.', reviewRequired: true }
  if (review.scoreIsStale) return { type: 'warning' as const, text: 'Score override saved. The ATS assessment is out of date. Recalculate ATS and review eligibility before moving this candidate forward.', reviewRequired: true }
  const blockers: string[] = []
  const reviewRequired = review.eligibilityStatus !== 'Eligible'
  if (reviewRequired) {
    const count = review.items.filter(item => item.status !== 'Met' && item.review?.decision !== 'Waived').length
    blockers.push(count > 0 ? `${count} mandatory eligibility requirement${count === 1 ? '' : 's'} still need${count === 1 ? 's' : ''} review` : 'mandatory eligibility review is still pending')
  }
  if (review.atsScore == null) blockers.push('the current ATS score is unavailable')
  else if (review.atsScore < cutoff) blockers.push(`the ATS score (${review.atsScore.toFixed(1)}) is below the ${cutoff.toFixed(1)} cutoff`)
  return blockers.length
    ? { type: 'warning' as const, text: `Score override saved. Candidate progression remains blocked: ${blockers.join('; ')}.`, reviewRequired }
    : { type: 'success' as const, text: 'Score override saved. Eligibility and the ATS shortlist cutoff are met. Configured pipeline approvals and stage requirements still apply.', reviewRequired: false }
}
