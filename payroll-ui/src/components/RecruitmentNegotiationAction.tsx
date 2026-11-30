import { useCallback, useEffect, useState } from 'react'
import { Alert, Button, Form, Input, InputNumber, Modal, Select, Space, Switch, Typography } from 'antd'
import { getJsonResult, postJson } from '../services/apiClient'
import { getRecruitmentApplicationTransitions, transitionRecruitmentApplicationSilently } from '../services/recruitmentOrchestrationService'
import type { RecruitmentPipelineTransition } from '../types/recruitmentOrchestration'
import { useAuthSession } from './AuthGate'

type Terms = {
  applicationId: number; expectedCtc?: number; approvedBudget: number; budgetBasis: string; currency: string
  negotiationOverride: boolean | null; required: boolean; agreedCtc?: number; termsConfirmedAtUtc?: string
  approvalStatus?: string; reviewComment?: string
}

export default function RecruitmentNegotiationAction({ applicationId, onSaved, openRequest = 0, onClose, hideTrigger = false }: { applicationId: number; onSaved: (outcome?: 'saved' | 'confirmed' | 'rejected') => void | Promise<void>; openRequest?: number; onClose?: () => void; hideTrigger?: boolean }) {
  const session = useAuthSession()
  const [terms, setTerms] = useState<Terms | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [rejecting, setRejecting] = useState(false)
  const [reason, setReason] = useState('')
  const [rejectRoutes, setRejectRoutes] = useState<RecruitmentPipelineTransition[]>([])
  const [rejectRoute, setRejectRoute] = useState<number>()
  const canReject = session?.user.permissions.some(code => ['settings.manage', 'recruitment.manage'].includes(code))
  const allowed = session?.user.permissions.some(code => ['settings.manage', 'recruitment.manage', 'recruitment.offer.manage', 'recruitment.proposal.manage'].includes(code))
    || session?.user.roles.includes('super_admin')
  const url = `/api/recruitment/applications/${applicationId}/negotiation`
  const open = useCallback(async () => {
    setBusy(true); setError(''); setRejecting(false); setReason('')
    try {
      const response = await getJsonResult<Terms | null>(url, null)
      if (response.ok && response.data) setTerms({ ...response.data, agreedCtc: response.data.agreedCtc ?? response.data.expectedCtc })
      else setError(response.error || 'Candidate terms could not be loaded. Retry after reviewing the current application stage.')
    } finally { setBusy(false) }
  }, [url])
  useEffect(() => { if (allowed && openRequest > 0) void open() }, [allowed, openRequest, open])
  if (!allowed) return null
  const save = async (confirmTerms: boolean) => {
    if (!terms) return
    setBusy(true); setError('')
    try {
      const response = await postJson(url, { negotiationOverride: terms.negotiationOverride, agreedCtc: terms.agreedCtc, confirmTerms }, null as Terms | null, { toast: 'error-only' })
      if (!response.ok) { setError(response.error); return }
      await onSaved(confirmTerms ? 'confirmed' : 'saved'); setTerms(null); onClose?.()
    } finally { setBusy(false) }
  }
  const reject = async () => {
    if (!rejectRoute || !reason.trim()) return
    setBusy(true); setError('')
    try {
      const response = await transitionRecruitmentApplicationSilently(applicationId, rejectRoute, reason.trim())
      if (!response.ok) { setError(response.error || 'Candidate could not be rejected.'); return }
      await onSaved('rejected'); setTerms(null); onClose?.()
    } finally { setBusy(false) }
  }
  const openRejection = async () => {
    setBusy(true); setError('')
    try {
      const routes = (await getRecruitmentApplicationTransitions(applicationId)).filter(row => /reject/i.test(row.outcomeCode) || /reject/i.test(row.toStageCode))
      setRejectRoutes(routes); setRejectRoute(routes[0]?.id); setRejecting(true)
      if (!routes.length) setError('No rejection route is configured from this candidate’s current stage. Configure it in the candidate pipeline.')
    } finally { setBusy(false) }
  }
  return <>{!hideTrigger && <Button size="small" loading={busy && !terms} onClick={event => { event.stopPropagation(); void open() }}>Negotiation</Button>}
    <Modal title={rejecting ? 'Reject candidate' : 'Candidate negotiation & agreed terms'} open={!!terms || hideTrigger && !!error} onCancel={() => { if (!busy) { setTerms(null); onClose?.() } }} footer={<Space wrap>
      <Button disabled={busy} onClick={() => { setTerms(null); onClose?.() }}>Cancel</Button>
      {rejecting ? <><Button disabled={busy} onClick={() => { setRejecting(false); setError('') }}>Back to negotiation</Button><Button danger type="primary" loading={busy} disabled={!rejectRoute || !reason.trim()} onClick={() => void reject()}>Confirm rejection</Button></> : <>
      {canReject && <Button danger disabled={busy || !terms} onClick={() => void openRejection()}>Reject candidate</Button>}
      <Button loading={busy} disabled={!terms} onClick={() => void save(false)}>Save</Button>
      <Button type="primary" loading={busy} disabled={!terms?.agreedCtc} onClick={() => void save(true)}>Confirm terms</Button>
      </>}
    </Space>}>
      {!terms && error && <Alert type="error" showIcon message={error} action={<Button loading={busy} onClick={() => void open()}>Retry</Button>} />}
      {terms && <Form layout="vertical" disabled={busy}>
        {rejecting ? <><Alert showIcon type="warning" message="This rejects the candidate’s application for this job." description="The reason and pipeline history are retained. Other job applications are unaffected." />
          {rejectRoutes.length > 1 && <Form.Item label="Rejection route" required><Select value={rejectRoute} options={rejectRoutes.map(row => ({ value: row.id, label: row.actionLabel }))} onChange={setRejectRoute} /></Form.Item>}
          <Form.Item label="Rejection reason" required><Input.TextArea rows={3} value={reason} onChange={event => setReason(event.target.value)} /></Form.Item>
        </> : <>
        {terms.approvalStatus && <Typography.Paragraph>{terms.approvalStatus}</Typography.Paragraph>}
        {terms.reviewComment && <Alert showIcon type="warning" message="HR returned these terms" description={terms.reviewComment} style={{ marginBottom: 12 }} />}
        <Typography.Paragraph>Expected CTC: {terms.currency} {Number(terms.expectedCtc || 0).toLocaleString('en-IN')} · Approved limit: {terms.approvedBudget > 0 ? `${terms.currency} ${terms.approvedBudget.toLocaleString('en-IN')}` : 'Not configured'}</Typography.Paragraph>
        <Form.Item label="Negotiation required" extra={terms.negotiationOverride == null ? 'Following the job’s configured budget rule.' : 'Manual choice saved for this application.'}>
          <Space><Switch checked={terms.negotiationOverride ?? (Number(terms.expectedCtc) > terms.approvedBudget && terms.approvedBudget > 0)} onChange={value => setTerms({ ...terms, negotiationOverride: value })} checkedChildren="ON" unCheckedChildren="OFF" />
            <Button type="link" onClick={() => setTerms({ ...terms, negotiationOverride: null })}>Use job rule</Button></Space>
        </Form.Item>
        <Form.Item label={(terms.negotiationOverride ?? (Number(terms.expectedCtc) > terms.approvedBudget && terms.approvedBudget > 0)) ? 'Negotiated annual CTC' : 'Agreed annual CTC'} required>
          <InputNumber min={1} max={1000000000} value={terms.agreedCtc} onChange={value => setTerms({ ...terms, agreedCtc: value ?? undefined })} style={{ width: '100%' }} />
        </Form.Item>
        <Alert type="info" showIcon message="Confirm only after the candidate agrees to these terms." description="After individual terms are confirmed, HR prepares one combined job MoM in MoM & Negotiation. The panel signs that job MoM before HR Division approval. Revised terms need a fresh MoM version and approval." />
        </>}
        {error && <Alert type="error" showIcon message={error} style={{ marginTop: 12 }} />}
      </Form>}
    </Modal></>
}
