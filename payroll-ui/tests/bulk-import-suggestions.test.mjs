import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

function load(file, imports = {}) {
  const exported = {}
  new Function('exports', 'require', ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText)(exported, key => { assert.ok(key in imports, key); return imports[key] })
  return exported
}
const ctc = load('../src/utils/employeeCtc.ts')
const mapping = load('../src/utils/smartBulkImport.ts', { './xlsx': {}, './employeeCtc': ctc })
const defs = load('../src/config/bulkImportDefinitions.ts')
const suggestions = load('../src/utils/bulkImportSuggestions.ts', { './smartBulkImport': mapping })
const salary = (id, code, name) => ({ code: `SALARY_INPUT:${id}`, header: `${name} · Monthly amount [SALARY_INPUT:${id}]`, label: `${name} · ${code} · Monthly amount`, group: 'Salary inputs', type: 'number', aliases: [code, name], description: 'Monthly amount' })
const definition = { ...defs.employeeBulkImportDefinition, fields: [
  { code: 'EmployeeId', header: 'Employee ID', label: 'Employee ID', group: 'Identity', type: 'number' },
  ...defs.employeeBulkImportDefinition.fields.map(field => field.code === 'EmployeeCode' ? { ...field, aliases: field.aliases.filter(alias => alias !== 'Employee ID') } : field),
  salary(11, 'BASIC', 'Basic'), salary(12, 'HRA', 'HRA'), salary(13, 'MED_ALLOW', 'Medical Allowance'), salary(14, 'PERIOD2_ALLOWANCE', 'Special allowance (new rate)'),
] }
const sheet = headers => ({ name: 'Synthetic', headers, rows: [headers.map(() => '0')] })
const propose = (source, current = {}) => suggestions.suggestBulkImportMappings(source, definition, current)
const merge = (source, current, list, targets, sources) => suggestions.mergeBulkImportSuggestions(source, definition, current, list, targets, sources)
const suggestion = (targetCode, columnIndex, confidence = .95) => ({ targetCode, columnIndex, confidence, reason: 'Synthetic header match' })

test('calculated workbook previews cannot become employee inputs through automatic, AI or explicit mappings', () => {
  const source = sheet(['Employee Code', 'Basic · Calculated [SALARY_CALC:11]', 'Basic · Monthly amount [SALARY_INPUT:11]', 'Payroll days [SALARY_PREVIEW:PAYROLL_DAYS]'])
  source.rows = [['SYN001', '1000', '0', '31']]
  const before = structuredClone(source)
  assert.deepEqual(mapping.autoMapBulkImportColumns(source, definition), { EmployeeCode: 0, 'SALARY_INPUT:11': 2 })
  assert.deepEqual(merge(source, {}, [suggestion('SALARY_INPUT:11', 1), suggestion('AnnualCtc', 3)]), {})
  assert.throws(() => mapping.prepareMappedBulkImport(new File([''], 'preview.xlsx'), source, definition, { EmployeeCode: 0, 'SALARY_INPUT:11': 1 }), /preview only/)
  assert.deepEqual(source, before)
})

test('mapped calculated-only scaffold rows are discarded before allocating employee codes or applying defaults', () => {
  let output
  const mapper = load('../src/utils/smartBulkImport.ts', { './xlsx': { buildXlsxBlob: sheets => { output = sheets; return new Blob(['synthetic']) } }, './employeeCtc': ctc })
  const source = sheet(['Employee Code', 'Basic [SALARY_INPUT:11]', 'HRA [SALARY_CALC:12]', 'Payroll days [SALARY_PREVIEW:PAYROLL_DAYS]'])
  source.rows = [['SYN001', '0', '0', '31'], ['', '', '500', '31']]
  const before = structuredClone(source)
  mapper.prepareMappedBulkImport(new File([''], 'salary.xlsx'), source, definition, { EmployeeCode: 0, 'SALARY_INPUT:11': 1 }, { operation: 'update', employeeSalaryContext: { templateId: '81', effectiveFrom: '2026-10-01' } })
  assert.equal(output[0].rows.length, 2)
  assert.equal(output[0].rows[1][output[0].rows[0].findIndex(header => header.includes('[SALARY_INPUT:11]'))], '0')
  assert.deepEqual(source, before)
})

test('similar header spelling suggests existing destinations without changing any source value', () => {
  const source = sheet(['Work Emai', 'Medcal Allowance', 'Spacial Allowancce', 'Account Numbr'])
  source.rows = [['private@example.test', '1250.12345', '2000', '001234567890']]
  const before = structuredClone(source)
  const result = merge(source, {}, propose(source))
  assert.deepEqual(result, { WorkEmail: 0, BankAccountNo: 3, 'SALARY_INPUT:13': 1, 'SALARY_INPUT:14': 2 })
  assert.deepEqual(source, before)
})

test('monthly and annual CTC, internal ID and managed code stay distinct; a full name needs Split name', () => {
  const source = sheet(['CTC', 'Monthly CTC', 'Annual CTC', 'Employee ID', 'Employee Code', 'Employee Name'])
  const result = merge(source, {}, propose(source))
  assert.equal(result.MonthlyCtc, 1)
  assert.equal(result.AnnualCtc, 2)
  assert.equal(result.EmployeeId, 3)
  assert.equal(result.EmployeeCode, 4)
  assert.ok(!Object.values(result).includes(0))
  assert.equal(result.FirstName, undefined)
  assert.equal(result.LastName, undefined)
  assert.deepEqual(merge(source, {}, [suggestion('EmployeeCode', 3), suggestion('AnnualCtc', 0), suggestion('FirstName', 5)]), {})
})

test('repeated Basic captions stay open while explicit monthly HRA can map without the earned column', () => {
  const source = sheet(['Basic', 'Basic', 'BASIC earned', 'HRA monthly', 'HRA earned'])
  const result = merge(source, {}, propose(source))
  assert.equal(result['SALARY_INPUT:11'], undefined)
  assert.equal(result['SALARY_INPUT:12'], 3)
  assert.deepEqual(merge(source, {}, [suggestion('SALARY_INPUT:11', 0), suggestion('SALARY_INPUT:11', 1), suggestion('SALARY_INPUT:12', 4)]), {})
  for (const header of ['Basic earned', 'Total Basic', 'Basic per day rate', 'Basic old rate']) {
    const only = sheet([header])
    assert.deepEqual(merge(only, {}, [suggestion('SALARY_INPUT:11', 0)]), {})
  }
})

test('manual mappings and explicit unmaps stay protected when the LLM or local rules run again', () => {
  const source = sheet(['Work Email', 'Mobile', 'Alternate email'])
  const current = { WorkEmail: 2 }
  const incoming = [suggestion('WorkEmail', 0), suggestion('Mobile', 1)]
  assert.deepEqual(merge(source, current, incoming), { WorkEmail: 2, Mobile: 1 })
  assert.deepEqual(current, { WorkEmail: 2 })
  assert.deepEqual(merge(source, {}, incoming, new Set(['WorkEmail']), new Set([1])), {})
})

test('unknown, low confidence, out of bounds and contradictory model pairs cannot become mappings', () => {
  const source = sheet(['Work Email', 'Mobile', 'UAN Number'])
  const result = merge(source, {}, [suggestion('unknown', 0), suggestion('Mobile', -1), suggestion('WorkEmail', 0, .6), suggestion('Mobile', 99), suggestion('Pan', 2)])
  assert.deepEqual(result, {})
  assert.deepEqual(merge(source, {}, [suggestion('Mobile', 1), suggestion('WorkEmail', 1)]), { Mobile: 1 })
  assert.deepEqual(merge(source, {}, [suggestion('WorkEmail', 0), suggestion('ReportingManagerEmail', 0)]), {})
})

test('competing legacy and current employee-code columns cannot be chosen by AI', () => {
  const source = sheet(['Employee Code', 'New Employee Code'])
  assert.deepEqual(merge(source, {}, [suggestion('EmployeeCode', 0)]), {})
  assert.deepEqual(merge(source, { EmployeeCode: 1 }, [suggestion('EmployeeCode', 0)]), { EmployeeCode: 1 })
})

test('AI evidence contains headers and boolean shapes only, with no employee values or formulas', () => {
  const source = sheet(['Employee Code', 'Amount', 'Derived'])
  source.rows = [['PRIVATE-CODE-991', '12345.6789', '=A2*12'], ['PRIVATE-CODE-992', '', '']]
  const evidence = suggestions.bulkImportMappingEvidence(source)
  assert.deepEqual(Object.keys(evidence[0]), ['columnIndex', 'sourceHeader', 'hasNumbers', 'hasText', 'hasFormula'])
  assert.equal(evidence[0].hasText, true)
  assert.equal(evidence[1].hasNumbers, true)
  assert.equal(evidence[2].hasFormula, true)
  const serialized = JSON.stringify(evidence)
  assert.ok(!serialized.includes('PRIVATE-CODE'))
  assert.ok(!serialized.includes('12345.6789'))
  assert.ok(!serialized.includes('=A2*12'))
})

test('communication and telephonic allowance suggest one existing component while separate targets stay open for review', () => {
  const unique = { ...definition, fields: [...definition.fields, salary(15, 'TEL_ALLOW', 'Telephonic Allowance')] }
  for (const header of ['Communication Charges', 'Communication Allowance', 'Telephone Allowance', 'Telephonic Allowance']) {
    const source = sheet([header])
    const incoming = suggestions.suggestBulkImportMappings(source, unique)
    assert.deepEqual(suggestions.mergeBulkImportSuggestions(source, unique, {}, incoming), { 'SALARY_INPUT:15': 0 })
  }
  const distinct = { ...unique, fields: [...unique.fields, salary(16, 'COMMUNICATION', 'Communication Charges')] }
  const source = sheet(['Communication Allowance'])
  assert.deepEqual(suggestions.suggestBulkImportMappings(source, distinct), [])
  assert.deepEqual(suggestions.mergeBulkImportSuggestions(source, distinct, {}, [suggestion('SALARY_INPUT:15', 0)]), {})
  assert.deepEqual(suggestions.mergeBulkImportSuggestions(sheet(['Communication Address']), unique, {}, [suggestion('CorrespondenceAddress', 0)]), { CorrespondenceAddress: 0 })
})

test('AI cannot turn known bank or statutory identifiers into employee codes, other identities or salary inputs', () => {
  for (const [header, targets] of [
    ['Bank Branch IFSC', ['EmployeeCode', 'BankAccountNo', 'Mobile', 'SALARY_INPUT:11']],
    ['Mobile No', ['EmployeeCode', 'BankAccountNo', 'Pan']],
    ['PAN Number', ['EmployeeCode', 'BankAccountNo', 'UanNumber']],
    ['UAN Number', ['EmployeeCode', 'BankAccountNo', 'Pan']],
    ['Account Number', ['EmployeeCode', 'Mobile', 'WorkEmail']],
  ]) {
    for (const target of targets) assert.deepEqual(merge(sheet([header]), {}, [suggestion(target, 0, .99)]), {}, `${header} → ${target}`)
  }
  assert.deepEqual(merge(sheet(['Staff reference']), {}, [suggestion('EmployeeCode', 0)]), { EmployeeCode: 0 })
  assert.deepEqual(merge(sheet(['Bank Branch IFSC']), {}, [suggestion('Ifsc', 0)]), { Ifsc: 0 })
})

test('employee and employer contributions cannot be exchanged by fuzzy or AI suggestions', () => {
  const targets = { ...definition, fields: [...definition.fields, salary(21, 'EPF_ER', 'Employer PF'), salary(22, 'PF', 'Employee PF')] }
  const source = sheet(['Employee PF', 'Employer PF'])
  const result = suggestions.mergeBulkImportSuggestions(source, targets, {}, [suggestion('SALARY_INPUT:21', 0), suggestion('SALARY_INPUT:22', 1)])
  assert.deepEqual(result, {})
  assert.deepEqual(suggestions.mergeBulkImportSuggestions(source, targets, {}, suggestions.suggestBulkImportMappings(source, targets)), { 'SALARY_INPUT:21': 1, 'SALARY_INPUT:22': 0 })
})
