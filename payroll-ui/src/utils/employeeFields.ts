import type { EmployeeAttributeField, EmployeeAttributeForm } from '../types/employeeAttributes'
import { employeeBulkImportDefinition } from '../config/bulkImportDefinitions'
import type { BulkImportDefinition, BulkImportFieldType } from './smartBulkImport'
import { downloadXlsx } from './xlsx'
import { resolveEmployeeCtc } from './employeeCtc'
import type { Employee, WorkLocation, WorkflowApprover, Structure, Component } from '../types/payroll'
import { getJsonResult } from '../services/apiClient'
import { assignedEmployeeSalaryTemplate } from './employeeSalaryTemplate'
import { employeeSalaryInputFields } from './employeeSalaryImport'

export type EmployeeFieldColumn = { code: string; header: string; infotypeCode: string; formDefinitionId: number; field: EmployeeAttributeField }
export type EmployeeFieldExchange = { forms: EmployeeAttributeForm[]; fields: EmployeeFieldColumn[]; values: Record<number, Record<string, string>> }
export const emptyEmployeeFields: EmployeeFieldExchange = { forms: [], fields: [], values: {} }
export const employeeCoreFields: Record<string, string[]> = {
  '0001': ['Department', 'Designation', 'Grade', 'Employee Type', 'Employee Category', 'Work Location', 'Reporting Manager', 'Work Email', 'Portal Access'],
  '0002': ['First Name', 'Last Name', 'Gender', 'Date Of Birth', 'Mobile', 'PAN', 'Aadhaar', 'UAN Number', 'ESIC Number'],
  '0006': ['Address', 'Correspondence Address', 'Permanent Address'],
  '0008': ['Salary Template', 'Annual CTC'],
  '0009': ['Bank Name', 'Bank Account No', 'IFSC', 'Payment Mode'],
}
export async function getEmployeeFields(clientId: number, includeValues = true) {
  const result = await getJsonResult<EmployeeFieldExchange>(`/api/employees/field-configuration/catalog?clientId=${clientId}&includeValues=${includeValues}`, emptyEmployeeFields)
  if (!result.ok || !result.data) throw new Error(result.error || 'Employee field configuration could not be loaded.')
  return result.data
}
export function employeeImportDefinition(exchange: EmployeeFieldExchange): BulkImportDefinition {
  return { ...employeeBulkImportDefinition, fields: [{ code: 'EmployeeId', header: 'Employee ID', label: 'Employee ID', group: 'Identity', type: 'number', description: 'Leave blank for a new employee.' }, ...employeeBulkImportDefinition.fields.map(field => field.code === 'EmployeeCode' ? { ...field, aliases: field.aliases?.filter(alias => alias !== 'Employee ID') } : field),
    ...[{ code: 'WorkLocationId', header: 'Work Location Id', group: 'Employment', type: 'number' }, { code: 'ReportingManagerUserId', header: 'Reporting Manager User Id', group: 'Employment', type: 'number' }, { code: 'SalaryTemplateId', header: 'Salary Template Id', group: 'Payroll', type: 'text' }, { code: 'SalaryJson', header: 'Salary Json', group: 'Payroll', type: 'text' }, { code: 'City', header: 'City', group: 'Address', type: 'text' }, { code: 'District', header: 'District', group: 'Address', type: 'text' }, { code: 'State', header: 'State', group: 'Address', type: 'text' }].map(field => ({ ...field, label: field.header, type: field.type as BulkImportFieldType })), ...exchange.fields.map(column => {
    const type: BulkImportFieldType = column.field.fieldTypeCode === 'NUMBER' ? 'number' : column.field.fieldTypeCode === 'DATE' ? 'date' : column.field.fieldTypeCode === 'EMAIL' ? 'email' : column.field.fieldTypeCode === 'CHECKBOX' ? 'boolean' : 'text'
    // A stable marker survives label changes; ambiguous labels are never auto-mapped.
    const labelUnique = exchange.fields.filter(other => other.field.label.toLowerCase() === column.field.label.toLowerCase()).length === 1
    return { code: column.code, header: column.header, label: column.field.label, group: `Info Type ${column.infotypeCode}`, type,
      required: column.field.isRequired, requiredForNew: true, aliases: [`[${column.code}]`, ...(labelUnique ? [column.field.label, ...(exchange.fields.filter(other => other.field.stableFieldCode === column.field.stableFieldCode).length === 1 ? [column.field.stableFieldCode] : [])] : [])],
      description: column.field.fieldTypeCode === 'MULTI_SELECT' ? 'Separate option codes with a semicolon.' : column.field.options.filter(option => option.isActive).map(option => option.optionCode).join(', ') }
  })] }
}

export function employeeFieldValue(row: Employee, code: string, locations: WorkLocation[], users: WorkflowApprover[], templates: Structure[]) {
  if (code === 'MonthlyCtc') return resolveEmployeeCtc(String(row.annualCtc ?? ''), '').monthly
  const personal = row.personalDetails, bank = row.paymentDetails
  const values: Record<string, unknown> = {
    EmployeeId: row.id || '', WorkLocationId: row.workLocationId || '', ReportingManagerUserId: row.reportingManagerUserId || '', SalaryTemplateId: row.salaryStructureId, SalaryJson: row.salaryJson, City: personal.city, District: personal.district, State: personal.state,
    EmployeeCode: row.employeeCode, FirstName: row.firstName, LastName: row.lastName, Gender: row.gender,
    DateOfBirth: personal.dateOfBirth, WorkEmail: row.workEmail, Mobile: personal.mobile, DateOfJoining: row.dateOfJoining,
    Department: row.department, Designation: row.designation, Grade: row.grade, EmploymentType: personal.employmentType, EmployeeCategory: personal.skillCategory,
    WorkLocation: locations.find(location => location.id === row.workLocationId)?.name, ReportingManagerEmail: users.find(user => user.id === row.reportingManagerUserId)?.email,
    PortalAccess: row.portalAccess ? 'TRUE' : 'FALSE', Active: row.isActive ? 'TRUE' : 'FALSE',
    SalaryTemplate: templates.find(template => String(template.id) === row.salaryStructureId)?.name, AnnualCtc: row.annualCtc,
    Pan: personal.panNumber, Aadhaar: personal.aadhaarNumber, UanNumber: personal.uanNumber, EsicNumber: personal.esicNumber,
    Address: personal.address, CorrespondenceAddress: personal.correspondenceAddress, PermanentAddress: personal.permanentAddress,
    BankName: bank.bankName, BankAccountNo: bank.bankAccountNo, Ifsc: bank.ifscCode, PaymentMode: bank.paymentMode, ChangeReason: '',
  }
  return String(values[code] ?? '')
}
export function exportCompleteEmployees(rows: Employee[], exchange: EmployeeFieldExchange, locations: WorkLocation[], users: WorkflowApprover[], templates: Structure[], components: Component[] = []) {
  const definition = employeeImportDefinition(exchange)
  const byId = new Map(components.map(component => [String(component.id), component]))
  const templateFields = new Map<string, ReturnType<typeof employeeSalaryInputFields>>()
  const assignments = rows.map(row => {
    const template = assignedEmployeeSalaryTemplate(templates, row.clientId, row.salaryStructureId)
    if (template && !templateFields.has(String(template.id))) templateFields.set(String(template.id), employeeSalaryInputFields(template, components))
    return template
  })
  const salaryFields = new Map<string, ReturnType<typeof employeeSalaryInputFields>[number]>()
  for (const fields of templateFields.values()) for (const field of fields) {
    const prior = salaryFields.get(field.code)
    if (prior && prior.description !== field.description)
      throw new Error(`${field.label.split(' · ')[0]} uses different input units in the assigned templates. Export employees using the same input unit together.`)
    if (!prior) salaryFields.set(field.code, field)
  }
  const editableSalary = components.length > 0 && assignments.some(Boolean)
  // A dated component update cannot also import a calculated Salary Json or a
  // template name. Keep that original data in the ignored References sheet.
  const fields = editableSalary ? definition.fields.filter(field => !['SalaryJson', 'SalaryTemplate'].includes(field.code)) : definition.fields
  const headers = [...fields.map(field => field.header), ...[...salaryFields.values()].map(field => field.header), ...(editableSalary ? ['Salary Effective From'] : [])]
  const values = rows.map((row, index) => {
    const template = assignments[index]
    const inputCodes = new Set(template ? templateFields.get(String(template.id))?.map(field => field.code) : [])
    const salary = editableSalary && inputCodes.size ? employeeExportSalaryInputs(row) : {}
    return [...fields.map(field => editableSalary && field.code === 'SalaryTemplateId'
      ? String(template?.id ?? '') : exchange.values[row.id]?.[field.code] ?? employeeFieldValue(row, field.code, locations, users, templates)),
      ...[...salaryFields.keys()].map(code => {
        if (!inputCodes.has(code)) return ''
        const id = code.slice('SALARY_INPUT:'.length), component = byId.get(id)
        if (Object.hasOwn(salary, id)) return String(salary[id] ?? '')
        const aliases = component ? Object.keys(salary).filter(key => key.toUpperCase() === component.code.toUpperCase()) : []
        if (new Set(aliases.map(key => String(salary[key] ?? ''))).size > 1)
          throw new Error(`${row.employeeCode}: ${component?.name} has conflicting saved input aliases. Review the employee salary inputs before exporting.`)
        return aliases.length ? String(salary[aliases[0]] ?? '') : ''
      }), ...(editableSalary ? [''] : [])]
  })
  downloadXlsx('employee-master.xlsx', [{ name: 'Employees', rows: [
    headers, ...values,
  ] }, { name: 'Instructions', rows: [['Edit the Employees sheet; choose Update existing for corrections or Add new + update existing for new employees too.'], ['For new employees leave Employee ID blank and supply a new Employee Code.'], ['Blank cells keep existing values. Explicit 0 means zero. Keep CUSTOM and SALARY_INPUT markers in column headers.'],
    ...(editableSalary ? [
      ['Salary columns contain only saved monthly amounts or daily rates for each employee’s assigned template. Calculated formulas remain in the salary template.'],
      ['Use HRMS template: fill Salary Effective From (YYYY-MM-DD) for salary changes and retain each row’s Salary Template Id. Review every change before importing.'],
      ['Map any spreadsheet: select the intended saved template and salary effective date. Template ID and the original backup are not individual salary-input mappings.'],
      ['For CTC, edit Annual CTC or Monthly CTC and clear the other cell; preview derives the other amount. If both are supplied they must agree.'],
      ['References is a backup only and is never imported. Do not copy Salary Json or Salary Template names into component updates.'],
    ] : []), ['Documents are uploaded separately from the employee Documents tab.']] },
    ...(editableSalary ? [{ name: 'References', rows: [['Employee ID', 'Employee Code', 'Assigned salary template (reference)', 'Salary Json (backup only)'],
      ...rows.map((row, index) => [String(row.id), row.employeeCode, assignments[index]?.name ?? row.salaryTemplateName ?? row.salaryStructureId ?? '', row.salaryJson ?? ''])] }] : [])])
}

function employeeExportSalaryInputs(row: Employee): Record<string, unknown> {
  if (row.salaryComponents && Object.keys(row.salaryComponents).length) return row.salaryComponents
  try {
    const salary: unknown = JSON.parse(row.salaryJson || '{}')
    if (salary && typeof salary === 'object' && !Array.isArray(salary)) return salary as Record<string, unknown>
  } catch { /* Report the saved source instead of manufacturing component amounts. */ }
  throw new Error(`${row.employeeCode}: saved salary inputs could not be read. Review the employee salary record before exporting.`)
}
