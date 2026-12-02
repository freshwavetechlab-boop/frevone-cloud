import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Drawer, Space, Tag } from 'antd'
import { SendOutlined } from '@ant-design/icons'
import type { Employee } from '../types/payroll'
import { createMailWorkspaceAdapter } from '../services/mailWorkspaceService'
import { getEmployeeEssLinkDelivery, sendEmployeeCompletion, type EssLinkDelivery } from '../services/employeeProfileCompletionService'
import MailWorkspace from './MailWorkspace'
import { useAuthSession } from './AuthGate'

const statusLabel = {
  'Not sent': 'ESS link not sent', Queued: 'ESS link queued', Sent: 'ESS link sent', Failed: 'ESS link failed',
}

export default function EmployeeMailConversation({ employee, canSend, eligible, reason, onClose }: {
  employee: Employee; canSend: boolean; eligible: boolean; reason: string; onClose: () => void
}) {
  const session = useAuthSession()
  const { id, clientId } = employee
  const adapter = useMemo(() => createMailWorkspaceAdapter({ basePath: `/api/employees/${id}/mailbox`, clientId }), [id, clientId])
  const [delivery, setDelivery] = useState<EssLinkDelivery | null>(null)
  const [statusError, setStatusError] = useState(''), [sendError, setSendError] = useState('')
  const [sending, setSending] = useState(false), [mailBusy, setMailBusy] = useState(false)
  const [statusRevision, retryStatus] = useState(0), [mailRevision, refreshMail] = useState(0)
  const lastStatus = useRef<EssLinkDelivery['status'] | undefined>(undefined)
  const requestId = useRef('')
  const inFlight = useRef(false)
  const busy = sending || mailBusy

  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined
    setStatusError('')
    const poll = async () => {
      const result = await getEmployeeEssLinkDelivery(clientId, id, controller.signal)
      if (controller.signal.aborted) return
      if (!result.ok || !result.data) {
        setStatusError(result.error || 'ESS link status is unavailable.'); return
      }
      const next = result.data
      if (lastStatus.current && lastStatus.current !== next.status) refreshMail(value => value + 1)
      lastStatus.current = next.status
      setDelivery(next)
      if (next.status === 'Queued') timer = window.setTimeout(() => void poll(), 3000)
    }
    void poll()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [clientId, id, statusRevision])

  const send = async () => {
    if (!canSend || !eligible || !delivery || delivery.status === 'Queued' || statusError || inFlight.current) return
    inFlight.current = true; setSending(true); setSendError('')
    requestId.current ||= crypto.randomUUID()
    try {
      const result = await sendEmployeeCompletion({ clientId, employeeIds: [id], idempotencyKey: requestId.current })
      if (!result.ok || !result.data) { setSendError(result.error || 'The ESS link could not be queued.'); return }
      requestId.current = ''
      lastStatus.current = 'Queued'
      setDelivery({ status: 'Queued', sentAtUtc: null })
      refreshMail(value => value + 1)
      retryStatus(value => value + 1)
    } finally { inFlight.current = false; setSending(false) }
  }

  const name = `${employee.firstName} ${employee.lastName}`.trim() || employee.employeeCode
  const status = delivery?.status
  const sendLabel = status === 'Sent' || status === 'Failed' ? 'Resend ESS link' : 'Send ESS link'
  return <Drawer open title={`${name} · Mailbox`} className="mail-workspace-drawer employee-mail-workspace-drawer" width="min(1480px, 98vw)"
    onClose={() => { if (!busy) onClose() }} closable={!busy} maskClosable={!busy} keyboard={!busy}
    footer={<div className="employee-mail-footer">{(sendError || statusError) && <Alert type="error" showIcon message={sendError || statusError}
      action={statusError ? <Button size="small" onClick={() => retryStatus(value => value + 1)}>Retry status</Button> : undefined} />}
      <div className="employee-mail-footer-actions"><Space wrap>
        {status && <Tag color={status === 'Sent' ? 'green' : status === 'Queued' ? 'processing' : status === 'Failed' ? 'red' : undefined}
          title={delivery?.sentAtUtc ? new Date(delivery.sentAtUtc).toLocaleString() : undefined}>{statusLabel[status]}</Tag>}
        {canSend && <Button icon={<SendOutlined aria-hidden />} aria-label={sendLabel} loading={sending} disabled={!eligible || !status || status === 'Queued' || !!statusError}
          title={!eligible ? reason : employee.workEmail} onClick={() => void send()}>{sendLabel}</Button>}
      </Space><Button disabled={busy} onClick={onClose}>Close</Button></div>
    </div>}>
    <MailWorkspace adapter={adapter} scopeKey={`employee-mail:${session?.user.id}:${clientId}:${id}`} title="Mailbox" composeModes={[]}
      refreshKey={mailRevision} onBusyChange={setMailBusy} />
  </Drawer>
}
