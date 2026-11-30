import { inlineQuestionProblem, type InlineQuestion } from './inlineWorkflow'
import { createInlineJournal, loadInlineJournal, saveInlineJournal, packJournalValue, unpackJournalValue, questionKey, type InlineJournalIdentity, type InlineJournalOperation } from './inlineWorkflowJournal'

/** Browser draft recovery replays answers and confirmed receipts, never an uncertain write. */
export function createInlineResumeController(storage: Pick<Storage, 'getItem' | 'setItem'>, identity: InlineJournalIdentity) {
  const loaded = loadInlineJournal(storage, identity)
  if (!loaded.ok) throw new Error(loaded.error)
  const journal = loaded.journal || createInlineJournal(identity)
  let index = 0, blocked = '', manualAnswer = false
  const operations = new Map<string, number>(), answers: Array<{ question: InlineQuestion; value: unknown }> = []
  const files = new Map<string, File>()
  const commit = () => { const saved = saveInlineJournal(storage, journal); if (!saved.ok) throw new Error(saved.error) }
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
      return !journal.entries.some(row => row.kind === 'operation' && row.key === key)
    },
    confirmContinuation() { manualAnswer = true },
    async operation<T>(label: string, run: () => Promise<T>, options?: { readOnly?: boolean }): Promise<T> {
      guard()
      const ordinal = operations.get(label) || 0; operations.set(label, ordinal + 1)
      const key = `operation:${signature(label, label)}:${ordinal}`, inputKey = signature(label, answers.map(row => [questionKey(row.question), packJournalValue(row.value).value]))
      let saved = journal.entries.find(row => row.kind === 'operation' && row.key === key) as InlineJournalOperation | undefined
      if (saved && saved.status !== 'confirmed') return fail(`The earlier “${label}” request is not confirmed. Review its saved record before starting a new action; it will not be sent again automatically.`)
      if (saved?.status === 'confirmed' && saved.inputKey === inputKey) {
        const restored = unpackJournalValue<T>(saved.result!)
        return (restored.needsReattach ? hydrate(restored.value) : restored.value) as T
      }
      if (saved && !options?.readOnly) return fail(`This conversation already completed “${label}” with different reviewed answers. Review that saved record before starting an update.`)
      if (!options?.readOnly) {
        saved = { kind: 'operation', key, inputKey, label, status: 'running' }
        journal.entries = journal.entries.filter(row => row.key !== key); journal.entries.push(saved); commit()
      }
      try {
        const result = await run()
        const entry: InlineJournalOperation = { kind: 'operation', key, inputKey, label, status: 'confirmed', result: packJournalValue(result).value }
        journal.entries = journal.entries.filter(row => row.key !== key); journal.entries.push(entry); commit(); return result
      } catch (problem) {
        if (!options?.readOnly && saved) { saved.status = 'uncertain'; try { commit() } finally { blocked = `The “${label}” request could not be confirmed. Check the saved record before retrying.` } }
        throw problem
      }
    },
    complete() { journal.status = 'completed'; journal.pendingQuestion = undefined; commit() },
    pause() { if (journal.status !== 'completed') { journal.status = 'paused'; commit() } },
  }
}
