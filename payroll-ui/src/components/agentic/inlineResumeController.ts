import { inlineQuestionProblem, type InlineQuestion } from './inlineWorkflow'
import { createInlineJournal, loadInlineJournal, saveInlineJournal, packJournalValue, unpackJournalValue, questionKey,
  inlineJournalStorageKey, type InlineJournal, type InlineJournalIdentity, type InlineJournalOperation, type InlinePersistenceStatus, type JournalStorage, type LoadedInlineJournal } from './inlineWorkflowJournal'
import { loadInlineJournalWithRecovery, saveInlineJournalWithRecovery, retainInlineJournalInMemory,
  inlineJournalPersistenceStatus, type InlineJournalRecoveryResult } from './inlineWorkflowRecovery'

const volatileReceipts = new WeakMap<JournalStorage, Map<string, Map<string, { inputKey: string; result: unknown }>>>()
const rejectedResult = (value: unknown): value is { ok: false; status?: number } => !!value && typeof value === 'object' && 'ok' in value && value.ok === false
// Transport failures and unreadable success responses may already have changed
// the server. A validation rejection is a different outcome from an unknown save.
const uncertainResult = (value: unknown) => rejectedResult(value) && typeof value.status === 'number'
  && (value.status < 400 || value.status === 408 || value.status >= 500)

/** Browser draft recovery replays answers and confirmed receipts, never an uncertain write. */
export function createInlineResumeController(storage: Pick<Storage, 'getItem' | 'setItem'>, identity: InlineJournalIdentity) {
  const loaded = loadInlineJournal(storage, identity)
  return createResumeController(storage, identity, loaded)
}

type AsyncPersistence = { save: (journal: InlineJournal) => Promise<InlineJournalRecoveryResult>; historyReady: () => boolean;
  volatileResult: () => void }
function createResumeController(storage: JournalStorage, identity: InlineJournalIdentity, loaded: LoadedInlineJournal, persistence?: AsyncPersistence) {
  if (!loaded.ok) throw new Error(loaded.error)
  const journal = loaded.journal || createInlineJournal(identity)
  let index = 0, blocked = '', manualAnswer = false
  const operations = new Map<string, number>(), answers: Array<{ question: InlineQuestion; value: unknown }> = []
  const files = new Map<string, File>()
  let scopedReceipts = volatileReceipts.get(storage)
  if (!scopedReceipts) { scopedReceipts = new Map(); volatileReceipts.set(storage, scopedReceipts) }
  const receiptKey = inlineJournalStorageKey(identity)
  let runtimeReceipts = scopedReceipts.get(receiptKey)
  if (!runtimeReceipts) { runtimeReceipts = new Map(); scopedReceipts.set(receiptKey, runtimeReceipts) }
  const runtimeReceiptMap = runtimeReceipts
  let lastSave: Promise<InlineJournalRecoveryResult> = Promise.resolve({ ok: true, persistence: 'browser' })
  const commit = () => {
    if (persistence) { lastSave = persistence.save(journal); return lastSave }
    const saved = saveInlineJournal(storage, journal); if (!saved.ok) throw new Error(saved.error)
    return lastSave
  }
  const fail = (message: string): never => { blocked = message; throw new Error(message) }
  const guard = () => { if (blocked) throw new Error(blocked) }
  const signature = (title: string, value: unknown) => questionKey({ kind: 'review', title, rows: [{ label: 'Answers', value }] })
  const removeAnswersFrom = (ordinal: number) => {
    journal.entries = journal.entries.filter(row => row.kind !== 'answer' || Number(row.key.split(':')[1]) < ordinal)
    if (journal.drafts) journal.drafts = Object.fromEntries(Object.entries(journal.drafts).filter(([key]) => Number(key.split(':')[1]) < ordinal))
  }
  const rememberFiles = (value: unknown) => {
    if (typeof File !== 'undefined' && value instanceof File) files.set(JSON.stringify(packJournalValue(value).value), value)
    else if (Array.isArray(value)) value.forEach(rememberFiles)
  }
  const hydrate = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(hydrate)
    if (value && typeof value === 'object' && 'needsReattach' in value) {
      const row = value as Record<string, unknown>
      const key = JSON.stringify({ $journal: 'file', name: row.name, size: row.size, type: row.type, lastModified: row.lastModified, blob: row.blob })
      const file = files.get(key)
      if (!file) throw new Error('Reattach the original file to continue with this saved result. A confirmed upload will not be repeated.')
      return file
    }
    if (value && typeof value === 'object' && !(value instanceof Date)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, hydrate(item)]))
    return value
  }
  return {
    prepare(question: InlineQuestion) {
      guard()
      const ordinal = index++, key = `answer:${ordinal}:${questionKey(question)}`
      const saved = journal.entries.find(row => row.kind === 'answer' && row.key === key)
      if (saved?.kind === 'answer') {
        const restored = unpackJournalValue(saved.value)
        if (!restored.needsReattach && !inlineQuestionProblem(question, restored.value)) {
          answers.push({ question, value: restored.value }); return { key, ordinal, replay: true, value: restored.value, question }
        }
        if (restored.needsReattach) question = { ...question, description: `${question.description || ''} Reattach the original file to continue; your saved answers and parsed review are retained.`.trim() }
      }
      let draft: unknown
      const savedDraft = journal.drafts?.[key] ?? (journal.pendingQuestion?.key === key ? journal.pendingQuestion.value : undefined)
      if (savedDraft !== undefined) {
        const restored = unpackJournalValue(savedDraft)
        if (!restored.needsReattach) draft = restored.value
      }
      journal.status = 'active'; journal.pendingQuestion = { key, title: question.title, kind: question.kind }
      if (draft !== undefined) journal.pendingQuestion.value = packJournalValue(draft).value
      commit()
      return { key, ordinal, replay: false, value: draft, question }
    },
    answer(key: string, ordinal: number, question: InlineQuestion, value: unknown) {
      guard()
      manualAnswer = true
      const packed = packJournalValue(value), existing = journal.entries.find(row => row.kind === 'answer' && row.key === key)
      if (existing?.kind !== 'answer' || JSON.stringify(existing.value) !== JSON.stringify(packed.value)) removeAnswersFrom(ordinal)
      journal.entries = journal.entries.filter(row => row.key !== key)
      journal.entries.push({ kind: 'answer', key, title: question.title, questionKind: question.kind, value: packed.value })
      if (journal.drafts) delete journal.drafts[key]
      answers.push({ question, value }); rememberFiles(value); journal.pendingQuestion = undefined; commit()
    },
    draft(key: string, question: InlineQuestion, value: unknown) {
      if (journal.pendingQuestion?.key !== key || blocked) return
      const packed = packJournalValue(value).value
      journal.drafts = { ...journal.drafts, [key]: packed }
      journal.pendingQuestion = { key, title: question.title, kind: question.kind, value: packed }; commit()
    },
    needsConfirmation(label: string, options?: { readOnly?: boolean }) {
      if (!loaded.journal || manualAnswer || options?.readOnly) return false
      const key = `operation:${signature(label, label)}:${operations.get(label) || 0}`
      const saved = journal.entries.find(row => row.kind === 'operation' && row.key === key)
      if (saved?.kind === 'operation' && saved.status === 'confirmed' && saved.result !== undefined) {
        const result = unpackJournalValue<unknown>(saved.result).value
        if (result && typeof result === 'object' && 'notStarted' in result && result.notStarted === true) return true
        if (rejectedResult(result) && !uncertainResult(result)) return true
      }
      return !saved
    },
    confirmContinuation() { manualAnswer = true },
    async operation<T>(label: string, run: () => Promise<T>, options?: { readOnly?: boolean; cacheRead?: boolean }): Promise<T> {
      guard()
      const ordinal = operations.get(label) || 0; operations.set(label, ordinal + 1)
      const key = `operation:${signature(label, label)}:${ordinal}`, inputKey = signature(label, answers.map(row => [questionKey(row.question), packJournalValue(row.value).value]))
      let saved = journal.entries.find(row => row.kind === 'operation' && row.key === key) as InlineJournalOperation | undefined
      if (saved && saved.status !== 'confirmed') return fail(`The earlier “${label}” request is not confirmed. Review its saved record before starting a new action; it will not be sent again automatically.`)
      const previous = saved?.result === undefined ? undefined : unpackJournalValue<unknown>(saved.result).value
      const rejected = rejectedResult(previous)
      if (saved && !options?.readOnly && uncertainResult(previous)) return fail(`The earlier “${label}” request could not be confirmed. Check the saved server record before retrying; it will not be sent again automatically.`)
      const refreshRead = options?.readOnly && !options.cacheRead && loaded.journal && !/pars|extract.*document|reading.*document/i.test(label)
      if (saved?.volatileResult && saved.inputKey === inputKey) {
        const runtime = runtimeReceiptMap.get(key)
        if (runtime?.inputKey === inputKey && !refreshRead) return runtime.result as T
        if (!options?.readOnly || saved.readOnly !== true)
          return fail(`The earlier “${label}” action completed, but its full result is not available after reload. Check the saved server record; this action will not be sent again automatically.`)
      }
      if (saved?.status === 'confirmed' && !saved.volatileResult && saved.inputKey === inputKey && !rejected && !refreshRead) {
        const restored = unpackJournalValue<T>(saved.result!)
        return (restored.needsReattach ? hydrate(restored.value) : restored.value) as T
      }
      if (saved && !options?.readOnly && !(rejected && manualAnswer)) return fail(rejected
        ? `The earlier “${label}” request was rejected. Confirm the reviewed action again before retrying.`
        : `This conversation already completed “${label}” with different reviewed answers. Review that saved record before starting an update.`)
      if (!options?.readOnly) {
        saved = { kind: 'operation', key, inputKey, label, status: 'running' }
        journal.entries = journal.entries.filter(row => row.key !== key); journal.entries.push(saved); commit()
        if (persistence && (!persistence.historyReady() || !(await lastSave).ok)) {
          // The native request has not started. Retain a rejected receipt, rather than
          // pretending this was an unknown server outcome or silently trying again.
          journal.entries = journal.entries.filter(row => row.key !== key)
          journal.entries.push({ kind: 'operation', key, inputKey, label, status: 'confirmed',
            result: packJournalValue({ ok: false, notStarted: true, error: 'Recovery must be saved before this action can start.' }).value })
          commit()
          throw new Error('This action was not sent. Retry saving recovery, then confirm the reviewed action again.')
        }
      }
      try {
        const result = await run()
        let entry: InlineJournalOperation
        try { entry = { kind: 'operation', key, inputKey, label, status: 'confirmed', result: packJournalValue(result).value } }
        catch (problem) {
          if (!persistence) throw problem
          runtimeReceiptMap.set(key, { inputKey, result })
          entry = { kind: 'operation', key, inputKey, label, status: 'confirmed', result: packJournalValue(undefined).value,
            volatileResult: true, readOnly: options?.readOnly === true }
        }
        if (!options?.readOnly && uncertainResult(result)) {
          entry.status = 'uncertain'
          blocked = `The “${label}” request could not be confirmed. Check the saved server record before retrying.`
        }
        journal.entries = journal.entries.filter(row => row.key !== key); journal.entries.push(entry); commit()
        if (persistence) await lastSave
        if (entry.volatileResult) persistence?.volatileResult()
        return result
      } catch (problem) {
        if (!options?.readOnly && saved) { saved.status = 'uncertain'; try { commit() } finally { blocked = `The “${label}” request could not be confirmed. Check the saved record before retrying.` } }
        throw problem
      }
    },
    complete() { journal.status = 'completed'; journal.pendingQuestion = undefined; commit() },
    retainForRetry() {
      const failedIndex = journal.entries.map(row => row.kind === 'operation' && row.status === 'confirmed' && row.result !== undefined && (() => { const value = unpackJournalValue<unknown>(row.result).value; return !!value && typeof value === 'object' && 'ok' in value && value.ok === false })()).lastIndexOf(true)
      const review = journal.entries.slice(0, failedIndex < 0 ? undefined : failedIndex).filter(row => row.kind === 'answer' && row.questionKind === 'review').at(-1)
      if (review) removeAnswersFrom(Number(review.key.split(':')[1]))
      journal.status = 'paused'; commit()
    },
    pause() { if (journal.status !== 'completed') { journal.status = 'paused'; commit() } },
    flushPersistence: () => lastSave,
    journalSnapshot: () => journal,
  }
}

/** Durable fallback for the browser UI. The legacy synchronous factory remains available to existing callers. */
export async function createInlineResumeControllerAsync(storage: JournalStorage, identity: InlineJournalIdentity,
    options?: { onPersistenceChange?: (state: InlinePersistenceStatus) => void }) {
  const loaded = await loadInlineJournalWithRecovery(storage, identity)
  if (!loaded.ok) throw new Error(loaded.error)
  let historyReady = !loaded.historyUnavailable
  let hasVolatileResult = loaded.journal?.entries.some(entry => entry.kind === 'operation' && entry.volatileResult) || false
  const volatileMessage = 'A large result is available only in this open tab. After reload, reattach/refetch read-only source data; completed server actions will not be repeated.'
  let currentStatus: InlinePersistenceStatus = { persistence: loaded.persistence, ...(loaded.error ? { error: loaded.error } : {}) }
  const initialEntries = JSON.stringify(loaded.journal?.entries || [])
  const report = (state: InlinePersistenceStatus) => {
    currentStatus = hasVolatileResult && state.persistence !== 'memory' ? { persistence: 'memory', error: volatileMessage }
      : { persistence: state.persistence, ...(state.error ? { error: state.error } : {}) }
    try { options?.onPersistenceChange?.(currentStatus) } catch { /* UI notices must never affect a native request or its receipt. */ }
  }
  const save = async (journal: InlineJournal) => {
    const result = historyReady ? await saveInlineJournalWithRecovery(storage, journal)
      : retainInlineJournalInMemory(storage, journal, 'Recovery history is unavailable. Current work remains in this page; retry recovery before saving server changes.')
    report(inlineJournalPersistenceStatus(storage, identity)); return result
  }
  const controller = createResumeController(storage, identity, loaded, { save, historyReady: () => historyReady,
    volatileResult: () => { hasVolatileResult = true; report({ persistence: 'memory', error: volatileMessage }) } })
  report(currentStatus)
  const flush = async () => { const result = await controller.flushPersistence(); report(inlineJournalPersistenceStatus(storage, identity)); return result }
  return {
    async prepare(question: InlineQuestion) { const result = controller.prepare(question); await flush(); return result },
    async answer(...args: Parameters<typeof controller.answer>) { controller.answer(...args); await flush() },
    async draft(...args: Parameters<typeof controller.draft>) { controller.draft(...args); await flush() },
    needsConfirmation: controller.needsConfirmation,
    confirmContinuation: controller.confirmContinuation,
    operation: controller.operation,
    async complete() { controller.complete(); await flush() },
    async retainForRetry() { controller.retainForRetry(); await flush() },
    async pause() { controller.pause(); await flush() },
    persistenceStatus: () => currentStatus,
    async retryPersistence(): Promise<InlinePersistenceStatus> {
      if (!historyReady) {
        const recovered = await loadInlineJournalWithRecovery(storage, identity, true)
        if (!recovered.ok || recovered.historyUnavailable) {
          report({ persistence: 'memory', error: recovered.error || 'Recovery is still unavailable. Keep this page open and retry.' }); return currentStatus
        }
        if (recovered.journal && JSON.stringify(recovered.journal.entries) !== initialEntries) {
          report({ persistence: 'memory', error: 'A different saved checkpoint was recovered. Reopen this task before saving server changes; the current page has not overwritten it.' }); return currentStatus
        }
        historyReady = true
      }
      const result = await saveInlineJournalWithRecovery(storage, controller.journalSnapshot(), true)
      report(result); return currentStatus
    },
  }
}
