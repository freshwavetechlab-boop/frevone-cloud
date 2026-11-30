import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { File } from 'node:buffer'
import ts from 'typescript'
const load = (file, dependencies = {}) => {
  const exports = {}, code = ts.transpileModule(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  new Function('exports', 'require', code)(exports, key => dependencies[key] || {})
  return exports
}
const inline = load('components/agentic/inlineWorkflow.ts'), sizes = load('utils/attachmentUploadSize.ts')
const document = { id: 101, clientId: 55, hiringCaseId: 71, applicationId: null, pipelineStageId: 80, documentType: 'MOM', templateId: 12, versionNumber: 2, isCurrentJobMom: true, bodySnapshot: 'The selected candidates and agreed terms.', status: 'Draft', hasFinalSignedAttachment: false, createdAtUtc: '2026-11-29T12:00:00Z' }
const readiness = { positionId: 51, action: 'Sign', canGenerate: false, canSign: true, message: 'One other panel signature remains.', panelMembers: [{ userId: 81, name: 'Panel User', isSigned: false }, { userId: 82, name: 'Other User', isSigned: false }], candidateChecks: [], pendingSigners: ['Panel User', 'Other User'] }
const currentCase = { id: 71, clientId: 55, workOrderId: 21, requisitionId: 41, positionId: 51, positionName: 'Research officer', status: 'Active', events: [], stages: [{ id: 90, pipelineStageId: 80, status: 'Active', stageName: 'Job MoM', processDocumentRequirements: [{ id: 60, documentType: 'MOM', isRequired: true, requiresSignature: true, templateId: 12 }] }] }
const copy = value => structuredClone(value)
function harness({ documents = [document], state = readiness, answer, overrides = {}, permissions = ['recruitment.document.manage'], caseRow = currentCase } = {}) {
  const calls = [], questions = []
  const service = {
    getRecruitmentMomReadiness: async () => ({ ok: true, data: copy(state) }),
    getRecruitmentProcessDocumentSignatures: async () => [{ signerUserId: 82, signerName: 'Other User' }],
    saveRecruitmentProcessDocument: async value => { calls.push({ name: 'save', args: [copy(value)] }); return { ok: true, data: { ...copy(document), ...value, id: 101 } } },
    generateRecruitmentProcessDocument: async id => { calls.push({ name: 'generate', args: [id] }); return { ok: true, data: copy(document) } },
    saveRecruitmentProcessDocumentSignature: async (id, value) => { calls.push({ name: 'signature', args: [id, copy(value)] }); return { ok: true, data: { id: 33, signerUserId: 81, processDocumentId: id, clientId: 55, ...value } } },
    getEffectiveAttachmentConfigurationsResult: async () => ({ ok: true, data: [{ id: 47, clientId: 55, isActive: true, fieldLabel: 'Final document', attachmentAttributeId: 48, allowedExtensionsJson: '[".pdf"]', maximumFileSizeBytes: 1000, allowMultiple: true, maximumFileCount: 5, requiresDocumentNumber: true, requiresIssueDate: false, requiresExpiryDate: false }] }),
    getEntityAttachments: async () => [],
    uploadEntityAttachment: async (config, type, id, file, metadata) => { calls.push({ name: 'upload', args: [config, type, id, file.name, copy(metadata)] }); return { ok: true, data: { publicId: 'stored' } } },
    ...overrides,
  }
  const module = load('components/agentic/workflows/recruitmentCaseDocumentsWorkflow.ts', {
    '../inlineWorkflow': inline, '../../../services/recruitmentCaseService': service, '../../../services/attachmentService': service,
    '../../../utils/attachmentUploadSize': sizes,
    '../../../services/apiClient': { getJsonResult: async () => ({ ok: true, data: copy(documents) }) },
  })
  const ctx = { clientId: 55, context: { clientId: 55 }, permissions, user: { id: 81, displayName: 'Panel User' }, status: () => {}, say: () => {}, alive: () => true, ask: async q => {
    questions.push(copy(q))
    let value = answer?.(q)
    if (value === undefined) value = q.kind === 'review' ? 'confirm' : q.initialValue ?? q.choices?.[0]?.value
    assert.equal(inline.inlineQuestionProblem(q, value), '', `${q.title}: ${JSON.stringify(value)}`)
    return value
  } }
  return { calls, questions, run: () => module.runRecruitmentCaseDocumentsWorkflow(ctx, caseRow) }
}

test('only the server-authorized signed-in panel signature is captured after inline evidence review', async () => {
  const app = harness({ permissions: ['recruitment.interview.panel'], answer: q => q.title === 'What should we do with this job document?' ? 'sign' : undefined })
  const result = await app.run()
  assert.deepEqual(app.calls, [{ name: 'signature', args: [101, { signerName: 'Panel User', signatureMethod: 'Typed', signatureDataUrl: 'Panel User' }] }])
  assert.ok(app.questions.some(q => q.title === 'Confirm your own audited MoM signature.' && q.rows.find(row => row.label === 'Signed-in user').value === 81))
  assert.equal(result.pending, true)
  assert.match(result.message, /other panel signature/)
  assert.equal(result.patch.applicationId, 0)
})

test('readiness denial never offers signing or generation, and document review does not mutate anything', async () => {
  const app = harness({ state: { ...readiness, canSign: false, action: 'Interview', message: 'Interview feedback is pending.' } })
  const result = await app.run()
  const action = app.questions.find(q => q.title === 'What should we do with this job document?')
  assert.ok(!action.choices.some(row => ['sign', 'generate'].includes(row.value)))
  assert.equal(app.calls.length, 0)
  assert.match(result.message, /feedback/)
})

test('new MoM preparation keeps exact case/stage/template IDs and reports a generation failure as pending', async () => {
  const app = harness({ documents: [], answer: q => q.title === 'What should we do with this job document?' ? 'prepare' : q.title.startsWith('The save could not be confirmed') ? 'pause' : undefined, overrides: { generateRecruitmentProcessDocument: async () => ({ ok: false, error: 'Missing agreed terms', data: null }) } })
  const result = await app.run()
  assert.deepEqual(app.calls[0].args[0], { id: 0, clientId: 55, hiringCaseId: 71, applicationId: null, interviewId: null, pipelineStageId: 80, documentType: 'MOM', templateId: 12, attachmentPublicId: null, status: 'Draft', workflowInstanceId: null })
  assert.equal(result.pending, true)
  assert.match(result.message, /prepared.*generation is still pending/)
  assert.equal(app.calls.some(row => row.name === 'signature'), false)
})

test('MoM upload uses global configured storage/metadata and never replaces panel signatures', async () => {
  const file = new File(['small synthetic PDF'], 'signed-copy.pdf', { type: 'application/pdf' })
  const app = harness({ answer: q => q.title === 'What should we do with this job document?' ? 'upload' : q.kind === 'file' ? file : q.title === 'What is the document number?' ? 'DOC-1' : undefined })
  const result = await app.run()
  assert.deepEqual(app.calls, [{ name: 'upload', args: [47, 'RECRUITMENT_PROCESS_DOCUMENT', 101, 'signed-copy.pdf', { documentNumber: 'DOC-1', issueDate: '', expiryDate: '' }] }])
  assert.match(result.message, /panel signatures remain separate/)
  assert.equal(app.calls.some(row => row.name === 'signature'), false)
})

test('a non-MoM signed-final action is unavailable until actual separately uploaded final evidence exists', async () => {
  const caseRow = copy(currentCase); caseRow.stages[0].processDocumentRequirements[0].documentType = 'SCORE_ANNEXURE'
  const app = harness({ caseRow, documents: [{ ...document, documentType: 'SCORE_ANNEXURE', hasFinalSignedAttachment: false }] })
  await app.run()
  assert.ok(!app.questions.find(q => q.title === 'What should we do with this job document?').choices.some(row => row.value === 'mark-signed'))
  const signed = harness({ caseRow, documents: [{ ...document, documentType: 'SCORE_ANNEXURE', hasFinalSignedAttachment: true }], answer: q => q.title === 'What should we do with this job document?' ? 'mark-signed' : undefined })
  await signed.run()
  assert.equal(signed.calls[0].args[0].status, 'Signed')
})

test('cancellation before signature review confirmation never calls a signing API', async () => {
  const app = harness({ answer: q => { if (q.title === 'What should we do with this job document?') return 'sign'; if (q.title === 'Confirm your own audited MoM signature.') throw new inline.InlineWorkflowCancelled() } })
  await assert.rejects(app.run(), inline.InlineWorkflowCancelled)
  assert.equal(app.calls.length, 0)
})

test('a MoM from before profile rework cannot be reused as the current cohort signature evidence', async () => {
  const caseRow = copy(currentCase)
  caseRow.events = [{ eventType: 'ProfilesReworkStarted', createdAtUtc: '2026-11-30T08:00:00Z' }]
  const app = harness({ caseRow, answer: q => q.title === 'What should we do with this job document?' ? 'return' : undefined })
  await app.run()
  const action = app.questions.find(q => q.title === 'What should we do with this job document?')
  assert.ok(action.choices.some(row => row.value === 'prepare'))
  assert.ok(!action.choices.some(row => ['sign', 'generate', 'mark-signed'].includes(row.value)))
  assert.equal(app.calls.length, 0)
})

test('oversized signature image is rejected before upload, file-reading or signature submission', async () => {
  const file = new File([new Uint8Array(750 * 1024 + 1)], 'signature.png', { type: 'image/png' })
  const app = harness({ answer: q => q.title === 'What should we do with this job document?' ? 'sign' : q.title === 'How would you like to provide your own signature?' ? 'Image' : q.kind === 'file' ? file : undefined })
  const result = await app.run()
  assert.match(result.message, /750 KB/)
  assert.equal(app.calls.length, 0)
})
