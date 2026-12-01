import type { AuthUser } from '../types/payroll'
import { apiRequest, postEmpty, postJson } from './apiClient'
import { ensureBrowserSession } from './browserSession'

type LoginData = { token: string; user: AuthUser }
export type SessionConflict = { code: 'ACTIVE_SESSION_EXISTS'; message: string; sessionConflictToken: string; activeSession: { startedAtUtc: string; expiresAtUtc: string; device: string } }
type LoginAttempt = { ok: boolean; data: LoginData | null; error: string; status: number; conflict?: SessionConflict }

export async function getCurrentUser() {
  await ensureBrowserSession()
  if (!sessionStorage.getItem('payroll.auth.token')) return null
  const response = await apiRequest('/api/auth/me')
  if (response.status === 401 || response.status === 403) return null
  if (!response.ok) throw new Error('Unable to refresh account access.')
  return response.json() as Promise<AuthUser>
}

export async function login(email: string, password: string, sessionConflictToken?: string): Promise<LoginAttempt> {
  try {
    const clientSessionId = await ensureBrowserSession()
    const response = await apiRequest('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password, portal: 'Admin', clientSessionId,
      terminateExistingSession: Boolean(sessionConflictToken), sessionConflictToken }), loader: false })
    const data = await response.json().catch(() => ({}))
    if (response.status === 409 && data.code === 'ACTIVE_SESSION_EXISTS' && data.sessionConflictToken)
      return { ok: false, data: null, error: '', status: 409, conflict: data as SessionConflict }
    if (!response.ok || !data.token || !data.user) return { ok: false, data: null, error: data.error || data.message || 'Unable to sign in.', status: response.status }
    return { ok: true, data: data as LoginData, error: '', status: response.status }
  } catch (error) {
    return { ok: false, data: null, error: error instanceof Error ? error.message : 'Unable to sign in.', status: 0 }
  }
}

export async function logout() {
  const token = sessionStorage.getItem('payroll.auth.token')
  if (!token) return
  await ensureBrowserSession()
  return postEmpty('/api/auth/logout', null, { toast: false, headers: { Authorization: `Bearer ${token}` } })
}

export const changePassword = (currentPassword: string, newPassword: string) =>
  postJson('/api/auth/change-password', { currentPassword, newPassword }, null as AuthUser | null, { toast: false })
