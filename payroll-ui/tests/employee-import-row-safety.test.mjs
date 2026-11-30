import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const load = (relative, imports = {}) => {
  const exports = {}
  new Function('exports', 'require', ts.transpileModule(readFileSync(new URL(relative, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText)(exports, name => { assert.ok(name in imports, name); return imports[name] })
  return exports
}
const writer = load('../src/utils/xlsx.ts')
let workbook
const xlsx = { ...writer, buildXlsxBlob: sheets => { workbook = sheets; return writer.buildXlsxBlob(sheets) } }
const mapping = load('../src/utils/smartBulkImport.ts', { './xlsx': xlsx, './employeeCtc': load('../src/utils/employeeCtc.ts') })
const hints = load('../src/utils/employeePreviewCodes.ts', { './smartBulkImport': mapping })
const { employeeBulkImportDefinition: definition } = load('../src/config/bulkImportDefinitions.ts')
const source = rows => ({ name: 'Employees', headers: ['Employee Code', 'First Name', 'Annual CTC'], rows })
const options = { operation: 'upsert', employeeCodeGeneration: { enabled: true, prefix: 'SYN', digits: 4, existingCodes: ['SYN0001', 'SYN0002', 'SYN0003'] } }
const prepare = sheet => mapping.prepareMappedBulkImport(new File(['synthetic'], 'synthetic.xlsx'), sheet, definition, { EmployeeCode: 0, FirstName: 1, AnnualCtc: 2 }, options)
const cells = () => {
  const [headers, ...rows] = workbook[0].rows
  return rows.map(row => Object.fromEntries(headers.map((header, index) => [header, row[index]])))
}

test('actual employee preparation excludes TOTAL before code allocation and retains supplied codes and explicit zero', () => {
  const sheet = source([['SYN0001', 'Synthetic existing', '0'], ['', 'Synthetic new', '0'], ['', 'TOTAL', '1000']])
  const before = structuredClone(sheet)
  const result = prepare(sheet)
  assert.deepEqual(cells().map(row => [row['Employee Code'], row['First Name'], row['Annual CTC']]),
    [['SYN0001', 'Synthetic existing', '0'], ['', 'Synthetic new', '0']])
  assert.equal(result.generatedEmployeeCodes, 0)
  assert.deepEqual(result.deferredEmployeeCodeGeneration, { prefix: 'SYN', digits: 4 })
  assert.equal(result.sourceRows, 2)
  assert.deepEqual(result.excludedEmployeeRows.map(row => [row.rowNumber, row.label]), [[4, 'TOTAL']])
  assert.ok(result.file.size > 0, 'the actual XLSX writer still produces the prepared file')
  assert.deepEqual(sheet, before)
  const unmapped = { name: 'Employees', headers: ['Department', 'Employee Name', 'Employee Code', 'Amount'], rows: [
    ['TOTAL', 'Synthetic person', '', '0'], ['', 'TOTAL', 'SUPPLIED', '0']
  ] }
  assert.equal(mapping.filterEmployeeSummaryRows(unmapped, {}).excluded.length, 0, 'unmapped person evidence must not become an automatic footer exclusion')
  assert.equal(mapping.filterEmployeeSummaryRows(unmapped, { FirstName: 0 }).excluded.length, 0, 'a mismapped Department TOTAL cannot hide an actual source name')
  const duplicateCodeHeading = { name: 'Employees', headers: ['Employee Code', 'Employee Code', 'First Name'], rows: [['SUPPLIED', '', 'TOTAL']] }
  assert.equal(mapping.filterEmployeeSummaryRows(duplicateCodeHeading).excluded.length, 0, 'every supplied code column protects a row from automatic removal')
})

test('same original blank-code source stays blank on every mapping pass; only preflight-approved new rows allocate codes', () => {
  const original = source([['', 'Synthetic A', '0'], ['', 'Synthetic B', '0'], ['', 'Synthetic C', '0']])
  const before = structuredClone(original)
  prepare(original)
  assert.deepEqual(cells().map(row => row['Employee Code']), ['', '', ''])
  const firstReview = original.rows.map((_, index) => ({ rowNumber: index + 2, matchStatus: 'Blocked', canGenerateEmployeeCode: true,
    matchedEmployeeId: null, candidateEmployees: [], codeSuggestions: [], blockingReasons: ['Employee Code is required for a new employee.'] }))
  const first = hints.resolveDraftEmployeeCodes(original, firstReview, 'upsert', 'SYN', options.employeeCodeGeneration.existingCodes, 4)
  assert.deepEqual(first.rows.map(row => row[0]), ['SYN0004', 'SYN0005', 'SYN0006'])
  const reupload = mapping.prepareMappedBulkImport(new File(['original'], 'same.xlsx'), original, definition, { EmployeeCode: 0, FirstName: 1, AnnualCtc: 2 },
    { ...options, employeeCodeGeneration: { ...options.employeeCodeGeneration, existingCodes: [...options.employeeCodeGeneration.existingCodes, ...first.rows.map(row => row[0])] } })
  assert.equal(reupload.generatedEmployeeCodes, 0)
  assert.deepEqual(cells().map(row => row['Employee Code']), ['', '', ''])
  const sameNameReview = firstReview.map((row, index) => ({ ...row, matchStatus: 'NameOnlyMatch', canGenerateEmployeeCode: false,
    codeSuggestions: [{ employeeId: index + 4, employeeCode: first.rows[index][0], employeeName: original.rows[index][1], matchReasons: ['Same normalized name'] }] }))
  const repeated = hints.resolveDraftEmployeeCodes(original, sameNameReview, 'upsert', 'SYN', first.rows.map(row => row[0]), 4)
  assert.equal(repeated.generated, 0); assert.deepEqual(repeated.unresolved, [2, 3, 4]); assert.deepEqual(repeated.rows, original.rows)
  assert.deepEqual(original, before)
})

test('legacy preflight canGenerate flags never override name-only suggestions', () => {
  const sheet = source([['', 'Synthetic', '0']])
  const review = [{ rowNumber: 2, canGenerateEmployeeCode: true, matchedEmployeeId: null, candidateEmployees: [],
    codeSuggestions: [{ employeeId: 7, employeeCode: 'SYN0007', employeeName: 'Synthetic' }], blockingReasons: [] }]
  const result = hints.resolveDraftEmployeeCodes(sheet, review, 'upsert', 'SYN', [], 4)
  assert.equal(result.generated, 0); assert.deepEqual(result.unresolved, [2]); assert.equal(result.rows[0][0], '')
})

test('exact footer labels are scoped to no-identity rows and never remove Total Kumar or a supplied identity', () => {
  const sheet = { name: 'Employees', headers: ['Employee ID', 'Employee Code', 'First Name', 'Last Name', 'Monthly CTC'],
    rows: [['', '', 'TOTAL', '', '0'], ['', '', 'Grand', 'Total', '0'], ['', '', 'SUB-TOTAL:', '', '0'], ['', '', 'Total', 'Kumar', '0'],
      ['', 'SYN-SUPPLIED', 'TOTAL', '', '0'], ['5', '', 'TOTAL', '', '0']] }
  const before = structuredClone(sheet)
  const filtered = mapping.filterEmployeeSummaryRows(sheet)
  assert.deepEqual(filtered.excluded.map(row => row.rowNumber), [2, 3, 4])
  assert.equal(filtered.sheet.rows.length, 3)
  assert.deepEqual(filtered.sheet.rows, sheet.rows.slice(3))
  assert.deepEqual(sheet, before)
})

test('source row numbering survives header selection and filtering without quadratic row identity scans', () => {
  const rows = Array.from({ length: 5000 }, (_, index) => ['', `Synthetic ${index}`, '0'])
  rows.splice(10, 0, ['', 'TOTAL', '0'])
  const sheet = { ...source(rows), headerRow: 4, sourceRowNumbers: rows.map((_, index) => index + 5) }
  const result = mapping.filterEmployeeSummaryRows(sheet)
  assert.equal(result.sheet.rows.length, 5000)
  assert.equal(result.excluded[0].rowNumber, 15)
  assert.equal(result.sheet.sourceRowNumbers[10], 16)
  assert.equal(result.sheet.sourceRowNumbers.at(-1), 5005)
})

test('footer-only upload cannot prepare an empty employee import', () => {
  assert.throws(() => prepare(source([['', 'TOTAL', '0']])), /No employee rows remain/)
})

test('strong preflight recovery keeps the saved code and zero while unrelated supplied codes remain unchanged', () => {
  const sheet = source([['', 'Synthetic existing', '0'], ['SUPPLIED', 'Synthetic new', '0']])
  const review = [{ rowNumber: 2, matchStatus: 'MatchedByIdentifiers', matchedEmployeeId: 11, matchedEmployeeCode: 'SYN0011',
    canGenerateEmployeeCode: false, blockingReasons: [], candidateEmployees: [{ employeeId: 11 }], codeSuggestions: [] }]
  const result = hints.resolveDraftEmployeeCodes(sheet, review, 'upsert', 'SYN', [], 4)
  assert.deepEqual(result.rows, [['SYN0011', 'Synthetic existing', '0'], ['SUPPLIED', 'Synthetic new', '0']])
  assert.equal(result.recovered, 1); assert.equal(result.generated, 0)
})

test('explicit new-person affordance is limited to scoped NameOnlyMatch without authoritative candidates', () => {
  const sheet = source([['', 'Synthetic', '0']])
  const review = { rowNumber: 2, matchStatus: 'NameOnlyMatch', matchedEmployeeId: null, candidateEmployees: [],
    blockingReasons: ['Compare existing employees'], codeSuggestions: [{ employeeId: 11, employeeCode: 'SYN0011', employeeName: 'Synthetic' }] }
  const snapshot = hints.captureEmployeeCodeHints(7, sheet, [review])
  assert.equal(hints.canConfirmNewEmployeeFromHints(snapshot, 7, sheet, 0), true)
  assert.equal(hints.canConfirmNewEmployeeFromHints(snapshot, 8, sheet, 0), false)
  assert.equal(hints.canConfirmNewEmployeeFromHints(snapshot, 7, { ...sheet, rows: [['SYN0099', 'Synthetic', '0']] }, 0), false)
  for (const changed of [{ matchStatus: 'IdentityConflict' }, { matchedEmployeeId: 11 }, { candidateEmployees: [{ employeeId: 11 }] }]) {
    const guarded = hints.captureEmployeeCodeHints(7, sheet, [{ ...review, ...changed }])
    assert.equal(hints.canConfirmNewEmployeeFromHints(guarded, 7, sheet, 0), false)
  }
})
