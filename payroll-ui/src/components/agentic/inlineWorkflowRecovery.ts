import { inlineJournalStorageKey, inlineJournalSnapshot, restoreInlineJournalSnapshot,
  type InlineJournal, type InlineJournalIdentity, type InlinePersistenceStatus, type JournalStorage, type LoadedInlineJournal } from './inlineWorkflowJournal'

const DATABASE = 'frevo.inline-workflow-recovery.v1', JOURNALS = 'journals', MANIFESTS = 'manifests'
const LOCAL_BUDGET = 256_000, MAX_RECOVERY_LENGTH = 16_000_000, MANIFEST_LIMIT = 1_000_000
const MANIFEST_PREFIX = 'frevo.agentic.manifest.v1:'
type RecoveryRecord = { key: string; value: string; updatedAt: string }
type RecoveryRead = { ok: boolean; value?: string; updatedAt?: string; error?: string }
export type InlineJournalRecoveryResult = InlinePersistenceStatus & { ok: boolean; invalid?: boolean }
export type InlineJournalRecoveryLoad = LoadedInlineJournal & InlinePersistenceStatus & { historyUnavailable?: boolean }
type MemoryRecord = { raw: string; updatedAt: string; status: InlineJournalRecoveryResult; historyUnavailable?: boolean }
type PendingSave = { raw: string; updatedAt: string; sequence: number }
type SaveQueue = { running: boolean; sequence: number; pending?: PendingSave;
  waiters: Array<{ sequence: number; resolve: (value: InlineJournalRecoveryResult) => void }> }
const memory = new WeakMap<JournalStorage, Map<string, MemoryRecord>>()
const queues = new WeakMap<JournalStorage, Map<string, SaveQueue>>()
let databasePromise: Promise<IDBDatabase> | undefined, lastDatabaseFailure = 0

const message = (problem: unknown) => problem instanceof Error && (problem.name === 'QuotaExceededError' || /quota|storage.*full/i.test(problem.message))
  ? 'Browser storage is full.' : problem instanceof Error && problem.name === 'SecurityError' ? 'Browser storage access is blocked.'
  : problem instanceof Error ? problem.message.slice(0, 200) : 'Browser recovery storage is unavailable.'
function scopedMap<T>(map: WeakMap<JournalStorage, Map<string, T>>, storage: JournalStorage) {
  let values = map.get(storage); if (!values) { values = new Map(); map.set(storage, values) }; return values
}
function openDatabase(force = false): Promise<IDBDatabase> {
  if (force) lastDatabaseFailure = 0
  if (databasePromise) return databasePromise
  if (!force && Date.now() - lastDatabaseFailure < 10_000) return Promise.reject(new Error('Browser recovery storage is temporarily unavailable.'))
  databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
    let request: IDBOpenDBRequest, finished = false
    const fail = (error: Error) => { if (!finished) { finished = true; clearTimeout(timer); lastDatabaseFailure = Date.now(); reject(error) } }
    const timer = setTimeout(() => fail(new Error('Browser recovery storage did not open.')), 2500)
    try {
      if (typeof indexedDB === 'undefined') { fail(new Error('Browser recovery storage is unavailable.')); return }
      request = indexedDB.open(DATABASE, 1)
      request.onupgradeneeded = () => {
        for (const store of [JOURNALS, MANIFESTS]) if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store, { keyPath: 'key' })
      }
      request.onblocked = () => fail(new Error('Browser recovery storage is blocked by another open page.'))
      request.onerror = () => fail(new Error('Browser recovery storage could not open.'))
      request.onsuccess = () => {
        if (finished) { request.result.close(); return }
        finished = true; clearTimeout(timer)
        request.result.onversionchange = () => { request.result.close(); databasePromise = undefined }
        resolve(request.result)
      }
    } catch (problem) { fail(new Error(message(problem))) }
  }).catch(problem => { databasePromise = undefined; throw problem })
  return databasePromise
}

async function readRecord(store: string, key: string, force = false): Promise<RecoveryRead> {
  try {
    const db = await openDatabase(force)
    return await new Promise<RecoveryRead>(resolve => {
      let finished = false
      const done = (value: RecoveryRead) => { if (!finished) { finished = true; clearTimeout(timer); resolve(value) } }
      const timer = setTimeout(() => done({ ok: false, error: 'Browser recovery read timed out.' }), 3000)
      try {
        const transaction = db.transaction(store, 'readonly'), request = transaction.objectStore(store).get(key)
        let record: RecoveryRecord | undefined
        request.onsuccess = () => { record = request.result as RecoveryRecord | undefined }
        transaction.oncomplete = () => done(record === undefined ? { ok: true } : record?.key === key && typeof record.value === 'string'
          && typeof record.updatedAt === 'string' && Number.isFinite(Date.parse(record.updatedAt))
          ? { ok: true, value: record.value, updatedAt: record.updatedAt } : { ok: false, error: 'The retained recovery record is invalid and has been kept for review.' })
        transaction.onerror = transaction.onabort = () => done({ ok: false, error: 'Browser recovery storage could not be read.' })
      } catch (problem) { done({ ok: false, error: message(problem) }) }
    })
  } catch (problem) { return { ok: false, error: message(problem) } }
}

async function writeRecord(store: string, record: RecoveryRecord, force = false): Promise<RecoveryRead> {
  try {
    const db = await openDatabase(force)
    return await new Promise<RecoveryRead>(resolve => {
      let finished = false
      const done = (value: RecoveryRead) => { if (!finished) { finished = true; clearTimeout(timer); resolve(value) } }
      const timer = setTimeout(() => {
        try { transaction?.abort() } catch { /* A committed transaction cannot be aborted. */ }
        done({ ok: false, error: 'Browser recovery save timed out.' })
      }, 3000)
      let transaction: IDBTransaction | undefined
      try {
        transaction = db.transaction(store, 'readwrite'); transaction.objectStore(store).put(record)
        transaction.oncomplete = () => done({ ok: true, updatedAt: record.updatedAt })
        transaction.onerror = transaction.onabort = () => done({ ok: false, error: 'Browser recovery storage could not retain this update.' })
      } catch (problem) { done({ ok: false, error: message(problem) }) }
    })
  } catch (problem) { return { ok: false, error: message(problem) } }
}

/** Only narrowly scoped agentic task/chat locators may use this fallback; never authentication/preferences in general. */
export async function readInlineRecoveryValue(key: string): Promise<RecoveryRead> {
  if (!key.startsWith(MANIFEST_PREFIX) || key.length > 150_000) return { ok: false, error: 'A scoped agentic recovery key is required.' }
  const result = await readRecord(MANIFESTS, key)
  return result.value && result.value.length > MANIFEST_LIMIT ? { ok: false, error: 'The retained task locator exceeds the supported limit and has been kept.' } : result
}
export async function writeInlineRecoveryValue(key: string, value: string): Promise<RecoveryRead> {
  if (!key.startsWith(MANIFEST_PREFIX) || key.length > 150_000 || typeof value !== 'string' || value.length > MANIFEST_LIMIT)
    return { ok: false, error: 'The scoped task locator is too large to retain safely.' }
  return writeRecord(MANIFESTS, { key, value, updatedAt: new Date().toISOString() })
}

export async function loadInlineJournalWithRecovery(storage: JournalStorage, identity: InlineJournalIdentity, reconcile = false): Promise<InlineJournalRecoveryLoad> {
  const key = inlineJournalStorageKey(identity), cached = scopedMap(memory, storage).get(key)
  if (cached?.status.persistence === 'memory' && !reconcile) {
    const loaded = restoreInlineJournalSnapshot(cached.raw, identity, Math.max(MAX_RECOVERY_LENGTH, cached.raw.length))
    return { ...loaded, ...cached.status, ok: loaded.ok, ...(cached.historyUnavailable ? { historyUnavailable: true } : {}) }
  }
  let local: LoadedInlineJournal = { ok: true }, localRead = true
  try { const raw = storage.getItem(key); if (raw !== null) local = restoreInlineJournalSnapshot(raw, identity, MAX_RECOVERY_LENGTH) }
  catch { localRead = false }
  const recovery = await readRecord(JOURNALS, key, reconcile)
  const restored = recovery.ok && recovery.value !== undefined ? restoreInlineJournalSnapshot(recovery.value, identity, MAX_RECOVERY_LENGTH) : undefined
  // Corruption/identity mismatch is never treated as an empty task, even when another store is available.
  if (!local.ok) return { ...local, persistence: 'memory' }
  if (restored && !restored.ok) return { ...restored, persistence: 'memory' }
  if (!recovery.ok && recovery.error?.includes('invalid')) return { ok: false, persistence: 'memory', error: recovery.error }
  const candidates: Array<{ journal: InlineJournal; persistence: InlinePersistenceStatus['persistence']; historyUnavailable?: boolean }> = []
  if (local.journal) candidates.push({ journal: local.journal, persistence: 'browser' })
  if (restored?.journal) candidates.push({ journal: restored.journal, persistence: 'recovery' })
  // Another live controller may have advanced while IndexedDB was opening/reading.
  const currentCached = scopedMap(memory, storage).get(key)
  if (currentCached && !reconcile) {
    const loaded = restoreInlineJournalSnapshot(currentCached.raw, identity, Math.max(MAX_RECOVERY_LENGTH, currentCached.raw.length))
    if (loaded.journal) candidates.push({ journal: loaded.journal, persistence: currentCached.status.persistence,
      historyUnavailable: currentCached.historyUnavailable })
  }
  candidates.sort((left, right) => Date.parse(right.journal.updatedAt) - Date.parse(left.journal.updatedAt))
  const latest = candidates[0]
  return { ok: true, ...(latest ? { journal: latest.journal } : {}), persistence: latest?.persistence || (localRead ? 'browser' : 'memory'),
    ...(!localRead || !recovery.ok || latest?.historyUnavailable ? { historyUnavailable: true, persistence: 'memory',
      error: 'Recovery history could not be fully checked. Current work can continue here; retry recovery before saving a server change.' } : {}) }
}

export function retainInlineJournalInMemory(storage: JournalStorage, journal: InlineJournal, error: string): InlineJournalRecoveryResult {
  try {
    const key = inlineJournalStorageKey(journal), cached = scopedMap(memory, storage), previous = cached.get(key)
    const updatedAt = new Date(Math.max(Date.now(), Date.parse(journal.updatedAt) + 1, previous ? Date.parse(previous.updatedAt) + 1 : 0)).toISOString()
    const raw = inlineJournalSnapshot(journal, updatedAt), status: InlineJournalRecoveryResult = { ok: false, persistence: 'memory', error }
    cached.set(key, { raw, updatedAt, status, historyUnavailable: true }); return status
  } catch (problem) { return { ok: false, persistence: 'memory', invalid: true, error: message(problem) } }
}

export function inlineJournalPersistenceStatus(storage: JournalStorage, identity: InlineJournalIdentity): InlinePersistenceStatus {
  return scopedMap(memory, storage).get(inlineJournalStorageKey(identity))?.status || { persistence: 'browser' }
}

export function saveInlineJournalWithRecovery(storage: JournalStorage, journal: InlineJournal, force = false): Promise<InlineJournalRecoveryResult> {
  let key: string, raw: string, updatedAt: string
  const cached = scopedMap(memory, storage)
  try {
    key = inlineJournalStorageKey(journal)
    const previous = cached.get(key)
    updatedAt = new Date(Math.max(Date.now(), Date.parse(journal.updatedAt) + 1, previous ? Date.parse(previous.updatedAt) + 1 : 0)).toISOString()
    raw = inlineJournalSnapshot(journal, updatedAt)
  } catch (problem) { return Promise.resolve({ ok: false, persistence: 'memory', invalid: true, error: message(problem) }) }
  cached.set(key, { raw, updatedAt, status: { ok: false, persistence: 'memory', error: 'This update has not finished saving yet.' } })
  let queue = scopedMap(queues, storage).get(key)
  if (!queue) { queue = { running: false, sequence: 0, waiters: [] }; scopedMap(queues, storage).set(key, queue) }
  const sequence = ++queue.sequence; queue.pending = { raw, updatedAt, sequence }
  const promise = new Promise<InlineJournalRecoveryResult>(resolve => queue!.waiters.push({ sequence, resolve }))
  if (!queue.running) {
    queue.running = true
    void (async () => {
      try {
        while (queue!.pending) {
          const pending = queue!.pending; queue!.pending = undefined
          let result: InlineJournalRecoveryResult | undefined, localError = ''
          if (pending.raw.length <= LOCAL_BUDGET) {
            try { storage.setItem(key, pending.raw); result = { ok: true, persistence: 'browser' } }
            catch (problem) { localError = message(problem) }
          }
          if (!result && pending.raw.length <= MAX_RECOVERY_LENGTH) {
            const stored = await writeRecord(JOURNALS, { key, value: pending.raw, updatedAt: pending.updatedAt }, force)
            result = stored.ok ? { ok: true, persistence: 'recovery' } : undefined
            if (!stored.ok) localError ||= stored.error || ''
          }
          result ||= { ok: false, persistence: 'memory', error: 'Current answers and receipts remain in this open page, but reload recovery could not be saved. Retry saving before closing. '
            + (localError || (pending.raw.length > MAX_RECOVERY_LENGTH ? 'This task exceeds the supported recovery size.' : 'Browser storage is unavailable.')) }
          if (cached.get(key)?.updatedAt === pending.updatedAt) cached.set(key, { raw: pending.raw, updatedAt: pending.updatedAt, status: result })
          const finished = queue!.waiters.filter(waiter => waiter.sequence <= pending.sequence)
          queue!.waiters = queue!.waiters.filter(waiter => waiter.sequence > pending.sequence)
          finished.forEach(waiter => waiter.resolve(result!))
        }
      } finally { queue!.running = false }
    })()
  }
  return promise
}
