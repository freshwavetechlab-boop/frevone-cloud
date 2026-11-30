import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ConfigProvider, Alert, Button, Drawer, Space, Tag } from 'antd'
import DOMPurify from 'dompurify'
import 'antd/dist/reset.css'
import '/src/index.css'
import '/src/OrganizationSetup.css'
import '/src/ModuleDrawer.css'
import '/src/AppShell.css'
import theme from '/src/theme/hrmsTheme'
import MailWorkspace from '/src/components/MailWorkspace'
import ToastProvider from '/src/components/ToastProvider'
import type { MailAttachment, MailDraft, MailMessageDetail, MailRecipientSuggestion, MailWorkspaceAdapter } from '/src/types/mailWorkspace'

// This injected adapter never uses fetch, credentials, a database, or SMTP.
const audit: unknown[] = [], drafts = new Map<number, MailDraft>(), queues = new Map<string, unknown>()
const records: (MailMessageDetail & { folder: string; originalFolder?: string })[] = []
let nextId = 1000, setupFailures = 0
const success = <T,>(data: T) => ({ ok: true, data })
const emit = (action: string, payload?: unknown) => { audit.unshift({ action, payload, at: new Date().toISOString() }); window.dispatchEvent(new Event('local:mailbox-audit')) }
const self = 'recruitment@example.invalid'
const directory: MailRecipientSuggestion[] = [
  { email: 'manager@example.invalid', displayName: 'Synthetic Reporting Manager', source: 'System' },
  { email: 'hr@example.invalid', displayName: 'Synthetic HR Team', source: 'User' },
  { email: 'used.contact@example.invalid', displayName: 'Synthetic Previous Recipient', source: 'History' },
  { email: 'research.partner@example.invalid', displayName: 'Synthetic Research Partner', source: 'History' },
  { email: 'operations@example.invalid', displayName: 'Synthetic Operations', source: 'Employee' },
]
const fullBody = '<p>Dear recruitment team,</p><p>I have reviewed the offer and can join on the proposed date.</p><blockquote><p>On 27 November, the recruitment team wrote:</p><p>Please confirm your joining date and complete the requested documents.</p><blockquote><p>Earlier project discussion:</p><p>The research coordinator position starts on 01 December 2026.</p></blockquote></blockquote><table><tbody><tr><td>Joining date</td><td>01 December 2026</td></tr><tr><td>Position</td><td>Research Coordinator</td></tr></tbody></table>' + '<p>Complete original message retained for reply and forward. Project experience and joining confirmation details.</p>'.repeat(12) + '<p>END OF FULL BODY · this final paragraph must remain in forwarded drafts.</p>'
const sampleFile: MailAttachment = { id: 71, publicId: 'local-original', fileName: 'LOCAL-release-offer.pdf', fileSizeBytes: 4200, contentType: 'application/pdf', contentKey: 'release:71', messageSource: 'Outgoing', messageId: 53 }
function reset() {
  audit.length = 0; records.length = 0; drafts.clear(); queues.clear(); setupFailures = 0
  for (let i = 1; i <= 75; i++) {
    const folder = i <= 50 ? 'Inbox' : i <= 62 ? 'Sent' : i <= 68 ? 'Outbox' : i <= 73 ? 'Drafts' : 'Archived'
    const outgoing = ['Sent', 'Outbox', 'Drafts'].includes(folder)
    const source = folder === 'Drafts' ? 'Draft' : i === 51 ? 'Incoming' : outgoing ? 'Outgoing' : 'Incoming'
    const row: MailMessageDetail & { folder: string } = { id: i, source, direction: outgoing ? 'Outbound' : 'Inbound', folder, threadKey: i === 53 ? 'thread:1' : `thread:${i}`, messageId: `local-message-${i}`, subject: i === 1 ? 'Joining confirmation · Synthetic candidate with a long project title' : i === 51 ? 'Imported Sent folder message · LOCAL' : `Synthetic ${folder.toLowerCase()} message ${String(i).padStart(2, '0')}`, preview: 'Synthetic correspondence for a bounded mail workspace. No real employee information.', fromAddress: outgoing ? self : `candidate${i}@example.invalid`, fromName: outgoing ? 'GA Digital Recruitment' : `Synthetic candidate ${i}`, toAddresses: [outgoing ? `candidate${i === 53 ? 1 : i}@example.invalid` : self], ccAddresses: i === 1 || i === 53 ? ['manager@example.invalid'] : [], bccAddresses: outgoing && i % 3 === 0 ? ['hr@example.invalid'] : [], status: folder === 'Outbox' ? i % 3 === 0 ? 'Failed' : 'Queued' : folder === 'Drafts' ? 'Draft' : outgoing ? 'Sent' : 'Received', dateUtc: new Date(Date.UTC(2026, 10, 28, 12, 0) - i * 3_600_000).toISOString(), isRead: outgoing || i % 3 === 0, isStarred: i % 7 === 0, isArchived: folder === 'Archived', hasAttachments: i === 1 || i === 53, attachmentCount: i === 1 ? 2 : i === 53 ? 1 : 0, body: i === 1 ? fullBody + '<img src="https://tracker.example.invalid/open"><div style="background:url(https://tracker.example.invalid/css)">Remote content must stay blocked.</div>' : `<p>Dear colleague,</p><p>This is synthetic ${folder.toLowerCase()} message ${i}.</p><p>Regards,<br>GA Digital</p>`, bodyText: 'Complete synthetic message body', headers: {}, references: [], attachments: i === 1 ? [{ ...sampleFile, messageSource: 'Incoming', messageId: 1 }, { id: 72, publicId: '', fileName: 'Rejected oversized document.pdf', fileSizeBytes: 9_000_000, status: 'Rejected', error: 'Maximum permitted attachment size is 5 MB.' }] : i === 53 ? [sampleFile] : [] }
    if (i === 2) { row.attachmentStatus = 'Retry'; row.attachmentError = 'LOCAL transient file retrieval failed. Retry files to complete this message.'; row.hasAttachments = true; row.attachmentCount = 1; row.attachments = [{ id: 2002, publicId: '', fileName: 'LOCAL-retried-document.pdf', fileSizeBytes: 4200, status: 'Retry', error: 'LOCAL transient retrieval failure.' }] }
    records.push(row)
    if (source === 'Draft') drafts.set(i, { id: i, mode: 'New', revision: 1, status: 'Draft', to: row.toAddresses, cc: row.ccAddresses, bcc: [], subject: row.subject, body: row.body, attachments: [], updatedAtUtc: row.dateUtc, attachmentFieldConfigurationId: 73 })
  }
}
reset()
const bodyQuote = (body: string) => DOMPurify.sanitize(body, { FORBID_TAGS: ['img', 'picture', 'source', 'video', 'audio', 'iframe', 'object', 'embed', 'link', 'style', 'svg', 'form'], FORBID_ATTR: ['style', 'src', 'srcset', 'poster', 'background'] })
const adapter: MailWorkspaceAdapter = {
  setup: async () => {
    if (setupFailures > 0) { setupFailures--; emit('LOCAL setup failure · Retry will recover'); return { ok: false, data: { fromAddress: '', fromName: '', settingsConfigured: false, deliveryEnabled: false, deliveryPaused: false, imapEnabled: false, folders: [] }, error: 'LOCAL temporary setup failure. Use Retry to load settings and counts.' } }
    return success({ fromAddress: self, fromName: 'GA Digital Recruitment', settingsConfigured: true, deliveryEnabled: true, deliveryPaused: false, imapEnabled: true, canCompose: true, canSync: true, lastSyncAtUtc: new Date().toISOString(), folders: ['Inbox', 'Sent', 'Outbox', 'Drafts', 'Archived'].map(name => { const rows = records.filter(row => row.folder === name); return { name, total: rows.length, unread: rows.filter(row => !row.isRead).length } }) as any })
  },
  recipients: async (search, limit = 25) => { const term = search.trim().toLowerCase(), bounded = Math.max(1, Math.min(25, Number.isFinite(limit) ? Math.trunc(limit) : 25)); emit('LOCAL recipient suggestions · no network', { search, limit: bounded }); return success({ items: directory.filter(item => `${item.displayName} ${item.email}`.toLowerCase().includes(term)).slice(0, bounded).map(item => ({ ...item })) }) },
  sync: async () => { emit('LOCAL sync button · no network'); return success(null) },
  retryFiles: async id => { await new Promise(resolve => window.setTimeout(resolve, 500)); const row = records.find(item => item.source === 'Incoming' && item.id === id); if (row) { row.attachmentStatus = 'Saved'; row.attachmentError = ''; row.attachments = row.attachments.map(file => ({ ...file, status: 'Saved', error: '', publicId: `local-repaired-${file.id}`, contentKey: `entity:${file.id}`, messageSource: 'Incoming', messageId: id })) } emit('LOCAL retry incoming files · no network', id); return success(null) },
  list: async query => {
    const rows = records.filter(row => row.folder === query.folder && (!query.unreadOnly || !row.isRead) && (!query.starredOnly || row.isStarred) && (!query.status || row.status === query.status) && (!query.fromDate || row.dateUtc.slice(0, 10) >= query.fromDate) && (!query.toDate || row.dateUtc.slice(0, 10) <= query.toDate) && `${row.subject} ${row.fromAddress} ${row.toAddresses.join(' ')} ${row.preview}`.toLowerCase().includes(query.search.toLowerCase()))
    return success({ items: rows.slice((query.page - 1) * query.pageSize, query.page * query.pageSize).map(row => ({ ...row })), total: rows.length, page: query.page, pageSize: query.pageSize })
  },
  detail: async (source, id) => success(records.find(row => row.source === source && row.id === id) || null),
  thread: async key => success({ threadKey: key, messages: records.filter(row => row.threadKey === key).map(row => ({ ...row })) }),
  state: async (source, id, changes) => { const row = records.find(item => item.source === source && item.id === id); if (row) { Object.assign(row, changes); if (changes.isArchived != null) { row.originalFolder ||= row.folder; row.folder = changes.isArchived ? 'Archived' : row.originalFolder === 'Archived' ? 'Inbox' : row.originalFolder } } emit('state', { source, id, changes }); return success(null) },
  createDraft: async input => {
    const source = input.source ? records.find(row => row.source === input.source!.kind && row.id === input.source!.id) : undefined
    const outgoing = source?.direction === 'Outbound'
    const recipients = source ? outgoing ? source.toAddresses : [source.fromAddress] : []
    const all = source ? [...new Set([...recipients, ...source.toAddresses, ...source.ccAddresses])].filter(email => email !== self) : []
    const value: MailDraft = { id: ++nextId, mode: input.mode, source: input.source, revision: 1, status: 'Draft', attachmentFieldConfigurationId: 73, updatedAtUtc: new Date().toISOString(), to: input.to || (input.mode === 'Forward' ? [] : input.mode === 'ReplyAll' ? all : recipients), cc: input.cc || [], bcc: input.bcc || [], subject: input.subject || (source ? `${input.mode === 'Forward' ? 'Fwd: ' : 'Re: '}${source.subject}` : ''), body: input.body || (source ? `<p><br></p><blockquote><p>On ${source.dateUtc}, ${source.fromAddress} wrote:</p>${bodyQuote(source.body)}</blockquote>` : ''), attachments: input.mode === 'Forward' && source ? source.attachments.filter(file => file.contentKey || file.publicId).map(file => ({ ...file, isOriginal: true })) : [] }
    drafts.set(value.id, value); emit('create draft', input); return success({ ...value })
  },
  loadDraft: async id => success(drafts.get(id) || null),
  saveDraft: async (id, fields) => {
    const current = drafts.get(id)
    if (!current || current.revision !== fields.revision) return { ok: false, data: null, error: 'LOCAL draft revision conflict.' }
    Object.assign(current, fields, { revision: current.revision + 1, updatedAtUtc: new Date().toISOString() })
    const row = records.find(item => item.source === 'Draft' && item.id === id)
    const summary = { id, source: 'Draft', direction: 'Outbound', folder: 'Drafts', threadKey: `draft:${id}`, messageId: '', subject: current.subject, preview: current.body.replace(/<[^>]*>/g, ' ').slice(0, 150), fromAddress: self, fromName: 'GA Digital Recruitment', toAddresses: current.to, ccAddresses: current.cc, bccAddresses: current.bcc, status: 'Draft', dateUtc: current.updatedAtUtc, isRead: true, isStarred: false, isArchived: false, hasAttachments: current.attachments.length > 0, attachmentCount: current.attachments.length, body: current.body, bodyText: '', headers: {}, references: [], attachments: current.attachments }
    if (row) Object.assign(row, summary); else records.unshift(summary as any)
    emit('save draft', { id, ...fields }); return success({ ...current, attachments: [...current.attachments] })
  },
  deleteDraft: async id => { drafts.delete(id); const index = records.findIndex(row => row.source === 'Draft' && row.id === id); if (index >= 0) records.splice(index, 1); emit('discard draft', id); return success(null) },
  sendDraft: async (id, request) => {
    const current = drafts.get(id)
    if (!current) return { ok: false, data: null, error: 'LOCAL draft missing.' }
    const existing = queues.get(request.requestId) as any
    if (existing) return success(existing)
    const result = { draftId: id, queueId: ++nextId, conversationId: 700, status: 'Queued' as const }; queues.set(request.requestId, result)
    current.status = 'Queued'; const previous = records.findIndex(row => row.source === 'Draft' && row.id === id); if (previous >= 0) records.splice(previous, 1)
    records.unshift({ id: result.queueId, source: 'Outgoing', direction: 'Outbound', folder: 'Outbox', threadKey: current.source ? records.find(row => row.source === current.source!.kind && row.id === current.source!.id)?.threadKey || `thread:${id}` : `thread:${id}`, messageId: `local-${result.queueId}`, subject: current.subject, preview: current.body.replace(/<[^>]*>/g, ' ').slice(0, 150), fromAddress: self, fromName: 'GA Digital Recruitment', toAddresses: current.to, ccAddresses: current.cc, bccAddresses: current.bcc, status: 'Queued', dateUtc: new Date().toISOString(), isRead: true, isStarred: false, isArchived: false, hasAttachments: current.attachments.length > 0, attachmentCount: current.attachments.length, body: current.body, bodyText: '', headers: {}, references: [], attachments: current.attachments })
    emit('queue mock email · NOTHING SENT', { id, request, compose: current }); return success(result)
  },
  uploadAttachment: async (value, file) => { const attachment = { id: ++nextId, publicId: `local-upload-${nextId}`, fileName: file.name, fileSizeBytes: file.size, contentType: file.type }; drafts.get(value.id)!.attachments.push(attachment); emit('upload local file', { draftId: value.id, ...attachment }); return success(attachment) },
  removeAttachment: async (value, file) => { const current = drafts.get(value.id)!; current.attachments = current.attachments.filter(item => (item.contentKey || item.publicId) !== (file.contentKey || file.publicId)); if (file.isOriginal) current.revision++; emit('remove draft reference only', { draftId: value.id, contentKey: file.contentKey, publicId: file.publicId }); return success(null) },
  previewAttachment: async file => { const blob = new Blob([`LOCAL synthetic attachment preview\n${file.fileName}\nNo real document or external service.`], { type: 'text/plain' }); const url = URL.createObjectURL(blob); window.open(url, '_blank', 'noopener,noreferrer'); window.setTimeout(() => URL.revokeObjectURL(url), 30000); emit('local attachment preview', file.fileName) },
}
function Fixture() {
  const [showAudit, setShowAudit] = useState(false), [version, setVersion] = useState(0), [snapshot, setSnapshot] = useState<unknown[]>([])
  const [initialMessage, setInitialMessage] = useState<{ source: 'Incoming'; id: number } | undefined>()
  useEffect(() => { const changed = () => setSnapshot([...audit]); window.addEventListener('local:mailbox-audit', changed); return () => window.removeEventListener('local:mailbox-audit', changed) }, [])
  return <div className="local-mail-fixture" style={{ height: '100dvh', display: 'flex', flexDirection: 'column', minHeight: 0, padding: 12, gap: 8 }}>
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', flexShrink: 0 }}><Space wrap><Tag color="orange">LOCAL QA · 75 synthetic messages</Tag><Tag color="green">Real emails: 0</Tag></Space><Space wrap size={4}>
      <Button size="small" onClick={() => setShowAudit(true)}>Read-only local payloads</Button>
      <Button size="small" onClick={() => { setInitialMessage({ source: 'Incoming', id: 47 }); setVersion(value => value + 1) }}>Open older incoming notification</Button>
      <Button size="small" onClick={() => { setupFailures = 1; setInitialMessage(undefined); setVersion(value => value + 1) }}>Simulate setup failure</Button>
      <Button size="small" onClick={() => { reset(); setInitialMessage(undefined); setVersion(value => value + 1) }}>Reset fixture</Button>
    </Space></div>
    <div style={{ flex: 1, minHeight: 0, display: 'flex' }}><MailWorkspace key={version} adapter={adapter} scopeKey={`LOCAL-workspace:${version}`} title="Mail" initialMessage={initialMessage} /></div>
    <Drawer open={showAudit} title="LOCAL payloads · no outbound delivery" width="min(800px, 98vw)" onClose={() => setShowAudit(false)}><Alert type="info" message="All actions use only this browser's in-memory synthetic adapter." /><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 11 }}>{JSON.stringify(snapshot, null, 2)}</pre></Drawer>
  </div>
}
createRoot(document.getElementById('root')!).render(<ConfigProvider theme={theme}><ToastProvider><Fixture /></ToastProvider></ConfigProvider>)
