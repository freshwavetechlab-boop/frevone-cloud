import type { EmployeeDailyAttendance } from '../types/payroll'
import type { LocationPolicyDay, ManualLocationContext, ManualLocationRow } from '../services/manualLocationAttendanceService'

const normalize = (value: string) => ({ PRESENT: 'P', ABSENT: 'A', 'HALF DAY': 'HD', 'P.5': 'HD', '1': 'P', '0': 'A', '0.5': 'HD', NA: 'N/A' } as Record<string, string>)[value.trim().toUpperCase()] || value.trim().toUpperCase()
const canonicalStatus = (status: string) => status === 'P' ? 'Present' : status === 'HD' ? 'P.5' : status
const policyApplies = (policy: LocationPolicyDay, locationId: number) => policy.status !== 'H' || policy.holidayWorkLocationIds === null || policy.holidayWorkLocationIds === undefined || policy.holidayWorkLocationIds.includes(locationId)

/** Read-only projection of saved dated location rows. Never derives dates from monthly totals. */
export function locationAttendanceCalendar(daily: EmployeeDailyAttendance[], contexts: ManualLocationContext[], clientId: number): EmployeeDailyAttendance[] {
  const result = new Map(daily.map(row => [`${row.employeeId}:${row.attendanceDate.slice(0, 10)}`, { ...row }]))
  for (const context of contexts) {
    const document = context.document
    if (document.clientId !== clientId || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(document.month)) continue
    const days = new Date(Number(document.month.slice(0, 4)), Number(document.month.slice(5, 7)), 0).getDate()
    const groups = new Map<number, ManualLocationRow[]>()
    for (const row of document.rows) groups.set(row.employeeId, [...(groups.get(row.employeeId) || []), row])
    const policyByDay = new Map<string, LocationPolicyDay[]>()
    for (const policy of context.policyDays || []) {
      const key = `${policy.employeeId}:${policy.day}`
      policyByDay.set(key, [...(policyByDay.get(key) || []), policy])
    }
    const applicableByEmployee = new Map(context.employees.map(row => [row.employeeId, row.applicableDays]))
    for (const [employeeId, rows] of groups) {
      let reviewRequired = context.needsPolicyReviewEmployeeIds?.includes(employeeId) || context.needsPolicyReview && !context.needsPolicyReviewEmployeeIds?.length || false
      const projected: EmployeeDailyAttendance[] = []
      for (let day = 1; day <= days; day++) {
        const records = rows.filter(row => Object.hasOwn(row.days, day))
        if (!records.length || records.some(row => !normalize(row.days[day]))) {
          const applicable = applicableByEmployee.get(employeeId), outsideEmployment = applicable && !applicable.includes(day)
          reviewRequired ||= !outsideEmployment
          projected.push({ id: 0, clientId, employeeId, attendanceDate: `${document.month}-${String(day).padStart(2, '0')}`, status: outsideEmployment ? 'N/A' : '', payableValue: 0, totalHours: 0, checkInTime: null, checkOutTime: null,
            remarks: 'Saved location attendance is incomplete.', locationSource: { workLocationIds: [], reviewRequired: !outsideEmployment } })
          continue
        }
        const contributors = records.filter(row => normalize(row.days[day]) !== 'N/A')
        let present = 0, payable = 0, pending = false
        const statuses = new Set<string>()
        for (const row of contributors) {
          const status = normalize(row.days[day]); statuses.add(status)
          const resolved = row.resolvedDays?.[day]
          const policy = resolved && normalize(resolved.status) === status && policyApplies(resolved, row.workLocationId) ? resolved
            : policyByDay.get(`${employeeId}:${day}`)?.find(item => normalize(item.status) === status && policyApplies(item, row.workLocationId))
          if (policy) { present += policy.present; payable += policy.payable; pending ||= policy.pending }
          else if (status === 'P') { present++; payable++ }
          else if (status === 'HD') { present += .5; payable += .5 }
          else if (status !== 'A') pending = true
        }
        pending ||= present > 1 || payable > 1
        const status = present > 0 ? present === .5 ? 'P.5' : 'Present' : statuses.size === 1 ? canonicalStatus([...statuses][0]) : !contributors.length ? 'N/A' : 'Review'
        const date = `${document.month}-${String(day).padStart(2, '0')}`, key = `${employeeId}:${date}`, existing = result.get(key)
        reviewRequired ||= pending
        projected.push({ id: existing?.id || 0, clientId, employeeId, attendanceDate: date, status, payableValue: payable, totalHours: 0, checkInTime: null, checkOutTime: null,
          remarks: `Saved location attendance.${pending ? ' Review source attendance/policy.' : ''}`, locationSource: { workLocationIds: [...new Set(contributors.map(row => row.workLocationId))], reviewRequired: pending } })
      }
      // An employee's saved location breakup is edited in its existing location grid,
      // so a flat daily save cannot overwrite or lose the location ownership.
      for (const row of projected) result.set(`${employeeId}:${row.attendanceDate}`, { ...row, locationSource: { ...row.locationSource!, reviewRequired } })
    }
  }
  return [...result.values()]
}
