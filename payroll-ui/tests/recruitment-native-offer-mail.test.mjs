import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const calls = [], messages = []
const api = { postJson: async (...args) => { calls.push(args); return { ok: true, data: { status: 'Pending Approval', pipelineTransitionMessage: 'Approval is still required.' } } }, getJsonResult: (...args) => { calls.push(args); return { ok: true } } }
const service = {}
const code = ts.transpileModule(readFileSync(new URL('../src/services/recruitmentTalentService.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
new Function('exports', 'require', code)(service, name => name.endsWith('apiClient') ? api : { toast: { info: message => messages.push(message) } })

test('native offer release forwards shared composer and requested documents in its existing status transition', async () => {
  const documents = [{ fieldConfigurationId: 19, required: true }]
  const compose = { cc: ['hr@example.invalid'], bcc: ['audit@example.invalid'], subject: 'Offer for {{candidateName}}', body: '<p>See your offer.</p>', draftId: 93 }
  const result = await service.updateOfferStatus(17, 'Pending Candidate', '', documents, compose, false)
  const [url, body] = calls.pop()
  assert.equal(url, '/api/recruitment/offers/17/status')
  assert.deepEqual(body, { status: 'Pending Candidate', remarks: '', documentRequests: documents, compose, expectedApprovalRequired: false })
  assert.equal(result.data.status, 'Pending Approval', 'the composer must not bypass configured approval')
  assert.equal(messages.pop(), 'Approval is still required.')
})

test('other native status updates preserve their existing payload without introducing a send request', async () => {
  await service.updateOfferStatus(17, 'Rejected', 'Candidate declined')
  const [url, body] = calls.pop()
  assert.equal(url, '/api/recruitment/offers/17/status')
  assert.deepEqual(JSON.parse(JSON.stringify(body)), { status: 'Rejected', remarks: 'Candidate declined' })
})

test('release intent checks the exact native offer before exposing an email composer', () => {
  service.getOfferReleaseIntent(17)
  const [url, fallback, options] = calls.pop()
  assert.equal(url, '/api/recruitment/offers/17/release-intent')
  assert.equal(fallback, null)
  assert.deepEqual(options, { toast: false, loader: false })
})

test('approval-only submission explicitly prevents a changed policy from silently sending default mail', async () => {
  await service.updateOfferStatus(17, 'Pending Candidate', '', [{ fieldConfigurationId: 19, required: true }], null, true)
  const [, body] = calls.pop()
  assert.equal(body.compose, null)
  assert.equal(body.expectedApprovalRequired, true)
})
