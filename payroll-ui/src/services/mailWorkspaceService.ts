import { deleteJson, getJsonResult, postJson, apiRequest } from './apiClient'
import { deleteEntityAttachment, openAttachmentWithTicket, uploadEntityAttachment } from './attachmentService'
import type { MailDraft, MailList, MailMessageDetail, MailSendResult, MailSetup, MailWorkspaceAdapter } from '../types/mailWorkspace'

const options = { toast: false, loader: false }
const emptySetup: MailSetup = { fromAddress: '', fromName: '', deliveryEnabled: false, deliveryPaused: false, imapEnabled: false, settingsConfigured: false, folders: [] }
const jsonWrite = async <T>(url: string, method: string, value: unknown, fallback: T) => {
  try {
    const response = await apiRequest(url, { ...options, method, body: JSON.stringify(value) })
    const body = await response.json().catch(() => null)
    return { ok: response.ok, data: response.ok ? body as T : fallback, error: response.ok ? '' : body?.error || 'The mailbox action could not be completed.', status: response.status }
  } catch (failure) { return { ok: false, data: fallback, error: failure instanceof Error ? failure.message : 'The mailbox could not be reached.' } }
}

// Import this adapter only at an authorized global-mail entry point. Scoped
// modules inject their own adapter into the same MailWorkspace component.
export function createMailWorkspaceAdapter({ basePath = '/api/communication/mailbox', clientId }: { basePath?: string; clientId?: number } = {}): MailWorkspaceAdapter {
  const [pathname, baseQuery = ''] = basePath.split('?', 2)
  const root = pathname.replace(/\/$/, '')
  const endpoint = (suffix: string, parameters?: URLSearchParams) => {
    const query = new URLSearchParams(baseQuery)
    parameters?.forEach((value, key) => query.set(key, value))
    if (clientId != null) query.set('clientId', String(clientId))
    return `${root}${suffix}${query.size ? `?${query}` : ''}`
  }
  return {
  setup: () => getJsonResult(endpoint('/setup'), emptySetup, options),
  recipients: (search, limit = 25) => getJsonResult(endpoint('/recipients', new URLSearchParams({ search, limit: String(limit) })), { items: [] }, options),
  sync: () => postJson(endpoint('/sync'), {}, null, { ...options, timeoutMs: 120000 }),
  retryFiles: id => postJson(endpoint(`/messages/Incoming/${id}/retry-files`), {}, null, { ...options, timeoutMs: 120000 }),
  list: query => {
    const parameters = new URLSearchParams({ folder: query.folder, page: String(query.page), pageSize: String(query.pageSize), search: query.search })
    for (const key of ['unreadOnly', 'starredOnly', 'fromDate', 'toDate', 'status'] as const) if (query[key]) parameters.set(key, String(query[key]))
    return getJsonResult<MailList>(endpoint('/messages', parameters), { items: [], total: 0, page: query.page, pageSize: query.pageSize }, options)
  },
  detail: (source, id) => getJsonResult<MailMessageDetail | null>(endpoint(`/messages/${source}/${id}`), null, options),
  thread: key => getJsonResult(endpoint(`/threads/${encodeURIComponent(key)}`), { threadKey: key, messages: [] }, options),
  state: (source, id, value) => jsonWrite(endpoint(`/messages/${source}/${id}/state`), 'PATCH', value, null),
  createDraft: input => postJson(endpoint('/drafts'), input, null as MailDraft | null, options),
  loadDraft: id => getJsonResult<MailDraft | null>(endpoint(`/drafts/${id}`), null, options),
  saveDraft: (id, input) => jsonWrite<MailDraft | null>(endpoint(`/drafts/${id}`), 'PUT', input, null),
  deleteDraft: id => deleteJson(endpoint(`/drafts/${id}`), null, options),
  sendDraft: (id, input) => postJson(endpoint(`/drafts/${id}/send`), input, null as MailSendResult | null, { ...options, timeoutMs: 120000 }),
  uploadAttachment: async (draft, file) => {
    if (!draft.attachmentFieldConfigurationId) return { ok: false, data: null, error: 'The shared Communication attachment field is not configured.' }
    const result = await uploadEntityAttachment(draft.attachmentFieldConfigurationId, 'EMPLOYEE_COMMUNICATION_DRAFT', draft.id, file, {}, () => undefined)
    return { ...result, data: result.ok && result.data ? { id: result.data.id, entityAttachmentId: result.data.id, publicId: result.data.publicId, fileName: result.data.originalFileName, fileSizeBytes: result.data.fileSizeBytes, contentType: result.data.declaredMimeType } : null }
  },
  removeAttachment: (draft, file) => {
    if (file.isOriginal) return file.contentKey
      ? deleteJson(endpoint(`/drafts/${draft.id}/attachments/${encodeURIComponent(file.contentKey)}`), null, options)
      : Promise.resolve({ ok: false, data: null, error: 'This original attachment has no removable draft reference.' })
    return deleteEntityAttachment(file.publicId)
  },
  previewAttachment: async file => {
    if (file.contentKey && file.messageSource && file.messageId) {
      const response = await apiRequest(endpoint(`/messages/${file.messageSource}/${file.messageId}/attachments/${encodeURIComponent(file.contentKey)}/content`), options)
      if (!response.ok) { const error = await response.json().catch(() => null); throw new Error(error?.error || 'The email attachment could not be opened.') }
      const blob = await response.blob(), url = URL.createObjectURL(blob)
      const forceDownload = /^attachment(?:;|$)/i.test(response.headers.get('content-disposition') || '')
      if (!forceDownload && ['application/pdf', 'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'text/plain'].includes(blob.type.split(';')[0].trim().toLowerCase())) window.open(url, '_blank', 'noopener,noreferrer')
      else { const download = document.createElement('a'); download.href = url; download.download = file.fileName; download.rel = 'noopener noreferrer'; download.click() }
      window.setTimeout(() => URL.revokeObjectURL(url), 120000)
      return
    }
    if (file.messageId || file.messageSource || file.isOriginal || !file.publicId) throw new Error('This email attachment has no available authenticated content reference.')
    await openAttachmentWithTicket(file.publicId, 'Preview')
  },
  }
}
export const globalMailWorkspaceAdapter = createMailWorkspaceAdapter()
