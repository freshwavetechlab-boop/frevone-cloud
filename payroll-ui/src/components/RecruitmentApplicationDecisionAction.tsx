import RecruitmentManualAtsApprovalButton from './RecruitmentManualAtsApprovalButton'
import { useEffect, useState } from 'react'
import { Alert, Button, Input, Modal, Select } from 'antd'
import { BranchesOutlined } from '@ant-design/icons'
import type { RecruitmentCandidateApplication } from '../types/payroll'
import { getApplicationDecisionOptions, recordApplicationDecision, type ApplicationDecisionOption } from '../services/recruitmentApplicationDecisionService'

export default function RecruitmentApplicationDecisionAction({ application, enabled, onSaved }: { application: RecruitmentCandidateApplication; enabled: boolean; onSaved(): void | Promise<void> }) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [options, setOptions] = useState<ApplicationDecisionOption[]>([]), [selected, setSelected] = useState<string>(), [reason, setReason] = useState('')
  useEffect(() => {
    if (!open) return
    let active = true
    setBusy(true); setOptions([]); setSelected(undefined); setError(''); setReason('')
    void getApplicationDecisionOptions(application).then(result => {
      if (!active) return
      setOptions(result.data); setError(result.ok ? result.data.length ? '' : 'No decision is currently permitted. A process configuration administrator can review the stage transitions.' : result.error || 'The permitted actions could not be checked.')
    }).catch(() => { if (active) setError('The permitted actions could not be checked. Reopen this review to retry.') }).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [open, application.id, application.clientId])
  if (!enabled || application.joinedEmployeeId || /^(Rejected|Withdrawn|Joined)$/.test(application.currentStage) || application.currentStage.startsWith('Offer')) return null
  const option = options.find(row => row.value === selected)
  return <>
    {application.atsScore == null && <RecruitmentManualAtsApprovalButton applicationId={application.id} approved={application.manualAtsApproved} onChanged={onSaved} />}
    <Button size="small" icon={<BranchesOutlined />} onClick={() => setOpen(true)}>Review decision</Button>
    <Modal open={open} title={`${application.candidateName} · Application decision`} onCancel={() => { if (!busy) setOpen(false) }} confirmLoading={busy} okText="Save reviewed decision" okButtonProps={{ disabled: !option || busy || Boolean(option.requiresReason && !reason.trim()) }} onOk={async () => {
      if (!option || busy || option.requiresReason && !reason.trim()) return
      setBusy(true); setError('')
      try {
        const result = await recordApplicationDecision(application.id, option, reason.trim())
        if (!result.ok) { setError(result.error || 'The decision was not confirmed. Check the current record before trying again.'); return }
        setOpen(false); await onSaved()
      } catch { setError('The decision could not be confirmed. Check the current application before trying again.') }
      finally { setBusy(false) }
    }}>
      {error && <Alert type="warning" showIcon message={error} />}
      <label>Configured action<Select aria-label="Application decision" disabled={busy} style={{ width: '100%', margin: '8px 0 16px' }} value={selected} options={options} onChange={setSelected} /></label>
      <label>Reason<Input.TextArea aria-label="Application decision reason" disabled={busy} value={reason} onChange={event => setReason(event.target.value)} maxLength={4000} autoSize={{ minRows: 2, maxRows: 5 }} /></label>
    </Modal>
  </>
}
