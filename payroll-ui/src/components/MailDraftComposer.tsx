import { useEffect, useState } from 'react'
import { Alert, Button, Drawer, Popconfirm, Space, Spin, Tag } from 'antd'
import { DeleteOutlined, SaveOutlined, SendOutlined } from '@ant-design/icons'
import CommunicationComposeSurface, { CommunicationAttachmentArea, CommunicationRecipientRow } from './CommunicationComposeSurface'
import { useMailDraft } from '../hooks/useMailDraft'
import type { MailComposeSession, MailSendResult, MailWorkspaceAdapter } from '../types/mailWorkspace'
import { mailAttachmentIdentity } from '../utils/mailWorkspace'
import MailRecipientInput from './MailRecipientInput'

export default function MailDraftComposer({ adapter, scopeKey, session, senderName, readOnlyTo = false, onClose, onSaved, onSent, onBusyChange }: {
  adapter: MailWorkspaceAdapter; scopeKey: string; session: MailComposeSession; senderName: string; readOnlyTo?: boolean
  onClose: () => void; onSaved?: () => void; onSent: (result: MailSendResult) => void
  onBusyChange?: (busy: boolean) => void
}) {
  const composer = useMailDraft(adapter, scopeKey, session)
  const [showCc, setShowCc] = useState(false), [showBcc, setShowBcc] = useState(false)
  const draft = composer.draft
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
