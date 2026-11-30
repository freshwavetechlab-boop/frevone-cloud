import { useState } from 'react'
import { Alert, Button, Space, Tag, Tooltip } from 'antd'
import { useAuthSession } from './AuthGate'
import CommunicationComposeSurface, { CommunicationAttachmentArea, CommunicationRecipientRow, type CommunicationComposeAttachment } from './CommunicationComposeSurface'
import type { RecruitmentMailComposer } from '../hooks/useRecruitmentMailComposer'
import MailRecipientInput from './MailRecipientInput'

export default function RecruitmentMailComposerFields({ composer, recipients, lockedFiles = [], onPreviewLocked }: {
  composer: RecruitmentMailComposer
  recipients: { id: string; name: string; email?: string }[]
  lockedFiles?: CommunicationComposeAttachment[]
  onPreviewLocked?: (file: CommunicationComposeAttachment) => void | Promise<void>
}) {
  const session = useAuthSession()
  const [showCc, setShowCc] = useState(false), [showBcc, setShowBcc] = useState(false)
  const disabled = composer.locked || composer.loading || composer.uploading
  const files: CommunicationComposeAttachment[] = [...lockedFiles, ...composer.files.map(file => ({ id: file.publicId, name: file.originalFileName, sizeBytes: file.fileSizeBytes, storageLabel: file.storageServerName }))]
  return <>
    {composer.error && <Alert type="error" showIcon message={composer.error} action={!composer.ready && !composer.locked ? <Button onClick={composer.refresh}>Retry</Button> : undefined} />}
    <CommunicationComposeSurface senderName={session?.user.displayName || 'HR team'} subject={composer.subject} body={composer.body}
      onSubjectChange={composer.setSubject} onBodyChange={composer.setBody} disabled={disabled}
      templates={composer.templates} templateId={composer.templateId} onTemplateChange={composer.applyTemplate}
      templateHint="Personalize with {{candidateName}}, {{offerNumber}} and {{joiningDate}}. Each candidate receives a separate email."
      onFilesPasted={files => files.forEach(file => void composer.uploadFile(file))}
      recipients={<>
        <CommunicationRecipientRow label="To" field="to" actions={<Space size={2}><Button size="small" type="text" disabled={disabled} onClick={() => setShowCc(value => !value)}>Cc</Button><Button size="small" type="text" disabled={disabled} onClick={() => setShowBcc(value => !value)}>Bcc</Button></Space>}>
          <div className="offer-compose-to"><Tooltip title={recipients.map(item => `${item.name}${item.email ? ` <${item.email}>` : ''}`).join('; ')}><span>{recipients.length === 1 ? `${recipients[0].name}${recipients[0].email ? ` <${recipients[0].email}>` : ''}` : `${recipients.length} candidates · individual emails`}</span></Tooltip></div>
        </CommunicationRecipientRow>
        {(showCc || composer.cc.length > 0) && <CommunicationRecipientRow label="Cc" field="cc"><MailRecipientInput label="Cc email addresses" scopeKey={composer.scope} disabled={disabled} value={composer.cc} onChange={composer.setCc} loadSuggestions={composer.searchRecipients} excluded={[...composer.bcc, ...recipients.flatMap(item => item.email ? [item.email] : [])]} /></CommunicationRecipientRow>}
        {(showBcc || composer.bcc.length > 0) && <CommunicationRecipientRow label="Bcc" field="bcc"><MailRecipientInput label="Bcc email addresses" scopeKey={composer.scope} disabled={disabled} value={composer.bcc} onChange={composer.setBcc} loadSuggestions={composer.searchRecipients} excluded={[...composer.cc, ...recipients.flatMap(item => item.email ? [item.email] : [])]} /></CommunicationRecipientRow>}
      </>}
      attachments={<CommunicationAttachmentArea files={files} disabled={disabled} uploading={composer.uploading} onUpload={composer.uploadFile}
        onRemove={file => composer.removeFile(file.id)}
        onPreview={async file => { if (file.locked) await onPreviewLocked?.(file); else await composer.previewFile(file.id) }} />}
    />
    {composer.validationError && composer.ready && <Alert type="warning" showIcon message={composer.validationError} />}
    {(composer.cc.length > 0 || composer.bcc.length > 0) && <Space wrap><Tag>Cc: {composer.cc.length}</Tag><Tag>Bcc: {composer.bcc.length}</Tag><span>These recipients receive a copy of each selected offer.</span></Space>}
  </>
}
