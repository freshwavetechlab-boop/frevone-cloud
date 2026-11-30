import { getJsonResult, postJson } from './apiClient'

export type LocationPolicyDay = { employeeId: number; day: number; status: string; present: number; payable: number; pending: boolean; reason: string; ruleVersionId?: string | null; holidayWorkLocationIds?: number[] | null }
export type ManualLocationRow = { employeeId: number; workLocationId: number; payrollDivisor: number; applicableDays?: number[] | null; days: Record<number, string>; resolvedDays?: Record<number, LocationPolicyDay> }
export type ManualLocationEmployee = { employeeId: number; employeeCode: string; employeeName: string; workLocationId: number; payrollDivisor: number; applicableDays?: number[] | null; lockedPayRunId?: number | null }
export type ManualLocationDocument = { version: number; origin: string; clientId: number; month: string; revision: number; rows: ManualLocationRow[] }
export type ManualLocationTotal = { employeeId: number; payrollDivisor: number; presentDays: number; payableDays: number; complete: boolean }
export type ManualLocationReview = { reviewHash: string; rows: ManualLocationRow[]; totals: ManualLocationTotal[]; policyDays: LocationPolicyDay[] }
export type ManualLocationContext = { calendarDays: number; hasLocationRules: boolean; policyVersion: string; employeePolicyVersions: Record<number, string>; needsPolicyReview: boolean; needsPolicyReviewEmployeeIds: number[]; document: ManualLocationDocument; employees: ManualLocationEmployee[]; locations: { id: number; clientId: number; name: string; state: string; city: string; isActive: boolean }[]; policyDays: LocationPolicyDay[]; recordedWorkingDays: LocationPolicyDay[] }
export const manualLocationFallback = (clientId: number, month: string): ManualLocationContext => ({ calendarDays: 0, hasLocationRules: false, policyVersion: '', employeePolicyVersions: {}, needsPolicyReview: false, needsPolicyReviewEmployeeIds: [], document: { version: 1, origin: 'ManualLocationGrid', clientId, month, revision: 0, rows: [] }, employees: [], locations: [], policyDays: [], recordedWorkingDays: [] })
export const getManualLocationAttendance = (clientId: number, month: string) => getJsonResult<ManualLocationContext>(`/api/leave-attendance/attendance/manual-locations?${new URLSearchParams({ clientId: String(clientId), month })}`, manualLocationFallback(clientId, month), { loader: false, toast: false })
const payload = (context: ManualLocationContext, rows: ManualLocationRow[]) => ({
  clientId: context.document.clientId, month: context.document.month, revision: context.document.revision,
  employeePolicyVersions: Object.fromEntries([...new Set(rows.map(row => row.employeeId))].map(id => [id, context.employeePolicyVersions[id]])),
  rows: rows.map(({ employeeId, workLocationId, payrollDivisor, days }) => ({ employeeId, workLocationId, payrollDivisor, days })),
})
export const previewManualLocationAttendance = (context: ManualLocationContext, rows: ManualLocationRow[]) => postJson('/api/leave-attendance/attendance/manual-locations/preview', payload(context, rows), null as ManualLocationReview | null, { loader: false, toast: false, timeoutMs: 45000 })
export const saveManualLocationAttendance = (context: ManualLocationContext, rows: ManualLocationRow[], reviewHash: string) => postJson('/api/leave-attendance/attendance/manual-locations', {
  ...payload(context, rows), reviewHash,
}, manualLocationFallback(context.document.clientId, context.document.month), { loader: false, toast: false, timeoutMs: 120000 })
