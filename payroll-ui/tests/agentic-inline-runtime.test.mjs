import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const compile = path => ts.transpileModule(readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const flow = {}; new Function('exports', 'require', compile('components/agentic/inlineWorkflow.ts'))(flow, () => ({}))
const questionGuidance = {}; new Function('exports', 'require', compile('components/agentic/inlineQuestionGuidance.ts'))(questionGuidance, name => name === './inlineWorkflow' ? flow : {})
const source = compile('components/agentic/InlineRecruitmentWorkflow.tsx')
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'Fragment' }
const walk = (node, predicate) => Array.isArray(node) ? node.flatMap(child => walk(child, predicate)) : node?.props ? [...(predicate(node.props, node) ? [node.props] : []), ...['children'].flatMap(key => walk(node.props[key], predicate))] : []
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }

function mount(workflow, initial = {}, guidanceOverride) {
  const slots = [], transcript = [], completed = [], canceled = [], launches = []; let cursor = 0, effects = [], dirty = true, tree, mounted = true
  let props = { task: 'application', sessionId: 'explicit-launch-1', clientId: 55, context: { clientId: 55 }, permissions: ['settings.manage'], messages: [], append: (role, text, tone) => transcript.push({ role, text, tone }), onDone: result => completed.push(result), onCancel: () => canceled.push(true), ...initial }
  const different = (a, b) => !a || !b || a.length !== b.length || a.some((value, index) => !Object.is(value, b[index]))
  const hooks = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial } },
    useEffect(fn, deps) { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) { const old = slots[i]; slots[i] = { deps, fn, cleanup: old?.cleanup }; effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = fn() }) } },
  }
  const exported = {}
  new Function('exports', 'require', source)(exported, name => name === 'react' ? hooks : name === 'react/jsx-runtime' ? jsx : name === './inlineWorkflow' ? flow
    : name === './inlineQuestionGuidance' ? guidanceOverride ? { guidanceForInlineQuestion: guidanceOverride } : questionGuidance
    : name === './workflows' ? { runRecruitmentInlineWorkflow: async (task, ctx) => { launches.push({ task, clientId: ctx.clientId }); return workflow(task, ctx) } }
      : name === './AgenticChat' ? { __esModule: true, default: 'AgenticChat' }
        : name === 'antd' || name === '@ant-design/icons' ? new Proxy({}, { get: (_, key) => key === 'Input' ? { TextArea: 'TextArea' } : String(key) }) : {})
  const render = next => { props = { ...props, ...next }; if (!mounted) return; let count = 0; do { dirty = false; cursor = 0; effects = []; tree = exported.default(props); effects.forEach(fn => fn()); if (++count > 30) throw Error('Inline runtime did not settle') } while (dirty) }
  const flush = async () => { for (let i = 0; i < 15; i++) { await Promise.resolve(); render() } }
  const chat = () => walk(tree, (_props, node) => node.type === 'AgenticChat')[0]
  render()
  return { transcript, completed, canceled, launches, render, flush, chat,
    composer(locked = false) { return chat().composer?.({ locked, animating: false }) },
    one: predicate => walk(tree, predicate)[0],
    input(locked = false) { return walk(chat().composer?.({ locked, animating: false }), props => typeof props.onChange === 'function')[0] },
    async submit(value) { if (value !== undefined) { const input = this.input(); if (input) input.onChange(input.type === 'number' ? { target: { value: value === null ? '' : String(value) } } : typeof value === 'string' && !input.mode && input.type !== 'file' && !('precision' in input) ? { target: { value } } : value); render() } chat().composer?.({ locked: false, animating: false }).props.onSubmit({ preventDefault() {} }); await flush() },
    strictReplay() { for (const slot of slots) if (slot?.fn) { slot.cleanup?.(); slot.cleanup = slot.fn() } },
    unmount() { mounted = false; slots.forEach(slot => slot?.cleanup?.()) },
  }
}

test('runtime renders exactly the conversation and keeps text/file/number review controls inside its composer', async () => {
  const view = mount(async (_, ctx) => { await ctx.ask({ kind: 'text', title: 'What is the role name?' }); return { message: 'done' } })
  await view.flush()
  assert.equal(view.one((_, node) => node.type === 'AgenticChat')?.question.title, 'What is the role name?')
  assert.equal(view.one((_, node) => /Drawer|RecruitmentEditor|Modal/.test(String(node.type))), undefined)
  assert.equal(view.input().autoSize.maxRows, 5)
  assert.equal(view.composer(true).props.children[0].props.children.props.disabled, true)
  view.unmount(); await view.flush()
})

test('choice whitelist and duplicate-answer guard allow zero once and never replay the mutation on rerender', async () => {
  const writes = []
  const view = mount(async (_, ctx) => { const value = await ctx.ask({ kind: 'choice', title: 'Choose role', choices: [{ value: 0, label: 'Role zero' }, { value: 1, label: 'Role one' }] }); if (ctx.alive()) writes.push(value); return { message: 'Saved' } })
  await view.flush(); view.chat().onAnswer(999); await view.flush(); assert.deepEqual(writes, [])
  const answer = view.chat().onAnswer; answer(0); answer(0); await view.flush()
  view.render({ permissions: ['settings.manage'], context: { clientId: 55 }, messages: [...view.transcript] }); await view.flush()
  assert.deepEqual(writes, [0]); assert.equal(view.launches.length, 1); assert.equal(view.completed.length, 1)
  view.unmount()
})

test('StrictMode setup/cleanup replay does not launch a second business workflow', async () => {
  const writes = []
  const view = mount(async (_, ctx) => { const value = await ctx.ask({ kind: 'choice', title: 'Confirm', choices: [{ value: 'yes', label: 'Confirm' }] }); writes.push(value); return { message: 'Saved' } })
  view.strictReplay(); await view.flush(); assert.equal(view.launches.length, 1)
  view.chat().onAnswer('yes'); await view.flush(); assert.deepEqual(writes, ['yes']); view.unmount()
})

test('pause rejects the pending question and a retained answer callback cannot save afterward', async () => {
  const writes = []
  const view = mount(async (_, ctx) => { const value = await ctx.ask({ kind: 'choice', title: 'Confirm', choices: [{ value: 'yes', label: 'Confirm' }] }); writes.push(value); return { message: 'Saved' } })
  await view.flush(); const oldAnswer = view.chat().onAnswer
  view.chat().onCancel(); oldAnswer('yes'); await view.flush()
  assert.equal(view.canceled.length, 1); assert.deepEqual(writes, []); assert.equal(view.completed.length, 0); view.unmount()
})

test('client switch unmounts old session, rejects old pending input and isolates next client launch', async () => {
  const writes = [], workflow = async (_, ctx) => { const value = await ctx.ask({ kind: 'choice', title: 'Confirm', choices: [{ value: 'yes', label: 'Confirm' }] }); if (ctx.alive()) writes.push({ clientId: ctx.clientId, value }); return { message: 'Saved' } }
  const previous = mount(workflow); await previous.flush(); const stale = previous.chat().onAnswer; previous.unmount()
  const next = mount(workflow, { clientId: 70, context: { clientId: 70 }, sessionId: 'client70-explicit-launch' }); await next.flush()
  stale('yes'); await previous.flush(); assert.deepEqual(writes, [])
  next.chat().onAnswer('yes'); await next.flush(); assert.deepEqual(writes, [{ clientId: 70, value: 'yes' }]); assert.equal(previous.completed.length, 0); next.unmount()
})

test('closing during an in-flight save cannot deliver stale completion or reissue its request', async () => {
  const pending = deferred(), writes = []
  const view = mount(async (_, ctx) => { await ctx.ask({ kind: 'choice', title: 'Confirm', choices: [{ value: 'yes', label: 'Save' }] }); writes.push('one request'); await pending.promise; return { message: 'Saved' } })
  await view.flush(); view.chat().onAnswer('yes'); await view.flush(); assert.deepEqual(writes, ['one request']); assert.equal(view.chat().busy, true)
  view.unmount(); pending.resolve(); await view.flush()
  assert.deepEqual(writes, ['one request']); assert.equal(view.completed.length, 0)
})

test('rich number/multi/file inputs apply shared validation before advancing the actual runtime', async () => {
  const values = []
  const view = mount(async (_, ctx) => { values.push(await ctx.ask({ kind: 'number', title: 'Openings', min: 1, max: 5, precision: 0 })); values.push(await ctx.ask({ kind: 'multi', title: 'People', choices: [{ value: 7, label: 'Person7' }, { value: 8, label: 'Person8' }] })); values.push(await ctx.ask({ kind: 'file', title: 'Resume', accept: '.txt' })); return { message: 'Reviewed' } })
  await view.flush(); await view.submit(1.5); assert.deepEqual(values, []); assert.match(view.chat().error, /decimal places/)
  await view.submit(2); assert.deepEqual(values, [2]); await view.submit([7, 7]); assert.equal(values.length, 1)
  await view.submit([7, 8]); assert.equal(values.length, 2)
  view.input().onChange({ target: { files: [new File(['bad'], 'bad.exe')] } }); view.render(); await view.submit(); assert.equal(values.length, 2)
  const file = new File(['valid'], 'resume.txt'); view.input().onChange({ target: { files: [file] } }); view.render(); await view.submit()
  assert.equal(values[2], file); assert.equal(view.completed.length, 1); view.unmount()
})

test('required count questions reject text, negatives, nonfinite, empty, fractions and out-of-range input without resolving or saving', async () => {
  const resolved = [], writes = []
  const view = mount(async (_, ctx) => {
    resolved.push(await ctx.ask({ kind: 'number', title: 'Number of openings', required: true, min: 1, max: 5000, precision: 0 }))
    await ctx.ask({ kind: 'choice', title: 'Review openings before save', choices: [{ value: 'confirm', label: 'Save' }] })
    writes.push(resolved[0]); return { message: 'Saved' }
  })
  await view.flush()
  for (const invalid of ['abc', -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '', null, undefined, 0, 5001, 1.25]) {
    view.chat().onAnswer(invalid); await view.flush()
    assert.deepEqual(resolved, [], `invalid value ${String(invalid)} must leave question pending`)
    assert.deepEqual(writes, []); assert.equal(view.completed.length, 0)
    assert.equal(view.chat().question.title, 'Number of openings'); assert.ok(view.chat().error)
  }
  await view.submit(2); assert.deepEqual(resolved, [2]); assert.deepEqual(writes, [])
  view.chat().onAnswer('confirm'); await view.flush(); assert.deepEqual(writes, [2]); assert.equal(view.completed.length, 1); view.unmount()
})

test('a reported workflow error retains transcript and rerender never retries a failed mutation', async () => {
  let mutations = 0
  const view = mount(async (_, ctx) => { await ctx.ask({ kind: 'choice', title: 'Confirm', choices: [{ value: 'yes', label: 'Save' }] }); mutations++; throw Error('Native request rejected the reviewed values.') })
  await view.flush(); view.chat().onAnswer('yes'); await view.flush(); assert.match(view.chat().error, /Native request rejected/)
  view.render({ messages: [...view.transcript] }); await view.flush(); assert.equal(mutations, 1); assert.equal(view.completed.length, 0); assert.equal(view.transcript.some(row => row.role === 'user'), true); view.unmount()
})

test('editing a prefilled native numeric field cannot submit the old value after invalid raw input', async () => {
  const writes = []
  const view = mount(async (_, ctx) => {
    const count = await ctx.ask({ kind: 'number', title: 'Openings', initialValue: 2, min: 1, max: 5, precision: 0, suggestions: [1, 2, 3] })
    await ctx.ask({ kind: 'review', title: 'Confirm openings' }); writes.push(count); return { message: 'Saved' }
  })
  await view.flush()
  assert.equal(view.input().type, 'number'); assert.equal(view.input().inputMode, 'numeric')
  for (const raw of ['abc', '', '-1', '6', '1.5', '1e2']) {
    view.input().onChange({ target: { value: raw } }); view.render(); await view.submit()
    assert.equal(view.chat().question.title, 'Openings', raw); assert.deepEqual(writes, [])
  }
  view.input().onChange({ target: { value: '3' } }); view.render(); await view.submit()
  assert.equal(view.chat().question.title, 'Confirm openings'); assert.deepEqual(writes, [])
  view.chat().onAnswer('confirm'); await view.flush(); assert.deepEqual(writes, [3]); view.unmount()
})

test('a retained callback from the previous question cannot answer the next question with the same choice value', async () => {
  const writes = []
  const view = mount(async (_, ctx) => {
    await ctx.ask({ kind: 'choice', title: 'Review candidate', choices: [{ value: 'confirm', label: 'Confirm candidate' }] })
    await ctx.ask({ kind: 'choice', title: 'Confirm final save', choices: [{ value: 'confirm', label: 'Save record' }] })
    writes.push('saved'); return { message: 'Saved' }
  })
  await view.flush(); const previousAnswer = view.chat().onAnswer; previousAnswer('confirm'); await view.flush()
  assert.equal(view.chat().question.title, 'Confirm final save')
  previousAnswer('confirm'); await view.flush(); assert.deepEqual(writes, [])
  view.chat().onAnswer('confirm'); await view.flush(); assert.deepEqual(writes, ['saved']); view.unmount()
})

test('suggested text only fills the editable answer; manual override and explicit Send own the saved value', async () => {
  const answers = []
  const view = mount(async (_, ctx) => { answers.push(await ctx.ask({ kind: 'text', title: 'What is the hiring process name?', maxLength: 100 })); return { message: 'Saved' } }, { clientName: 'Test client' })
  await view.flush()
  const suggested = view.chat().guidance.suggestions.find(row => typeof row.value === 'string')
  assert.ok(suggested, 'a process-name question should offer contextual editable suggestions')
  view.chat().onSuggestion(suggested.value); view.render(); await view.flush()
  assert.equal(view.input().value, suggested.value); assert.deepEqual(answers, []); assert.equal(view.completed.length, 0)
  view.input().onChange({ target: { value: 'My reviewed role title' } }); view.render(); await view.flush()
  assert.equal(view.input().value, 'My reviewed role title'); assert.deepEqual(answers, [])
  await view.submit(); assert.deepEqual(answers, ['My reviewed role title']); assert.equal(view.completed.length, 1); view.unmount()
})

test('runtime independently filters invalid helper suggestions and preserves numeric raw validation after selection', async () => {
  const answers = []
  const view = mount(async (_, ctx) => { answers.push(await ctx.ask({ kind: 'number', title: 'Number of openings', min: 1, max: 5, precision: 0 })); return { message: 'Saved' } }, {}, () => ({
    hint: 'Use a positive whole count.', examples: ['2 openings'], suggestions: [
      { label: 'Invalid negative', value: -2 }, { label: 'Invalid fraction', value: 1.5 }, { label: 'Invalid text', value: 'abc' }, { label: 'Invalid infinity', value: Infinity }, { label: 'Invalid upper bound', value: 6 }, { label: 'Valid two', value: 2 },
    ],
  }))
  await view.flush(); assert.deepEqual(view.chat().guidance.suggestions, [{ label: 'Valid two', value: 2 }])
  view.chat().onSuggestion(-2); view.render(); assert.equal(view.input().value, '')
  view.chat().onSuggestion(2); view.render(); assert.equal(view.input().value, '2'); assert.deepEqual(answers, [])
  await view.submit(-4); assert.deepEqual(answers, []); assert.match(view.chat().error, /at least 1/); assert.equal(view.input().value, '-4')
  await view.submit(3); assert.deepEqual(answers, [3]); assert.equal(view.completed.length, 1); view.unmount()
})

test('retained suggestion callbacks cannot replace a later answer or carry a value into another client', async () => {
  const writes = [], fixed = () => ({ hint: 'Use a reviewed title.', examples: ['Research officer'], suggestions: [{ label: 'Use suggested title', value: 'Research officer' }] })
  const first = mount(async (_, ctx) => { await ctx.ask({ kind: 'text', title: 'Role name' }); writes.push(await ctx.ask({ kind: 'text', title: 'Department name', initialValue: 'Research' })); return { message: 'Saved' } }, {}, fixed)
  await first.flush(); const oldSuggestion = first.chat().onSuggestion
  await first.submit('Reviewed role'); oldSuggestion('Stale title'); first.render(); assert.equal(first.input().value, 'Research'); assert.deepEqual(writes, [])
  const previousClientSuggestion = first.chat().onSuggestion; first.unmount()
  const next = mount(async (_, ctx) => { writes.push(await ctx.ask({ kind: 'text', title: 'Role name' })); return { message: 'Saved' } }, { clientId: 70, context: { clientId: 70 }, sessionId: 'suggestions-client70' }, fixed)
  await next.flush(); previousClientSuggestion('Another client title'); await next.flush()
  assert.equal(next.input().value, ''); assert.deepEqual(writes, []); assert.equal(next.completed.length, 0); next.unmount()
})

test('every question kind receives useful guidance and examples without auto-answering review or file questions', async () => {
  const cases = [
    { kind: 'text', title: 'What is the role name?' }, { kind: 'number', title: 'How many openings?', min: 1, precision: 0 },
    { kind: 'choice', title: 'Which job?', choices: [{ value: 7, label: 'Reviewed role' }] }, { kind: 'multi', title: 'Which panel members?', choices: [{ value: 7, label: 'Panel member' }] },
    { kind: 'file', title: 'Upload the resume', accept: '.pdf,.docx' }, { kind: 'date', title: 'Joining date' },
    { kind: 'datetime', title: 'Interview start time' }, { kind: 'review', title: 'Review the offer before saving', rows: [{ label: 'Role', value: 'Reviewed role' }] },
  ]
  for (const question of cases) {
    let resolved = false
    const view = mount(async (_, ctx) => { await ctx.ask(question); resolved = true; return { message: 'Saved' } })
    await view.flush(); const guidance = view.chat().guidance
    assert.ok(typeof guidance.hint === 'string' && guidance.hint.trim(), `${question.kind} hint`)
    assert.ok(Array.isArray(guidance.examples) && guidance.examples.some(example => typeof example === 'string' && example.trim()), `${question.kind} examples`)
    assert.equal(resolved, false); assert.equal(view.completed.length, 0)
    if (['choice', 'review', 'file'].includes(question.kind)) assert.deepEqual(guidance.suggestions, [])
    view.unmount()
  }
})
