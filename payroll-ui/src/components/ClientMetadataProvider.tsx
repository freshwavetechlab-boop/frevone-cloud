import { useEffect, useState, type ReactNode } from 'react'
import { useAuthSession } from './AuthGate'
import { ClientMetadataContext, emptyClientMetadata, type ClientMetadataMap } from '../hooks/useClientMetadata'
import { canReadClientEmployeeCounts, clientMetadataCache, clientMetadataScope, invalidateClientMetadata } from '../services/clientMetadataService'
import { onEmployeeMasterSaved } from '../services/employeeMasterChanges'

export default function ClientMetadataProvider({ children }: { children: ReactNode }) {
  const session = useAuthSession()
  const user = session?.user
  const scope = clientMetadataScope(user, session?.activeClientId)
  const [snapshot, setSnapshot] = useState<{ scope: string; rows: ClientMetadataMap }>({ scope: '', rows: emptyClientMetadata })
  useEffect(() => {
    if (!scope) { invalidateClientMetadata(); setSnapshot({ scope: '', rows: emptyClientMetadata }); return }
    let active = true, sequence = 0, timer: ReturnType<typeof setTimeout> | undefined
    const refresh = () => {
      const request = ++sequence
      void clientMetadataCache.load(scope, canReadClientEmployeeCounts(user)).then(rows => { if (active && request === sequence) setSnapshot({ scope, rows }) })
    }
    const changed = () => {
      invalidateClientMetadata()
      if (timer) window.clearTimeout(timer)
      timer = window.setTimeout(refresh, 150)
    }
    const expired = () => { sequence++; invalidateClientMetadata(); setSnapshot({ scope: '', rows: emptyClientMetadata }) }
    refresh()
    const stopEmployees = onEmployeeMasterSaved(0, changed)
    window.addEventListener('hrms:actions-changed', changed)
    window.addEventListener('focus', refresh)
    window.addEventListener('payroll:unauthorized', expired)
    return () => { active = false; sequence++; if (timer) window.clearTimeout(timer); stopEmployees(); window.removeEventListener('hrms:actions-changed', changed); window.removeEventListener('focus', refresh); window.removeEventListener('payroll:unauthorized', expired) }
  }, [scope]) // eslint-disable-line react-hooks/exhaustive-deps
  return <ClientMetadataContext.Provider value={snapshot.scope === scope ? snapshot.rows : emptyClientMetadata}>{children}</ClientMetadataContext.Provider>
}
