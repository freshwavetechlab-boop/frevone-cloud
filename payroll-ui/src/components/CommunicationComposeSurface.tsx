import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import { Avatar, Button, Input, Select, Tag, Upload } from 'antd'
import { DeleteOutlined, EyeOutlined, FileOutlined, PaperClipOutlined } from '@ant-design/icons'
import CommunicationRichEditor from './CommunicationRichEditor'
import type { CommunicationChannel } from '../types/employeeCommunication'
import './CommunicationComposeSurface.css'

export type CommunicationComposeSurfaceProps = {
  senderName: string
  channel?: CommunicationChannel
  channelControl?: ReactNode
  recipients: ReactNode
  subject: string
  onSubjectChange: (value: string) => void
  body: string
  onBodyChange: (value: string) => void
  templateId?: number | null
  templates?: { id: number; name: string }[]
  onTemplateChange?: (id?: number) => void
  templateHint?: ReactNode
  onFilesPasted?: (files: File[]) => void
  editorPlaceholder?: string
  disabled?: boolean
  messageEditor?: ReactNode
  attachments?: ReactNode
  beforeMessage?: ReactNode
  afterMessage?: ReactNode
}

// Recipient ownership, secured uploads and send/retry policy remain with the
// caller. Both employee conversations and candidate offers use this composer.
export default function CommunicationComposeSurface({ senderName, channel = 'Email', channelControl, recipients,
  subject, onSubjectChange, body, onBodyChange, templateId, templates, onTemplateChange, templateHint,
  onFilesPasted, editorPlaceholder = 'Write your message…', disabled = false, messageEditor,
  attachments, beforeMessage, afterMessage }: CommunicationComposeSurfaceProps) {
  return <div className="communication-compose-surface compose-mail-surface">
    {channelControl && <div className="compose-channel-strip" data-testid="communication-channel-control">{channelControl}</div>}
    <div className="compose-envelope">
      <div className="mail-from-row"><span>From</span><Avatar size={26}>HR</Avatar><b>{senderName}</b><small>via {channel === 'Sms' ? 'SMS' : channel}</small></div>
      {recipients}
      {channel === 'Email' && <div className="mail-subject-row"><span>Subject</span><Input aria-label="Mail subject" bordered={false} value={subject} disabled={disabled} onChange={event => onSubjectChange(event.target.value)} placeholder="Add a clear subject" /></div>}
    </div>
    {onTemplateChange && <div className="compose-template-row">
      <Select aria-label="Message template" allowClear disabled={disabled} value={templateId || undefined} onChange={onTemplateChange} placeholder="Use a saved template" options={(templates || []).map(item => ({ value: item.id, label: item.name }))} />
      {templateHint && <span>{templateHint}</span>}
    </div>}
    {beforeMessage}
    {messageEditor ?? <CommunicationRichEditor value={body} onChange={onBodyChange} onFilesPasted={onFilesPasted} placeholder={editorPlaceholder} disabled={disabled} />}
    {attachments}
    {afterMessage}
  </div>
}

type RecipientRowProps = Omit<ComponentPropsWithoutRef<'div'>, 'children'> & {
  'data-testid'?: string
  label: string
  field: 'to' | 'cc' | 'bcc'
  children: ReactNode
  actions?: ReactNode
}

export function CommunicationRecipientRow({ label, field, children, actions, className = '', 'data-testid': testId, ...props }: RecipientRowProps) {
  return <div {...props} data-testid={testId || `communication-recipient-${field}`} className={`mail-recipient-row ${className}`.trim()}>
    <span className="mail-recipient-label">{label}</span>{children}{actions}
  </div>
}

export type CommunicationComposeAttachment = { id: string; name: string; sizeBytes: number; storageLabel?: string; locked?: boolean; status?: string; error?: string; previewUnavailable?: boolean }
const formatBytes = (bytes: number) => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`

export function CommunicationAttachmentArea({ files, onUpload, onPreview, onRemove, disabled = false, uploading = false, hint = 'PDF, DOCX, JPG and PNG · stored through the active secured attachment server' }: {
  files: CommunicationComposeAttachment[]
  onUpload?: (file: File) => void | Promise<void>
  onPreview?: (file: CommunicationComposeAttachment) => void | Promise<void>
  onRemove?: (file: CommunicationComposeAttachment) => void | Promise<void>
  disabled?: boolean
  uploading?: boolean
  hint?: string
}) {
  return <div className="compose-attachment-zone">
    {onUpload && <Upload.Dragger multiple showUploadList={false} disabled={disabled || uploading} beforeUpload={file => { void onUpload(file); return Upload.LIST_IGNORE }}>
      <p className="ant-upload-drag-icon"><PaperClipOutlined /></p>
      <p className="ant-upload-text">{uploading ? 'Securing attachment…' : 'Drop files here, paste screenshots, or click to browse'}</p>
      <p className="ant-upload-hint">{hint}</p>
    </Upload.Dragger>}
    {!!files.length && <div className="compose-file-list">{files.map(file => <article key={file.id}><FileOutlined /><div><b>{file.name}</b><span>{file.locked && file.sizeBytes <= 0 ? 'Size not available' : formatBytes(file.sizeBytes)}{file.storageLabel ? ` · ${file.storageLabel}` : ''}</span>{file.error && <small role="status" className="compose-attachment-error">{file.error}</small>}</div>
      {onPreview && !file.previewUnavailable && <Button aria-label={`Preview ${file.name}`} disabled={disabled} type="text" icon={<EyeOutlined />} onClick={() => void onPreview(file)} />}
      {file.locked ? <Tag color={file.error ? 'error' : undefined}>{file.status || 'Included'}</Tag> : onRemove && <Button aria-label={`Remove ${file.name}`} disabled={disabled} danger type="text" icon={<DeleteOutlined />} onClick={() => void onRemove(file)} />}
    </article>)}</div>}
  </div>
}
