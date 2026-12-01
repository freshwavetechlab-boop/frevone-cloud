import type { Component, Employee, Setup } from '../types/payroll'
import type { LocationSalaryRulesDocument } from '../types/locationSalaryRules'
import { employeeSalaryInputFields } from './employeeSalaryImport'
import { assignedEmployeeSalaryTemplate } from './employeeSalaryTemplate'
import { firstSalaryRuleText } from './salaryTemplateInput'
import { normalizeEmployeeSalaryAmount, parseSalaryUnits } from './employeeCtc'
import { parseImportPreviewSheets } from './importPreview'
import { filterEmployeeSummaryRows } from './smartBulkImport'
import { buildXlsxBlob, type XlsxSheet } from './xlsx'

export type EmployeeSalaryComponentsContext = { clientId: number; employees: Employee[]; setup: Setup; locationRules: LocationSalaryRulesDocument }
type InputColumn = { id: string; name: string; header: string }
const identityHeaders = ['Employee ID', 'Employee Code', 'Employee Name']
const metadataSheet = 'References'
const key = (text: string) => text.trim().replace(/\s+/g, ' ').toUpperCase()

/** This workbook edits zero-default employee inputs, never calculated pay. */
export function employeeSalaryComponentsModel(context: EmployeeSalaryComponentsContext) {
  const { clientId, setup, locationRules } = context
  if (clientId <= 0 || locationRules.clientId !== clientId) throw Error('Select the client and reload its salary rules.')
  const employees = context.employees.filter(employee => employee.clientId === clientId)
  const components = new Map(setup.salaryComponents.map(component => [String(component.id), component]))
  const byTemplate = new Map<string, Map<string, InputColumn>>()
  const columns = new Map<string, InputColumn>()
  const assignments = new Map<number, string>()
  for (const employee of employees) {
    const template = assignedEmployeeSalaryTemplate(setup.salaryStructures, clientId, employee.salaryStructureId)
    if (!template) continue
    const templateId = String(template.id)
    assignments.set(employee.id, templateId)
    if (byTemplate.has(templateId)) continue
    const inputs = new Map<string, InputColumn>()
    for (const field of employeeSalaryInputFields(template, setup.salaryComponents)) {
      const id = field.code.slice('SALARY_INPUT:'.length), component = components.get(id)!
      const line = template.lines.find(value => String(value.componentId) === id)!
      const expression = firstSalaryRuleText(line.formula, line.value, component.formula, component.value) || '0'
      if (parseSalaryUnits(expression, 4, 10000000000000n) !== 0n) continue
      const bound = locationRules.bindings.some(binding => binding.templateId === templateId && binding.componentId === id && binding.source === 'LocationRule')
      if (locationRules.rules.some(rule => rule.active && rule.componentId === id
        && (rule.calculationType === 'Formula' && !!rule.formula?.trim() || bound && rule.value != null))) continue
      const column = { id, name: component.name.trim() || component.code, header: field.header }
      if (columns.has(id) && columns.get(id)!.header !== column.header)
        throw Error(`${column.name} uses both monthly amounts and daily rates in this client’s templates. Review the input units before exporting together.`)
      inputs.set(id, column); columns.set(id, column)
    }
    byTemplate.set(templateId, inputs)
  }
  const names = new Set(identityHeaders.map(key))
  for (const column of columns.values()) {
    if (names.has(key(column.name))) throw Error(`Component name "${column.name}" is repeated. Give these components distinct names before downloading.`)
    names.add(key(column.name))
  }
  return { employees, components, columns: [...columns.values()], byTemplate, assignments }
}

function savedAmount(employee: Employee, component: Component) {
  let values: Record<string, unknown> = employee.salaryComponents
  if (!values || !Object.keys(values).length) {
    try {
      const parsed: unknown = JSON.parse(employee.salaryJson || '{}')
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error()
      values = parsed as Record<string, unknown>
    } catch { throw Error(`${employee.employeeCode}: saved salary inputs could not be read. Reopen this employee before exporting.`) }
  }
  const id = String(component.id)
  const aliases = Object.keys(values).filter(name => key(name) === key(component.code))
  if (!Object.hasOwn(values, id) && new Set(aliases.map(name => String(values[name]))).size > 1)
    throw Error(`${employee.employeeCode}: conflicting saved values for ${component.name}. Review this employee first.`)
  const value = Object.hasOwn(values, id) ? values[id] : aliases.length ? values[aliases[0]] : 0
  if (value == null || value === '') return ''
  const text = String(value)
  if (parseSalaryUnits(text, 4, 10000000000000n, false, true) === null)
    throw Error(`${employee.employeeCode}: ${component.name} has an invalid saved amount. Review this employee first.`)
  return Number(normalizeEmployeeSalaryAmount(text))
}

export function buildEmployeeSalaryComponentsWorkbook(context: EmployeeSalaryComponentsContext): XlsxSheet[] {
  const model = employeeSalaryComponentsModel(context)
  if (!model.employees.length) throw Error('There are no existing employees for this client.')
  if (!model.columns.length) throw Error('No zero-default employee inputs are configured in the assigned salary templates. Calculated components do not need bulk amounts.')
  const headers = [...identityHeaders, ...model.columns.map(column => column.name)]
  const rows = model.employees.map(employee => {
    const inputs = model.byTemplate.get(model.assignments.get(employee.id) || '')
    return [String(employee.id), employee.employeeCode, `${employee.firstName} ${employee.lastName}`.trim(), ...model.columns.map(column =>
      inputs?.has(column.id) ? savedAmount(employee, model.components.get(column.id)!) : '')]
  })
  return [
    { name: 'Salary components', rows: [headers, ...rows], freezeRows: 1, freezeColumns: 3,
      columnWidths: headers.map((header, index) => index === 2 ? 30 : Math.max(18, Math.min(40, header.length + 3))) },
    { name: metadataSheet, hidden: true, rows: [['Type', 'ID', 'Value'], ['Client', String(context.clientId), '1'],
      ...model.employees.map(employee => ['Employee', String(employee.id), model.assignments.get(employee.id) || '']),
      ...model.columns.map(column => ['Component', column.id, column.name])] },
  ]
}

/** Translate plain public headings into the existing, reviewed salary-input import. */
export async function prepareEmployeeSalaryComponentsUpload(file: File, effectiveFrom: string, context: EmployeeSalaryComponentsContext): Promise<File> {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom) ? new Date(effectiveFrom + 'T00:00:00Z') : undefined
  if (!date || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== effectiveFrom || date.getUTCFullYear() < 1900)
    throw Error('Select a valid salary effective date before reviewing updates.')
  if (!file.name.toLowerCase().endsWith('.xlsx')) throw Error('Upload the downloaded salary components .xlsx file.')
  const sheets = await parseImportPreviewSheets(file), data = sheets.filter(sheet => key(sheet.name) === 'SALARY COMPONENTS')
  const meta = sheets.filter(sheet => key(sheet.name) === key(metadataSheet))
  if (data.length !== 1 || meta.length !== 1 || meta[0].headers.join('|') !== 'Type|ID|Value')
    throw Error('Use the downloaded Bulk salary components workbook, with its original worksheet names.')
  const client = meta[0].rows.filter(row => row[0] === 'Client')
  if (client.length !== 1 || client[0][1] !== String(context.clientId) || client[0][2] !== '1')
    throw Error('This salary workbook belongs to another client. Download the selected client’s workbook.')
  const originalTemplates = new Map<string, string>(), originalColumns = new Map<string, string>()
  for (const row of meta[0].rows) {
    if (row[0] === 'Employee') {
      if (originalTemplates.has(row[1])) throw Error('The workbook employee context is duplicated. Download it again.')
      originalTemplates.set(row[1], row[2] || '')
    }
    if (row[0] === 'Component') {
      if (originalColumns.has(key(row[2] || ''))) throw Error('The workbook component context is duplicated. Download it again.')
      originalColumns.set(key(row[2] || ''), row[1])
    }
  }
  const sheet = filterEmployeeSummaryRows(data[0]).sheet, model = employeeSalaryComponentsModel(context)
  const headers = sheet.headers.map(key)
  if (new Set(headers).size !== headers.length) throw Error('A column is repeated in the uploaded workbook.')
  const identity = identityHeaders.map(header => headers.indexOf(key(header)))
  if (identity.some(index => index < 0)) throw Error('Keep the Employee ID, Employee Code and Employee Name columns.')
  const currentColumns = new Map(model.columns.map(column => [column.id, column]))
  const inputs = sheet.headers.flatMap((header, index) => {
    if (identity.includes(index)) return []
    const id = originalColumns.get(key(header)), column = id ? currentColumns.get(id) : undefined
    if (!column || key(column.name) !== key(header)) throw Error(`"${header}" is no longer an editable zero-default component. Download the current workbook.`)
    return [{ ...column, index }]
  })
  if (!inputs.length) throw Error('Keep at least one employee salary input column.')
  const employees = new Map(model.employees.map(employee => [String(employee.id), employee]))
  const seen = new Set<number>(), rows: string[][] = []
  for (const [index, values] of sheet.rows.entries()) {
    if (!values.some(value => value.trim())) continue
    const rowNumber = sheet.sourceRowNumbers?.[index] || index + 2
    const id = values[identity[0]]?.trim() || '', code = values[identity[1]]?.trim() || ''
    const employee = employees.get(id)
    if (!employee || key(employee.employeeCode) !== key(code) || !originalTemplates.has(id))
      throw Error(`Row ${rowNumber}: Employee ID and code must match an existing employee in this client. No new employee will be created.`)
    if (seen.has(employee.id)) throw Error(`Row ${rowNumber}: ${code} appears more than once. Keep one salary row per employee.`)
    seen.add(employee.id)
    const name = values[identity[2]]?.trim()
    if (name && key(name) !== key(`${employee.firstName} ${employee.lastName}`))
      throw Error(`Row ${rowNumber}: employee name does not match ${code}. Check that the salary amounts are on the correct row.`)
    const templateId = model.assignments.get(employee.id) || ''
    if (originalTemplates.get(id) !== templateId) throw Error(`Row ${rowNumber}: ${code} now has a different salary template. Download its current salary inputs.`)
    const allowed = model.byTemplate.get(templateId)
    const amounts = inputs.map(column => {
      const value = values[column.index]?.trim() || ''
      if (!value) return '' // Blank preserves the saved value; explicit 0 is an update.
      if (!allowed?.has(column.id)) throw Error(`Row ${rowNumber}: ${column.name} is not an employee input in ${code}’s assigned template. Leave it blank.`)
      if (parseSalaryUnits(value, 4, 10000000000000n, false, true) === null)
        throw Error(`Row ${rowNumber}, ${column.name}: enter an amount from 0 to 1,000,000,000, without commas or currency symbols.`)
      return normalizeEmployeeSalaryAmount(value)
    })
    if (!amounts.some(value => value !== '')) continue
    rows.push([id, employee.employeeCode, templateId, effectiveFrom, ...amounts])
  }
  if (!rows.length) throw Error('Enter at least one salary amount. Blank cells keep existing values; enter 0 to set an amount to zero.')
  const blob = buildXlsxBlob([{ name: 'Employees', rows: [
    ['Employee ID', 'Employee Code', 'Salary Template Id', 'Salary Effective From', ...inputs.map(column => column.header)], ...rows,
  ] }])
  return new File([blob], 'employee-salary-components-update.xlsx', { type: blob.type })
}
