import { getJsonResult, type ApiOptions, type ApiResult } from './apiClient'
import type { AuthUser } from '../types/payroll'
import { assignedClients, isSelectedClientUser } from '../utils/clientAccess'

export type PayrollInactivityKind = 'PayrollGap' | 'NeverRun'
export type PayrollInactivityReference = 'Payroll' | 'JoiningDate' | 'CreatedAt' | 'RehireDate'
export type PayrollInactivityItem = {
  employeeId: number; employeeCode: string; employeeName: string
  clientId: number; clientName: string; workLocation: string
  kind: PayrollInactivityKind; lastPayrollMonth: string | null; lastPayrollThroughDate: string | null
  referenceDate: string; referenceSource: PayrollInactivityReference; daysWithoutPayroll: number; employeeRoute: string
}
export type PayrollInactivityPage = {
  asOfDate: string; thresholdDays: number; total: number; payrollGapCount: number; neverRunCount: number
  offset: number; limit: number; items: PayrollInactivityItem[]
}
export type PayrollInactivityQuery = { offset?: number; limit?: number; kind?: PayrollInactivityKind; clientId?: number }
export const emptyPayrollInactivity = (offset = 0, limit = 1): PayrollInactivityPage => ({
  asOfDate: '', thresholdDays: 65, total: 0, payrollGapCount: 0, neverRunCount: 0, offset, limit, items: [],
})
export function canReadPayrollInactivity(user?: AuthUser | null) {
  return Boolean(user && user.isActive && !user.mustChangePassword
    && user.permissions.some(permission => ['employees.view', 'employees.manage'].includes(permission.toLowerCase())))
}
export const payrollInactivityScope = (user?: AuthUser | null) => JSON.stringify(user
  ? [user.id, user.clientId, user.clientAccessMode, [...(user.assignedClientIds || [])].sort((a, b) => a - b),
    user.isActive, user.mustChangePassword, [...user.permissions].sort()] : [])
export function payrollInactivityMatchesScope(page: PayrollInactivityPage, user: AuthUser) {
  if (isSelectedClientUser(user)) {
    const allowed = new Set(assignedClients(user))
    return page.items.every(item => allowed.has(item.clientId))
  }
  return !user.clientId || page.items.every(item => item.clientId === user.clientId)
}
const isDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value))
function validPage(page: PayrollInactivityPage, offset: number, limit: number, kind?: PayrollInactivityKind) {
  if (!page || !isDate(page.asOfDate) || page.thresholdDays !== 65 || page.offset !== offset || page.limit !== limit
    || ![page.total, page.payrollGapCount, page.neverRunCount].every(value => Number.isSafeInteger(value) && value >= 0)
    || !Array.isArray(page.items) || page.items.length > limit || page.items.length > Math.max(0, page.total - offset)
    || page.total !== (kind === 'PayrollGap' ? page.payrollGapCount : kind === 'NeverRun' ? page.neverRunCount : page.payrollGapCount + page.neverRunCount)) return false
  return new Set(page.items.map(item => item?.employeeId)).size === page.items.length && page.items.every(item => item
    && Number.isSafeInteger(item.employeeId) && item.employeeId > 0 && Number.isSafeInteger(item.clientId) && item.clientId > 0
    && typeof item.employeeCode === 'string' && typeof item.employeeName === 'string' && typeof item.clientName === 'string'
    && typeof item.workLocation === 'string' && ['PayrollGap', 'NeverRun'].includes(item.kind) && (!kind || item.kind === kind)
    && (item.lastPayrollMonth === null || typeof item.lastPayrollMonth === 'string' && /^\d{4}-\d{2}$/.test(item.lastPayrollMonth))
    && (item.lastPayrollThroughDate === null || isDate(item.lastPayrollThroughDate)) && isDate(item.referenceDate)
    && ['Payroll', 'JoiningDate', 'CreatedAt', 'RehireDate'].includes(item.referenceSource)
    && Number.isSafeInteger(item.daysWithoutPayroll) && item.daysWithoutPayroll >= page.thresholdDays && typeof item.employeeRoute === 'string')
}
export async function getPayrollInactivity(query: PayrollInactivityQuery = {}, options: Pick<ApiOptions, 'signal'> = {}): Promise<ApiResult<PayrollInactivityPage>> {
  const { offset = 0, limit = 1, kind, clientId } = query
  const empty = emptyPayrollInactivity(offset, limit)
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100
    || kind !== undefined && !['PayrollGap', 'NeverRun'].includes(kind)
    || clientId !== undefined && (!Number.isSafeInteger(clientId) || clientId < 1)) {
    return { ok: false, data: empty, status: 400, error: 'Choose a valid payroll notification page.' }
  }
  const params = new URLSearchParams({ offset: String(offset), limit: String(limit) })
  if (kind) params.set('kind', kind)
  if (clientId) params.set('clientId', String(clientId))
  const result = await getJsonResult<PayrollInactivityPage>(`/api/employees/payroll-inactivity?${params}`, empty,
    { ...options, loader: false, toast: false, cache: 'no-store' })
  return result.ok && !validPage(result.data, offset, limit, kind)
    ? { ...result, ok: false, data: empty, error: 'Payroll notifications could not be read. Refresh to retry.' } : result
}
