import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const source = fs.readFileSync(new URL('../src/utils/atsOverrideFeedback.ts', import.meta.url), 'utf8')
const { atsOverrideFeedback } = await import(`data:text/javascript;base64,${Buffer.from(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText).toString('base64')}`)
const review = { eligibilityStatus: 'Eligible', atsScore: 80, scoreIsStale: false, items: [] }

test('Saved override confirms eligibility and cutoff without promising stage progression', () => {
  const result = atsOverrideFeedback(review, 80)
  assert.equal(result.type, 'success')
  assert.equal(result.reviewRequired, false)
  assert.match(result.text, /stage requirements still apply/)
})

test('Mandatory blockers are counted without including met or waived requirements', () => {
  const result = atsOverrideFeedback({ ...review, eligibilityStatus: 'NeedsReview', items: [
    { status: 'Met' }, { status: 'NeedsReview', review: { decision: 'Waived' } },
    { status: 'NeedsReview' }, { status: 'NotMet' },
  ] }, 60)
  assert.equal(result.type, 'warning')
  assert.equal(result.reviewRequired, true)
  assert.match(result.text, /2 mandatory eligibility requirements still need review/)
})

test('Below-cutoff override shows the score blocker separately from eligibility', () => {
  const result = atsOverrideFeedback({ ...review, atsScore: 59 }, 60)
  assert.equal(result.reviewRequired, false)
  assert.match(result.text, /59.0.*below the 60.0 cutoff/)
  assert.equal(result.type, 'warning')
})

test('Both eligibility and cutoff blockers remain visible', () => {
  const result = atsOverrideFeedback({ ...review, atsScore: 0, eligibilityStatus: 'Ineligible', items: [{ status: 'NotMet' }] }, 60)
  assert.match(result.text, /1 mandatory eligibility requirement still needs review/)
  assert.match(result.text, /0.0.*below/)
})

test('Missing or stale assessments never claim progression is allowed', () => {
  for (const input of [null, { ...review, scoreIsStale: true }, { ...review, atsScore: null }]) {
    const result = atsOverrideFeedback(input, 60)
    assert.equal(result.type, 'warning')
    assert.doesNotMatch(result.text, /cutoff are met/)
  }
})
