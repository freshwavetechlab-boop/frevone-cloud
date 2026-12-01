import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

function load(file, dependencies = {}) {
  const output = {}
  new Function('exports', 'require', ts.transpileModule(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(output, name => dependencies[name] || {})
  return output
}
const { parseOfferTermsInput: parse } = load('utils/offerTermsInput.ts')

test('combined offer terms preserve lakh conversion and the two distinct reviewed dates', () => {
  assert.deepEqual(parse('CTC 4.2 lakh, joining 15 Dec, expiry 10 Dec, INR', 2026), { annualCtc: 420000, currency: 'INR', joining: '2026-12-15', expiry: '2026-12-10', warnings: [] })
  assert.equal(parse('CTC 0, joining 2026-12-15, expiry 2026-12-10', 2026).annualCtc, 0)
})
test('ambiguous or invalid combined input never substitutes an unreviewed financial/date value', () => {
  for (const input of ['CTC -420000', 'CTC 420000.123', 'CTC 4.2 million', 'Monthly CTC 35000', 'CTC 420000, CTC 500000']) assert.equal(parse(input, 2026).annualCtc, undefined, input)
  assert.equal(parse('joining 31 Feb, expiry 2026-13-15', 2026).joining, undefined)
  assert.equal(parse('joining 31 Feb, expiry 2026-13-15', 2026).expiry, undefined)
  assert.equal(parse('joining 29 Feb 2028', 2026).joining, '2028-02-29')
})

test('direct candidate/offer commands find authorized records without resolving an ambiguous name automatically', () => {
  const { matchRecruitmentWorkItems: match } = load('utils/recruitmentAgenticConversation.ts')
  const records = [{ key: 'offer:1', label: 'Aarav Example · OFF-Test-000001 · Draft' }, { key: 'offer:2', label: 'Aarav Other · OFF-Test-000002 · Draft' }]
  assert.deepEqual(match('OFF-Test-000001 edit करो', records), [records[0]])
  assert.equal(match('Aarav का offer बनाओ', records).length, 2)
  assert.equal(match('offer बनाओ', records).length, 0)
})

test('decision options never bypass an existing/restricted pipeline or a failed status read', async () => {
  const calls = []
  const create = route => load('services/recruitmentApplicationDecisionService.ts', { './apiClient': { getJsonResult: async path => { calls.push(path); return route(path) } } })
  const active = create(async () => ({ ok: true, data: [] }))
  assert.deepEqual((await active.getApplicationDecisionOptions({ id: 8, clientId: 55, pipelineInstanceId: 9 })).data, [])
  assert.equal(calls.length, 1)
  const restricted = create(async path => ({ ok: true, data: path.endsWith('stage-history') ? [{ stageId: 3 }] : [] }))
  assert.deepEqual((await restricted.getApplicationDecisionOptions({ id: 8, clientId: 55 })).data, [])
  assert.equal(calls.some(path => path.includes('masters')), false)
  const failed = create(async () => ({ ok: false, data: [], status: 403 }))
  assert.equal((await failed.getApplicationDecisionOptions({ id: 8, clientId: 55 })).ok, false)
})

test('uninstanced applications expose only configured dispositions and retain the selected ID/reason', async () => {
  const writes = []
  const service = load('services/recruitmentApplicationDecisionService.ts', {
    './apiClient': { getJsonResult: async path => ({ ok: true, data: path.includes('masters') ? ['New', 'Selected', 'Rejected', 'On Hold'] : [] }) },
    './recruitmentTalentService': { changeApplicationStage: async (...args) => { writes.push(args); return { ok: true, data: { currentStage: args[1] } } } },
  })
  const options = (await service.getApplicationDecisionOptions({ id: 8, clientId: 55 })).data
  assert.deepEqual(options.map(row => row.label), ['Rejected', 'On Hold'])
  await service.recordApplicationDecision(8, options[0], 'Reviewed missing mandatory requirement')
  assert.deepEqual(writes, [[8, 'Rejected', 'Reviewed missing mandatory requirement']])
})
