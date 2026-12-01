import { getJsonResult, type ApiResult } from './apiClient'
import { getClientsResult } from './payrollService'
import type { AttendanceGroup, Client, Employee, PayRun, PayrollAdjustment, Setup, WorkLocation } from '../types/payroll'

export type PayrollWorkspace = { clients: Client[]; employees: Employee[]; runs: PayRun[]; setup: Setup | null; adjustments: PayrollAdjustment[]; groups: AttendanceGroup[]; locations: WorkLocation[] }
/** A failed read is unknown data, never an empty payroll roster or missing policy. */
export async function getPayrollWorkspaceResult(includeLocations = true, forceRefresh = false, timeoutMs = 20000, access: { salarySetup?: boolean; adjustments?: boolean } = {}): Promise<ApiResult<PayrollWorkspace | null>> {
  const controller = new AbortController(), options = { loader: false, toast: false, timeoutMs, signal: controller.signal }
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<null>(resolve => { timer = setTimeout(() => { controller.abort(); resolve(null) }, timeoutMs) })
  const reads = await Promise.race([Promise.all([
    getClientsResult(true, false, { loader: false, forceRefresh, timeoutMs }),
    getJsonResult<Employee[]>('/api/payroll/employee-options', [], options),
    getJsonResult<PayRun[]>('/api/pay-runs', [], options),
    access.salarySetup !== false ? getJsonResult<Setup | null>('/api/setup', null, options) : Promise.resolve({ ok: true, status: 200, data: null, error: '' }),
    access.adjustments !== false ? getJsonResult<PayrollAdjustment[]>('/api/payroll-adjustments', [], options) : Promise.resolve({ ok: true, status: 200, data: [] as PayrollAdjustment[], error: '' }),
    getJsonResult<AttendanceGroup[]>('/api/leave-attendance/groups', [], options),
    includeLocations ? getJsonResult<WorkLocation[]>('/api/work-locations', [], options) : Promise.resolve({ ok: true, status: 200, data: [] as WorkLocation[], error: '' }),
  ]), deadline]).finally(() => { if (timer !== undefined) clearTimeout(timer) })
  if (!reads) return { ok: false, status: 0, data: null, error: 'Payroll data timed out. Retry loading the workspace; employee and policy counts are still unknown.' }
  const [clients, employees, runs, setup, adjustments, groups, locations] = reads
  for (const [name, result] of [['Clients', clients], ['Employees', employees], ['Saved payroll runs', runs], ['Salary setup', setup], ['Payroll adjustments', adjustments], ['Attendance policies', groups], ['Work locations', locations]] as const)
    if (!result.ok) return { ...result, data: null, error: `${name} could not be loaded. ${result.error || 'Retry the payroll data check.'}` }
  if (access.salarySetup !== false && !setup.data || ![clients.data, employees.data, runs.data, adjustments.data, groups.data, locations.data].every(Array.isArray))
    return { ok: false, status: 0, data: null, error: 'The payroll workspace response is incomplete. Retry before selecting employees or running payroll.' }
  return { ok: true, status: 200, error: '', data: { clients: clients.data, employees: employees.data, runs: runs.data, setup: setup.data, adjustments: adjustments.data, groups: groups.data, locations: locations.data } }
}
