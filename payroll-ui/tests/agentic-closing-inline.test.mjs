import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url), ts = require('typescript')
const root = fileURLToPath(new URL('../src/', import.meta.url))
const ok = data => ({ ok: true, data, error: '', status: 200 })
function harness({ answer, service = {}, get, post, permissions = ['settings.manage'], context = {}, alive = () => true } = {}) {
  const calls = [], questions = [], messages = [], cache = new Map()
  const wrap = (name, fn) => async (...args) => { calls.push({ name, args }); return fn(...args) }
  const api = {
    getJsonResult: wrap('get', get || (async path => { throw new Error(`Unexpected GET ${path}`) })),
    postJson: wrap('post', post || (async path => { throw new Error(`Unexpected POST ${path}`) })),
  }
  const services = Object.fromEntries(Object.entries(service).map(([name, fn]) => [name, wrap(name, fn)]))
  const load = path => {
    const full = path.endsWith('.ts') ? path : `${path}.ts`
    if (cache.has(full)) return cache.get(full)
    const output = {}; cache.set(full, output)
    const code = ts.transpileModule(readFileSync(full, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
    new Function('exports', 'require', code)(output, name => {
      if (name.endsWith('/apiClient')) return api
      if (name.includes('/services/')) return services
      const local = resolve(dirname(full), name)
      if (existsSync(`${local}.ts`)) return load(local)
      return require(name)
    })
    return output
  }
  const module = load(resolve(root, 'components/agentic/workflows/recruitmentClosingWorkflow.ts'))
  const ctx = { clientId: 42, permissions, context: { clientId: 42, ...context }, alive, status() {}, say: (...args) => messages.push(args), ask: async q => { questions.push(q); const value = await answer(q, { calls, questions, messages }); const { inlineQuestionProblem } = load(resolve(root, 'components/agentic/inlineWorkflow.ts')); const problem = inlineQuestionProblem(q, value); assert.equal(problem, '', `${q.title}: ${problem}`); return value } }
  return { run: task => module.runRecruitmentClosingWorkflow(task, ctx), calls, questions, messages }
}
const app = (extra = {}) => ({ id: 11, candidateId: 21, candidateName: 'Synthetic Candidate', candidateCode: 'SYN21', clientId: 42, applicationType: 'Application', candidateEmail: 'synthetic@example.test', positionId: 31, positionTitle: 'Technician', currentStage: 'Offer Accepted', ...extra })
const offer = (extra = {}) => ({ id: 51, applicationId: 11, candidateName: 'Synthetic Candidate', clientId: 42, positionTitle: 'Technician', offerNumber: 'SYN-OFFER51', status: 'Draft', offeredCtc: 240000, currency: 'INR', proposedJoiningDate: '2026-12-01', offerLetterAttachmentPublicId: 'letter51', ...extra })
const joiningRow = (sourceType, id, extra = {}) => ({ sourceType, sourceId: id, offerId: sourceType === 'Offer' ? id : 0, rosterRowId: sourceType === 'Roster' ? id : undefined, applicationId: 11, candidateId: 21, candidateName: `${sourceType} Candidate`, candidateCode: `SYN-${sourceType}`, clientId: 42, offerStatus: 'Released', acceptanceRecorded: false, importStatus: 'Pending acceptance', issue: '', ...extra })
const standardAnswer = q => q.kind === 'review' ? q.choices?.[0]?.value || 'confirm' : q.kind === 'text' ? (q.initialValue || (q.required === false ? '' : 'Synthetic')) : q.kind === 'number' ? q.initialValue || q.min || 0 : q.kind === 'date' ? q.initialValue || (q.required === false ? '' : '2026-12-01') : q.kind === 'file' && q.required === false ? [] : q.kind === 'multi' ? q.initialValue?.length ? q.initialValue : [q.choices[0].value] : q.initialValue !== undefined ? q.initialValue : q.choices?.[0]?.value

test('inline joining preserves Offer/Roster identity namespaces and needs explicit reviewed acceptance', async () => {
  const h = harness({ service: {
    getRecruitmentJoiningCandidates: async () => ok([joiningRow('Offer', 7), joiningRow('Roster', 7), joiningRow('Offer', 8, { clientId: 99 })]),
    acceptRecruitmentJoiningOffers: async selection => { assert.deepEqual(selection, { clientId: 42, offerIds: [7], rosterRowIds: [7] }); return ok({ accepted: 1, alreadyAccepted: 0, review: 1, items: [{ candidateName: 'Offer Candidate', status: 'Accepted', message: 'Saved' }, { candidateName: 'Roster Candidate', status: 'Review', message: 'Needs correction' }] }) },
  }, answer(q, state) {
    assert.equal(state.calls.filter(call => call.name === 'acceptRecruitmentJoiningOffers').length, 0)
    if (q.title.startsWith('Record acceptance')) return 'bulk'
    if (q.kind === 'multi') { assert.equal(q.choices.length, 2); return ['offer:7', 'roster:7'] }
    return standardAnswer(q)
  } })
  const result = await h.run('joining')
  assert.equal(result.pending, true); assert.match(result.message, /1 accepted.*1 need review/)
  assert.equal(h.calls.filter(call => call.name === 'acceptRecruitmentJoiningOffers').length, 1)
})

test('inline roster onboarding imports released people without inventing acceptance', async () => {
  const h = harness({ service: {
    getRecruitmentJoiningCandidates: async (clientId, flag) => { assert.equal(flag, true); return ok([joiningRow('Roster', 7)]) },
    importRecruitmentJoiningCandidates: async selection => { assert.deepEqual(selection, { clientId: 42, offerIds: [], rosterRowIds: [7], importReleasedForEss: true }); return ok({ imported: 1, alreadyImported: 0, review: 0, items: [{ candidateName: 'Roster Candidate', employeeId: 70, employeeCode: 'SYN70', status: 'Imported', message: 'Created' }] }) },
  }, answer: standardAnswer })
  const result = await h.run('roster-onboarding')
  assert.equal(result.pending, false); assert.match(result.message, /Acceptance remains exactly as recorded/)
  assert.equal(h.calls.some(call => call.name === 'acceptRecruitmentJoiningOffers'), false)
})

test('conversion requires employee permission and runs preview/link re-preview before any final save', async () => {
  const denied = harness({ permissions: ['recruitment.manage'], answer: standardAnswer })
  assert.equal((await denied.run('onboarding')).pending, true); assert.equal(denied.calls.length, 0)
  let previews = 0
  const h = harness({ get: async path => path.includes('/applications?') ? ok([app()]) : path === '/api/work-locations' ? ok([{ id: 9, clientId: 42, isActive: true, name: 'Site A' }]) : ok({ candidate: { email: 'synthetic@example.test' }, applications: [app()], offers: [offer({ status: 'Accepted' })], checklist: [] }), service: {
    previewEmployeeConversion: async (id, data) => { previews++; if (previews === 2) assert.equal(data.existingEmployeeId, 99); return ok({ identity: { matchedEmployeeId: 99, matchedEmployeeCode: 'SYN99', matchedEmployeeName: 'Existing Synthetic', matchReasons: ['Same email'], blockingReasons: [], changes: [] }, customFields: [] }) },
    convertCandidateToEmployee: async (id, data) => { assert.equal(previews, 2); assert.equal(id, 11); assert.equal(data.existingEmployeeId, 99); assert.equal(data.employeeCode, 'SYN99'); return ok({ id: 99, employeeCode: 'SYN99' }) },
  }, answer(q, state) { assert.equal(state.calls.some(call => call.name === 'convertCandidateToEmployee'), false); return standardAnswer(q) } })
  const result = await h.run('onboarding')
  assert.match(result.message, /SYN99 onboarded/); assert.equal(previews, 2)
})

test('blocking identity never converts and keeps the workflow pending', async () => {
  const h = harness({ get: async path => path.includes('/applications?') ? ok([app()]) : path === '/api/work-locations' ? ok([]) : ok({ candidate: {}, applications: [app()], offers: [], checklist: [] }), service: {
    previewEmployeeConversion: async () => ok({ identity: { blockingReasons: ['Conflicting identity'], changes: [] }, customFields: [] }),
  }, answer: q => q.title.startsWith('These identity') ? 'pause' : standardAnswer(q) })
  assert.equal((await h.run('onboarding')).pending, true)
  assert.equal(h.calls.some(call => call.name === 'convertCandidateToEmployee'), false)
})

test('approval-required offer release retains document requests and never invokes email composer', async () => {
  const h = harness({ get: async () => ok([offer(), offer({ id: 52, clientId: 99 })]), service: {
    getOfferReleaseIntent: async () => ok({ requiresApproval: true, candidateEmail: 'synthetic@example.test', fileName: 'offer.pdf', fileSizeBytes: 50 }),
    getOfferDocumentRequestFields: async () => ok({ items: [{ fieldConfigurationId: 7, label: 'Resume', isRequired: true }] }),
    updateOfferStatus: async (...args) => { assert.deepEqual(args, [51, 'Pending Candidate', '', [{ fieldConfigurationId: 7, required: true }], null, true]); return ok(offer({ status: 'Pending Approval' })) },
  }, answer(q, state) { assert.equal(state.calls.some(call => call.name === 'updateOfferStatus'), false); if (q.title.startsWith('Which offer shall')) assert.equal(q.choices.length, 1); return standardAnswer(q) } })
  const result = await h.run('offer-release')
  assert.equal(result.pending, true); assert.match(result.message, /approval/)
  assert.equal(h.calls.some(call => call.name === 'getOfferMailCompose'), false)
})

test('direct offer release reuses mail validation, requested documents and expected approval guard', async () => {
  let invalidCc = true
  const h = harness({ get: async () => ok([offer()]), service: {
    getOfferReleaseIntent: async () => ok({ requiresApproval: false, candidateEmail: 'synthetic@example.test', fileName: 'offer.pdf', fileSizeBytes: 50 }),
    getOfferDocumentRequestFields: async () => ok({ items: [{ fieldConfigurationId: 7, label: 'Resume', isRequired: true }] }),
    getOfferMailCompose: async () => ok({ subject: 'Offer for {{candidateName}}', body: 'Please review your offer.', templates: [] }),
    updateOfferStatus: async (id, status, remarks, docs, compose, expected) => { assert.equal(expected, false); assert.deepEqual(compose.cc, ['cc@example.test']); assert.equal(compose.body, 'Please review your offer.'); return ok(offer({ status: 'Pending Candidate' })) },
  }, answer(q, state) { assert.equal(state.calls.some(call => call.name === 'updateOfferStatus'), false); if (q.title.startsWith('Any Cc')) { const result = invalidCc ? 'invalid-email' : 'cc@example.test'; invalidCc = false; return result } return standardAnswer(q) } })
  const result = await h.run('offer-release')
  assert.match(result.message, /Pending Candidate/); assert.equal(h.calls.filter(call => call.name === 'updateOfferStatus').length, 1)
  assert.ok(h.messages.some(([message]) => /valid email/.test(message)))
})

test('uncertain release has no automatic retry and gives no success receipt', async () => {
  const h = harness({ get: async () => ok([offer()]), service: {
    getOfferReleaseIntent: async () => ok({ requiresApproval: true, candidateEmail: '', fileName: 'offer.pdf', fileSizeBytes: 50 }),
    getOfferDocumentRequestFields: async () => ok({ items: [{ fieldConfigurationId: 7, label: 'Resume', isRequired: true }] }),
    updateOfferStatus: async () => ({ ok: false, error: 'Connection lost', status: 0 }),
  }, answer: standardAnswer })
  const result = await h.run('offer-release')
  assert.equal(result.pending, true); assert.match(result.message, /could not be confirmed/)
  assert.equal(h.calls.filter(call => call.name === 'updateOfferStatus').length, 1)
  const uncertain = h.questions.find(q => q.title.startsWith('The save could not'))
  assert.deepEqual(uncertain.choices.map(row => row.value), ['pause'])
})

test('manual offer release skips email composition, preserves documents and requires an explicit reviewed delivery mode', async () => {
  const h = harness({ get: async () => ok([offer()]), service: {
    getOfferReleaseIntent: async () => ok({ requiresApproval: false, candidateEmail: '', fileName: 'offer.pdf', fileSizeBytes: 50 }),
    getOfferDocumentRequestFields: async () => ok({ items: [{ fieldConfigurationId: 7, label: 'Educational Certificate', isRequired: true }] }),
    updateOfferStatus: async (...args) => { assert.deepEqual(args, [51, 'Pending Candidate', '', [{ fieldConfigurationId: 7, required: true }], null, false, 'Manual']); return ok(offer({ status: 'Pending Candidate' })) },
  }, answer(q) { if (q.title.startsWith('How should this reviewed offer')) return 'manual'; if (q.kind === 'review' && q.title.startsWith('Release this offer')) assert.deepEqual(q.rows.find(row => row.label === 'Documents').value, [{ Document: 'Educational Certificate', Required: true }]); return standardAnswer(q) } })
  const result = await h.run('offer-release')
  assert.match(result.message, /Manual delivery selected; no email was requested/)
  assert.equal(h.calls.some(row => ['getOfferMailCompose', 'sendOfferMail'].includes(row.name)), false)
})

test('a PDF can be generated/reviewed and kept without requesting release, approval or email', async () => {
  const h = harness({ get: async () => ok([offer({ offerLetterAttachmentPublicId: null, offerTemplateId: 6, offerTemplateName: 'Synthetic offer template' })]), service: { generateOfferLetter: async () => ok(offer({ offerTemplateId: 6 })) }, answer: q => q.document ? 'keep' : standardAnswer(q) })
  const result = await h.run('offer-release')
  assert.match(result.message, /not been released or emailed/)
  assert.equal(h.calls.filter(row => row.name === 'generateOfferLetter').length, 1)
  assert.equal(h.calls.some(row => ['getOfferReleaseIntent', 'updateOfferStatus', 'getOfferMailCompose'].includes(row.name)), false)
  assert.equal(h.questions.find(q => q.document).document.publicId, 'letter51')
})

test('an unmapped offer template is reported before generation rather than called configured', async () => {
  const h = harness({ get: async () => ok([offer({ offerLetterAttachmentPublicId: null, offerTemplateId: null })]), answer: standardAnswer })
  const result = await h.run('offer-release')
  assert.equal(result.pending, true); assert.match(result.message, /No offer template is mapped/)
  assert.equal(h.calls.some(row => ['generateOfferLetter', 'updateOfferStatus'].includes(row.name)), false)
})

test('missing template hands off only through its configured administrator setup workflow after review', async () => {
  const h = harness({ get: async path => path.includes('/lookups?') ? ok({ workflows: [
    { id: 8, clientId: 42, isActive: true, resourceType: 'RecruitmentOffer', name: 'Offer approval, not setup' },
    { id: 9, clientId: 99, isActive: true, resourceType: 'RecruitmentOfferSetup', name: 'Other client setup' },
    { id: 10, clientId: 42, isActive: true, resourceType: 'RecruitmentOfferSetup', name: 'Administrator template setup' },
  ] }) : path.includes('/requests/mine') ? ok(path.includes('instanceId') ? [{ instanceId: 71, pendingApproverName: 'Assigned administrator' }] : []) : ok([offer({ offerLetterAttachmentPublicId: null, offerTemplateId: null })]),
  post: async (path, payload) => { assert.equal(path, '/api/workflows/start'); assert.equal(payload.workflowId, 10); assert.equal(payload.resourceType, 'RecruitmentOfferSetup'); assert.equal(payload.resourceId, '51'); assert.equal(JSON.parse(payload.payloadJson).clientId, 42); return ok({ id: 71, status: 'Pending' }) }, answer(q, state) {
    if (q.title.startsWith('Request administrator')) { assert.equal(state.calls.some(row => row.name === 'post'), false); assert.equal(q.rows.find(row => row.label === 'Responsible setup workflow').value, 'Administrator template setup'); return 'request' }
    return standardAnswer(q)
  } })
  const result = await h.run('offer-release')
  assert.equal(result.pending, true); assert.equal(result.patch.offerId, 51); assert.match(result.message, /Assigned administrator/); assert.match(result.message, /same draft/)
  assert.equal(h.calls.filter(row => row.name === 'post').length, 1)
})

test('an existing pending administrator setup task is shown without creating another request', async () => {
  const h = harness({ get: async path => path.includes('/lookups?') ? ok({ workflows: [] }) : path.includes('/requests/mine') ? ok([{ resourceType: 'RecruitmentOfferSetup', resourceId: '51', status: 'Pending', pendingApproverName: 'Setup owner', currentStageName: 'Map template' }]) : ok([offer({ offerLetterAttachmentPublicId: null, offerTemplateId: null })]), answer: standardAnswer })
  const result = await h.run('offer-release')
  assert.match(result.message, /already pending with Setup owner/); assert.equal(h.calls.some(row => row.name === 'post'), false)
})

test('failed request lookup cannot trigger an unconfirmed duplicate setup handoff', async () => {
  const h = harness({ get: async path => path.includes('/lookups?') ? ok({ workflows: [{ id: 10, clientId: 42, isActive: true, resourceType: 'RecruitmentOfferSetup' }] }) : path.includes('/requests/mine') ? { ok: false, data: [], error: 'Unavailable' } : ok([offer({ offerLetterAttachmentPublicId: null, offerTemplateId: null })]), answer: standardAnswer })
  const result = await h.run('offer-release')
  assert.match(result.message, /could not be checked/); assert.equal(h.calls.some(row => row.name === 'post'), false)
})

test('resuming after client change cannot mutate a previously selected offer', async () => {
  let active = true
  const h = harness({ alive: () => active, get: async () => ok([offer()]), service: { getOfferReleaseIntent: async () => ok({ requiresApproval: true }), getOfferDocumentRequestFields: async () => ok({ items: [{ fieldConfigurationId: 7, label: 'Resume', isRequired: true }] }) }, answer: q => { if (q.kind === 'review') active = false; return standardAnswer(q) } })
  await assert.rejects(h.run('offer-release'), /paused/)
  assert.equal(h.calls.some(call => call.name === 'updateOfferStatus'), false)
})

test('bulk update uses parsed column mapping, explicit source rows and server preview token', async () => {
  const file = new File(['Profile Code,Name,Revision,CTC\r\nSYN1,Synthetic One,rev-one,0\r\nSYN2,Synthetic Two,rev-two,100\r\n'], 'corrected.csv', { type: 'text/csv' })
  let previewFile, importedFile
  const h = harness({ service: {
    getDocumentTemplates: async () => ok([{ id: 8, clientId: 42, templateName: 'Synthetic Template' }]),
    getStandardRosterTemplate: async () => ok({ version: '1', clientId: 42, templateId: 8, sourceGroup: '', rows: [], importBatches: [], columns: [{ key: 'profileCode', header: 'Profile Code', type: 'text' }, { key: 'name', header: 'Name', type: 'text' }, { key: 'revision', header: 'Revision', type: 'text' }, { key: 'ctc', header: 'CTC', type: 'money' }] }),
    uploadStandardRoster: async (action, mapped, settings) => {
      if (action === 'preview') { previewFile = mapped; assert.equal(settings.mode, 'Update'); return { previewToken: 'synthetic-preview-token', rows: [{ sourceRow: 2, employeeName: 'Synthetic One', action: 'Update', changedFields: ['ctc'], reason: '', values: { ctc: '0' } }, { sourceRow: 3, employeeName: 'Synthetic Two', action: 'Skip', changedFields: [], reason: 'Conflicting identity', values: {} }] } }
      importedFile = mapped; assert.deepEqual(settings.sourceRows, [2]); assert.equal(settings.previewToken, 'synthetic-preview-token'); return { inserted: 0, updated: 1, unchanged: 0, skipped: 0, items: [{ sourceRow: 2, action: 'Updated', employeeName: 'Synthetic One', reason: '' }], savedRosterIds: [1] }
    },
  }, answer(q, state) { if (q.kind === 'file') return file; assert.equal(state.calls.filter(call => call.name === 'uploadStandardRoster' && call.args[0] === 'import').length, 0); return standardAnswer(q) } })
  const result = await h.run('bulk-offer-update')
  assert.match(result.message, /1 updated/); assert.equal(importedFile, previewFile)
  const xml = Buffer.from(await previewFile.arrayBuffer()).toString('utf8')
  assert.match(xml, /rev-one/); assert.match(xml, /<v>0<\/v>/)
  assert.equal(h.questions.find(q => q.title.startsWith('Which reviewed rows')).choices.length, 1)
})

test('bulk release fails closed on stale revisions and never releases or sends', async () => {
  const h = harness({ service: {
    getDocumentRoster: async () => ok([{ id: 7, clientId: 42, candidateName: 'Synthetic', candidateCode: 'SYN7', workLocation: 'Site A', revision: 'current', documentIssues: [] }]),
    getRosterSigningAsset: async () => ok({ available: false }),
    preflightRosterLetters: async () => ok({ canRelease: true, issues: [], items: [{ rosterId: 7, revision: 'stale', ready: true, issues: [] }] }),
  }, answer: standardAnswer })
  const result = await h.run('bulk-offer-release')
  assert.equal(result.pending, true); assert.equal(h.calls.some(call => ['releaseRosterLetters', 'sendOfferMail'].includes(call.name)), false)
})

test('assigned approvals scope client evidence and handle successful 204 without claiming later stages', async () => {
  const task = (id, extra = {}) => ({ id, resourceType: 'RecruitmentJobDescription', resourceId: String(id), stageName: 'JD review', createdAt: '2026-11-30', clientId: 42, payloadJson: '{}', ...extra })
  const h = harness({ get: async path => path.endsWith('/pending') ? ok([task(1), task(2, { clientId: 99 }), task(3, { resourceType: 'PayRun' }), task(4, { clientId: undefined, resourceType: 'RecruitmentStageTransition' })]) : ok({ clientId: 42, title: 'Synthetic JD', responsibilities: ['Inspect synthetic evidence'] }), post: async (path, payload) => { assert.equal(path, '/api/workflows/tasks/1/Approved'); assert.deepEqual(payload, { comment: '' }); return { ok: true, data: null, status: 204 } }, answer(q, state) { assert.equal(state.calls.some(call => call.name === 'post'), false); if (q.title.startsWith('Which assigned approval')) assert.equal(q.choices.length, 1); return standardAnswer(q) } })
  const result = await h.run('approvals')
  assert.equal(result.pending, true); assert.match(result.message, /task 1 approved.*Other workflow stages/)
})

test('Resume document upload uses existing recruitment resume parser rather than generic attachment route', async () => {
  let uploaded = false
  const field = { id: 7, clientId: 42, isActive: true, fieldLabel: 'Resume', attributeCode: 'RESUME', isRequired: true, minimumFileCount: 1, maximumFileSizeBytes: 10000, allowedExtensionsJson: '["pdf"]' }
  const file = new File(['Synthetic CV'], 'synthetic-cv.pdf', { type: 'application/pdf' })
  const h = harness({ get: async path => path.includes('/applications?') ? ok([app()]) : path.includes('/candidates/') ? ok({ applications: [app()], checklist: [] }) : ok([]), service: {
    getEntityAttachmentsResult: async () => ok(uploaded ? [{ id: 1, publicId: 'resume1', clientId: 42, entityId: 21, fieldConfigurationId: 7, originalFileName: file.name, verificationStatus: 'Pending', fieldLabel: 'Resume' }] : []),
    getEffectiveAttachmentConfigurationsResult: async (_, __, form) => ok(form === 'CANDIDATE_APPLICATION' ? [field] : []),
    uploadCandidateResume: async (candidateId, fieldId, value, metadata) => { assert.equal(candidateId, 21); assert.equal(fieldId, 7); assert.equal(value, file); assert.equal(metadata.applicationId, 11); uploaded = true; return ok({ attachment: { publicId: 'resume1' } }) },
  }, answer(q) { if (q.kind === 'file') return file; if (q.title.includes('documents ·')) return uploaded ? 'finish' : 'upload'; return standardAnswer(q) } })
  const result = await h.run('documents')
  assert.match(result.message, /1 document\/checklist change/); assert.equal(h.calls.some(call => call.name === 'uploadEntityAttachment'), false)
})

test('offer draft questions save the exact native compensation payload and never auto-generate or release', async () => {
  const h = harness({ get: async path => ok(path.includes('/applications?') ? [app({ currentStage: 'Selected' }), app({ id: 12, clientId: 99 })] : []), service: {
    getEntityAttachmentsResult: async () => ok([]),
    saveOffer: async data => { assert.equal(data.applicationId, 11); assert.equal(data.offeredCtc, 300000); assert.equal(data.offerLetterAttachmentPublicId, null); assert.equal(data.expiryDate, null); return ok(offer({ offeredCtc: 300000 })) },
  }, answer(q, state) { assert.equal(state.calls.some(call => call.name === 'saveOffer'), false); if (q.title.startsWith('What is the offered annual')) return 300000; return standardAnswer(q) } })
  const result = await h.run('offers')
  assert.match(result.message, /SYN-OFFER51 saved as Draft/)
  assert.equal(h.calls.some(call => ['generateOfferLetter', 'updateOfferStatus'].includes(call.name)), false)
})

test('pending final approval does not create a duplicate request or claim a signed letter', async () => {
  const h = harness({ get: async () => ok([offer({ status: 'Accepted', canRequestFinalOffer: true, finalApprovalStatus: 'Pending' })]), answer: standardAnswer })
  const result = await h.run('final-offer')
  assert.equal(result.pending, true); assert.match(result.message, /already pending/)
  assert.equal(h.calls.some(call => call.name === 'post'), false)
})

test('negotiation confirmation preserves override, explicit candidate agreement and saved approval evidence', async () => {
  const h = harness({ get: async path => ok(path.includes('/applications?') ? [app()] : { expectedCtc: 250000, approvedBudget: 260000, budgetBasis: 'Annual', currency: 'INR', negotiationOverride: null, agreedCtc: 240000, reviewComment: 'Synthetic approval evidence' }), post: async (path, data) => { assert.equal(path, '/api/recruitment/applications/11/negotiation'); assert.deepEqual(data, { negotiationOverride: false, agreedCtc: 240000, confirmTerms: true }); return ok(data) }, answer: q => q.title.startsWith('Does this application') ? 'no' : q.title.startsWith('Save a draft') ? 'confirm' : standardAnswer(q) })
  const result = await h.run('negotiation')
  assert.match(result.message, /Candidate-agreed terms saved/)
  assert.equal(h.calls.filter(call => call.name === 'post').length, 1)
})

test('bulk letter release passes checked revision and signature to existing download service once', async () => {
  const h = harness({ service: {
    getDocumentRoster: async () => ok([{ id: 7, clientId: 42, candidateName: 'Synthetic', candidateCode: 'SYN7', workLocation: 'Site A', revision: 'current', documentIssues: [] }]),
    getRosterSigningAsset: async () => ok({ available: true, fileName: 'signature.png' }),
    preflightRosterLetters: async (clientId, ids, signature, revisions) => { assert.equal(signature, true); assert.deepEqual(revisions, { 7: 'current' }); return ok({ canRelease: true, issues: [], items: [{ rosterId: 7, profileCode: 'SYN7', templateName: 'Synthetic template', revision: 'current', ready: true, issues: [] }] }) },
    releaseRosterLetters: async (clientId, ids, signature, revisions) => { assert.equal(clientId, 42); assert.deepEqual(ids, [7]); assert.equal(signature, true); assert.deepEqual(revisions, { 7: 'current' }) },
  }, answer: q => q.title.startsWith('Which signature') ? 'saved' : standardAnswer(q) })
  const result = await h.run('bulk-offer-release')
  assert.match(result.message, /1 letters released and downloaded/)
  assert.equal(h.calls.filter(call => call.name === 'releaseRosterLetters').length, 1)
  assert.equal(h.calls.some(call => call.name === 'sendOfferMail'), false)
})

test('bulk email queue locks reviewed immutable release versions and reports queued rather than delivered', async () => {
  const h = harness({ service: {
    getDocumentRoster: async () => ok([{ id: 7, clientId: 42, candidateName: 'Synthetic', candidateCode: 'SYN7', workLocation: 'Site A', revision: 'current', documentIssues: [] }]),
    previewOfferMail: async () => ok({ items: [{ rosterId: 7, releaseId: 70, email: 'synthetic@example.test', candidateName: 'Synthetic', status: 'Ready' }] }),
    getOfferDocumentRequestFields: async () => ok({ items: [{ fieldConfigurationId: 7, label: 'Resume', isRequired: true }] }),
    getOfferMailCompose: async () => ok({ subject: 'Synthetic offer', body: 'Please review.', templates: [] }),
    sendOfferMail: async (clientId, ids, requestId, items, retry, docs, compose) => { assert.equal(clientId, 42); assert.deepEqual(ids, [7]); assert.match(requestId, /^[a-f0-9-]{36}$/); assert.equal(items[0].releaseId, 70); assert.equal(retry, false); assert.deepEqual(docs, [{ fieldConfigurationId: 7, required: true }]); assert.equal(compose.subject, 'Synthetic offer'); return ok({ id: 80 }) },
  }, answer(q, state) { assert.equal(state.calls.some(call => call.name === 'sendOfferMail'), false); return q.title.startsWith('Release and download these letters') ? 'email' : standardAnswer(q) } })
  const result = await h.run('bulk-offer-release')
  assert.equal(result.pending, true); assert.match(result.message, /queued does not mean delivered/)
  assert.equal(h.calls.filter(call => call.name === 'sendOfferMail').length, 1)
})

test('parallel document read failures produce only one retry question and no overlapping resolver', async () => {
  const failure = { ok: false, error: 'Synthetic evidence unavailable', status: 503 }
  const h = harness({ get: async path => path.includes('/applications?') ? ok([app()]) : failure, service: {
    getEntityAttachmentsResult: async () => failure,
    getEffectiveAttachmentConfigurationsResult: async () => failure,
  }, answer: q => q.title.startsWith('Would you like to retry') ? 'pause' : standardAnswer(q) })
  const result = await h.run('documents')
  assert.equal(result.pending, true)
  assert.equal(h.questions.filter(q => q.title.startsWith('Would you like to retry')).length, 1)
  assert.equal(h.calls.some(call => ['uploadEntityAttachment', 'verifyEntityAttachment', 'completeCandidateChecklistItem'].includes(call.name)), false)
})

test('foreign-client workbook metadata cannot be overwritten during inline column remapping', async () => {
  const reference = '__FREVO_TEMPLATE__:' + JSON.stringify({ version: '1', clientId: 99, templateId: 8 })
  const file = new File([`Name,"${reference.replaceAll('"', '""')}"\r\nSynthetic,\r\n`], 'foreign.csv', { type: 'text/csv' })
  const h = harness({ service: {
    getDocumentTemplates: async () => ok([{ id: 8, clientId: 42, templateName: 'Synthetic Template' }]),
    getStandardRosterTemplate: async () => ok({ version: '1', clientId: 42, templateId: 8, sourceGroup: '', columns: [{ key: 'name', header: 'Name', type: 'text' }], rows: [], importBatches: [] }),
  }, answer: q => q.kind === 'file' ? file : standardAnswer(q) })
  const result = await h.run('bulk-offer-update')
  assert.equal(result.pending, true); assert.match(result.message, /different client, template or schema/)
  assert.equal(h.calls.some(call => call.name === 'uploadStandardRoster'), false)
})

