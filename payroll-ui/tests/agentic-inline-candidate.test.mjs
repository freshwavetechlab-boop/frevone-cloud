import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const evaluate = (path, dependencies = {}) => {
  const exports = {}, source = ts.transpileModule(readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  new Function('exports', 'require', source)(exports, name => dependencies[name] || {}); return exports
}
const flow = evaluate('components/agentic/inlineWorkflow.ts'), eligibility = evaluate('utils/recruitmentEligibility.ts')
const interviewRules = evaluate('services/recruitmentInterviewEligibility.ts', { '../utils/recruitmentEligibility': eligibility })
const receipt = evaluate('utils/agenticTalentContext.ts'), requirements = evaluate('services/recruitmentCandidateRequirements.ts')
const app = (extra = {}) => ({ id: 7, clientId: 55, candidateId: 1, candidateName: 'Synthetic Person', candidateCode: 'C1', applicationCode: 'APP7', positionId: 9, positionTitle: 'Research officer', applicationType: 'Application', currentStage: 'Interview', currentStatus: 'Active', resumeId: 4, resumeAvailable: true, eligibilityStatus: 'Eligible', atsScore: 80, atsShortlistThreshold: 60, isInterviewReady: true, ...extra })
const round = (extra = {}) => ({ id: 70, clientId: 55, applicationId: 7, candidateName: 'Synthetic Person', roundCode: 'Technical', interviewType: 'Panel', status: 'Scheduled', result: 'Pending', canRecordDecision: true, decisionApproverUserId: 10, panelUserIds: [10], scheduledStart: '2026-12-01T10:00:00', scheduledEnd: '2026-12-01T11:00:00', mode: 'Virtual', timeZoneId: 'Asia/Kolkata', overallScore: 80, competencies: [], ...extra })
const config = { applicationId: 7, roundCode: 'Technical', interviewType: 'Panel', isPipelineManaged: true, settingsMissing: false, minimumPanelCount: 1, defaultDurationMinutes: 60, timeZoneId: 'Asia/Kolkata', allowReschedule: true, roundPlan: { rounds: [{ canSchedule: true }] } }
const parseResult = { previewToken: 'source-proof', aiReviewStatus: 'Accepted', fileName: 'synthetic.txt', firstName: 'Synthetic', lastName: 'Person', email: 'fixture@example.test', phone: '', address: 'Delhi', currentTitle: 'Research officer', currentCompany: 'Synthetic organization', totalExperienceMonths: 24, highestQualification: 'BSc', noticePeriodDays: 0, currentCtc: null, expectedCtc: 600000, skills: ['C#'], certifications: [], parsingStatus: 'Parsed' }

function fixture({ answer, service = {}, applications = [app()], interviews = [], candidates, context = {}, user, postings, allCandidates = [] } = {}) {
  const writes = [], questions = [], messages = [], reads = [], candidate = { id: 1, clientId: 55, candidateName: 'Synthetic Person', candidateCode: 'C1', profileStatus: 'Active', consentStatus: 'Granted' }
  const detail = { candidate, applications, scores: [{ id: 81, applicationId: 7, isCurrent: true, totalScore: 80, scoreStatus: 'Scored', evidence: [], components: [], aiAnalysisStatus: 'Completed', aiProvider: 'Configured', aiModel: 'Configured', explanationText: 'Saved assessment' }], resumes: [], interviews, offers: [], checklist: [] }
  const ok = data => Promise.resolve({ ok: true, data, status: 200 })
  const write = (name, result) => (...args) => { writes.push({ name, args }); return ok(typeof result === 'function' ? result(...args) : result) }
  const talent = {
    getApplications: async () => applications, getCandidates: async () => candidates || [candidate], getCandidate: async () => detail, getInterviews: async () => interviews, getInterviewSchedulingContext: async () => config, getInterviewFeedback: async () => [], getGlobalTalentPoolCandidates: async () => allCandidates,
    previewRecruitmentResume: write('previewRecruitmentResume', parseResult),
    intakeRecruitmentResumes: write('intakeRecruitmentResumes', request => ({ imported: request.files.length, needsReview: 0, items: request.files.map(file => ({ success: true, fileName: file.name, application: app() })) })),
    createApplication: write('createApplication', app()), scoreApplication: write('scoreApplication', null), overrideApplicationScore: write('overrideApplicationScore', {}),
    saveInterview: write('saveInterview', row => ({ ...round(), ...row, id: row.id || 70 })), saveInterviewBatchItem: write('saveInterviewBatchItem', row => ({ ...round(), ...row, id: 70 + row.applicationId })),
    sendInterviewInvite: write('sendInterviewInvite', { recipientCount: 2 }), sendInterviewInviteBatchItem: write('sendInterviewInviteBatchItem', { recipientCount: 2 }), saveInterviewFeedback: write('saveInterviewFeedback', { id: 90 }),
    runTalentPoolMatch: write('runTalentPoolMatch', { scored: 1, queued: 0, skipped: 0, warnings: [], matches: [] }),
    moveApplicationsToGlobalTalentPool: write('moveApplicationsToGlobalTalentPool', ids => ({ moved: ids.length, failed: 0, errors: [] })),
    ...service,
  }
  const assessment = { applicationId: 7, applicationCode: 'APP7', candidateName: 'Synthetic Person', resumeId: 4, scoreId: 81, requirementsHash: 'checked-proof', eligibilityStatus: 'NeedsReview', reasons: ['Qualification needs evidence'], experienceEvidence: '', items: [{ key: 'qualification', requirement: 'BSc', evidence: 'Resume says BSc', status: 'NeedsReview', canReview: true, canWaive: false }] }
  const module = evaluate('components/agentic/workflows/recruitmentCandidateWorkflow.ts', {
    '../inlineWorkflow': flow,
    '../../../services/recruitmentTalentService': talent,
    '../../../services/recruitmentService': { getRecruitmentOpenPositions: async () => [{ id: 9, clientId: 55, positionTitle: 'Research officer', positionCode: 'POS9', status: 'Open', jobDescriptionStatus: 'Approved' }, { id: 19, clientId: 70, status: 'Open' }] },
    '../../../services/settingsService': { getEmployeeManagerUsers: async () => { reads.push('manager-users'); return [{ id: 10, clientId: null, displayName: 'Synthetic panel', email: 'panel@example.test' }] } },
    '../../../services/recruitmentOrchestrationService': {
      getRecruitmentJobPostings: async () => postings || [{ id: 888, clientId: 55, positionId: 9, publicTitle: 'Research officer', status: 'Published', enableResumeParsing: true, autoRunAts: true, applicationFormVersionId: 99 }],
      getRecruitmentForms: async () => [{ id: 9, currentPublishedVersionId: 99 }],
      getRecruitmentForm: async () => ({ versions: [{ id: 99, status: 'Published', sections: [{ fields: [{ isActive: true, isRequired: true, semanticCodes: ['CURRENT_COMPANY'], fieldTypeCode: 'TEXT', label: 'Company' }] }] }] }),
      getRecruitmentApplicationTransitions: async () => [{ id: 21, toStageCode: 'Interview', outcomeCode: 'Interview', actionLabel: 'Continue to interview' }],
      transitionRecruitmentApplicationSilently: write('transitionRecruitmentApplicationSilently', app()),
    },
    '../../../services/apiClient': { getJsonResult: async () => ok(assessment), postJson: write('postJson', { review: { ...assessment, eligibilityStatus: 'Eligible' }, scoringError: '' }) },
    '../../../services/recruitmentCandidateRequirements': requirements, '../../../utils/agenticTalentContext': receipt, '../../../utils/recruitmentEligibility': eligibility, '../../../services/recruitmentInterviewEligibility': interviewRules,
  })
  const ctx = {
    clientId: 55, permissions: ['settings.manage'], context: { clientId: 55, positionId: 9, candidateId: 1, applicationId: 7, ...context }, user: user || { id: 10, clientId: null, roles: ['super_admin'] }, alive: () => true, status() {}, say: (message, tone) => messages.push({ message, tone }),
    async ask(question) {
      questions.push(question)
      let value = await answer?.(question, questions, writes)
      if (value === undefined) value = question.kind === 'review' ? question.choices?.[0]?.value || 'confirm'
        : question.kind === 'choice' ? question.choices?.some(option => option.value === question.initialValue) ? question.initialValue : question.choices?.[0]?.value
          : question.kind === 'multi' ? question.initialValue?.length ? question.initialValue : question.choices.map(option => option.value)
            : question.kind === 'file' ? new File(['synthetic resume'], 'synthetic.txt', { type: 'text/plain' })
              : question.kind === 'number' ? typeof question.initialValue === 'number' ? question.initialValue : Math.max(question.min || 0, 0)
                : question.kind === 'datetime' ? '2026-12-01T10:00:00' : question.initialValue || (question.required === false ? '' : 'Verified supporting evidence')
      const problem = flow.inlineQuestionProblem(question, value); assert.equal(problem, '', `${question.title}: ${problem}`)
      return value
    },
  }
  return { run: id => module.runRecruitmentCandidateWorkflow(id, ctx), writes, questions, messages, reads, module }
}

test('resume parser and AI prefill stay inside chat; edited draft keeps proof, zeros and nullable amounts', async () => {
  let edited = false
  const view = fixture({ answer(question) {
    if (question.title === 'Review parsed resume · synthetic.txt' && !edited) { edited = true; return 'edit' }
    if (question.title === 'Which parsed field should we correct?') return 'firstName'
    if (question.title === 'First name') return 'Corrected'
  } })
  const result = await view.run('resumes')
  assert.deepEqual(view.writes.map(call => call.name), ['previewRecruitmentResume', 'intakeRecruitmentResumes'])
  const preview = view.writes[0].args[0], saved = view.writes[1].args[0]
  assert.equal(preview.enableParsing, true); assert.equal(preview.jobPostingId, 888)
  assert.equal(saved.drafts[0].firstName, 'Corrected'); assert.equal(saved.drafts[0].previewToken, 'source-proof'); assert.equal(saved.drafts[0].noticePeriodDays, 0); assert.equal(saved.drafts[0].currentCtc, null)
  assert.ok(view.questions.some(question => question.description?.includes('AI review: Accepted')))
  assert.equal(result.patch.applicationId, 7)
})

test('closed or foreign posting cannot supply old parser flags or form identity', async () => {
  const view = fixture({ context: { jobPostingId: 777 }, postings: [{ id: 777, clientId: 55, positionId: 9, status: 'Closed', enableResumeParsing: false, applicationFormVersionId: 777 }, { id: 888, clientId: 55, positionId: 9, status: 'Published', enableResumeParsing: true }] })
  await view.run('resumes'); assert.equal(view.writes[0].args[0].enableParsing, true); assert.equal(view.writes[0].args[0].jobPostingId, 888)
})

test('existing application is reused without creating another record', async () => {
  const view = fixture(); const result = await view.run('application')
  assert.equal(view.writes.length, 0); assert.equal(result.patch.applicationId, 7); assert.match(result.message, /already linked/)
})

test('ATS uses the configured existing scorer and reports queued results honestly', async () => {
  let calls = 0
  const view = fixture({ answer: question => question.title.startsWith('How would you like') ? 'score' : undefined, service: { scoreApplication: async () => { calls++; return { ok: true, status: 202, data: null } } } })
  const result = await view.run('screening')
  assert.equal(calls, 1); assert.equal(result.pending, true); assert.match(result.message, /queued/)
})

test('eligibility evidence preserves native resume/score proof and requirement hash', async () => {
  const view = fixture({ answer: question => question.title.startsWith('How would you like') ? 'eligibility' : question.title === 'BSc' ? 'Verified' : question.title.includes('record verified total experience') ? 'keep' : undefined })
  await view.run('screening')
  const saved = view.writes.find(call => call.name === 'postJson')
  assert.equal(saved.args[0], '/api/recruitment/applications/7/eligibility-review')
  assert.deepEqual(saved.args[1].decisions, [{ key: 'qualification', decision: 'Verified', note: 'Verified supporting evidence' }])
  assert.equal(saved.args[1].expectedResumeId, 4); assert.equal(saved.args[1].expectedScoreId, 81); assert.equal(saved.args[1].requirementsHash, 'checked-proof')
})

test('chat scheduling collects panel/approver/time and explicitly sends invites only after save', async () => {
  const view = fixture({ answer: question => question.title.includes('receive the interview invitation') ? 'yes' : question.title.startsWith('What meeting') ? 'https://meeting.example.test/interview' : undefined })
  const result = await view.run('interview')
  assert.deepEqual(view.writes.map(call => call.name), ['saveInterview', 'sendInterviewInvite'])
  const draft = view.writes[0].args[0]
  assert.equal(draft.applicationId, 7); assert.deepEqual(draft.panelUserIds, [10]); assert.equal(draft.decisionApproverUserId, 10)
  assert.equal(draft.scheduledStart, '2026-12-01T10:00:00'); assert.equal(draft.scheduledEnd, '2026-12-01T11:00:00'); assert.equal(draft.timeZoneId, 'Asia/Kolkata')
  assert.equal(view.writes[1].args[0], 70); assert.equal(result.patch.interviewId, 70)
})

test('weighted panel feedback uses real entered scores and avoids HR-only user lookup for assigned panel', async () => {
  const competencies = [{ id: 1, competencyName: 'Technical', weightPercent: 60 }, { id: 2, competencyName: 'Communication', weightPercent: 40 }]
  const view = fixture({ interviews: [round({ competencies, feedbackRequired: true })], user: { id: 10, clientId: 55, roles: [] }, answer: question => question.title === 'Technical score' ? 80 : question.title === 'Communication score' ? 60 : undefined })
  await view.run('feedback')
  const saved = view.writes.find(call => call.name === 'saveInterviewFeedback')
  assert.equal(saved.args[1].overallScore, 72); assert.equal(saved.args[1].competencyScores.length, 2); assert.deepEqual(view.reads, [])
})

test('final decision is unavailable without the native canRecordDecision grant', async () => {
  const view = fixture({ interviews: [round({ canRecordDecision: false })] })
  await assert.rejects(view.run('interview-decision'), /No authorized, eligible/); assert.equal(view.writes.length, 0)
})

test('bulk interviews retain actual partial counts and never replay the successful candidate', async () => {
  const payloads = [], view = fixture({ applications: [app(), app({ id: 8, candidateId: 2, candidateName: 'Second synthetic' })], service: { saveInterviewBatchItem: async payload => { payloads.push(payload); return payload.applicationId === 8 ? { ok: false, error: 'Native readiness changed.' } : { ok: true, data: round({ id: 77 }) } } } })
  const result = await view.run('bulk-interviews')
  assert.deepEqual(payloads.map(row => row.applicationId), [7, 8]); assert.equal(payloads[1].scheduledStart, '2026-12-01T11:15:00')
  assert.match(result.message, /1\/2 interviews saved/); assert.equal(result.pending, true)
})

test('bulk rejected-candidate return chunks the existing500-rowAPI without silently dropping selected records', async () => {
  const applications = Array.from({ length: 501 }, (_, index) => app({ id: index + 1, currentStage: 'Rejected', candidateName: `Synthetic ${index + 1}` }))
  const view = fixture({ applications }); const result = await view.run('bulk-candidate-return')
  assert.deepEqual(view.writes.map(call => call.args[0].length), [500, 1]); assert.match(result.message, /501 candidates moved/)
})

test('bulk ATS preserves explicit Resume Bank selection and approved scoped job', async () => {
  const view = fixture({ allCandidates: [{ id: 1, candidateName: 'Synthetic A', candidateCode: 'A' }, { id: 2, candidateName: 'Synthetic B', candidateCode: 'B' }], answer: question => question.title === 'Which resumes should be matched?' ? 'selected' : question.kind === 'multi' ? [2] : undefined })
  await view.run('bulk-ats')
  assert.deepEqual(view.writes.find(call => call.name === 'runTalentPoolMatch').args, [9, [2]])
})

test('wall-clock arithmetic and native points scoring retain exact calculation semantics', () => {
  const { module } = fixture()
  assert.equal(module.inlineInterviewEnd('2026-12-31T23:30:00', 60), '2027-01-01T00:30:00')
  assert.equal(module.inlineFeedbackWeightedScore([{ id: 1, weightPercent: 5 }, { id: 2, weightPercent: 5 }], new Map([[1, 4], [2, 3]]), true), 70)
})

test('an unconfirmed application save keeps reviewed answers and never replays the mutation', async () => {
  let attempts = 0
  const view = fixture({ applications: [], service: { createApplication: async () => { attempts++; return { ok: false, error: 'Request timed out; saved outcome unknown.', status: 0 } } } })
  const result = await view.run('application')
  assert.equal(attempts, 1); assert.equal(result.pending, true)
  assert.ok(view.questions.some(question => question.kind === 'review' && question.rows.some(row => row.value === 'Direct')))
  assert.ok(view.questions.some(question => question.choices?.some(option => option.value === 'pause')))
})

test('changed decision authority cannot submit an old reviewed interview result', async () => {
  let reads = 0
  const view = fixture({ service: { getInterviews: async () => [round({ canRecordDecision: ++reads === 1 })] } })
  const result = await view.run('interview-decision')
  assert.equal(result.pending, true); assert.equal(view.writes.length, 0); assert.match(result.message, /access.*changed/)
})

test('editing bulk ATS review retains selected candidate IDs before final confirmation', async () => {
  let reviewed = false
  const view = fixture({ allCandidates: [{ id: 1, candidateName: 'Synthetic A', candidateCode: 'A' }, { id: 2, candidateName: 'Synthetic B', candidateCode: 'B' }], answer(question) {
    if (question.title === 'Which resumes should be matched?') return 'selected'
    if (question.title === 'Select the Resume Bank candidates to score') return [2]
    if (question.title === 'Confirm bulk ATS matching' && !reviewed) { reviewed = true; return 'edit' }
    if (question.title === 'Adjust the Resume Bank candidate selection') { assert.deepEqual(question.initialValue, [2]); return [2] }
  } })
  await view.run('bulk-ats')
  assert.deepEqual(view.writes.find(call => call.name === 'runTalentPoolMatch').args, [9, [2]])
})
