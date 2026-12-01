import type { InlineQuestion } from './inlineWorkflow'

export type InlineJournalIdentity = {
  /** Authenticated user/organization scope, never an access token. */
  scope: string; userKey?: string; clientId: number; conversationId: string; task: string; sessionId: string
}
export type JournalFileMetadata = { name: string; size: number; type: string; lastModified: number; blob: boolean }
export type PackedJournalValue = null | boolean | number | string | PackedJournalValue[]
  | { $journal: 'undefined' }
  | { $journal: 'date'; value: string }
  | ({ $journal: 'file' } & JournalFileMetadata)
  | { $journal: 'object'; value: Record<string, PackedJournalValue> }
export type InlineJournalAnswer = {
  kind: 'answer'; key: string; title: string; questionKind: InlineQuestion['kind']; value: PackedJournalValue; status?: 'confirmed'
}
export type InlineJournalOperation = {
  kind: 'operation'; key: string; label: string; inputKey?: string
  status: 'running' | 'uncertain' | 'confirmed'; result?: PackedJournalValue
  /** A native result exists only in this tab; never substitute a truncated result after reload. */
  volatileResult?: boolean; readOnly?: boolean
}
export type InlineJournal = InlineJournalIdentity & {
  version: 1; status: 'active' | 'paused' | 'completed'; updatedAt: string
  entries: Array<InlineJournalAnswer | InlineJournalOperation>
  drafts?: Record<string, PackedJournalValue>
  pendingQuestion?: { key: string; title: string; kind: InlineQuestion['kind']; value?: PackedJournalValue }
}
export type JournalStorage = Pick<Storage, 'getItem' | 'setItem'>
export type InlinePersistenceStatus = { persistence: 'browser' | 'recovery' | 'memory'; error?: string }
export type SavedInlineJournal = { ok: boolean; error?: string }
export type LoadedInlineJournal = SavedInlineJournal & { journal?: InlineJournal }
type Saved = SavedInlineJournal
type Loaded = LoadedInlineJournal
const kinds = new Set(['text', 'number', 'choice', 'multi', 'file', 'date', 'datetime', 'month', 'time', 'formula', 'review'])
const MAX_LENGTH = 4_000_000, MAX_ENTRIES = 10_000, MAX_DEPTH = 40, MAX_NODES = 100_000
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const own = (value: object, name: string) => Object.prototype.hasOwnProperty.call(value, name)
const plain = (value: object) => Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null
const text = (value: unknown, maximum = 2000): value is string => typeof value === 'string' && value.length > 0 && value.length <= maximum
function validIdentity(value: unknown): value is InlineJournalIdentity {
  return object(value) && text(value.scope, 64000) && (value.userKey === undefined || text(value.userKey))
    && Number.isSafeInteger(value.clientId) && Number(value.clientId) > 0
    && text(value.conversationId) && text(value.task, 200) && text(value.sessionId, 64000)
}
function identityTuple(identity: InlineJournalIdentity) {
  if (!validIdentity(identity)) throw new Error('A user scope, client, conversation, task and session are required to save this guided task.')
  return [identity.scope, identity.userKey || '', identity.clientId, identity.conversationId, identity.task, identity.sessionId]
}
export const inlineJournalStorageKey = (identity: InlineJournalIdentity) => `frevo.recruitment.inline-journal.v1:${JSON.stringify(identityTuple(identity))}`
export function createInlineJournal(identity: InlineJournalIdentity): InlineJournal {
  identityTuple(identity)
  return { scope: identity.scope, ...(identity.userKey ? { userKey: identity.userKey } : {}), clientId: identity.clientId,
    conversationId: identity.conversationId, task: identity.task, sessionId: identity.sessionId,
    version: 1, status: 'active', updatedAt: new Date().toISOString(), entries: [] }
}

/** File bytes are never silently discarded or represented as a usable File after reload. */
export function packJournalValue(input: unknown): { value: PackedJournalValue; needsReattach: boolean } {
  const seen = new WeakSet<object>(); let needsReattach = false, nodes = 0
  const visit = (value: unknown, depth: number): PackedJournalValue => {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) throw new Error('This saved answer is too complex to retain safely.')
    if (value === null || typeof value === 'boolean') return value
    if (typeof value === 'string') { if (value.length > MAX_LENGTH) throw new Error('This saved answer is too large.'); return value }
    if (typeof value === 'number') { if (!Number.isFinite(value)) throw new Error('Only finite numeric answers can be saved.'); return value }
    if (value === undefined) return { $journal: 'undefined' }
    if (typeof value !== 'object') throw new Error('This answer contains an unsupported value and cannot be retained.')
    if (typeof Blob !== 'undefined' && value instanceof Blob) {
      needsReattach = true
      const file = typeof File !== 'undefined' && value instanceof File ? value : null
      return { $journal: 'file', name: file?.name || 'Attachment', size: value.size, type: value.type, lastModified: file?.lastModified || 0, blob: !file }
    }
    if (value instanceof Date) { if (!Number.isFinite(value.getTime())) throw new Error('An invalid date cannot be saved.'); return { $journal: 'date', value: value.toISOString() } }
    if (seen.has(value)) throw new Error('A circular answer cannot be retained.')
    seen.add(value)
    try {
      if (Array.isArray(value)) return value.map(item => visit(item, depth + 1))
      if (!plain(value)) throw new Error('This answer contains an unsupported object and cannot be retained.')
      return { $journal: 'object', value: Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item, depth + 1)])) }
    } finally { seen.delete(value) }
  }
  return { value: visit(input, 0), needsReattach }
}

/** Metadata placeholders deliberately remain plain records; callers must ask to reattach. */
export function unpackJournalValue<T = unknown>(input: PackedJournalValue): { value: T; needsReattach: boolean } {
  let nodes = 0, needsReattach = false
  const visit = (value: unknown, depth: number): unknown => {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) throw new Error('This saved answer is too complex to restore safely.')
    if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (Array.isArray(value)) return value.map(item => visit(item, depth + 1))
    if (!object(value) || !plain(value)) throw new Error('A saved answer has an invalid format.')
    switch (value.$journal) {
      case 'undefined': return undefined
      case 'date': if (typeof value.value !== 'string' || !Number.isFinite(Date.parse(value.value))) throw new Error('A saved date is invalid.'); return new Date(value.value)
      case 'file': {
        if (!text(value.name) || !Number.isSafeInteger(value.size) || Number(value.size) < 0 || typeof value.type !== 'string'
          || !Number.isSafeInteger(value.lastModified) || Number(value.lastModified) < 0 || typeof value.blob !== 'boolean') throw new Error('Saved file metadata is invalid. Reattach the original file.')
        needsReattach = true
        return { needsReattach: true, name: value.name, size: value.size, type: value.type, lastModified: value.lastModified, blob: value.blob }
      }
      case 'object': {
        if (!object(value.value) || !plain(value.value)) throw new Error('A saved record has an invalid format.')
        return Object.fromEntries(Object.entries(value.value).map(([key, item]) => [key, visit(item, depth + 1)]))
      }
      default: throw new Error('The saved answer format is not supported. Keep the existing record for review.')
    }
  }
  return { value: visit(input, 0) as T, needsReattach }
}

/** Stable across a refreshed record list; the current question still validates the replayed value. */
export function questionKey(question: InlineQuestion): string {
  const packed = packJournalValue([question.kind, question.title, question.required !== false, question.min, question.max, question.precision,
    question.maxLength, question.accept, question.multiple, question.maxBytes,
    ...(question.kind === 'formula' ? [question.formulaContext?.values.map(row => [row.token, row.componentId]), question.formulaContext?.includedComponentIds, question.formulaContext?.excludeComponentId, ...(question.formulaContext?.nonNegative ? ['non-negative amount'] : [])] : []),
    ...(question.kind === 'review' ? [question.rows || [], question.choices || [], ...(question.document ? [question.document] : []), ...(question.htmlPreview ? [question.htmlPreview] : [])] : [])]).value
  const input = JSON.stringify(packed, (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)) : value)
  let first = 0x811c9dc5, second = 0x9e3779b9
  for (let index = 0; index < input.length; index++) { first = Math.imul(first ^ input.charCodeAt(index), 0x01000193); second = Math.imul(second ^ input.charCodeAt(index), 0x85ebca6b) }
  return `q:${(first >>> 0).toString(16)}:${(second >>> 0).toString(16)}`
}

export function validateInlineJournal(input: unknown): asserts input is InlineJournal {
  const record = input as Record<string, unknown> | null
  if (!validIdentity(input) || !record || record.version !== 1) throw new Error('This guided-task journal version or identity is not supported. The saved record has been kept.')
  if (!['active', 'paused', 'completed'].includes(String(record.status)) || typeof record.updatedAt !== 'string' || !Number.isFinite(Date.parse(record.updatedAt))) throw new Error('The guided-task journal status is invalid.')
  if (!Array.isArray(record.entries) || record.entries.length > MAX_ENTRIES) throw new Error('The guided-task journal entries are invalid or exceed the supported limit.')
  const keys = new Set<string>()
  for (const entry of record.entries) {
    if (!object(entry) || !text(entry.key) || keys.has(entry.key)) throw new Error('The guided-task journal contains an invalid or duplicate event key.')
    keys.add(entry.key)
    if (entry.kind === 'answer') {
      if (!text(entry.title, 10000) || !kinds.has(String(entry.questionKind)) || entry.status !== undefined && entry.status !== 'confirmed' || !own(entry, 'value')) throw new Error('A saved guided-task answer is invalid.')
      unpackJournalValue(entry.value as PackedJournalValue)
    } else if (entry.kind === 'operation') {
      if (!text(entry.label, 10000) || !['running', 'uncertain', 'confirmed'].includes(String(entry.status)) || entry.inputKey !== undefined && !text(entry.inputKey, 10000)) throw new Error('A saved guided-task operation is invalid.')
      if (entry.volatileResult !== undefined && typeof entry.volatileResult !== 'boolean'
        || entry.readOnly !== undefined && typeof entry.readOnly !== 'boolean') throw new Error('A saved guided-task receipt marker is invalid.')
      // Confirmed void results use an explicit packed undefined marker, never an absent receipt.
      if (entry.status === 'confirmed' && !own(entry, 'result')) throw new Error('A confirmed operation is missing its saved result.')
      if (own(entry, 'result')) unpackJournalValue(entry.result as PackedJournalValue)
    } else throw new Error('An unsupported journal event was found. The existing record has been kept.')
  }
  if (record.drafts !== undefined) {
    if (!object(record.drafts) || !plain(record.drafts) || Object.keys(record.drafts).length > 1000) throw new Error('The retained question drafts are invalid or exceed the supported limit. Earlier saved drafts have been kept.')
    for (const [key, value] of Object.entries(record.drafts)) {
      if (!text(key)) throw new Error('A retained question draft has an invalid key.')
      unpackJournalValue(value as PackedJournalValue)
    }
  }
  if (record.pendingQuestion !== undefined) {
    const question = record.pendingQuestion
    if (!object(question) || !text(question.key) || !text(question.title, 10000) || !kinds.has(String(question.kind))) throw new Error('The pending guided-task question is invalid.')
    if (own(question, 'value')) unpackJournalValue(question.value as PackedJournalValue)
  }
}
export function loadInlineJournal(storage: JournalStorage, identity: InlineJournalIdentity): Loaded {
  try {
    const raw = storage.getItem(inlineJournalStorageKey(identity))
    if (raw === null) return { ok: true }
    if (raw.length > MAX_LENGTH) return { ok: false, error: 'This saved guided task is too large to restore safely. It has been kept for review.' }
    const value: unknown = JSON.parse(raw)
    validateInlineJournal(value)
    if (JSON.stringify(identityTuple(value)) !== JSON.stringify(identityTuple(identity))) return { ok: false, error: 'This saved task belongs to another user, client, conversation or task. It was not restored.' }
    // A refresh while a mutation was running is uncertain, never a fresh retry.
    return { ok: true, journal: { ...value, entries: value.entries.map(entry => entry.kind === 'operation' && entry.status === 'running' ? { ...entry, status: 'uncertain' } : entry) } }
  } catch (problem) { return { ok: false, error: problem instanceof Error ? problem.message : 'The saved guided task could not be read. It has not been removed.' } }
}
export function saveInlineJournal(storage: JournalStorage, journal: InlineJournal): Saved {
  try {
    validateInlineJournal(journal)
    const raw = JSON.stringify({ ...journal, updatedAt: new Date().toISOString() })
    if (raw.length > MAX_LENGTH) return { ok: false, error: 'This guided task exceeds browser storage capacity. The previous saved journal remains available; do not repeat an unconfirmed action.' }
    storage.setItem(inlineJournalStorageKey(journal), raw)
    return { ok: true }
  } catch (problem) {
    const detail = problem instanceof Error ? problem.message : 'Browser storage is unavailable.'
    return { ok: false, error: `The guided task could not be retained: ${detail} Earlier saved data was not deleted. Check any unconfirmed action before continuing.` }
  }
}

/** Lossless snapshot compaction: a pending edit already exists under its exact draft key. */
export function inlineJournalSnapshot(journal: InlineJournal, updatedAt = new Date().toISOString()): string {
  validateInlineJournal(journal)
  const snapshot = { ...journal, updatedAt } as InlineJournal & { pendingValueFromDraft?: true }
  const pending = snapshot.pendingQuestion
  if (pending && own(pending, 'value') && journal.drafts && own(journal.drafts, pending.key)
    && JSON.stringify(pending.value) === JSON.stringify(journal.drafts[pending.key])) {
    snapshot.pendingQuestion = { ...pending }; delete snapshot.pendingQuestion.value
    snapshot.pendingValueFromDraft = true
  }
  return JSON.stringify(snapshot)
}

export function restoreInlineJournalSnapshot(raw: string, identity: InlineJournalIdentity, maximum = MAX_LENGTH): LoadedInlineJournal {
  try {
    if (raw.length > maximum) return { ok: false, error: 'This saved guided task is too large to restore safely. It has been kept for review.' }
    const value: unknown = JSON.parse(raw)
    validateInlineJournal(value)
    if (JSON.stringify(identityTuple(value)) !== JSON.stringify(identityTuple(identity)))
      return { ok: false, error: 'This saved task belongs to another user, client, conversation or task. It was not restored.' }
    const snapshot = value as InlineJournal & { pendingValueFromDraft?: true }
    if (snapshot.pendingValueFromDraft) {
      if (!snapshot.pendingQuestion || !snapshot.drafts || !own(snapshot.drafts, snapshot.pendingQuestion.key))
        return { ok: false, error: 'A retained pending edit is incomplete. The existing journal has been kept for review.' }
      snapshot.pendingQuestion = { ...snapshot.pendingQuestion, value: snapshot.drafts[snapshot.pendingQuestion.key] }
      delete snapshot.pendingValueFromDraft
    }
    return { ok: true, journal: { ...snapshot, entries: snapshot.entries.map(entry => entry.kind === 'operation' && entry.status === 'running'
      ? { ...entry, status: 'uncertain' } : entry) } }
  } catch (problem) {
    return { ok: false, error: problem instanceof Error ? problem.message : 'The saved guided task could not be restored. It has been kept for review.' }
  }
}
