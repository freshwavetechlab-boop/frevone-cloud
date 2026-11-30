import type { EmployeeMonthlyAttendance } from '../types/payroll'
import type { XlsxSheet } from './xlsx'

export type MonthlyAttendanceWorkbookRow = EmployeeMonthlyAttendance & { workLocationName?: string; hasRecordedAttendance?: boolean }

export function buildMonthlyAttendanceWorkbook(rows: MonthlyAttendanceWorkbookRow[], month: string): XlsxSheet[] {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw Error('Select a valid payroll month before downloading attendance.')
  const headers = ['EmployeeId', 'EmployeeCode', 'EmployeeName', 'WorkLocationId', 'WorkLocation', 'WorkingDays', 'PresentDays', 'PayableDays', 'Remarks']
  return [{ name: 'Attendance', freezeRows: 1, freezeColumns: 3, columnWidths: [14, 22, 30, 18, 30, 18, 18, 18, 44],
    rows: [headers.map(value => ({ value, style: 'header' as const })), ...rows.map((row, index) => {
      const present = row.presentDays ?? '', hasRecordedAttendance = row.hasRecordedAttendance ?? row.workingDays > 0
      const linkedPayable = row.presentDays != null ? row.payableDays === row.presentDays : !hasRecordedAttendance
      return [
        { value: String(row.employeeId), type: 'text' as const, style: 'text' as const },
        { value: row.employeeCode, type: 'text' as const, style: 'text' as const }, row.employeeName,
        { value: String(row.workLocationId || 0), type: 'text' as const, style: 'text' as const }, row.workLocationName || '',
        { value: row.workingDays > 0 ? row.workingDays : '', style: 'input' as const }, { value: present, style: 'input' as const },
        // A normal row follows Present when edited in Excel. Saved differences
        // (paid leave, WO or an explicit zero) remain literal reviewed totals.
        linkedPayable ? { value: present, formula: `IF(G${index + 2}="","",G${index + 2})`, type: row.presentDays == null ? 'text' as const : 'number' as const, style: 'input' as const }
          : { value: row.payableDays, style: 'input' as const }, row.remarks || ''
      ]
    })] }]
}
