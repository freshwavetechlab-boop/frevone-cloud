import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AttachmentFieldConfiguration, EntityAttachment, ProfileDocumentAttachment } from '../types'
import { apiBase, essApi } from '../services/essApi'
import { showToast } from '../utils/ui'
import './ProfileDocuments.css'

type Draft = { file: File | null; documentNumber: string; issueDate: string; expiryDate: string }
const emptyDraft = (): Draft => ({ file: null, documentNumber: '', issueDate: '', expiryDate: '' })
const allowedExtensions = (configuration: AttachmentFieldConfiguration) => {
  try { const values: unknown = JSON.parse(configuration.allowedExtensionsJson); return Array.isArray(values) ? values.filter((value): value is string => typeof value === 'string') : [] } catch { return [] }
}
const formatBytes = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB` : `${Math.ceil(bytes / 1024)} KB`

export function ProfileDocuments({ employeeId, clientId, canEdit, onBusyChange }: { employeeId: number; clientId: number; canEdit: boolean; onBusyChange: (busy: boolean) => void }) {
  const [configurations, setConfigurations] = useState<AttachmentFieldConfiguration[]>([])
  const [attachments, setAttachments] = useState<ProfileDocumentAttachment[]>([])
  const [drafts, setDrafts] = useState<Record<number, Draft>>({})
  const [busy, setBusy] = useState<Record<number, boolean>>({})
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(''), [loadedScope, setLoadedScope] = useState('')
  const scope = `${clientId}:${employeeId}`
  const currentScope = useRef(scope), loadVersion = useRef(0)
  currentScope.current = scope

  const load = useCallback(async () => {
    if (!employeeId || !clientId || currentScope.current !== scope) return
    const version = ++loadVersion.current
    setLoading(true); setLoadError('')
    try {
      const data = await essApi.profileDocuments()
      if (!data || !Array.isArray(data.configurations) || !Array.isArray(data.attachments)
        || data.configurations.some(row => !Number.isSafeInteger(row.id) || row.id <= 0)
        || data.attachments.some(file => !file.publicId || !Number.isSafeInteger(file.displayFieldConfigurationId) || file.displayFieldConfigurationId <= 0))
        throw new Error('Unable to load the configured employee documents. Please retry.')
      if (version !== loadVersion.current || currentScope.current !== scope) return
      const visible = data.configurations.filter(row => row.ownerCanView || row.ownerCanUpload)
      setConfigurations(visible)
      setAttachments([...new Map(data.attachments.map(file => [file.publicId, file])).values()])
      setDrafts(current => Object.fromEntries(visible.map(row => [row.id, current[row.id] ?? emptyDraft()])))
      setLoadedScope(scope)
    } catch (error) {
      if (version === loadVersion.current && currentScope.current === scope)
        setLoadError(error instanceof Error ? error.message : 'Unable to load employee documents. Please retry.')
    } finally {
      if (version === loadVersion.current && currentScope.current === scope) setLoading(false)
    }
  }, [clientId, employeeId, scope])

  useEffect(() => {
    setLoadedScope(''); setConfigurations([]); setAttachments([]); setDrafts({}); setLoadError(''); setLoading(true)
    const timer = window.setTimeout(() => void load(), 0)
    return () => { window.clearTimeout(timer); loadVersion.current++ }
  }, [load])

  useEffect(() => { onBusyChange(Object.values(busy).some(Boolean)) }, [busy, onBusyChange])

  const grouped = useMemo(() => new Map(configurations.map(row => [row.id, attachments.filter(file => file.displayFieldConfigurationId === row.id)])), [attachments, configurations])
  const patchDraft = (id: number, patch: Partial<Draft>) => setDrafts(current => ({ ...current, [id]: { ...(current[id] ?? emptyDraft()), ...patch } }))

  const upload = async (configuration: AttachmentFieldConfiguration) => {
    if (!canEdit) return
    const draft = drafts[configuration.id] ?? emptyDraft()
    if (!draft.file) return showToast('Choose a document first.', 'error')
    if (draft.file.size > configuration.maximumFileSizeBytes) return showToast(`Maximum allowed size is ${formatBytes(configuration.maximumFileSizeBytes)}.`, 'error')
    setBusy(current => ({ ...current, [configuration.id]: true }))
    try {
      await essApi.uploadAttachment(configuration.id, employeeId, draft.file, draft)
      patchDraft(configuration.id, emptyDraft())
      showToast(`${configuration.fieldLabel} uploaded.`, 'success')
      await load()
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Unable to upload document.', 'error')
    } finally {
      setBusy(current => ({ ...current, [configuration.id]: false }))
    }
  }

  const remove = async (file: EntityAttachment) => {
    if (!canEdit) return
    if (!window.confirm(`Delete ${file.originalFileName}?`)) return
    setBusy(current => ({ ...current, [file.fieldConfigurationId]: true }))
    try {
      await essApi.deleteAttachment(file.publicId)
      showToast('Document deleted.', 'success')
      await load()
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Unable to delete document.', 'error')
    } finally {
      setBusy(current => ({ ...current, [file.fieldConfigurationId]: false }))
    }
  }

  const open = async (file: EntityAttachment, purpose: 'Preview' | 'Download') => {
    const previewWindow = purpose === 'Preview' ? window.open('', '_blank') : null
    if (previewWindow) previewWindow.opener = null
    try {
      const ticket = await essApi.attachmentTicket(file.publicId, purpose)
      const url = `${apiBase}${ticket.url}`
      if (purpose === 'Preview' && ticket.purpose !== 'Download') {
        if (previewWindow) previewWindow.location.replace(url)
        else window.open(url, '_blank', 'noopener,noreferrer')
      } else {
        previewWindow?.close()
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.rel = 'noopener noreferrer'
        anchor.click()
      }
    } catch (error) {
      previewWindow?.close()
      showToast(error instanceof Error ? error.message : `Unable to ${purpose.toLowerCase()} document.`, 'error')
    }
  }

  const errorMessage = loadError && <div className="profile-document-error" role="alert"><span>{loadError}</span><button type="button" disabled={loading} onClick={() => void load()}>Retry</button></div>
  if (loadedScope !== scope) return <section className="profile-form-section profile-document-section"><h4>Documents</h4>{errorMessage || <p className="profile-document-empty">Loading configured documents...</p>}</section>

  return <section className="profile-form-section profile-document-section">
    <h4>Documents</h4>
    {errorMessage}
    {!configurations.length && <p className="profile-document-empty">No document fields are configured for your employee profile. Contact HR if a document is missing.</p>}
    {!canEdit && configurations.some(row => row.ownerCanUpload) && <p className="profile-document-lock-note">To upload pending documents, request profile edit access above.</p>}
    <div className="profile-document-grid">
      {configurations.map(configuration => {
        const files = grouped.get(configuration.id) ?? []
        const draft = drafts[configuration.id] ?? emptyDraft()
        const extensions = allowedExtensions(configuration)
        const fileInputId = `profile-document-file-${configuration.id}`
        const validFiles = files.filter(file => file.verificationStatus.toLowerCase() !== 'rejected' && (!file.expiryDate || file.expiryDate.slice(0, 10) >= new Date().toISOString().slice(0, 10)))
        const requiredCount = configuration.isRequired ? Math.max(1, configuration.minimumFileCount || 0) : 0
        const missing = validFiles.length < requiredCount
        const canReplace = !files.length || (files.every(file => !file.readOnly) && configuration.ownerCanReplace && configuration.versioningEnabled)
        const canUpload = canEdit && configuration.ownerCanUpload && !loadError && (configuration.allowMultiple ? files.length < configuration.maximumFileCount : canReplace)
        return <article className={missing ? 'missing' : ''} key={configuration.id}>
          <header><div><b>{configuration.fieldLabel}{configuration.isRequired ? ' *' : ''}</b><span>{configuration.attributeName} · {configuration.dataClassification}</span></div><small>{missing ? `${validFiles.length} / ${requiredCount} required` : files.length ? `${validFiles.length} uploaded` : 'Pending'}</small></header>
          <p>{configuration.helpText || `${extensions.join(', ').toUpperCase()} · Maximum ${formatBytes(configuration.maximumFileSizeBytes)}`}</p>
          {files.map(file => <div className="profile-document-file" key={file.publicId}>
            <div><b>{file.originalFileName}</b><span>{formatBytes(file.fileSizeBytes)} · v{file.versionNumber} · {file.verificationStatus}</span>{file.fromOfferDocuments && <span className="profile-document-source">Uploaded with your offer</span>}</div>
            <div>
              <button type="button" onClick={() => void open(file, 'Preview')}>Preview</button>
              <button type="button" onClick={() => void open(file, 'Download')}>Download</button>
              {canEdit && !file.readOnly && configuration.ownerCanDelete && <button type="button" className="danger" onClick={() => void remove(file)}>Delete</button>}
            </div>
          </div>)}
          {canUpload && <div className="profile-document-upload">
            {(configuration.requiresDocumentNumber || configuration.requiresIssueDate || configuration.requiresExpiryDate) && <div className="profile-document-metadata">
              {configuration.requiresDocumentNumber && <label><span>Document number</span><input value={draft.documentNumber} onChange={event => patchDraft(configuration.id, { documentNumber: event.target.value })} /></label>}
              {configuration.requiresIssueDate && <label><span>Issue date</span><input type="date" value={draft.issueDate} onChange={event => patchDraft(configuration.id, { issueDate: event.target.value })} /></label>}
              {configuration.requiresExpiryDate && <label><span>Expiry date</span><input type="date" value={draft.expiryDate} onChange={event => patchDraft(configuration.id, { expiryDate: event.target.value })} /></label>}
            </div>}
            <div className="profile-document-picker"><input
              id={fileInputId}
              className="profile-document-native-input"
              type="file"
              disabled={loading || busy[configuration.id]}
              accept={extensions.map(value => `.${value}`).join(',')}
              onChange={event => {
                const selectedFile = event.currentTarget.files?.[0] ?? null
                patchDraft(configuration.id, { file: selectedFile })
                event.currentTarget.value = ''
              }}
            />
              <label className="profile-document-choose" htmlFor={fileInputId}>
                {files.length && !configuration.allowMultiple ? 'Choose replacement' : 'Choose file'}
              </label>
              <span className={draft.file ? 'profile-document-selected selected' : 'profile-document-selected'}>
                {draft.file?.name || 'No file selected'}
              </span>
              <button type="button" disabled={!draft.file || loading || busy[configuration.id]} onClick={() => void upload(configuration)}>
                {busy[configuration.id] ? 'Uploading...' : files.length && !configuration.allowMultiple ? 'Upload replacement' : 'Upload document'}
              </button>
            </div>
          </div>}
        </article>
      })}
    </div>
  </section>
}
