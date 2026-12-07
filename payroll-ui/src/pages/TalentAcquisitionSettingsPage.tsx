import { useEffect, useState } from 'react'
import { PageHeaderPortal } from '../components/layout/AppPageHeader'
import { Alert, Card, Empty, Select } from 'antd'
import { useSearchParams } from 'react-router-dom'
import { useAuthSession } from '../components/AuthGate'
import { isUnrestrictedClientAdmin } from '../utils/clientAccess'
import { clientChoice, clientSelectProps } from '../components/ClientOption'
import { getClientsResult } from '../services/payrollService'
import { getDropdowns } from '../services/settingsService'
import type { Client, Drop } from '../types/payroll'
import type { TalentAcquisitionSetting } from '../utils/talentAcquisitionSettings'
import RecruitmentPipelineDesigner from '../components/RecruitmentPipelineDesigner'
import RecruitmentAtsAdmin from '../components/RecruitmentAtsAdmin'
import RecruitmentHiringTemplateManager from '../components/RecruitmentAdminSettings'
import RecruitmentFormBuilder from '../components/RecruitmentFormBuilder'
import RecruitmentMailTriggerSettings from '../components/RecruitmentMailTriggerSettings'
import ClientAssistantSettings from '../components/ClientAssistantSettings'
import RecruitmentGeneralSettings from '../components/RecruitmentGeneralSettings'
import './TalentAcquisitionSettingsPage.css'

export default function TalentAcquisitionSettingsPage({ section }: { section: TalentAcquisitionSetting }) {
  const auth = useAuthSession(), user = auth?.originalUser || auth?.user
  const allowed = isUnrestrictedClientAdmin(user) && Boolean(user?.permissions.includes('settings.manage'))
  const [query, setQuery] = useSearchParams()
  const requestedClientId = Number(query.get('clientId') || 0)
  const [clients, setClients] = useState<Client[]>([]), [dropdowns, setDropdowns] = useState<Drop[]>([]), [error, setError] = useState(''), [loading, setLoading] = useState(true)
  useEffect(() => {
    if (!allowed) return
    let active = true
    void Promise.all([getClientsResult(true, true), getDropdowns()]).then(([result, drops]) => {
      if (!active) return
      if (result.ok) { setClients(result.data); setDropdowns(drops) } else setError(result.error || 'Unable to load clients.')
      setLoading(false)
    })
    return () => { active = false }
  }, [allowed])
  if (!allowed) return <Alert type="warning" showIcon message="Talent Acquisition configuration requires an unrestricted Settings administrator." />
  const clientId = clients.some(client => client.id === requestedClientId) ? requestedClientId : 0
  const changeClient = (value?: number) => { const next = new URLSearchParams(query); if (value) next.set('clientId', String(value)); else next.delete('clientId'); setQuery(next) }
  return <section className="ta-settings-page">
    <Card size="small"><div className="ta-settings-scope"><div><strong>Talent Acquisition configuration</strong><p>{section === 'email' ? 'Lifecycle email triggers apply across clients.' : 'Select a client to configure its hiring workspace.'}</p></div>{section !== 'email' && <PageHeaderPortal slot="talent-acquisition-settings-client-controls"><Select aria-label="Talent Acquisition settings client" loading={loading} placeholder="Select client" value={clientId || undefined} allowClear onChange={changeClient} {...clientSelectProps(clients.map(clientChoice))} /></PageHeaderPortal>}</div></Card>
    {error && <Alert type="error" showIcon message={error} />}
    {section === 'email' ? <RecruitmentMailTriggerSettings /> : !clientId ? <Empty description={loading ? 'Loading clients…' : 'Select a client to view its configuration.'} /> : <div key={`${section}:${clientId}`}>
      {section === 'general' && <RecruitmentGeneralSettings clientId={clientId} />}
      {section === 'pipelines' && <RecruitmentPipelineDesigner initialClientId={clientId} clientScopeManaged dropdowns={dropdowns} onDropdownsChange={setDropdowns} />}
      {section === 'ats' && <RecruitmentAtsAdmin clients={clients} dropdowns={dropdowns} onDropdownsChange={setDropdowns} initialClientId={clientId} />}
      {section === 'templates' && <RecruitmentHiringTemplateManager initialClientId={clientId} />}
      {section === 'forms' && <RecruitmentFormBuilder initialClientId={clientId} clientScopeManaged />}
      {section === 'assistants' && <ClientAssistantSettings clientId={clientId} />}
    </div>}
  </section>
}
