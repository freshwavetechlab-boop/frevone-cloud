import { useMemo, useState } from 'react'
import { Alert, Button, Drawer } from 'antd'
import MailWorkspace from './MailWorkspace'
import { createMailWorkspaceAdapter } from '../services/mailWorkspaceService'
import type { IncomingMailNotice } from '../services/incomingMailNotifications'
import { canUseGlobalMailbox } from '../utils/mailboxAccess'
import { useAuthSession } from './AuthGate'

export default function IncomingMailNotificationViewer({ notice, scopeKey, onClose }: { notice: IncomingMailNotice; scopeKey: string; onClose: () => void }) {
  const [busy, setBusy] = useState(false)
  const session = useAuthSession()
  const hasContext = !!(notice.contextType && notice.contextId && notice.clientId)
  const adapter = useMemo(() => createMailWorkspaceAdapter(notice.contextType && notice.contextId && notice.clientId ? {
    basePath: notice.contextType === 'Roster' ? `/api/recruitment/document-roster/rows/${notice.contextId}/mailbox` : `/api/recruitment/offers/${notice.contextId}/mailbox`,
    clientId: notice.clientId,
  } : {}), [notice.contextType, notice.contextId, notice.clientId])
  return <Drawer open title="Incoming email" className="mail-workspace-drawer" width="min(1480px, 98vw)" onClose={() => { if (!busy) onClose() }}
    closable={!busy} maskClosable={!busy} footer={<Button disabled={busy} onClick={onClose}>Close</Button>}>
    {hasContext || canUseGlobalMailbox(session?.user) ? <MailWorkspace adapter={adapter} scopeKey={`${scopeKey}:incoming:${notice.id}`} title="Mailbox" initialMessage={{ source: 'Incoming', id: notice.id }} onBusyChange={setBusy} />
      : <Alert type="error" showIcon message="This email is outside your current mailbox access. Refresh notifications to retry." />}
  </Drawer>
}
