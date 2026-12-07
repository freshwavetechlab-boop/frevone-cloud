import RecruitmentDeleteConfirm from './RecruitmentDeleteConfirm'
import { useRef, useState } from 'react'
import { Button } from 'antd'
import { DeleteOutlined } from '@ant-design/icons'
import { useAuthSession } from './AuthGate'
import { useToast } from './ToastProvider'
import { deleteJson } from '../services/apiClient'
import { canHardDeleteRecruitmentOffers, offerDeletionPath, type OfferDeletionTarget } from '../utils/recruitmentOfferDeletion'

export default function RecruitmentOfferDeleteAction({ target, name, reference, disabled = false, onDeleted, onBusyChange }: {
  target: OfferDeletionTarget; name: string; reference: string; disabled?: boolean; onDeleted: () => Promise<void>; onBusyChange?: (busy: boolean) => void
}) {
  const session = useAuthSession(), toast = useToast()
  const [busy, setBusy] = useState(false), pending = useRef(false)
  if (!canHardDeleteRecruitmentOffers(session?.user)) return null
  const remove = async () => {
    if (pending.current || disabled) return
    pending.current = true; setBusy(true); onBusyChange?.(true)
    try {
      const response = await deleteJson(offerDeletionPath(target), null, { toast: false, loader: false })
      if (!response.ok) throw new Error(response.error || 'Unable to permanently delete this offer.')
      toast('Offer permanently deleted.', 'success')
      window.dispatchEvent(new Event('recruitment:roster-changed'))
      await onDeleted()
    }
    finally { pending.current = false; setBusy(false); onBusyChange?.(false) }
  }
  return <RecruitmentDeleteConfirm kind={target.sourceType === 'Roster' ? 'roster-offers' : 'offers'} recordId={target.sourceId} reference={name + ' - ' + reference} title="Permanently delete this offer?" disabled={disabled || busy} onConfirm={remove}>
    <Button size="small" danger icon={<DeleteOutlined />} disabled={disabled} loading={busy} aria-label={`Hard delete ${reference}`}>Hard delete</Button>
  </RecruitmentDeleteConfirm>
}
