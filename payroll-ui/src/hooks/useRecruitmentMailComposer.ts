import { useCallback, useEffect, useRef, useState } from 'react'
import { createOfferMailDraft, getOfferMailCompose, getOfferMailRecipients, type OfferMailCompose, type OfferMailComposeDefaults } from '../services/recruitmentOfferMailService'
import { deleteEntityAttachment, getEffectiveAttachmentConfigurations, openAttachmentWithTicket, uploadEntityAttachment } from '../services/attachmentService'
import type { EntityAttachment } from '../types/payroll'
import { candidateMailTemplate, mailAddressTokens, offerMailComposeError } from '../utils/recruitmentMailComposer'

type ComposerState = { scope: string; loading: boolean; loaded: boolean; error: string; subject: string; body: string; cc: string[]; bcc: string[]; templates: OfferMailComposeDefaults['templates']; templateId?: number; files: EntityAttachment[]; draftId?: number; uploadCount: number; locked: boolean }
const initial = (scope: string): ComposerState => ({ scope, loading: true, loaded: false, error: '', subject: '', body: '', cc: [], bcc: [], templates: [], files: [], uploadCount: 0, locked: false })

export function useRecruitmentMailComposer(clientId: number, scopeKey: string) {
  const scope = `${clientId}:${scopeKey}`
  const [state, setState] = useState(() => initial(scope)), [revision, setRevision] = useState(0)
  const generation = useRef(0), snapshot = useRef<OfferMailCompose | null>(null)
  const draft = useRef<Promise<{ id: number; fieldId: number }> | null>(null), uploads = useRef(Promise.resolve())
  const locked = useRef(false), pendingUploads = useRef(0)
  const activeScope = useRef(scope)
  // Invalidate old callbacks immediately on a client/selection change, before
  // the reset effect runs. An uncertain send must never cross those scopes.
  if (activeScope.current !== scope) {
    activeScope.current = scope; generation.current++; snapshot.current = null
    draft.current = null; locked.current = false; pendingUploads.current = 0; uploads.current = Promise.resolve()
  }
  useEffect(() => {
    const token = ++generation.current
    snapshot.current = null; draft.current = null; locked.current = false; pendingUploads.current = 0; uploads.current = Promise.resolve()
    setState(initial(scope))
    if (clientId > 0) void getOfferMailCompose(clientId).then(result => {
      if (token !== generation.current) return
      setState(current => ({ ...current, loading: false, loaded: result.ok, subject: result.ok ? result.data.subject : '', body: result.ok ? result.data.body : '', templates: result.ok ? result.data.templates : [], error: result.ok ? '' : result.error || 'Unable to load email settings.' }))
    }).catch(error => { if (token === generation.current) setState(current => ({ ...current, loading: false, error: error instanceof Error ? error.message : 'Unable to load email settings.' })) })
    return () => { generation.current++ }
  }, [clientId, scope, revision])
  const current = state.scope === scope ? state : initial(scope)
  const update = useCallback((changes: Partial<ComposerState>) => {
    if (locked.current || activeScope.current !== scope) return
    setState(previous => previous.scope === scope ? { ...previous, ...changes } : previous)
  }, [scope])
  const compose: OfferMailCompose = { cc: current.cc, bcc: current.bcc, subject: current.subject, body: current.body, draftId: current.draftId ?? null }
  const validationError = offerMailComposeError(compose)
  const searchRecipients = useCallback((search: string, limit = 25) => getOfferMailRecipients(clientId, search, limit), [clientId])
  const capture = () => {
    if (activeScope.current !== scope || state.scope !== scope) return null
    if (snapshot.current) return snapshot.current
    if (state.scope !== scope || !current.loaded || validationError || pendingUploads.current > 0) return null
    locked.current = true
    snapshot.current = { ...compose, cc: [...compose.cc], bcc: [...compose.bcc] }
    setState(previous => ({ ...previous, locked: true }))
    return snapshot.current
  }
  const ensureDraft = () => {
    if (!draft.current) {
      const pending = (async () => {
      const result = await createOfferMailDraft(clientId)
      if (!result.ok || !result.data) throw new Error(result.error || 'Unable to prepare secure attachments.')
      const fieldId = result.data.attachmentFieldConfigurationId || (await getEffectiveAttachmentConfigurations(clientId, 'EMPLOYEE', 'EMPLOYEE_COMMUNICATION')).find(field => field.isActive)?.id
      if (!fieldId) throw new Error('Configure the shared Communication attachment field before uploading files.')
      return { id: result.data.id, fieldId }
      })().catch(error => { if (draft.current === pending) draft.current = null; throw error })
      draft.current = pending
    }
    return draft.current
  }
  const uploadFile = (file: File) => {
    if (locked.current || activeScope.current !== scope) return Promise.resolve()
    const token = generation.current
    pendingUploads.current++; setState(previous => ({ ...previous, uploadCount: pendingUploads.current }))
    const next = uploads.current.then(async () => {
      if (locked.current || token !== generation.current) return
      const target = await ensureDraft()
      if (token !== generation.current) return
      const result = await uploadEntityAttachment(target.fieldId, 'EMPLOYEE_COMMUNICATION_DRAFT', target.id, file, {}, () => undefined)
      if (!result.ok || !result.data) throw new Error(result.error || 'Attachment upload failed.')
      if (token === generation.current) setState(previous => ({ ...previous, draftId: target.id, files: [...previous.files, result.data], error: '' }))
    }).catch(error => { if (token === generation.current) setState(previous => ({ ...previous, error: error instanceof Error ? error.message : 'Attachment upload failed.' })) })
      .finally(() => { if (token === generation.current) { pendingUploads.current--; setState(previous => ({ ...previous, uploadCount: pendingUploads.current })) } })
    uploads.current = next
    return next
  }
  const removeFile = async (publicId: string) => {
    if (locked.current || activeScope.current !== scope) return
    const token = generation.current
    pendingUploads.current++; setState(previous => ({ ...previous, uploadCount: pendingUploads.current }))
    try {
      const result = await deleteEntityAttachment(publicId)
      if (!result.ok) throw new Error(result.error || 'Unable to remove the attachment.')
      if (token === generation.current) setState(previous => ({ ...previous, files: previous.files.filter(file => file.publicId !== publicId), error: '' }))
    } catch (error) { if (token === generation.current) setState(previous => ({ ...previous, error: error instanceof Error ? error.message : 'Unable to remove the attachment.' })) }
    finally { if (token === generation.current) { pendingUploads.current--; setState(previous => ({ ...previous, uploadCount: pendingUploads.current })) } }
  }
  return { ...current, compose, ready: current.loaded && !current.loading, uploading: current.uploadCount > 0, validationError,
    capture, update, uploadFile, removeFile, searchRecipients,
    setCc: (values: string[]) => update({ cc: mailAddressTokens(values) }), setBcc: (values: string[]) => update({ bcc: mailAddressTokens(values) }),
    setSubject: (subject: string) => update({ subject }), setBody: (body: string) => update({ body }),
    applyTemplate: (id?: number) => { const template = current.templates.find(item => item.id === id); update({ templateId: id, ...(template ? { subject: candidateMailTemplate(template.subject), body: candidateMailTemplate(template.body) } : {}) }) },
    refresh: () => { if (!locked.current) setRevision(value => value + 1) },
    previewFile: (publicId: string) => openAttachmentWithTicket(publicId, 'Preview'),
  }
}

export type RecruitmentMailComposer = ReturnType<typeof useRecruitmentMailComposer>
