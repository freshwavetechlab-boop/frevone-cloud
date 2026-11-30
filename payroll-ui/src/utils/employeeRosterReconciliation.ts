import { parseImportPreviewSheets } from './importPreview'
import { employeeCodeColumn } from './employeePreviewCodes'
import { buildXlsxBlob } from './xlsx'
import type { EmployeeRosterCodeResolution } from '../services/employeeRosterReconciliationService'

/** Apply only backend-proven blank code resolutions; identities and salary values stay intact. */
export async function applyRosterEmployeeCodes(file: File, resolutions: EmployeeRosterCodeResolution[]): Promise<File> {
  if (!resolutions.length) return file
  const sheets = await parseImportPreviewSheets(file)
  const targets = new Set<string>()
  for (const resolution of resolutions) {
    const matches = sheets.filter(sheet => sheet.name.toLowerCase() === resolution.sheet.toLowerCase())
    const sheet = matches.length === 1 ? matches[0] : undefined
    let column = sheet ? employeeCodeColumn(sheet.headers) : -1
    const row = sheet?.rows[resolution.rowNumber - 2]
    const key = `${resolution.sheet.toLowerCase()}|${resolution.rowNumber}`
    if (!sheet || !Number.isInteger(resolution.rowNumber) || resolution.rowNumber < 2 || !row || !resolution.employeeCode?.trim() || targets.has(key))
      throw Error('Employee code suggestions no longer match this file. Review the upload again.')
    if (column < 0) { column = sheet.headers.length; sheet.headers.push('Employee Code') }
    targets.add(key)
    if (row[column]?.trim() && row[column].trim().toUpperCase() !== resolution.employeeCode.trim().toUpperCase())
      throw Error(`Row ${resolution.rowNumber}: an existing uploaded employee code cannot be replaced automatically.`)
    sheet.rows[resolution.rowNumber - 2] = [...row]
    sheet.rows[resolution.rowNumber - 2][column] = resolution.employeeCode.trim()
  }
  return new File([buildXlsxBlob(sheets.map(sheet => ({ name: sheet.name, rows: [sheet.headers, ...sheet.rows] })))], file.name.replace(/\.[^.]+$/, '') + '-resolved.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}
