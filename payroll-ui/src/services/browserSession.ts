// A tab owns its login. A copied sessionStorage must not silently copy a live login.
const tokenKey = 'payroll.auth.token'
const ownerKey = 'payroll.auth.owner'
const expiredEvent = 'payroll:unauthorized'
let owner = ''
let ready: Promise<string> | undefined
let releaseOwnership: (() => void) | undefined
const documentId = newId()

function newId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('')
}
function saveOwner(value: string) { owner = value; sessionStorage.setItem(ownerKey, value); return value }
function newOwner() {
  sessionStorage.removeItem(tokenKey)
  window.dispatchEvent(new Event(expiredEvent))
  return saveOwner(newId())
}
export function currentBrowserSessionOwner() { return owner }
export function ensureBrowserSession(): Promise<string> {
  ready ??= claimOwner(sessionStorage.getItem(ownerKey) || saveOwner(newId()))
  return ready
}

async function claimOwner(candidate: string): Promise<string> {
  if (!/^[a-zA-Z0-9_-]{32,128}$/.test(candidate)) candidate = newOwner()
  if (navigator.locks?.request) {
    return new Promise<string>((resolve, reject) => {
      void navigator.locks.request('frevo-tab:' + ownerKey + ':' + candidate, { ifAvailable: true }, async lock => {
        if (!lock) { resolve(await claimOwner(newOwner())); return }
        saveOwner(candidate)
        resolve(candidate)
        await new Promise<void>(release => { releaseOwnership = release })
      }).catch(reject)
    })
  }
  // Older browsers use a document lease containing only random IDs, never credentials.
  // A stale lease after a crash fails closed: sign in and explicitly replace the old session.
  const claimLease = async (value: string): Promise<string> => {
    const key = 'frevo-tab:' + ownerKey + ':' + value
    try {
      if (localStorage.getItem(key)) return claimLease(newOwner())
      localStorage.setItem(key, documentId)
      await new Promise<void>(resolve => window.setTimeout(resolve, 60))
      if (localStorage.getItem(key) !== documentId) return claimLease(newOwner())
      saveOwner(value)
      const lost = (event: StorageEvent) => {
        if (event.key !== key || event.newValue === documentId || owner !== value) return
        releaseOwnership?.()
        releaseOwnership = undefined
        ready = undefined
        newOwner()
      }
      window.addEventListener('storage', lost)
      releaseOwnership = () => {
        window.removeEventListener('storage', lost)
        if (localStorage.getItem(key) === documentId) localStorage.removeItem(key)
      }
      return value
    } catch {
      // Without either coordination primitive, never resume credentials copied by another document.
      return newOwner()
    }
  }
  return claimLease(candidate)
}

window.addEventListener('pagehide', () => {
  releaseOwnership?.()
  releaseOwnership = undefined
  ready = undefined
})
