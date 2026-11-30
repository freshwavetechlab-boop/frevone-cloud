import type { Component, Employee, Structure, WorkLocation, WorkflowApprover } from '../types/payroll'
import { employeeFieldValue, employeeImportDefinition, type EmployeeFieldExchange } from './employeeFields'
import { employeeSalaryInputFields } from './employeeSalaryImport'
import { assignedEmployeeSalaryTemplate } from './employeeSalaryTemplate'
import { scopeSalaryTemplates } from './salaryTemplateContext'
import { firstSalaryRuleText } from './salaryTemplateInput'
import { calculateSalaryDetails } from './salary'
import { excelCurrencyRound, translatePayrollExcelFormula } from './payrollFormulaWorkbook'
import { parseImportPreviewSheets, type ImportPreviewSheet } from './importPreview'
import { buildXlsxBlob, type XlsxCell, type XlsxSheet } from './xlsx'
import type { BulkImportFieldDefinition, BulkImportOperation } from './smartBulkImport'

type DownloadOptions = {
  exchange: EmployeeFieldExchange; clientId: number; operation: BulkImportOperation; selectedFieldCodes?: string[]
  template?: Structure; employees: Employee[]; locations: WorkLocation[]; managers: WorkflowApprover[]; templates: Structure[]; components: Component[]
}
const salaryField = (code: string) => code === 'AnnualCtc' || code === 'MonthlyCtc' || code.startsWith('SALARY_INPUT:')
const salaryHeader = (header: string) => /\[SALARY_INPUT:\d+\]$/i.test(header) || /^(annual|monthly)\s*ctc$/i.test(header.trim())
const headerKey = (header: string) => header.replace(/[\s_-]/g, '').toLowerCase()
const calculatedHeader = (header: string) => /\[SALARY_(?:CALC|PREVIEW):[^\]]+\]$/i.test(header.trim())
const columnLetter = (index: number) => { let text = ''; for (let n = index + 1; n; n = Math.floor((n - 1) / 26)) text = String.fromCharCode(65 + (n - 1) % 26) + text; return text }
const sum = (values: string[]) => values.length ? `SUM(${values.join(',')})` : '0'

/** Workbook previews are never recurring employee inputs, even after Excel caches a result. */
export function stripEmployeeCalculatedColumns(sheet: ImportPreviewSheet): ImportPreviewSheet {
  const keep = sheet.headers.map((header, index) => calculatedHeader(header) ? -1 : index).filter(index => index >= 0)
  if (keep.length === sheet.headers.length) return sheet
  const rows = sheet.rows.map((row, index) => ({ values: keep.map(column => row[column] ?? ''), index }))
    .filter(row => row.values.some((value, index) => value.trim() && !['salarytemplateid', 'salaryeffectivefrom'].includes(headerKey(sheet.headers[keep[index]]))))
  return { ...sheet, headers: keep.map(index => sheet.headers[index]), rows: rows.map(row => row.values),
    ...(sheet.sourceRowNumbers ? { sourceRowNumbers: rows.map(row => sheet.sourceRowNumbers![row.index]) } : {}) }
}

function formulaPreview(template: Structure, components: Component[], fields: BulkImportFieldDefinition[], inputFields: BulkImportFieldDefinition[], operation: BulkImportOperation) {
  if (new Set(template.lines.map(line => String(line.componentId))).size !== template.lines.length) throw Error('The saved salary template repeats a component. Review its formula dependencies before downloading.')
  const metadata = calculateSalaryDetails(0, components, template)
  if (metadata.some(row => row.error?.includes('Circular'))) throw Error('Circular salary formula dependency. Correct the saved template before downloading its Excel formulas.')
  const byId = new Map(components.map(component => [String(component.id), component])), editable = new Set(inputFields.map(field => field.code))
  const models = template.lines.filter(line => !editable.has(`SALARY_INPUT:${line.componentId}`)).map(line => {
    const component = byId.get(String(line.componentId)), calculation = metadata.find(row => String(row.component.id) === String(line.componentId))
    return { line, component, calculation, id: String(line.componentId), header: `${component?.name || 'Component ' + line.componentId} · Calculated [SALARY_CALC:${line.componentId}]` }
  })
  const indexes = new Map(fields.map((field, index) => [field.code, index]))
  const calculated = new Map(models.map((model, index) => [model.id, fields.length + index]))
  const selectedInput = new Map(inputFields.map(field => [field.code, field]))
  const warnings = new Map<string, string>()
  const codeToId = new Map(template.lines.map(line => [byId.get(String(line.componentId))?.code.toUpperCase() || '', String(line.componentId)]))
  const visiting = new Set<string>(), visited = new Set<string>()
  const visit = (id: string) => {
    if (visited.has(id)) return
    if (visiting.has(id)) throw Error(`Circular salary formula dependency at ${byId.get(id)?.code || id}. Correct the saved template before downloading.`)
    visiting.add(id)
    const model = models.find(item => item.id === id)
    if (model) for (const token of (model.calculation?.source || '').toUpperCase().match(/\b[A-Z_][A-Z0-9_]*\b/g) || []) {
      const dependency = codeToId.get(token.replace(/_(?:MONTHLY|EARNED)$/, ''))
      if (dependency && calculated.has(dependency)) visit(dependency)
    }
    visiting.delete(id); visited.add(id)
  }
  models.forEach(model => visit(model.id))
  const expression = (model: typeof models[number], row: number) => {
    const ref = (code: string) => indexes.has(code) ? `$${columnLetter(indexes.get(code)!)}${row}` : undefined
    const tokens: Record<string, string> = {}, unavailable = new Map<string, string>()
    for (const line of template.lines) {
      const id = String(line.componentId), component = byId.get(id)
      if (!component?.active) continue
      const calculation = metadata.find(item => String(item.component.id) === id)
      let value: string
      if (calculated.has(id)) value = `$${columnLetter(calculated.get(id)!)}${row}`
      else {
        const input = ref(`SALARY_INPUT:${id}`), configured = calculation?.source || ''
        const literal = /^[+-]?(?:\d[\d,]*(?:\.\d*)?|\.\d+)$/.test(configured) && Number.isFinite(Number(configured.replace(/,/g, ''))) && Number(configured.replace(/,/g, '')) >= 0 ? String(Number(configured.replace(/,/g, ''))) : undefined
        value = input ? `MAX(0,${excelCurrencyRound(`IF(${input}="",${literal ?? 'NA()'},${input})`)})` : 'NA()'
        if (!input) unavailable.set(component.code.toUpperCase(), 'Its editable input column was not selected; no employee amount was invented.')
        if (line.roundingMode?.trim()) { value = 'NA()'; unavailable.set(component.code.toUpperCase(), 'Its input has a rounding override that needs native payroll calculation. Check it in the payroll simulator.') }
        if (calculation?.calculationType === 'Daily Rate' || selectedInput.get(`SALARY_INPUT:${id}`)?.description === 'Daily rate') {
          value = 'NA()'; unavailable.set(component.code.toUpperCase(), 'A daily rate needs payroll days to become a monthly amount. Check it in the payroll simulator.')
        }
      }
      for (const alias of [component.code.toUpperCase(), id]) { tokens[alias] = value; tokens[`${alias}_MONTHLY`] = value }
    }
    const annual = ref('AnnualCtc'), monthly = ref('MonthlyCtc')
    const monthlyValue = monthly ? `IF(${monthly}="",${annual ? `IF(${annual}="",NA(),${annual}/12)` : 'NA()'},${monthly})` : annual ? `IF(${annual}="",NA(),${annual}/12)` : 'NA()'
    tokens.CTC = monthlyValue; tokens.GROSS = monthlyValue; tokens.MONTHLY_CTC = monthlyValue
    tokens.ANNUAL_CTC = annual ? `IF(${annual}="",${monthly ? `IF(${monthly}="",NA(),${monthly}*12)` : 'NA()'},${annual})` : monthly ? `IF(${monthly}="",NA(),${monthly}*12)` : 'NA()'
    const position = metadata.findIndex(item => String(item.component.id) === model.id)
    const prior = metadata.slice(0, Math.max(0, position)).filter(item => ['Earning', 'Reimbursement'].includes(item.component.category) && item.component.componentRole !== 'Information')
    const priorValues = prior.map(item => tokens[item.component.code.toUpperCase()] || 'NA()')
    tokens.EARNINGS_BEFORE_THIS = sum(priorValues); tokens.MONTHLY_EARNINGS_BEFORE_THIS = tokens.EARNINGS_BEFORE_THIS
    tokens.FIXED_EARNINGS = sum(prior.filter(item => item.component.payType === 'Fixed Pay').map(item => tokens[item.component.code.toUpperCase()] || 'NA()')); tokens.FIXED_EARNINGS_BEFORE_THIS = tokens.FIXED_EARNINGS
    const source = model.calculation?.source || firstSalaryRuleText(model.line.formula, model.line.value, model.component?.formula, model.component?.value)
    let result = 'NA()'
    try {
      if (!model.component?.active || !model.calculation) throw Error('The configured component master is missing or inactive. Review the saved template.')
      if (model.line.roundingMode?.trim()) throw Error('This component has a rounding override that needs native payroll calculation. Check it in the payroll simulator.')
      if (model.calculation.calculationType === 'Slab Based') throw Error('This slab needs native payroll context. Check it in the payroll simulator.')
      if (/\b(?:PAYROLL_DAYS|TOTAL_DAYS|WORKING_DAYS|PRESENT_DAYS|PAYABLE_DAYS|LOP_DAYS|GROSS_EARNED|EARNED_EARNINGS_BEFORE_THIS|[A-Z_][A-Z0-9_]*_EARNED|LOCATION_[A-Z0-9_]+)\b/i.test(source))
        throw Error('Attendance, earned wages or location context is unavailable in Employee Master. Check this rule in the payroll simulator.')
      const missing = [...unavailable].find(([code]) => new RegExp(`\\b${code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:_MONTHLY)?\\b`, 'i').test(source))
      if (missing) throw Error(missing[1])
      result = model.calculation.calculationType === 'Residual / Balancing' && !/SUM\s*\(/i.test(source)
        ? `MAX(0,${translatePayrollExcelFormula(model.line.baseComponent || model.component.baseComponent || 'GROSS', tokens)}-${tokens.EARNINGS_BEFORE_THIS})`
        : translatePayrollExcelFormula(source, tokens)
      if (annual && monthly && (/\b(?:CTC|GROSS|MONTHLY_CTC|ANNUAL_CTC)\b/i.test(source) || model.calculation.calculationType === 'Residual / Balancing')) {
        const inconsistent = `IF(AND(${annual}<>"",${monthly}<>""),ABS(ROUND(${annual}/12,2)-${monthly})>0.000001,FALSE)`
        result = `IF(${inconsistent},NA(),${result})`
      }
    } catch (error) { warnings.set(model.id, error instanceof Error ? error.message : 'This rule needs the native payroll simulator; no result was guessed.') }
    const material = fields.filter(field => field.code !== 'SalaryTemplateId' && field.code !== 'SalaryEffectiveFrom').map(field => ref(field.code)!)
    const assignment = ref('SalaryTemplateId')
    const empty = material.length ? `NOT(OR(${material.map(cell => `LEN(${cell}&"")>0`).join(',')}))` : 'TRUE'
    const guard = [empty, ...(assignment ? [`AND((${assignment}&"")<>"",(${assignment}&"")<>"${template.id}")`] : operation === 'update' ? ['TRUE'] : []),
      ...(operation === 'update' && ref('EmployeeId') && assignment ? [`AND(LEN(${ref('EmployeeId')}&"")>0,(${assignment}&"")="")`] : [])]
    const formula = `IF(OR(${guard.join(',')}),"",MAX(0,${excelCurrencyRound(result)}))`
    if (formula.length > 8192) { warnings.set(model.id, 'This formula exceeds Excel’s supported formula length. Check it in the payroll simulator.'); return `IF(OR(${guard.join(',')}),"",NA())` }
    return formula
  }
  return { models, warnings, expression }
}

function selectedTemplate(options: DownloadOptions): Structure | undefined {
  const chosen = options.template
  if (!chosen) return undefined
  const allowed = (template: Structure) => template.active === true && Number.isSafeInteger(template.id) && template.id > 0 && template.lines.length > 0
  const current = scopeSalaryTemplates(options.templates, options.clientId).find(template => template.id === chosen.id)
  if (!allowed(chosen) || !scopeSalaryTemplates([chosen], options.clientId).length || !current || !allowed(current)
    || chosen.clientId !== current.clientId || JSON.stringify(chosen.lines) !== JSON.stringify(current.lines))
    throw Error('The selected salary template is no longer active or does not belong to this client. Refresh and select its saved template again.')
  return current
}

function savedInputs(employee: Employee): Record<string, unknown> {
  if (employee.salaryComponents && Object.keys(employee.salaryComponents).length) return employee.salaryComponents
  try {
    const values: unknown = JSON.parse(employee.salaryJson || '{}')
    if (values && typeof values === 'object' && !Array.isArray(values)) return values as Record<string, unknown>
  } catch { /* Missing and malformed saved inputs must never become defaults. */ }
  throw Error(`${employee.employeeCode}: saved salary inputs could not be read. Review the employee salary record before exporting.`)
}

function savedInput(employee: Employee, component: Component | undefined, values: Record<string, unknown>, id: string) {
  if (Object.hasOwn(values, id)) return String(values[id] ?? '')
  const aliases = component ? Object.keys(values).filter(key => key.toUpperCase() === component.code.toUpperCase()) : []
  if (new Set(aliases.map(key => String(values[key] ?? ''))).size > 1)
    throw Error(`${employee.employeeCode}: ${component?.name} has conflicting saved input aliases. Review its salary record before exporting.`)
  return aliases.length ? String(values[aliases[0]] ?? '') : ''
}

export function buildEmployeeTemplateDownload(options: DownloadOptions): { sheets: XlsxSheet[]; fieldCount: number } {
  if (!Number.isSafeInteger(options.clientId) || options.clientId <= 0) throw Error('Select a client before downloading the employee template.')
  const operation = options.operation === 'update' || options.operation === 'upsert' ? options.operation : 'insert'
  const template = selectedTemplate(options), base = employeeImportDefinition(options.exchange)
  const inputs = template ? employeeSalaryInputFields(template, options.components) : []
  const available = template ? [...base.fields.filter(field => !['SalaryJson', 'SalaryTemplate'].includes(field.code)), ...inputs] : base.fields
  const requested = options.selectedFieldCodes ? new Set(options.selectedFieldCodes) : undefined
  let fields = available.filter(field => !requested || requested.has(field.code) || field.required && !(field.requiredForNew && operation === 'update'))
  const dated = !!template && (operation !== 'update' || fields.some(field => salaryField(field.code)))
  if (template) fields = fields.filter(field => field.code !== 'SalaryTemplateId' && field.code !== 'SalaryEffectiveFrom')
  if (dated) {
    const id = base.fields.find(field => field.code === 'SalaryTemplateId')!
    const date: BulkImportFieldDefinition = { code: 'SalaryEffectiveFrom', header: 'Salary Effective From', label: 'Salary Effective From', group: 'Payroll', type: 'date' }
    fields = [...fields, id, date]
  }
  fields = fields.filter((field, index) => fields.findIndex(other => other.code === field.code) === index)
  const employees = operation === 'update' ? options.employees.filter(employee => employee.clientId === options.clientId) : []
  const components = new Map(options.components.map(component => [String(component.id), component]))
  const rows = employees.map(employee => {
    const assigned = template ? assignedEmployeeSalaryTemplate(options.templates, employee.clientId, employee.salaryStructureId) : undefined
    const ownInputs = new Map(assigned ? employeeSalaryInputFields(assigned, options.components).map(field => [field.code, field.description]) : [])
    const values = dated && fields.some(field => field.code.startsWith('SALARY_INPUT:') && ownInputs.has(field.code)) ? savedInputs(employee) : {}
    return fields.map(field => {
      if (dated && field.code === 'SalaryTemplateId') return employee.salaryStructureId ?? ''
      if (field.code === 'SalaryEffectiveFrom') return ''
      if (field.code.startsWith('SALARY_INPUT:')) {
        if (!ownInputs.has(field.code) || ownInputs.get(field.code) !== field.description) return ''
        const id = field.code.slice('SALARY_INPUT:'.length)
        return savedInput(employee, components.get(id), values, id)
      }
      return options.exchange.values[employee.id]?.[field.code] ?? employeeFieldValue(employee, field.code, options.locations, options.managers, options.templates)
    })
  })
  const preview = template ? formulaPreview(template, options.components, fields, inputs, operation) : undefined
  const previewFormulas = preview?.models.map(model => preview.expression(model, 2)) || []
  const headers = [...fields.map(field => field.header), ...(preview?.models.map(model => model.header) || [])]
  if (headers.length > 16384) throw Error('The employee template has too many columns for Excel. Select fewer editable fields.')
  const preparedRows: XlsxCell[][] = (rows.length ? rows : preview?.models.length ? [fields.map(() => '')] : []).map((row, index) => [
    ...row, ...(preview?.models.map(model => ({ value: '', type: 'text' as const, style: 'currency' as const, formula: preview.expression(model, index + 2) })) || [])
  ])
  const instructions: XlsxSheet['rows'] = [
    ['Mode', operation],
    ['Rule', operation === 'update' ? 'Use an existing Employee Code for this client. Employee ID is optional. Blank cells keep current values.' : operation === 'insert' ? 'Only new Employee Codes are accepted.' : 'Existing Employee Codes update; new codes insert.'],
    ['Selected fields', fields.map(field => field.header).join(', ')], ['Client Id', String(options.clientId)],
    ...(template ? [['Salary Template Id', String(template.id)], ['Salary Template', template.name]] : []),
    ...(dated ? [
      ['Salary inputs', 'Only saved employee monthly amounts or daily rates are editable. Blank keeps saved values; explicit 0 means zero. Calculated columns are monthly previews, never imported employee amounts.'],
      ['Effective date', 'Review Salary Effective From (YYYY-MM-DD). Retain each existing employee’s Salary Template Id; the selected template is not a bulk reassignment.'],
      ['CTC', 'Edit Annual CTC or Monthly CTC and clear the other value. Preview derives the other frequency; supplied amounts must agree.'],
      ['Excel formulas', 'Fill an employee or salary input in the blank table row. Calculated columns recalculate and extend with the Excel table. Missing inputs or unavailable attendance/location context show #N/A; check those rules in the payroll simulator.'],
      ['References', 'Template formulas and original employee salary JSON are reference-only and are not imported.']
    ] : [])
  ]
  const sheets: XlsxSheet[] = [{ name: 'Employees', freezeRows: 1, freezeColumns: 2, headerRowHeight: 72, styleHeaderRow: true,
    columnWidths: headers.map(header => /\[SALARY_(?:INPUT|CALC|PREVIEW):/i.test(header) ? 36 : Math.min(40, Math.max(20, header.length + 3))), rows: [headers, ...preparedRows],
    ...(preview?.models.length ? { table: { name: 'EmployeeSalaryInputs', columns: headers.map((name, index) => ({ name, ...(index >= fields.length ? { formula: previewFormulas[index - fields.length] } : {}) })) } } : {})
  }, { name: 'Instructions', rows: instructions }]
  if (template) {
    const editable = new Set(inputs.map(field => field.code))
    sheets.push({ name: 'References', rows: [
      ['Component ID', 'Component code', 'Component name', 'Template rule (reference only)', 'Employee input', 'Calculated preview note'],
      ...template.lines.map(line => {
        const component = components.get(String(line.componentId))
        return [String(line.componentId), component?.code ?? '', component?.name ?? '', firstSalaryRuleText(line.formula, line.value, component?.formula, component?.value),
          editable.has(`SALARY_INPUT:${line.componentId}`) ? inputs.find(field => field.code === `SALARY_INPUT:${line.componentId}`)?.description ?? '' : 'Calculated / reference only',
          preview?.warnings.get(String(line.componentId)) || '']
      }), [], ['Employee ID', 'Employee Code', 'Saved Salary Template Id', 'Saved salary JSON (backup only)'],
      ...employees.map(employee => [String(employee.id), employee.employeeCode, employee.salaryStructureId ?? '', employee.salaryJson ?? ''])
    ] })
  }
  return { sheets, fieldCount: headers.length }
}

/** Apply the explicitly reviewed HRMS-template context without changing row data. */
export async function prepareEmployeeTemplateUpload(file: File, context?: { templateId: string; effectiveFrom: string }, operation: BulkImportOperation = 'update'): Promise<File> {
  const effectiveFrom = context?.effectiveFrom.trim() || ''
  const date = /^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom) ? new Date(effectiveFrom + 'T00:00:00Z') : undefined
  if (context && (!/^[1-9]\d*$/.test(context.templateId) || effectiveFrom && (!date || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== effectiveFrom || date.getUTCFullYear() < 1900)))
    throw Error('Select the saved salary template and a valid salary effective date before reviewing the HRMS template.')
  const sheets = await parseImportPreviewSheets(file), canonical = sheets.filter(sheet => sheet.name.trim().toLowerCase() === 'employees')
  if (!canonical.length && file.name.toLowerCase().endsWith('.csv') && sheets.length === 1) canonical.push(sheets[0])
  if (canonical.length !== 1) {
    if (!context) return file
    throw Error('Upload one canonical Employees worksheet, or use Map any spreadsheet for a different layout.')
  }
  const sheet = canonical[0], cleaned = stripEmployeeCalculatedColumns(sheet), headers = [...cleaned.headers], rows = cleaned.rows.map(row => [...row])
  const index = (name: string) => headers.findIndex(header => headerKey(header) === headerKey(name))
  for (const name of ['Salary Template Id', 'Salary Effective From']) if (headers.filter(header => headerKey(header) === headerKey(name)).length > 1)
    throw Error(`The Employees worksheet has duplicate ${name} columns. Review its headers before importing.`)
  const idColumn = index('Salary Template Id'), dateColumn = index('Salary Effective From')
  let changed = cleaned !== sheet
  for (const [offset, row] of rows.entries()) {
    const rowNumber = cleaned.sourceRowNumbers?.[offset] ?? offset + 2
    const material = row.some((value, column) => value.trim() && column !== idColumn && column !== dateColumn)
    if (!material) continue
    const salary = headers.some((header, column) => salaryHeader(header) && (row[column] ?? '').trim())
    if (!context) continue
    if (!salary && operation === 'update') continue
    const explicit = idColumn < 0 ? '' : (row[idColumn] ?? '').trim()
    if (explicit && explicit !== context.templateId)
      throw Error(`Employees row ${rowNumber}: Salary Template Id ${explicit} differs from the selected template ${context.templateId}. Review that row’s saved assignment; it was not overwritten.`)
    if (!(dateColumn < 0 ? '' : row[dateColumn] ?? '').trim() && !effectiveFrom)
      throw Error(`Employees row ${rowNumber}: enter Salary Effective From for these salary inputs, or select a valid salary effective date above. No date was invented.`)
    if (index('Salary Template Id') < 0) headers.push('Salary Template Id')
    if (index('Salary Effective From') < 0) headers.push('Salary Effective From')
    const targetId = index('Salary Template Id'), targetDate = index('Salary Effective From')
    if (!(row[targetId] ?? '').trim()) { row[targetId] = context.templateId; changed = true }
    if (!(row[targetDate] ?? '').trim()) { row[targetDate] = effectiveFrom; changed = true }
  }
  if (!changed) return file
  const output = sheets.map(source => ({ name: source === sheet ? 'Employees' : source.name, rows: source === sheet ? [headers, ...rows] : [source.headers, ...source.rows] }))
  const name = file.name.toLowerCase().endsWith('.xlsx') ? file.name : file.name.replace(/\.[^.]+$/, '') + '.xlsx'
  return new File([buildXlsxBlob(output)], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}
