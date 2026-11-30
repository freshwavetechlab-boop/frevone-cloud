import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const load = (file, overrides = {}) => {
  const exports = {}
  const code = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
  new Function('exports', 'require', code)(exports, name => name.endsWith('.css') ? {} : Object.hasOwn(overrides, name) ? overrides[name] : require(name))
  return exports
}
const utility = load('../src/utils/mailWorkspace.ts')
const ok = items => ({ ok: true, data: { items } })
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes }); return { promise, resolve } }
function mount(extra = {}) {
  const slots = [], timers = new Map(), changes = []
  let cursor = 0, dirty = false, effects = [], timerId = 0, result
  const previousWindow = globalThis.window
  globalThis.window = { setTimeout(fn, delay) { const id = ++timerId; timers.set(id, { fn, delay }); return id }, clearTimeout(id) { timers.delete(id) } }
  const different = (a, b) => !a || !b || a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]))
  const hooks = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial } },
    useEffect(fn, dependencies) { const i = cursor++; if (!slots[i] || different(slots[i].dependencies, dependencies)) { const previous = slots[i]; slots[i] = { dependencies }; effects.push(() => { previous?.cleanup?.(); slots[i].cleanup = fn() }) } },
  }
  const api = load('../src/components/MailRecipientInput.tsx', { react: hooks, antd: { Select: 'Select', Spin: 'Spin' }, '../utils/mailWorkspace': utility })
  let props = { scopeKey: 'client:55:locations:17', label: 'Cc email addresses', value: [], onChange: values => changes.push(values), ...extra }
  const render = next => {
    props = { ...props, ...next }; let count = 0
    do { dirty = false; cursor = 0; result = api.default(props); effects.splice(0).forEach(effect => effect()); if (++count > 30) throw new Error('Recipient input did not settle') } while (dirty)
    return result.props
  }
  render()
  return { api, changes, render, current: () => result.props, delays: () => [...timers.values()].map(item => item.delay),
    tick() { const pending = [...timers.values()]; timers.clear(); pending.forEach(item => item.fn()) },
    async flush() { for (let i = 0; i < 8; i++) { await Promise.resolve(); render() } },
    close() { slots.forEach(slot => slot?.cleanup?.()); globalThis.window = previousWindow },
  }
}

test('recipient suggestions load lazily, use bounded searches and retain names alongside raw email values', async () => {
  const calls = [], view = mount({ loadSuggestions: async (search, limit) => { calls.push([search, limit]); return ok([{ email: 'MANAGER@example.invalid', displayName: 'Reporting Manager' }, { email: 'used@example.invalid', source: 'History' }]) } })
  try {
    await view.flush(); assert.deepEqual(calls, [])
    view.current().onFocus(); view.render(); assert.deepEqual(view.delays(), [100]); assert.deepEqual(calls, [])
    view.tick(); await view.flush()
    assert.deepEqual(calls, [['', 25]])
    assert.deepEqual(view.current().options, [{ value: 'manager@example.invalid', label: 'Reporting Manager <manager@example.invalid>' }, { value: 'used@example.invalid', label: 'used@example.invalid' }])
    view.current().onSearch('Mana'); view.render(); assert.deepEqual(view.delays(), [250]); assert.deepEqual(view.current().options, [])
    view.tick(); await view.flush(); assert.deepEqual(calls.at(-1), ['Mana', 25])
  } finally { view.close() }
})

test('typed new addresses and pasted email lists work with or without a directory', () => {
  const view = mount()
  try {
    view.current().onChange(['New@Example.invalid; other@example.invalid', 'new@example.invalid'])
    assert.deepEqual(view.changes, [['new@example.invalid', 'other@example.invalid']])
    assert.equal(view.current().mode, 'tags'); assert.equal(view.current().filterOption, false)
    assert.deepEqual(view.current().tokenSeparators, [',', ';'])
  } finally { view.close() }
})

test('typing a full display name does not create address tags at spaces in the actual rc-select tokenizer', () => {
  const { getSeparatedContent } = require('rc-select/lib/utils/valueUtil')
  const view = mount()
  try {
    assert.equal(getSeparatedContent('Synthetic Reporting Manager', view.current().tokenSeparators), null)
    assert.deepEqual(getSeparatedContent('first@example.invalid;second@example.invalid', view.current().tokenSeparators), ['first@example.invalid', 'second@example.invalid'])
    view.current().onSearch('Synthetic Reporting Manager'); view.render()
    assert.equal(view.current().searchValue, 'Synthetic Reporting Manager'); assert.deepEqual(view.changes, [])
  } finally { view.close() }
})

test('lookup errors do not block manual entry and do not disclose server diagnostic text', async () => {
  const view = mount({ loadSuggestions: async () => ({ ok: false, data: { items: [] }, error: 'Private diagnostic record 999' }) })
  try {
    view.current().onFocus(); view.render(); view.tick(); await view.flush()
    assert.equal(view.current().loading, false); assert.deepEqual(view.current().options, [])
    assert.ok(view.current().notFoundContent.props.children.includes('You can still enter an email address.'))
    assert.equal(view.current().notFoundContent.props.children.includes('999'), false)
    view.current().onChange(['manual@example.invalid']); assert.deepEqual(view.changes, [['manual@example.invalid']])
  } finally { view.close() }
})

test('stale scope and provider responses never disclose another client location directory', async () => {
  const old = deferred(), current = deferred(), view = mount({ loadSuggestions: () => old.promise })
  try {
    view.current().onFocus(); view.render(); view.tick(); await view.flush()
    view.render({ scopeKey: 'client:62:locations:21', loadSuggestions: () => current.promise })
    assert.deepEqual(view.current().options, []); assert.equal(view.current().searchValue, '')
    view.current().onFocus(); view.render()
    view.tick(); await view.flush()
    old.resolve(ok([{ email: 'unrelated-client@example.invalid' }])); await view.flush(); assert.deepEqual(view.current().options, [])
    current.resolve(ok([{ email: 'permitted-client@example.invalid' }])); await view.flush()
    assert.deepEqual(view.current().options.map(item => item.value), ['permitted-client@example.invalid'])
  } finally { view.close() }
})

test('stale search responses are ignored and disabled send snapshots cannot fetch or change recipients', async () => {
  const first = deferred(), second = deferred(), calls = []
  const view = mount({ loadSuggestions: search => { calls.push(search); return search === 'first' ? first.promise : second.promise } })
  try {
    view.current().onSearch('first'); view.render(); view.tick(); await view.flush()
    view.current().onSearch('second'); view.render(); view.tick(); await view.flush()
    first.resolve(ok([{ email: 'stale@example.invalid' }])); await view.flush(); assert.deepEqual(view.current().options, [])
    second.resolve(ok([{ email: 'second@example.invalid' }])); await view.flush(); assert.equal(view.current().options[0].value, 'second@example.invalid')
    view.render({ disabled: true }); view.current().onFocus(); view.current().onSearch('third'); view.current().onChange(['blocked@example.invalid']); view.render(); view.tick(); await view.flush()
    assert.deepEqual(calls, ['first', 'second']); assert.deepEqual(view.changes, []); assert.deepEqual(view.current().options, [])
  } finally { view.close() }
})

test('corrupt, duplicate and already-selected suggestions are omitted without changing the entered list', () => {
  const view = mount()
  try {
    const options = view.api.recipientSuggestionOptions([null, {}, { email: 'invalid' }, { email: 'first@example.invalid', displayName: 'First' }, { email: 'FIRST@example.invalid' }, { email: 'selected@example.invalid' }, { email: 'copy@example.invalid' }], ['Selected@example.invalid', 'copy@example.invalid'])
    assert.deepEqual(options, [{ value: 'first@example.invalid', label: 'First <first@example.invalid>' }])
  } finally { view.close() }
})

test('generic and initial-offer directory services encode searches and retain the authorized client scope', async () => {
  const calls = [], api = { getJsonResult: async (...args) => { calls.push(args); return ok([]) } }
  const { createMailWorkspaceAdapter } = load('../src/services/mailWorkspaceService.ts', { './apiClient': api, './attachmentService': {} })
  const { getOfferMailRecipients } = load('../src/services/recruitmentOfferMailService.ts', { './apiClient': api })
  const adapter = createMailWorkspaceAdapter({ basePath: '/api/recruitment/offers/41/mailbox', clientId: 55 })
  await adapter.recipients('name & accounts@example.invalid')
  await getOfferMailRecipients(55, 'name + suffix@example.invalid')
  const scoped = new URL(calls[0][0], 'https://fixture.invalid'), initial = new URL(calls[1][0], 'https://fixture.invalid')
  assert.equal(scoped.pathname, '/api/recruitment/offers/41/mailbox/recipients'); assert.equal(scoped.searchParams.get('clientId'), '55'); assert.equal(scoped.searchParams.get('search'), 'name & accounts@example.invalid'); assert.equal(scoped.searchParams.get('limit'), '25')
  assert.equal(initial.pathname, '/api/recruitment/document-roster/mail-recipients'); assert.equal(initial.searchParams.get('clientId'), '55'); assert.equal(initial.searchParams.get('search'), 'name + suffix@example.invalid')
})
