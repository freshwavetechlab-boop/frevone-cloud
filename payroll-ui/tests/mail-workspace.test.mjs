import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const load = (file, overrides = {}) => {
  const exports = {}
  const code = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
  new Function('exports', 'require', code)(exports, name => name.endsWith('.css') ? {} : Object.hasOwn(overrides, name) ? overrides[name] : require(name))
  return exports
}
const utility = load('../src/utils/mailWorkspace.ts')
const ok = data => ({ ok: true, data })
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes }); return { promise, resolve } }
const draft = extra => ({ id: 17, mode: 'New', revision: 1, status: 'Draft', updatedAtUtc: '2026-11-28T00:00:00Z', attachmentFieldConfigurationId: 73, to: ['candidate@example.invalid'], cc: [], bcc: [], subject: 'Offer', body: '<p>Full message.</p>', attachments: [], ...extra })

function hooksRuntime() {
  const slots = [], timers = new Map()
  let cursor = 0, dirty = false, effects = [], timerId = 0
  const changed = (a, b) => !a || !b || a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]))
  const hooks = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial } },
    useMemo(build, dependencies) { const i = cursor++; if (!slots[i] || changed(slots[i].dependencies, dependencies)) slots[i] = { dependencies, value: build() }; return slots[i].value },
    useCallback(fn, dependencies) { return hooks.useMemo(() => fn, dependencies) },
    useEffect(fn, dependencies) { const i = cursor++; if (!slots[i] || changed(slots[i].dependencies, dependencies)) { const previous = slots[i]; slots[i] = { dependencies }; effects.push(() => { previous?.cleanup?.(); slots[i].cleanup = fn() }) } },
  }
  return { hooks, render(fn) { let result, count = 0; do { dirty = false; cursor = 0; result = fn(); effects.splice(0).forEach(effect => effect()); if (++count > 40) throw new Error('Hooks did not settle') } while (dirty); return result },
    clock: { setTimeout(fn) { const id = ++timerId; timers.set(id, fn); return id }, clearTimeout(id) { timers.delete(id) }, dispatchEvent() {} },
    tick() { const pending = [...timers.values()]; timers.clear(); pending.forEach(fn => fn()) }, close() { slots.forEach(slot => slot?.cleanup?.()) } }
}
function mountDraft(extras = {}) {
  const runtime = hooksRuntime()
  let context = { scopeKey: 'user:1:client:55', session: { mode: 'New' } }, result
  const calls = []
  const adapter = { createDraft: async input => { calls.push(['create', input]); return ok(draft()) }, loadDraft: async id => { calls.push(['load', id]); return ok(draft({ id })) },
    saveDraft: async (id, fields) => { calls.push(['save', id, fields]); return ok(draft({ ...fields, id, revision: fields.revision + 1 })) },
    sendDraft: async (id, request) => { calls.push(['send', id, request]); return ok({ draftId: id, queueId: 901, status: 'Queued' }) }, deleteDraft: async id => { calls.push(['delete', id]); return ok(null) }, ...extras }
  const { useMailDraft } = load('../src/hooks/useMailDraft.ts', { react: runtime.hooks, '../utils/mailWorkspace': utility })
  const render = next => { context = { ...context, ...next }; result = runtime.render(() => useMailDraft(adapter, context.scopeKey, context.session)); return result }
  render()
  return { calls, current: () => result, render, async flush() { for (let i = 0; i < 8; i++) { await Promise.resolve(); render() } return result }, close: runtime.close }
}

test('mail recipient validation uses deduplicated 100-recipient total and UTF-8 body limits', () => {
  assert.deepEqual(utility.normalizeMailRecipients(['A@example.invalid; B@example.invalid', 'a@example.invalid']), ['a@example.invalid', 'b@example.invalid'])
  assert.match(utility.mailDraftValidation(draft({ to: [] })), /To recipient/)
  assert.match(utility.mailDraftValidation(draft({ cc: ['bad-address'] })), /valid email/)
  assert.match(utility.mailDraftValidation(draft({ subject: 'Subject\r\nBcc: injected' })), /one line/)
  assert.equal(utility.mailDraftValidation(draft({ body: 'é'.repeat(500_000) })), '')
  assert.match(utility.mailDraftValidation(draft({ body: 'é'.repeat(500_001) })), /1 MB/)
  const to = Array.from({ length: 100 }, (_, i) => `recipient${i}@example.invalid`)
  assert.equal(utility.mailDraftValidation(draft({ to, cc: [to[0]] })), '')
  assert.match(utility.mailDraftValidation(draft({ to, bcc: ['other@example.invalid'] })), /100/)
})

test('the common thread preserves full escaped plain-text bodies and unique incoming/outgoing identities', () => {
  const input = { id: 1, source: 'Incoming', subject: 'Hello', body: '', bodyText: '<script>unsafe</script>\nFull final line', status: 'Received', dateUtc: '2026-11-28T00:00:00Z', attachments: [], toAddresses: [], ccAddresses: [], bccAddresses: [] }
  const incoming = utility.mailMessageForConversation(input), outgoing = utility.mailMessageForConversation({ ...input, source: 'Outgoing' })
  assert.equal(incoming.messageKey, 'Incoming:1'); assert.equal(outgoing.messageKey, 'Outgoing:1')
  assert.ok(incoming.body.includes('&lt;script&gt;unsafe&lt;/script&gt;<br>Full final line'))
  assert.equal(incoming.direction, 'Inbound'); assert.equal(outgoing.direction, 'Outbound')
  assert.equal(utility.mailMessageForConversation({ ...input, direction: 'Outbound' }).direction, 'Outbound')
})

test('a notification opens its exact message even when it is outside the current list page', async () => {
  const view = mountWorkspace({}, { initialMessage: { source: 'Incoming', id: 99 } })
  try {
    await view.flush()
    assert.ok(view.calls.some(call => call[0] === 'detail' && call[1] === 'Incoming' && call[2] === 99))
    assert.ok(view.find(node => node.type === 'SharedThread'))
    assert.equal(view.find(node => node.type === 'SharedThread').props.detail.messages[0].id, 99)
  } finally { view.close() }
})

test('unavailable mailbox setup keeps messages usable and displays unknown counts rather than false zeros', async () => {
  const view = mountWorkspace({ setup: async () => ({ ok: false, data: null, error: 'Request timed out.' }) })
  try {
    await view.flush()
    assert.ok(view.find(node => node.type === 'Alert' && /Mailbox settings\/counts: Request timed out/.test(node.props.message)))
    for (const name of ['Inbox unread count', 'Sent total count', 'Outbox total count', 'Drafts total count', 'Archived total count']) assert.equal(textOf(view.find(node => node.props['aria-label'] === name)), '—')
    assert.ok(view.find(node => node.props['aria-label'] === 'Open Candidate reply'))
  } finally { view.close() }
})

test('drafts persist partial fields and revision before an explicit save', async () => {
  const view = mountDraft()
  try {
    await view.flush(); view.current().update({ to: ['MANAGER@example.invalid; manager@example.invalid'], body: '' }); view.render()
    const saved = await view.current().save(); view.render()
    assert.equal(saved.revision, 2); assert.deepEqual(saved.to, ['manager@example.invalid']); assert.equal(saved.body, '')
    assert.equal(view.calls.filter(([kind]) => kind === 'send').length, 0)
  } finally { view.close() }
})

test('uncertain sends retry the same saved revision/request ID and cannot mutate attachments or recipients', async () => {
  let sends = 0, uploads = 0
  const view = mountDraft({ sendDraft: async (id, request) => { view.calls.push(['send', id, request]); return ++sends === 1 ? { ok: false, data: null, error: 'Response lost after queue commit.' } : ok({ draftId: id, queueId: 901, status: 'Queued' }) }, uploadAttachment: async () => { uploads++; return ok(null) } })
  try {
    await view.flush()
    assert.equal(await view.current().send(), null); view.render()
    assert.equal(view.current().locked, true); assert.equal(view.current().canRetry, true)
    view.current().update({ subject: 'Changed', to: ['other@example.invalid'] }); await view.current().upload({ name: 'late.pdf' })
    const result = await view.current().send(); view.render()
    assert.equal(result.queueId, 901); assert.equal(view.current().draft.subject, 'Offer'); assert.equal(uploads, 0)
    const requests = view.calls.filter(([kind]) => kind === 'send')
    assert.equal(requests.length, 2); assert.deepEqual(requests[0], requests[1]); assert.equal(requests[0][2].revision, 2)
    assert.equal(view.calls.filter(([kind]) => kind === 'save').length, 1)
  } finally { view.close() }
})

test('serialized secure uploads block send until all files finish', async () => {
  const one = deferred(), two = deferred(), files = []
  const view = mountDraft({ uploadAttachment: async (value, file) => { files.push([value.id, file.name]); return files.length === 1 ? one.promise : two.promise } })
  try {
    await view.flush(); const first = view.current().upload({ name: 'one.pdf' }), second = view.current().upload({ name: 'two.pdf' }); await view.flush()
    assert.equal(await view.current().send(), null); assert.equal(files.length, 1)
    one.resolve(ok({ id: 1, publicId: 'one', fileName: 'one.pdf', fileSizeBytes: 100 })); await first; await view.flush()
    assert.equal(files.length, 2); assert.equal(await view.current().send(), null)
    two.resolve(ok({ id: 2, publicId: 'two', fileName: 'two.pdf', fileSizeBytes: 100 })); await second; await view.flush()
    assert.equal(view.current().draft.attachments.length, 2); assert.ok(await view.current().send())
  } finally { view.close() }
})

test('a stale scope save response never sends a message or overwrites another scope', async () => {
  const saved = deferred()
  const view = mountDraft({ saveDraft: () => saved.promise })
  try {
    await view.flush(); const former = view.current(), sending = former.send()
    view.render({ scopeKey: 'user:1:client:62' }); await view.flush()
    saved.resolve(ok(draft({ subject: 'Former client', revision: 2 }))); await sending; await view.flush()
    former.update({ subject: 'Stale event' })
    assert.equal(view.current().draft.subject, 'Offer'); assert.equal(view.calls.some(([kind]) => kind === 'send'), false)
  } finally { view.close() }
})

test('removing a forwarded original removes only that draft reference, even without entity public IDs', async () => {
  const first = { id: 71, publicId: '', contentKey: 'release:71', fileName: 'Original offer.pdf', fileSizeBytes: 20, isOriginal: true }
  const second = { id: 72, publicId: '', contentKey: 'release:72', fileName: 'Other original.pdf', fileSizeBytes: 20, isOriginal: true }
  const removed = []
  const view = mountDraft({ createDraft: async () => ok(draft({ attachments: [first, second] })), loadDraft: async () => ok(draft({ revision: 2, attachments: [second] })), removeAttachment: async (value, file) => { removed.push([value.id, file.contentKey]); return ok(null) } })
  try {
    await view.flush(); view.current().update({ subject: 'Unsaved forward edit' }); view.render()
    await view.current().remove(first); view.render()
    assert.deepEqual(removed, [[17, 'release:71']]); assert.deepEqual(view.current().draft.attachments, [second]); assert.equal(view.current().draft.revision, 2); assert.equal(view.current().draft.subject, 'Unsaved forward edit')
    await view.current().save(); view.render(); assert.ok(await view.current().send())
    assert.equal(view.calls.filter(call => call[0] === 'send')[0][2].revision, 4)
  }
  finally { view.close() }
})

test('scoped adapters retain their base/client on all operations and detach originals rather than deleting source entities', async () => {
  const calls = []
  const api = { getJsonResult: async (...args) => { calls.push(['get', ...args]); return ok(null) }, postJson: async (...args) => { calls.push(['post', ...args]); return ok(null) }, deleteJson: async (...args) => { calls.push(['delete', ...args]); return ok(null) }, apiRequest: async (...args) => { calls.push(['request', ...args]); return { ok: true, json: async () => null } } }
  const { createMailWorkspaceAdapter } = load('../src/services/mailWorkspaceService.ts', { './apiClient': api, './attachmentService': { deleteEntityAttachment: async id => { calls.push(['entity-delete', id]); return ok(null) } } })
  const adapter = createMailWorkspaceAdapter({ basePath: '/api/recruitment/document-roster/rows/101/mailbox/', clientId: 55 })
  await adapter.setup(); await adapter.list({ folder: 'Inbox', page: 2, pageSize: 25, search: 'a & b', unreadOnly: true, fromDate: '2026-11-01', status: 'Received' }); await adapter.thread('a/b?c'); await adapter.createDraft({ mode: 'Reply', source: { kind: 'Incoming', id: 71 } }); await adapter.saveDraft(17, { ...draft(), revision: 3 }); await adapter.sendDraft(17, { requestId: 'id', revision: 3 }); await adapter.state('Incoming', 71, { isRead: true }); await adapter.retryFiles(71)
  await adapter.removeAttachment(draft(), { id: 71, publicId: '', contentKey: 'release:71', isOriginal: true }); await adapter.removeAttachment(draft(), { id: 8, publicId: 'new-file' })
  for (const call of calls.filter(call => call[0] !== 'entity-delete')) { const url = new URL(call[1], 'http://fixture.invalid'); assert.ok(url.pathname.startsWith('/api/recruitment/document-roster/rows/101/mailbox/')); assert.equal(url.searchParams.get('clientId'), '55') }
  const listed = new URL(calls.find(call => call[0] === 'get' && call[1].includes('/messages?'))[1], 'http://fixture.invalid')
  assert.equal(listed.searchParams.get('search'), 'a & b'); assert.equal(listed.searchParams.get('fromDate'), '2026-11-01')
  assert.ok(calls.some(call => call[0] === 'delete' && call[1].includes('/drafts/17/attachments/release%3A71')))
  assert.ok(calls.some(call => call[0] === 'post' && call[1] === '/api/recruitment/document-roster/rows/101/mailbox/messages/Incoming/71/retry-files?clientId=55'))
  assert.deepEqual(calls.filter(call => call[0] === 'entity-delete'), [['entity-delete', 'new-file']])
})

test('history attachment previews remain on the authorized scoped message route and never fall back to global entity tickets', async () => {
  const requests = [], opened = [], previousWindow = globalThis.window
  globalThis.window = { open: (...args) => opened.push(args), setTimeout: fn => { fn(); return 1 } }
  const { createMailWorkspaceAdapter } = load('../src/services/mailWorkspaceService.ts', { './apiClient': { apiRequest: async url => { requests.push(url); return new Response(new Blob(['LOCAL PDF'], { type: 'application/pdf' })) } }, './attachmentService': { openAttachmentWithTicket() { throw new Error('History must not use a global entity ticket') } } })
  try {
    const adapter = createMailWorkspaceAdapter({ basePath: '/api/recruitment/offers/41/mailbox?scope=own', clientId: 55 })
    await adapter.previewAttachment({ id: 71, publicId: '', fileName: 'Offer.pdf', contentKey: 'release:71', messageSource: 'Outgoing', messageId: 8 })
    assert.equal(requests[0], '/api/recruitment/offers/41/mailbox/messages/Outgoing/8/attachments/release%3A71/content?scope=own&clientId=55')
    assert.equal(opened.length, 1); assert.ok(opened[0][0].startsWith('blob:'))
    await assert.rejects(() => adapter.previewAttachment({ id: 71, publicId: 'other-entity-guid', fileName: 'No route.pdf', messageId: 8 }), /authenticated content reference/)
  } finally { globalThis.window = previousWindow }
})

test('HTML/SVG attachments and server-forced downloads never open active same-origin blob previews', async () => {
  const previousWindow = globalThis.window, previousDocument = globalThis.document, opens = [], downloads = []
  let contentType = 'text/html', disposition = ''
  globalThis.window = { open: url => opens.push(url), setTimeout: fn => { fn(); return 1 } }
  globalThis.document = { createElement: () => { const anchor = { click() { downloads.push({ href: anchor.href, filename: anchor.download }) } }; return anchor } }
  const { createMailWorkspaceAdapter } = load('../src/services/mailWorkspaceService.ts', { './apiClient': { apiRequest: async () => new Response(new Blob(['<script>active content</script>'], { type: contentType }), { headers: { 'content-disposition': disposition } }) }, './attachmentService': {} })
  const adapter = createMailWorkspaceAdapter(), file = { id: 71, publicId: '', fileName: 'Mail attachment', contentKey: 'entity:71', messageSource: 'Incoming', messageId: 8 }
  try {
    for (const type of ['text/html', 'application/xhtml+xml', 'image/svg+xml', 'application/octet-stream']) { contentType = type; await adapter.previewAttachment(file) }
    assert.equal(opens.length, 0); assert.equal(downloads.length, 4)
    contentType = 'application/pdf'; disposition = 'attachment; filename="report.pdf"'; await adapter.previewAttachment(file)
    assert.equal(opens.length, 0); assert.equal(downloads.length, 5)
    disposition = 'inline'; await adapter.previewAttachment(file); assert.equal(opens.length, 1)
  } finally { globalThis.window = previousWindow; globalThis.document = previousDocument }
})

test('attachment preview failures are reported inside the draft composer', async () => {
  const view = mountDraft({ previewAttachment: async () => { throw new Error('Attachment access expired.') } })
  try { await view.flush(); await view.current().preview({ id: 1, publicId: 'file', fileName: 'File.pdf' }); view.render(); assert.equal(view.current().error, 'Attachment access expired.') }
  finally { view.close() }
})

const textOf = node => Array.isArray(node) ? node.map(textOf).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? textOf(node.props.children) : ''
const walk = node => Array.isArray(node) ? node.flatMap(walk) : node?.props ? [node, ...walk(node.props.children)] : []
function mountWorkspace(extras = {}, propOverrides = {}) {
  const runtime = hooksRuntime(), calls = []
  const row = { id: 1, source: 'Incoming', threadKey: 'thread:1', messageId: 'message:1', subject: 'Candidate reply', preview: 'Complete message', fromAddress: 'candidate@example.invalid', fromName: 'Candidate', toAddresses: ['hr@example.invalid'], ccAddresses: [], bccAddresses: [], status: 'Received', dateUtc: '2026-11-28T00:00:00Z', isRead: false, isStarred: false, isArchived: false, hasAttachments: false, attachmentCount: 0 }
  const setup = { fromAddress: 'hr@example.invalid', fromName: 'HR', settingsConfigured: true, deliveryEnabled: true, deliveryPaused: false, imapEnabled: true, canCompose: true, canSync: false, folders: [{ name: 'Inbox', total: 1, unread: 1 }, { name: 'Sent', total: 1, unread: 0 }] }
  const adapter = { setup: async () => ok(setup), list: async query => { calls.push(['list', query]); return ok({ items: [{ ...row }], total: 1, page: query.page, pageSize: query.pageSize }) }, detail: async (source, id) => { calls.push(['detail', source, id]); return ok({ ...row, source, id, body: '<p>Full body</p>', bodyText: 'Full body', headers: {}, references: [], attachments: [] }) }, thread: async key => { calls.push(['thread', key]); return ok({ threadKey: key, messages: [] }) }, state: async (...args) => { calls.push(['state', ...args]); return ok(null) }, ...extras }
  const Input = Object.assign('Input', { Search: 'InputSearch' })
  const antd = Object.fromEntries(['Alert', 'Button', 'Checkbox', 'Dropdown', 'Empty', 'Pagination', 'Popover', 'Select', 'Space', 'Spin', 'Tag', 'Tooltip'].map(key => [key, key])); antd.Input = Input
  const { default: Workspace } = load('../src/components/MailWorkspace.tsx', { react: runtime.hooks, antd, './AuthGate': { useAuthSession: () => ({ user: { id: 1, displayName: 'Reviewer' } }) }, '../hooks/useRecruitmentPreferences': { useSessionPreference: (_key, fallback) => runtime.hooks.useState(fallback) },
    '../utils/mailWorkspace': utility, './CommunicationEmailConversation': { __esModule: true, default: 'SharedThread' }, './CommunicationComposeSurface': { CommunicationAttachmentArea: 'SharedAttachmentArea' }, './MailDraftComposer': { __esModule: true, default: 'SharedDraftComposer' },
  })
  let props = { adapter, scopeKey: 'user:1:client:55', ...propOverrides }, tree
  const previousWindow = globalThis.window; globalThis.window = runtime.clock
  const render = next => { props = { ...props, ...next }; tree = runtime.render(() => Workspace(props)); return tree }
  render()
  return { calls, row, render, tree: () => tree, nodes: () => walk(tree), find: predicate => walk(tree).find(predicate), async flush() { for (let i = 0; i < 10; i++) { runtime.tick(); await Promise.resolve(); render() } return tree }, close() { runtime.close(); globalThis.window = previousWindow } }
}

test('opening unread mail updates its row, reading actions and unread count without removing the selected filtered message', async () => {
  const view = mountWorkspace()
  try {
    await view.flush()
    const unread = walk(view.find(node => node.type === 'Popover').props.content).find(node => node.type === 'Checkbox' && textOf(node) === 'Unread only')
    unread.props.onChange({ target: { checked: true } }); view.render(); await view.flush()
    view.find(node => node.props['aria-label'] === 'Open Candidate reply').props.onClick(); view.render(); await view.flush()
    assert.ok(view.calls.some(call => call[0] === 'state' && call[3].isRead === true))
    assert.ok(view.find(node => node.type === 'Button' && textOf(node) === 'Mark unread'))
    const row = view.find(node => node.props.className?.startsWith('mail-workspace-row'))
    assert.equal(row.props.className.includes('is-unread'), false)
    const inbox = view.find(node => node.type === 'button' && textOf(node).trim().startsWith('Inbox'))
    assert.ok(textOf(inbox).trim().endsWith('0'))
    assert.ok(view.find(node => node.type === 'SharedThread').props.blockRemoteContent)
    assert.equal(view.calls.filter(call => call[0] === 'list').at(-1)[1].unreadOnly, true)
    view.find(node => node.type === 'Button' && textOf(node) === 'Reply all').props.onClick(); view.render()
    const composer = view.find(node => node.type === 'SharedDraftComposer')
    assert.equal(composer.props.session.mode, 'ReplyAll'); assert.deepEqual(composer.props.session.source, { kind: 'Incoming', id: 1 })
  } finally { view.close() }
})

test('scoped read-only mailbox hides New and global Sync, and defaults to existing sent mail', async () => {
  const view = mountWorkspace({ setup: async () => ok({ fromAddress: 'hr@example.invalid', canCompose: false, canSync: false, settingsConfigured: true, folders: [{ name: 'Inbox', total: 0, unread: 0 }, { name: 'Sent', total: 4, unread: 0 }] }) }, { composeModes: ['Reply'], readOnlyTo: true })
  try {
    await view.flush()
    assert.equal(view.nodes().some(node => node.type === 'Button' && ['New message', 'Sync mailbox'].includes(textOf(node))), false)
    assert.equal(view.calls.filter(call => call[0] === 'list').at(-1)[1].folder, 'Sent')
    const search = view.find(node => node.props['aria-label'] === 'Search mail'); search.props.onChange({ target: { value: 'Research' } }); view.render(); await view.flush()
    assert.equal(view.calls.filter(call => call[0] === 'list').at(-1)[1].search, 'Research')
  } finally { view.close() }
})

test('compact header buttons keep accessible labels and mobile More uses the same message state actions', async () => {
  const view = mountWorkspace()
  try {
    await view.flush()
    for (const label of ['New message', 'Refresh mail', 'Filter mail']) assert.ok(view.find(node => node.props['aria-label'] === label))
    view.find(node => node.props['aria-label'] === 'Open Candidate reply').props.onClick(); view.render(); await view.flush()
    assert.ok(view.find(node => node.props['aria-label'] === 'Back to messages'))
    assert.ok(view.find(node => node.props['aria-label'] === 'More message actions'))
    const menu = view.find(node => node.type === 'Dropdown').props.menu
    assert.deepEqual(menu.items.map(item => item.label), ['Mark unread', 'Archive'])
    menu.items.find(item => item.key === 'archive').onClick(); await view.flush()
    assert.ok(view.calls.some(call => call[0] === 'state' && call[3].isArchived === true))
  } finally { view.close() }
})

test('incoming attachment retry is a guarded scoped action and refreshes the repaired detail', async () => {
  let retries = 0, detailReads = 0
  const pending = deferred(), busy = []
  const view = mountWorkspace({
    detail: async () => { detailReads++; return ok({ ...view.row, body: '<p>Full body</p>', bodyText: 'Full body', headers: {}, references: [], attachments: [], attachmentStatus: retries ? 'Saved' : 'Retry', attachmentError: retries ? '' : 'Some original files could not be retrieved.' }) },
    retryFiles: async id => { assert.equal(id, 1); await pending.promise; retries++; return ok(null) },
  }, { onBusyChange: value => busy.push(value) })
  try {
    await view.flush(); view.find(node => node.props['aria-label'] === 'Open Candidate reply').props.onClick(); view.render(); await view.flush()
    const warning = view.find(node => node.type === 'Alert' && node.props.message === 'Some original files could not be retrieved.')
    assert.equal(textOf(warning.props.action), 'Retry files')
    warning.props.action.props.onClick(); warning.props.action.props.onClick(); view.render(); await view.flush()
    assert.ok(busy.includes(true)); assert.equal(retries, 0)
    pending.resolve(); await view.flush()
    assert.equal(retries, 1); assert.ok(detailReads >= 2)
    assert.equal(view.nodes().some(node => node.type === 'Alert' && node.props.message === 'Some original files could not be retrieved.'), false)
    assert.equal(busy.at(-1), false)
  } finally { view.close() }
})

test('incoming sync remains disabled until it is enabled in the existing Email settings', async () => {
  let synced = 0
  const view = mountWorkspace({ setup: async () => ok({ fromAddress: 'hr@example.invalid', settingsConfigured: true, imapEnabled: false, canSync: true, folders: [] }), sync: async () => { synced++; return ok(null) } })
  try {
    await view.flush(); const sync = view.find(node => node.props['aria-label'] === 'Sync mailbox')
    assert.equal(sync.props.disabled, true); assert.equal(sync.props.title, 'Enable incoming mail in the existing Email settings')
    sync.props.onClick(); await view.flush(); assert.equal(synced, 0)
  } finally { view.close() }
})

test('remote-content policy is passed to the existing sanitizer before HTML enters the shared thread', () => {
  let options
  const { default: Thread } = load('../src/components/CommunicationEmailConversation.tsx', { dompurify: { __esModule: true, default: { sanitize(_body, config) { options = config; return '<table><tbody><tr><td>Safe content</td></tr></tbody></table>' } } }, '../services/attachmentService': {} })
  const html = renderToStaticMarkup(React.createElement(Thread, { blockRemoteContent: true, senderName: 'HR', detail: { employeeName: 'Candidate', destination: 'candidate@example.invalid', messages: [{ id: 1, direction: 'Inbound', body: '<img src="https://tracker.invalid/open"><div style="background:url(https://tracker.invalid)">Mail</div>', status: 'Sent', createdAtUtc: '2026-11-28T00:00:00Z', attachments: [] }] } }))
  for (const tag of ['img', 'style', 'link', 'iframe', 'svg', 'video']) assert.ok(options.FORBID_TAGS.includes(tag))
  for (const attribute of ['src', 'srcset', 'style', 'background', 'poster']) assert.ok(options.FORBID_ATTR.includes(attribute))
  assert.ok(html.includes('Safe content')); assert.equal(html.includes('tracker.invalid'), false)
})

test('the reusable draft UI renders the real shared composer and keeps fixed To, copies and safe-retry controls', () => {
  let editorProps
  const Editor = props => { editorProps = props; return React.createElement('div', { 'data-testid': 'shared-rich-editor' }) }
  const shared = load('../src/components/CommunicationComposeSurface.tsx', { './CommunicationRichEditor': { __esModule: true, default: Editor } })
  const antd = require('antd'), Drawer = props => React.createElement('div', {}, props.children, props.footer)
  const recipientProps = [], RecipientInput = load('../src/components/MailRecipientInput.tsx', { '../utils/mailWorkspace': utility }).default
  let locked = false
  const { default: Composer } = load('../src/components/MailDraftComposer.tsx', { antd: { ...antd, Drawer }, '../utils/mailWorkspace': utility, './CommunicationComposeSurface': { __esModule: true, ...shared },
    './CommunicationEmailConversation': { __esModule: true, default: () => null },
    './MailRecipientInput': { __esModule: true, default: props => { recipientProps.push(props); return React.createElement(RecipientInput, props) } },
    '../hooks/useMailDraft': { useMailDraft: () => ({ draft: draft({ cc: ['manager@example.invalid'], bcc: ['hr@example.invalid'], body: '<p>Complete quoted body with final paragraph.</p>' }), loading: false, saving: false, uploading: false, sending: false, locked, error: '', canRetry: locked, validationError: '', update() {}, save() {}, send() {}, upload() {}, remove() {}, discard() {}, preview() {} }) },
  })
  const recipients = async () => ok({ items: [] })
  const props = { adapter: { recipients, uploadAttachment() {}, removeAttachment() {}, previewAttachment() {} }, scopeKey: 'scoped', session: { mode: 'ReplyAll' }, senderName: 'HR', readOnlyTo: true, onClose() {}, onSent() {} }
  const html = renderToStaticMarkup(React.createElement(Composer, props))
  assert.ok(html.includes('communication-compose-surface')); assert.ok(html.includes('candidate@example.invalid'))
  assert.equal(html.includes('To email addresses'), false)
  assert.ok(html.includes('Cc email addresses')); assert.ok(html.includes('Bcc email addresses'))
  assert.ok(html.includes('manager@example.invalid')); assert.ok(html.includes('hr@example.invalid'))
  assert.equal(editorProps.value, '<p>Complete quoted body with final paragraph.</p>')
  assert.equal(recipientProps.length, 2); assert.ok(recipientProps.every(input => input.loadSuggestions === recipients && input.scopeKey === 'scoped'))
  recipientProps.length = 0
  const editable = renderToStaticMarkup(React.createElement(Composer, { ...props, readOnlyTo: false }))
  assert.ok(editable.includes('To email addresses'))
  assert.deepEqual(recipientProps.map(input => input.label), ['To email addresses', 'Cc email addresses', 'Bcc email addresses'])
  assert.ok(recipientProps.every(input => input.loadSuggestions === recipients && input.scopeKey === 'scoped'))
  locked = true
  const retry = renderToStaticMarkup(React.createElement(Composer, props))
  assert.ok(retry.includes('Retry same send')); assert.equal(editorProps.disabled, true)
})
