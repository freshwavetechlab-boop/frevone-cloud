import { inlineOperation, inlineRequest, InlineWorkflowCancelled, type InlineQuestion, type InlineWorkflowContext, type InlineWorkflowResult } from '../inlineWorkflow'
import { getRecruitmentOpenPositions } from '../../../services/recruitmentService'
import { getEmployeeManagerUsers } from '../../../services/settingsService'
import { getRecruitmentForm, getRecruitmentForms, getRecruitmentJobPostings, getRecruitmentApplicationTransitions, transitionRecruitmentApplicationSilently } from '../../../services/recruitmentOrchestrationService'
import { candidateDraftRequirements, missingCandidateDraftFields, type CandidateDraftField } from '../../../services/recruitmentCandidateRequirements'
import { createApplication, getApplications, getCandidate, getCandidates, getGlobalTalentPoolCandidates, getInterviewFeedback, getInterviewSchedulingContext, getInterviews, intakeRecruitmentResumes, moveApplicationsToGlobalTalentPool, overrideApplicationScore, previewRecruitmentResume, runTalentPoolMatch, saveInterview, saveInterviewBatchItem, saveInterviewFeedback, scoreApplication, sendInterviewInvite, sendInterviewInviteBatchItem, type RecruitmentResumeReviewedDraft } from '../../../services/recruitmentTalentService'
import { getJsonResult, postJson } from '../../../services/apiClient'
import { interviewReady } from '../../../services/recruitmentInterviewEligibility'
import { recruitmentEligibility } from '../../../utils/recruitmentEligibility'
import { agenticApplicationContext, agenticResumeReceiptContext } from '../../../utils/agenticTalentContext'
import type { RecruitmentCandidateApplication, RecruitmentInterview, RecruitmentInterviewSchedulingContext, RecruitmentOpenPosition, RecruitmentResumePreview, WorkflowApprover } from '../../../types/payroll'
import type { DynamicFormVersion, RecruitmentJobPosting } from '../../../types/recruitmentOrchestration'
import type { EligibilityReviewContext, EligibilityReviewDecision, SaveEligibilityReview } from '../../../types/recruitmentEligibilityReview'

type Context = InlineWorkflowContext
type Field<T> = { key: keyof T; question: InlineQuestion }
const choice = (value: string | number, label: string, description?: string) => ({ value, label, description })
const clearedPerson = { candidateId: 0, applicationId: 0, interviewId: 0, offerId: 0, rosterId: 0 }
const pending = (message: string, patch?: InlineWorkflowResult['patch']): InlineWorkflowResult => ({ message, pending: true, patch })
const has = (ctx: Context, ...codes: string[]) => ctx.permissions.some(code => ['settings.manage', 'recruitment.manage', ...codes].includes(code))
const done = (ctx: Context) => { if (!ctx.alive()) throw new Error('This conversation was paused.'); ctx.status('') }
const review = (ctx: Context, title: string, rows: InlineQuestion['rows'], description?: string) => ctx.ask<string>({ kind: 'review', title, description, rows })
async function pick<T>(ctx: Context, rows: readonly T[], carried: number | undefined, id: (row: T) => number, label: (row: T) => string, title: string): Promise<T> {
  const current = rows.find(row => id(row) === carried)
  if (current) return current
  if (!rows.length) throw new Error('No authorized, eligible records are available for this step. Complete the preceding step or choose another task.')
  const selected = await ctx.ask<number>({ kind: 'choice', title, choices: rows.map(row => choice(id(row), label(row))) })
  const result = rows.find(row => id(row) === selected)
  if (!result) throw new Error('The selected record is no longer available.')
  return result
}
async function fields<T extends object>(ctx: Context, title: string, draft: T, definitions: Field<T>[]) {
  for (;;) {
    const answer = await review(ctx, title, definitions.map(field => {
      const value = draft[field.key], options = field.question.choices
      return { label: field.question.title, value: options ? Array.isArray(value) ? value.map(item => options.find(option => option.value === item)?.label || item) : options.find(option => option.value === value)?.label || value : value }
    }))
    if (answer === 'confirm') return draft
    const selected = await ctx.ask<string>({ kind: 'choice', title: 'Which value would you like to change?', choices: definitions.map(field => choice(String(field.key), field.question.title)) })
    const field = definitions.find(field => String(field.key) === selected)
    if (field) draft = { ...draft, [field.key]: await ctx.ask({ ...field.question, initialValue: draft[field.key] }) }
  }
}
async function collect<T extends object>(ctx: Context, draft: T, definitions: Field<T>[]) {
  for (const field of definitions) draft = { ...draft, [field.key]: await ctx.ask({ ...field.question, initialValue: draft[field.key] }) }
  return fields(ctx, 'Review these details before saving', draft, definitions)
}
const numeric = (title: string, initialValue?: unknown, required = true, max = 1e9): InlineQuestion => ({ kind: 'number', title, initialValue, required, min: 0, max, precision: 2 })
const text = (title: string, required = true, maxLength = 1000): InlineQuestion => ({ kind: 'text', title, required, maxLength })
async function positions(ctx: Context) { return (await getRecruitmentOpenPositions(ctx.clientId)).filter(row => row.clientId === ctx.clientId && !['Closed', 'Cancelled', 'Filled'].includes(row.status)) }
async function application(ctx: Context, predicate: (row: RecruitmentCandidateApplication) => boolean = () => true) {
  const rows = (await getApplications({ clientId: ctx.clientId })).filter(row => row.clientId === ctx.clientId && row.applicationType === 'Application' && predicate(row))
  return pick(ctx, rows, ctx.context.applicationId, row => row.id, row => `${row.candidateName} · ${row.applicationCode} · ${row.positionTitle}`, 'Which candidate application are we working on?')
}
async function interview(ctx: Context, predicate: (row: RecruitmentInterview) => boolean = () => true) {
  return pick(ctx, (await getInterviews()).filter(row => row.clientId === ctx.clientId && predicate(row)), ctx.context.interviewId, row => row.id, row => `${row.candidateName} · ${row.roundCode} · ${row.status}`, 'Which interview would you like to review?')
}

const resumeFields: Array<{ key: CandidateDraftField; label: string; kind?: 'number'; max?: number }> = [
  { key: 'firstName', label: 'First name' }, { key: 'lastName', label: 'Last name' }, { key: 'email', label: 'Email' }, { key: 'phone', label: 'Phone' },
  { key: 'address', label: 'Current location / address' }, { key: 'currentTitle', label: 'Current designation' }, { key: 'currentCompany', label: 'Current company' },
  { key: 'totalExperienceMonths', label: 'Total experience in months', kind: 'number', max: 1200 }, { key: 'highestQualification', label: 'Highest qualification' },
  { key: 'noticePeriodDays', label: 'Notice period in days', kind: 'number', max: 3650 }, { key: 'currentCtc', label: 'Current annual CTC (INR)', kind: 'number' },
  { key: 'expectedCtc', label: 'Expected annual CTC (INR)', kind: 'number' }, { key: 'skills', label: 'Skills (one per line)' }, { key: 'certifications', label: 'Certifications (one per line)' },
]
async function reviewResume(ctx: Context, draft: RecruitmentResumeReviewedDraft, required: ReturnType<typeof candidateDraftRequirements>, requireIdentity: boolean) {
  for (;;) {
    const missing = missingCandidateDraftFields(draft, required.fields, requireIdentity)
    const action = await ctx.ask<string>({ kind: 'review', title: `Review parsed resume · ${draft.file.name}`, description: [draft.aiReviewStatus ? `AI review: ${draft.aiReviewStatus}` : '', draft.parsingError, missing.length ? `Complete: ${missing.join(', ')}` : '', required.additional.length ? `Additional candidate-form requirements: ${required.additional.join(', ')}` : ''].filter(Boolean).join('\n'), rows: resumeFields.map(field => ({ label: field.label, value: draft[field.key] })), choices: [
      ...(!missing.length ? [choice('confirm', 'Use these reviewed details')] : []), choice('edit', 'Edit a parsed field'), choice('skip', 'Skip this file'),
    ] })
    if (action === 'skip') return null
    if (action === 'confirm' && !missing.length) return draft
    const selected = await ctx.ask<string>({ kind: 'choice', title: 'Which parsed field should we correct?', choices: resumeFields.map(field => choice(field.key, field.label)) })
    const field = resumeFields.find(field => field.key === selected)
    if (!field) continue
    const value = await ctx.ask({ ...(field.kind === 'number' ? numeric(field.label, undefined, required.fields.has(field.key), field.max) : text(field.label, required.fields.has(field.key), 8000)), initialValue: Array.isArray(draft[field.key]) ? (draft[field.key] as string[]).join('\n') : draft[field.key] })
    draft = { ...draft, [field.key]: field.key === 'skills' || field.key === 'certifications' ? String(value || '').split(/[;\n|]/).map(item => item.trim()).filter(Boolean) : field.kind === 'number' ? value === '' || value == null ? null : Number(value) : String(value || '').trim() }
  }
}
async function resumeWorkflow(ctx: Context, global: boolean): Promise<InlineWorkflowResult> {
  if (!has(ctx, 'recruitment.candidate.manage')) throw new Error('Candidate management permission is required.')
  if (global && ctx.user?.clientId != null) throw new Error('Global Resume Bank access is required.')
  let job: RecruitmentOpenPosition | undefined, posting: RecruitmentJobPosting | undefined, form: DynamicFormVersion | null = null
  if (!global) {
    job = await pick(ctx, await positions(ctx), ctx.context.positionId, row => row.id, row => `${row.positionCode} · ${row.positionTitle}`, 'Which job are these resumes for?')
    const postings = (await getRecruitmentJobPostings(ctx.clientId)).filter(row => row.clientId === ctx.clientId && row.positionId === job!.id && !['Closed', 'Cancelled'].includes(row.status))
    posting = postings.find(row => row.id === ctx.context.jobPostingId)
    if (!posting) {
      const published = postings.filter(row => row.status === 'Published')
      if (published.length === 1) posting = published[0]
      else if (postings.length) { const selected = await ctx.ask<number>({ kind: 'choice', title: 'Which posting should supply the candidate-form and parser settings?', choices: [choice(0, 'Use approved position / JD without a public posting'), ...postings.map(row => choice(row.id, `${row.publicTitle} · ${row.status}`))] }); posting = postings.find(row => row.id === selected) }
    }
    if (posting?.applicationFormVersionId) {
      const definitions = await getRecruitmentForms(ctx.clientId)
      for (const definition of definitions) { const details = await getRecruitmentForm(definition.id); const version = details?.versions.find(row => row.id === posting!.applicationFormVersionId && row.status !== 'Draft'); if (version) { form = version; break } }
      if (!form) return pending('The selected posting’s candidate-form requirements could not be loaded. Keep the posting selected and retry this task.')
    }
  }
  const bulk = global || await ctx.ask<string>({ kind: 'choice', title: 'Would you like to upload one resume or several?', choices: [choice('single', 'One resume'), choice('bulk', 'Bulk resumes')] }) === 'bulk'
  const uploaded = await ctx.ask<File | File[]>({ kind: 'file', title: bulk ? 'Upload the resumes to parse and review' : 'Upload the resume to parse and review', description: 'The existing resume parser and configured AI settings will prefill the candidate details. Nothing is saved by preview.', accept: '.pdf,.doc,.docx,.odt,.rtf,.txt', multiple: bulk, max: 50 })
  const files = Array.isArray(uploaded) ? uploaded : [uploaded]
  if (!files.length || files.length > 50) throw new Error('Choose from one to fifty resumes.')
  const parsing = posting?.enableResumeParsing !== false, drafts: RecruitmentResumeReviewedDraft[] = []
  const requirements = candidateDraftRequirements(form, Boolean(posting?.autoRunAts && parsing))
  for (const file of files) {
    const parsed = await inlineRequest(ctx, `Parsing ${file.name} with the configured resume parser…`, () => previewRecruitmentResume({ clientId: global ? 0 : ctx.clientId, positionId: job?.id || 0, jobPostingId: posting?.id || null, talentPoolOnly: global, enableParsing: parsing, file }), true)
    done(ctx)
    if (!parsed) return pending('Resume preview was paused. Your selected file and answers remain in the conversation.')
    const draft = await reviewResume(ctx, { ...parsed, file, skills: parsed.skills || [], certifications: parsed.certifications || [] }, parsing ? requirements : candidateDraftRequirements(null, false), parsing)
    if (draft) drafts.push(draft)
  }
  if (!drafts.length) return pending('All selected resumes were skipped. No candidate was created.')
  const sourceType = await ctx.ask<string>({ kind: 'choice', title: 'Where did these resumes come from?', initialValue: 'Direct Sourcing', choices: ['Direct Sourcing', 'Job Portal', 'Agency', 'Employee Referral', 'Internal Database'].map(value => choice(value, value)) })
  while (await review(ctx, 'Confirm final resume upload', [{ label: 'Client / job', value: global ? 'Global Resume Bank' : `${ctx.clientId} · ${job?.positionTitle}` }, { label: 'Posting / parser', value: `${posting?.publicTitle || 'Approved position / JD'} · ${parsing ? 'Configured parsing and AI review' : 'Manual review; parsing disabled by posting'}` }, { label: 'Source', value: sourceType }, ...drafts.map(draft => ({ label: draft.file.name, value: `${draft.firstName} ${draft.lastName} · ${draft.email || draft.phone}` }))], 'This creates or reuses candidates and applications using the existing reviewed-upload flow.') !== 'confirm') {
    const selected = await ctx.ask<number>({ kind: 'choice', title: 'Which reviewed resume should we edit?', choices: drafts.map((draft, index) => choice(index, draft.file.name)) })
    const draft = drafts[selected]
    if (!draft) continue
    const updated = await reviewResume(ctx, draft, parsing ? requirements : candidateDraftRequirements(null, false), parsing)
    if (updated) drafts[selected] = updated
    else drafts.splice(selected, 1)
    if (!drafts.length) return pending('All selected resumes were skipped. No candidate was created.')
  }
  const result = await inlineRequest(ctx, 'Saving reviewed resumes…', () => intakeRecruitmentResumes({ clientId: global ? 0 : ctx.clientId, positionId: job?.id || 0, jobPostingId: posting?.id || null, talentPoolOnly: global, sourceType, forceUpload: !parsing, deferAtsScoring: bulk, files: drafts.map(draft => draft.file), drafts }, progress => ctx.status(`${progress.completedFiles}/${progress.totalFiles} resumes · ${progress.phase} · ${progress.percent}%`)))
  done(ctx)
  if (!result) return pending('The upload outcome could not be confirmed. Check the saved candidates before retrying; no upload was automatically repeated.')
  const failed = result.items.filter(item => !item.success)
  failed.forEach(item => ctx.say(`${item.fileName}: ${item.error || 'Needs review'}`, 'error'))
  return { message: `${result.imported} resume(s) saved · ${failed.length} failed · ${result.needsReview} need review.`, pending: failed.length > 0 || result.needsReview > 0, patch: global ? clearedPerson : { ...agenticResumeReceiptContext(result, ctx.clientId), positionId: job?.id, jobPostingId: posting?.id || 0 } }
}

async function applicationWorkflow(ctx: Context): Promise<InlineWorkflowResult> {
  const candidates = (await getCandidates('', '', ctx.clientId)).filter(row => row.clientId === ctx.clientId && row.profileStatus === 'Active' && row.consentStatus !== 'Revoked' && (!row.retentionUntil || Date.parse(row.retentionUntil) >= Date.now()))
  const candidate = await pick(ctx, candidates, ctx.context.candidateId, row => row.id, row => `${row.candidateName} · ${row.candidateCode}`, 'Which candidate should be linked to a job?')
  const job = await pick(ctx, await positions(ctx), ctx.context.positionId, row => row.id, row => `${row.positionCode} · ${row.positionTitle}`, 'Which open position should this candidate apply to?')
  const existing = (await getApplications({ clientId: ctx.clientId, candidateId: candidate.id })).find(row => row.clientId === ctx.clientId && row.positionId === job.id && row.applicationType === 'Application')
  if (existing) return { message: `${existing.applicationCode} is already linked to this candidate and job.`, patch: agenticApplicationContext(existing) }
  const sourceType = await ctx.ask<string>({ kind: 'choice', title: 'What is the application source?', choices: ['Direct', 'Employee Referral', 'Consultant', 'Vendor', 'Job Portal'].map(value => choice(value, value)) })
  ctx.say(`${candidate.candidateName} · ${candidate.candidateCode} → ${job.positionTitle} · ${job.positionCode}`)
  const draft = await fields(ctx, 'Review the candidate application', { candidateId: candidate.id, positionId: job.id, sourceType }, [{ key: 'sourceType', question: { kind: 'choice', title: 'Application source', choices: ['Direct', 'Employee Referral', 'Consultant', 'Vendor', 'Job Portal'].map(value => choice(value, value)) } }])
  ctx.say(`${candidate.candidateName} → ${job.positionTitle}`)
  const saved = await inlineRequest(ctx, 'Saving candidate application…', () => createApplication(draft))
  done(ctx)
  return saved ? { message: saved.pipelineWarning || `Application ${saved.applicationCode} saved.`, patch: agenticApplicationContext(saved), pending: Boolean(saved.pipelineWarning) } : pending('Application save was not confirmed. Check existing applications before retrying.')
}

async function screeningWorkflow(ctx: Context): Promise<InlineWorkflowResult> {
  const row = await application(ctx)
  const canManage = has(ctx) && ctx.permissions.some(code => ['settings.manage', 'recruitment.manage'].includes(code))
  const action = await ctx.ask<string>({ kind: 'choice', title: `How would you like to screen ${row.candidateName}?`, choices: [choice('review', 'Review current ATS evidence'), ...(canManage ? [choice('score', 'Run the configured ATS engine'), choice('eligibility', 'Review eligibility evidence'), choice('override', 'Record a score override')] : [])] })
  if (action === 'score') {
    if (!row.resumeId || row.resumeAvailable === false) return pending('A current resume is required. Upload its replacement before running ATS.', agenticApplicationContext(row))
    if (await review(ctx, 'Run ATS for this application?', [{ label: 'Candidate', value: row.candidateName }, { label: 'Job', value: row.positionTitle }]) !== 'confirm') return screeningWorkflow(ctx)
    const scored = await inlineRequest(ctx, 'Running the configured ATS and AI scoring engine…', async () => { const result = await scoreApplication(row.id); return { ...result, data: result.ok ? { status: result.status } : null } })
    done(ctx)
    if (!scored || scored.status === 202) return pending('ATS remains queued or could not be confirmed. The saved scoring request was not submitted again.', agenticApplicationContext(row))
  } else if (action === 'eligibility') return eligibilityWorkflow(ctx, row)
  const detail = await getCandidate(row.candidateId)
  const score = detail?.scores.find(item => item.applicationId === row.id && item.isCurrent)
  if (action === 'override') {
    if (!score) return pending('Run the current ATS assessment before overriding its score.', agenticApplicationContext(row))
    const values = await collect(ctx, { score: score.overrideScore ?? score.totalScore, reason: '' }, [{ key: 'score', question: { ...numeric('What score should be recorded?', undefined, true, 100), precision: 2 } }, { key: 'reason', question: text('What is the evidence or business reason for this override?', true, 1000) }])
    const saved = await inlineRequest(ctx, 'Saving the reviewed score override…', () => overrideApplicationScore(score.id, values.score, values.reason))
    done(ctx)
    if (!saved) return pending('The score override could not be confirmed.', agenticApplicationContext(row))
  }
  const fresh = await getCandidate(row.candidateId), current = fresh?.applications.find(item => item.id === row.id)
  const assessment = fresh?.scores.find(item => item.applicationId === row.id && item.isCurrent)
  await ctx.ask({ kind: 'review', title: 'Review the saved ATS assessment', rows: [{ label: 'Candidate / job', value: `${row.candidateName} · ${row.positionTitle}` }, { label: 'Score / cutoff', value: `${current?.atsScore ?? 'Not scored'} / ${current?.atsShortlistThreshold || 60}` }, { label: 'Eligibility', value: current?.eligibilityStatus || current?.scoreStatus }, { label: 'Reasons', value: current?.eligibilityReasons || [] }, { label: 'ATS evidence', value: assessment?.evidence || [] }, { label: 'Score components', value: assessment?.components || [] }, { label: 'AI assessment', value: assessment ? { provider: assessment.aiProvider, model: assessment.aiModel, status: assessment.aiAnalysisStatus, score: assessment.aiScore, explanation: assessment.explanationText } : 'No saved assessment' }], description: 'The review preserves the existing eligibility and stage rules.', choices: [choice('confirm', 'Finish reviewing the saved assessment')] })
  return { message: `ATS reviewed: ${current?.eligibilityStatus || current?.scoreStatus || 'Not assessed'} · ${current?.atsScore ?? 'No score'}.`, patch: agenticApplicationContext(current || row), pending: !current || !recruitmentEligibility(current).isEligible || current.atsScore == null || current.atsScore < (current.atsShortlistThreshold || 60) }
}

async function evidenceNote(ctx: Context, title: string, initialValue = '') {
  for (;;) { const note = await ctx.ask<string>({ ...text(title, true, 400), initialValue }); if (note.trim().length >= 8) return note.trim(); ctx.say('Add at least eight characters of supporting evidence.', 'error'); initialValue = note }
}
async function eligibilityWorkflow(ctx: Context, row: RecruitmentCandidateApplication): Promise<InlineWorkflowResult> {
  const current = await inlineRequest(ctx, 'Loading the current eligibility assessment…', () => getJsonResult<EligibilityReviewContext | null>(`/api/recruitment/applications/${row.id}/eligibility-review`, null, { loader: false, toast: false }), true)
  done(ctx)
  if (!current || !current.scoreId || current.scoreIsStale) return pending('The resume or JD changed, or no current assessment exists. Run ATS before reviewing evidence.', agenticApplicationContext(row))
  const selected = await ctx.ask<string[]>({ kind: 'multi', title: 'Which eligibility requirements would you like to review?', description: current.reasons.join('\n'), required: false, choices: current.items.filter(item => item.canReview || item.canWaive).map(item => choice(item.key, item.requirement, `${item.status}: ${item.evidence}`)) })
  const decisions: EligibilityReviewDecision[] = []
  for (const key of selected) {
    const item = current.items.find(item => item.key === key && (item.canReview || item.canWaive))
    if (!item) continue
    const decision = await ctx.ask<EligibilityReviewDecision['decision']>({ kind: 'choice', title: item.requirement, description: item.evidence, initialValue: item.review?.decision || 'Pending', choices: [...(item.canReview ? [choice('Verified', 'Verified with evidence'), choice('NotMet', 'Requirement not met'), choice('Pending', 'Keep pending')] : []), ...(item.canWaive ? [choice('Waived', 'Approve a specific exception')] : [])] })
    const note = decision === 'Pending' ? item.review?.note || '' : await evidenceNote(ctx, 'What evidence supports this requirement decision?', item.review?.note || '')
    decisions.push({ key, decision, note })
  }
  const verifyExperience = await ctx.ask<string>({ kind: 'choice', title: 'Would you like to record verified total experience?', description: `JD: ${current.requiredExperienceRange || 'No minimum'} · Parsed months: ${current.parsedExperienceMonths ?? 'Unknown'}`, choices: [choice('keep', 'Keep the saved experience evidence'), choice('verify', 'Record verified experience'), choice('clear', 'Clear the previous experience verification')] })
  let verifiedExperienceMonths = current.verifiedExperienceMonths ?? null, experienceEvidence = current.experienceEvidence, experienceChanged = verifyExperience !== 'keep'
  if (verifyExperience === 'verify') { verifiedExperienceMonths = await ctx.ask<number>({ ...numeric('Verified experience in months', undefined, true, 960), precision: 0, initialValue: current.verifiedExperienceMonths ?? current.parsedExperienceMonths }); experienceEvidence = await evidenceNote(ctx, 'Which dates or documents establish that experience?', current.experienceEvidence) }
  if (verifyExperience === 'clear') verifiedExperienceMonths = null
  if (!decisions.length && verifyExperience === 'keep') return { message: 'Eligibility evidence reviewed; no changes were requested.', patch: agenticApplicationContext(row), pending: current.eligibilityStatus !== 'Eligible' }
  while (await review(ctx, 'Review eligibility evidence before saving', [{ label: 'Decisions', value: decisions }, { label: 'Verified experience in months', value: verifiedExperienceMonths }, { label: 'Experience evidence', value: experienceEvidence }]) !== 'confirm') {
    const key = await ctx.ask<string>({ kind: 'choice', title: 'Which evidence should we correct?', choices: [...decisions.map(item => choice(item.key, current.items.find(source => source.key === item.key)?.requirement || item.key)), choice('experience', 'Verified experience')] })
    if (key === 'experience') { const months = await ctx.ask<unknown>({ ...numeric('Verified experience in months', undefined, false, 960), precision: 0, initialValue: verifiedExperienceMonths }); verifiedExperienceMonths = months === '' || months == null ? null : Number(months); experienceEvidence = await evidenceNote(ctx, 'Experience evidence', experienceEvidence); experienceChanged = true }
    else {
      const item = decisions.find(item => item.key === key), source = current.items.find(item => item.key === key)
      if (item && source) { item.decision = await ctx.ask({ kind: 'choice', title: source.requirement, initialValue: item.decision, choices: [...(source.canReview ? ['Verified', 'NotMet', 'Pending'].map(value => choice(value, value)) : []), ...(source.canWaive ? [choice('Waived', 'Approve a specific exception')] : [])] }); item.note = item.decision === 'Pending' ? item.note : await evidenceNote(ctx, 'Supporting evidence', item.note) }
    }
  }
  const request: SaveEligibilityReview = { expectedResumeId: current.resumeId, expectedScoreId: current.scoreId, requirementsHash: current.requirementsHash, decisions, experienceChanged, verifiedExperienceMonths, experienceEvidence, runAtsOnly: false }
  const saved = await inlineRequest(ctx, 'Saving evidence and recalculating ATS…', () => postJson(`/api/recruitment/applications/${row.id}/eligibility-review`, request, null as { review: EligibilityReviewContext; scoringError: string } | null, { loader: false, toast: false, timeoutMs: 180000 }))
  done(ctx)
  return saved ? { message: saved.scoringError ? `Evidence saved. ${saved.scoringError}` : `Eligibility review saved: ${saved.review.eligibilityStatus}.`, patch: agenticApplicationContext(row), pending: Boolean(saved.scoringError) || saved.review.eligibilityStatus !== 'Eligible' } : pending('Review save could not be confirmed. Reload the assessment before retrying.', agenticApplicationContext(row))
}

type Schedule = {
  timeZoneId: string; start: string; duration: number; mode: string; destination: string; panels: number[]; approver: number
  invite: string; roundCode: string; interviewType: string; status: string
}
function panelIds(row: RecruitmentInterview) {
  if (row.panelUserIds?.length) return row.panelUserIds
  try { return (JSON.parse(row.panelUserIdsJson || '[]') as unknown[]).map(Number).filter(id => Number.isSafeInteger(id) && id > 0) } catch { return [] }
}
export function inlineInterviewEnd(start: string, durationMinutes: number) {
  // HTML datetime values are wall-clock values in the separately selected zone,
  // matching the native date-picker payload. Do not convert them to browser UTC.
  const value = start.slice(0, 19), milliseconds = Date.parse(`${value}Z`)
  if (!Number.isFinite(milliseconds) || !Number.isFinite(durationMinutes) || durationMinutes <= 0) throw new Error('A valid start and positive duration are required.')
  return new Date(milliseconds + durationMinutes * 60000).toISOString().slice(0, 19)
}
async function scheduleDetails(ctx: Context, app: RecruitmentCandidateApplication, configuration: RecruitmentInterviewSchedulingContext, users: WorkflowApprover[], existing?: RecruitmentInterview, defaults?: Schedule): Promise<Schedule> {
  if (!existing && configuration.roundPlan && !configuration.roundPlan.rounds.some(round => round.canSchedule)) throw new Error(configuration.roundPlan.complete ? 'All configured interview rounds have already cleared.' : 'Complete the active interview round before scheduling another.')
  if (!users.length) throw new Error('No authorized panel or decision-approver users are available.')
  ctx.say(`${app.candidateName} · ${app.positionTitle}${configuration.pipelineStageName ? ` · ${configuration.pipelineStageName}` : ''}`)
  const suggested = new Date(Date.now() + 86400000); suggested.setHours(10, 0, 0, 0)
  const start = existing?.scheduledStart?.slice(0, 19) || `${suggested.getFullYear()}-${String(suggested.getMonth() + 1).padStart(2, '0')}-${String(suggested.getDate()).padStart(2, '0')}T10:00:00`
  const canReschedule = !existing || !configuration.isPipelineManaged || configuration.allowReschedule
  const fixedRound = !configuration.settingsMissing && configuration.isPipelineManaged
  const minimumPanelCount = Math.max(1, configuration.minimumPanelCount || 1)
  const initial: Schedule = defaults || { timeZoneId: existing?.timeZoneId || configuration.timeZoneId || 'Asia/Kolkata', start, duration: existing ? Math.max(configuration.defaultDurationMinutes || 1, (Date.parse(existing.scheduledEnd) - Date.parse(existing.scheduledStart)) / 60000) : configuration.defaultDurationMinutes || 60, mode: existing?.mode || 'Virtual', destination: existing?.locationOrLink || '', panels: existing ? panelIds(existing) : [], approver: existing?.decisionApproverUserId || 0, invite: 'no', roundCode: existing?.roundCode || configuration.roundCode || '', interviewType: existing?.interviewType || configuration.interviewType || 'Panel', status: existing?.status || 'Scheduled' }
  const definitions: Field<Schedule>[] = [
    { key: 'timeZoneId', question: { kind: 'choice', title: 'Which time zone should the interview use?', choices: ['Asia/Kolkata', 'UTC'].map(value => choice(value, value)) } },
    ...(canReschedule ? [{ key: 'start' as const, question: { kind: 'datetime' as const, title: 'When should the interview start?', description: 'Enter the date and time in the selected interview time zone.' } }, { key: 'duration' as const, question: { kind: 'number' as const, title: 'Interview duration in minutes', min: Math.max(1, configuration.defaultDurationMinutes || 1), max: 1440, precision: 0 } }] : []),
    { key: 'mode', question: { kind: 'choice', title: 'How will the interview take place?', choices: ['Virtual', 'Face-to-Face', 'Telephonic'].map(value => choice(value, value)) } },
    { key: 'panels', question: { kind: 'multi', title: `Who is on the panel? Choose at least ${minimumPanelCount}.`, choices: users.map(row => choice(row.id, `${row.displayName} · ${row.email}`)) } },
    { key: 'approver', question: { kind: 'choice', title: 'Who will record the final interview decision?', choices: users.map(row => choice(row.id, `${row.displayName} · ${row.email}`)) } },
    { key: 'invite', question: { kind: 'choice', title: 'Should the candidate and panel receive the interview invitation?', choices: [choice('no', 'Save the schedule without emailing'), choice('yes', 'Save and send invitations')] } },
    { key: 'destination', question: text('What meeting link, location or contact should be used?', false, 2000) },
    ...(!fixedRound ? [{ key: 'roundCode' as const, question: text('What is the interview round name?', true, 120) }, { key: 'interviewType' as const, question: { kind: 'choice' as const, title: 'Which interview type is this?', choices: ['Technical', 'HR', 'Managerial', 'Client', 'Panel'].map(value => choice(value, value)) } }] : []),
    ...(existing ? [{ key: 'status' as const, question: { kind: 'choice' as const, title: 'What is the schedule status?', choices: ['Scheduled', 'Rescheduled', 'Cancelled', 'No Show'].map(value => choice(value, value)) } }] : []),
  ]
  let draft = defaults ? await fields(ctx, `Review schedule · ${app.candidateName}`, { ...initial, panels: [...initial.panels] }, definitions) : await collect(ctx, initial, definitions)
  for (;;) {
    draft.panels = [...new Set(draft.panels.map(Number))].filter(id => users.some(user => user.id === id))
    if (draft.panels.length < minimumPanelCount) { ctx.say(`This round requires at least ${minimumPanelCount} panel member(s).`, 'error'); draft.panels = await ctx.ask({ ...definitions.find(field => field.key === 'panels')!.question, initialValue: draft.panels }); continue }
    if (!users.some(user => user.id === draft.approver)) throw new Error('Choose an available decision approver.')
    if (draft.invite === 'yes' && !draft.destination.trim()) { draft.destination = await ctx.ask({ ...text('Add the meeting link or location before emailing invitations.', true, 2000), initialValue: draft.destination }); continue }
    inlineInterviewEnd(draft.start, draft.duration)
    return draft
  }
}
function schedulePayload(app: RecruitmentCandidateApplication, draft: Schedule, existing?: RecruitmentInterview) {
  return { id: existing?.id || 0, applicationId: app.id, roundCode: draft.roundCode, interviewType: draft.interviewType, scheduledStart: draft.start, scheduledEnd: inlineInterviewEnd(draft.start, draft.duration), mode: draft.mode, locationOrLink: draft.destination, decisionApproverUserId: draft.approver, status: draft.status, result: existing?.result || 'Pending', overallFeedback: existing?.overallFeedback || '', overallScore: existing?.overallScore || 0, panelUserIds: draft.panels, timeZoneId: draft.timeZoneId }
}
async function scheduleWorkflow(ctx: Context): Promise<InlineWorkflowResult> {
  if (!has(ctx, 'recruitment.interview.schedule')) throw new Error('Interview scheduling permission is required.')
  const currentInterviews = (await getInterviews()).filter(row => row.clientId === ctx.clientId)
  const existing = currentInterviews.find(row => row.id === ctx.context.interviewId && !['Completed', 'Cancelled', 'No Show'].includes(row.status))
  const all = (await getApplications({ clientId: ctx.clientId })).filter(row => row.clientId === ctx.clientId && row.applicationType === 'Application')
  const app = existing ? all.find(row => row.id === existing.applicationId) : await pick(ctx, all.filter(row => interviewReady(row, currentInterviews)), ctx.context.applicationId, row => row.id, row => `${row.candidateName} · ${row.positionTitle}`, 'Who should we schedule?')
  if (!app) throw new Error('The interview application is not available in this client.')
  const configuration = await getInterviewSchedulingContext(app.id)
  if (!configuration) return pending('The existing interview configuration could not be loaded. No interview was saved.', agenticApplicationContext(app))
  const users = (await getEmployeeManagerUsers()).filter(row => row.clientId == null || row.clientId === ctx.clientId)
  const draft = await scheduleDetails(ctx, app, configuration, users, existing)
  const saved = await inlineRequest(ctx, 'Saving the reviewed interview…', () => saveInterview(schedulePayload(app, draft, existing)))
  done(ctx)
  if (!saved) return pending('Interview save could not be confirmed. Review saved interviews before retrying.', agenticApplicationContext(app))
  if (draft.invite === 'yes' && ['Scheduled', 'Rescheduled'].includes(saved.status)) {
    const sent = await inlineRequest(ctx, 'Sending the confirmed interview invitations…', () => sendInterviewInvite(saved.id))
    done(ctx)
    if (!sent) return pending('Interview saved; invitation delivery could not be confirmed. The schedule was not created again.', { ...agenticApplicationContext(app), interviewId: saved.id })
  }
  return { message: `Interview ${saved.roundCode} saved: ${saved.status}${draft.invite === 'yes' ? '; invitation request sent.' : '.'}`, patch: { ...agenticApplicationContext(app), interviewId: saved.id }, pending: !['Scheduled', 'Rescheduled'].includes(saved.status) }
}

export function inlineFeedbackWeightedScore(competencies: RecruitmentInterview['competencies'], values: Map<number, number>, points: boolean) {
  const selected = competencies.filter(row => values.has(row.id)), weight = selected.reduce((sum, row) => sum + Number(row.weightPercent || 0), 0)
  if (!weight) return 0
  return Number((points ? selected.reduce((sum, row) => sum + values.get(row.id)!, 0) * 100 / weight : selected.reduce((sum, row) => sum + values.get(row.id)! * Number(row.weightPercent || 0), 0) / weight).toFixed(2))
}
async function feedbackWorkflow(ctx: Context): Promise<InlineWorkflowResult> {
  const row = await interview(ctx, item => !['Cancelled', 'No Show'].includes(item.status))
  const savedFeedback = await getInterviewFeedback(row.id)
  const adminPanel = ctx.user?.clientId == null && Boolean(ctx.user?.roles.includes('super_admin'))
  const users = adminPanel ? await getEmployeeManagerUsers() : []
  const availableIds = panelIds(row).filter(id => adminPanel || id === ctx.user?.id)
  await ctx.ask({ kind: 'review', title: `Saved panel evidence · ${row.candidateName}`, rows: savedFeedback.filter(item => adminPanel || item.panelUserId === ctx.user?.id).map(item => ({ label: item.panelUserName, value: { recommendation: item.recommendation, score: item.overallScore, comments: item.comments, competencies: item.competencyScores } })), choices: [choice('confirm', 'Continue')] })
  if (row.status === 'Completed' || !availableIds.length) return pending('Saved feedback reviewed. This interview is read-only for the current user.', { interviewId: row.id, applicationId: row.applicationId })
  const panel = await ctx.ask<number>({ kind: 'choice', title: 'Whose panel feedback are you recording?', choices: availableIds.map(id => choice(id, users.find(user => user.id === id)?.displayName || `Panel user ${id}`)) })
  const existing = savedFeedback.find(item => item.panelUserId === panel), draft: Record<string, unknown> = {}, definitions: Field<Record<string, unknown>>[] = []
  for (const competency of row.competencies || []) {
    const previous = existing?.competencyScores.find(item => item.interviewStageCompetencyId === competency.id)
    const scoreKey = `score:${competency.id}`, noteKey = `note:${competency.id}`
    draft[scoreKey] = previous?.score ?? null; draft[noteKey] = previous?.comments || ''
    definitions.push({ key: scoreKey, question: { ...numeric(`${competency.competencyName} score`, undefined, row.feedbackRequired, row.scoreInputMode === 'Points' ? competency.weightPercent : 100), precision: 2 } }, { key: noteKey, question: text(`Evidence for ${competency.competencyName}`, false, 2000) })
  }
  if (!row.competencies?.length) { draft.overall = existing?.overallScore ?? null; definitions.push({ key: 'overall', question: numeric('Overall interview score', undefined, true, 100) }) }
  draft.recommendation = existing?.recommendation || ''; draft.comments = existing?.comments || ''
  definitions.push({ key: 'recommendation', question: { kind: 'choice', title: 'What is your panel recommendation?', choices: ['Strong Hire', 'Hire', 'On Hold', 'No Hire', 'Strong No Hire'].map(value => choice(value, value)) } }, { key: 'comments', question: text('What evidence supports your recommendation?', true, 4000) })
  const reviewed = await collect(ctx, draft, definitions), scores = new Map<number, number>()
  for (const competency of row.competencies || []) { const value = reviewed[`score:${competency.id}`]; if (value !== '' && value != null) scores.set(competency.id, Number(value)) }
  if (row.competencies?.length && !scores.size) return pending('At least one configured competency score is required. No feedback was saved.', { interviewId: row.id, applicationId: row.applicationId })
  const overallScore = row.competencies?.length ? inlineFeedbackWeightedScore(row.competencies, scores, row.scoreInputMode === 'Points') : Number(reviewed.overall)
  ctx.say(`Calculated panel score: ${overallScore}/100. This records panel evidence; the saved decision approver records the final result.`)
  const result = await inlineRequest(ctx, 'Saving reviewed panel feedback…', () => saveInterviewFeedback(row.id, { panelUserId: panel, overallScore, recommendation: String(reviewed.recommendation), comments: String(reviewed.comments), competencyScoresJson: '{}', competencyScores: [...scores].map(([id, score]) => ({ interviewStageCompetencyId: id, score, comments: String(reviewed[`note:${id}`] || '') })) }))
  done(ctx)
  return result ? { message: 'Panel feedback saved. Other panel submissions and the final decision retain their existing requirements.', patch: { interviewId: row.id, applicationId: row.applicationId } } : pending('Panel feedback save was not confirmed.', { interviewId: row.id, applicationId: row.applicationId })
}

async function decisionWorkflow(ctx: Context): Promise<InlineWorkflowResult> {
  const row = await interview(ctx, item => item.canRecordDecision === true && !['Completed', 'Cancelled', 'No Show'].includes(item.status))
  const feedback = await getInterviewFeedback(row.id)
  await ctx.ask({ kind: 'review', title: `Review final decision evidence · ${row.candidateName}`, rows: [{ label: 'Interview', value: `${row.roundCode} · ${row.positionTitle}` }, { label: 'Panel feedback', value: feedback }, { label: 'Saved aggregate score', value: row.overallScore }, { label: 'Current approver', value: row.decisionApproverName }], choices: [choice('confirm', 'Continue to my decision')] })
  const values = await collect(ctx, { result: '', overallFeedback: row.overallFeedback || '' }, [{ key: 'result', question: { kind: 'choice', title: 'What final interview result do you want to record?', choices: [choice('Selected', 'Select candidate'), choice('Rejected', 'Reject candidate'), choice('On Hold', 'Keep on hold')] } }, { key: 'overallFeedback', question: text('What is the final decision summary?', true, 4000) }])
  const fresh = (await getInterviews()).find(item => item.id === row.id && item.clientId === ctx.clientId)
  if (!fresh?.canRecordDecision || fresh.status === 'Completed' || fresh.decisionApproverUserId !== row.decisionApproverUserId) return pending('Decision access or the interview status changed. Reload the current evidence before recording a result.', { interviewId: row.id, applicationId: row.applicationId })
  const saved = await inlineRequest(ctx, 'Recording the reviewed interview result…', () => saveInterview({ ...fresh, panelUserIds: panelIds(fresh), status: 'Completed', result: values.result, overallFeedback: values.overallFeedback }))
  done(ctx)
  return saved ? { message: `Interview result saved: ${saved.result}.`, patch: { interviewId: saved.id, applicationId: saved.applicationId }, pending: saved.result !== 'Selected' } : pending('Final decision save was not confirmed.', { interviewId: row.id, applicationId: row.applicationId })
}

async function bulkAtsWorkflow(ctx: Context): Promise<InlineWorkflowResult> {
  if (ctx.user?.clientId != null || !ctx.permissions.some(permission => ['settings.manage', 'recruitment.manage'].includes(permission))) throw new Error('Administrative Resume Bank matching access is required.')
  const job = await pick(ctx, (await positions(ctx)).filter(row => row.jobDescriptionStatus === 'Approved' || row.latestJobDescriptionVersionId), ctx.context.positionId, row => row.id, row => `${row.positionCode} · ${row.positionTitle}`, 'Which approved job should the Resume Bank match?')
  const scopeQuestion: InlineQuestion = { kind: 'choice', title: 'Which resumes should be matched?', choices: [choice('all', 'The complete authorized Resume Bank'), choice('selected', 'Choose specific candidates')] }
  let scope = await ctx.ask<string>(scopeQuestion)
  let candidateIds: number[] = []
  if (scope === 'selected') {
    const candidates = await getGlobalTalentPoolCandidates()
    const selected = await ctx.ask<number[]>({ kind: 'multi', title: 'Select the Resume Bank candidates to score', choices: candidates.map(row => choice(row.id, `${row.candidateName} · ${row.candidateCode}`)) })
    candidateIds = [...new Set(selected)].filter(id => candidates.some(row => row.id === id))
    if (!candidateIds.length) return pending('No resumes were selected. No ATS request was sent.')
  }
  while (await review(ctx, 'Confirm bulk ATS matching', [{ label: 'Job', value: `${job.positionCode} · ${job.positionTitle}` }, { label: 'Resume scope', value: candidateIds.length ? `${candidateIds.length} explicitly selected candidates` : 'Complete authorized Resume Bank' }], 'This uses the existing ATS and configured AI engine. Matches still need recruiter review before selection.') !== 'confirm') {
    scope = await ctx.ask<string>({ ...scopeQuestion, initialValue: scope })
    if (scope === 'all') candidateIds = []
    else {
      const candidates = await getGlobalTalentPoolCandidates()
      const selected = await ctx.ask<number[]>({ kind: 'multi', title: 'Adjust the Resume Bank candidate selection', initialValue: candidateIds, choices: candidates.map(row => choice(row.id, `${row.candidateName} · ${row.candidateCode}`)) })
      candidateIds = [...new Set(selected)].filter(id => candidates.some(row => row.id === id))
      if (!candidateIds.length) return pending('No resumes were selected. No ATS request was sent.')
    }
  }
  const result = await inlineRequest(ctx, 'Submitting the reviewed bulk ATS request…', () => runTalentPoolMatch(job.id, candidateIds))
  done(ctx)
  return result ? { message: `${result.scored} scored · ${result.queued} queued · ${result.skipped} skipped.${result.warnings.length ? ` ${result.warnings.join(' ')}` : ''}`, patch: { ...clearedPerson, positionId: job.id }, pending: true } : pending('Bulk ATS outcome could not be confirmed. Review saved matches before resubmitting.', { ...clearedPerson, positionId: job.id })
}

async function bulkReturnWorkflow(ctx: Context): Promise<InlineWorkflowResult> {
  if (!ctx.permissions.some(permission => ['settings.manage', 'recruitment.manage'].includes(permission))) throw new Error('Recruitment management permission is required.')
  const rows = (await getApplications({ clientId: ctx.clientId })).filter(row => row.clientId === ctx.clientId && /reject|withdraw/i.test(`${row.currentStage} ${row.currentStatus}`) && !row.isInGlobalTalentPool)
  if (!rows.length) return pending('No rejected applications are available to return to the Resume Bank.')
  let selected = await ctx.ask<number[]>({ kind: 'multi', title: 'Which rejected candidates should return to the Resume Bank?', choices: rows.map(row => choice(row.id, `${row.candidateName} · ${row.applicationCode} · ${row.positionTitle}`)) })
  for (;;) {
    selected = [...new Set(selected)].filter(id => rows.some(row => row.id === id))
    if (!selected.length) return pending('No candidates were selected. No records changed.')
    if (await review(ctx, 'Review the selected candidate return', selected.map(id => ({ label: rows.find(row => row.id === id)!.applicationCode, value: rows.find(row => row.id === id)!.candidateName })), 'Their existing job applications and pipeline history will remain linked.') === 'confirm') break
    selected = await ctx.ask({ kind: 'multi', title: 'Adjust the candidate selection', initialValue: selected, choices: rows.map(row => choice(row.id, `${row.candidateName} · ${row.applicationCode}`)) })
  }
  let moved = 0, failed = 0
  for (let start = 0; start < selected.length; start += 500) {
    const batch = selected.slice(start, start + 500)
    const result = await inlineRequest(ctx, `Returning selected candidates ${start + 1}–${start + batch.length} to the Resume Bank…`, () => moveApplicationsToGlobalTalentPool(batch))
    done(ctx)
    if (!result) return pending(`${moved} candidate(s) confirmed moved; the next ${batch.length} could not be confirmed. Check existing records before retrying.`, clearedPerson)
    moved += result.moved; failed += result.failed
    result.errors.forEach(error => ctx.say(error, 'error'))
  }
  return { message: `${moved} candidates moved · ${failed} failed. Existing application history is retained.`, patch: clearedPerson, pending: failed > 0 }
}

async function bulkInterviewWorkflow(ctx: Context): Promise<InlineWorkflowResult> {
  if (!has(ctx, 'recruitment.interview.schedule')) throw new Error('Interview scheduling permission is required.')
  const savedInterviews = await getInterviews(), all = (await getApplications({ clientId: ctx.clientId })).filter(row => row.clientId === ctx.clientId && interviewReady(row, savedInterviews))
  const jobs = [...new Map(all.map(row => [row.positionId, row])).values()]
  const job = await pick(ctx, jobs, ctx.context.positionId, row => row.positionId, row => row.positionTitle, 'Which job needs batch interviews?')
  const available = all.filter(row => row.positionId === job.positionId)
  const ids = await ctx.ask<number[]>({ kind: 'multi', title: 'Choose the candidates to schedule together', description: 'Only selected candidates will be scheduled. You can review and change each candidate’s slot before saving.', choices: available.map(row => choice(row.id, `${row.candidateName} · ${row.applicationCode}`)) })
  const selected = available.filter(row => ids.includes(row.id))
  if (!selected.length) return pending('No interview candidates were selected.')
  const users = (await getEmployeeManagerUsers()).filter(row => row.clientId == null || row.clientId === ctx.clientId), configurations = new Map<number, RecruitmentInterviewSchedulingContext>()
  for (const row of selected) { const configuration = await getInterviewSchedulingContext(row.id); if (!configuration) return pending(`The round configuration for ${row.candidateName} could not be loaded. No interviews were saved.`); configurations.set(row.id, configuration) }
  const first = selected[0], common = await scheduleDetails(ctx, first, configurations.get(first.id)!, users)
  const gap = await ctx.ask<number>({ kind: 'number', title: 'How many minutes should be kept between candidates?', initialValue: 15, min: 0, max: 1440, precision: 0 })
  const plans = new Map(selected.map((row, index) => [row.id, { ...common, panels: [...common.panels], start: index ? inlineInterviewEnd(common.start, index * (common.duration + gap)) : common.start, roundCode: configurations.get(row.id)!.roundCode || common.roundCode, interviewType: configurations.get(row.id)!.interviewType || common.interviewType }]))
  for (;;) {
    if (await review(ctx, 'Review every selected interview slot', selected.map(row => ({ label: `${row.candidateName} · ${row.applicationCode}`, value: plans.get(row.id) })), 'Scheduling and invitation requests run only after you confirm. Existing stage and round rules remain enforced.') === 'confirm') break
    const id = await ctx.ask<number>({ kind: 'choice', title: 'Which candidate slot should we change?', choices: selected.map(row => choice(row.id, row.candidateName)) })
    const row = selected.find(row => row.id === id)
    if (row) plans.set(id, await scheduleDetails(ctx, row, configurations.get(id)!, users, undefined, plans.get(id)))
  }
  let scheduled = 0, invited = 0
  const errors: string[] = []
  for (const row of selected) {
    if (!ctx.alive()) break
    ctx.status(`Scheduling ${row.candidateName} · ${scheduled}/${selected.length} saved`)
    try {
      if (!/interview/i.test(row.currentStage || '')) {
        const transitions = (await getRecruitmentApplicationTransitions(row.id)).filter(route => /interview/i.test(`${route.toStageCode} ${route.outcomeCode} ${route.actionLabel}`) && !/reject/i.test(route.outcomeCode))
        const transition = transitions.length === 1 ? transitions[0] : await pick(ctx, transitions, undefined, route => route.id, route => route.actionLabel, `Which configured interview transition applies to ${row.candidateName}?`)
        if (!transition) throw new Error('No interview transition is configured for this candidate.')
        const moved = await inlineOperation(ctx, `Advance application ${row.id} via transition ${transition.id}`, () => transitionRecruitmentApplicationSilently(row.id, transition.id, 'Selected for reviewed bulk interview scheduling.'))
        if (!moved.ok) throw new Error(moved.error || 'Candidate stage could not advance.')
      }
      const configuration = await getInterviewSchedulingContext(row.id), draft = plans.get(row.id)!
      if (!configuration || draft.panels.length < Math.max(1, configuration.minimumPanelCount || 1) || configuration.roundPlan && !configuration.roundPlan.rounds.some(round => round.canSchedule)) throw new Error('The current round requirements changed. Review this candidate separately.')
      if (!configuration.settingsMissing && (configuration.roundCode !== draft.roundCode || configuration.interviewType !== draft.interviewType)) throw new Error('The configured interview round changed after review. Reload this candidate’s slot.')
      const saved = await inlineOperation(ctx, `Save interview for application ${row.id}: ${draft.roundCode || 'current round'}`, () => saveInterviewBatchItem(schedulePayload(row, draft)))
      if (!saved.ok || !saved.data) throw new Error(saved.error || 'Interview save could not be confirmed. Check saved interviews before retrying.')
      scheduled++
      if (draft.invite === 'yes') { const sent = await inlineOperation(ctx, `Send interview invitations ${saved.data.id}`, () => sendInterviewInviteBatchItem(saved.data!.id)); if (!sent.ok) throw new Error(`Schedule saved; invite could not be confirmed: ${sent.error}`); invited++ }
    } catch (problem) { if (problem instanceof InlineWorkflowCancelled) throw problem; const message = `${row.candidateName}: ${problem instanceof Error ? problem.message : 'Needs review'}`; errors.push(message); ctx.say(message, 'error') }
  }
  done(ctx)
  return { message: `${scheduled}/${selected.length} interviews saved · ${invited} invitations sent · ${errors.length} need review. Successful schedules were not repeated.`, patch: { ...clearedPerson, positionId: job.positionId }, pending: errors.length > 0 }
}

/** Only the supplied chat engine collects inputs; no route, drawer or native form is opened. */
export async function runRecruitmentCandidateWorkflow(taskId: string, ctx: Context): Promise<InlineWorkflowResult> {
  if (!ctx.clientId) throw new Error('Select a client before starting this task.')
  if (!ctx.alive()) throw new Error('The conversation was paused.')
  if (['application', 'screening'].includes(taskId) && !has(ctx, 'recruitment.candidate.manage')) throw new Error('Candidate management permission is required.')
  if (taskId === 'resumes' || taskId === 'bulk-resume-bank') return resumeWorkflow(ctx, taskId === 'bulk-resume-bank')
  if (taskId === 'application') return applicationWorkflow(ctx)
  if (taskId === 'screening') return screeningWorkflow(ctx)
  if (taskId === 'interview') return scheduleWorkflow(ctx)
  if (taskId === 'feedback') return feedbackWorkflow(ctx)
  if (taskId === 'interview-decision') return decisionWorkflow(ctx)
  if (taskId === 'bulk-ats') return bulkAtsWorkflow(ctx)
  if (taskId === 'bulk-interviews') return bulkInterviewWorkflow(ctx)
  if (taskId === 'bulk-candidate-return') return bulkReturnWorkflow(ctx)
  throw new Error('This candidate task is not registered in the inline conversation.')
}
