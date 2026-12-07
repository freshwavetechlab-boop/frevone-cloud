import { useEffect, useState } from 'react'
import { getJsonResult } from '../services/apiClient'

export type ClientAssistantPolicy = { agenticModeEnabled: boolean; pipelineAgentEnabled: boolean }
export const assistantsDisabled: ClientAssistantPolicy = { agenticModeEnabled: false, pipelineAgentEnabled: false }
export function useClientAssistantPolicy(clientId: number) {
  const [snapshot, setSnapshot] = useState<{ clientId: number; policy: ClientAssistantPolicy } | null>(null)
  useEffect(() => {
    if (clientId <= 0) return
    let active = true
    let sequence = 0
    const refresh = async () => {
      const request = ++sequence
      const result = await getJsonResult(`/api/clients/${clientId}/assistant-policy`, assistantsDisabled, { loader: false, toast: false, headers: { 'X-Client-Id': String(clientId) } })
      if (active && request === sequence) setSnapshot({ clientId, policy: result.ok ? result.data : assistantsDisabled })
    }
    void refresh()
    window.addEventListener('focus', refresh)
    window.addEventListener('client-assistant-policy-changed', refresh)
    return () => { active = false; window.removeEventListener('focus', refresh); window.removeEventListener('client-assistant-policy-changed', refresh) }
  }, [clientId])
  return snapshot?.clientId === clientId ? snapshot.policy : assistantsDisabled
}
