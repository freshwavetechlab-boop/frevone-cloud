import { useSyncExternalStore } from 'react'

// SLA text shares one timer. A ticking label must not rebuild the pipeline,
// its actions, or the table's filters/sort on every second.
let now = Date.now()
let timer: ReturnType<typeof setInterval> | undefined
const listeners = new Set<() => void>()
const snapshot = () => now
const idle = () => () => undefined
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  if (!timer) {
    now = Date.now()
    timer = setInterval(() => { now = Date.now(); listeners.forEach(notify => notify()) }, 1000)
  }
  return () => {
    listeners.delete(listener)
    if (!listeners.size && timer) { clearInterval(timer); timer = undefined }
  }
}

export function usePipelineClock(active = true) {
  return useSyncExternalStore(active ? subscribe : idle, snapshot, snapshot)
}
