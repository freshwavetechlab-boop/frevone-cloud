import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { OrganizationBrand, User } from '../types'
import { login, organizationBrand, setToken } from '../services/essApi'
import { PwaInstallControl } from '../components/PwaInstallControl'
import { EssEmailActivation, type EssActivationMode } from '../components/EssEmailActivation'

export function LoginPage({ onLogin }: { onLogin: (user: User) => void }) {
  const [email, setEmail] = useState(''), [password, setPassword] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false), [showPassword, setShowPassword] = useState(false)
  const [organization, setOrganization] = useState<OrganizationBrand | null>(null)
  const [activationMode, setActivationMode] = useState<EssActivationMode | null>(null), [activationSuccess, setActivationSuccess] = useState('')
  useEffect(() => { void organizationBrand().then(setOrganization).catch(() => undefined) }, [])
  const submit = async (event: FormEvent) => { event.preventDefault(); setBusy(true); setError(''); try { const data = await login(email, password); setToken(data.token); onLogin(data.user) } catch (e) { setError(e instanceof Error ? e.message : 'Unable to sign in.') } finally { setBusy(false) } }
  const openActivation = (mode: EssActivationMode) => { setPassword(''); setError(''); setActivationSuccess(''); setActivationMode(mode) }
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
        {activationSuccess && <p className="ess-activation-success" role="status">{activationSuccess}</p>}
        <form onSubmit={submit}>
          <label><span>Employee code / Phone number / Login ID</span><input type="text" value={email} onChange={e => setEmail(e.target.value)} autoComplete="username" placeholder="Enter employee code or phone number" required /></label>
          <label><span>Password</span><div className="ess-password-field"><input type={showPassword ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" placeholder="Enter password" required /><button type="button" onClick={() => setShowPassword(value => !value)}>{showPassword ? 'Hide' : 'Show'}</button></div></label>
          {error && <p className="form-error">{error}</p>}
          <button disabled={busy}>{busy ? 'Signing in...' : 'Sign in'}</button>
        </form>
        <div className="ess-activation-entry-actions"><button type="button" disabled={busy} onClick={() => openActivation('activate')}>Activate account with email</button><button type="button" disabled={busy} onClick={() => openActivation('lookup')}>Know your registered email</button></div>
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
  </main>
}
