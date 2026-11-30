import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { completeEssActivation, EssActivationRequestError, lookupEssRegisteredEmail, requestEssActivation, verifyEssActivation } from '../services/essApi'
import './EssEmailActivation.css'

export type EssActivationMode = 'activate' | 'lookup'
type Step = 'email' | 'code' | 'password' | 'lookup'
export function EssEmailActivation({ initialMode, initialEmail = '', onCancel, onComplete, onActivate }: {
  initialMode: EssActivationMode; initialEmail?: string; onCancel: () => void; onComplete: (loginId: string, message: string) => void; onActivate?: () => void
}) {
  const [step, setStep] = useState<Step>(initialMode === 'lookup' ? 'lookup' : 'email')
  const [email, setEmail] = useState(initialEmail), [code, setCode] = useState('')
  const [challenge, setChallenge] = useState(''), [grant, setGrant] = useState('')
  const [password, setPassword] = useState(''), [confirmation, setConfirmation] = useState(''), [showPassword, setShowPassword] = useState(false)
  const [identifierType, setIdentifierType] = useState<'EmployeeCode' | 'Aadhaar'>('EmployeeCode'), [identifier, setIdentifier] = useState('')
  const [maskedEmail, setMaskedEmail] = useState(''), [notice, setNotice] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [resendAt, setResendAt] = useState(0), [now, setNow] = useState(Date.now)
  const generation = useRef(0), pending = useRef<AbortController | null>(null)
  useEffect(() => () => { generation.current++; pending.current?.abort() }, [])
  useEffect(() => {
    if (!resendAt) return
    const timer = window.setInterval(() => {
      const value = Date.now(); setNow(value)
      if (value >= resendAt) window.clearInterval(timer)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [resendAt])
  const remaining = Math.max(0, Math.ceil((resendAt - now) / 1000))
  const run = async <T,>(request: (signal: AbortSignal) => Promise<T>, accepted: (result: T) => void, rejected?: (error: unknown) => void) => {
    if (busy || pending.current) return
    const version = ++generation.current
    const controller = new AbortController(); pending.current = controller
    const timeout = window.setTimeout(() => controller.abort(), 45000)
    setBusy(true); setError('')
    try {
      const result = await request(controller.signal)
      if (version === generation.current) accepted(result)
    } catch (exception) {
      if (version === generation.current) {
        rejected?.(exception)
        setError(controller.signal.aborted ? 'The request took too long. Please try again.' : exception instanceof Error ? exception.message : 'Unable to continue. Please try again.')
      }
    } finally {
      window.clearTimeout(timeout)
      if (version === generation.current) { pending.current = null; setBusy(false) }
    }
  }
  const clearVerification = () => {
    setChallenge(''); setGrant(''); setCode(''); setPassword(''); setConfirmation(''); setShowPassword(false)
    setNotice(''); setStep('email')
  }
  const changeEmail = () => {
    clearVerification(); setError(''); setMaskedEmail(''); setIdentifier(''); setResendAt(0)
  }
  const sendCode = async () => {
    const address = email.trim()
    if (!address) { setError('Enter your registered email address.'); return }
    await run(signal => requestEssActivation(address, signal), response => {
      if (response?.codeSent !== true || typeof response.challengeToken !== 'string' || !response.challengeToken.trim()) {
        clearVerification(); setError('Verification code was not confirmed as sent. Please try again or contact HR.'); return
      }
      setEmail(address); setChallenge(response.challengeToken); setGrant(''); setCode(''); setPassword(''); setConfirmation('')
      const timestamp = Date.now(); setNow(timestamp); setResendAt(timestamp + Math.max(1, response.retryAfterSeconds || 60) * 1000)
      setNotice(response.message || 'Verification code sent. Check your inbox and spam folder.')
      setStep('code')
    }, exception => {
      if (exception instanceof EssActivationRequestError && exception.status === 429) {
        const timestamp = Date.now(); setNow(timestamp); setResendAt(timestamp + Math.max(1, exception.retryAfterSeconds || 60) * 1000)
        return
      }
      // A resend may have replaced the old challenge before delivery failed.
      clearVerification(); setResendAt(0)
    })
  }
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    if (step === 'email') { await sendCode(); return }
    if (step === 'code') {
      if (!/^\d{6}$/.test(code)) { setError('Enter the 6-digit verification code.'); return }
      await run(signal => verifyEssActivation(challenge, code, signal), response => {
        if (!response.resetToken) { setError('Unable to verify this code. Request a new code and try again.'); return }
        setGrant(response.resetToken); setChallenge(''); setCode(''); setNotice('Email verified. Create your ESS password.'); setStep('password')
      })
      return
    }
    if (step === 'password') {
      if (password.trim().length < 8) { setError('New password must be at least 8 characters.'); return }
      if (password !== confirmation) { setError('New password and confirmation do not match.'); return }
      await run(signal => completeEssActivation(grant, password, signal), response => {
        if (!response.loginId) { setError('Unable to finish account setup. Please try again.'); return }
        setGrant(''); setPassword(''); setConfirmation(''); setCode(''); setShowPassword(false)
        onComplete(response.loginId, response.message || 'Your password is ready. Sign in with your login ID and new password.')
      })
      return
    }
    const value = identifier.trim()
    if (!value || identifierType === 'Aadhaar' && !/^\d{12}$/.test(value)) { setError(identifierType === 'Aadhaar' ? 'Enter your 12-digit Aadhaar number.' : 'Enter your employee ID.'); return }
    await run(signal => lookupEssRegisteredEmail(identifierType, value, signal), response => {
      setIdentifier(''); setMaskedEmail(response.maskedEmail || ''); setNotice(response.message || 'Contact HR if your registered email is unavailable.')
    })
  }
  const activeStep = step === 'email' ? 0 : step === 'code' ? 1 : 2
  return <section className="ess-email-activation" aria-label={step === 'lookup' ? 'Know your registered email' : 'Activate ESS account'}>
    {step !== 'lookup' && <ol className="ess-activation-steps" aria-label="Account activation steps">{['Email', 'Verify', 'Password'].map((title, index) => <li className={index === activeStep ? 'is-active' : index < activeStep ? 'is-complete' : ''} aria-current={index === activeStep ? 'step' : undefined} key={title}><b>{index + 1}</b><span>{title}</span></li>)}</ol>}
    <form onSubmit={event => void submit(event)} aria-busy={busy}>
      {step === 'email' && <>
        <label htmlFor="ess-activation-email"><span>Registered email address</span><input id="ess-activation-email" type="email" autoComplete="email" value={email} maxLength={254} disabled={busy} onChange={event => setEmail(event.target.value)} placeholder="Enter the email registered with HR" autoFocus required /></label>
        <p className="ess-activation-help">Available to existing employees and users whose ESS access is already enabled.</p>
      </>}
      {step === 'code' && <>
        <div className="ess-activation-email-reference"><span>Verification email</span><strong>{email}</strong></div>
        <label htmlFor="ess-activation-code"><span>Verification code</span><input className="ess-activation-code" id="ess-activation-code" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} disabled={busy} onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="6-digit code" autoFocus required /></label>
      </>}
      {step === 'password' && <>
        <label htmlFor="ess-activation-password"><span>New password</span><div className="ess-password-field"><input id="ess-activation-password" type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={password} disabled={busy} minLength={8} maxLength={256} onChange={event => setPassword(event.target.value)} autoFocus required /><button type="button" disabled={busy} aria-label={showPassword ? 'Hide new password' : 'Show new password'} onClick={() => setShowPassword(current => !current)}>{showPassword ? 'Hide' : 'Show'}</button></div></label>
        <label htmlFor="ess-activation-confirm"><span>Confirm new password</span><input id="ess-activation-confirm" type="password" autoComplete="new-password" value={confirmation} disabled={busy} minLength={8} maxLength={256} onChange={event => setConfirmation(event.target.value)} required /></label>
        <p className="ess-activation-help">Use at least 8 characters.</p>
      </>}
      {step === 'lookup' && <>
        <label htmlFor="ess-email-lookup-type"><span>Find registered email using</span><select id="ess-email-lookup-type" value={identifierType} disabled={busy} onChange={event => { setIdentifierType(event.target.value as typeof identifierType); setIdentifier(''); setMaskedEmail(''); setNotice(''); setError('') }}><option value="EmployeeCode">Employee ID</option><option value="Aadhaar">Aadhaar number</option></select></label>
        <label htmlFor="ess-email-lookup-id"><span>{identifierType === 'Aadhaar' ? 'Aadhaar number' : 'Employee ID'}</span><input id="ess-email-lookup-id" type={identifierType === 'Aadhaar' ? 'password' : 'text'} inputMode={identifierType === 'Aadhaar' ? 'numeric' : 'text'} autoComplete="off" value={identifier} disabled={busy} maxLength={identifierType === 'Aadhaar' ? 12 : 100} onChange={event => { setIdentifier(identifierType === 'Aadhaar' ? event.target.value.replace(/\D/g, '').slice(0, 12) : event.target.value); setMaskedEmail(''); setNotice('') }} placeholder={identifierType === 'Aadhaar' ? 'Enter your 12-digit Aadhaar' : 'Enter your employee ID'} autoFocus required /></label>
        <p className="ess-activation-help">For privacy, only a masked email hint is shown. You will still verify the full email address to set a password.</p>
      </>}
      {notice && <div className="ess-activation-notice" role="status">{maskedEmail && <strong>{maskedEmail}</strong>}<span>{notice}</span></div>}
      {error && <p className="form-error ess-activation-error" role="alert">{error}</p>}
      <button className="ess-activation-primary" type="submit" disabled={busy}>{busy ? 'Please wait...' : step === 'email' ? 'Send verification code' : step === 'code' ? 'Verify email' : step === 'password' ? 'Set password' : 'Find registered email'}</button>
      <div className="ess-activation-links">
        {step === 'code' && <button type="button" disabled={busy || remaining > 0} onClick={() => void sendCode()}>{remaining > 0 ? `Resend in ${remaining}s` : 'Resend code'}</button>}
        {(step === 'code' || step === 'password') && <button type="button" disabled={busy} onClick={changeEmail}>Change email</button>}
        {step === 'lookup' && <button type="button" disabled={busy} onClick={onActivate || changeEmail}>Continue with email</button>}
        <button type="button" disabled={busy} onClick={onCancel}>Back to sign in</button>
      </div>
    </form>
  </section>
}
