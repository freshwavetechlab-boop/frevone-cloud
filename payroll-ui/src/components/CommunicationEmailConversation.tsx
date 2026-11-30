import type { ReactNode } from 'react'
import DOMPurify from 'dompurify'
import { Avatar, Empty, Tag } from 'antd'
import { DownloadOutlined, FileOutlined } from '@ant-design/icons'
import { openAttachmentWithTicket } from '../services/attachmentService'
import type { EmployeeConversationDetail, EmployeeConversationMessage } from '../types/employeeCommunication'
import './CommunicationEmailConversation.css'

export type CommunicationEmailMessage = EmployeeConversationMessage & {
  messageKey?: string
  fromAddress?: string
  toAddresses?: string[]
  ccAddresses?: string[]
  bccAddresses?: string[]
}
type Detail = Omit<Pick<EmployeeConversationDetail, 'employeeName' | 'destination' | 'messages'>, 'messages'> & { messages: CommunicationEmailMessage[] }
const initials = (name: string) => name.split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase() || 'E'
const formatBytes = (bytes: number) => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
const dateTime = (value?: string | null) => {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
}

export default function CommunicationEmailConversation({ detail, senderName, renderAttachments, blockRemoteContent = false }: {
  detail: Detail
  senderName: string
  renderAttachments?: (message: CommunicationEmailMessage) => ReactNode
  blockRemoteContent?: boolean
}) {
  return <div className="email-thread">
    {detail.messages.length ? detail.messages.map(message => {
      const inbound = message.direction === 'Inbound'
      const differentSender = message.fromAddress && message.fromAddress.trim().toLowerCase() !== detail.destination.trim().toLowerCase()
      const author = inbound ? differentSender ? message.fromAddress! : detail.employeeName : senderName
      return <article className={`email-thread-message ${message.direction.toLowerCase()}`} key={message.messageKey || message.id}>
      <header><Avatar>{initials(author)}</Avatar><div><h4>{author}</h4><span>{message.subject || 'Email conversation'}</span></div><time>{dateTime(message.receivedAtUtc || message.sentAtUtc || message.createdAtUtc)}</time></header>
      <div className="email-address-lines">
        <p><b>From</b><span>{message.fromAddress || (message.direction === 'Inbound' ? detail.destination : senderName)}</span></p>
        <p><b>To</b><span>{message.toAddresses?.length ? message.toAddresses.join(', ') : message.direction === 'Inbound' ? senderName : detail.destination}</span></p>
        {!!message.ccAddresses?.length && <p><b>Cc</b><span>{message.ccAddresses.join(', ')}</span></p>}
        {!inbound && !!message.bccAddresses?.length && <p><b>Bcc</b><span>{message.bccAddresses.join(', ')}</span></p>}
      </div>
      {message.messageType === 'Text' ? <div className="email-message-body" style={{ whiteSpace: 'pre-wrap' }}>{message.body}</div> : <div className="email-message-body" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(message.body, blockRemoteContent ? {
        FORBID_TAGS: ['img', 'picture', 'source', 'video', 'audio', 'iframe', 'object', 'embed', 'link', 'style', 'svg', 'math', 'form', 'input', 'button', 'meta'],
        FORBID_ATTR: ['style', 'src', 'srcset', 'poster', 'background', 'action', 'formaction', 'xlink:href'],
      } : undefined) }} />}
      {renderAttachments ? renderAttachments(message) : <CommunicationMessageAttachments message={message} />}
      <footer><Tag color={message.status === 'Failed' ? 'error' : 'success'}>{message.status}</Tag>{message.errorMessage && <span>{message.errorMessage}</span>}</footer>
    </article>}) : <Empty description="No email messages yet." />}
  </div>
}

export function CommunicationMessageAttachments({ message, compact = false }: { message: Pick<EmployeeConversationMessage, 'attachments'>; compact?: boolean }) {
  if (!message.attachments?.length) return null
  return <div className={`message-attachment-list ${compact ? 'compact' : ''}`}>{message.attachments.map(file => <button type="button" key={file.id} onClick={() => void openAttachmentWithTicket(file.publicId, 'Preview')}><FileOutlined /><span><b>{file.fileName}</b><small>{formatBytes(file.fileSizeBytes)}</small></span><DownloadOutlined /></button>)}</div>
}
