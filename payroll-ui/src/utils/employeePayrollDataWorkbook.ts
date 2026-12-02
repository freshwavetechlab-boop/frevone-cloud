import type { Employee, WorkLocation } from '../types/payroll'
import { assignedEmployeeSalaryTemplate, employeeSalaryTemplates } from './employeeSalaryTemplate'
import { employeeSavedSalaryInput, employeeZeroSalaryInputColumns, selectEmployeeSalaryInputColumns, type EmployeeSalaryComponentsContext, type EmployeeSalaryInputColumn } from './employeeSalaryComponentsWorkbook'
import { normalizeEmployeeSalaryAmount, parseEmployeeSalaryInputUnits, parseSalaryUnits, resolveEmployeeCtc } from './employeeCtc'
import { parseImportPreviewSheets } from './importPreview'
import { filterEmployeeSummaryRows, type BulkImportOperation } from './smartBulkImport'
import { buildXlsxBlob, type XlsxSheet } from './xlsx'

export type EmployeePayrollDataOptions = EmployeeSalaryComponentsContext & {
  templateId: string; operation: BulkImportOperation; locations: WorkLocation[]
}
type EmployeePayrollTemplateContext = Pick<EmployeeSalaryComponentsContext, 'clientId' | 'setup' | 'locationRules'>
const coreHeaders = ['Employee Code', 'Emp Name', 'Email', 'Mobile', 'Location', 'Monthly CTC']
const key = (value: string) => value.trim().replace(/[\s_.-]+/g, '').toUpperCase()
const identityKey = (value: string) => value.trim().toUpperCase()
const textKey = (value: string) => value.trim().replace(/\s+/g, ' ').toUpperCase()
const coreAliases: Record<string, string[]> = {
  code: ['Employee Code'], name: ['Emp Name', 'Employee Name'], email: ['Email', 'Work Email'],
  mobile: ['Mobile', 'Mobile Number'], location: ['Location', 'Work Location'], ctc: ['Monthly CTC', 'CTC Month'],
}

function payrollTemplateColumns({ clientId, setup, locationRules }: EmployeePayrollTemplateContext, templateId: string) {
  if (clientId <= 0 || locationRules.clientId !== clientId) throw Error('Select this client and reload its salary rules.')
  const template = employeeSalaryTemplates(setup.salaryStructures, clientId).find(value => String(value.id) === templateId)
  if (!template) throw Error('Choose a saved salary template for this client.')
  const columns = employeeZeroSalaryInputColumns(template, setup.salaryComponents, locationRules)
  const names = new Set(Object.values(coreAliases).flat().map(key))
  for (const column of columns) {
    if (names.has(key(column.name))) throw Error(`Component name "${column.name}" is ambiguous. Give it a distinct name before downloading.`)
    names.add(key(column.name))
  }
  return { template, columns }
}

export function employeePayrollDataColumns(context: EmployeePayrollTemplateContext, templateId: string): EmployeeSalaryInputColumn[] {
  return payrollTemplateColumns(context, templateId).columns
}

function payrollModel(options: EmployeePayrollDataOptions) {
  const { clientId, setup, locationRules, templateId } = options
  const { template, columns } = payrollTemplateColumns(options, templateId)
  const employees = options.employees.filter(employee => employee.clientId === clientId)
  const components = new Map(setup.salaryComponents.map(component => [String(component.id), component]))
  const inputsFor = (employee: Employee | undefined) => {
    const assigned = employee ? assignedEmployeeSalaryTemplate(setup.salaryStructures, clientId, employee.salaryStructureId) : template
    return { assigned, inputs: new Map((assigned ? employeeZeroSalaryInputColumns(assigned, setup.salaryComponents, locationRules) : []).map(column => [column.id, column])) }
  }
  return { template, columns, components, employees, inputsFor }
}

/** A single plain sheet. No calculated columns, technical headings or instruction pages. */
export function buildEmployeePayrollDataWorkbook(options: EmployeePayrollDataOptions, selectedColumnIds?: readonly string[]): XlsxSheet[] {
  const model = payrollModel(options)
  const columns = selectEmployeeSalaryInputColumns(model.columns, selectedColumnIds)
  const headers = [...coreHeaders, ...columns.map(column => column.name)]
  const rows = options.operation === 'update' ? model.employees.map(employee => {
    const { assigned, inputs } = model.inputsFor(employee)
    const ctc = assigned ? resolveEmployeeCtc(String(employee.annualCtc ?? 0), '').monthly : ''
    return [employee.employeeCode, `${employee.firstName} ${employee.lastName}`.trim(), employee.workEmail || '', employee.personalDetails?.mobile || '',
      options.locations.find(location => location.clientId === options.clientId && location.id === employee.workLocationId)?.name || '', ctc,
      ...columns.map(column => inputs.get(column.id)?.header === column.header ? employeeSavedSalaryInput(employee, model.components.get(column.id)!, '') : '')]
  }) : []
  return [{ name: 'Employees', rows: [headers, ...rows] }]
}

/** Convert simple headings to existing employee/salary fields before normal identity review. */
export async function prepareEmployeePayrollDataUpload(file: File, options: EmployeePayrollDataOptions): Promise<File> {
  if (!/\.(xlsx|csv)$/i.test(file.name)) throw Error('Upload a completed payroll-related Excel or CSV file.')
  const sheets = (await parseImportPreviewSheets(file)).filter(sheet => !['references', 'instructions', 'masters'].includes(sheet.name.trim().toLowerCase()))
  if (sheets.length !== 1) throw Error('Use one payroll-related data worksheet.')
  const sheet = filterEmployeeSummaryRows(sheets[0]).sheet, model = payrollModel(options)
  const headers = sheet.headers.map(key)
  if (new Set(headers).size !== headers.length) throw Error('A column is repeated. Keep one column for each payroll input.')
  const indexes = Object.fromEntries(Object.entries(coreAliases).map(([field, aliases]) => {
    const matches = headers.flatMap((header, index) => aliases.some(alias => key(alias) === header) ? [index] : [])
    if (matches.length > 1) throw Error(`Keep only one ${aliases[0]} column.`)
    return [field, matches[0] ?? -1]
  }))
  if (indexes.code < 0) throw Error('Keep the Employee Code column to identify employees.')
  const coreIndexes = new Set(Object.values(indexes).filter(index => index >= 0))
  const inputs = sheet.headers.flatMap((header, index) => {
    if (coreIndexes.has(index)) return []
    const named = model.columns.filter(column => key(column.name) === key(header))
    const matches = named.length ? named : model.columns.filter(column => key(model.components.get(column.id)!.code) === key(header))
    if (matches.length !== 1) throw Error(`"${header}" is not a zero-default payroll input in the selected template. Use the Payroll-related data download.`)
    return [{ ...matches[0], index }]
  })
  if (new Set(inputs.map(column => column.id)).size !== inputs.length) throw Error('A salary component is included more than once.')
  const employees = new Map<string, Employee>()
  for (const employee of model.employees) {
    if (employees.has(identityKey(employee.employeeCode))) throw Error('Employee codes are duplicated in this client. Resolve them before uploading payroll data.')
    employees.set(identityKey(employee.employeeCode), employee)
  }
  const seen = new Set<string>(), rows: string[][] = []
  const value = (values: string[], field: string) => indexes[field] < 0 ? '' : values[indexes[field]]?.trim() || ''
  for (const [offset, values] of sheet.rows.entries()) {
    if (!values.some(text => text.trim())) continue
    const rowNumber = sheet.sourceRowNumbers?.[offset] ?? offset + 2
    const code = value(values, 'code'), name = value(values, 'name')
    if (code && seen.has(identityKey(code))) throw Error(`Row ${rowNumber}: ${code} appears more than once. Keep one row per employee.`)
    if (code) seen.add(identityKey(code))
    const employee = options.operation === 'insert' ? undefined : employees.get(identityKey(code))
    if (options.operation === 'update' && !employee)
      throw Error(`Row ${rowNumber}: enter an existing Employee Code for this client. Update mode will not create employees.`)
    if (!employee && !name) throw Error(`Row ${rowNumber}: enter Emp Name for the new employee.`)
    // Preserve existing multi-word first/last names when the exported full name is unchanged.
    const parts = name.split(/\s+/)
    const sameName = employee && (!name || textKey(name) === textKey(`${employee.firstName} ${employee.lastName}`))
    const first = sameName ? employee.firstName : parts[0] || '', last = sameName ? employee.lastName : parts.slice(1).join(' ')
    const locationName = value(values, 'location')
    const sameLocation = employee && options.locations.some(location => location.clientId === options.clientId && location.id === employee.workLocationId && textKey(location.name) === textKey(locationName))
    const locations = locationName && !sameLocation ? options.locations.filter(location => location.clientId === options.clientId && location.isActive && textKey(location.name) === textKey(locationName)) : []
    if (locationName && !sameLocation && locations.length !== 1) throw Error(`Row ${rowNumber}: Location "${locationName}" must match one active work location for this client.`)
    const monthlyCtc = value(values, 'ctc'), ctc = resolveEmployeeCtc('', monthlyCtc, false)
    if (ctc.issues.length) throw Error(`Row ${rowNumber}, Monthly CTC: ${ctc.issues[0].message}`)
    const currentMonthly = employee ? resolveEmployeeCtc(String(employee.annualCtc ?? 0), '').monthly : ''
    const unchangedCtc = employee && monthlyCtc !== '' && parseSalaryUnits(monthlyCtc, 2, 999999999999999999n) === parseSalaryUnits(currentMonthly, 2, 999999999999999999n)
    // Exporting annual / 12 to two decimals must not silently round-trip a different annual CTC.
    const importedCtc = unchangedCtc ? '' : monthlyCtc
    const { assigned, inputs: allowed } = model.inputsFor(employee)
    const amounts = inputs.map(column => {
      const amount = values[column.index]?.trim() || ''
      if (!amount) return ''
      if (allowed.get(column.id)?.header !== column.header)
        throw Error(`Row ${rowNumber}: ${column.name} is calculated or unavailable in ${code}’s saved template. Leave this cell blank.`)
      const units = parseEmployeeSalaryInputUnits(amount)
      if (units === null)
        throw Error(`Row ${rowNumber}, ${column.name}: enter an amount from 0 to 1,000,000,000 without commas or currency symbols.`)
      if (employee && units === parseEmployeeSalaryInputUnits(String(employeeSavedSalaryInput(employee, model.components.get(column.id)!, '')))) return ''
      return normalizeEmployeeSalaryAmount(amount)
    })
    const componentChange = !employee || amounts.some(amount => amount !== '')
    const salaryChange = componentChange || !!importedCtc
    if (componentChange && !assigned) throw Error(`Row ${rowNumber}: assign a salary template to ${code} before updating salary amounts.`)
    rows.push([employee ? String(employee.id) : '', code, first, last, value(values, 'email'), value(values, 'mobile'),
      locations.length ? String(locations[0].id) : '', importedCtc, salaryChange && assigned ? String(assigned.id) : '', salaryChange ? 'Recurring' : '', ...amounts])
  }
  if (!rows.length) throw Error('The payroll-related data worksheet has no employee rows.')
  const blob = buildXlsxBlob([{ name: 'Employees', rows: [
    ['Employee ID', 'Employee Code', 'First Name', 'Last Name', 'Work Email', 'Mobile', 'Work Location Id', 'Monthly CTC', 'Salary Template Id', 'Salary Apply Mode', ...inputs.map(column => column.header)], ...rows,
  ] }])
  return new File([blob], `employee-payroll-${options.operation}.xlsx`, { type: blob.type })
}
