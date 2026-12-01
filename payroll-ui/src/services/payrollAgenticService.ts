import { getJsonResult } from './apiClient'
import type { AttendanceGroup, Drop, Employee, EmployeeMonthlyAttendance, LeaveType, Setup, WorkLocation } from '../types/payroll'
import type { PayrollAgenticTaskId, PayrollJourneyContext } from '../utils/payrollAgentic'
import { scopeSalaryTemplates } from '../utils/salaryTemplateContext'
import { currentSalaryTemplateId } from '../utils/employeeSalaryTemplate'

export type PayrollJourneySnapshot = { next?: PayrollAgenticTaskId; optional?: boolean; reason: string; facts: string[]; warnings: string[] }
/** Read-only readiness guidance. Native payroll checks remain authoritative. */
export async function getPayrollJourneySnapshot(context: PayrollJourneyContext, allowed: readonly PayrollAgenticTaskId[], skipped: readonly string[] = []): Promise<PayrollJourneySnapshot> {
  const opts = { loader: false, toast: false, timeoutMs: 15000 }, warnings: string[] = [], facts: string[] = []
  const can = (task: PayrollAgenticTaskId) => allowed.includes(task)
  const [setup, employees, groups, leaves, attendance, locations, drops] = await Promise.all([
    getJsonResult<Setup | null>('/api/setup', null, opts),
    can('employees') || can('payroll') || can('assign-template') ? getJsonResult<Employee[]>('/api/employees', [], opts) : null,
    can('attendance-policy') || can('attendance') || can('payroll') ? getJsonResult<AttendanceGroup[]>(`/api/leave-attendance/groups?clientId=${context.clientId}`, [], opts) : null,
    can('leave-policy') ? getJsonResult<LeaveType[]>(`/api/leave-attendance/leave-types?clientId=${context.clientId}`, [], opts) : null,
    can('attendance') || can('payroll') ? getJsonResult<EmployeeMonthlyAttendance[]>(`/api/leave-attendance/attendance/monthly?clientId=${context.clientId}&month=${context.period}`, [], opts) : null,
    can('work-locations') ? getJsonResult<WorkLocation[]>('/api/work-locations', [], opts) : null,
    can('work-week') ? getJsonResult<Drop[]>('/api/dropdowns', [], opts) : null,
  ])
  const roster = employees?.ok ? employees.data.filter(row => row.clientId === context.clientId && row.isActive) : undefined
  const templates = setup.ok && setup.data ? scopeSalaryTemplates(setup.data.salaryStructures.filter(row => row.active && row.lines.length), context.clientId) : undefined
  const policies = groups?.ok ? groups.data.filter(row => row.clientId === context.clientId && row.isActive) : undefined
  for (const [name, result] of [['Salary setup', setup], ['Employees', employees], ['Attendance policies', groups], ['Leave policies', leaves], ['Monthly attendance', attendance], ['Work locations', locations], ['Working week', drops]] as const)
    if (result && !result.ok) warnings.push(`${name} could not be checked. Its data has not been treated as missing.`)
  if (templates) facts.push(`${templates.length} active salary template(s)`)
  if (roster) facts.push(`${roster.length} active employee(s)`)
  if (policies) facts.push(`${policies.length} attendance policy row(s)`)
  const next = (task: PayrollAgenticTaskId, reason: string) => ({ next: task, reason, facts, warnings })
  if (can('components') && setup.ok && setup.data && !setup.data.salaryComponents.some(row => row.active)) return next('components', 'Start with salary component masters, then configure the client template.')
  if (locations?.ok && !locations.data.some(row => row.clientId === context.clientId && row.isActive)) return next('work-locations', 'Add the client work locations with their state, city and salary city category. Location formula rules reuse these masters.')
  if (drops?.ok && !drops.data.some(row => row.isActive && row.type === 'Work Week')) return next('work-week', 'Add the working-week / weekly-off master so that attendance policy and calendars use the same configured weekly offs.')
  if (can('templates') && templates && !templates.length) return next('templates', 'This client needs an active salary template with its components and formulas.')
  if (can('attendance-policy') && policies && !policies.length) return next('attendance-policy', 'Set the work week and attendance payroll cycle before entering attendance.')
  if (can('leave-policy') && !skipped.includes('leave-policy') && leaves?.ok && !leaves.data.some(row => row.clientId === context.clientId && row.isActive)) return { ...next('leave-policy', 'Configure leave credits and approved-leave attendance treatment, or explicitly skip this optional setup when the client has no leave policy to add.'), optional: true }
  if (can('employees') && roster && !roster.length) return next('employees', 'Upload employees with their individual CTC and component amounts. The existing mapping and identity review will open here.')
  const availableTemplates = templates ? new Set(templates.map(row => String(row.id))) : undefined
  const needsTemplate = roster?.filter(row => !currentSalaryTemplateId(row) || availableTemplates && !availableTemplates.has(currentSalaryTemplateId(row)))
  if (can('assign-template') && needsTemplate?.length) return next('assign-template', `${needsTemplate.length} active employee(s) need an available active salary template assigned.`)
  if (can('attendance-policy') && roster?.length && policies?.length) {
    const assigned = new Set(policies.flatMap(row => row.employeeIds ?? []))
    const missing = roster.filter(row => !assigned.has(row.id))
    if (missing.length) return next('attendance-policy', `${missing.length} active employee(s) need an attendance-policy assignment. Review the current employee scope before payroll.`)
  }
  if (can('attendance') && roster?.length && attendance?.ok) {
    const known = new Set(attendance.data.filter(row => row.month === context.period && row.presentDays !== null && row.presentDays !== undefined && Number.isFinite(row.payableDays)).map(row => row.employeeId))
    if (roster.some(row => !known.has(row.id))) return next('attendance', 'Review or upload attendance for this payroll month. Monthly inputs, daily calendar and location-wise uploads remain available.')
  }
  if (can('payroll') && roster?.length) return next('payroll', 'Open the saved-input payroll checks. The existing engine will check formulas, attendance, location rules and approvals before you explicitly run payroll.')
  return { reason: warnings.length ? 'Some saved data could not be checked. Retry the checks or choose an authorized step.' : 'Choose the payroll setup or review step you want to work on. Existing saved records will be reused.', facts, warnings }
}
