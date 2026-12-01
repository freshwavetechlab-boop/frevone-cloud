import type { MailAttachment, MailDraftFields, MailMessageDetail } from '../types/mailWorkspace'
import type { CommunicationEmailMessage } from '../components/CommunicationEmailConversation'

export const normalizeMailRecipients = (values: string[]) => [...new Set(values.flatMap(value => value.split(/[,;\s]+/)).map(value => value.trim().toLowerCase()).filter(Boolean))]
export const mailAttachmentIdentity = (file: MailAttachment) => file.contentKey || file.publicId || String(file.id)
export function mailDraftValidation(fields: MailDraftFields) {
  const addresses = normalizeMailRecipients([...fields.to, ...fields.cc, ...fields.bcc])
  if (!fields.to.length) return 'Add at least one To recipient.'
  if (addresses.length > 100) return 'Use up to 100 recipients in total.'
  if (addresses.some(value => value.length > 254 || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(value))) return 'Enter a valid email address for each recipient.'
  if (!fields.subject.trim()) return 'Enter an email subject.'
  if (fields.subject.length > 500 || /[\r\n]/.test(fields.subject)) return 'The subject must be one line, up to 500 characters.'
  if (!fields.body.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').trim()) return 'Write an email message.'
  if (new TextEncoder().encode(fields.body).length > 1_000_000) return 'The email message must be 1 MB or less.'
  return ''
}

export function mailMessageForConversation(message: MailMessageDetail): CommunicationEmailMessage {
  return { id: message.id, messageKey: `${message.source}:${message.id}`, conversationId: 0, direction: message.direction || (message.source === 'Incoming' ? 'Inbound' : 'Outbound'), messageType: 'Html',
    subject: message.subject, body: message.body || `<p>${escapeMailText(message.bodyText || '').replace(/\r?\n/g, '<br>')}</p>`, status: message.status as CommunicationEmailMessage['status'], createdAtUtc: message.dateUtc,
    fromAddress: message.fromAddress, toAddresses: message.toAddresses, ccAddresses: message.ccAddresses, bccAddresses: message.bccAddresses,
    attachments: message.attachments.map(file => ({ ...file, messageId: file.messageId || message.id, entityAttachmentId: file.entityAttachmentId || file.id, contentType: file.contentType || 'application/octet-stream' })) }
}
// Keep the selected message even when a partial thread response omits it.
// Use source + ID because inbound and outbound records have separate ID sequences.
export function mailConversationNewestFirst(messages: MailMessageDetail[], selected: MailMessageDetail): MailMessageDetail[] {
  const unique = new Map(messages.map(message => [`${message.source}:${message.id}`, message]))
  unique.set(`${selected.source}:${selected.id}`, selected)
  return [...unique.values()].map((message, index) => ({ message, index, time: Date.parse(message.dateUtc) || 0 }))
    .sort((left, right) => right.time - left.time || left.index - right.index)
    .map(item => item.message)
}
export const escapeMailText = (value: string) => value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)
