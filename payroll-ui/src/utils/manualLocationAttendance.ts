import type { LocationPolicyDay, ManualLocationContext, ManualLocationRow } from '../services/manualLocationAttendanceService'
import type { XlsxSheet } from './xlsx'

function buildContextIndex(context: ManualLocationContext) {
  const employees = new Map(context.employees.map(employee => [employee.employeeId, employee]))
  const employeeCodes = new Map<string, typeof context.employees>()
  for (const employee of context.employees) { const key = identityKey(employee.employeeCode); employeeCodes.set(key, [...(employeeCodes.get(key) || []), employee]) }
  const locations = new Map(context.locations.map(location => [location.id, location]))
  const nameCounts = new Map<string, number>()
  for (const location of context.locations) { const key = identityKey(location.name); nameCounts.set(key, (nameCounts.get(key) || 0) + 1) }
  const labels = new Map<number, string>(), locationLabels = new Map<string, typeof context.locations>()
  for (const location of context.locations) {
    const label = nameCounts.get(identityKey(location.name)) === 1 ? location.name : `${location.name} · ${location.city || 'City not set'} · ${location.state || 'State not set'} [${location.id}]`
    labels.set(location.id, label); const key = identityKey(label); locationLabels.set(key, [...(locationLabels.get(key) || []), location])
  }
  const policy = new Map<string, LocationPolicyDay>(), dayPolicies = new Map<string, LocationPolicyDay[]>()
  for (const item of context.policyDays) {
    const key = `${item.employeeId}:${item.day}`, status = normalizeLocationDay(item.status)
    if (!policy.has(`${key}:${status}`)) policy.set(`${key}:${status}`, item)
    const options = dayPolicies.get(key) || []; options.push(item); dayPolicies.set(key, options)
  }
  const recorded = new Map<string, ManualLocationContext['policyDays'][number]>()
  for (const item of context.recordedWorkingDays || []) { const key = `${item.employeeId}:${item.day}`; if (!recorded.has(key)) recorded.set(key, item) }
  const saved = new Map<number, ManualLocationRow[]>()
  for (const row of context.document.rows) { const rows = saved.get(row.employeeId) || []; rows.push(row); saved.set(row.employeeId, rows) }
  return { employees, employeeCodes, locations, labels, locationLabels, policy, dayPolicies, recorded, saved }
}
const contextIndexes = new WeakMap<ManualLocationContext, { references: unknown[]; index: ReturnType<typeof buildContextIndex> }>()
function contextIndex(context: ManualLocationContext) {
  const references = [context.employees, context.employees.length, context.locations, context.locations.length, context.policyDays, context.policyDays.length,
    context.recordedWorkingDays, context.recordedWorkingDays?.length, context.document.rows, context.document.rows.length]
  const cached = contextIndexes.get(context)
  if (cached && references.every((value, index) => value === cached.references[index])) return cached.index
  const index = buildContextIndex(context); contextIndexes.set(context, { references, index }); return index
}

export const locationAttendanceKey = (row: ManualLocationRow) => `${row.employeeId}:${row.workLocationId}`
export function selectLocationAttendanceRows(rows: ManualLocationRow[], locationId: number) {
  const ids = new Set(rows.filter(row => !locationId || row.workLocationId === locationId).map(row => row.employeeId))
  return rows.filter(row => ids.has(row.employeeId))
}
export const normalizeLocationDay = (value: unknown) => ({ '1': 'P', '0': 'A', '0.5': 'HD', NA: 'N/A', PENDING: '' }[String(value ?? '').trim().toUpperCase()] ?? String(value ?? '').trim().toUpperCase())
export function locationPolicyApplies(policy: LocationPolicyDay, workLocationId: number) {
  if (normalizeLocationDay(policy.status) !== 'H' || policy.holidayWorkLocationIds == null) return true
  const ids = policy.holidayWorkLocationIds
  return Array.isArray(ids) && ids.length > 0 && ids.every(id => Number.isSafeInteger(id) && id > 0) && new Set(ids).size === ids.length && ids.includes(workLocationId)
}
export function locationAttendancePolicyFor(context: ManualLocationContext, employeeId: number, workLocationId: number, day: number) {
  const options = (contextIndex(context).dayPolicies.get(`${employeeId}:${day}`) || []).filter(policy => locationPolicyApplies(policy, workLocationId))
  return options.find(policy => !['', 'P', 'A', 'HD', 'N/A', 'H', 'WO'].includes(normalizeLocationDay(policy.status)))
    || options.find(policy => normalizeLocationDay(policy.status) === 'H') || options.find(policy => normalizeLocationDay(policy.status) === 'WO') || options[0]
}
export function locationDayUnits(context: ManualLocationContext, row: ManualLocationRow, day: number) {
  const status = normalizeLocationDay(row.days[day]), policy = contextIndex(context).policy.get(`${row.employeeId}:${day}:${status}`)
  if (policy && !locationPolicyApplies(policy, row.workLocationId)) return { present: 0, payable: 0, pending: true }
  return policy ? { present: policy.present, payable: policy.payable, pending: policy.pending } : { present: status === 'P' ? 1 : status === 'HD' ? .5 : 0, payable: status === 'P' ? 1 : status === 'HD' ? .5 : 0, pending: !status }
}
function applyLocationPolicyDays(context: ManualLocationContext, rows: ManualLocationRow[], rejectAmbiguousOwnership = false) {
  const index = contextIndex(context), employees = new Map<number, ManualLocationRow[]>()
  for (const row of rows) { const parts = employees.get(row.employeeId) || []; parts.push(row); employees.set(row.employeeId, parts) }
  for (const options of index.dayPolicies.values()) {
    if (!options.some(policy => !['', 'P', 'A', 'HD', 'N/A'].includes(normalizeLocationDay(policy.status)))) continue
    const { employeeId, day } = options[0]
    const parts = (employees.get(employeeId) || []).filter(row => {
      const applicable = index.employees.get(row.employeeId)?.applicableDays ?? row.applicableDays
      return !applicable || applicable.includes(day)
    })
    const owners = parts.filter(row => !['', 'N/A'].includes(normalizeLocationDay(row.days[day])))
    if (owners.length > 1) {
      if (rejectAmbiguousOwnership && owners.some(row => locationAttendancePolicyFor(context, employeeId, row.workLocationId, day))) throw Error(`${index.employees.get(employeeId)?.employeeCode}, ${context.document.month}-${String(day).padStart(2, '0')}: a policy-calendar date has more than one location. Use Move dates here to choose its location first.`)
      continue
    }
    const pending = parts.filter(row => !normalizeLocationDay(row.days[day]))
    const target = owners[0] || (pending.length === 1 ? pending[0] : null)
    if (!target) continue
    const policy = locationAttendancePolicyFor(context, employeeId, target.workLocationId, day)
    if (policy && !['', 'P', 'A', 'HD', 'N/A'].includes(normalizeLocationDay(policy.status))) {
      for (const row of parts) row.days[day] = row === target ? normalizeLocationDay(policy.status) : 'N/A'
    } else if (normalizeLocationDay(target.days[day]) === 'H' && options.some(option => normalizeLocationDay(option.status) === 'H')) target.days[day] = ''
  }
}
export function locationAttendanceRows(context: ManualLocationContext, employeeIds?: number[]) {
  const ids = employeeIds && new Set(employeeIds), index = contextIndex(context)
  const rows = context.employees.filter(employee => !ids || ids.has(employee.employeeId)).flatMap(employee => {
    const saved = index.saved.get(employee.employeeId) || []
    return saved.length ? saved.map(row => ({ ...row, days: { ...row.days } })) : [{ employeeId: employee.employeeId, workLocationId: employee.workLocationId,
      payrollDivisor: employee.payrollDivisor || context.calendarDays, applicableDays: employee.applicableDays,
      days: Object.fromEntries(Array.from({ length: context.calendarDays }, (_, day) => [day + 1,
        employee.applicableDays && !employee.applicableDays.includes(day + 1) ? 'N/A' : locationAttendancePolicyFor(context, employee.employeeId, employee.workLocationId, day + 1)?.status || index.recorded.get(`${employee.employeeId}:${day + 1}`)?.status || ''])) }]
  })
  applyLocationPolicyDays(context, rows)
  return rows
}
export function reviewLocationAttendance(context: ManualLocationContext, rows: ManualLocationRow[], checkTotals = true) {
  const seen = new Set<string>(), employees = new Map<number, ManualLocationRow[]>(), index = contextIndex(context)
  for (const row of rows) {
    const key = locationAttendanceKey(row), employee = index.employees.get(row.employeeId)
    if (!employee || !index.locations.has(row.workLocationId) || seen.has(key)) throw Error(`${employee?.employeeCode || row.employeeId}: each employee/location must occur once and belong to this client.`)
    if (!Number.isInteger(row.payrollDivisor) || row.payrollDivisor < 1 || row.payrollDivisor > 31) throw Error(`${employee.employeeCode}: enter a whole monthly divisor from 1 to 31.`)
    if (Object.keys(row.days).some(day => !Number.isInteger(Number(day)) || Number(day) < 1 || Number(day) > context.calendarDays)) throw Error(`${employee.employeeCode}: a date is outside this month.`)
    seen.add(key); const parts = employees.get(row.employeeId) || []; parts.push(row); employees.set(row.employeeId, parts)
  }
  return [...employees].map(([id, parts]) => {
    const employee = index.employees.get(id)!
    const applicable = new Set(employee.applicableDays ?? Array.from({ length: context.calendarDays }, (_, day) => day + 1))
    if (new Set(parts.map(row => row.payrollDivisor)).size !== 1) throw Error(`${employee.employeeCode}: all locations must share one monthly divisor.`)
    let present = 0, payable = 0, pending = 0
    for (let day = 1; day <= context.calendarDays; day++) {
      const statuses = parts.map(row => normalizeLocationDay(row.days[day]))
      for (const [part, status] of statuses.entries()) if (!['', 'P', 'A', 'HD', 'N/A'].includes(status)) {
        const policy = index.policy.get(`${id}:${day}:${status}`)
        if (!policy || !locationPolicyApplies(policy, parts[part].workLocationId)) throw Error(`${employee.employeeCode}, day ${day}: unknown status for this work location. Use P/1, A/0, HD/0.5, N/A or the saved policy-calendar status.`)
      }
      const owned = statuses.filter(value => value && value !== 'N/A')
      if (!applicable.has(day) && owned.length) throw Error(`${employee.employeeCode}, day ${day}: outside employment dates. Use N/A at every location.`)
      if (applicable.has(day) && !owned.length) pending++
      if (owned.length > 1 && !(owned.length === 2 && owned.every(value => value === 'HD'))) {
        const locations = parts.filter((_, part) => statuses[part] && statuses[part] !== 'N/A').map(row => index.labels.get(row.workLocationId) || `Location ${row.workLocationId}`)
        throw Error(`${employee.employeeName} · ${employee.employeeCode}, ${context.document.month}-${String(day).padStart(2, '0')} (day ${day}): overlapping locations ${locations.join(' and ')}. Keep one location or two half-days; mark other locations N/A.`)
      }
      for (const row of parts) { const units = locationDayUnits(context, row, day); present += units.present; payable += units.payable; if (units.pending) pending++ }
    }
    if (checkTotals && (present > parts[0].payrollDivisor || payable > parts[0].payrollDivisor)) throw Error(`${employee.employeeCode}: combined days exceed the shared monthly divisor ${parts[0].payrollDivisor}.`)
    return { employeeId: id, present, payable, pending, complete: pending === 0, divisor: parts[0].payrollDivisor }
  })
}
const dates = (context: ManualLocationContext) => Array.from({ length: context.calendarDays }, (_, day) => `${context.document.month}-${String(day + 1).padStart(2, '0')}`)
const portalHeaders = (context: ManualLocationContext) => ['ClientId', 'Month', 'Revision', 'EmployeeId', 'EmployeeCode', 'EmployeeName', 'WorkLocationId', 'Location', 'PayrollDivisor', 'PolicyVersion', ...dates(context)]
const simpleHeaders = (context: ManualLocationContext) => ['ClientId', 'Month', 'Revision', 'FormatVersion', 'Employee code', 'Employee name', 'Work location', 'Monthly divisor', 'PolicyVersion', 'EmployeeLocationBaselines', ...dates(context)]
const identityKey = (value: string) => value.trim().toLocaleUpperCase('en-US')
const fieldKey = (value: string) => identityKey(value).replace(/[\s_-]+/g, '')
const owned = (status: string) => !!status && status !== 'N/A'

/** Human-readable names remain plain unless this client has two locations with that name. */
export function locationAttendanceLocationLabel(context: ManualLocationContext, locationId: number) {
  const label = contextIndex(context).labels.get(locationId)
  if (label === undefined) throw Error(`Work location ${locationId} does not belong to this client.`)
  return label
}

/** A workbook baseline is an optimistic import check, never a replacement for the API revision/policy review. */
export const locationAttendanceRowSignature = (context: ManualLocationContext, row: ManualLocationRow) => JSON.stringify([
  row.payrollDivisor, Array.from({ length: context.calendarDays }, (_, day) => normalizeLocationDay(row.days[day + 1])),
])
export type LocationAttendanceWorkbookOptions = { format?: 'simple' | 'portal'; baselineRows?: ManualLocationRow[] }
export function locationAttendanceWorkbook(context: ManualLocationContext, rows: ManualLocationRow[], options: LocationAttendanceWorkbookOptions = {}): XlsxSheet[] {
  const portal = options.format === 'portal', baselines = options.baselineRows || locationAttendanceRows(context), index = contextIndex(context)
  const headers = [...(portal ? portalHeaders(context) : simpleHeaders(context))]
  const stateColumn = headers.indexOf(portal ? 'Location' : 'Work location') + 1
  headers.splice(stateColumn, 0, 'State')
  const widths = [12, 12, 10, 12, 18, 26, portal ? 12 : 34, portal ? 28 : 16, 14, 12, ...Array.from({ length: context.calendarDays }, () => 9)]
  widths.splice(stateColumn, 0, 24)
  const hidden = portal ? ['ClientId', 'Revision', 'EmployeeId', 'WorkLocationId', 'PolicyVersion'] : ['ClientId', 'Revision', 'FormatVersion', 'PolicyVersion', 'EmployeeLocationBaselines']
  const byEmployee = new Map<number, ManualLocationRow[]>()
  for (const row of baselines) { const parts = byEmployee.get(row.employeeId) || []; parts.push(row); byEmployee.set(row.employeeId, parts) }
  const snapshots = new Map<number, string>()
  for (const id of new Set(rows.map(row => row.employeeId))) {
    const parts = byEmployee.get(id) || []
    if (parts.length > 50 || new Set(parts.map(locationAttendanceKey)).size !== parts.length) throw Error('An employee may have at most 50 unique location rows in a downloaded grid.')
    snapshots.set(id, JSON.stringify({ version: 1, clientId: context.document.clientId, employeeId: id, month: context.document.month,
      revision: context.document.revision, policyVersion: context.employeePolicyVersions[id],
      locations: Object.fromEntries(parts.map(row => [row.workLocationId, locationAttendanceRowSignature(context, row)])) }))
  }
  return [{ name: 'Location attendance', freezeRows: 1, freezeColumns: stateColumn + 1, hiddenColumns: hidden.map(name => headers.indexOf(name)),
    columnWidths: widths,
    rows: [headers, ...rows.map(row => {
      const employee = index.employees.get(row.employeeId)
      if (!employee) throw Error(`Employee ${row.employeeId} does not belong to this client.`)
      const location = index.locations.get(row.workLocationId)
      if (!location) throw Error(`Work location ${row.workLocationId} does not belong to this client.`)
      const scope = [context.document.clientId, context.document.month, context.document.revision]
      const values = [...scope, ...(portal ? [row.employeeId, employee.employeeCode, employee.employeeName, row.workLocationId, location.name, row.payrollDivisor, context.employeePolicyVersions[row.employeeId]]
        : [2, employee.employeeCode, employee.employeeName, locationAttendanceLocationLabel(context, row.workLocationId), row.payrollDivisor, context.employeePolicyVersions[row.employeeId], snapshots.get(row.employeeId) || '{}']),
      ...Array.from({ length: context.calendarDays }, (_, day) => ({ value: normalizeLocationDay(row.days[day + 1]), style: 'text' as const }))]
      values.splice(stateColumn, 0, location.state || '')
      return values
    })] },
    { name: 'Work locations', freezeRows: 1, columnWidths: [48, 26, 26], rows: [['Work location', 'City', 'State'], ...context.locations.map(location => [locationAttendanceLocationLabel(context, location.id), location.city || '', location.state || ''])] },
    { name: 'Instructions', columnWidths: [24, 110], rows: [
      ['Employee / location', 'Use this client’s Employee code and a Work location from the Work locations sheet. Repeat the employee on a second row for another location. Do not guess names or change the hidden scope/proof columns.'],
      ['State', 'Read from the Work Location Master for this row. This is for reference; attendance is matched by the employee and work location, not by edited State text.'],
      ['Separate files', 'Upload one location or several. Omitted employee/location rows are retained. Review and save to combine them into one employee month.'],
      ['Re-upload', 'An unchanged employee/location baseline can be updated. A file that would overwrite a changed location is rejected; download its current grid first. Identical uploads do not create duplicates.'],
      ['P / 1', 'Present and payable 1'], ['A / 0', 'Explicit absent and payable 0'], ['HD / 0.5', 'Half-day'], ['N/A', 'Not assigned to this location on this date'], ['Blank', 'Pending for this uploaded location; never converted to absence or used to erase another location.'],
      ['Policy calendar', 'Saved leave, holidays and weekly offs retain their policy-derived payable units. Unknown codes are rejected.'],
      ['One payroll', 'All locations share one monthly divisor. Do not add divisors. Two half-days across locations are allowed; overlapping full days require correction.'],
    ] }]
}

function readBaselines(value: string, context: ManualLocationContext, employeeId: number, revision: number, rowNumber: number) {
  const invalid = () => Error(`Row ${rowNumber}: attendance baseline is missing or invalid. Download the current grid.`)
  if (!value || value.length > 64000) throw invalid()
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch { throw invalid() }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalid()
  const envelope = parsed as Record<string, unknown>
  if (envelope.version !== 1 || envelope.clientId !== context.document.clientId || envelope.employeeId !== employeeId || envelope.month !== context.document.month
    || envelope.revision !== revision || envelope.policyVersion !== context.employeePolicyVersions[employeeId]
    || !envelope.locations || typeof envelope.locations !== 'object' || Array.isArray(envelope.locations) || Object.keys(envelope.locations).length > 50) throw invalid()
  const result = new Map<number, { signature: string; hasOwned: boolean }>()
  for (const [id, signature] of Object.entries(envelope.locations)) {
    if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)) || typeof signature !== 'string') throw invalid()
    let parts: unknown
    try { parts = JSON.parse(signature) } catch { throw invalid() }
    if (!Array.isArray(parts) || parts.length !== 2 || !Number.isInteger(parts[0]) || parts[0] < 1 || parts[0] > 31 || !Array.isArray(parts[1]) || parts[1].length !== context.calendarDays
      || parts[1].some((status: unknown) => typeof status !== 'string' || status.length > 32 || normalizeLocationDay(status) !== status) || JSON.stringify(parts) !== signature) throw invalid()
    result.set(Number(id), { signature, hasOwned: parts[1].some((status: string) => owned(status)) })
  }
  return result
}

export function readLocationAttendanceWorkbook(context: ManualLocationContext, current: ManualLocationRow[], sheet: { headers: string[]; rows: string[][] }) {
  const simple = sheet.headers.some(header => fieldKey(header) === 'FORMATVERSION'), required = simple ? simpleHeaders(context) : portalHeaders(context), index = contextIndex(context)
  const indices = new Map<string, number>()
  for (const header of required) {
    const matches = sheet.headers.map((value, index) => ({ value, index })).filter(item => simple ? fieldKey(item.value) === fieldKey(header) : item.value.trim() === header)
    if (matches.length !== 1) throw Error(`Location attendance requires ${header} exactly once. Download the current grid.`)
    indices.set(fieldKey(header), matches[0].index)
  }
  if (sheet.headers.some(header => /^\d{4}-\d{2}-\d{2}$/.test(header.trim()) && !dates(context).includes(header.trim()))) throw Error('A date column is outside the selected month. Download the current grid.')
  const filled = sheet.rows.map((cells, index) => ({ cells, rowNumber: index + 2 })).filter(({ cells }) => cells.some(value => value.trim()))
  if (!filled.length || filled.length > 10000) throw Error('Upload 1–10000 employee/location rows.')
  const seen = new Map<string, number>(), currentRows = new Map(current.map(row => [locationAttendanceKey(row), row]))
  const rows = filled.map(({ cells, rowNumber }) => {
    const get = (name: string) => (cells[indices.get(fieldKey(name))!] ?? '').trim()
    const revision = Number(get('Revision'))
    if (Number(get('ClientId')) !== context.document.clientId || get('Month') !== context.document.month || !get('Revision') || !Number.isSafeInteger(revision) || revision < 0 || revision > context.document.revision
      || !simple && revision !== context.document.revision || simple && get('FormatVersion') !== '2') throw Error(`Row ${rowNumber}: scope or identity changed. Download the current grid.`)
    const byId = index.employees.get(Number(get('EmployeeId')))
    const matches = simple ? index.employeeCodes.get(identityKey(get('Employee code'))) || [] : byId ? [byId] : []
    if (matches.length !== 1) throw Error(`Row ${rowNumber}: Employee code ${get('Employee code') || '(blank)'} must match one employee in this client.`)
    const employee = matches[0], employeeId = employee.employeeId
    if (!simple && (employee.employeeCode !== get('EmployeeCode') || employee.employeeName !== get('EmployeeName')) || simple && get('Employee name') && employee.employeeName !== get('Employee name')
      || !context.employeePolicyVersions[employeeId] || get('PolicyVersion') !== context.employeePolicyVersions[employeeId]) throw Error(`Row ${rowNumber}: scope or identity changed. Download the current grid.`)
    const byLocationId = index.locations.get(Number(get('WorkLocationId')))
    const locationMatches = simple ? index.locationLabels.get(identityKey(get('Work location'))) || [] : byLocationId?.name === get('Location') ? [byLocationId] : []
    if (locationMatches.length !== 1) throw Error(`Row ${rowNumber}: Work location ${get('Work location') || get('Location') || '(blank)'} must match one location in this client. Use the Work locations sheet; duplicate names need its full label.`)
    const workLocationId = locationMatches[0].id
    if (employee.lockedPayRunId) throw Error(`${employee.employeeCode}: saved payroll #${employee.lockedPayRunId} locks this month.`)
    if (!get(simple ? 'Monthly divisor' : 'PayrollDivisor')) throw Error(`Row ${rowNumber}: payroll divisor is required.`)
    const row: ManualLocationRow = { employeeId, workLocationId, payrollDivisor: Number(get(simple ? 'Monthly divisor' : 'PayrollDivisor')),
      days: Object.fromEntries(dates(context).map((name, day) => [day + 1, normalizeLocationDay(get(name))])) }
    const key = locationAttendanceKey(row), firstRow = seen.get(key)
    if (firstRow !== undefined) throw Error(`${employee.employeeName} · ${employee.employeeCode} · ${locationMatches[0].name}: rows ${firstRow} and ${rowNumber} repeat the same employee/location. Keep one row; use a different Work location for a transfer.`)
    seen.set(key, rowNumber)
    if (simple) {
      const baseline = readBaselines(get('EmployeeLocationBaselines'), context, employeeId, revision, rowNumber).get(workLocationId), existing = currentRows.get(key)
      const currentSignature = existing && locationAttendanceRowSignature(context, existing)
      const unchanged = existing && (currentSignature === baseline?.signature || currentSignature === locationAttendanceRowSignature(context, row))
      const neutral = !existing && !baseline?.hasOwned
      if (!unchanged && !neutral) throw Error(`Row ${rowNumber}: ${employee.employeeName} · ${employee.employeeCode} · ${locationMatches[0].name} changed after this template was downloaded. Its current attendance was kept. Download the current grid before replacing this location.`)
    }
    return row
  })
  const ids = new Set(rows.map(row => row.employeeId)), imported = new Map(rows.map(row => [locationAttendanceKey(row), row]))
  const merged = current.filter(row => ids.has(row.employeeId)).map(row => {
    const key = locationAttendanceKey(row), replacement = imported.get(key)
    imported.delete(key)
    return replacement || { ...row, days: { ...row.days } }
  })
  merged.push(...imported.values())
  reviewLocationAttendance(context, merged, false)
  applyLocationPolicyDays(context, merged, true)
  reviewLocationAttendance(context, merged, false)
  return merged
}
