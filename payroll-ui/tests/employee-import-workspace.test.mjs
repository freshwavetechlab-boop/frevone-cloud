import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import * as jsx from 'react/jsx-runtime'

// Execute the real page's drawer props/callbacks, including the reported
// Review -> Cancel -> Edit sequence. No API or employee data is changed.
const source = readFileSync(new URL('../src/pages/EmployeePage.tsx', import.meta.url), 'utf8')
const ast = ts.createSourceFile('EmployeePage.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const nodes = new Map()
function visit(node) {
  if (ts.isJsxSelfClosingElement(node) && ['EmployeeRosterReconciliation', 'EmployeeImportReviewModal', 'BulkUploadPreviewModal', 'SmartBulkUploadMapper'].includes(node.tagName.getText(ast))) nodes.set(node.tagName.getText(ast), node)
  ts.forEachChild(node, visit)
}
visit(ast)
function attribute(component, name, env) {
  const attr = nodes.get(component).attributes.properties.find(item => item.name?.getText(ast) === name)
  assert.ok(attr, `${component}.${name}`)
  if (!attr.initializer) return true
  const expression = ts.isJsxExpression(attr.initializer) ? attr.initializer.expression.getText(ast) : attr.initializer.getText(ast)
  const compiled = ts.transpileModule(`const value = (${expression});`, { fileName: 'attribute.tsx', compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  return new Function('require', 'exports', ...Object.keys(env), `${compiled};return value;`)(name => { assert.equal(name, 'react/jsx-runtime'); return jsx }, {}, ...Object.values(env))
}
function load(relative, imports = {}) {
  const exports = {}
  const code = ts.transpileModule(readFileSync(new URL(relative, import.meta.url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  new Function('exports', 'require', code)(exports, name => { assert.ok(name in imports, name); return imports[name] })
  return exports
}
const ctc = load('../src/utils/employeeCtc.ts')
const mapping = load('../src/utils/smartBulkImport.ts', { './employeeCtc': ctc, './xlsx': {} })
const hints = load('../src/utils/employeePreviewCodes.ts', { './smartBulkImport': mapping })
function declaration(name, env) {
  let found
  function find(node) { if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) && node.name?.getText(ast) === name) found = node; ts.forEachChild(node, find) }
  find(ast); assert.ok(found, name)
  const body = ts.isFunctionDeclaration(found) ? `${found.getText(ast)};return ${name};` : `return (${found.initializer.getText(ast)});`
  const code = ts.transpileModule(`function target(){${body}}`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  return new Function(...Object.keys(env), `${code};return target();`)(...Object.values(env))
}
function workspace() {
  const original = new File(['synthetic'], 'canonical-resolved.xlsx')
  const state = { rosterFile: { file: original, clientId: 7, scope: 'scope7' }, importReview: null, preview: { open: false }, previewImporting: false, importReviewBusy: false, edits: [] }
  const env = () => ({ ...state, clientFilter: 7, dataScope: 'scope7', emptyBulkUploadPreview: { open: false },
    normalizeEmployeeImportPreflight: value => value,
    setRosterFile: value => { state.rosterFile = value }, setImportReview: value => { state.importReview = value },
    setPreview: value => { state.preview = value }, setPreviewImportError() {}, setMappedPreviewColumns() {}, setEmployeePreviewSource() {},
    previewEmployeeUpload: async file => { state.edits.push(file); state.preview = { open: true } },
  })
  return { state, original, prop: (component, name) => attribute(component, name, env()) }
}

test('comparison and mapper retain distinct sibling identities even when one drawer is closed', () => {
  const env = { dataScope: '3:Legacy:0:false:', clientFilter: 51 }
  const comparisonKey = attribute('EmployeeRosterReconciliation', 'key', env)
  const mapperKey = attribute('SmartBulkUploadMapper', 'key', env)
  assert.notEqual(comparisonKey, mapperKey, 'closed drawers are still mounted siblings; a duplicate key can orphan their DOM portals')
})

test('sanitization review suspends the comparison; Cancel restores the same resolved workbook, then Edit opens only the working preview', async () => {
  const view = workspace()
  view.prop('EmployeeRosterReconciliation', 'onReviewImport')(view.original, { reviewToken: 'review-current' })
  assert.equal(view.prop('EmployeeImportReviewModal', 'open'), true)
  assert.equal(view.prop('EmployeeRosterReconciliation', 'open'), false, 'comparison must not remain open behind identity review')
  assert.equal(view.state.rosterFile.file, view.original, 'suspending review must retain the canonical comparison session')
  view.prop('EmployeeImportReviewModal', 'onCancel')()
  assert.equal(view.prop('EmployeeImportReviewModal', 'open'), false)
  assert.equal(view.prop('EmployeeRosterReconciliation', 'open'), true)
  view.prop('EmployeeRosterReconciliation', 'onEditUpload')(view.original)
  await Promise.resolve()
  assert.equal(view.state.rosterFile, null)
  assert.equal(view.state.importReview, null)
  assert.equal(view.state.preview.open, true)
  assert.equal(view.state.edits[0], view.original)
  view.prop('BulkUploadPreviewModal', 'onCancel')()
  assert.equal(view.state.preview.open, false)
  assert.equal(view.state.importReview, null)
})

test('the EmployeePage mapped-upload handoff retains deferred code generation and footer evidence for the existing review', async () => {
  const calls = [], prepared = { file: new File(['synthetic'], 'mapped.xlsx'), mappedFields: 3, skippedColumns: 0, columns: [], operation: 'upsert',
    deferredEmployeeCodeGeneration: { prefix: 'SYN', digits: 4 }, excludedEmployeeRows: [{ rowNumber: 5, label: 'TOTAL', reason: 'Footer' }] }
  const handler = declaration('reviewMappedEmployeeUpload', { setBulkMapperOpen() {}, notify() {}, setMappedPreviewColumns() {}, reconcileUpload: false,
    previewEmployeeUpload: async (...args) => calls.push(args) })
  await handler(prepared)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], prepared.file)
  assert.equal(calls[0][4], prepared, 'preflight-first generation settings must not be lost between mapper and preview')
})

test('direct canonical employee uploads exclude only footer rows before both preview and final source workbook generation', async () => {
  const sheet = { name: 'Employees', headers: ['Employee Code', 'First Name', 'Basic [SALARY_INPUT:12]'],
    rows: [['SYN0001', 'Synthetic existing', '0'], ['', 'TOTAL', '1000'], ['', 'Total Kumar', '0']] }
  const before = structuredClone(sheet)
  const importNorm = declaration('importNorm', {})
  const previewCell = declaration('previewCell', { importNorm })
  const parse = declaration('parseEmployeePreviewData', { parseImportPreviewSheets: async () => [sheet], stripEmployeeCalculatedColumns: value => value,
    filterEmployeeSummaryRows: mapping.filterEmployeeSummaryRows, employeeClientIdFromSheets: () => 7, importNorm, previewCell,
    normalizeEmployeeSalaryAmount: ctc.normalizeEmployeeSalaryAmount, validateEmployeePreviewSheet: () => [] })
  const result = await parse(new File(['synthetic'], 'canonical.xlsx'), 'upsert')
  assert.deepEqual(result.rows.map(row => row[1]), ['Synthetic existing', 'Total Kumar'])
  assert.deepEqual(result.sourceSheets[0].rows.map(row => row[1]), ['Synthetic existing', 'Total Kumar'])
  assert.equal(result.excludedEmployeeRows[0].label, 'TOTAL')
  assert.equal(result.rows[0][2], '0')
  assert.deepEqual(sheet, before)
})

test('explicit different-person choice in the real page reserves every client and uploaded-sheet code, and is absent in update-only mode', () => {
  const sheet = { name: 'Employees', headers: ['Employee Code', 'First Name'], rows: [['', 'Synthetic same name'], ['SYN0002', 'Another row']] }
  const snapshot = hints.captureEmployeeCodeHints(7, sheet, [{ rowNumber: 2, matchStatus: 'NameOnlyMatch', codeSuggestions: [{ employeeId: 1, employeeCode: 'SYN0001', employeeName: 'Synthetic same name', matchReasons: [] }], candidateEmployees: [] }])
  const env = { employeePreviewSource: { clientId: 7, operation: 'upsert', deferredEmployeeCodeGeneration: { prefix: 'SYN', digits: 4 } }, clientFilter: 7,
    employees: [{ clientId: 7, employeeCode: 'SYN0001' }], clients: [], employeeCodeHints: snapshot, previewImporting: false,
    ...hints, ...mapping, EmployeePreviewCodeCandidates: 'Candidates' }
  const sheets = [sheet, { name: 'Other', headers: ['Employee Code'], rows: [['SYN0003']] }]
  const selected = []
  const callback = attribute('BulkUploadPreviewModal', 'renderCellExtra', env)
  const candidate = callback(sheet, 0, 0, value => selected.push(value), sheets)
  assert.equal(candidate.props.newEmployeeCode, 'SYN0004')
  assert.deepEqual(selected, [], 'displaying a candidate must not select/update a person')
  candidate.props.onConfirmNew(candidate.props.newEmployeeCode)
  assert.deepEqual(selected, ['SYN0004'])
  env.employeePreviewSource.operation = 'update'
  assert.equal(attribute('BulkUploadPreviewModal', 'renderCellExtra', env)(sheet, 0, 0, () => {}, sheets).props.newEmployeeCode, undefined)
})
