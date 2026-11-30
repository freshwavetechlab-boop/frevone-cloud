import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
const load = (file, dependencies = {}) => {
  const exports = {}, source = readFileSync(new URL(`../src/components/agentic/${file}`, import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  new Function('exports', 'require', code)(exports, key => dependencies[key] || {})
  return exports
}
const inline = load('inlineWorkflow.ts')
const { guidanceForInlineQuestion: guidance } = load('inlineQuestionGuidance.ts', { './inlineWorkflow': inline })
const context = { clientName: 'Test Client', task: 'pipeline-setup' }

test('every question kind, including unknown titles, has useful nonempty guidance without mutating the question', () => {
  const fields = [
    { kind: 'text', title: 'Unfamiliar configuration field' }, { kind: 'number', title: 'An unusual numeric setting', min: 3, max: 9, precision: 0 },
    { kind: 'choice', title: 'Choose a configured record', choices: [{ value: 42, label: 'Existing record' }] },
    { kind: 'multi', title: 'Choose scoped entries', choices: [{ value: 2, label: 'Configured item' }] },
    { kind: 'file', title: 'Upload the supporting file.', accept: '.pdf', maxBytes: 1048576 },
    { kind: 'date', title: 'Choose a relevant date.' }, { kind: 'datetime', title: 'When is this scheduled?' },
    { kind: 'review', title: 'Review these values.', rows: [{ label: 'Role', value: 'Approved role' }] },
  ]
  for (const q of fields) {
    const snapshot = structuredClone(q), result = guidance(q, context)
    assert.ok(result.hint.trim(), q.kind)
    assert.ok(result.examples.length && result.examples.every(value => value.trim()), q.kind)
    assert.deepEqual(q, snapshot)
    for (const suggestion of result.suggestions) assert.equal(inline.inlineQuestionProblem(q, suggestion.value), '', q.kind)
  }
})

test('a blank process description has three editable contextual wording suggestions and uses confirmed process name/scope', () => {
  const q = { kind: 'text', title: 'How would you describe this process?', initialValue: '', required: false, maxLength: 4000 }
  const result = guidance(q, { ...context, answers: [{ question: { kind: 'text', title: 'What is the hiring process name?' }, value: 'NHIDCL Main Hiring' }, { question: { kind: 'choice', title: 'Does this process cover hiring demand, candidates, or both?' }, value: 'Position' }] })
  assert.equal(result.suggestions.length, 3)
  assert.ok(result.suggestions.every(row => row.value.startsWith('NHIDCL Main Hiring')))
  assert.match(result.examples[0], /work orders, hiring requests/)
  assert.ok(!result.suggestions.some(row => row.value === ''))
  assert.match(result.hint, /edit the suggested sentence/i)
})

test('process names and codes reuse client and confirmed name without inventing record IDs', () => {
  const named = guidance({ kind: 'text', title: 'What is the hiring process name?', maxLength: 180 }, context)
  assert.ok(named.suggestions.some(row => row.value === 'Test Client hiring process'))
  const coded = guidance({ kind: 'text', title: 'What code identifies this process?', maxLength: 100 }, { ...context, answers: [{ question: { kind: 'text', title: 'What is the hiring process name?' }, value: 'Client Research Hiring' }] })
  assert.ok(coded.suggestions.some(row => row.value === 'CLIENT_RESEARCH_HIRING'))
  assert.ok(coded.suggestions.every(row => typeof row.value === 'string'))
})

test('identity, contact, evidence, feedback and signatures receive formats rather than fictional accepted answers', () => {
  for (const title of ['Employee full name', 'Candidate name', 'Candidate email', 'Verified mobile number', 'Document number', 'Your own signer name', 'Evidence for this decision', 'Interview feedback comments', 'Reason for rejection', 'Paste the meeting URL']) {
    const q = { kind: 'text', title }
    const result = guidance(q, context)
    assert.deepEqual(result.suggestions, [], title)
    assert.ok(result.examples.length)
  }
  const saved = guidance({ kind: 'text', title: 'Candidate email', initialValue: 'verified@example.test' }, context)
  assert.deepEqual(saved.suggestions.map(row => row.value), ['verified@example.test'])
  const unsafe = guidance({ kind: 'text', title: 'Candidate email', guidance: { suggestions: [{ label: 'Invented', value: 'fiction@example.test' }] } }, context)
  assert.deepEqual(unsafe.suggestions, [])
})

test('numeric presets are constrained by actual minimum, maximum and precision, with no invented financial amounts', () => {
  const count = { kind: 'number', title: 'How many stages should the process have?', min: 2, max: 5, precision: 0, initialValue: 3, suggestions: [-1, 0, 1, 2, 2.5, 3, 10, Number.NaN, Infinity] }
  const result = guidance(count, context)
  assert.deepEqual(result.suggestions.map(row => row.value), [3, 2])
  for (const row of result.suggestions) assert.equal(inline.inlineQuestionProblem(count, row.value), '')
  const money = guidance({ kind: 'number', title: 'What is this employee’s monthly CTC?', min: 0 }, context)
  assert.deepEqual(money.suggestions, [])
  assert.match(money.hint, /actual approved amount/)
  const current = guidance({ kind: 'number', title: 'What is the approved annual salary?', initialValue: 640000, min: 0 }, context)
  assert.deepEqual(current.suggestions.map(row => row.value), [640000])
})

test('choice and multi guidance never invents IDs or suggests select-all, and invalid saved selections are not silently reduced', () => {
  const choices = [{ value: 7, label: 'Current client record' }, { value: 8, label: 'Another permitted record' }]
  const q = { kind: 'choice', title: 'Which record?', choices, initialValue: 7, guidance: { suggestions: [{ label: 'Allowed', value: 8 }, { label: 'Foreign', value: 99 }, { label: 'Duplicate', value: 8 }] } }
  assert.deepEqual(guidance(q).suggestions.map(row => row.value), [8])
  const valid = guidance({ kind: 'multi', title: 'Which applications belong in this batch?', choices, initialValue: [7] })
  assert.deepEqual(valid.suggestions.map(row => row.value), [[7]])
  const invalid = guidance({ kind: 'multi', title: 'Which applications belong in this batch?', choices, initialValue: [7, 99] })
  assert.deepEqual(invalid.suggestions, [])
  assert.ok(!valid.suggestions.some(row => row.value.length === 2))
})

test('file/date/review guidance does not fabricate files, actual dates, approvals or automatic send actions', () => {
  assert.deepEqual(guidance({ kind: 'file', title: 'Upload Resume/CV.', accept: '.pdf,.docx', maxBytes: 1048576 }).suggestions, [])
  assert.deepEqual(guidance({ kind: 'date', title: 'What is the actual joining date?' }).suggestions, [])
  const date = guidance({ kind: 'date', title: 'Joining date', initialValue: '2026-12-01T00:00:00Z' })
  assert.deepEqual(date.suggestions.map(row => row.value), ['2026-12-01'])
  const q = { kind: 'datetime', title: 'When is the interview?', initialValue: '2026-12-01T10:30:00Z' }
  const time = guidance(q)
  assert.equal(time.suggestions[0].value, inline.inlineInitialValue(q))
  assert.match(time.hint, /time zone selected for this step/)
  assert.ok(!/Z$/.test(time.suggestions[0].value))
  const review = guidance({ kind: 'review', title: 'Confirm sending?', initialValue: 'confirm', guidance: { suggestions: [{ label: 'Confirm', value: 'confirm' }] } })
  assert.deepEqual(review.suggestions, [])
})

test('caller guidance overrides wording but values remain validated, deduplicated and bounded by maxLength', () => {
  const q = { kind: 'text', title: 'Process label', required: true, maxLength: 12, guidance: { hint: 'A workflow-specific explanation.', examples: ['An excessively long example that must be capped'], suggestions: [{ label: 'Good', value: 'Hiring' }, { label: 'Duplicate', value: 'Hiring' }, { label: 'Overlong', value: 'Too long to fit in twelve characters' }, { label: 'Blank', value: '' }] } }
  const result = guidance(q, context)
  assert.match(result.hint, /^A workflow-specific explanation/)
  assert.ok(result.examples.every(value => value.length <= 12))
  assert.deepEqual(result.suggestions.map(row => row.value), ['Hiring'])
  const source = readFileSync(new URL('../src/components/agentic/inlineQuestionGuidance.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /services\/|fetch\(|localStorage|sessionStorage|navigate\(|saveRecruitment/)
})

test('dynamic RFR fields have distinct format help without inventing accepted factual values', () => {
  const fields = ['business unit', 'department', 'cost center', 'employment type', 'work mode', 'job location', 'project', 'experience range', 'source type', 'source reference', 'source document name', 'source authority', 'external approval status', 'source notes', 'currency', 'external position code']
  const hints = new Set()
  for (const field of fields) {
    const result = guidance({ kind: 'text', title: `What should we use for ${field}?` }, context)
    assert.ok(result.hint.trim())
    assert.ok(result.examples.some(value => /format|actual|original|approved|examples/i.test(value)), field)
    assert.deepEqual(result.suggestions, [], field)
    hints.add(result.hint)
  }
  assert.ok(hints.size >= 14)
  assert.match(guidance({ kind: 'text', title: 'What is the role name?' }).examples[0], /approved role title/)
})

test('review guidance follows the actual custom action labels and never invents an Edit or Confirm action', () => {
  const result = guidance({ kind: 'review', title: 'Review this approval.', choices: [{ value: 'approve', label: 'Approve request' }, { value: 'cancel', label: 'Cancel this review' }] })
  assert.deepEqual(result.examples, ['Approve request', 'Cancel this review'])
  assert.doesNotMatch(result.hint, /choose Edit|Confirm only/)
  assert.deepEqual(result.suggestions, [])
  const empty = guidance({ kind: 'review', title: 'Waiting for review.', choices: [] })
  assert.ok(empty.examples.length)
  assert.match(empty.hint, /No review action/)
})

test('guidance does not repeat separately displayed descriptions and upload hints stay in plain product language', () => {
  const description = 'This description is already rendered by the chat.'
  const result = guidance({ kind: 'text', title: 'How would you describe this process?', description }, context)
  assert.ok(!result.hint.includes(description))
  assert.equal(result.suggestions.length, 3)
  const file = guidance({ kind: 'file', title: 'Upload the JD document.', accept: '.pdf', maxBytes: 1048576 })
  assert.match(file.hint, /^Choose the required source document\./)
  assert.doesNotMatch(file.hint, /configured|parser|nothing is uploaded/)
})

test('stage-reference guidance prefers the actual stage prefill and current stage name over the process reference', () => {
  const answers = [{ question: { kind: 'text', title: 'What is the hiring process name?' }, value: 'Client Main Hiring' }, { question: { kind: 'text', title: 'What code identifies this process?' }, value: 'CLIENT_MAIN_HIRING' }, { question: { kind: 'choice', title: 'Which name should this hiring stage use?' }, value: 'Application Screening' }]
  const initial = guidance({ kind: 'text', title: 'What short reference should identify Application Screening?', initialValue: 'APPLICATION_SCREENING', maxLength: 100 }, { ...context, answers })
  assert.deepEqual(initial.examples, ['APPLICATION_SCREENING'])
  assert.ok(initial.suggestions.every(row => row.value !== 'CLIENT_MAIN_HIRING'))
  const secondStage = guidance({ kind: 'text', title: 'What short reference should identify Technical Interview?', maxLength: 100 }, { ...context, answers: [...answers, { question: { kind: 'text', title: 'What short reference should identify Application Screening?' }, value: 'SCREEN_CANDIDATES' }, { question: { kind: 'choice', title: 'Which name should this hiring stage use?' }, value: 'Technical Interview' }] })
  assert.deepEqual(secondStage.examples, ['TECHNICAL_INTERVIEW'])
  assert.deepEqual(secondStage.suggestions.map(row => row.value), ['TECHNICAL_INTERVIEW'])
})
