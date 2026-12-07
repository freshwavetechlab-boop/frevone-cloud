import { useEffect, useState } from 'react'
import { Alert, Button, Form, Input, InputNumber, Switch } from 'antd'
import { getJsonResult } from '../services/apiClient'
import { saveRecruitmentSetting } from '../services/settingsService'
import type { RecruitmentAdminSetup, RecruitmentSetting } from '../types/payroll'
import SettingInfo from './SettingInfo'
import { recruitmentSettingHelp } from '../utils/recruitmentSettingHelp'

const newSetting = (clientId: number): RecruitmentSetting => ({ id: 0, clientId, clientName: '', recruitmentEnabled: false,
  allowEmployeeRfrCreation: false, allowReplacementHiring: true, allowMultipleHiringManagers: false, allowMultipleRecruiters: false,
  autoGeneratePositionCode: true, autoGenerateRfrNumber: true, enableVendorHiring: false, enableConsultantHiring: false,
  enableInternalHiring: true, enableReferralHiring: true, enableCampusHiring: false, enableWalkInHiring: false,
  enableOfferApproval: true, enablePreOfferProcess: false, enableBackgroundVerification: false, enableDocumentVerification: false,
  enableCandidatePortal: false, publicPortalBaseUrl: '', enableVendorPortal: false, enableJobPortalIntegration: false,
  enableTalentPool: true, enableResumeParsing: true, enableAtsScoring: true, requireResumeForApplication: true,
  allowManualScoreOverride: true, allowDuplicateCandidate: false, autoCreateApplicationFromReferral: true,
  defaultAtsScoringProfileId: null, candidateRetentionMonths: 24, isActive: true })
export default function RecruitmentGeneralSettings({ clientId }: { clientId: number }) {
  const [draft, setDraft] = useState<RecruitmentSetting | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  useEffect(() => {
    let active = true
    setDraft(null); setError('')
    void getJsonResult(`/api/recruitment-admin?clientId=${clientId}`, null as RecruitmentAdminSetup | null, { loader: false, toast: false }).then(result => {
      if (!active) return
      if (!result.ok || !result.data) setError(result.error || 'Unable to load recruitment settings. Reopen this section to retry.')
      else setDraft({ ...(result.data.settings.find(row => row.clientId === clientId) ?? newSetting(clientId)), publicPortalBaseUrl: result.data.publicPortalBaseUrl || '' })
    })
    return () => { active = false }
  }, [clientId])
  const save = async () => {
    if (!draft || draft.clientId !== clientId || !Number.isInteger(draft.candidateRetentionMonths) || draft.candidateRetentionMonths < 1) return
    setBusy(true)
    try { const result = await saveRecruitmentSetting(draft); if (result.ok) setDraft(result.data) } finally { setBusy(false) }
  }
  if (error) return <Alert type="error" showIcon message={error} />
  if (!draft) return <p>Loading recruitment settings…</p>
  return <Form layout="vertical"><details className="ta-settings-guide"><summary>How do these settings work?</summary>
      <p>Choose the client in the top bar. Click or hover over the info icon beside a setting to see what On and Off mean. You can also reach each info button with the Tab key.</p>
      <p>Changes take effect only after you click Save recruitment settings. They do not delete existing hiring records. User permissions, published pipelines, job settings and ATS profiles can have their own rules.</p>
      <p>Some switches currently save a preference without changing the process. Their help explains this so you know what will actually happen.</p>
    </details><div className="ta-settings-switches">{(Object.keys(recruitmentSettingHelp) as (keyof typeof recruitmentSettingHelp)[]).filter(key => typeof draft[key] === 'boolean').map(key => <Form.Item key={key} label={<SettingInfo help={recruitmentSettingHelp[key]} />} extra={recruitmentSettingHelp[key].summary}><Switch aria-label={recruitmentSettingHelp[key].label} disabled={busy} checked={Boolean(draft[key])} onChange={checked => setDraft({ ...draft, [key]: checked })} /></Form.Item>)}</div>
    <Form.Item label="Public careers address (generated)" extra="Generated from this client's subdomain in Settings > Clients. Job previews, copied links and candidate emails use this same address. Local testing uses the local client address; other domains cannot be entered here."><Input aria-label="Public careers address (generated)" readOnly value={draft.publicPortalBaseUrl} placeholder="Configure the client subdomain in Settings > Clients" /></Form.Item>
    {!draft.publicPortalBaseUrl && <Alert type="warning" showIcon message="Client subdomain needs setup" description="Set an active client subdomain in Settings > Clients before publishing jobs or enabling candidate portal links." />}
    <Form.Item label="Candidate retention (months)" required extra="Enter a whole number of at least 1. This client value is currently a saved preference. New candidate expiry uses the system retention period (24 months unless configured otherwise). Changing this field does not delete candidates."><InputNumber min={1} precision={0} disabled={busy} value={draft.candidateRetentionMonths} onChange={value => setDraft({ ...draft, candidateRetentionMonths: value ?? 0 })} /></Form.Item>
    <Button type="primary" loading={busy} disabled={!Number.isInteger(draft.candidateRetentionMonths) || draft.candidateRetentionMonths < 1} onClick={() => void save()}>Save recruitment settings</Button>
  </Form>
}
