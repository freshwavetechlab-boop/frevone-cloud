import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Alert, Button, Checkbox, Dropdown, Empty, Input, Pagination, Popover, Select, Space, Spin, Tag, Tooltip } from 'antd'
import { ArrowLeftOutlined, EditOutlined, FilterOutlined, InboxOutlined, MailOutlined, MoreOutlined, PaperClipOutlined, ReloadOutlined, SendOutlined, StarFilled, StarOutlined, SyncOutlined } from '@ant-design/icons'
import CommunicationEmailConversation from './CommunicationEmailConversation'
import { CommunicationAttachmentArea } from './CommunicationComposeSurface'
import MailDraftComposer from './MailDraftComposer'
import { useAuthSession } from './AuthGate'
import { useSessionPreference } from '../hooks/useRecruitmentPreferences'
import { mailConversationNewestFirst, mailMessageForConversation } from '../utils/mailWorkspace'
import type { MailComposeMode, MailComposeSession, MailFolder, MailList, MailListQuery, MailMessage, MailMessageDetail, MailSetup, MailWorkspaceAdapter } from '../types/mailWorkspace'
import './MailWorkspace.css'

const folders: MailFolder[] = ['Inbox', 'Sent', 'Outbox', 'Drafts', 'Archived']
const allModes: MailComposeMode[] = ['New', 'Reply', 'ReplyAll', 'Forward']
const rowKey = (message: Pick<MailMessage, 'source' | 'id'>) => `${message.source}:${message.id}`
const dateLabel = (date: string) => { const parsed = new Date(date); return Number.isNaN(parsed.getTime()) ? date : parsed.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) }

export type MailWorkspaceProps = {
  adapter: MailWorkspaceAdapter; scopeKey: string; title?: string; initialFolder?: MailFolder; composeModes?: MailComposeMode[]
  initialMessage?: Pick<MailMessage, 'source' | 'id'>
  readOnlyTo?: boolean; defaultTo?: string[]; headerActions?: ReactNode; onBusyChange?: (busy: boolean) => void; refreshKey?: number
}
export default function MailWorkspace({ adapter, scopeKey, title = 'Mail', initialFolder = 'Inbox', initialMessage, composeModes = allModes, readOnlyTo = false, defaultTo, headerActions, onBusyChange, refreshKey }: MailWorkspaceProps) {
  const session = useAuthSession()
  const user = session?.user
  const accessFingerprint = JSON.stringify(user ? [user.id, user.clientId, user.isActive, user.mustChangePassword, user.clientAccessMode,
    [...(user.assignedClientIds || [])].sort((a, b) => a - b), user.recruitmentScopeMode, [...(user.recruitmentLocationIds || [])].sort((a, b) => a - b), user.employeeId,
    [...(user.permissions || [])].sort(), [...(user.roles || [])].sort()] : [])
  const accessEpoch = useRef({ fingerprint: accessFingerprint, value: 0 })
  if (accessEpoch.current.fingerprint !== accessFingerprint) accessEpoch.current = { fingerprint: accessFingerprint, value: accessEpoch.current.value + 1 }
  // Grants stay in memory. Persistent UI preferences retain their existing
  // user/module keys while every authorized response uses this access epoch.
  const accessScope = `${scopeKey}:access:${accessEpoch.current.value}`
  const preference = `mail.ui:${session?.user.id || 'anonymous'}:${scopeKey}`
  const [query, setQuery] = useSessionPreference<MailListQuery>(`${preference}:query`, { folder: initialFolder, page: 1, pageSize: 25, search: '' })
  const initialMessageKey = initialMessage ? rowKey(initialMessage) : ''
  const [selectedKey, setSelectedKey] = useSessionPreference<string>(`${preference}:selected`, initialMessageKey)
  const [setup, setSetup] = useState<{ scope: string; value: MailSetup | null }>({ scope: accessScope, value: null })
  const [list, setList] = useState<{ key: string; value: MailList }>({ key: '', value: { items: [], total: 0, page: 1, pageSize: 25 } })
  const [detail, setDetail] = useState<{ key: string; value: MailMessageDetail; thread: MailMessageDetail[] } | null>(null)
  const [loading, setLoading] = useState(true), [detailLoading, setDetailLoading] = useState(false), [stateBusy, setStateBusy] = useState(false), [syncing, setSyncing] = useState(false)
  const [retryingFiles, setRetryingFiles] = useState(false), [composerBusy, setComposerBusy] = useState(false)
  const [error, setError] = useState(''), [setupError, setSetupError] = useState(''), [detailError, setDetailError] = useState(''), [revision, setRevision] = useState(0)
  const [compose, setCompose] = useState<{ version: number; scope: string; session: MailComposeSession } | null>(null)
  const composeVersion = useRef(0), setupGeneration = useRef(0), listGeneration = useRef(0), detailGeneration = useRef(0), autoFolderScope = useRef(''), openedKey = useRef('')
  const activeScope = useRef(accessScope)
  const fileRetryBusy = useRef(false)
  if (activeScope.current !== accessScope) { activeScope.current = accessScope; setupGeneration.current++; listGeneration.current++; detailGeneration.current++; openedKey.current = '' }
  const effectiveSetup = setup.scope === accessScope ? setup.value : null
  const listKey = `${accessScope}:${JSON.stringify(query)}`
  const rows = list.key === listKey ? list.value.items : []
  const selected = rows.find(item => rowKey(item) === selectedKey) || (initialMessageKey && initialMessageKey === selectedKey ? initialMessage : undefined)
  const message = detail?.key === `${accessScope}:${selectedKey}` ? detail.value : null
  const messages = useMemo(() => message && detail ? mailConversationNewestFirst(detail.thread, message) : [], [message, detail])
  const refresh = () => setRevision(value => value + 1)
  const clearDeniedMailbox = () => {
    setupGeneration.current++; listGeneration.current++; detailGeneration.current++
    setSetup({ scope: accessScope, value: null }); setList({ key: '', value: { items: [], total: 0, page: 1, pageSize: query.pageSize } })
    setDetail(null); setCompose(null); setComposerBusy(false); setLoading(false); setDetailLoading(false)
  }
  const changeQuery = (changes: Partial<MailListQuery>) => { setSelectedKey(''); setQuery(previous => ({ ...previous, ...changes, page: changes.page ?? 1 })) }
  useEffect(() => { if (initialMessageKey) setSelectedKey(initialMessageKey) }, [accessScope, initialMessageKey])
  useEffect(() => { setStateBusy(false); setSyncing(false); setRetryingFiles(false); setComposerBusy(false); setCompose(null); fileRetryBusy.current = false; setDetailError('') }, [adapter, accessScope])
  useEffect(() => { onBusyChange?.(composerBusy || retryingFiles); return () => onBusyChange?.(false) }, [composerBusy, retryingFiles, onBusyChange])
  useEffect(() => {
    const token = ++setupGeneration.current
    setSetupError('')
    void adapter.setup().then(result => {
      if (token !== setupGeneration.current) return
      if (!result.ok) { if (result.status === 401 || result.status === 403) clearDeniedMailbox(); setSetupError(result.error || 'Mailbox settings and counts could not be loaded. Refresh to retry.'); return }
      setSetup({ scope: accessScope, value: result.data })
      if (autoFolderScope.current !== accessScope) {
        autoFolderScope.current = accessScope
        if (result.data.canCompose === false && query.folder === 'Inbox' && !result.data.folders.find(item => item.name === 'Inbox')?.total && result.data.folders.some(item => item.name === 'Sent' && item.total > 0)) setQuery(previous => ({ ...previous, folder: 'Sent', page: 1 }))
      }
    }).catch(failure => { if (token === setupGeneration.current) setSetupError(failure instanceof Error ? failure.message : 'Mailbox settings and counts could not be loaded. Refresh to retry.') })
    return () => { setupGeneration.current++ }
  }, [adapter, accessScope, revision, refreshKey])
  useEffect(() => {
    const token = ++listGeneration.current
    setLoading(true); setError('')
    if (query.fromDate && query.toDate && query.fromDate > query.toDate) { setError('The From date must be on or before the To date.'); setLoading(false); return }
    const timer = window.setTimeout(() => {
      if (token !== listGeneration.current) return
      void adapter.list(query).then(result => {
        if (token !== listGeneration.current) return
        if (!result.ok) { if (result.status === 401 || result.status === 403) clearDeniedMailbox(); setError(result.error || 'Email messages could not be loaded.'); return }
        setList({ key: listKey, value: result.data })
        if (query.page > 1 && !result.data.items.length && result.data.total > 0) setQuery(previous => ({ ...previous, page: Math.max(1, Math.ceil(result.data.total / previous.pageSize)) }))
      }).catch(failure => { if (token === listGeneration.current) setError(failure instanceof Error ? failure.message : 'Email messages could not be loaded.') })
        .finally(() => { if (token === listGeneration.current) setLoading(false) })
    }, 200)
    return () => { window.clearTimeout(timer); listGeneration.current++ }
  }, [adapter, listKey, revision, refreshKey])
  useEffect(() => { if (!loading && list.key === listKey && selectedKey && !selected) setSelectedKey('') }, [loading, list.key, listKey, selectedKey, selected])
  useEffect(() => {
    const token = ++detailGeneration.current
    if (!selectedKey || !selected || selected.source === 'Draft') { setDetailLoading(false); return }
    const key = `${accessScope}:${selectedKey}`
    setDetail(null); setDetailLoading(true); setDetailError('')
    void adapter.detail(selected.source, selected.id).then(async result => {
      if (token !== detailGeneration.current) return
      if (!result.ok || !result.data) throw new Error(result.error || 'The email could not be opened.')
      const value = result.data
      setDetail({ key, value, thread: [value] })
      if (openedKey.current !== key) {
        openedKey.current = key
        if (!value.isRead && adapter.state) void adapter.state(value.source, value.id, { isRead: true }).then(saved => {
          if (token !== detailGeneration.current) return
          if (!saved.ok) { if (openedKey.current === key) openedKey.current = ''; setDetailError(saved.error || 'The read status could not be updated.'); return }
          setDetail(previous => previous?.key === key ? { ...previous, value: { ...previous.value, isRead: true } } : previous)
          setList(previous => ({ ...previous, value: { ...previous.value, items: previous.value.items.map(item => rowKey(item) === rowKey(value) ? { ...item, isRead: true } : item) } }))
          const unreadFolder = value.isArchived ? 'Archived' : (value.direction || (value.source === 'Incoming' ? 'Inbound' : 'Outbound')) === 'Inbound' ? 'Inbox' : 'Sent'
          setSetup(previous => previous.scope === accessScope && previous.value ? { ...previous, value: { ...previous.value, folders: previous.value.folders.map(folder => folder.name === unreadFolder ? { ...folder, unread: Math.max(0, folder.unread - 1) } : folder) } } : previous)
          window.dispatchEvent(new Event('hrms:actions-changed'))
        }).catch(failure => { if (token === detailGeneration.current) { if (openedKey.current === key) openedKey.current = ''; setDetailError(failure instanceof Error ? failure.message : 'The read status could not be updated.') } })
      }
      if (adapter.thread && value.threadKey) {
        const thread = await adapter.thread(value.threadKey)
        if (token !== detailGeneration.current) return
        if (thread.ok) setDetail(previous => ({ key, value: previous?.key === key ? previous.value : value, thread: thread.data.messages.length ? thread.data.messages : [value] }))
        else setDetailError(thread.error || 'The remaining conversation could not be loaded.')
      }
    }).catch(failure => { if (token === detailGeneration.current) setDetailError(failure instanceof Error ? failure.message : 'The email could not be opened.') })
      .finally(() => { if (token === detailGeneration.current) setDetailLoading(false) })
    return () => { detailGeneration.current++ }
  }, [adapter, accessScope, selectedKey, selected?.id, selected?.source, revision, refreshKey])
  const changeState = async (row: MailMessage, changes: { isRead?: boolean; isStarred?: boolean; isArchived?: boolean }) => {
    if (!adapter.state || stateBusy) return
    const scope = accessScope; setStateBusy(true); setDetailError('')
    try {
      const result = await adapter.state(row.source, row.id, changes)
      if (activeScope.current !== scope) return
      if (!result.ok) { setDetailError(result.error || 'The email state could not be updated.'); return }
      setList(previous => ({ ...previous, value: { ...previous.value, items: previous.value.items.map(item => rowKey(item) === rowKey(row) ? { ...item, ...changes } : item) } }))
      setDetail(previous => previous && rowKey(previous.value) === rowKey(row) ? { ...previous, value: { ...previous.value, ...changes } } : previous)
      window.dispatchEvent(new Event('hrms:actions-changed'))
      refresh()
    } catch (failure) { if (activeScope.current === scope) setDetailError(failure instanceof Error ? failure.message : 'The email state could not be updated.') }
    finally { if (activeScope.current === scope) setStateBusy(false) }
  }
  const startCompose = (mode: MailComposeMode, row?: MailMessage) => {
    if (row?.source !== 'Draft' && (!composeModes.includes(mode) || mode === 'New' && effectiveSetup?.canCompose === false)) return
    const source = row && row.source !== 'Draft' ? { kind: row.source, id: row.id } : undefined
    setCompose({ version: ++composeVersion.current, scope: accessScope, session: { mode, source, defaultTo: mode === 'New' ? defaultTo : undefined, draftId: row?.source === 'Draft' ? row.id : undefined } })
  }
  const openRow = (row: MailMessage) => {
    if (row.source === 'Draft') { startCompose('New', row); return }
    setSelectedKey(rowKey(row))
  }
  const sync = async () => {
    if (!adapter.sync || syncing || !effectiveSetup?.canSync || !effectiveSetup.imapEnabled) return
    const scope = accessScope; setSyncing(true); setError('')
    try { const result = await adapter.sync(); if (activeScope.current === scope) { if (!result.ok) setError(result.error || 'Mailbox synchronization failed.'); else refresh() } }
    catch (failure) { if (activeScope.current === scope) setError(failure instanceof Error ? failure.message : 'Mailbox synchronization failed.') }
    finally { if (activeScope.current === scope) setSyncing(false) }
  }
  const retryMessageFiles = async () => {
    if (!message || message.source !== 'Incoming' || !adapter.retryFiles || fileRetryBusy.current) return
    const scope = accessScope; fileRetryBusy.current = true; setRetryingFiles(true); setDetailError('')
    try {
      const result = await adapter.retryFiles(message.id)
      if (activeScope.current !== scope) return
      if (!result.ok) { setDetailError(result.error || 'The message files could not be retried.'); return }
      refresh()
    } catch (failure) { if (activeScope.current === scope) setDetailError(failure instanceof Error ? failure.message : 'The message files could not be retried.') }
    finally { if (activeScope.current === scope) { fileRetryBusy.current = false; setRetryingFiles(false) } }
  }
  const needsFileRetry = message?.source === 'Incoming' && !!adapter.retryFiles && ['Legacy', 'Pending', 'Retry', 'Needs attention', 'Rejected'].includes(message.attachmentStatus || '')
  const filterCount = [query.unreadOnly, query.starredOnly, query.fromDate, query.toDate, query.status].filter(Boolean).length
  const filters = <div className="mail-workspace-filters"><Checkbox checked={query.unreadOnly} onChange={event => changeQuery({ unreadOnly: event.target.checked })}>Unread only</Checkbox><Checkbox checked={query.starredOnly} onChange={event => changeQuery({ starredOnly: event.target.checked })}>Starred only</Checkbox>
    <label>From date<Input aria-label="Mail from date" type="date" value={query.fromDate || ''} onChange={event => changeQuery({ fromDate: event.target.value })} /></label>
    <label>To date<Input aria-label="Mail to date" type="date" value={query.toDate || ''} onChange={event => changeQuery({ toDate: event.target.value })} /></label>
    <Select aria-label="Mail status" allowClear placeholder="All statuses" value={query.status || undefined} onChange={status => changeQuery({ status })} options={[...new Set(['Received', 'Processed', 'Queued', 'Processing', 'Sent', 'Failed', 'Draft', ...rows.map(row => row.status)])].map(value => ({ value, label: value }))} />
    <Button onClick={() => changeQuery({ unreadOnly: false, starredOnly: false, fromDate: '', toDate: '', status: '' })}>Clear filters</Button>
  </div>
  return <section className="mail-workspace" aria-label={title || 'Mail workspace'}>
    <header className="mail-workspace-toolbar"><div className="mail-workspace-identity">{title && <h3>{title}</h3>}<span>{effectiveSetup?.fromAddress || 'Shared mailbox'}</span>
      {effectiveSetup && <div className="mail-workspace-connection-status"><Tooltip title={effectiveSetup.lastSyncAtUtc ? `Last incoming sync: ${dateLabel(effectiveSetup.lastSyncAtUtc)}` : 'Incoming mail has not synchronized yet.'}><Tag>{effectiveSetup.imapEnabled ? 'Incoming enabled' : 'Incoming disabled'}</Tag></Tooltip><Tag color={effectiveSetup.deliveryPaused || !effectiveSetup.deliveryEnabled ? 'orange' : 'green'}>{effectiveSetup.deliveryPaused ? 'Delivery paused' : effectiveSetup.deliveryEnabled ? 'Delivery enabled' : 'Delivery disabled'}</Tag></div>}
    </div>
      <div className="mail-workspace-search"><Input.Search aria-label="Search mail" placeholder="Search messages" allowClear value={query.search} onChange={event => changeQuery({ search: event.target.value })} onSearch={search => changeQuery({ search })} /></div>
      <Space wrap className="mail-workspace-header-actions"><Popover content={filters} title="Filter mail" trigger="click" placement="bottomRight"><Button icon={<FilterOutlined />} aria-label={`Filter mail${filterCount ? ` (${filterCount} active)` : ''}`} title="Filter mail"><span className="mail-workspace-action-text">Filters</span>{filterCount ? ` (${filterCount})` : ''}</Button></Popover>
        <Button icon={<ReloadOutlined />} aria-label="Refresh mail" title="Refresh mail" loading={loading} onClick={refresh}><span className="mail-workspace-action-text">Refresh</span></Button>
        {adapter.sync && effectiveSetup?.canSync && <Button icon={<SyncOutlined />} aria-label="Sync mailbox" title={effectiveSetup.imapEnabled ? 'Sync mailbox' : 'Enable incoming mail in the existing Email settings'} disabled={!effectiveSetup.imapEnabled} loading={syncing} onClick={() => void sync()}><span className="mail-workspace-action-text">Sync mailbox</span></Button>}
        {effectiveSetup && effectiveSetup.canCompose !== false && composeModes.includes('New') && <Button type="primary" aria-label="New message" icon={<EditOutlined />} onClick={() => startCompose('New')}><span className="mail-workspace-desktop-label">New message</span><span className="mail-workspace-mobile-label">New</span></Button>}{headerActions}
      </Space>
    </header>
    {error && <Alert className="mail-workspace-feedback" type="error" showIcon message={error} />}
    {setupError && <Alert className="mail-workspace-feedback" type="warning" showIcon message={`Mailbox settings/counts: ${setupError}`} action={<Button size="small" onClick={refresh}>Retry</Button>} />}
    {effectiveSetup && (!effectiveSetup.settingsConfigured || effectiveSetup.deliveryPaused || effectiveSetup.syncError) && <Alert className="mail-workspace-feedback" type="warning" showIcon message={effectiveSetup.syncError || (effectiveSetup.deliveryPaused ? 'Outgoing delivery is paused.' : 'Email delivery is not configured.')} />}
    <div className={`mail-workspace-layout${selectedKey ? ' is-reading' : ''}`}>
      <nav className="mail-workspace-folders" aria-label="Mail folders">{folders.map(folder => {
        const count = effectiveSetup?.folders.find(item => item.name === folder)
        return <button type="button" className={query.folder === folder ? 'is-active' : ''} key={folder} aria-current={query.folder === folder ? 'page' : undefined} onClick={() => changeQuery({ folder })}>
          {folder === 'Inbox' ? <InboxOutlined /> : folder === 'Sent' || folder === 'Outbox' ? <SendOutlined /> : <MailOutlined />}<span>{folder}</span><b aria-label={`${folder} ${folder === 'Inbox' ? 'unread' : 'total'} count`}>{count ? folder === 'Inbox' ? count.unread : count.total : '—'}</b>
        </button>
      })}</nav>
      <div className="mail-workspace-list-pane"><div className="mail-workspace-list-heading"><strong>{query.folder}</strong><span>{list.key === listKey ? list.value.total : 0} messages</span></div>
        <div className="mail-workspace-list" role="list" aria-label={`${query.folder} messages`} aria-busy={loading}>
          {loading && !rows.length ? <div className="mail-workspace-placeholder"><Spin /></div> : rows.length ? rows.map(row => <article className={`mail-workspace-row${!row.isRead ? ' is-unread' : ''}${selectedKey === rowKey(row) ? ' is-selected' : ''}`} key={rowKey(row)} role="listitem">
            <button type="button" className="mail-workspace-open" onClick={() => openRow(row)} aria-label={`Open ${row.subject || 'No subject'}`}>
              <span className="mail-workspace-row-top"><b>{(row.direction || (row.source === 'Incoming' ? 'Inbound' : 'Outbound')) === 'Inbound' ? row.fromName || row.fromAddress : row.toAddresses.join(', ') || '(No recipients)'}</b><time>{dateLabel(row.dateUtc)}</time></span>
              <strong>{row.subject || '(No subject)'}</strong><span className="mail-workspace-snippet">{row.preview || 'No message preview'}</span>
              <span className="mail-workspace-row-meta"><Tag color={row.status === 'Failed' ? 'error' : row.status === 'Sent' ? 'green' : row.status === 'Queued' ? 'blue' : undefined}>{row.status}</Tag>{row.hasAttachments && <span><PaperClipOutlined /> {row.attachmentCount}</span>}{!row.isRead && <span>Unread</span>}</span>
            </button>
            {adapter.state && row.source !== 'Draft' && <Button className="mail-workspace-star" type="text" icon={row.isStarred ? <StarFilled /> : <StarOutlined />} aria-label={`${row.isStarred ? 'Unstar' : 'Star'} ${row.subject || 'message'}`} disabled={stateBusy} onClick={() => void changeState(row, { isStarred: !row.isStarred })} />}
          </article>) : <Empty description="No messages match these filters." />}
        </div>
        <div className="mail-workspace-pagination"><Pagination size="small" current={query.page} pageSize={query.pageSize} total={list.key === listKey ? list.value.total : 0} showSizeChanger pageSizeOptions={[10, 25, 50]} onChange={(page, pageSize) => changeQuery({ page, pageSize })} /></div>
      </div>
      <div className="mail-workspace-reading-pane"><div className="mail-workspace-reading-actions"><Button className="mail-workspace-back" aria-label="Back to messages" title="Back to messages" icon={<ArrowLeftOutlined />} onClick={() => setSelectedKey('')}><span className="mail-workspace-desktop-label">Back to messages</span></Button>
        {message && <>
          <Space wrap className="mail-workspace-primary-actions">{(['Reply', 'ReplyAll', 'Forward'] as const).filter(mode => composeModes.includes(mode)).map(mode => <Button key={mode} onClick={() => startCompose(mode, message)}>{mode === 'ReplyAll' ? 'Reply all' : mode}</Button>)}</Space>
          {adapter.state && <>
            <Space wrap className="mail-workspace-secondary-actions"><Button disabled={stateBusy} onClick={() => void changeState(message, { isRead: !message.isRead })}>{message.isRead ? 'Mark unread' : 'Mark read'}</Button><Button disabled={stateBusy} onClick={() => void changeState(message, { isArchived: !message.isArchived })}>{message.isArchived ? 'Unarchive' : 'Archive'}</Button></Space>
            <Dropdown trigger={['click']} menu={{ items: [
              { key: 'read', label: message.isRead ? 'Mark unread' : 'Mark read', disabled: stateBusy, onClick: () => void changeState(message, { isRead: !message.isRead }) },
              { key: 'archive', label: message.isArchived ? 'Unarchive' : 'Archive', disabled: stateBusy, onClick: () => void changeState(message, { isArchived: !message.isArchived }) },
            ] }}><Button className="mail-workspace-more" aria-label="More message actions" title="More message actions" icon={<MoreOutlined />} /></Dropdown>
          </>}
        </>}
      </div>
        {detailError && <Alert className="mail-workspace-feedback" type="error" showIcon message={detailError} />}
        <div className="mail-workspace-thread-region">{detailLoading ? <div className="mail-workspace-placeholder"><Spin /></div> : message ? <>
          <div className="mail-workspace-message-heading"><h3>{message.subject || '(No subject)'}</h3><span>{dateLabel(message.dateUtc)}</span>{messages.length > 1 && <><Tag>{messages.length} messages</Tag><span>Latest first</span></>}</div>
          {(message.attachmentError || needsFileRetry) && <Alert className="mail-workspace-feedback" type="warning" showIcon message={message.attachmentError || 'This message’s original files are not ready. Retry files before forwarding.'}
            action={needsFileRetry ? <Button size="small" loading={retryingFiles} disabled={retryingFiles} onClick={() => void retryMessageFiles()}>Retry files</Button> : undefined} />}
          <CommunicationEmailConversation blockRemoteContent senderName={effectiveSetup?.fromName || effectiveSetup?.fromAddress || session?.user.displayName || 'HR team'}
            detail={{ employeeName: message.fromName || message.fromAddress || 'Sender', destination: message.fromAddress, messages: messages.map(mailMessageForConversation) }}
            renderAttachments={threadMessage => {
              const source = messages.find(item => `${item.source}:${item.id}` === threadMessage.messageKey)
              if (!source?.attachments.length) return null
              return <CommunicationAttachmentArea files={source.attachments.map((file, index) => ({ id: file.contentKey || file.publicId || String(index), name: file.fileName, sizeBytes: file.fileSizeBytes, locked: true, status: file.status, error: file.error, previewUnavailable: !file.contentKey && !file.publicId || ['Rejected', 'Retry', 'Pending'].includes(file.status || '') }))}
                onPreview={adapter.previewAttachment ? async file => { const target = source.attachments.find((item, index) => (item.contentKey || item.publicId || String(index)) === file.id); if (target) { try { await adapter.previewAttachment!(target) } catch (failure) { setDetailError(failure instanceof Error ? failure.message : 'The attachment could not be opened.') } } } : undefined} />
            }} />
        </> : <div className="mail-workspace-placeholder"><Empty description="Choose a message to read its conversation." /></div>}</div>
      </div>
    </div>
    {compose?.scope === accessScope && <MailDraftComposer key={`${accessScope}:${compose.version}`} adapter={adapter} scopeKey={accessScope} session={compose.session}
      senderName={effectiveSetup?.fromName || effectiveSetup?.fromAddress || session?.user.displayName || 'HR team'} readOnlyTo={readOnlyTo} onBusyChange={setComposerBusy}
      onClose={() => setCompose(null)} onSaved={refresh} onSent={() => { setCompose(null); refresh(); window.dispatchEvent(new Event('hrms:actions-changed')) }} />}
  </section>
}
