import { useEffect, useRef } from 'react'

export const recruitmentChangedEvent = 'recruitment:changed'
export type RecruitmentChange = { clientId: number; taskId?: string }

/** Refresh existing readers after a chat operation; no navigation or form reset. */
export function notifyRecruitmentChanged(change: RecruitmentChange) {
  if (!Number.isSafeInteger(change.clientId) || change.clientId <= 0 || typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<RecruitmentChange>(recruitmentChangedEvent, { detail: change }))
  if (change.taskId && /^(bulk-offer-|offer-release|joining|roster-onboarding|onboarding)/.test(change.taskId)) window.dispatchEvent(new Event('recruitment:roster-changed'))
  if (change.taskId === 'onboarding' || change.taskId === 'roster-onboarding') window.dispatchEvent(new Event('employees:changed'))
  window.dispatchEvent(new Event('hrms:actions-changed'))
}

/** A false result means editing began during the read; defer and try once safe. */
export function useRecruitmentRefresh(clientId: number, refresh: (stillSafe: () => boolean) => unknown | Promise<unknown>, enabled = true) {
  const latest = useRef({ clientId, refresh, enabled })
  latest.current = { clientId, refresh, enabled }
  const drain = useRef<(() => void) | null>(null)
  useEffect(() => {
    let live = true, pending = false, running = false, queued = false
    const stillSafe = () => live && latest.current.clientId === clientId && latest.current.enabled
    const run = () => {
      if (!pending || running || !stillSafe()) return
      pending = false; running = true
      void Promise.resolve().then(() => stillSafe() ? latest.current.refresh(stillSafe) : false)
        .then(result => { if (live && result === false) pending = true })
        .catch(() => { /* Existing readers own their normal API error feedback. */ })
        .finally(() => { running = false; if (live && pending && stillSafe()) queue() })
    }
    const queue = () => {
      if (queued || !live) return
      queued = true
      void Promise.resolve().then(() => { queued = false; if (live) run() })
    }
    drain.current = queue
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<RecruitmentChange>).detail
      if (!Number.isSafeInteger(detail?.clientId) || detail.clientId <= 0 || clientId > 0 && detail.clientId !== clientId) return
      pending = true; queue()
    }
    window.addEventListener(recruitmentChangedEvent, changed)
    return () => { live = false; drain.current = null; window.removeEventListener(recruitmentChangedEvent, changed) }
  }, [clientId])
  useEffect(() => { if (enabled) drain.current?.() }, [enabled, clientId])
}
