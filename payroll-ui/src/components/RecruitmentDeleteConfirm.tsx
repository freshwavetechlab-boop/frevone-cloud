import { cloneElement, isValidElement, useEffect, useRef, useState, type ComponentProps, type ReactNode, type MouseEventHandler } from 'react'
import { Alert, Button, Checkbox, Modal, Spin, Tooltip } from 'antd'
import { DeleteOutlined } from '@ant-design/icons'
import type { Popconfirm } from 'antd'
import { getRecruitmentDeletionReview, canConfirmRecruitmentDeletion, type RecruitmentDeletionKind, type RecruitmentDeletionReview } from '../services/recruitmentDeletionReview'

export function RecruitmentDeleteUnavailable({ reason = 'Delete requires Settings administrator permission (settings.manage). Ask an administrator to review this record.' }: { reason?: string }) {
  return <Tooltip title={reason}><span title={reason} className="recruitment-delete-unavailable"><Button danger size="small" disabled icon={<DeleteOutlined />} aria-label="Delete unavailable">Delete</Button></span></Tooltip>
}

type Props = Omit<ComponentProps<typeof Popconfirm>, 'onConfirm' | 'children' | 'title'> & {
  kind: RecruitmentDeletionKind; recordId: number; reference?: string; title?: ReactNode; children: ReactNode
  onConfirm: () => void | Promise<unknown>
}
export default function RecruitmentDeleteConfirm({ kind, recordId, reference, title = 'Delete this record?', children, onConfirm, disabled }: Props) {
  const [open, setOpen] = useState(false), [loading, setLoading] = useState(false), [saving, setSaving] = useState(false)
  const [review, setReview] = useState<RecruitmentDeletionReview | null>(null), [error, setError] = useState(''), [acknowledged, setAcknowledged] = useState(false)
  const generation = useRef(0), pending = useRef(false), controller = useRef<AbortController | null>(null)
  useEffect(() => {
    ++generation.current; controller.current?.abort(); pending.current = false; setLoading(false); setSaving(false); setOpen(false); setReview(null); setAcknowledged(false); setError('')
    return () => { ++generation.current; controller.current?.abort() }
  }, [kind, recordId])
  const load = async () => {
    const token = ++generation.current
    controller.current?.abort(); controller.current = new AbortController()
    setLoading(true); setReview(null); setError(''); setAcknowledged(false)
    const result = await getRecruitmentDeletionReview(kind, recordId, controller.current.signal)
    if (token !== generation.current) return
    setLoading(false)
    if (!result.ok || !result.data) setError(result.error || 'Dependency review could not be loaded. Retry before deleting.')
    else setReview(result.data)
  }
  const confirm = async () => {
    if (pending.current || !canConfirmRecruitmentDeletion(review, acknowledged, loading || saving)) return
    pending.current = true; setSaving(true); setError('')
    const token = generation.current
    try {
      const result = await onConfirm()
      // Also support callbacks which return an ApiResult directly.
      if (result && typeof result === 'object' && 'ok' in result && !result.ok)
        throw new Error('error' in result ? String(result.error) : 'Deletion failed. Refresh the dependency review.')
      if (token === generation.current) setOpen(false)
    } catch (failure) {
      if (token === generation.current) {
        setError(failure instanceof Error ? failure.message : 'Deletion failed. Retry the dependency review.')
        setReview(null); setAcknowledged(false)
      }
    } finally { if (token === generation.current) { pending.current = false; setSaving(false) } }
  }
  const trigger: MouseEventHandler = event => {
    event.stopPropagation()
    if (!disabled && !open && !pending.current) { setOpen(true); void load() }
  }
  return <span className="recruitment-delete-control" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
    {isValidElement<{ onClick?: MouseEventHandler }>(children) ? cloneElement(children, { onClick: event => {
      children.props.onClick?.(event); trigger(event)
    } }) : <span onClick={trigger}>{children}</span>}
    <Modal title={title} open={open} width={620} onCancel={() => {
      if (pending.current) return
      ++generation.current; controller.current?.abort(); setOpen(false)
    }} onOk={() => void confirm()} okText="Delete permanently" okButtonProps={{ danger: true, disabled: !canConfirmRecruitmentDeletion(review, acknowledged, loading || saving) }}
      confirmLoading={saving} cancelButtonProps={{ disabled: saving }} closable={!saving} maskClosable={!saving}>
      <p>{reference || `${kind} #${recordId}`}</p>
      {loading && <Spin tip="Checking dependencies…"><div style={{ minHeight: 64 }} /></Spin>}
      {error && <Alert type="error" showIcon message="Deletion could not proceed" description={error} />}
      {!loading && !review && <Button disabled={saving} onClick={() => void load()}>Retry dependency review</Button>}
      {review && <>
        <Alert type={review.canDelete ? 'warning' : 'error'} showIcon message={review.canDelete ? 'Permanent deletion' : 'Linked records prevent deletion'} description={review.warning} />
        {review.blockers.length > 0 && <ul className="recruitment-delete-blockers">{review.blockers.map((blocker, index) => <li key={index}>
          <strong>{blocker.count} {blocker.label}</strong><p>{blocker.remedy}</p><a href={blocker.href}>Review linked records</a>
        </li>)}</ul>}
        {review.canDelete && <Checkbox style={{ marginTop: 16 }} checked={acknowledged} disabled={saving} onChange={event => setAcknowledged(event.target.checked)}>I understand this deletion cannot be undone.</Checkbox>}
      </>}
    </Modal>
  </span>
}
