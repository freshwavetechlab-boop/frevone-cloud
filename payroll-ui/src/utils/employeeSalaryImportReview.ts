import type { EmployeeImportDecision, EmployeeImportPreflight } from '../services/settingsService'
import type { ImportPreviewData, ImportPreviewSheet } from './importPreview'
import { parseEmployeeSalaryInputUnits } from './employeeCtc'

function sameSalaryAmount(first: string, second: string) {
  const units = parseEmployeeSalaryInputUnits(first)
  return units !== null && units === parseEmployeeSalaryInputUnits(second)
}

export type SalaryInputPreviewComparison = {
  sheet: string; employeeId: string; employeeCode: string; oldValues: Record<string, string>; needsReview: boolean
  effectiveFrom?: string; effectiveTo?: string; changesCurrentPay?: boolean
}

export function salaryInputPreviewComparisons(review: EmployeeImportPreflight, sheets: ImportPreviewSheet[]): SalaryInputPreviewComparison[] {
  return review.rows.flatMap(row => {
    const sheet = sheets.find(source => source.name === row.sheet), values = sheet?.rows[row.rowNumber - 2]
    if (!sheet || !values) return []
    const oldValues = Object.fromEntries(sheet.headers.map((header, index) => [header, values[index] || '']))
    for (const change of row.changes) {
      const id = /^salaryInput:(\d+)$/.exec(change.field)?.[1]
      const header = id ? sheet.headers.find(header => header.endsWith(`[SALARY_INPUT:${id}]`))
        : change.field === 'salaryTemplateId' ? 'Salary Template Id' : undefined
      if (header) oldValues[header] = change.oldValue
    }
    return [{ sheet: sheet.name, employeeId: oldValues['Employee ID'], employeeCode: oldValues['Employee Code'], oldValues,
      needsReview: !!row.blockingReasons.length || !!row.canResolveConflict || !!row.duplicateGroup
        || !['MatchedByEmployeeId', 'MatchedByEmployeeCode'].includes(row.matchStatus),
      effectiveFrom: row.salaryEffectiveFrom?.slice(0, 10), effectiveTo: row.salaryEffectiveTo?.slice(0, 10),
      changesCurrentPay: row.salaryChangesCurrentPay ?? undefined }]
  })
}

export function salaryInputPreviewChanged(comparison: SalaryInputPreviewComparison, headers: string[], values: string[]) {
  return headers.some((header, index) => {
    const value = values[index]?.trim() || '', old = comparison.oldValues[header]?.trim() || ''
    if (/\[SALARY_INPUT:\d+\]$/i.test(header))
      return value !== '' && value !== old && !sameSalaryAmount(value, old)
    return value !== old
  })
}

/** The salary-only preview's Import button confirms these exact amounts and targets. */
export function reviewedEmployeeSalaryInputs(review: EmployeeImportPreflight, preview: ImportPreviewData): EmployeeImportDecision[] | undefined {
  const { headers, rows } = preview
  if (!review.canImport || !review.reviewToken || review.errors?.length || !rows.length
    || review.totalRows !== rows.length || review.rows.length !== rows.length || new Set(headers).size !== headers.length) return
  const idIndex = headers.indexOf('Employee ID'), codeIndex = headers.indexOf('Employee Code')
  const templateIndex = headers.indexOf('Salary Template Id'), dateIndex = headers.indexOf('Salary Effective From')
  const modeIndex = headers.indexOf('Salary Apply Mode')
  if ([idIndex, codeIndex, templateIndex].some(index => index < 0) || dateIndex < 0 && modeIndex < 0
    || headers.some(header => !['Employee ID', 'Employee Code', 'Salary Template Id', 'Salary Effective From', 'Salary Apply Mode'].includes(header)
      && !/\[SALARY_INPUT:[1-9]\d*\]$/i.test(header))) return
  const decisions: EmployeeImportDecision[] = [], targets = new Set<number>(), rowNumbers = new Set<number>()
  for (const row of review.rows) {
    const source = rows[row.rowNumber - 2], id = Number(source?.[idIndex]), code = source?.[codeIndex]?.trim().toUpperCase()
    if (modeIndex >= 0 && source?.[modeIndex] !== 'Recurring') return
    if (!source || !Number.isSafeInteger(id) || id <= 0 || targets.has(id) || rowNumbers.has(row.rowNumber)
      || row.sheet !== 'Employees' || row.matchedEmployeeId !== id || !code || row.matchedEmployeeCode?.trim().toUpperCase() !== code
      || !['MatchedByEmployeeId', 'MatchedByEmployeeCode'].includes(row.matchStatus)
      || row.blockingReasons.length || row.canResolveConflict || row.duplicateGroup) return
    const candidates = row.candidateEmployees ?? []
    if (candidates.length !== 1 || candidates[0].employeeId !== id
      || row.identityEvidence?.some(evidence => evidence.candidates.some(candidate => candidate.employeeId !== id))) return
    const changes = row.changes
    const candidateChanges = candidates[0].changes ?? []
    if (candidateChanges.length !== changes.length || candidateChanges.some(candidate =>
      !changes.some(change => change.field === candidate.field && change.newValue === candidate.newValue))) return
    for (const change of changes) {
      if (!change.payrollImpact || change.sensitive) return
      if (change.field === 'salaryTemplateId') {
        if (change.newValue !== source[templateIndex]) return
      } else {
        const componentId = /^salaryInput:([1-9]\d*)$/.exec(change.field)?.[1]
        const columns = componentId ? headers.flatMap((header, index) => header.endsWith(`[SALARY_INPUT:${componentId}]`) ? [index] : []) : []
        if (columns.length !== 1 || !source[columns[0]]?.trim()
          || !sameSalaryAmount(source[columns[0]], change.newValue)) return
      }
    }
    targets.add(id); rowNumbers.add(row.rowNumber)
    decisions.push({ rowNumber: row.rowNumber, sheet: row.sheet, action: 'update', employeeId: id,
      fieldChoices: Object.fromEntries(changes.map(change => [change.field, 'useImported' as const])) })
  }
  return decisions
}
