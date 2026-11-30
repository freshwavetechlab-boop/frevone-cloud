import type { EmployeeMonthlyAttendance } from '../types/payroll'

type MonthlyAttendanceImportRow = EmployeeMonthlyAttendance & { workLocationName?: string }
const headerKey = (value: string) => value.replace(/[\s_-]/g, '').toLowerCase()

// Aggregate totals are deliberate inputs. Never manufacture dated attendance,
// assign a new location, or turn unknown presence into zero during an upload.
export function prepareMonthlyAttendanceImport(cells: string[][], roster: MonthlyAttendanceImportRow[], month: string) {
  const headers = cells[0]?.map(headerKey) ?? []
  const fields = ['EmployeeId', 'EmployeeCode', 'WorkLocationId', 'WorkLocation', 'WorkingDays', 'PresentDays', 'PayableDays', 'LopDays', 'Remarks']
  const required = ['EmployeeCode', 'WorkingDays', 'PresentDays']
  if (required.some(name => headers.filter(value => value === headerKey(name)).length !== 1)) throw Error(`Monthly totals workbook requires ${required.join(', ')}.`)
  if (fields.some(name => headers.filter(value => value === headerKey(name)).length > 1)) throw Error('Monthly attendance columns must be unique; review the repeated identity or day heading.')
  const data = cells.slice(1).filter(row => row.some(value => value.trim()))
  if (!data.length || data.length > 1000) throw Error('Import 1–1000 monthly attendance rows at a time.')
  const seen = new Set<number>()
  return data.map((row, index) => {
    const get = (name: string) => (row[headers.indexOf(headerKey(name))] ?? '').trim()
    const has = (name: string) => headers.includes(headerKey(name))
    const code = get('EmployeeCode').toUpperCase()
    const matches = roster.filter(employee => employee.employeeCode.trim().toUpperCase() === code)
    if (!code || matches.length !== 1) throw Error(`Row ${index + 2}: employee code is missing, duplicated or outside the selected policy.`)
    const employee = matches[0]
    if (seen.has(employee.employeeId)) throw Error(`Row ${index + 2}: employee ${employee.employeeCode} is duplicated. Monthly totals allow one row per employee; use Location calendar for location parts.`)
    seen.add(employee.employeeId)
    const identity = (name: string, expected: number) => {
      if (!has(name)) return
      const text = get(name)
      if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text)) || Number(text) !== expected)
        throw Error(`Row ${index + 2}: ${name} does not match ${employee.employeeCode} in the current attendance scope. Download a fresh template; location assignments were not changed.`)
    }
    identity('EmployeeId', employee.employeeId)
    identity('WorkLocationId', employee.workLocationId || 0)
    const location = get('WorkLocation'), currentLocation = employee.workLocationName?.trim() || ''
    if (has('WorkLocation') && (location ? location.toLocaleLowerCase() !== currentLocation.toLocaleLowerCase() : !has('WorkLocationId') && !!employee.workLocationId))
      throw Error(`Row ${index + 2}: WorkLocation does not match ${employee.employeeCode}'s current attendance location. Download a fresh template; use Location calendar for split locations.`)
    if (employee.sourceType?.trim().toLowerCase() === 'manuallocation')
      throw Error(`Row ${index + 2}: ${employee.employeeCode} has location attendance. Edit its dates in Location calendar so earlier location parts remain intact.`)
    const days = (name: string, fallback?: number) => {
      const text = get(name)
      if (!text && fallback !== undefined) return fallback
      const value = Number(text)
      if (!text || !Number.isFinite(value) || value < 0 || value > 31 || Math.abs(value * 100 - Math.round(value * 100)) > 0.000001)
        throw Error(`Row ${index + 2}: enter an explicit valid ${name}, including 0 when intended; days support up to two decimals.`)
      return value
    }
    const workingDays = days('WorkingDays'), presentDays = days('PresentDays'), payableDays = days('PayableDays', presentDays)
    if (!workingDays || !Number.isInteger(workingDays) || presentDays > workingDays || payableDays > workingDays)
      throw Error(`Row ${index + 2}: payroll days must be a whole number from 1 to 31, with present/payable days within that divisor.`)
    // Old files may still contain a LOP column. It is a derived result, never
    // a competing editable basis or a reason to discard explicit paid leave.
    const lopDays = Math.round((workingDays - payableDays) * 100) / 100
    return { ...employee, month, workingDays, presentDays, payableDays, lopDays, actualPresenceKnown: true, sourceType: 'Monthly', remarks: get('Remarks') || 'Reviewed monthly attendance totals import.' }
  })
}
