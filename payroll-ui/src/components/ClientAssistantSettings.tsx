import { useEffect, useState } from 'react'
import { Alert, Button, Form, Space, Switch } from 'antd'
import { getJsonResult, putJson } from '../services/apiClient'
import { assistantsDisabled, type ClientAssistantPolicy } from '../hooks/useClientAssistantPolicy'
import SettingInfo from './SettingInfo'
import { assistantSettingHelp } from '../utils/recruitmentSettingHelp'

export default function ClientAssistantSettings({ clientId }: { clientId: number }) {
  const [policy, setPolicy] = useState<ClientAssistantPolicy>(assistantsDisabled)
  const [ready, setReady] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('')
  useEffect(() => {
    let active = true
    setReady(false); setError('')
    if (clientId > 0) void getJsonResult(`/api/clients/${clientId}/assistant-policy`, assistantsDisabled, { loader: false, toast: false }).then(result => {
      if (!active) return
      if (result.ok) { setPolicy(result.data); setReady(true) }
      else setError(result.error || 'Assistant settings could not be loaded. Reopen the client to retry.')
    })
    return () => { active = false }
  }, [clientId])
  const save = async () => {
    setBusy(true)
    try {
      const result = await putJson(`/api/clients/${clientId}/assistant-policy`, policy, policy, { successMessage: 'Client assistant settings saved.' })
      if (result.ok) window.dispatchEvent(new Event('client-assistant-policy-changed'))
    } finally { setBusy(false) }
  }
  return <section aria-label="Client assistant settings"><h3>Assistant access</h3>
    {!clientId ? <p>Save the client before configuring assistants.</p> : <>
      {error && <Alert type="error" showIcon message={error} />}
      <p>Use the info buttons for On/Off explanations. Changes apply after Save assistant settings.</p>
      <Form.Item label={<SettingInfo help={assistantSettingHelp.agenticModeEnabled} />} extra={assistantSettingHelp.agenticModeEnabled.summary}><Switch aria-label="Agentic mode" checked={policy.agenticModeEnabled} disabled={!ready || busy} onChange={value => setPolicy({ ...policy, agenticModeEnabled: value })} /></Form.Item>
      <Form.Item label={<SettingInfo help={assistantSettingHelp.pipelineAgentEnabled} />} extra={assistantSettingHelp.pipelineAgentEnabled.summary}><Switch aria-label="Pipeline agent" checked={policy.pipelineAgentEnabled} disabled={!ready || busy} onChange={value => setPolicy({ ...policy, pipelineAgentEnabled: value })} /></Form.Item>
      <Space><Button disabled={!ready} loading={busy} onClick={() => void save()}>Save assistant settings</Button></Space>
    </>}
  </section>
}
