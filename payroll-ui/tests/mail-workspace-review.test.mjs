import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const compile = (file, overrides = {}) => {
  const exports = {}, source = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
  new Function('exports', 'require', source)(exports, name => name.endsWith('.css') ? {} : Object.hasOwn(overrides, name) ? overrides[name] : require(name))
  return exports
}
const ok = data => ({ ok: true, data }), denied = status => ({ ok: false, data: null, status, error: 'Mailbox access denied.' })
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes }); return { promise, resolve } }
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? text(node.props.children) : ''
const walk = node => Array.isArray(node) ? node.flatMap(walk) : node?.props ? [node, ...walk(node.props.children)] : []
const message = (id = 1, extra = {}) => ({ id, source: 'Incoming', direction: 'Inbound', threadKey: `thread:${id}`, messageId: `message:${id}`, subject: `Mail ${id}`, preview: `Preview ${id}`, fromAddress: 'candidate@example.invalid', fromName: 'Candidate', toAddresses: ['hr@example.invalid'], ccAddresses: [], bccAddresses: [], status: 'Received', dateUtc: '2026-11-29T00:00:00Z', isRead: true, isStarred: false, isArchived: false, hasAttachments: false, attachmentCount: 0, body: `<p>Private body ${id}</p>`, bodyText: `Private body ${id}`, headers: {}, references: [], attachments: [], ...extra })
const setup = () => ({ fromAddress: 'hr@example.invalid', fromName: 'HR', settingsConfigured: true, deliveryEnabled: true, deliveryPaused: false, imapEnabled: true, canCompose: true, canSync: false, folders: [{ name: 'Inbox', total: 1, unread: 1 }] })

function mount(overrides = {}, propOverrides = {}) {
  const slots = [], timers = new Map(), preferences = [], events = [], calls = []
  let cursor = 0, dirty = false, effects = [], timerId = 0, tree
  let user = { id: 7, isActive: true, mustChangePassword: false, clientId: 55, recruitmentScopeMode: 'AssignedLocations', recruitmentLocationIds: [17], permissions: ['recruitment.offer.issue', 'recruitment.offer.view'], roles: ['recruiter'] }
  const different = (a, b) => !a || !b || a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]))
  const hooks = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial } },
    useMemo(build, dependencies) { const i = cursor++; if (!slots[i] || different(slots[i].dependencies, dependencies)) slots[i] = { dependencies, value: build() }; return slots[i].value },
    useEffect(fn, dependencies) { const i = cursor++; if (!slots[i] || different(slots[i].dependencies, dependencies)) { const previous = slots[i]; slots[i] = { dependencies }; effects.push(() => { previous?.cleanup?.(); slots[i].cleanup = fn() }) } },
  }
  const adapter = {
    setup: async () => { calls.push(['setup']); return ok(setup()) },
    list: async query => { calls.push(['list', query]); return ok({ items: [message()], total: 1, page: query.page, pageSize: query.pageSize }) },
    detail: async (source, id) => { calls.push(['detail', source, id]); return ok(message(id)) },
    thread: async key => { calls.push(['thread', key]); return ok({ threadKey: key, messages: [] }) },
    state: async (...args) => { calls.push(['state', ...args]); return ok(null) }, ...overrides,
  }
  const antd = Object.fromEntries(['Alert', 'Button', 'Checkbox', 'Dropdown', 'Empty', 'Pagination', 'Popover', 'Select', 'Space', 'Spin', 'Tag', 'Tooltip'].map(key => [key, key]))
  antd.Input = { Search: 'Search' }
  const { default: Workspace } = compile('../src/components/MailWorkspace.tsx', { react: hooks, antd,
    '@ant-design/icons': new Proxy({}, { get: (_target, key) => String(key) }),
    './AuthGate': { useAuthSession: () => ({ user }) }, '../hooks/useRecruitmentPreferences': { useSessionPreference: (key, fallback) => { preferences.push(key); return hooks.useState(fallback) } },
    '../utils/mailWorkspace': compile('../src/utils/mailWorkspace.ts'), './CommunicationEmailConversation': { __esModule: true, default: 'SharedThread' }, './CommunicationComposeSurface': { CommunicationAttachmentArea: 'SharedAttachments' }, './MailDraftComposer': { __esModule: true, default: 'SharedComposer' },
  })
  const previousWindow = globalThis.window
  globalThis.window = { setTimeout(fn) { const id = ++timerId; timers.set(id, fn); return id }, clearTimeout(id) { timers.delete(id) }, dispatchEvent(event) { events.push(event.type) } }
  let props = { adapter, scopeKey: 'candidate:55:record:1', ...propOverrides }
  const render = (next, runEffects = true) => {
    props = { ...props, ...next }; let count = 0
    do { dirty = false; cursor = 0; tree = Workspace(props); if (runEffects) effects.splice(0).forEach(effect => effect()); if (++count > 40) throw new Error('Mailbox hooks did not settle') } while (runEffects && dirty)
    return tree
  }
  render()
  return { calls, events, preferences, render, user: changes => { user = { ...user, ...changes } }, nodes: () => walk(tree), find: predicate => walk(tree).find(predicate),
    open() { walk(tree).find(node => node.props['aria-label'] === 'Open Mail 1').props.onClick(); render() },
    refresh() { walk(tree).find(node => node.props['aria-label'] === 'Refresh mail').props.onClick(); render() },
    async flush() { for (let i = 0; i < 12; i++) { const pending = [...timers.values()]; timers.clear(); pending.forEach(fn => fn()); await Promise.resolve(); render() } },
    close() { slots.forEach(slot => slot?.cleanup?.()); globalThis.window = previousWindow },
  }
}

test('an exact incoming deep link opens its authorized record outside the first result page', async () => {
  const view = mount({}, { initialMessage: { source: 'Incoming', id: 99 } })
  try { await view.flush(); assert.ok(view.calls.some(call => call[0] === 'detail' && call[1] === 'Incoming' && call[2] === 99)); assert.equal(view.find(node => node.type === 'SharedThread').props.detail.messages[0].id, 99) }
  finally { view.close() }
})

test('failed detail reload cannot restore a cached body or its reply actions', async () => {
  let fail = false
  const view = mount({ detail: async () => fail ? denied(403) : ok(message()) })
  try {
    await view.flush(); view.open(); await view.flush(); assert.ok(view.find(node => node.type === 'SharedThread'))
    fail = true; view.refresh(); await view.flush()
    assert.equal(view.find(node => node.type === 'SharedThread'), undefined)
    assert.equal(view.nodes().some(node => node.type === 'Button' && ['Reply', 'Reply all', 'Forward'].includes(text(node))), false)
    assert.ok(view.find(node => node.type === 'Alert' && node.props.message === 'Mailbox access denied.'))
  } finally { view.close() }
})

test('a failed thread fetch keeps only the successfully refreshed message', async () => {
  let fail = false
  const view = mount({ detail: async () => ok(message(1, { body: fail ? 'Fresh valid body' : 'Original body' })), thread: async () => fail ? { ok: false, data: null, error: 'Thread temporarily unavailable.' } : ok({ threadKey: 'thread:1', messages: [] }) })
  try { await view.flush(); view.open(); await view.flush(); fail = true; view.refresh(); await view.flush(); assert.equal(view.find(node => node.type === 'SharedThread').props.detail.messages[0].body, 'Fresh valid body') }
  finally { view.close() }
})

test('setup denial clears capabilities and rejects late list/thread responses', async () => {
  let refreshing = false
  const pendingSetup = deferred(), pendingList = deferred(), pendingThread = deferred()
  const busy = [], view = mount({ setup: async () => refreshing ? pendingSetup.promise : ok(setup()), list: async query => refreshing ? pendingList.promise : ok({ items: [message()], total: 1, page: query.page, pageSize: query.pageSize }), thread: async () => refreshing ? pendingThread.promise : ok({ threadKey: 'thread:1', messages: [] }) }, { onBusyChange: value => busy.push(value) })
  try {
    await view.flush(); view.open(); await view.flush()
    view.find(node => node.props['aria-label'] === 'New message').props.onClick(); view.render(); view.find(node => node.type === 'SharedComposer').props.onBusyChange(true); view.render()
    refreshing = true; view.refresh(); await view.flush()
    pendingSetup.resolve(denied(403)); await view.flush()
    pendingList.resolve(ok({ items: [message()], total: 1, page: 1, pageSize: 25 })); pendingThread.resolve(ok({ threadKey: 'thread:1', messages: [message()] })); await view.flush()
    assert.equal(view.find(node => node.type === 'SharedThread'), undefined)
    assert.equal(view.find(node => node.props['aria-label'] === 'Open Mail 1'), undefined)
    assert.equal(view.find(node => node.props['aria-label'] === 'New message'), undefined)
    assert.equal(view.find(node => node.type === 'SharedComposer'), undefined); assert.equal(busy.at(-1), false)
    assert.equal(text(view.find(node => node.props['aria-label'] === 'Inbox unread count')), '—')
  } finally { view.close() }
})

test('list denial cannot be overwritten by a late successful setup response', async () => {
  let refreshing = false
  const pendingSetup = deferred(), pendingList = deferred()
  const view = mount({ setup: async () => refreshing ? pendingSetup.promise : ok(setup()), list: async query => refreshing ? pendingList.promise : ok({ items: [message()], total: 1, page: query.page, pageSize: query.pageSize }) })
  try {
    await view.flush(); view.open(); await view.flush(); refreshing = true; view.refresh(); await view.flush()
    pendingList.resolve(denied(401)); await view.flush(); pendingSetup.resolve(ok(setup())); await view.flush()
    assert.equal(view.find(node => node.type === 'SharedThread'), undefined); assert.equal(view.find(node => node.props['aria-label'] === 'Open Mail 1'), undefined); assert.equal(view.find(node => node.props['aria-label'] === 'New message'), undefined)
  } finally { view.close() }
})

test('transient list failures retain permitted records and capabilities', async () => {
  let fail = false
  const view = mount({ list: async query => fail ? { ok: false, data: null, status: 503, error: 'Temporary list failure.' } : ok({ items: [message()], total: 1, page: query.page, pageSize: query.pageSize }) })
  try { await view.flush(); view.open(); await view.flush(); fail = true; view.refresh(); await view.flush(); assert.ok(view.find(node => node.props['aria-label'] === 'Open Mail 1')); assert.ok(view.find(node => node.props['aria-label'] === 'New message')); assert.ok(view.find(node => node.type === 'SharedThread')) }
  finally { view.close() }
})

test('failed mark-read is retried on refresh so its incoming notice can clear', async () => {
  let attempts = 0
  const view = mount({ detail: async () => ok(message(1, { isRead: false })), state: async () => ++attempts === 1 ? { ok: false, data: null, status: 503, error: 'Read status failed.' } : ok(null) })
  try {
    await view.flush(); view.open(); await view.flush(); assert.equal(attempts, 1); assert.equal(view.events.length, 0)
    view.refresh(); await view.flush(); assert.equal(attempts, 2); assert.ok(view.events.includes('hrms:actions-changed'))
  } finally { view.close() }
})

test('grant changes hide cached mail and compose locks immediately without putting grants into preference keys', async () => {
  const busy = [], view = mount({}, { onBusyChange: value => busy.push(value) })
  try {
    await view.flush(); view.open(); await view.flush()
    view.find(node => node.props['aria-label'] === 'New message').props.onClick(); view.render()
    view.find(node => node.type === 'SharedComposer').props.onBusyChange(true); view.render(); assert.equal(busy.at(-1), true)
    const preferenceKeys = [...new Set(view.preferences)], previousCalls = view.calls.length
    view.user({ permissions: ['recruitment.offer.view', 'recruitment.offer.issue'] }); view.render(); await view.flush()
    assert.ok(view.find(node => node.type === 'SharedThread')); assert.ok(view.find(node => node.type === 'SharedComposer')); assert.equal(view.calls.length, previousCalls)
    view.user({ recruitmentLocationIds: [21] }); view.render(undefined, false)
    assert.equal(view.find(node => node.type === 'SharedThread'), undefined); assert.equal(view.find(node => node.type === 'SharedComposer'), undefined); assert.equal(view.find(node => node.props['aria-label'] === 'Open Mail 1'), undefined)
    await view.flush(); assert.equal(busy.at(-1), false)
    assert.deepEqual([...new Set(view.preferences)], preferenceKeys); assert.ok(preferenceKeys.every(key => !key.includes('recruitment.offer') && !key.includes('access:')))
    assert.ok(view.calls.length > previousCalls)
  } finally { view.close() }
})
