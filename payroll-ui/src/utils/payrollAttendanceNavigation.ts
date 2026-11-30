export type AttendancePayrollStep = 'employees' | 'run'
export type AttendancePayrollScope = {
  clientId: number; period: string; groupIds: number[]; policyBatchId: string; employeeIds: number[]; workLocationId: number
}
export type AttendancePayrollReturn = AttendancePayrollScope & { step: AttendancePayrollStep }

const ids = (value: string) => [...new Set(value.split(',').filter(Boolean).map(Number))]
const validIds = (value: number[]) => value.every(id => Number.isSafeInteger(id) && id > 0)
const sameIds = (a: number[], b: number[]) => a.length === b.length && a.every(id => b.includes(id))

export function attendancePayrollUrl(scope: AttendancePayrollScope, step: AttendancePayrollStep) {
  const params = new URLSearchParams({ source: 'attendance-review', clientId: String(scope.clientId), period: scope.period,
    groupIds: scope.groupIds.join(','), policyBatchId: scope.policyBatchId, employeeIds: scope.employeeIds.join(','),
    workLocationId: String(scope.workLocationId), step })
  return `/payroll/regular?${params}`
}

export function readAttendancePayrollReturn(search: URLSearchParams): AttendancePayrollReturn | null {
  if (search.get('source') !== 'attendance-review') return null
  const clientId = Number(search.get('clientId')), period = search.get('period') || ''
  const groupIds = ids(search.get('groupIds') || ''), employeeIds = ids(search.get('employeeIds') || '')
  const workLocationId = Number(search.get('workLocationId') || 0)
  const step = search.get('step') === 'employees' ? 'employees' : 'run'
  if (!Number.isSafeInteger(clientId) || clientId <= 0 || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)
    || !validIds(groupIds) || !validIds(employeeIds) || !Number.isSafeInteger(workLocationId) || workLocationId < 0 || !search.has('employeeIds')) return null
  return { clientId, period, groupIds, employeeIds, workLocationId, step, policyBatchId: (search.get('policyBatchId') || '').trim() }
}

export function resolveAttendancePayrollBatch(route: AttendancePayrollReturn,
  batches: { id: string; groupIds: number[]; employeeIds: number[] }[], activeEmployeeIds: number[]) {
  const matching = batches.filter(batch => route.policyBatchId ? batch.id === route.policyBatchId
    : route.groupIds.length > 0 && route.groupIds.every(id => batch.groupIds.includes(id)))
  const batch = matching.find(batch => sameIds(batch.groupIds, route.groupIds)) || (matching.length === 1 ? matching[0] : null)
  if (!batch || route.groupIds.some(id => !batch.groupIds.includes(id))) return { batch: null, error: 'The attendance policy changed. Select the current payroll policy and review its employees.' }
  if (route.employeeIds.some(id => !batch.employeeIds.includes(id) || !activeEmployeeIds.includes(id)))
    return { batch: null, error: 'The selected attendance employees changed. Review the payroll employee selection before continuing.' }
  return { batch, error: '' }
}
