import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = ts.transpileModule(readFileSync(new URL('../src/components/agentic/AgenticChat.tsx', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'Fragment' }
const walk = (node, predicate) => Array.isArray(node) ? node.flatMap(child => walk(child, predicate)) : node?.props ? [...(predicate(node.props, node) ? [node.props] : []), ...['children'].flatMap(key => walk(node.props[key], predicate))] : []
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? text(node.props.children) : ''
const options = count => Array.from({ length: count }, (_, index) => ({ value: index, label: `Choice ${index}` }))

function mount(initial = {}, reduced = false) {
  const slots = [], answers = [], timers = new Map(), scrolls = []; let cursor = 0, effects = [], tree, dirty = true, clock = 0, sequence = 0
  let props = { messages: [{ id: 'history', role: 'assistant', text: 'Previously answered full message' }], question: { id: 'q1', title: 'Which existing tool would you like to use?', choices: options(3) }, onAnswer: value => answers.push(value), ...initial }
  const originalWindow = globalThis.window, originalNow = Date.now
  globalThis.window = { matchMedia: () => ({ matches: reduced, addEventListener() {}, removeEventListener() {} }), setInterval: fn => { const id = ++sequence; timers.set(id, fn); return id }, clearInterval: id => timers.delete(id) }
  Date.now = () => clock
  const different = (a, b) => !a || !b || a.length !== b.length || a.some((value, index) => !Object.is(value, b[index]))
  const hooks = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial } }, useId: () => 'fixture-chat',
    useEffect(fn, deps) { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) { const old = slots[i]; slots[i] = { deps, cleanup: old?.cleanup }; effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = fn() }) } },
  }
  const exported = {}
  new Function('exports', 'require', source)(exported, name => name === 'react' ? hooks : name === 'react/jsx-runtime' ? jsx : name === 'antd' || name === '@ant-design/icons' ? new Proxy({}, { get: (_, key) => key === 'Input' ? { TextArea: 'TextArea' } : String(key) }) : {})
  const render = next => { props = { ...props, ...next }; let count = 0; do { dirty = false; cursor = 0; effects = []; tree = exported.default(props); effects.forEach(fn => fn()); if (++count > 30) throw Error('Chat fixture did not settle') } while (dirty); return tree }
  const one = predicate => walk(tree, predicate)[0]
  const dom = { scrollTop: 0, scrollHeight: 1000, clientHeight: 300, scrollTo: value => { scrolls.push(value); dom.scrollTop = value.top } }
  render(); one(props => props.role === 'log').ref.current = dom
  return { answers, timers, scrolls, dom, one, render, text: () => text(tree), props: () => props,
    all: predicate => walk(tree, predicate), submit: () => { one(props => props['aria-label'] === 'Answer the current question').onSubmit({ preventDefault() {} }); render() },
    click: caption => { const button = one(props => typeof props.onClick === 'function' && text(props.children).trim() === caption); assert.ok(button, caption); button.onClick(); render() },
    advance(milliseconds) { clock += milliseconds; [...timers.values()].forEach(fn => fn()); render() },
    cleanup() { slots.forEach(slot => slot?.cleanup?.()); globalThis.window = originalWindow; Date.now = originalNow },
  }
}

test('one active question exposes compact contextual choices, preserves zero and rejects duplicate sends', () => {
  const view = mount()
  try {
    assert.equal(view.all(props => props['data-testid'] === 'agentic-chat-current-question').length, 1)
    assert.equal(view.all(props => props.className?.includes('agentic-chat-chip')).length, 3)
    assert.equal(view.one(props => props.className?.includes('agentic-chat-chip')).disabled, true)
    view.advance(800)
    view.submit(); assert.deepEqual(view.answers, [])
    view.click('Choice 0'); view.submit(); view.submit(); assert.deepEqual(view.answers, [0])
    view.render({ question: { id: 'q2', title: 'Choose the next tool', choices: options(2) } }); view.advance(800); view.submit()
    assert.deepEqual(view.answers, [0], 'old answer is not applied to new question')
  } finally { view.cleanup() }
})

test('larger choice sets use one searchable input and reject forged values', () => {
  const view = mount({ question: { id: 'many', title: 'Choose employee', choices: options(6) } })
  try {
    assert.equal(view.one(props => props.showSearch).disabled, true)
    view.advance(800)
    const select = view.one(props => props.showSearch)
    assert.ok(select); assert.equal(view.all(props => props.autoSize).length, 0)
    select.onChange(999); view.render(); view.submit(); assert.deepEqual(view.answers, [])
    view.one(props => props.showSearch).onChange(5); view.render(); view.submit(); assert.deepEqual(view.answers, [5])
  } finally { view.cleanup() }
})

test('predefined text question trims answers, supports IME and Shift+Enter, then sends Enter', () => {
  const view = mount({ question: { id: 'name', title: 'What should we call it?', input: 'text', maximumLength: 40 } })
  try {
    assert.equal(view.all(props => props.autoSize).length, 1)
    assert.equal(view.one(props => props.autoSize).disabled, true)
    view.advance(800)
    let input = view.one(props => props.autoSize); input.onChange({ target: { value: '  Research role  ' } }); view.render()
    input = view.one(props => props.autoSize)
    input.onKeyDown({ key: 'Enter', shiftKey: true, nativeEvent: {}, preventDefault() {} }); assert.deepEqual(view.answers, [])
    input.onKeyDown({ key: 'Enter', shiftKey: false, nativeEvent: { isComposing: true }, preventDefault() {} }); assert.deepEqual(view.answers, [])
    input.onKeyDown({ key: 'Enter', shiftKey: false, nativeEvent: {}, preventDefault() {} }); assert.deepEqual(view.answers, ['Research role'])
  } finally { view.cleanup() }
})

test('search selection Enter cannot accidentally send a previous highlighted answer while dropdown is open', () => {
  const view = mount({ question: { id: 'many', title: 'Choose employee', choices: options(6), initialValue: 1 } })
  try {
    view.submit(); assert.deepEqual(view.answers, [], 'typing question cannot submit its prefilled answer')
    view.advance(800)
    view.one(props => props.showSearch).onDropdownVisibleChange(true); view.render()
    view.one(props => props.showSearch).onInputKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} }); assert.deepEqual(view.answers, [])
    view.one(props => props.showSearch).onChange(3); view.one(props => props.showSearch).onDropdownVisibleChange(false); view.render()
    view.one(props => props.showSearch).onInputKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} }); assert.deepEqual(view.answers, [3])
  } finally { view.cleanup() }
})

test('only current question types within800ms, skipping stops its timer, and earlier questions do not retype', () => {
  const view = mount()
  try {
    assert.match(view.text(), /Previously answered full message/)
    assert.equal(view.one(props => props.className?.includes('agentic-chat-chip')).disabled, true)
    assert.equal(view.timers.size, 1); view.advance(800); assert.equal(view.timers.size, 0)
    assert.equal(view.one(props => props.className?.includes('agentic-chat-chip')).disabled, false)
    assert.match(view.text(), /Which existing tool would you like to use/)
    view.render({ question: { id: 'q2', title: 'Another predefined question', choices: options(2) } })
    assert.equal(view.timers.size, 1); view.click('Show full message'); assert.equal(view.timers.size, 0)
    assert.equal(view.one(props => props.className?.includes('agentic-chat-chip')).disabled, false)
    view.advance(32); assert.match(view.text(), /Another predefined question/)
    view.render({ question: { id: 'q1', title: 'Which existing tool would you like to use?', choices: options(3) } })
    assert.equal(view.timers.size, 0)
  } finally { view.cleanup() }
})

test('reduced-motion displays full question with no typing timer', () => {
  const view = mount({}, true)
  try { assert.equal(view.timers.size, 0); assert.match(view.text(), /Which existing tool would you like to use/); assert.equal(view.one(props => props.className?.includes('agentic-chat-chip')).disabled, false) }
  finally { view.cleanup() }
})

test('new messages do not force scroll when reading history and Latest message restores following', () => {
  const view = mount({}, true)
  try {
    view.dom.scrollTop = 30; view.one(props => props.role === 'log').onScroll(); view.render()
    view.render({ messages: [...view.props().messages, { id: 'new', role: 'assistant', text: 'New saved result' }] })
    assert.equal(view.dom.scrollTop, 30)
    view.click('Latest message'); assert.equal(view.scrolls.at(-1).top, 1000)
    view.render({ status: 'Ready' }); assert.equal(view.dom.scrollTop, 1000)
  } finally { view.cleanup() }
})

test('busy state prevents submission and cancellation; reported errors permit explicit retry', () => {
  let canceled = 0, retried = 0
  const view = mount({ busy: true, onCancel: () => canceled++, onRetry: () => retried++, question: { id: 'busy', title: 'Review', choices: options(2), initialValue: 0 } })
  try {
    view.advance(800)
    view.submit(); assert.deepEqual(view.answers, [])
    assert.equal(view.one(props => props.className === 'agentic-chat-cancel').disabled, true)
    view.render({ busy: false }); view.submit(); assert.deepEqual(view.answers, [0])
    view.render({ error: 'Native validation needs another review.' }); view.click('Retry'); assert.equal(retried, 1)
    view.submit(); assert.deepEqual(view.answers, [0, 0]); assert.equal(canceled, 0)
  } finally { view.cleanup() }
})

test('visible guidance suggestions wait for typing, prefill an editable answer and never send it automatically', () => {
  const view = mount({ question: { id: 'guided-name', title: 'What should we call this hiring process?', input: 'text' }, guidance: { hint: 'Use the client name and adjust the wording.', examples: ['Test client hiring process'], suggestions: [{ label: 'Use suggested name', value: 'Test client hiring process' }] } })
  try {
    const suggested = () => view.one(props => props.className === 'agentic-guidance-suggestion')
    assert.ok(view.one(props => props['aria-label'] === 'Answer guidance'))
    assert.equal(suggested().disabled, true); suggested().onClick(); view.render(); assert.deepEqual(view.answers, [])
    assert.equal(view.one(props => props.autoSize).value, '')
    view.advance(800); assert.equal(suggested().disabled, false); view.click('Use suggested name')
    assert.equal(view.one(props => props.autoSize).value, 'Test client hiring process'); assert.deepEqual(view.answers, [])
    view.one(props => props.autoSize).onChange({ target: { value: 'My reviewed process name' } }); view.render(); view.submit()
    assert.deepEqual(view.answers, ['My reviewed process name'])
  } finally { view.cleanup() }
})

test('an old guidance button cannot prefill the next question after its client or question context changes', () => {
  const selected = []
  const view = mount({ question: { id: 'client55:name', title: 'Client55 process name', input: 'text' }, guidance: { hint: 'Review this name.', examples: ['Client55 hiring process'], suggestions: [{ label: 'Use client55 name', value: 'Client55 hiring process' }] }, onSuggestion: value => selected.push(value) }, true)
  try {
    const stale = view.one(props => props.className === 'agentic-guidance-suggestion').onClick
    view.render({ question: { id: 'client70:name', title: 'Client70 process name', input: 'text' }, guidance: { hint: 'Review the new client.', examples: ['Client70 hiring process'], suggestions: [{ label: 'Use client70 name', value: 'Client70 hiring process' }] } })
    stale(); view.render(); assert.deepEqual(selected, []); assert.deepEqual(view.answers, [])
    view.click('Use client70 name'); assert.deepEqual(selected, ['Client70 hiring process']); assert.deepEqual(view.answers, [])
  } finally { view.cleanup() }
})
