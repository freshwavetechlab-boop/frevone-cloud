import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
let workbook
const load = (path, imports) => {
  const exports = {}
  new Function('exports', 'require', ts.transpileModule(read(path), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(exports, name => {
    assert.ok(name in imports, name)
    return imports[name]
  })
  return exports
}
const xlsx = { downloadXlsx: (_, sheets) => { workbook = sheets }, buildXlsxBlob: sheets => { workbook = sheets; return new Blob(['xlsx']) } }
const definitions = load('../src/config/bulkImportDefinitions.ts', {})
const ctc = load('../src/utils/employeeCtc.ts', {})
const salaryContext = load('../src/utils/salaryTemplateContext.ts', {})
const salaryTemplate = load('../src/utils/employeeSalaryTemplate.ts', { './salaryTemplateContext': salaryContext })
const salaryInput = load('../src/utils/salaryTemplateInput.ts', {})
const salaryImport = load('../src/utils/employeeSalaryImport.ts', { './salaryTemplateInput': salaryInput, './employeeCtc': ctc })
const fields = load('../src/utils/employeeFields.ts', { '../config/bulkImportDefinitions': definitions, './xlsx': xlsx, '../services/apiClient': {}, './employeeCtc': ctc, './employeeSalaryTemplate': salaryTemplate, './employeeSalaryImport': salaryImport })
const mapping = load('../src/utils/smartBulkImport.ts', { './xlsx': xlsx, './employeeCtc': ctc })
const codePreview = load('../src/utils/employeePreviewCodes.ts', { './smartBulkImport': mapping })
const column = (code = 'CASTE', label = 'Caste', form = 'PERSONAL') => ({ code: `CUSTOM:0002:${form}:${code}`, header: `${label} [CUSTOM:0002:${form}:${code}]`, infotypeCode: '0002', formDefinitionId: 1, field: { stableFieldCode: code, label, fieldTypeCode: 'TEXT', isRequired: true, options: [] } })

test('renamed custom column still maps by its stable marker and Employee ID is distinct from Employee Code', () => {
  const definition = fields.employeeImportDefinition({ fields: [column('CASTE', 'Community')], values: {}, forms: [] })
  const sheet = { headers: ['Employee ID', 'Employee Code', 'Old caste label [CUSTOM:0002:PERSONAL:CASTE]'], rows: [['15', 'E015', 'General']] }
  const result = mapping.autoMapBulkImportColumns(sheet, definition)
  assert.equal(result.EmployeeId, 0)
  assert.equal(result.EmployeeCode, 1)
  assert.equal(result['CUSTOM:0002:PERSONAL:CASTE'], 2)
  mapping.prepareMappedBulkImport(new File(['source'], 'source.xlsx'), sheet, definition, result, { operation: 'upsert' })
  const rows = workbook[0].rows
  assert.equal(rows[1][rows[0].indexOf('Employee ID')], '15')
  assert.equal(rows[1][rows[0].indexOf('Employee Code')], 'E015')
  assert.equal(rows[1][rows[0].findIndex(header => header.includes('[CUSTOM:'))], 'General')
  assert.ok(!rows[0].includes('Active'), 'unmapped defaults must not overwrite an existing employee')
})

test('ambiguous custom labels require explicit mapping', () => {
  const definition = fields.employeeImportDefinition({ fields: [column('CASTE', 'Caste', 'A'), column('CASTE', 'Caste', 'B')], values: {}, forms: [] })
  const result = mapping.autoMapBulkImportColumns({ headers: ['Caste'], rows: [['value']] }, definition)
  assert.deepEqual(result, {})
})

test('monthly and annual CTC mapping fills the missing amount per row and leaves a bare CTC unassigned', () => {
  const definition = definitions.employeeBulkImportDefinition
  const file = new File(['source'], 'monthly.xlsx')
  const headers = ['Employee Code', 'CTC', 'CTC per month', 'Annual CTC']
  const rows = [
    ['E1', 'unused', '833333333333333.33', ''], ['E2', '', '', '1.02'],
    ['E3', '', '', ''], ['E4', '', '0', ''], ['E5', '', '25', '101'],
  ]
  const sheet = { name: 'Source', headers, rows }
  const original = structuredClone(sheet)
  const mappings = mapping.autoMapBulkImportColumns(sheet, definition)
  assert.deepEqual(mappings, { EmployeeCode: 0, AnnualCtc: 3, MonthlyCtc: 2 })
  const context = { templateId: '81' }
  const result = mapping.prepareMappedBulkImport(file, sheet, definition, mappings, { operation: 'update', employeeSalaryContext: context })
  assert.deepEqual(result.outputHeaders, ['Employee Code', 'Annual CTC', 'Monthly CTC', 'Salary Apply Mode'])
  assert.deepEqual(workbook[0].rows.slice(1), [
    ['E1', '9999999999999999.96', '833333333333333.33', 'Recurring'],
    ['E2', '1.02', '0.09', 'Recurring'], ['E3', '', '', ''],
    ['E4', '0', '0', 'Recurring'], ['E5', '101', '25', 'Recurring'],
  ])
  const monthlyOnly = { EmployeeCode: 0, MonthlyCtc: 2 }
  const monthlyResult = mapping.prepareMappedBulkImport(file, sheet, definition, monthlyOnly, { operation: 'update' })
  assert.equal(monthlyResult.columns.find(column => column.targetCode === 'AnnualCtc').sourceHeader, 'Monthly CTC × 12')
  assert.deepEqual(workbook[0].rows[1], ['E1', '9999999999999999.96', '833333333333333.33', 'Recurring'])
  assert.deepEqual(sheet, original)
})

test('CTC validation retains conflicting inputs and invalid source cells, including outside dated updates', () => {
  const rule = load('../src/utils/salaryTemplateInput.ts', {})
  const { employeeSalaryImportIssues } = load('../src/utils/employeeSalaryImport.ts', { './salaryTemplateInput': rule, './employeeCtc': ctc })
  assert.deepEqual(ctc.resolveEmployeeCtc('1.02', '0.09'), { annual: '1.02', monthly: '0.09', issues: [] })
  assert.equal(ctc.resolveEmployeeCtc('1,00,000.00', '').monthly, '8333.33')
  assert.deepEqual(ctc.resolveEmployeeCtc('  ', ' '), { annual: '', monthly: '', issues: [] })
  assert.deepEqual(ctc.resolveEmployeeCtc('', '-0.00'), { annual: '0', monthly: '-0.00', issues: [] })
  const row = { 'Monthly CTC': '24', 'Annual CTC': '101' }
  assert.deepEqual(employeeSalaryImportIssues(Object.keys(row), row, 6), [
    { column: 'Monthly CTC', rowNumber: 6, message: 'Annual CTC divided by 12 gives Monthly CTC 8.42. Check both amounts.' },
  ])
  assert.equal(ctc.resolveEmployeeCtc('', '833333333333333.34').issues[0].column, 'Monthly CTC')
  for (const invalid of ['-1', '0.001', 'Rs 1', '1e5']) {
    const result = ctc.resolveEmployeeCtc('', invalid)
    assert.equal(result.monthly, invalid)
    assert.equal(result.annual, '')
    assert.equal(result.issues[0].column, 'Monthly CTC')
  }
})

test('bulk salary targets use the saved template input method and stable component identities', () => {
  const rule = load('../src/utils/salaryTemplateInput.ts', {})
  const { employeeSalaryInputFields } = load('../src/utils/employeeSalaryImport.ts', { './salaryTemplateInput': rule, './employeeCtc': ctc })
  const component = (id, code, calculationType, active = true) => ({ id, code, name: code, calculationType, active })
  const components = [component(1, 'BASIC', 'Formula'), component(2, 'HRA', 'Formula'), component(3, 'PF', 'Formula'),
    component(4, 'RATE', 'Daily Rate'), component(5, 'OTHER', 'Manual Entry', false), component(6, 'BALANCE', 'Balancing Amount'),
    component(7, 'WHOLE', 'Percentage of CTC'), component(8, 'UNRELATED', 'Fixed Amount'),
    component(9, 'gross_earned', 'Manual Entry'), component(10, 'NET_PAY', 'Fixed Amount'), component(11, 'EMPLOYER_COST', 'Formula')]
  components[0].formula = 'CTC * 0.5'
  const template = { active: true, id: 81, name: 'Rates', lines: [
    { componentId: '1', value: '0' }, { componentId: '2', formula: 'BASIC * 0.4' }, { componentId: '3', formula: 'ROUND(BASIC * 12%, 0)' },
    { componentId: '4', value: '100' }, { componentId: '5', value: '0' }, { componentId: '6', value: '0' }, { componentId: '7', value: '30' },
    { componentId: '9', value: '0' }, { componentId: '10', value: '0' }, { componentId: '11', value: '0' },
  ] }
  const salaryFields = employeeSalaryInputFields(template, components)
  assert.deepEqual(salaryFields.map(f => f.code), ['SALARY_INPUT:1', 'SALARY_INPUT:4'])
  assert.equal(salaryFields[0].label, 'BASIC')
  assert.equal(salaryFields[1].label, 'RATE')
  assert.equal(salaryFields[0].description, 'Monthly amount')
  assert.equal(salaryFields[1].description, 'Daily rate')
  assert.deepEqual(employeeSalaryInputFields({ ...template, active: false }, components), [])
  const definition = { ...definitions.employeeBulkImportDefinition, fields: [...definitions.employeeBulkImportDefinition.fields, ...salaryFields] }
  const sheet = { headers: ['Employee Code', 'BASIC', 'BASIC', 'Old label [SALARY_INPUT:4]'], rows: [
    ['E01', '1500', '500', '0'], ['E02', '1800', '600', ''], ['E03', '2000', '800', '700.25'],
  ] }
  const mapped = mapping.autoMapBulkImportColumns(sheet, definition)
  assert.deepEqual(mapped, { EmployeeCode: 0, 'SALARY_INPUT:4': 3 })
  const file = new File([''], 'reference.csv'), employeeSalaryContext = { templateId: '81' }
  assert.throws(() => mapping.prepareMappedBulkImport(file, sheet, definition, mapped), /salary template/)
  assert.throws(() => mapping.prepareMappedBulkImport(file, sheet, definition, { ...mapped, SalaryJson: 1 }, { employeeSalaryContext }), /Salary Json/)
  mapping.prepareMappedBulkImport(file, sheet, definition, mapped, { operation: 'update', employeeSalaryContext })
  assert.deepEqual(workbook[0].rows, [
    ['Employee Code', 'RATE · Daily rate [SALARY_INPUT:4]', 'Salary Template Id', 'Salary Apply Mode'],
    ['E01', '0', '81', 'Recurring'], ['E02', '', '', ''], ['E03', '700.25', '81', 'Recurring'],
  ])
  const ctcSheet = { headers: ['Employee Code', 'Annual CTC'], rows: [['E01', '250000'], ['E02', ''], ['E03', '0']] }
  const ctcMapping = mapping.autoMapBulkImportColumns(ctcSheet, definition)
  mapping.prepareMappedBulkImport(file, ctcSheet, definition, ctcMapping, { operation: 'update', employeeSalaryContext })
  assert.deepEqual(workbook[0].rows, [
    ['Employee Code', 'Annual CTC', 'Monthly CTC', 'Salary Apply Mode'],
    ['E01', '250000', '20833.33', 'Recurring'], ['E02', '', '', ''], ['E03', '0', '0', 'Recurring'],
  ])
  mapping.prepareMappedBulkImport(file, ctcSheet, definition, ctcMapping, { operation: 'update' })
  assert.deepEqual(workbook[0].rows, [
    ['Employee Code', 'Annual CTC', 'Monthly CTC', 'Salary Apply Mode'], ['E01', '250000', '20833.33', 'Recurring'], ['E02', '', '', ''], ['E03', '0', '0', 'Recurring'],
  ])
  for (const operation of ['insert', 'upsert']) {
    mapping.prepareMappedBulkImport(file, ctcSheet, definition, ctcMapping, { operation, employeeSalaryContext })
    assert.deepEqual(workbook[0].rows[2].slice(-2), ['81', 'Recurring'])
    mapping.prepareMappedBulkImport(file, ctcSheet, definition, { EmployeeCode: 0 }, { operation, employeeSalaryContext })
    assert.deepEqual(workbook[0].rows[1].slice(-2), ['81', 'Recurring'])
  }
  mapping.prepareMappedBulkImport(file, ctcSheet, definition, ctcMapping, { operation: 'upsert', employeeSalaryContext,
    employeeCodeGeneration: { enabled: false, prefix: '', digits: 1, existingCodes: ['E02'] } })
  assert.deepEqual(workbook[0].rows[2].slice(-2), ['', ''])
})

test('complete employee export retains core/custom values and raw salary when no editable input catalogue exists', () => {
  const employee = { id: 15, employeeCode: 'E015', firstName: 'Existing', lastName: '', salaryStructureId: '7', salaryJson: '{"basic":12000}', annualCtc: 300000, isActive: true, portalAccess: false, personalDetails: { city: 'Delhi', mobile: '9000000000' }, paymentDetails: { bankAccountNo: '001234567' } }
  const extra = column()
  fields.exportCompleteEmployees([employee], { forms: [], fields: [extra], values: { 15: { [extra.code]: 'General' } } }, [], [], [{ id: '7', name: 'Standard' }])
  const [headers, row] = workbook[0].rows
  const cell = header => row[headers.indexOf(header)]
  assert.equal(workbook[0].name, 'Employees')
  assert.equal(headers.filter(header => header === 'Employee ID').length, 1)
  assert.equal(cell('Employee ID'), '15'); assert.equal(cell('Employee Code'), 'E015')
  assert.equal(cell(extra.header), 'General'); assert.equal(cell('City'), 'Delhi')
  assert.equal(cell('Salary Json'), employee.salaryJson); assert.equal(cell('Bank Account No'), '001234567')
  assert.equal(cell('Monthly CTC'), '25000')
  assert.equal(cell('Portal Access'), 'FALSE')
  const definition = fields.employeeImportDefinition({ fields: [extra], forms: [], values: {} })
  const result = mapping.autoMapBulkImportColumns({ headers, rows: [row] }, definition)
  assert.equal(Object.keys(result).length, headers.length)
})

const exportEmployee = (id, assignment, inputs) => ({ id, clientId: 42, employeeCode: `SYN-${id}`, firstName: 'Example', lastName: '',
  salaryStructureId: assignment, salaryJson: JSON.stringify(inputs), salaryComponents: inputs, annualCtc: 300000,
  isActive: true, portalAccess: false, personalDetails: {}, paymentDetails: {} })
const exportComponents = () => [
  { id: 1, code: 'BASIC', name: 'Basic', calculationType: 'Formula', formula: 'CTC * 50%', active: true },
  { id: 2, code: 'HRA', name: 'HRA', calculationType: 'Formula', active: true },
  { id: 3, code: 'PHONE', name: 'Phone', calculationType: 'Fixed Amount', active: true },
  { id: 4, code: 'RATE', name: 'Site rate', calculationType: 'Daily Rate', active: true },
  { id: 5, code: 'PF', name: 'PF', calculationType: 'Formula', active: true },
]
const exportTemplates = () => [
  { id: 81, clientId: '42', name: 'Main', active: true, lines: [{ componentId: '1', value: '0' }, { componentId: '2', value: '0' },
    { componentId: '3', value: '50' }, { componentId: '4', value: '100' }, { componentId: '5', formula: 'BASIC * 12%' }] },
  { id: 82, clientId: '42', name: 'Derived', active: true, lines: [{ componentId: '1', value: '0' }, { componentId: '2', formula: 'BASIC * 20%' }] },
  { id: 83, clientId: '99', name: 'Other client', active: true, lines: [{ componentId: '1', value: '0' }] },
]

test('complete export uses current assigned editable template inputs, keeps units and never substitutes defaults or derived outputs', () => {
  const employees = [exportEmployee(1, '81', { BASIC: 12000, '1': 13000, '2': 5000, '3': 0, '4': 123.4567, '5': 1560 }),
    exportEmployee(2, '82', { '1': 21000, '2': 4200 }), exportEmployee(3, '83', { '1': 99000 }), exportEmployee(4, '', {})]
  const before = structuredClone(employees)
  fields.exportCompleteEmployees(employees, fields.emptyEmployeeFields, [], [], exportTemplates(), exportComponents())
  const [headers, ...rows] = workbook[0].rows
  const cell = (row, code) => row[headers.findIndex(header => header.endsWith(`[${code}]`))]
  assert.equal(headers.filter(header => header.endsWith('[SALARY_INPUT:1]')).length, 1)
  assert.match(headers.find(header => header.endsWith('[SALARY_INPUT:1]')), /Monthly amount/)
  assert.match(headers.find(header => header.endsWith('[SALARY_INPUT:4]')), /Daily rate/)
  assert.deepEqual(rows.map(row => cell(row, 'SALARY_INPUT:1')), ['13000', '21000', '', ''])
  assert.deepEqual(rows.map(row => cell(row, 'SALARY_INPUT:2')), ['5000', '', '', ''])
  assert.deepEqual(rows.map(row => cell(row, 'SALARY_INPUT:3')), ['0', '', '', ''])
  assert.equal(cell(rows[0], 'SALARY_INPUT:4'), '123.4567')
  assert.ok(!headers.some(header => header.includes('SALARY_INPUT:5')))
  assert.ok(!headers.includes('Salary Json')); assert.ok(!headers.includes('Salary Template'))
  assert.deepEqual(rows.map(row => row[headers.indexOf('Salary Template Id')]), ['81', '82', '', ''])
  assert.ok(!headers.includes('Salary Effective From'))
  assert.equal(workbook.find(sheet => sheet.name === 'References').rows[1][3], employees[0].salaryJson)
  assert.deepEqual(employees, before)
})

test('export rejects ambiguous units or aliases instead of combining values or inventing a salary basis', () => {
  const templates = exportTemplates(), components = exportComponents()
  templates[1].lines = [{ componentId: '4', calculationType: 'Fixed Amount', value: '0' }]
  assert.throws(() => fields.exportCompleteEmployees([exportEmployee(1, '81', {}), exportEmployee(2, '82', {})],
    fields.emptyEmployeeFields, [], [], templates, components), /different input units/)
  assert.throws(() => fields.exportCompleteEmployees([exportEmployee(1, '81', { BASIC: 12000, basic: 13000 })],
    fields.emptyEmployeeFields, [], [], exportTemplates(), components), /conflicting saved input aliases/)
  const missing = exportEmployee(1, '81', {})
  fields.exportCompleteEmployees([missing], fields.emptyEmployeeFields, [], [], exportTemplates(), components)
  assert.equal(workbook[0].rows[1][workbook[0].rows[0].findIndex(header => header.endsWith('[SALARY_INPUT:3]'))], '', 'saved blank must not become template default 50')
})

test('formula-only assigned template exports CTC context without turning its calculated JSON into employee inputs', () => {
  const template = { id: 81, clientId: '42', name: 'Formula Main', active: true, lines: [{ componentId: '1', formula: 'MONTHLY_CTC * 50%' }] }
  fields.exportCompleteEmployees([exportEmployee(1, '81', { '1': 12500 })], fields.emptyEmployeeFields, [], [], [template], exportComponents())
  const headers = workbook[0].rows[0]
  assert.equal(headers.includes('Salary Json'), false)
  assert.equal(headers.some(header => header.includes('[SALARY_INPUT:')), false)
  assert.equal(headers.includes('Salary Effective From'), false)
  assert.equal(workbook.find(sheet => sheet.name === 'References').rows[1][3], '{"1":12500}')
})

test('edited salary cells are validated using dated input and decimal storage rules', () => {
  const rule = load('../src/utils/salaryTemplateInput.ts', {})
  const { employeeSalaryImportIssues } = load('../src/utils/employeeSalaryImport.ts', { './salaryTemplateInput': rule, './employeeCtc': ctc })
  const salary = 'Basic [SALARY_INPUT:1]'
  const row = { [salary]: '0', 'Annual CTC': '9999999999999999.99', 'Salary Template Id': '81', 'Salary Effective From': '2028-02-29' }
  const errors = patch => employeeSalaryImportIssues(Object.keys(row), { ...row, ...patch }, 5).map(issue => issue.column)
  assert.deepEqual(errors({}), [])
  for (const value of ['-1', '1e5', '2,000', '1000000000.0001']) assert.deepEqual(errors({ [salary]: value }), [salary])
  assert.deepEqual(errors({ [salary]: '0.00001' }), [])
  assert.deepEqual(errors({ [salary]: '1000000000.00000' }), [])
  const rate = 'Rate · Daily rate [SALARY_INPUT:4]'
  const rateErrors = value => employeeSalaryImportIssues([rate, ...Object.keys(row)], { ...row, [rate]: value }, 5).map(issue => issue.column)
  assert.deepEqual(rateErrors('-1'), [rate])
  assert.deepEqual(rateErrors('0.00001'), [])
  for (const value of ['', '0', '-0', '+0.0000', '0.0001', '1000000000']) assert.deepEqual(rateErrors(value), [])
  assert.deepEqual(employeeSalaryImportIssues(Object.keys(row), { ...row, [salary]: '', 'Annual CTC': '' }, 5, true), [])
  assert.deepEqual(errors({ 'Annual CTC': '10000000000000000.00' }), ['Annual CTC'])
  assert.deepEqual(errors({ 'Annual CTC': '-1.00' }), ['Annual CTC'])
  assert.deepEqual(errors({ 'Annual CTC': '+0.0100' }), [])
  assert.deepEqual(errors({ 'Annual CTC': '1.001' }), ['Annual CTC'])
  assert.deepEqual(errors({ 'Salary Effective From': '2026-02-29' }), ['Salary Effective From'])
  assert.deepEqual(errors({ 'Salary Effective From': '0999-12-31' }), ['Salary Effective From'])
  assert.deepEqual(errors({ 'Salary Effective From': '1000-01-01' }), [])
  assert.deepEqual(errors({ [salary]: '', 'Annual CTC': '', 'Salary Template Id': '', 'Salary Effective From': '' }), [])
  assert.deepEqual(errors({ 'Salary Json': '{}' }), ['Salary Json'])
  assert.deepEqual(employeeSalaryImportIssues(['Annual CTC'], { 'Annual CTC': '2345' }, 5), [])
})

test('recurring employee salary inputs round decimal tails once and reject invalid original amounts', () => {
  const pairs = [
    ['12345.678900000017', '12345.6789'], ['9543.210000000011', '9543.21'],
    ['8765.432100000011', '8765.4321'], ['624.1234567', '624.1235'],
    ['0.00005', '0.0001'], ['999999999.99999', '1000000000'],
    ['100.2300', '100.2300'], ['0', '0'], ['', ''],
  ]
  for (const [input, expected] of pairs) {
    assert.equal(ctc.normalizeEmployeeSalaryAmount(input), expected)
    assert.equal(ctc.normalizeEmployeeSalaryAmount(expected), expected)
  }
  for (const invalid of ['-0.000000000000001', '1000000000.000000000001', '-1', '1e5', '2,000', 'bad']) {
    assert.equal(ctc.parseSalaryUnits(invalid, 4, 10000000000000n, false, true), null)
    assert.equal(ctc.normalizeEmployeeSalaryAmount(invalid), invalid)
  }
  const definition = { ...definitions.employeeBulkImportDefinition, fields: [
    definitions.employeeBulkImportDefinition.fields.find(field => field.code === 'EmployeeCode'),
    { code: 'SALARY_INPUT:81', header: 'Allowance [SALARY_INPUT:81]', label: 'Allowance', type: 'number' },
  ] }
  const source = { name: 'Source', headers: ['Employee Code', 'Allowance'], rows: pairs.map(([input], index) => [`SYN-${index}`, input]) }
  const before = structuredClone(source)
  mapping.prepareMappedBulkImport(new File(['source'], 'source.xlsx'), source, definition,
    { EmployeeCode: 0, 'SALARY_INPUT:81': 1 }, { operation: 'update', employeeSalaryContext: { templateId: '81', effectiveFrom: '2026-10-01' } })
  assert.deepEqual(workbook[0].rows.slice(1).map(row => row[1]), pairs.map(([, expected]) => expected))
  assert.deepEqual(source, before)
})


test('preview fills only uniquely matched blanks in update and generates only explicitly reviewed new rows in upsert', () => {
  const sheet = { headers: ['Employee Code', 'Name'], rows: [['GADNHI1003', 'Supplied'], ['', 'Known'], ['', 'New'], ['', 'Conflict'], ['', 'Duplicate'], ['', 'No evidence']] }
  const original = structuredClone(sheet)
  const existing = { rowNumber: 3, matchStatus: 'MatchedByIdentifiers', matchedEmployeeId: 2, matchedEmployeeCode: 'GADNHI1001', blockingReasons: [] }
  const review = [existing, { rowNumber: 4, canGenerateEmployeeCode: true }, { ...existing, rowNumber: 5, matchStatus: 'IdentityConflict', matchedEmployeeCode: 'GADNHI1002' },
    { ...existing, rowNumber: 6, matchedEmployeeId: 3, matchedEmployeeCode: 'GADNHI1003' }]
  const prefix = codePreview.employeeDraftPrefix(sheet.rows.map(row => row[0]), 'NHIDCL')
  assert.equal(prefix, 'GADNHI')
  const resolved = codePreview.resolveDraftEmployeeCodes(sheet, review, 'update', prefix, ['GADNHI1009'])
  assert.equal(resolved.newCount, 1)
  assert.equal(resolved.generated, 0)
  assert.deepEqual(resolved.rows.map(row => row[0]), ['GADNHI1003', 'GADNHI1001', '', '', '', ''])
  const generated = codePreview.resolveDraftEmployeeCodes(sheet, review, 'upsert', prefix, ['GADNHI1009'])
  assert.deepEqual(generated.rows.map(row => row[0]), ['GADNHI1003', 'GADNHI1001', 'GADNHI1010', '', '', ''])
  assert.deepEqual(generated.unresolved, [5, 6, 7])
  assert.deepEqual(sheet, original)
})

test('preview resolves all blank rows across pages and reserves manually supplied and recovered codes', () => {
  const rows = Array.from({ length: 117 }, (_, i) => [i < 103 ? 'S' + (1000 + i) : '', 'Source ' + i])
  const sheet = { headers: ['Employee Code', 'First Name'], rows }
  const reviewed = rows.slice(103).map((_, i) => ({ rowNumber: 105 + i, canGenerateEmployeeCode: true }))
  const plan = codePreview.resolveDraftEmployeeCodes(sheet, reviewed, 'upsert', 'S', ['S2000'])
  assert.equal(plan.generated, 14)
  assert.equal(plan.rows[103][0], 'S2001')
  assert.equal(plan.rows[116][0], 'S2014')
  assert.deepEqual(plan.rows.slice(0, 103), rows.slice(0, 103))
})

test('multiple employee code columns use the strongest distinct client master matches and preserve the mapped blanks', () => {
  const definition = fields.employeeImportDefinition({ fields: [] })
  const sheet = { name: 'Staff', headers: ['Employee ID', 'Employee Code', 'New Employee Code', 'First Name'], rows: [
    ['10', 'OLD009', 'CUR1001', 'First'], ['11', 'OLD009', '', 'Second'],
    ['12', 'OLD009', ' cur1002 ', 'Third'], ['13', 'OLD009', 'CUR1002', 'Third']
  ] }
  const before = structuredClone(sheet)
  const result = mapping.autoMapBulkImportColumns(sheet, definition, ['OLD009', 'CUR1001', 'CUR1002'])
  assert.deepEqual(result, { EmployeeId: 0, EmployeeCode: 2, FirstName: 3 })
  mapping.prepareMappedBulkImport(new File([''], 'input.xlsx'), sheet, definition, result, { operation: 'update' })
  const values = workbook[0].rows
  assert.equal(values[2][values[0].indexOf('Employee Code')], '')
  assert.equal(values[2][values[0].indexOf('Employee ID')], '11')
  assert.deepEqual(sheet, before)
  // 'New' is a header designation. Existing client codes may still be in the older column.
  assert.equal(mapping.autoMapBulkImportColumns(sheet, definition, ['OLD009']).EmployeeCode, 1)
  const renamed = { ...sheet, headers: ['Employee ID', 'Employee Code', 'Current Employee Code', 'First Name'] }
  assert.equal(mapping.autoMapBulkImportColumns(renamed, definition, ['CUR1001', 'CUR1002']).EmployeeCode, 2)
})

test('tied or unknown employee code columns require a manual choice, including when generating blank codes', () => {
  const definition = fields.employeeImportDefinition({ fields: [] })
  const sheet = { name: 'Employees', headers: ['Employee Code', 'Current Employee Code', 'First Name'],
    rows: [['OLD100', 'NEW100', 'One'], ['OLD100', '', 'Two']] }
  for (const registry of [[], ['UNRELATED'], ['old100', 'new100']]) {
    const mappingResult = mapping.autoMapBulkImportColumns(sheet, definition, registry)
    assert.deepEqual(mappingResult, { FirstName: 2 })
    assert.throws(() => mapping.prepareMappedBulkImport(new File([''], 'source.xlsx'), sheet, definition, mappingResult, {
      operation: 'upsert', employeeCodeGeneration: { enabled: true, prefix: 'NEW', digits: 3 }
    }), /Select the Employee Code source column/)
    assert.deepEqual(mapping.mapBulkImportColumn(mappingResult, 'EmployeeCode', 1), { FirstName: 2, EmployeeCode: 1 })
  }
  const oneColumn = { ...sheet, headers: ['New Employee Code'], rows: [['']] }
  assert.equal(mapping.autoMapBulkImportColumns(oneColumn, definition, []).EmployeeCode, 0)
})
