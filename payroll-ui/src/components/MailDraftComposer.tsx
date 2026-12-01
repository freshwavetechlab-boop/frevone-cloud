import { useEffect, useState } from 'react'
import { Alert, Button, Drawer, Popconfirm, Space, Spin, Tag } from 'antd'
import { DeleteOutlined, SaveOutlined, SendOutlined } from '@ant-design/icons'
import CommunicationComposeSurface, { CommunicationAttachmentArea, CommunicationRecipientRow } from './CommunicationComposeSurface'
import CommunicationEmailConversation from './CommunicationEmailConversation'
import { useMailDraft } from '../hooks/useMailDraft'
import type { MailComposeSession, MailMessageDetail, MailReference, MailSendResult, MailWorkspaceAdapter } from '../types/mailWorkspace'
import { mailAttachmentIdentity, mailMessageForConversation } from '../utils/mailWorkspace'
import MailRecipientInput from './MailRecipientInput'
import './MailDraftComposer.css'

function ReplySourcePreview({ adapter, source, senderName }: { adapter: MailWorkspaceAdapter; source: MailReference; senderName: string }) {
  const [expanded, setExpanded] = useState(false), [retry, setRetry] = useState(0)
  const [message, setMessage] = useState<MailMessageDetail | null>(null)
  const [loading, setLoading] = useState(false), [error, setError] = useState('')
  useEffect(() => {
    if (!expanded || message) return
    let current = true
    setLoading(true); setError('')
    void adapter.detail(source.kind, source.id).then(result => {
      if (!current) return
      if (!result.ok || !result.data) { setError(result.error || 'The previous message could not be loaded.'); return }
      setLoading(false); setMessage(result.data)
    }).catch(failure => {
      if (current) setError(failure instanceof Error ? failure.message : 'The previous message could not be loaded.')
    }).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [adapter, source.kind, source.id, expanded, retry, message])
  return <details className="mail-draft-source-preview" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>Previous message <span>Read only</span></summary>
    {expanded && <div className="mail-draft-source-content">
      {loading && <Spin size="small" />}
      {error && <Alert type="warning" showIcon message={error} action={<Button size="small" onClick={() => setRetry(value => value + 1)}>Retry</Button>} />}
      {message && <CommunicationEmailConversation senderName={senderName} blockRemoteContent
        detail={{ employeeName: message.fromName || message.fromAddress, destination: message.fromAddress, messages: [mailMessageForConversation(message)] }}
        renderAttachments={() => null} />}
    </div>}
  </details>
}

export default function MailDraftComposer({ adapter, scopeKey, session, senderName, readOnlyTo = false, onClose, onSaved, onSent, onBusyChange }: {
  adapter: MailWorkspaceAdapter; scopeKey: string; session: MailComposeSession; senderName: string; readOnlyTo?: boolean
  onClose: () => void; onSaved?: () => void; onSent: (result: MailSendResult) => void
  onBusyChange?: (busy: boolean) => void
}) {
  const composer = useMailDraft(adapter, scopeKey, session)
  const [showCc, setShowCc] = useState(false), [showBcc, setShowBcc] = useState(false)
  const draft = composer.draft
  const isReply = draft?.mode === 'Reply' || draft?.mode === 'ReplyAll'
  const busy = composer.loading || composer.saving || composer.uploading || composer.sending
  useEffect(() => { onBusyChange?.(busy); return () => onBusyChange?.(false) }, [busy, onBusyChange])
  const disabled = busy || composer.locked
  const close = async () => {
    if (busy) return
    if (composer.locked || !draft) { onClose(); return }
    if (await composer.save()) { onSaved?.(); onClose() }
  }
  const title = session.draftId ? 'Saved draft' : ({ New: 'New message', Reply: 'Reply', ReplyAll: 'Reply all', Forward: 'Forward' })[session.mode]
  const fileFor = (id: string) => draft?.attachments.find(file => mailAttachmentIdentity(file) === id)
  return <Drawer open className="mail-workspace-compose communication-compose-drawer" width="min(1050px, 98vw)" title={title}
    onClose={() => void close()} closable={!busy} maskClosable={!busy}
    footer={<div className="mail-workspace-compose-footer"><Space wrap>
      <Button disabled={busy} onClick={() => void close()}>Close</Button>
      {adapter.deleteDraft && <Popconfirm title="Discard this saved draft?" onConfirm={async () => { if (await composer.discard()) { onSaved?.(); onClose() } }}><Button danger icon={<DeleteOutlined />} disabled={disabled}>Discard</Button></Popconfirm>}
      <Button icon={<SaveOutlined />} disabled={disabled || !draft} loading={composer.saving} onClick={async () => { if (await composer.save()) onSaved?.() }}>Save draft</Button>
    </Space><Button type="primary" icon={<SendOutlined />} loading={composer.sending} disabled={busy || !draft || draft.status !== 'Draft' || !composer.canRetry && !!composer.validationError}
      onClick={async () => { const result = await composer.send(); if (result) onSent(result) }}>{composer.canRetry ? 'Retry same send' : 'Send'}</Button></div>}>
    {composer.error && <Alert type="error" showIcon message={composer.error} />}
    {composer.locked && composer.canRetry && <Alert type="info" showIcon message="This send is locked for a safe retry." description="Retry checks the same saved message and attachments, so an uncertain response cannot create another email." />}
    {composer.loading ? <Spin /> : draft && <>
      <CommunicationComposeSurface senderName={senderName} subject={draft.subject} onSubjectChange={subject => composer.update({ subject })}
        body={draft.body} onBodyChange={body => composer.update({ body })} disabled={disabled}
        editorPlaceholder={isReply ? 'Write your reply here…' : undefined}
        beforeMessage={isReply ? <div className="mail-draft-reply-heading"><strong>Your reply</strong><span>Write your message below. Previous messages are shown separately.</span></div> : undefined}
        afterMessage={isReply && draft.source ? <ReplySourcePreview key={`${scopeKey}:${draft.source.kind}:${draft.source.id}`} adapter={adapter} source={draft.source} senderName={senderName} /> : undefined}
        onFilesPasted={files => files.forEach(file => void composer.upload(file))}
        recipients={<>
          <CommunicationRecipientRow label="To" field="to" actions={<Space size={2}><Button size="small" type="text" disabled={disabled} onClick={() => setShowCc(value => !value)}>Cc</Button><Button size="small" type="text" disabled={disabled} onClick={() => setShowBcc(value => !value)}>Bcc</Button></Space>}>
            {readOnlyTo ? <div className="mail-workspace-fixed-recipients">{draft.to.map(email => <Tag key={email}>{email}</Tag>)}</div> : <MailRecipientInput label="To email addresses" scopeKey={scopeKey} value={draft.to} disabled={disabled} loadSuggestions={adapter.recipients} excluded={[...draft.cc, ...draft.bcc]} onChange={to => composer.update({ to })} />}
          </CommunicationRecipientRow>
          {(showCc || draft.cc.length > 0) && <CommunicationRecipientRow label="Cc" field="cc"><MailRecipientInput label="Cc email addresses" scopeKey={scopeKey} value={draft.cc} disabled={disabled} loadSuggestions={adapter.recipients} excluded={[...draft.to, ...draft.bcc]} placeholder="Add copy recipients" onChange={cc => composer.update({ cc })} /></CommunicationRecipientRow>}
          {(showBcc || draft.bcc.length > 0) && <CommunicationRecipientRow label="Bcc" field="bcc"><MailRecipientInput label="Bcc email addresses" scopeKey={scopeKey} value={draft.bcc} disabled={disabled} loadSuggestions={adapter.recipients} excluded={[...draft.to, ...draft.cc]} placeholder="Add blind-copy recipients" onChange={bcc => composer.update({ bcc })} /></CommunicationRecipientRow>}
        </>}
        attachments={<CommunicationAttachmentArea files={draft.attachments.map(file => ({ id: mailAttachmentIdentity(file), name: file.fileName, sizeBytes: file.fileSizeBytes }))}
          disabled={disabled} uploading={composer.uploading} onUpload={adapter.uploadAttachment ? composer.upload : undefined}
          onRemove={adapter.removeAttachment ? async file => { const source = fileFor(file.id); if (source) await composer.remove(source) } : undefined}
          onPreview={adapter.previewAttachment ? async file => { const source = fileFor(file.id); if (source) await composer.preview(source) } : undefined} />}
      />
      {composer.validationError && !composer.locked && <p className="mail-workspace-compose-hint" role="status">{composer.validationError}</p>}
      <p className="mail-workspace-compose-hint">Draft #{draft.id} · Saved {new Date(draft.updatedAtUtc).toLocaleString('en-IN')}</p>
    </>}
  </Drawer>
}
