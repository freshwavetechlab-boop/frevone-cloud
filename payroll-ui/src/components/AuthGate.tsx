import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode, SyntheticEvent } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { EyeInvisibleOutlined, EyeOutlined } from '@ant-design/icons'
import { Alert, Modal } from 'antd'
import { changePassword, getCurrentUser, login as authenticate, logout as endSession } from '../services/authService'
import type { SessionConflict } from '../services/authService'
import type { AuthUser } from '../types/payroll'
import { recruitmentLoginPath } from '../utils/recruitmentDashboardAccess'
import { navigationIsVisible } from '../utils/navigationVisibility'
import { useToast } from './ToastProvider'
import { useTenantBrand } from './TenantBrandProvider'
import { assignedClients, isSelectedClientUser, projectClientAccess } from '../utils/clientAccess'
import { configureClientRequestScope, setActiveClientRequestScope } from '../services/clientRequestScope'
import './SessionConflict.css'

const productLogo = '/assets/FrevoOneLogo.png'
const loginLogo = '/assets/FrevoOneLoginLogo.png'

type AuthSession = { user: AuthUser; originalUser: AuthUser; activeClientId: number; selectClient: (clientId: number) => boolean; logout: () => Promise<void> }
const AuthSessionContext = createContext<AuthSession | null>(null)
export const useAuthSession = () => useContext(AuthSessionContext)

export default function AuthGate({ children }: { children: ReactNode }) {
  const tenantBrand = useTenantBrand()
  const navigate = useNavigate()
  const location = useLocation()
  const toast = useToast()
  const [user, setUser] = useState<AuthUser | null>(null), [email, setEmail] = useState(import.meta.env.DEV ? 'admin@paymint.local' : ''), [password, setPassword] = useState(import.meta.env.DEV ? 'Admin@12345' : '')
  const [loading, setLoading] = useState(true), [error, setError] = useState(''), [showPassword, setShowPassword] = useState(false), [signingIn, setSigningIn] = useState(false)
  const [activeClientId, setActiveClientId] = useState(0)
  const [sessionConflict, setSessionConflict] = useState<{ detail: SessionConflict; email: string; password: string } | null>(null)
  const loginBusy = useRef(false)
  const currentUser = useRef<AuthUser | null>(null)
  const acceptUser = (data: AuthUser) => {
    currentUser.current = data
    setActiveClientId(configureClientRequestScope(data, Number(new URLSearchParams(window.location.search).get('clientId'))))
    setUser(current => JSON.stringify(current) === JSON.stringify(data) ? current : data)
  }

  useEffect(() => {
    const expire = () => {
      if (currentUser.current) setError('Your session has ended. It may have been replaced by another login. Please sign in again.')
      currentUser.current = null
      configureClientRequestScope(null); sessionStorage.removeItem('payroll.auth.token'); localStorage.removeItem('payroll.auth.token'); localStorage.removeItem('payroll.auth.user'); setUser(null); setActiveClientId(0); setPassword(''); setSessionConflict(null)
    }
    window.addEventListener('payroll:unauthorized', expire)
    let active = true
    let refreshing = false
    const refresh = () => {
      const requestedToken = sessionStorage.getItem('payroll.auth.token')
      if (!requestedToken) { if (active) setLoading(false); return }
      if (refreshing) return
      refreshing = true
      void getCurrentUser().then(data => { if (!active || requestedToken !== sessionStorage.getItem('payroll.auth.token')) return; if (data) acceptUser(data); else expire() }).catch(() => undefined).finally(() => { refreshing = false; if (active) setLoading(false) })
    }
    const visible = () => { if (document.visibilityState === 'visible') refresh() }
    refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('payroll:client-access-refresh', refresh)
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible' && sessionStorage.getItem('payroll.auth.token')) refresh() }, 30000)
    return () => { active = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', visible); window.removeEventListener('payroll:unauthorized', expire); window.removeEventListener('focus', refresh); window.removeEventListener('payroll:client-access-refresh', refresh) }
  }, [])
  useEffect(() => {
    if (!user || !isSelectedClientUser(user)) return
    const requested = Number(new URLSearchParams(location.search).get('clientId'))
    if (requested > 0 && requested !== activeClientId && setActiveClientRequestScope(requested)) setActiveClientId(requested)
  }, [user, location.search, activeClientId])
  const login = async (event: FormEvent) => {
    event.preventDefault()
    setError('')
    if (!email.trim() || !password.trim()) {
      const message = 'Email and password are required.'
      setError(message)
      toast(message, 'warning')
      return
    }
    await signIn(email, password)
  }
  const signIn = async (loginId: string, loginPassword: string, confirmation?: string) => {
    if (loginBusy.current) return
    loginBusy.current = true
    setSigningIn(true)
    const response = await authenticate(loginId, loginPassword, confirmation)
    loginBusy.current = false
    setSigningIn(false)
    if (response.conflict) {
      setError('')
      setSessionConflict({ detail: response.conflict, email: loginId, password: loginPassword })
      return
    }
    if (!response.ok || !response.data) {
      setSessionConflict(null)
      const message = loginErrorMessage(response.status, response.error)
      setError(message)
      toast(message, 'error')
      return
    }
    setSessionConflict(null)
    setPassword('')
    sessionStorage.setItem('payroll.auth.token', response.data.token)
    localStorage.removeItem('payroll.auth.token')
    localStorage.removeItem('payroll.auth.user')
    acceptUser(response.data.user)
    toast('Signed in successfully.', 'success')
    const preferred = recruitmentLoginPath(response.data.user.permissions)
    // The shell resolves a hidden default destination to the first visible
    // permitted workspace. Explicit feature links remain permission-controlled.
    navigate(navigationIsVisible(response.data.user.hiddenNavigationIds, preferred) ? preferred : `/?workspace=${preferred.startsWith('/recruitment/') ? 'TalentAcquisition' : 'Dashboard'}`, { replace: true })
  }

  const logout = async () => {
    const ending = endSession().catch(() => undefined)
    sessionStorage.removeItem('payroll.auth.token')
    localStorage.removeItem('payroll.auth.token')
    localStorage.removeItem('payroll.auth.user')
    configureClientRequestScope(null)
    setActiveClientId(0)
    currentUser.current = null
    setUser(null)
    setPassword('')
    setSessionConflict(null)
    await ending
  }

  const useProductLogo = (event: SyntheticEvent<HTMLImageElement>) => { event.currentTarget.onerror = null; event.currentTarget.src = productLogo }
  if (loading) return <main className="auth-shell"><section className="auth-card"><img className="auth-product-logo" src={loginLogo} onError={useProductLogo} alt="Frevo One HR" /></section></main>
  if (!user) return <><main className={tenantBrand ? 'tenant-auth-shell' : 'auth-shell'}>
    {tenantBrand ? <section className="tenant-auth-card">
      <div className="tenant-auth-brand-side">
        <div className="tenant-auth-badge"><span aria-hidden="true" />Authorized Workspace</div>
        <div className="tenant-auth-signing">Signing in to</div>
        <div className="tenant-auth-client">
          <img src={tenantBrand.logoDataUrl} alt={tenantBrand.name} />
          <strong>{tenantBrand.name}</strong>
          <span>Client Workspace</span>
        </div>
        <h1>One Platform. Every Employee.<br />Endless Possibilities.</h1>
        <p className="tenant-auth-description">Unified HR, payroll, statutory compliance, and attendance.</p>
        <div className="tenant-auth-powered"><span>Powered by</span><img src={productLogo} onError={useProductLogo} alt="Frevo One" /></div>
      </div>
      <form className="tenant-auth-form" onSubmit={login}>
        <header><h2>Sign in to your account</h2><p>Use your organization credentials to continue.</p></header>
        <label><span>Email or Login ID</span><input value={email} onChange={event => setEmail(event.target.value)} autoComplete="username" placeholder="Enter email or login ID" disabled={signingIn} /></label>
        <label><span>Password</span><div className="auth-password-field"><input type={showPassword ? 'text' : 'password'} value={password} onChange={event => setPassword(event.target.value)} autoComplete="current-password" placeholder="Enter password" disabled={signingIn} /><button type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} title={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword(current => !current)} disabled={signingIn}>{showPassword ? <EyeInvisibleOutlined /> : <EyeOutlined />}</button></div></label>
        {error && <strong className="auth-error" role="alert">{error}</strong>}
        <button className="auth-submit" type="submit" disabled={signingIn}>{signingIn ? 'Signing in...' : 'Sign in'}</button>
        <div className="tenant-auth-secure"><span><i aria-hidden="true" />Secure tenant session</span></div>
      </form>
    </section> : <section className="auth-card auth-login-card"><div className="auth-brand-panel"><img className="auth-product-logo" src={loginLogo} onError={useProductLogo} alt="Frevo One HR" /></div><form onSubmit={login}><label><span>Email</span><input value={email} onChange={event => setEmail(event.target.value)} autoComplete="username" placeholder="Enter email or login ID" disabled={signingIn} /></label><label><span>Password</span><div className="auth-password-field"><input type={showPassword ? 'text' : 'password'} value={password} onChange={event => setPassword(event.target.value)} autoComplete="current-password" placeholder="Enter password" disabled={signingIn} /><button type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} title={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword(current => !current)} disabled={signingIn}>{showPassword ? <EyeInvisibleOutlined /> : <EyeOutlined />}</button></div></label>{error && <strong className="auth-error">{error}</strong>}<button className="auth-submit" type="submit" disabled={signingIn}>{signingIn ? 'Signing in...' : 'Sign in'}</button></form></section>}
  </main><Modal open={Boolean(sessionConflict)} title="You are already signed in" className="session-conflict-modal" okText="Terminate older session & sign in" cancelText="Cancel" confirmLoading={signingIn} closable={!signingIn} maskClosable={false} cancelButtonProps={{ disabled: signingIn }} onCancel={() => { if (!signingIn) { setSessionConflict(null); setPassword('') } }} onOk={() => { if (sessionConflict) void signIn(sessionConflict.email, sessionConflict.password, sessionConflict.detail.sessionConflictToken) }}>
    <Alert type="warning" showIcon message="Another login session is active" description="Continue here only after ending your older session. Unsaved work in the older tab or device may be lost." />
    {sessionConflict && <dl className="session-conflict-facts"><div><dt>Device</dt><dd>{sessionConflict.detail.activeSession.device || 'Another browser or device'}</dd></div><div><dt>Signed in</dt><dd>{sessionDate(sessionConflict.detail.activeSession.startedAtUtc)}</dd></div></dl>}
  </Modal></>
  if (user.mustChangePassword) return <RequiredPasswordChange user={user} onChanged={updated => { acceptUser(updated); setPassword('') }} onLogout={logout} />
  if (isSelectedClientUser(user) && !assignedClients(user).length) return <main className="auth-shell"><section className="auth-card"><h2>No active assigned clients</h2><p>Ask an administrator to update your client access.</p><button type="button" onClick={() => void logout()}>Sign out</button></section></main>
  const selectClient = (clientId: number) => {
    if (!isSelectedClientUser(user) || !setActiveClientRequestScope(clientId)) return false
    const currentQuery = new URLSearchParams(window.location.search), nextQuery = new URLSearchParams()
    // Record IDs from another client must not survive switching. Retain only
    // workspace layout/report choices, and remount modules to discard old data.
    for (const key of ['report', 'pool', 'section', 'month']) if (currentQuery.has(key)) nextQuery.set(key, currentQuery.get(key)!)
    nextQuery.set('clientId', String(clientId))
    navigate(`${window.location.pathname}?${nextQuery.toString()}`, { replace: true })
    setActiveClientId(clientId)
    return true
  }
  const projectedUser = projectClientAccess(user, activeClientId)
  return <AuthSessionContext.Provider key={`${user.id}:${isSelectedClientUser(user) ? activeClientId + ':' + assignedClients(user).join(',') : 'legacy'}`} value={{ user: projectedUser, originalUser: user, activeClientId, selectClient, logout }}>{children}</AuthSessionContext.Provider>
}

function sessionDate(value: string) {
  const date = new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : value + 'Z')
  return Number.isNaN(date.getTime()) ? 'Active session' : date.toLocaleString()
}

function RequiredPasswordChange({ user, onChanged, onLogout }: { user: AuthUser; onChanged: (user: AuthUser) => void; onLogout: () => Promise<void> }) {
  const tenantBrand = useTenantBrand()
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (newPassword.trim().length < 8) { setError('New password must be at least 8 characters.'); return }
    if (newPassword !== confirmation) { setError('New passwords do not match.'); return }
    if (newPassword.trim() === currentPassword) { setError('Choose a password different from your temporary password.'); return }
    setSaving(true)
    setError('')
    try {
      const response = await changePassword(currentPassword, newPassword)
      if (!response.ok || !response.data) { setError(response.error || 'Unable to change password.'); return }
      onChanged(response.data)
    } finally { setSaving(false) }
  }
  return <main className="auth-shell"><section className="auth-card auth-login-card">
    <div className="auth-brand-panel"><img className="auth-product-logo" src={tenantBrand?.logoDataUrl || productLogo} alt={tenantBrand?.name || 'Frevo One HR'} /></div>
    <form onSubmit={event => void submit(event)}>
      <h2>Change temporary password</h2><p>{user.displayName}, choose your own password to continue.</p>
      <label><span>Temporary password</span><input type="password" autoComplete="current-password" required value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} disabled={saving} /></label>
      <label><span>New password</span><input type="password" autoComplete="new-password" minLength={8} required value={newPassword} onChange={event => setNewPassword(event.target.value)} disabled={saving} /></label>
      <label><span>Confirm new password</span><input type="password" autoComplete="new-password" minLength={8} required value={confirmation} onChange={event => setConfirmation(event.target.value)} disabled={saving} /></label>
      {error && <strong className="auth-error" role="alert">{error}</strong>}
      <button className="auth-submit" type="submit" disabled={saving}>{saving ? 'Saving...' : 'Change password & continue'}</button>
      <button type="button" disabled={saving} onClick={() => void onLogout()}>Sign out</button>
    </form>
  </section></main>
}

function loginErrorMessage(status: number, error: string) {
  if (status === 400) return error || 'Email and password are required.'
  if (status === 401) return 'Invalid email or password.'
  if (status === 0) {
    if (/timed out|abort/i.test(error)) return 'Login request timed out. API or database did not respond.'
    return 'Unable to reach the API. Check that the server and database are running.'
  }
  if (status >= 500) return error || 'Server error while signing in. Check API/database logs.'
  return error || `Login failed with status ${status}.`
}
