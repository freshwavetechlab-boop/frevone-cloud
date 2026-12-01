import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const compile = file => ts.transpileModule(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const inline = {}; new Function('exports', 'require', compile('components/agentic/inlineWorkflow.ts'))(inline, () => ({}))
function harness(permissions = ['settings.manage']) {
  const calls = [], questions = []
  const definition = { id: 2, clientId: 55, pipelineName: 'Existing Main process', isActive: true, currentPublishedVersionId: 8 }
  const version = { id: 8, pipelineDefinitionId: 2, configurationHash: 'current-hash', stages: [{ id: 9, stageType: 'Screening', stageName: 'Screening', isActive: true, rules: ['preserved'] }, { id: 10, stageType: 'Offer', stageName: 'Offer', isActive: true, offerConfiguration: { id: 7, pipelineStageId: 10, offerTemplateId: 3, approvalWorkflowId: 99, candidateResponseValidityDays: 7 } }], transitions: [{ id: 11 }] }
  const service = {
    getRecruitmentHiringTemplates: async () => ({ ok: true, data: [] }),
    saveRecruitmentTemplate: async draft => { calls.push({ name: 'template', draft }); return { ok: true, data: { ...draft, id: 6 } } },
    getJsonResult: async path => ({ ok: true, data: path.includes('/pipeline-versions/') ? version : [definition] }),
    saveRecruitmentPipelineConfiguration: async draft => { calls.push({ name: 'mapping', draft }); return { ok: true, data: { definition, version } } },
  }
  const module = {}; new Function('exports', 'require', compile('components/agentic/workflows/recruitmentOfferTemplateWorkflow.ts'))(module, name => name === '../inlineWorkflow' ? inline : service)
  const ctx = { clientId: 55, context: { clientId: 55 }, permissions, alive: () => true, status() {}, say() {}, ask: async q => {
    questions.push(q)
    const fields = { 'What is the offer template name?': 'Synthetic Offer', 'What code identifies this offer template?': 'SYN_OFFER', 'What is the offer subject?': 'Offer for {{candidateName}}', 'What should the offer letter contain?': '<p>Dear {{candidateName}}, joining {{joiningDate}}.</p>' }
    const value = fields[q.title] ?? (q.kind === 'multi' ? [10] : q.kind === 'review' ? 'confirm' : q.choices?.[0]?.value)
    assert.equal(inline.inlineQuestionProblem(q, value), '', q.title); return value
  } }
  return { run: () => module.runRecruitmentOfferTemplateWorkflow(ctx), calls, questions, version }
}

test('template create, HTML preview, activation and stage mapping reuse native writes and preserve other configuration', async () => {
  const h = harness(), result = await h.run()
  assert.equal(h.calls.length, 2)
  assert.equal(h.calls[0].draft.clientId, 55); assert.equal(h.calls[0].draft.isActive, true)
  assert.match(h.questions.find(q => q.htmlPreview).htmlPreview, /candidateName/)
  const mapped = h.calls[1].draft
  assert.equal(mapped.expectedConfigurationHash, 'current-hash')
  assert.deepEqual(mapped.configuration.stages[0], h.version.stages[0])
  assert.deepEqual(mapped.configuration.transitions, h.version.transitions)
  assert.equal(mapped.configuration.stages[1].offerConfiguration.offerTemplateId, 6)
  assert.equal(mapped.configuration.stages[1].offerConfiguration.approvalWorkflowId, 99)
  assert.equal(mapped.configuration.stages[1].offerConfiguration.candidateResponseValidityDays, 7)
  assert.match(result.message, /mapped to 1 Offer stage/)
})
test('offer-only HR cannot use the template workflow to obtain configuration privileges', async () => {
  const h = harness(['recruitment.offer.issue']), result = await h.run()
  assert.equal(result.pending, true); assert.match(result.message, /configuration administrator/)
  assert.equal(h.questions.length, 0); assert.equal(h.calls.length, 0)
})
