import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { readInlineRecoveryValue, writeInlineRecoveryValue } from '../components/agentic/inlineWorkflowRecovery'

type Manifest<T> = { version: 1; legacyKey: string; updatedAt: string; value: T }
type Entry<T> = { key: string; value: T; ready: boolean; status: string; restoreFailed: boolean; recoveryConflict?: boolean }
export type AgenticRecoveryStatus = { message: string; restoreFailed: boolean; conflict: boolean; hasCurrentEdits: boolean; retry: () => void }
type WriteResult = { ok: boolean; error?: string }
type PendingWrite = { raw: string; resolve: Array<(result: WriteResult) => void> }
type WriteQueue = { running: boolean; pending?: PendingWrite }
const prefix = 'frevo.agentic.manifest.v1:'
const memory = new Map<string, Manifest<unknown>>()
const editedKeys = new Set<string>()
const reconcileEdits = new Map<string, { baseline?: string; manifest: Manifest<unknown>; conflict?: boolean }>()
const queues = new Map<string, WriteQueue>()
let lastTimestamp = 0
const timestamp = () => new Date(lastTimestamp = Math.max(Date.now(), lastTimestamp + 1)).toISOString()
const storageKey = (key: string) => prefix + encodeURIComponent(key)
const volatileWarning = 'Your conversation is available in this tab only. Keep this tab open to retain your progress.'
const conflictWarning = 'The saved conversation changed. Keep this tab open to retain your current edits; reload the page when you are ready to use the saved version.'
const fingerprint = (value: unknown) => { try { return JSON.stringify(value) } catch { return undefined } }

function queueWrite(key: string, raw: string): Promise<WriteResult> {
  return new Promise(resolve => {
    const queue: WriteQueue = queues.get(key) || { running: false }
    queues.set(key, queue)
    // Replace only an unsent value for this exact key, while resolving all waiting callers.
    queue.pending = { raw, resolve: [...(queue.pending?.resolve || []), resolve] }
    if (queue.running) return
    queue.running = true
    void (async () => {
      while (queue.pending) {
        const next = queue.pending; queue.pending = undefined
        let result: WriteResult
        try { result = await writeInlineRecoveryValue(key, next.raw) }
        catch { result = { ok: false, error: volatileWarning } }
        next.resolve.forEach(finish => finish(result))
      }
      queue.running = false; queues.delete(key)
    })()
  })
}

function readManifest<T>(raw: string | null | undefined, key: string, valid: (value: unknown) => value is T): Manifest<T> | undefined {
  if (!raw) return undefined
  try {
    const value = JSON.parse(raw) as Manifest<unknown>
    if (value && value.version === 1 && value.legacyKey === key && typeof value.updatedAt === 'string'
      && Number.isFinite(Date.parse(value.updatedAt)) && valid(value.value)) {
      lastTimestamp = Math.max(lastTimestamp, Date.parse(value.updatedAt))
      return value as Manifest<T>
    }
  } catch { /* Keep an invalid saved value untouched; another store may have a valid copy. */ }
  return undefined
}
function localValue<T>(key: string, valid: (value: unknown) => value is T) {
  let manifest: Manifest<T> | undefined, legacy: T | undefined
  try { manifest = readManifest(localStorage.getItem(storageKey(key)), key, valid) } catch { /* IndexedDB may still work. */ }
  for (const storage of [() => localStorage, () => sessionStorage]) {
    try {
      const raw = storage().getItem(key)
      if (raw === null) continue
      const value: unknown = JSON.parse(raw)
      if (valid(value)) { legacy = value; break }
    } catch { /* Existing local/session keys are retained for migration. */ }
  }
  return { manifest, legacy }
}
function writeLocal<T>(key: string, manifest: Manifest<T>, raw: string) {
  let saved = false
  try { localStorage.setItem(storageKey(key), raw); saved = true } catch { /* The second store is independent of localStorage quota. */ }
  try { localStorage.setItem(key, JSON.stringify(manifest.value)) } catch { /* Keep the original preference key compatible when space allows. */ }
  return saved
}

/** Recovery is limited to one exact user/client/conversation preference key; no storage scan or cleanup. */
export function useRecoverableAgenticPreference<T>(key: string, fallback: T,
  validate?: (value: unknown) => value is T): [T, Dispatch<SetStateAction<T>>, boolean, AgenticRecoveryStatus] {
  const definition = useRef({ fallback, validate }); definition.current = { fallback, validate }
  const valid = useCallback((value: unknown): value is T => {
    const current = definition.current
    return current.validate ? current.validate(value)
      : current.fallback === null ? value === null || typeof value === 'object' && !Array.isArray(value)
        : value !== null && typeof value === typeof current.fallback && Array.isArray(value) === Array.isArray(current.fallback)
  }, [])
  const initial = useMemo<Entry<T>>(() => {
    const local = localValue(key, valid), saved = memory.get(key)
    const value = saved && valid(saved.value) ? saved.value : local.manifest ? local.manifest.value
      : local.legacy !== undefined ? local.legacy : definition.current.fallback
    return { key, value, ready: false, status: '', restoreFailed: false }
  }, [key, valid])
  const [entry, setEntry] = useState(initial)
  const [restoreRevision, setRestoreRevision] = useState(0)
  const visible = entry.key === key ? entry : initial
  const current = useRef(visible); current.current = visible
  const activeKey = useRef(key); activeKey.current = key
  const generation = useRef(0), edits = useRef(new Map<string, number>())

  const persist = useCallback((manifest: Manifest<T>) => {
    let raw: string
    try { raw = JSON.stringify(manifest) }
    catch {
      if (activeKey.current === key) setEntry(previous => previous.key === key ? { ...previous, status: volatileWarning } : previous)
      return
    }
    const localSaved = writeLocal(key, manifest, raw)
    void queueWrite(storageKey(key), raw).then(result => {
      if (activeKey.current !== key || memory.get(key)?.updatedAt !== manifest.updatedAt) return
      const status = localSaved || result.ok ? '' : volatileWarning
      setEntry(previous => previous.key === key && !previous.restoreFailed ? { ...previous, status } : previous)
    })
  }, [key])

  useEffect(() => {
    let alive = true
    const attempt = ++generation.current, startingEdits = edits.current.get(key) || 0
    const local = localValue(key, valid)
    void readInlineRecoveryValue(storageKey(key)).then(result => {
      if (!alive || attempt !== generation.current || activeKey.current !== key) return
      if ((edits.current.get(key) || 0) !== startingEdits) {
        setEntry(previous => previous.key === key ? { ...previous, ready: true } : previous)
        return
      }
      const remote = result.ok ? readManifest(result.value, key, valid) : undefined
      const unreadable = !result.ok || result.value !== undefined && !remote
      const guarded = reconcileEdits.get(key)
      if (guarded && valid(guarded.manifest.value)) {
        const persisted = [local.manifest, remote].filter((item): item is Manifest<T> => Boolean(item))
          .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))[0]
        const baseline = persisted ? persisted.value : local.legacy !== undefined ? local.legacy : definition.current.fallback
        const conflict = !unreadable && (guarded.baseline === undefined || fingerprint(baseline) !== guarded.baseline)
        if (conflict) guarded.conflict = true
        if (unreadable || conflict) {
          const next = { key, value: guarded.manifest.value, ready: true, restoreFailed: true, recoveryConflict: guarded.conflict,
            status: guarded.conflict ? conflictWarning : 'Current changes stay in this tab until the saved conversation can be restored.' }
          current.current = next; setEntry(next)
          return
        }
        const reconciled: Manifest<T> = { ...guarded.manifest, value: guarded.manifest.value, updatedAt: timestamp() }
        reconcileEdits.delete(key); memory.set(key, reconciled)
        const next = { key, value: reconciled.value, ready: true, restoreFailed: false, status: '' }
        current.current = next; setEntry(next); persist(reconciled)
        return
      }
      const remembered = memory.get(key)
      const candidates = [local.manifest, remote, remembered && valid(remembered.value) ? remembered as Manifest<T> : undefined]
        .filter((item): item is Manifest<T> => Boolean(item)).sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
      const chosen = candidates[0] || { version: 1 as const, legacyKey: key, updatedAt: timestamp(), value: local.legacy !== undefined ? local.legacy : definition.current.fallback }
      const next = { key, value: chosen.value, ready: true, status: unreadable ? 'Your saved conversation could not be fully restored. Current progress remains in this tab.' : '', restoreFailed: unreadable }
      if (!unreadable || candidates.length) memory.set(key, chosen)
      current.current = next; setEntry(next)
      // Do not overwrite an unreadable recovery record with a fallback. Explicit edits can be saved later.
      if (!unreadable && (!remote || Date.parse(chosen.updatedAt) > Date.parse(remote.updatedAt))) persist(chosen)
      else if (remote) writeLocal(key, chosen, JSON.stringify(chosen))
    }).catch(() => {
      if (alive && attempt === generation.current && activeKey.current === key) {
        setEntry(previous => ({ ...(previous.key === key ? previous : initial), ready: true, status: volatileWarning, restoreFailed: true }))
      }
    })
    return () => { alive = false; generation.current++ }
  }, [key, valid, persist, initial, restoreRevision])

  const setValue = useCallback<Dispatch<SetStateAction<T>>>(next => {
    if (activeKey.current !== key) return
    const previous = current.current.key === key ? current.current : initial
    const value = typeof next === 'function' ? (next as (value: T) => T)(previous.value) : next
    const manifest: Manifest<T> = { version: 1, legacyKey: key, updatedAt: timestamp(), value }
    edits.current.set(key, (edits.current.get(key) || 0) + 1)
    editedKeys.add(key)
    memory.set(key, manifest)
    const guarded = reconcileEdits.get(key)
    const needsReconcile = !previous.ready || previous.restoreFailed || Boolean(guarded)
    if (needsReconcile) reconcileEdits.set(key, { baseline: guarded ? guarded.baseline : fingerprint(previous.value), manifest, conflict: guarded?.conflict })
    const updated = { ...previous, key, value, restoreFailed: needsReconcile,
      status: needsReconcile ? guarded?.conflict ? conflictWarning : 'Current changes stay in this tab until the saved conversation can be restored.' : previous.status }
    current.current = updated; setEntry(updated)
    if (!needsReconcile) persist(manifest)
  }, [key, initial, persist])
  const retry = useCallback(() => {
    if (activeKey.current !== key) return
    generation.current++
    setEntry(previous => ({ ...(previous.key === key ? previous : initial), ready: false, status: '', restoreFailed: false }))
    setRestoreRevision(value => value + 1)
  }, [key, initial])
  return [visible.value, setValue, visible.ready, { message: visible.status, restoreFailed: visible.restoreFailed, conflict: Boolean(visible.recoveryConflict), hasCurrentEdits: editedKeys.has(key), retry }]
}
