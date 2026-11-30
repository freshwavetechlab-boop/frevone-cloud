import { useState } from 'react'
import { Alert, Button, Col, Divider, Form, Input, InputNumber, Row, Space, Switch, Tag } from 'antd'
import { ApiOutlined } from '@ant-design/icons'
import { runImapAction, reconcileMailDelivery } from '../services/notificationService'
import type { NotificationSmtpSetting } from '../types/payroll'
import MailWorkspace from './MailWorkspace'
import { globalMailWorkspaceAdapter } from '../services/mailWorkspaceService'
import { useAuthSession } from './AuthGate'
import { canUseGlobalMailbox } from '../utils/mailboxAccess'

export function NotificationImapFields({ smtp, setSmtp }: { smtp: NotificationSmtpSetting; setSmtp: (value: NotificationSmtpSetting) => void }) {
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState('')
  const [failed, setFailed] = useState(false)
  const lastSync = smtp.imapLastSyncAt ? new Date(/[zZ]$|[+-]\d\d:\d\d$/.test(smtp.imapLastSyncAt) ? smtp.imapLastSyncAt : `${smtp.imapLastSyncAt}Z`).toLocaleString('en-IN') : 'Not synced yet'
  const test = async () => {
    setTesting(true); setResult(''); setFailed(false)
    try { const response = await runImapAction('test'); setFailed(!response.ok); setResult(response.ok ? response.data.message : response.error || 'Unable to connect. Check the saved IMAP host, port, folder and email credentials.') }
    catch (failure) { setFailed(true); setResult(failure instanceof Error ? failure.message : 'The IMAP connection could not be tested.') }
    finally { setTesting(false) }
  }
  return <>
    <Divider orientation="left">Incoming mail / IMAP</Divider>
    <Row gutter={[14, 4]}>
      <Col xs={24} md={6}><Form.Item label="Enable incoming mail"><Switch checked={smtp.imapEnabled ?? false} onChange={imapEnabled => setSmtp({ ...smtp, imapEnabled })} /></Form.Item></Col>
      <Col xs={24} md={8}><Form.Item label="IMAP host"><Input value={smtp.imapHost ?? 'imap.hostinger.com'} onChange={event => setSmtp({ ...smtp, imapHost: event.target.value })} /></Form.Item></Col>
      <Col xs={12} md={4}><Form.Item label="IMAP port"><InputNumber min={1} max={65535} value={smtp.imapPort ?? 993} onChange={value => setSmtp({ ...smtp, imapPort: value ?? 993 })} /></Form.Item></Col>
      <Col xs={12} md={6}><Form.Item label="Mailbox folder"><Input value={smtp.imapFolder ?? 'INBOX'} onChange={event => setSmtp({ ...smtp, imapFolder: event.target.value })} /></Form.Item></Col>
    </Row>
    <p>Uses the SMTP username and password above over a secure TLS connection. Save email settings before testing. New mail syncs every minute while background workers are enabled; each Message-ID is processed once. Mailbox read flags remain unchanged.</p>
    <Space wrap><Tag color={smtp.imapEnabled ? 'green' : 'default'}>{smtp.imapEnabled ? 'Incoming mail enabled' : 'Incoming mail disabled'}</Tag><Tag>Last sync: {lastSync}</Tag><Button icon={<ApiOutlined />} loading={testing} onClick={() => void test()}>Test saved IMAP connection</Button></Space>
    {result && <Alert style={{ marginTop: 12 }} type={failed ? 'error' : 'success'} showIcon message={result} />}
    {smtp.imapLastError && <Alert style={{ marginTop: 12 }} type="error" showIcon message="Last incoming mail sync failed" description={smtp.imapLastError} />}
  </>
}

export default function NotificationIncomingMailPanel({ smtp, onSynced }: { smtp: NotificationSmtpSetting; onSynced: () => void }) {
  const session = useAuthSession()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('')
  const [failed, setFailed] = useState(false)
  const [reportSince, setReportSince] = useState(() => new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10))
  const reconcile = async () => {
    setBusy(true); setResult(''); setFailed(false)
    try {
      const response = await reconcileMailDelivery(reportSince)
      if (response.ok) { setResult(`${response.data.updated} delivery report(s) matched; ${response.data.unmatched} need review; ${response.data.skipped} already processed.`); onSynced() }
      else { setFailed(true); setResult(response.error || 'Unable to check delivery reports.') }
    } catch (failure) { setFailed(true); setResult(failure instanceof Error ? failure.message : 'Unable to check delivery reports.')
    } finally { setBusy(false) }
  }
  if (!canUseGlobalMailbox(session?.user)) return <Alert type="info" showIcon message="Company mailbox access requires an unrestricted email administrator account." />
  return <>
    <div className="notification-mail-workspace"><MailWorkspace adapter={globalMailWorkspaceAdapter} scopeKey={`company-mailbox:${session?.user.id}`} title="Mailbox" /></div>
    <Divider />
    <Space wrap style={{ marginBottom: 12 }}><Input aria-label="Delivery reports from date" type="date" value={reportSince} onChange={event => setReportSince(event.target.value)} style={{ width: 165 }} /><Button loading={busy} disabled={!smtp.imapEnabled || !reportSince} onClick={() => void reconcile()}>Check payslip delivery reports</Button></Space>
    {result && <Alert type={failed ? 'error' : 'success'} showIcon message={result} />}
  </>
}
