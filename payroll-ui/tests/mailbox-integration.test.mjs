import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const require = createRequire(import.meta.url), h = React.createElement
const compile = file => ts.transpileModule(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const load = (file, resolve, expose = '') => { const exports = {}; new Function('exports', 'require', compile(file) + expose)(exports, resolve); return exports }
let identity = { id: 9, isActive: true, mustChangePassword: false, clientId: null, clientAccessMode: 'Legacy', permissions: ['settings.manage'] }
const calls = [], mounted = []
const api = { getJsonResult: (...args) => { calls.push(args); return Promise.resolve({ ok: true, data: {} }) }, postJson: (...args) => { calls.push(args); return Promise.resolve({ ok: true, data: {} }) }, deleteJson: (...args) => { calls.push(args); return Promise.resolve({ ok: true, data: {} }) } }
const native = name => name === 'react' || name === 'react/jsx-runtime' || name === 'antd' || name === '@ant-design/icons' ? require(name) : undefined
const mailboxService = load('services/mailWorkspaceService.ts', name => name === './apiClient' ? api : {})
const accessModule = load('utils/mailboxAccess.ts', name => name === './clientAccess' ? { isSelectedClientUser: user => user?.clientAccessMode?.toLowerCase() === 'selected' } : {})
const workspace = props => { mounted.push(props); return h('div', { 'data-mail-workspace': props.scopeKey }, props.title) }
const auth = { useAuthSession: () => ({ user: identity }) }
const shared = name => native(name) || (name.endsWith('.css') ? {} : name === './MailWorkspace' ? { __esModule: true, default: workspace } : name === './AuthGate' ? auth : name === '../services/mailWorkspaceService' ? mailboxService : name === '../utils/mailboxAccess' ? accessModule : {})
const incoming = load('components/NotificationIncomingMail.tsx', shared)

test('SMTP and IMAP configuration remain in one original Email settings card with one save', () => {
  const settings = load('components/NotificationSettings.tsx', name => native(name) || (name === './NotificationIncomingMail' ? incoming : {}), '\nexports.ChannelConfiguration = ChannelConfiguration;')
  const html = renderToStaticMarkup(h(settings.ChannelConfiguration, { smtp: { isEnabled: true, deliveryPaused: false, host: 'smtp.example.invalid', port: 587, enableSsl: true, userName: 'sender@example.invalid', password: '', fromEmail: 'sender@example.invalid', fromName: 'HR', imapEnabled: true, imapHost: 'imap.example.invalid', imapPort: 993, imapFolder: 'INBOX' }, setSmtp() {}, saveSmtp: async () => {}, providers: [], onConfigure() {}, onTest: async () => {}, testingProviderId: 0 }))
  assert.match(html, /id="communication-email-settings"/)
  assert.match(html, /SMTP host/)
  assert.match(html, /IMAP host/)
  assert.match(html, /imap\.example\.invalid/)
  assert.equal((html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) || []).filter(button => button.includes('Save email settings')).length, 1)
  assert.doesNotMatch(html, /data-mail-workspace/)
})

test('the existing mailbox settings tab mounts the shared viewer without another credential form', () => {
  mounted.length = 0
  const html = renderToStaticMarkup(h(incoming.default, { smtp: {}, onSynced() {} }))
  assert.equal(mounted.length, 1)
  assert.equal(mounted[0].adapter, mailboxService.globalMailWorkspaceAdapter)
  assert.doesNotMatch(html, /IMAP host|SMTP host|type="password"/)
  identity = { ...identity, clientAccessMode: 'Selected' }
  renderToStaticMarkup(h(incoming.default, { smtp: {}, onSynced() {} }))
  assert.equal(mounted.length, 1, 'a client-restricted account must never mount the raw mailbox adapter')
  identity = { ...identity, clientAccessMode: 'Legacy' }
})

test('candidate conversations reuse the same workspace with only their exact scoped adapter', async () => {
  const wrapped = load('components/RecruitmentMailConversation.tsx', name => name === 'antd' ? { Button: props => h('button', null, props.children), Drawer: props => h('section', null, props.children) } : shared(name)).default
  for (const [sourceType, segment] of [['Roster', 'document-roster/rows'], ['Offer', 'offers']]) {
    mounted.length = 0; calls.length = 0
    renderToStaticMarkup(h(wrapped, { clientId: 55, sourceId: 17, sourceType, onClose() {} }))
    const adapter = mounted[0].adapter
    assert.notEqual(adapter, mailboxService.globalMailWorkspaceAdapter)
    await adapter.setup()
    await adapter.list({ folder: 'Inbox', page: 1, pageSize: 25, search: 'reply' })
    await adapter.createDraft({ mode: 'ReplyAll', source: { kind: 'Incoming', id: 20 } })
    for (const [url] of calls) {
      assert.ok(url.startsWith(`/api/recruitment/${segment}/17/mailbox/`), url)
      assert.match(url, /[?&]clientId=55(?:&|$)/)
      assert.doesNotMatch(url, /^\/api\/communication\/mailbox/)
    }
  }
})

test('incoming notifications open the exact shared message and cannot fall back from client context to the company inbox', async () => {
  const Viewer = load('components/IncomingMailNotificationViewer.tsx', name => name === 'antd' ? {
    Button: props => h('button', null, props.children), Drawer: props => h('section', null, props.children), Alert: props => h('div', null, props.message),
  } : shared(name)).default
  const previous = identity
  try {
    identity = { ...identity, clientAccessMode: 'Selected', assignedClientIds: [55] }
    mounted.length = 0; calls.length = 0
    renderToStaticMarkup(h(Viewer, { notice: { id: 47, contextType: 'Roster', contextId: 17, clientId: 55 }, scopeKey: 'notice', onClose() {} }))
    assert.equal(mounted.length, 1); assert.deepEqual(mounted[0].initialMessage, { source: 'Incoming', id: 47 })
    await mounted[0].adapter.setup()
    assert.match(calls[0][0], /^\/api\/recruitment\/document-roster\/rows\/17\/mailbox\/setup\?clientId=55$/)
    mounted.length = 0; calls.length = 0
    const denied = renderToStaticMarkup(h(Viewer, { notice: { id: 47 }, scopeKey: 'notice', onClose() {} }))
    assert.equal(mounted.length, 0); assert.equal(calls.length, 0); assert.match(denied, /outside your current mailbox access/)
    identity = previous; mounted.length = 0
    renderToStaticMarkup(h(Viewer, { notice: { id: 47 }, scopeKey: 'notice', onClose() {} }))
    assert.equal(mounted.length, 1); await mounted[0].adapter.setup()
    assert.equal(calls[0][0], '/api/communication/mailbox/setup')
  } finally { identity = previous }
})
