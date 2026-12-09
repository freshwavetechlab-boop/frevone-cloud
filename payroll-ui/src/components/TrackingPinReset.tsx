import { useEffect, useState } from 'react'
import { Alert, Button, Form, Input, Space } from 'antd'
import { confirmTrackingPinReset, requestTrackingPinReset, type TrackingPinResetChallenge } from '../services/recruitmentOrchestrationService'

export default function TrackingPinReset({ slug, initialApplicationCode, onBack, onReset }: {
  slug: string; initialApplicationCode: string; onBack(): void; onReset(applicationCode: string): void
}) {
  const [applicationCode, setApplicationCode] = useState(initialApplicationCode), [email, setEmail] = useState('')
  const [challenge, setChallenge] = useState<TrackingPinResetChallenge | null>(null)
  const [code, setCode] = useState(''), [newPin, setNewPin] = useState(''), [confirmPin, setConfirmPin] = useState('')
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [remaining, setRemaining] = useState(0)
  useEffect(() => {
    if (remaining <= 0) return
    const timer = window.setTimeout(() => setRemaining(value => Math.max(0, value - 1)), 1000)
    return () => window.clearTimeout(timer)
  }, [remaining])
  const requestCode = async () => {
    if (busy) return
    setBusy(true); setError('')
    try {
      const result = await requestTrackingPinReset(slug, applicationCode.trim(), email.trim())
      if (!result.ok || !result.data) { setError(result.error || 'Unable to request a reset code. Please try again later.'); return }
      setChallenge(result.data); setRemaining(result.data.resendAfterSeconds); setCode(''); setNewPin(''); setConfirmPin('')
    } catch { setError('Unable to request a reset code. Please try again later.') }
    finally { setBusy(false) }
  }
  const reset = async () => {
    if (busy || !challenge) return
    if (!/^[0-9]{6}$/.test(code) || !/^[0-9]{6}$/.test(newPin)) { setError('Enter the 6-digit email code and a new 6-digit PIN.'); return }
    if (newPin !== confirmPin) { setError('The new PIN and confirmation must match.'); return }
    setBusy(true); setError('')
    try {
      const result = await confirmTrackingPinReset(slug, challenge.resetToken, code, newPin, confirmPin)
      if (!result.ok) { setError(result.error || 'Your PIN could not be reset. Please request a new code.'); return }
      setCode(''); setNewPin(''); setConfirmPin(''); onReset(applicationCode.trim().toUpperCase())
    } catch { setError('Your PIN could not be reset. Please try again.') }
    finally { setBusy(false) }
  }
  const digits = (value: string) => value.replace(/[^0-9]/g, '').slice(0, 6)
  return <Form layout="vertical" onFinish={() => void (challenge ? reset() : requestCode())}>
    <Alert showIcon type="info" message="Reset your tracking PIN" description={challenge ? challenge.message : 'Enter your APP reference and the email address used for this application. We will send a reset code if they match.'} style={{ marginBottom: 16 }} />
    <Form.Item label="Application reference" required><Input aria-label="Reset application reference" disabled={busy || !!challenge} value={applicationCode} maxLength={80} onChange={event => setApplicationCode(event.target.value.toUpperCase())} autoComplete="off" /></Form.Item>
    <Form.Item label="Registered email" required><Input aria-label="Registered email for PIN reset" type="email" disabled={busy || !!challenge} value={email} maxLength={190} onChange={event => setEmail(event.target.value)} autoComplete="email" /></Form.Item>
    {challenge && <>
      <Form.Item label="Email reset code" required extra="Valid for 10 minutes. This code is separate from your new tracking PIN."><Input aria-label="Email reset code" value={code} onChange={event => setCode(digits(event.target.value))} inputMode="numeric" autoComplete="one-time-code" maxLength={6} disabled={busy} /></Form.Item>
      <Form.Item label="New tracking PIN" required><Input.Password aria-label="New tracking PIN" value={newPin} onChange={event => setNewPin(digits(event.target.value))} inputMode="numeric" autoComplete="new-password" maxLength={6} disabled={busy} /></Form.Item>
      <Form.Item label="Confirm new PIN" required extra="This PIN will replace your old PIN for applications with this employer. Previous tracking sessions will be signed out."><Input.Password aria-label="Confirm new tracking PIN" value={confirmPin} onChange={event => setConfirmPin(digits(event.target.value))} inputMode="numeric" autoComplete="new-password" maxLength={6} disabled={busy} /></Form.Item>
    </>}
    {error && <Alert showIcon type="error" message={error} style={{ marginBottom: 16 }} />}
    <Space direction="vertical" style={{ width: '100%' }}>
      <Button block type="primary" htmlType="submit" loading={busy} disabled={challenge ? code.length !== 6 || newPin.length !== 6 || confirmPin.length !== 6 : !applicationCode.trim() || !email.trim()}>{challenge ? 'Reset tracking PIN' : 'Send reset code'}</Button>
      {challenge && <Space wrap>
        <Button type="link" disabled={busy || remaining > 0} onClick={() => void requestCode()}>{remaining > 0 ? `Resend code in ${remaining}s` : 'Resend reset code'}</Button>
        <Button type="link" disabled={busy} onClick={() => { setChallenge(null); setCode(''); setNewPin(''); setConfirmPin(''); setError('') }}>Change reference or email</Button>
      </Space>}
      <Button block disabled={busy} onClick={onBack}>Back to tracking sign-in</Button>
    </Space>
  </Form>
}
