import { createContext, useCallback, useContext, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { RecruitmentPipelineDisplayMode } from '../types/recruitmentPipelineView'

export type RecruitmentView = 'Cards' | 'Table'
export const RecruitmentViewContext = createContext<{ view: RecruitmentView; scope: string; namespace?: string; pipelineDisplay?: RecruitmentPipelineDisplayMode; onViewChange?: (view: RecruitmentView) => void } | null>(null)
export const useRecruitmentView = () => useContext(RecruitmentViewContext)?.view
export const useRecruitmentPipelineDisplay = () => useContext(RecruitmentViewContext)?.pipelineDisplay

function readPreference<T>(key: string, fallback: T, persistence: 'session' | 'local' = 'session'): T {
  try {
    const raw = persistence === 'local' ? localStorage.getItem(key) ?? sessionStorage.getItem(key) : sessionStorage.getItem(key)
    const value = JSON.parse(raw ?? 'null')
    return value !== null && typeof value === typeof fallback && Array.isArray(value) === Array.isArray(fallback) ? value : fallback
  } catch { return fallback }
}

export function useSessionPreference<T>(key: string, fallback: T, persistence: 'session' | 'local' = 'session'): [T, Dispatch<SetStateAction<T>>] {
  const fallbackRef = useRef({ key, value: fallback })
  if (fallbackRef.current.key !== key) fallbackRef.current = { key, value: fallback }
  else fallbackRef.current.value = fallback
  const currentFallback = fallbackRef.current
  const [entry, setEntry] = useState(() => ({ key, value: readPreference(key, fallback, persistence) }))
  if (entry.key !== key) setEntry({ key, value: readPreference(key, fallback, persistence) })
  useEffect(() => {
    if (entry.key !== key) return
    try { (persistence === 'local' ? localStorage : sessionStorage).setItem(key, JSON.stringify(entry.value)) } catch { /* Storage can be unavailable. */ }
  }, [entry, key, persistence])
  const setValue = useCallback<Dispatch<SetStateAction<T>>>(next => setEntry(current => {
    const value = typeof next === 'function' ? (next as (value: T) => T)(current.key === key ? current.value : readPreference(key, currentFallback.value, persistence)) : next
    if (persistence === 'local') { try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* The current tab retains its in-memory draft. */ } }
    return current.key === key && Object.is(current.value, value) ? current : { key, value }
  }), [key, currentFallback, persistence])
  return [entry.key === key ? entry.value : readPreference(key, fallback, persistence), setValue]
}

export function useRecruitmentPreference<T>(name: string, fallback: T) {
  const context = useContext(RecruitmentViewContext)
  return useSessionPreference(`${context?.namespace ?? 'recruitment.ui'}:${context?.scope ?? 'local'}:${window.location.pathname}:${name}`, fallback)
}
