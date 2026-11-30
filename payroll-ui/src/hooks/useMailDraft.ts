import { useEffect, useRef, useState } from 'react'
import type { MailAttachment, MailComposeSession, MailDraft, MailDraftFields, MailSendResult, MailWorkspaceAdapter } from '../types/mailWorkspace'
import { mailAttachmentIdentity, mailDraftValidation, normalizeMailRecipients } from '../utils/mailWorkspace'

type DraftState = { scope: string; draft: MailDraft | null; loading: boolean; saving: boolean; uploading: boolean; sending: boolean; locked: boolean; error: string }
const initial = (scope: string): DraftState => ({ scope, draft: null, loading: true, saving: false, uploading: false, sending: false, locked: false, error: '' })
const fieldsOf = (draft: MailDraft): MailDraftFields => ({ to: [...draft.to], cc: [...draft.cc], bcc: [...draft.bcc], subject: draft.subject, body: draft.body })

export function useMailDraft(adapter: MailWorkspaceAdapter, scopeKey: string, session: MailComposeSession) {
  const scope = `${scopeKey}:${session.draftId || ''}:${session.mode}:${session.source?.kind || ''}:${session.source?.id || ''}`
  const [state, setState] = useState(() => initial(scope))
  const live = useRef(state), activeScope = useRef(scope), generation = useRef(0)
  const pending = useRef(0), busy = useRef(false), locked = useRef(false)
  const operations = useRef(Promise.resolve()), attempt = useRef<{ draftId: number; revision: number; requestId: string } | null>(null)
  if (activeScope.current !== scope) {
    activeScope.current = scope; generation.current++; live.current = initial(scope)
    pending.current = 0; busy.current = false; locked.current = false; operations.current = Promise.resolve(); attempt.current = null
  }
  const patch = (changes: Partial<DraftState>) => {
    if (activeScope.current !== scope) return
    live.current = { ...live.current, ...changes }
    setState(live.current)
  }
  useEffect(() => {
    const token = ++generation.current
    live.current = initial(scope); setState(live.current)
    pending.current = 0; busy.current = false; locked.current = false; operations.current = Promise.resolve(); attempt.current = null
    void (session.draftId ? adapter.loadDraft(session.draftId) : adapter.createDraft({ mode: session.mode, source: session.source, ...(session.defaultTo?.length ? { to: session.defaultTo } : {}) }))
      .then(result => {
        if (token !== generation.current) return
        if (!result.ok || !result.data) throw new Error(result.error || 'The saved email draft could not be opened.')
        locked.current = result.data.status !== 'Draft'
        patch({ draft: result.data, loading: false, locked: locked.current, error: locked.current ? 'This draft has already been queued.' : '' })
      }).catch(failure => { if (token === generation.current) patch({ loading: false, error: failure instanceof Error ? failure.message : 'The draft could not be opened.' }) })
    return () => { generation.current++ }
  }, [adapter, scope]) // Session identity is represented by scope; callers mount a new session for each compose action.

  const update = (changes: Partial<MailDraftFields>) => {
    if (activeScope.current !== scope || locked.current || busy.current || pending.current || !live.current.draft) return
    const normalized = { ...changes }
    for (const key of ['to', 'cc', 'bcc'] as const) if (normalized[key]) normalized[key] = normalizeMailRecipients(normalized[key]!)
    patch({ draft: { ...live.current.draft, ...normalized }, error: '' })
  }
  const persist = async (token: number) => {
    const draft = live.current.draft
    if (!draft) return null
    const result = await adapter.saveDraft(draft.id, { ...fieldsOf(draft), revision: draft.revision })
    if (token !== generation.current) return null
    if (!result.ok || !result.data) throw new Error(result.error || 'The email draft could not be saved.')
    patch({ draft: result.data })
    return result.data
  }
  const save = async () => {
    if (activeScope.current !== scope || busy.current || pending.current || locked.current || !live.current.draft) return null
    const token = generation.current; busy.current = true; patch({ saving: true, error: '' })
    try { return await persist(token) }
    catch (failure) { if (token === generation.current) patch({ error: failure instanceof Error ? failure.message : 'The draft could not be saved.' }); return null }
    finally { if (token === generation.current) { busy.current = false; patch({ saving: false }) } }
  }
  const send = async (): Promise<MailSendResult | null> => {
    if (activeScope.current !== scope || busy.current || pending.current || !live.current.draft) return null
    if (!attempt.current) {
      const validation = mailDraftValidation(live.current.draft)
      if (validation) { patch({ error: validation }); return null }
    }
    const token = generation.current; busy.current = true; locked.current = true; patch({ sending: true, locked: true, error: '' })
    try {
      if (!attempt.current) {
        let saved: MailDraft | null
        try { saved = await persist(token) }
        catch (failure) { locked.current = false; patch({ locked: false }); throw failure }
        if (!saved || token !== generation.current) return null
        attempt.current = { draftId: saved.id, revision: saved.revision, requestId: crypto.randomUUID() }
      }
      const snapshot = attempt.current
      const result = await adapter.sendDraft(snapshot.draftId, { requestId: snapshot.requestId, revision: snapshot.revision })
      if (token !== generation.current) return null
      if (!result.ok || !result.data) throw new Error(result.error || 'The email could not be queued. Retry the same send to check its result.')
      return result.data
    } catch (failure) { if (token === generation.current) patch({ error: failure instanceof Error ? failure.message : 'The email could not be queued.' }); return null }
    finally { if (token === generation.current) { busy.current = false; patch({ sending: false }) } }
  }
  const fileOperation = (operation: (draft: MailDraft) => Promise<void>) => {
    if (activeScope.current !== scope || locked.current || busy.current || !live.current.draft) return Promise.resolve()
    const token = generation.current; pending.current++; patch({ uploading: true, error: '' })
    const next = operations.current.then(async () => {
      if (token !== generation.current || !live.current.draft) return
      await operation(live.current.draft)
    }).catch(failure => { if (token === generation.current) patch({ error: failure instanceof Error ? failure.message : 'The attachment action failed.' }) })
      .finally(() => { if (token === generation.current) { pending.current--; patch({ uploading: pending.current > 0 }) } })
    operations.current = next
    return next
  }
  const upload = (file: File) => {
    const token = generation.current
    return fileOperation(async draft => {
      if (!adapter.uploadAttachment) throw new Error('Attachments are unavailable for this mailbox.')
      const result = await adapter.uploadAttachment(draft, file)
      if (token !== generation.current) return
      if (!result.ok || !result.data) throw new Error(result.error || 'The file could not be uploaded.')
      const current = live.current.draft!
      patch({ draft: { ...current, attachments: [...current.attachments.filter(item => item.publicId !== result.data!.publicId), result.data] } })
    })
  }
  const remove = (file: MailAttachment) => {
    const token = generation.current
    return fileOperation(async draft => {
      if (!adapter.removeAttachment) throw new Error('This attachment cannot be removed.')
      const result = await adapter.removeAttachment(draft, file)
      if (token !== generation.current) return
      if (!result.ok) throw new Error(result.error || 'The file could not be removed.')
      if (file.isOriginal) {
        const refreshed = await adapter.loadDraft(draft.id)
        if (token !== generation.current) return
        if (!refreshed.ok || !refreshed.data) throw new Error(refreshed.error || 'The draft attachment was removed, but its current revision could not be loaded. Reopen the draft before saving.')
        patch({ draft: { ...refreshed.data, ...fieldsOf(live.current.draft!), attachments: refreshed.data.attachments } })
        return
      }
      patch({ draft: { ...live.current.draft!, attachments: live.current.draft!.attachments.filter(item => mailAttachmentIdentity(item) !== mailAttachmentIdentity(file)) } })
    })
  }
  const discard = async () => {
    if (activeScope.current !== scope || busy.current || pending.current || locked.current || !live.current.draft || !adapter.deleteDraft) return false
    const token = generation.current; busy.current = true; patch({ saving: true, error: '' })
    try {
      const result = await adapter.deleteDraft(live.current.draft.id)
      if (token !== generation.current) return false
      if (!result.ok) throw new Error(result.error || 'The draft could not be discarded.')
      return true
    } catch (failure) { if (token === generation.current) patch({ error: failure instanceof Error ? failure.message : 'The draft could not be discarded.' }); return false }
    finally { if (token === generation.current) { busy.current = false; patch({ saving: false }) } }
  }
  const preview = async (file: MailAttachment) => {
    const token = generation.current
    if (activeScope.current !== scope || !adapter.previewAttachment) return
    try { await adapter.previewAttachment(file) }
    catch (failure) { if (token === generation.current) patch({ error: failure instanceof Error ? failure.message : 'The attachment could not be opened.' }) }
  }
  const current = state.scope === scope ? state : initial(scope)
  return { ...current, update, save, send, upload, remove, discard, preview, validationError: current.draft ? mailDraftValidation(current.draft) : '', canRetry: !!attempt.current }
}
