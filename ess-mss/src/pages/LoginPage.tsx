import { useEffect, useRef, useState } from 'react'
import type { OrganizationBrand, User } from '../types'
import { EssSessionConflictError, login, organizationBrand, setToken } from '../services/essApi'
import type { EssSessionConflict as SessionConflict } from '../services/essApi'
import { PwaInstallControl } from '../components/PwaInstallControl'
import { EssEmailActivation, type EssActivationMode } from '../components/EssEmailActivation'
import { EssSessionConflict } from '../components/EssSessionConflict'

export function LoginPage({ onLogin, sessionNotice = '' }: { onLogin: (user: User) => void; sessionNotice?: string }) {
  const [email, setEmail] = useState(''), [password, setPassword] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false), [showPassword, setShowPassword] = useState(false)
  const [organization, setOrganization] = useState<OrganizationBrand | null>(null)
  const [activationMode, setActivationMode] = useState<EssActivationMode | null>(null), [activationSuccess, setActivationSuccess] = useState('')
  const [conflict, setConflict] = useState<SessionConflict | null>(null)
  const attempt = useRef<AbortController | null>(null), generation = useRef(0)
  useEffect(() => { void organizationBrand().then(setOrganization).catch(() => undefined) }, [])
  useEffect(() => () => { generation.current++; attempt.current?.abort() }, [])
  const signIn = async (terminateExistingSession = false) => {
    if (attempt.current || terminateExistingSession && !conflict) return
    const controller = new AbortController(), version = ++generation.current
    attempt.current = controller
    const timeout = window.setTimeout(() => controller.abort(), 45000)
    setBusy(true); setError('')
    try {
      const data = await login(email, password, { terminateExistingSession,
        sessionConflictToken: terminateExistingSession ? conflict?.sessionConflictToken : undefined, signal: controller.signal })
      if (version !== generation.current) return
      if (!data.token || !data.user) throw new Error('Unable to finish signing in. Please try again.')
      setToken(data.token); setPassword(''); setConflict(null); setShowPassword(false); onLogin(data.user)
    } catch (exception) {
      if (version !== generation.current) return
      if (exception instanceof EssSessionConflictError) { setConflict(exception.conflict); setError('') }
      else setError(controller.signal.aborted ? 'The request took too long. Please try again.' : exception instanceof Error ? exception.message : 'Unable to sign in.')
    } finally {
      window.clearTimeout(timeout)
      if (version === generation.current) { attempt.current = null; setBusy(false) }
    }
  }
  const cancelConflict = () => { if (busy) return; setConflict(null); setPassword(''); setShowPassword(false); setError('') }
  const openActivation = (mode: EssActivationMode) => { setPassword(''); setError(''); setActivationSuccess(''); setActivationMode(mode) }
  const credentialsDisabled = busy || Boolean(conflict)
  return <main className={`ess-login${activationMode ? ' is-activating' : ''}`}>
    <section className="login-panel">
      <div className="login-card">
        <div className="login-card-head">
          <img src="/assets/FrevoOneLoginLogo.png" alt="Frevo One HR" />
          <span className="eyebrow">{activationMode ? 'Employee access' : 'Secure sign in'}</span>
          <h2>{activationMode === 'lookup' ? 'Know your registered email' : activationMode ? 'Activate your ESS account' : 'Employee login'}</h2>
          <p>{activationMode === 'lookup' ? 'Find the email address registered with HR.' : activationMode ? 'Verify your registered email and set your password.' : 'Use your organization login credentials to continue.'}</p>
        </div>
        {activationMode ? <EssEmailActivation key={activationMode} initialMode={activationMode} initialEmail={email.includes('@') ? email : ''} onCancel={() => setActivationMode(null)} onActivate={() => setActivationMode('activate')} onComplete={(loginId, message) => { setEmail(loginId); setPassword(''); setError(''); setActivationSuccess(message); setActivationMode(null) }} /> : <>
        {sessionNotice && <p className="ess-session-ended-notice" role="status">{sessionNotice}</p>}
        {activationSuccess && <p className="ess-activation-success" role="status">{activationSuccess}</p>}
        <form onSubmit={event => { event.preventDefault(); void signIn() }}>
          <label><span>Employee code / Phone number / Login ID</span><input type="text" value={email} disabled={credentialsDisabled} onChange={e => setEmail(e.target.value)} autoComplete="username" placeholder="Enter employee code or phone number" required /></label>
          <label><span>Password</span><div className="ess-password-field"><input type={showPassword ? 'text' : 'password'} value={password} disabled={credentialsDisabled} onChange={e => setPassword(e.target.value)} autoComplete="current-password" placeholder="Enter password" required /><button type="button" disabled={credentialsDisabled} onClick={() => setShowPassword(value => !value)}>{showPassword ? 'Hide' : 'Show'}</button></div></label>
          {error && !conflict && <p className="form-error">{error}</p>}
          <button disabled={credentialsDisabled}>{busy ? 'Signing in...' : 'Sign in'}</button>
        </form>
        <div className="ess-activation-entry-actions"><button type="button" disabled={credentialsDisabled} onClick={() => openActivation('activate')}>Activate account with email</button><button type="button" disabled={credentialsDisabled} onClick={() => openActivation('lookup')}>Know your registered email</button></div>
        </>}
        <div className="login-card-foot">
          <span>Protected employee access</span>
          <small>Contact HR/payroll if your login is not active.</small>
          <small>Use employee code if phone login is not enabled or your number is shared.</small>
        </div>
        <PwaInstallControl variant="card" />
      </div>
    </section>
    <section className="login-intro" aria-label="Frevo One employee portal">
      <div className="login-org-card">
        <img src={organization?.logoDataUrl || '/assets/organization-logo.png'} alt={organization?.name || 'Organization logo'} />
      </div>
      <div className="login-hero-copy">
        <span className="eyebrow">Employee Self Service</span>
        <h1>Welcome to your employee workspace</h1>
      </div>
    </section>
    <EssSessionConflict conflict={conflict} busy={busy} error={error} onConfirm={() => void signIn(true)} onCancel={cancelConflict} />
  </main>
}
