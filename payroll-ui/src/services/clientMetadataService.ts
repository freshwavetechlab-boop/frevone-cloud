import type { AuthUser } from '../types/payroll'
import { clearClientDirectoryCache, getClients, getEmployeeDirectoryClients } from './payrollService'
import type { ClientMetadata, ClientMetadataMap } from '../hooks/useClientMetadata'
import { clientDirectoryScopeVersion } from './clientRequestScope'

type ClientRow = { id: number; isActive?: boolean; logoDataUrl?: string; activeEmployeeCount?: number }
type MetadataIdentity = Pick<AuthUser, 'id' | 'permissions'> & Partial<Pick<AuthUser, 'clientId' | 'clientAccessMode' | 'assignedClientIds' | 'roles'>>
export function canReadClientEmployeeCounts(user?: MetadataIdentity | null) {
  const permissions = new Set(user?.permissions.map(value => value.toLowerCase()) || [])
  return !!user && (permissions.has('employees.view') || permissions.has('employees.manage') || permissions.has('security.manage') || !!user.clientId && permissions.has('client.users.manage'))
}
export function clientMetadataScope(user?: MetadataIdentity | null, activeClientId = 0) {
  return user ? JSON.stringify([user.id, user.clientId ?? 0, user.clientAccessMode || '', [...(user.assignedClientIds || [])].sort((a, b) => a - b), [...user.permissions].sort(), [...(user.roles || [])].sort(), activeClientId, clientDirectoryScopeVersion()]) : ''
}
export function mergeClientMetadata(clients: ClientRow[], counts: ClientRow[]): ClientMetadataMap {
  const rows = new Map<number, ClientMetadata>()
  for (const client of clients) if (Number.isSafeInteger(client.id) && client.id > 0 && client.isActive !== false)
    rows.set(client.id, { id: client.id, ...(typeof client.logoDataUrl === 'string' ? { logoDataUrl: client.logoDataUrl } : {}) })
  for (const client of counts) if (Number.isSafeInteger(client.id) && client.id > 0 && client.isActive !== false && Number.isSafeInteger(client.activeEmployeeCount) && Number(client.activeEmployeeCount) >= 0)
    rows.set(client.id, { ...(rows.get(client.id) || { id: client.id }), activeEmployeeCount: client.activeEmployeeCount })
  return rows
}

/** One request pair per authenticated scope, shared across every client label. */
export function createClientMetadataCache(loadClients: () => Promise<ClientRow[]>, loadCounts: () => Promise<ClientRow[]>, now = Date.now) {
  let key = '', version = 0, expires = 0, pending: Promise<ClientMetadataMap> | null = null
  const empty: ClientMetadataMap = new Map()
  return {
    clear() { key = ''; version++; expires = 0; pending = null },
    load(scope: string, canReadCounts: boolean): Promise<ClientMetadataMap> {
      if (!scope) return Promise.resolve(empty)
      if (key === scope && pending && expires > now()) return pending
      key = scope; const request = ++version; expires = Infinity
      pending = Promise.allSettled([Promise.resolve().then(loadClients), canReadCounts ? Promise.resolve().then(loadCounts) : Promise.resolve([])]).then(([clients, counts]) => {
        if (request === version && key === scope) expires = now() + (clients.status === 'rejected' || counts.status === 'rejected' ? 5_000 : 60_000)
        return mergeClientMetadata(clients.status === 'fulfilled' ? clients.value : [], counts.status === 'fulfilled' ? counts.value : [])
      }).catch(() => { if (request === version) { pending = null; expires = 0 }; return empty })
      return pending
    },
  }
}
export const clientMetadataCache = createClientMetadataCache(() => getClients(false, false, { loader: false }), getEmployeeDirectoryClients)
export function invalidateClientMetadata() { clientMetadataCache.clear(); clearClientDirectoryCache() }
