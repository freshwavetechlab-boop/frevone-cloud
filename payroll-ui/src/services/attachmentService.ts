import type { AttachmentAccessTicket, AttachmentAttribute, AttachmentFieldConfiguration, AttachmentStorageHealthResult, AttachmentStorageServer, AttachmentTargetOption, EntityAttachment, GoogleDriveConnectStart, GoogleDriveSetup } from '../types/payroll'
import { apiRequest, apiUrl, deleteJson, getJson, getJsonResult, postEmpty, postForm, postFormWithProgress, postJson, type ApiOptions } from './apiClient'

export const getAttachmentTargets = () => getJson<AttachmentTargetOption[]>('/api/attachment-targets', [])
export const getAttachmentAttributes = (clientId?: number) => getJson<AttachmentAttribute[]>(`/api/attachment-attributes${clientId == null ? '' : `?clientId=${clientId}`}`, [])
export const saveAttachmentAttribute = (row: AttachmentAttribute, options: ApiOptions = {}) => postJson('/api/attachment-attributes', row, row, { successMessage: 'Attachment attribute saved.', ...options })
export const getAttachmentConfigurations = (clientId?: number) => getJson<AttachmentFieldConfiguration[]>(`/api/attachment-configurations${clientId == null ? '' : `?clientId=${clientId}`}`, [])
export const getEffectiveAttachmentConfigurations = (clientId: number, moduleCode: string, formCode: string) => getJson<AttachmentFieldConfiguration[]>(`/api/attachment-configurations/effective?${new URLSearchParams({ clientId: String(clientId), moduleCode, formCode })}`, [])
export const getJoiningDocumentConfigurations = (clientId: number) => getJson<AttachmentFieldConfiguration[]>(`/api/attachments/joining-document-configurations?${new URLSearchParams({ clientId: String(clientId) })}`, [], { loader: false, toast: false })
export const getEffectiveAttachmentConfigurationsResult = (clientId: number, moduleCode: string, formCode: string) => getJsonResult<AttachmentFieldConfiguration[]>(`/api/attachment-configurations/effective?${new URLSearchParams({ clientId: String(clientId), moduleCode, formCode })}`, [], { loader: false, toast: false })
export const saveAttachmentConfiguration = (row: AttachmentFieldConfiguration, options: ApiOptions = {}) => postJson('/api/attachment-configurations', row, row, { successMessage: 'Attachment field configuration saved.', ...options })
export const getAttachmentStorageServers = () => getJson<AttachmentStorageServer[]>('/api/attachment-storage-servers', [])
export const getAttachmentStorageServerFiles = (storageServerId: number) => getJson<EntityAttachment[]>(`/api/attachment-storage-servers/${storageServerId}/files`, [])
export const fetchAttachmentStorageServerFile = (storageServerId: number, publicId: string, download = false) => apiRequest(`/api/attachment-storage-servers/${storageServerId}/files/${publicId}/content?download=${download}`)
export const deleteAttachmentStorageServerFile = (storageServerId: number, publicId: string) => deleteJson(`/api/attachment-storage-servers/${storageServerId}/files/${publicId}`, null, { toast: false })
export const saveAttachmentStorageServer = (row: AttachmentStorageServer) => postJson('/api/attachment-storage-servers', row, row, { successMessage: 'Attachment storage server saved.' })
export const testAttachmentStorageServer = (id: number) => postEmpty<AttachmentStorageHealthResult>(`/api/attachment-storage-servers/${id}/test`, { healthy: false, status: '', message: '' }, { toast: 'error-only' })
const googleDriveSetup0: GoogleDriveSetup = { storageServerId: null, googleOAuthConfigured: false, connectionStatus: 'Not configured', callbackUrl: '', googleCloudCredentialsUrl: '' }
export const getGoogleDriveSetup = () => getJson<GoogleDriveSetup>('/api/attachment-storage-servers/google/setup', googleDriveSetup0)
export const configureGoogleDrive = (credentialFile: File, storageServerId?: number | null) => {
  const body = new FormData()
  body.append('credentialFile', credentialFile)
  const query = storageServerId ? `?storageServerId=${encodeURIComponent(storageServerId)}` : ''
  return postForm<GoogleDriveSetup>(`/api/attachment-storage-servers/google/configure${query}`, body, googleDriveSetup0, { toast: 'error-only' })
}
export const connectGoogleDrive = () => postEmpty<GoogleDriveConnectStart>('/api/attachment-storage-servers/google/connect', { authorizationUrl: '' }, { toast: 'error-only' })

export const getEntityAttachments = (entityType: string, entityId: number) => getJson<EntityAttachment[]>(`/api/attachments?${new URLSearchParams({ entityType, entityId: String(entityId) })}`, [])
export const getEntityAttachmentsResult = (entityType: string, entityId: number) => getJsonResult<EntityAttachment[]>(`/api/attachments?${new URLSearchParams({ entityType, entityId: String(entityId) })}`, [], { loader: false, toast: false })
export const uploadEntityAttachment = (fieldConfigurationId: number, entityType: string, entityId: number, file: File, metadata: { documentNumber?: string; issueDate?: string; expiryDate?: string }, onProgress: (percent: number) => void) => {
  const body = new FormData()
  body.append('fieldConfigurationId', String(fieldConfigurationId))
  body.append('entityType', entityType)
  body.append('entityId', String(entityId))
  if (metadata.documentNumber) body.append('documentNumber', metadata.documentNumber)
  if (metadata.issueDate) body.append('issueDate', metadata.issueDate)
  if (metadata.expiryDate) body.append('expiryDate', metadata.expiryDate)
  body.append('file', file)
  return postFormWithProgress<EntityAttachment>('/api/attachments', body, {} as EntityAttachment, onProgress)
}
export const deleteEntityAttachment = (publicId: string) => deleteJson(`/api/attachments/${publicId}`, null, { toast: false })
export const verifyEntityAttachment = (publicId: string) => postEmpty<EntityAttachment | null>(`/api/attachments/${publicId}/verify`, null, { successMessage: 'Attachment verified.' })
export const rejectEntityAttachment = (publicId: string, reason: string) => postJson(`/api/attachments/${publicId}/reject`, { reason }, null as EntityAttachment | null, { successMessage: 'Attachment rejected.' })
export const issueAttachmentTicket = (publicId: string, purpose: 'Preview' | 'Download') => postJson(`/api/attachments/${publicId}/access-ticket`, { purpose }, null as AttachmentAccessTicket | null, { toast: false })
export const openAttachmentWithTicket = async (publicId: string, purpose: 'Preview' | 'Download') => {
  const previewWindow = purpose === 'Preview' ? window.open('', '_blank') : null
  if (previewWindow) previewWindow.opener = null
  const response = await issueAttachmentTicket(publicId, purpose)
  if (!response.ok || !response.data) {
    previewWindow?.close()
    return response
  }
  const target = apiUrl(response.data.url)
  if (purpose === 'Preview' && response.data.purpose !== 'Download') {
    if (previewWindow) previewWindow.location.replace(target)
    else window.open(target, '_blank', 'noopener,noreferrer')
  }
  else {
    previewWindow?.close()
    const anchor = document.createElement('a')
    anchor.href = target
    anchor.rel = 'noopener noreferrer'
    anchor.click()
  }
  return response
}
export const downloadAttachmentBlob = async (publicId: string) => {
  const ticket = await issueAttachmentTicket(publicId, 'Download')
  if (!ticket.ok || !ticket.data) return { ok: false, blob: null }
  const response = await apiRequest(ticket.data.url)
  return { ok: response.ok, blob: response.ok ? await response.blob() : null }
}
