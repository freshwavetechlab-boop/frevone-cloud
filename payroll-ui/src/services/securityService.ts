import type { AuditLog, AuthPermission, AuthRole, AuthUser, Client, Employee, EmployeeLoginProvisionPreview, EmployeeLoginProvisionResponse, WorkLocation } from '../types/payroll'
import { deleteJson, getJson, postJson, type ApiOptions } from './apiClient'

export const loadSecurityData = async () => {
  const [users, roles, permissions, auditLogs, clients, employees, workLocations] = await Promise.all([
    getJson<AuthUser[]>('/api/security/users', []),
    getJson<AuthRole[]>('/api/security/roles', []),
    getJson<AuthPermission[]>('/api/security/permissions', []),
    getJson<AuditLog[]>('/api/audit-logs?limit=75', []),
    getJson<Client[]>('/api/clients?lookup=true', []),
    getJson<Employee[]>('/api/employees', []),
    getJson<WorkLocation[]>('/api/work-locations', [])
  ])

  return { users, roles, permissions, auditLogs, clients, employees, workLocations }
}

export async function saveSecurityUser(body: unknown, clientAccessRequired = false, options: ApiOptions = {}) {
  const selected = typeof body === 'object' && body !== null && 'clientAccessMode' in body && body.clientAccessMode === 'Selected'
  // The distinct endpoint makes an older API fail closed instead of ignoring
  // new scope fields and interpreting a null ClientId as All clients.
  const path = clientAccessRequired || selected ? '/api/security/users/client-access' : '/api/security/users'
  const response = await postJson(path, body, null, options)
  return { ok: response.ok, error: response.error }
}

export async function copySecurityUserRoles(body: unknown) {
  return postJson('/api/security/users/copy-roles', body, null as { updatedUsers: number; removedFromSource: boolean } | null)
}

export async function saveSecurityRole(body: unknown) {
  const response = await postJson('/api/security/roles', body, null)
  return { ok: response.ok, error: response.error }
}

export async function deleteSecurityUser(id: number) {
  const response = await deleteJson(`/api/security/users/${id}`, null)
  return { ok: response.ok, error: response.error }
}

export async function deleteSecurityRole(id: number) {
  const response = await deleteJson(`/api/security/roles/${id}`, null)
  return { ok: response.ok, error: response.error }
}

export async function loadEmployeeProvisionPreview(clientId?: string | number) {
  const query = clientId ? `?clientId=${encodeURIComponent(String(clientId))}` : ''
  return getJson<EmployeeLoginProvisionPreview[]>(`/api/security/users/employee-provision-preview${query}`, [])
}

export type EmployeePasswordMode = 'Shared' | 'EmployeeCode' | 'Email' | 'Mobile' | 'ClientPolicy'
export type EmployeeProvisionRequest = { employeeIds: number[]; roles: string[]; temporaryPassword: string; mustChangePassword: boolean; passwordMode?: EmployeePasswordMode }
export async function provisionEmployeeLogins(body: EmployeeProvisionRequest) {
  return postJson('/api/security/users/provision-employees', body, null as EmployeeLoginProvisionResponse | null)
}
