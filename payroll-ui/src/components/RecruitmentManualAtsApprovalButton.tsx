import { useState } from 'react'
import { Alert, Button, Checkbox, Input, Modal, Space, Typography } from 'antd'
import { getJsonResult, postJson } from '../services/apiClient'

type Approval = { contextKey: string; approved: boolean; canApprove: boolean; reason: string; reviewer: string; reviewedAtUtc?: string }
export default function RecruitmentManualAtsApprovalButton({ applicationId, approved, onChanged }: {
  applicationId: number; approved?: boolean; onChanged(): void | Promise<void>
}) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [review, setReview] = useState<Approval | null>(null), [reason, setReason] = useState(''), [confirmed, setConfirmed] = useState(false)
  const load = async () => {
    setOpen(true); setBusy(true); setError(''); setReview(null); setReason(''); setConfirmed(false)
    try {
      const result = await getJsonResult<Approval | null>(`/api/recruitment/applications/${applicationId}/manual-ats-approval`, null, { loader: false, toast: false })
      if (result.ok && result.data) setReview(result.data)
      else setError(result.error || 'The manual approval could not be checked. Please reopen this review.')
    } catch { setError('The manual approval could not be checked. Please reopen this review.') }
    finally { setBusy(false) }
  }
  return <>
    <Button size="small" onClick={() => void load()}>{approved ? 'Review manual approval' : 'Approve without ATS'}</Button>
    <Modal open={open} title="Manual review when ATS is unavailable" confirmLoading={busy}
      onCancel={() => { if (!busy) setOpen(false) }} okText={review?.approved ? 'Withdraw manual approval' : 'Approve without ATS'}
      okButtonProps={{ danger: review?.approved, disabled: busy || !review || (!review.canApprove && !review.approved) || reason.trim().length < 15 || (!review.approved && !confirmed) }}
      onOk={async () => {
        if (!review || busy) return
        setBusy(true); setError('')
        try {
          const result = await postJson(`/api/recruitment/applications/${applicationId}/manual-ats-approval`, {
            contextKey: review.contextKey, approve: !review.approved, requirementsReviewed: confirmed, reason: reason.trim(),
          }, null as Approval | null, { toast: false })
          if (!result.ok) { setError(result.error || 'The approval was not saved.'); return }
          setOpen(false); await onChanged()
        } catch { setError('The approval was not confirmed. Refresh the application before retrying.') }
        finally { setBusy(false) }
      }}>
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <Alert showIcon type="warning" message="A manual decision replaces the ATS gate for this application."
          description="Read the uploaded resume and job requirements yourself. Record the supporting evidence and explicitly explain any mandatory requirements you are accepting as exceptions. This does not create or change an ATS score, or skip other pipeline approvals." />
        {error && <Alert type="error" showIcon message={error} />}
        {review?.approved && <Typography.Paragraph>Approved by {review.reviewer}: {review.reason}</Typography.Paragraph>}
        {review && !review.canApprove && !review.approved && <Alert type="info" message="Recruitment administration permission, an attached resume and no current ATS score are required. If a score exists, use Review eligibility and the ATS score override." />}
        {!review?.approved && <Checkbox checked={confirmed} disabled={busy || !review?.canApprove} onChange={event => setConfirmed(event.target.checked)}>
          I reviewed the resume and all mandatory requirements. My reason records the evidence and any explicit eligibility exceptions.
        </Checkbox>}
        <label>Reason and evidence (15 to 800 characters)
          <Input.TextArea aria-label="Manual ATS approval reason" disabled={busy} value={reason} onChange={event => setReason(event.target.value)} maxLength={800} showCount autoSize={{ minRows: 3, maxRows: 6 }} />
        </label>
        <Typography.Text type="secondary">The approval is recorded with your name and date. Resume, candidate or role changes require a fresh review. A new ATS score restores the normal eligibility and cutoff checks.</Typography.Text>
      </Space>
    </Modal>
  </>
}
