import { useState } from 'react'
import { Alert, Button, Input, Modal, Space, Typography } from 'antd'
import { getJsonResult, postJson } from '../services/apiClient'

type Approval = { contextKey: string; approved: boolean; canApprove: boolean; reason: string; reviewer: string; reviewedAtUtc?: string }
export default function RecruitmentManualAtsApprovalButton({ applicationId, approved, onChanged, prominent = false }: {
  applicationId: number; approved?: boolean; prominent?: boolean; onChanged(): void | Promise<void>
}) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [review, setReview] = useState<Approval | null>(null), [reason, setReason] = useState(''), [confirmed, setConfirmed] = useState(true)
  const load = async () => {
    setOpen(true); setBusy(true); setError(''); setReview(null); setReason(''); setConfirmed(true)
    try {
      const result = await getJsonResult<Approval | null>(`/api/recruitment/applications/${applicationId}/manual-ats-approval`, null, { loader: false, toast: false })
      if (result.ok && result.data) setReview(result.data)
      else setError(result.error || 'The manual approval could not be checked. Please reopen this review.')
    } catch { setError('The manual approval could not be checked. Please reopen this review.') }
    finally { setBusy(false) }
  }
  return <>
    <Button type={prominent ? "primary" : "default"} size={prominent ? "middle" : "small"} aria-label="Override ATS and eligibility" onClick={() => void load()}>{approved ? 'Review ATS override' : 'Override ATS'}</Button>
    <Modal open={open} title="Override ATS and eligibility" confirmLoading={busy}
      onCancel={() => { if (!busy) setOpen(false) }} okText={review?.approved ? 'Withdraw ATS override' : 'Override ATS'}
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
        <Alert showIcon type="warning" message="This override clears all ATS and eligibility blockers for this application."
          description="Enter your review remarks to approve progression without reviewing individual requirements. The original ATS score and evidence are retained. Other pipeline approvals still apply." />
        {error && <Alert type="error" showIcon message={error} />}
        {review?.approved && <Typography.Paragraph>Approved by {review.reviewer}: {review.reason}</Typography.Paragraph>}
        {review && !review.canApprove && !review.approved && <Alert type="info" message="Recruitment administration permission and an attached resume are required." />}
        <label>Reason and evidence (15 to 800 characters)
          <Input.TextArea aria-label="Manual ATS approval reason" disabled={busy} value={reason} onChange={event => setReason(event.target.value)} maxLength={800} showCount autoSize={{ minRows: 3, maxRows: 6 }} />
        </label>
        <Typography.Text type="secondary">The approval is recorded with your name and date. Resume, candidate or role changes require a fresh review. The override remains active until withdrawn or the resume, candidate or role changes.</Typography.Text>
      </Space>
    </Modal>
  </>
}
