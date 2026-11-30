import { useMemo, useState } from 'react'
import { Button, Drawer } from 'antd'
import MailWorkspace from './MailWorkspace'
import { useAuthSession } from './AuthGate'
import { createMailWorkspaceAdapter } from '../services/mailWorkspaceService'
import './RecruitmentOfferMail.css'

export default function RecruitmentMailConversation({ clientId, sourceId, sourceType = 'Roster', candidateName, onClose }: {
  clientId: number; sourceId: number; sourceType?: 'Roster' | 'Offer'; candidateName?: string; onClose: () => void
}) {
  const session = useAuthSession(), [busy, setBusy] = useState(false)
  const adapter = useMemo(() => createMailWorkspaceAdapter({
    basePath: sourceType === 'Roster' ? `/api/recruitment/document-roster/rows/${sourceId}/mailbox` : `/api/recruitment/offers/${sourceId}/mailbox`,
    clientId,
  }), [clientId, sourceId, sourceType])
  return <Drawer open title={candidateName ? `${candidateName} · Mailbox` : 'Email conversation'} className="recruitment-mail-conversation recruitment-mail-workspace" width="min(1480px, 98vw)"
    onClose={() => { if (!busy) onClose() }} closable={!busy} maskClosable={!busy}
    footer={<Button disabled={busy} onClick={onClose}>Close</Button>}>
    <MailWorkspace key={`${session?.user.id}:${clientId}:${sourceType}:${sourceId}`} adapter={adapter}
      scopeKey={`candidate-mail:${session?.user.id}:${clientId}:${sourceType}:${sourceId}`} title={candidateName ? 'Mailbox' : 'Candidate mail'} onBusyChange={setBusy} />
  </Drawer>
}
