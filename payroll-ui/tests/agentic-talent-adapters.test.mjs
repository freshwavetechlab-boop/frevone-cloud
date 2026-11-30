import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const load = (path, require = () => ({})) => {
  const source = ts.transpileModule(readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
  const exports = {}; new Function('exports', 'require', source)(exports, require); return exports
}
const contextHelpers = load('utils/agenticTalentContext.ts')
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'Fragment' }
const walk = (node, predicate) => Array.isArray(node) ? node.flatMap(child => walk(child, predicate)) : node?.props ? [...(predicate(node.props, node) ? [node.props] : []), ...['children', 'action', 'footer'].flatMap(key => walk(node.props[key], predicate))] : []
const label = node => Array.isArray(node) ? node.map(label).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : label(node?.props?.children || '')
const app = (extra = {}) => ({ id: 7, clientId: 55, candidateId: 1, candidateName: 'Synthetic Person', candidateCode: 'SYN1', applicationCode: 'APP7', positionId: 9, positionTitle: 'Research officer', candidateEmail: 'fixture@example.test', candidatePhone: '', applicationType: 'Application', currentStage: 'Interview', resumeId: 4, resumeAvailable: true, atsScore: 80, eligibilityStatus: 'Eligible', scoreStatus: 'Scored', atsShortlistThreshold: 60, isInterviewReady: true, ...extra })
const offer = (extra = {}) => ({ id: 30, clientId: 55, applicationId: 7, candidateName: 'Synthetic Person', positionTitle: 'Research officer', offerNumber: 'OFFER30', status: 'Draft', offerLetterAttachmentPublicId: 'offer-pdf', proposedJoiningDate: '2026-12-01', offeredCtc: 600000, currency: 'INR', ...extra })

function mount({ mode = 'applications', negotiationMode = false, applications = [app()], offers = [offer()], interviews = [], permissions = ['settings.manage'], failSave = false } = {}) {
  const candidate = { id: 1, clientId: 55, candidateCode: 'SYN1', candidateName: 'Synthetic Person', email: 'fixture@example.test', profileStatus: 'Active', consentStatus: 'Granted', expectedCtc: 600000 }
  const detail = { candidate, applications, resumes: [], skills: [], experience: [], education: [], certifications: [], scores: [], interviews, offers, checklist: [{ id: 2, mandatory: true, status: 'Pending', checklistName: 'Proof', applicationId: 7 }], activity: [] }
  const calls = [], completed = [], canceled = [], questions = [], adapters = new Map(), slots = []
  let tree, cursor = 0, effects = [], dirty = true, active = '', choices = [], context = { clientId: 55 }, offerRows = offers, refresh, positionReads = 0
  let positionRows = [{ id: 9, clientId: 55, positionCode: 'POS9', positionTitle: 'Research officer', status: 'Open' }]
  const different = (a, b) => !a || !b || a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]))
  const hooks = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], value => { const next = typeof value === 'function' ? value(slots[i]) : value; if (!Object.is(next, slots[i])) { slots[i] = next; dirty = true } }] },
    useEffect(fn, deps) { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) { const old = slots[i]; slots[i] = { deps, cleanup: old?.cleanup }; effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = fn() }) } },
    useMemo(fn, deps) { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value },
    useCallback(fn, deps) { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) slots[i] = { deps, value: fn }; return slots[i].value },
  }
  const ok = data => Promise.resolve({ ok: true, data })
  const record = (name, result) => (...args) => { calls.push({ name, args }); return failSave ? Promise.resolve({ ok: false, error: 'Native validation failed.' }) : ok(typeof result === 'function' ? result(...args) : result) }
  const talent = {
    getCandidates: () => ok().then(() => [candidate]), getApplications: async () => applications, getInterviews: async () => interviews, getOffers: async () => offerRows,
    getCandidate: async () => ({ ...detail, offers: offerRows }),
    getOfferReleaseIntent: async () => ({ ok: true, data: { requiresApproval: true } }),
    createApplication: record('createApplication', app()), saveOffer: record('saveOffer', offer()), scoreApplication: record('scoreApplication', null),
    previewEmployeeConversion: record('previewEmployeeConversion', { identity: { blockingReasons: [], changes: [] }, customFields: [] }), convertCandidateToEmployee: record('convertCandidateToEmployee', { employeeCode: 'SYN-EMP1' }),
    updateOfferStatus: record('updateOfferStatus', offer({ status: 'Pending Approval' })),
    moveApplicationsToGlobalTalentPool: record('moveApplicationsToGlobalTalentPool', { moved: 1, failed: 0, errors: [] }),
    generateOfferLetter: record('generateOfferLetter', offer()),
  }
  const user = { id: 10, clientId: null, permissions, roles: ['super_admin'] }
  const component = load('components/RecruitmentTalentWorkspace.tsx', name => {
    if (name === 'react') return hooks
    if (name === 'react/jsx-runtime') return jsx
    if (name === 'react-router-dom') return { useNavigate: () => () => {}, useLocation: () => ({ pathname: '/recruitment/applications', search: '' }) }
    if (name === './AuthGate') return { useAuthSession: () => ({ user }) }
    if (name === './ToastProvider') return { useToast: () => () => {} }
    if (name === '../hooks/useRecruitmentPreferences') return { useRecruitmentView: () => 'Cards', useRecruitmentPreference: (_, initial) => hooks.useState(initial) }
    if (name === '../hooks/useRecruitmentRefresh') return { useRecruitmentRefresh(_, callback) { refresh = callback } }
    if (name === './agentic/RecruitmentAgenticContext') return { useRecruitmentAgenticTask: config => {
      adapters.set(config.id, config)
      return { active: active === config.id, context, choose: async question => { questions.push(question); return choices.shift() ?? null }, complete: (message, patch, options) => { if (active === config.id) completed.push({ id: config.id, message, patch, options }) }, cancel: () => { if (active === config.id) canceled.push(config.id) } }
    } }
    if (name === '../utils/agenticTalentContext') return contextHelpers
    if (name === '../utils/requisitionAccess') return { hasRecruitmentPermission: (_, ...required) => permissions.includes('settings.manage') || permissions.includes('recruitment.manage') || required.some(permission => permissions.includes(permission)) }
    if (name === '../utils/recruitmentEligibility') return { recruitmentEligibility: row => ({ status: 'eligible', isEligible: true, showScore: row.atsScore != null }), isRecruitmentPipelineCandidate: () => true }
    if (name === '../services/recruitmentInterviewEligibility') return { interviewReady: row => row.isInterviewReady }
    if (name === '../utils/recruitmentOfferLists') return { allRecruitmentOffers: native => native }
    if (name === '../utils/apiDateTime') return { formatApiDateTime: value => value || '' }
    if (name === '../utils/recruitmentCandidateTerms') return { candidateTermText: () => '' }
    if (name === '../services/recruitmentTalentService') return talent
    if (name === '../services/recruitmentService') return { getRecruitmentOpenPositions: async () => { positionReads++; return positionRows } }
    if (name === '../services/payrollService') return { getClients: async () => [{ id: 55, name: 'Synthetic client' }] }
    if (name === '../services/settingsService') return { getWorkLocations: async () => [], getEmployeeManagerUsers: async () => [] }
    if (name === '../services/attachmentService') return { getEntityAttachments: async () => [] }
    if (name === '../services/internalInterviewService') return { getInternalInterviewCapabilities: async () => ({ enabled: false }) }
    if (name === '../hooks/useOfferDocumentRequests') return { useOfferDocumentRequests: () => ({ ready: true, fields: [], documentRequests: [] }) }
    if (name === '../hooks/useRecruitmentMailComposer') return { useRecruitmentMailComposer: () => ({ ready: true, capture: () => ({}) }) }
    if (name === './SearchSelect') return { __esModule: true, default: name, selectOptions: rows => rows }
    if (name === 'antd' || name === '@ant-design/icons') return new Proxy({}, { get: (_, key) => String(key) })
    return { __esModule: true, default: name }
  }).default
  const render = () => { let count = 0; do { dirty = false; cursor = 0; effects = []; tree = component({ mode, initialClientId: 55, negotiationMode }); effects.forEach(fn => fn()); if (++count > 30) throw Error('Talent fixture did not settle') } while (dirty) }
  const flush = async () => { for (let i = 0; i < 14; i++) { await Promise.resolve(); render() } }
  render()
  return { calls, completed, canceled, questions, adapters, flush, render,
    one: predicate => walk(tree, predicate)[0],
    child: suffix => walk(tree, (_, node) => String(node.type).endsWith(suffix))[0],
    async run(id, selected = {}, answers = []) { active = id; context = { clientId: 55, ...selected }; choices = answers; await flush(); assert.equal(adapters.get(id).enabled, true, `${id} enabled`); await adapters.get(id).run(context); await flush() },
    setOffers: rows => { offerRows = rows },
    setPositions: rows => { positionRows = rows },
    positionReads: () => positionReads,
    refresh: async (safe = () => true) => { await refresh(safe); await flush() },
  }
}

test('chat completion refresh reloads authorized vacancy choices and ignores unsafe late responses', async () => {
  const view = mount(); await view.flush()
  view.setPositions([{ id: 10, clientId: 55, positionCode: 'POS10', positionTitle: 'New approved role', status: 'Open' }])
  await view.refresh(() => false)
  await view.run('resumes', { positionId: 9 }, ['single'])
  assert.equal(view.child('./RecruitmentResumeIntake').initialPositionId, 9)
  await view.child('./RecruitmentResumeIntake').onClose(); await view.flush()
  await view.refresh()
  await view.run('resumes', { positionId: 10 }, ['single'])
  assert.equal(view.child('./RecruitmentResumeIntake').initialPositionId, 10)
})

test('panel-only interview refresh never calls the HR vacancy endpoint', async () => {
  const view = mount({ mode: 'interviews', permissions: ['recruitment.interview.feedback'] }); await view.flush(); await view.refresh()
  assert.equal(view.positionReads(), 0)
})

test('carried records require an exact authorized client and positive ID', () => {
  const rows = [app(), app({ id: 8, clientId: 70 })]
  assert.equal(contextHelpers.agenticContextRow(rows, 7, 55)?.id, 7)
  assert.equal(contextHelpers.agenticContextRow(rows, undefined, 55), undefined)
  assert.equal(contextHelpers.agenticContextRow(rows, 8, 55), undefined)
  assert.equal(contextHelpers.agenticContextRow(rows, 7, 0), undefined)
})

test('bulk resume receipt clears earlier person selection and never chooses first candidate', () => {
  const receipt = { items: [{ success: true, application: app() }, { success: true, application: app({ id: 8, candidateId: 2 }) }] }
  assert.equal(contextHelpers.agenticResumeReceiptContext(receipt, 55).applicationId, 0)
  assert.equal(contextHelpers.agenticResumeReceiptContext({ items: receipt.items.slice(0, 1) }, 55).applicationId, 7)
  assert.equal(contextHelpers.agenticResumeReceiptContext(receipt, 70).candidateId, 0)
})

test('resume task opens the existing scoped parser/review and only completed final upload produces receipt', async () => {
  const view = mount(); await view.run('resumes', { positionId: 9 }, ['bulk'])
  const intake = view.child('./RecruitmentResumeIntake')
  assert.equal(intake.open, true); assert.equal(intake.initialClientId, 55); assert.equal(intake.initialPositionId, 9); assert.equal(intake.initialMode, 'bulk')
  assert.equal(view.calls.length, 0); assert.equal(view.completed.length, 0)
  await intake.onCompleted({ imported: 1, totalFiles: 1, items: [{ success: true, application: app() }] })
  assert.equal(view.completed[0].patch.applicationId, 7)
})

test('native application save remains explicit and failed validation never completes the task', async () => {
  for (const failSave of [false, true]) {
    const view = mount({ failSave }); await view.run('application', { candidateId: 1, positionId: 9 })
    assert.equal(view.calls.length, 0)
    const editor = view.one(props => props.title === 'Add application')
    await editor.onSubmit(); await view.flush()
    assert.equal(view.calls[0].name, 'createApplication'); assert.equal(view.calls[0].args[0].candidateId, 1)
    assert.equal(view.completed.length, failSave ? 0 : 1)
  }
})

test('changing vacancy drops an old posting and bulk upload never carries the previous person forward', async () => {
  const view = mount(); await view.run('resumes', { positionId: 88, jobPostingId: 888, candidateId: 99, applicationId: 999 }, [9, 'bulk'])
  const intake = view.child('./RecruitmentResumeIntake')
  assert.equal(intake.initialPositionId, 9); assert.equal(intake.initialJobPostingId, null)
  await intake.onCompleted({ imported: 2, totalFiles: 2, items: [{ success: true, application: app() }, { success: true, application: app({ id: 8, candidateId: 2 }) }] })
  assert.deepEqual(view.completed[0].patch, { clientId: 55, candidateId: 0, applicationId: 0, interviewId: 0, offerId: 0, rosterId: 0, positionId: 9 })
})

test('partial resume success keeps its native result review open without marking all files complete', async () => {
  const view = mount(); await view.run('resumes', { positionId: 9 }, ['bulk'])
  await view.child('./RecruitmentResumeIntake').onCompleted({ imported: 1, totalFiles: 2, items: [{ success: true, application: app() }, { success: false, error: 'Native identity review needed.' }] })
  assert.equal(view.completed.length, 0); await view.flush(); assert.equal(view.child('./RecruitmentResumeIntake').open, true)
})

test('ATS uses the existing scorer before opening evidence review and return does not approve eligibility', async () => {
  const view = mount(); await view.run('screening', { applicationId: 7 }, ['score'])
  assert.deepEqual(view.calls.map(call => call.name), ['scoreApplication'])
  assert.equal(view.completed.length, 0)
  await view.one(props => props['data-testid'] === 'agentic-talent-finish-review').onClick()
  assert.match(view.completed[0].message, /Eligibility: Eligible/)
  assert.equal(view.completed[0].patch.applicationId, 7)
})

test('interview opens native scheduling and completes only with actual saved interview ID', async () => {
  const view = mount({ mode: 'interviews' }); await view.run('interview', { applicationId: 7 })
  const editor = view.child('./RecruitmentInterviewEditor')
  assert.equal(editor.initialApplicationId, 7); assert.equal(view.completed.length, 0)
  await editor.onSaved({ id: 70, applicationId: 7 }); assert.equal(view.completed[0].patch.interviewId, 70)
})

test('decision uses only permitted interview and native selection editor', async () => {
  const row = { id: 70, applicationId: 7, clientId: 55, candidateName: 'Synthetic Person', roundCode: 'Technical', status: 'Scheduled', canRecordDecision: true }
  const view = mount({ mode: 'interviews', interviews: [row] }); await view.run('interview-decision', { interviewId: 70 }, ['Selected'])
  assert.equal(view.child('./RecruitmentInterviewEditor').initialDecision, 'Selected'); assert.equal(view.calls.length, 0)
  const denied = mount({ mode: 'interviews', interviews: [{ ...row, canRecordDecision: false }] })
  await assert.rejects(denied.run('interview-decision', { interviewId: 70 }), /No interview is ready/)
})

test('assigning an approver or linking an application cannot fabricate a saved interview decision', async () => {
  const row = { id: 70, applicationId: 7, clientId: 55, candidateName: 'Synthetic Person', roundCode: 'Technical', status: 'Scheduled', canRecordDecision: true }
  const view = mount({ mode: 'interviews', interviews: [row] }); await view.run('interview-decision', { interviewId: 70 }, ['Selected'])
  const editor = view.child('./RecruitmentInterviewEditor')
  await editor.onSaved(); await editor.onSaved(row)
  assert.equal(view.completed.length, 0)
  await editor.onSaved({ ...row, status: 'Completed', result: 'Rejected' })
  assert.match(view.completed[0].message, /Rejected/); assert.equal(view.completed[0].options.suggestNext, false)
})

test('offer adapter saves a native draft and leaves candidate release separate', async () => {
  const view = mount({ mode: 'offers' }); await view.run('offers', { applicationId: 7 })
  assert.equal(view.calls.length, 0)
  await view.one(props => props.title === 'Create offer').onSubmit(); await view.flush()
  assert.deepEqual(view.calls.map(call => call.name), ['saveOffer']); assert.equal(view.completed[0].patch.offerId, 30)
})

test('release uses original request/composer approval gate and reports pending approval accurately', async () => {
  const view = mount({ mode: 'offers' }); await view.run('offer-release', { offerId: 30 })
  assert.equal(view.calls.length, 0)
  // Fetch the native approval intent as the existing modal does.
  const release = view.one(props => props.title === 'Submit offer for approval')
  assert.ok(release)
  assert.equal(view.completed.length, 0)
  await release.onOk(); await view.flush()
  assert.equal(view.calls[0].name, 'updateOfferStatus')
  assert.match(view.completed[0].message, /pending approval/)
  assert.equal(view.completed[0].options.suggestNext, false)
})

test('document review reports outstanding requirements without completing checklist or approving it', async () => {
  const view = mount({ mode: 'offers' }); await view.run('documents', { applicationId: 7 })
  assert.equal(view.child('./EntityAttachmentPanel').entityId, 1)
  await view.one(props => props['data-testid'] === 'agentic-talent-finish-review').onClick()
  assert.match(view.completed[0].message, /1 mandatory checklist item/); assert.equal(view.calls.length, 0)
  assert.equal(view.completed[0].options.suggestNext, false)
})

test('onboarding keeps native transfer preview then explicit final conversion', async () => {
  const view = mount({ mode: 'offers', offers: [offer({ status: 'Accepted' })] }); await view.run('onboarding', { applicationId: 7 })
  let editor = view.one(props => props.title === 'Create employee')
  assert.equal(view.calls.length, 0); assert.equal(editor.submitText, 'Review transfer')
  await editor.onSubmit(); await view.flush(); assert.equal(view.calls[0].name, 'previewEmployeeConversion'); assert.equal(view.completed.length, 0)
  editor = view.one(props => props.title === 'Create employee'); assert.equal(editor.submitText, 'Confirm joining')
  await editor.onSubmit(); await view.flush(); assert.equal(view.calls[1].name, 'convertCandidateToEmployee'); assert.match(view.completed[0].message, /SYN-EMP1/)
})

test('negotiation mounts the same native modal trigger without saving agreed terms', async () => {
  const view = mount({ mode: 'offers', negotiationMode: true }); await view.run('negotiation', { applicationId: 7 })
  const native = view.one(props => props.applicationId === 7 && props.openRequest === 1)
  assert.equal(native.hideTrigger, true); assert.equal(view.calls.length, 0); assert.equal(view.completed.length, 0)
  await native.onSaved('rejected')
  assert.match(view.completed[0].message, /Candidate rejected/); assert.equal(view.completed[0].options.suggestNext, false)
})

test('final-offer review reuses actual approval control and reports pending state without advancing', async () => {
  const view = mount({ mode: 'offers', offers: [offer({ status: 'Accepted', finalApprovalStatus: 'Pending', canRequestFinalOffer: true })] }); await view.run('final-offer', { offerId: 30 })
  assert.ok(view.child('./FinalOfferActions'))
  const modal = view.one(props => props.title === 'Synthetic Person · Final offer')
  await modal.footer.props.onClick()
  assert.match(view.completed[0].message, /Approval: Pending/); assert.equal(view.completed[0].options.suggestNext, false)
  assert.equal(view.calls.length, 0)
})

test('bulk interviews require explicit checkbox selection and actual successful batch receipt', async () => {
  const view = mount({ mode: 'interviews' }); await view.run('bulk-interviews', { positionId: 9 })
  let modal = view.one(props => props.title === 'Select candidates for batch interviews')
  assert.equal(modal.open, true); assert.equal(modal.okButtonProps.disabled, true)
  assert.equal(view.calls.length, 0); assert.equal(view.child('./RecruitmentBatchInterviewEditor'), undefined)
  const grid = view.one(props => props.rows?.some(row => row.id === 7) && props.rowSelection)
  assert.deepEqual(grid.rowSelection.selectedRowKeys, [])
  grid.rowSelection.onChange([7, 999]); await view.flush()
  modal = view.one(props => props.title === 'Select candidates for batch interviews'); modal.onOk(); await view.flush()
  const native = view.child('./RecruitmentBatchInterviewEditor')
  assert.deepEqual(native.applications.map(row => row.id), [7]); assert.equal(view.calls.length, 0)
  await native.onSaved({ scheduled: 0, invited: 0, failed: 1 }); assert.equal(view.completed.length, 0)
  await native.onSaved({ scheduled: 1, invited: 1, failed: 0 }); assert.match(view.completed[0].message, /1 interview.*1 invitation/)
})

test('bulk candidate return reuses native move handler only for explicitly selected rejected rows', async () => {
  const view = mount({ applications: [app({ currentStage: 'Rejected' }), app({ id: 8, candidateId: 2, currentStage: 'Interview' })] })
  await view.run('bulk-candidate-return')
  let modal = view.one(props => props.title === 'Return selected candidates to Resume Bank')
  assert.equal(modal.open, true); assert.equal(modal.okButtonProps.disabled, true); assert.equal(view.calls.length, 0)
  const grid = view.one(props => props.rows?.some(row => row.id === 7) && props.rowSelection)
  assert.deepEqual(grid.rows.map(row => row.id), [7]); grid.rowSelection.onChange([7, 8]); await view.flush()
  modal = view.one(props => props.title === 'Return selected candidates to Resume Bank'); await modal.onOk(); await view.flush()
  assert.equal(view.calls[0].name, 'moveApplicationsToGlobalTalentPool'); assert.deepEqual(view.calls[0].args[0], [7]); assert.match(view.completed[0].message, /1 selected candidate/)
})
