import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8')
function load(file, imports = {}) {
  const exports = {}
  const code = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  new Function('exports', 'require', code)(exports, name => {
    assert.ok(Object.hasOwn(imports, name), `Unexpected dependency ${name}`)
    return imports[name]
  })
  return exports
}
const xlsx = load('../src/utils/xlsx.ts')
const ctc = load('../src/utils/employeeCtc.ts')
const input = load('../src/utils/salaryTemplateInput.ts')
const salaryImport = load('../src/utils/employeeSalaryImport.ts', { './salaryTemplateInput': input, './employeeCtc': ctc })
const context = load('../src/utils/salaryTemplateContext.ts')
const templates = load('../src/utils/employeeSalaryTemplate.ts', { './salaryTemplateContext': context })
const definitions = load('../src/config/bulkImportDefinitions.ts')
const mapping = load('../src/utils/smartBulkImport.ts', { './xlsx': xlsx, './employeeCtc': ctc })
const dates = load('../src/utils/employeeImportDate.ts')
const preview = load('../src/utils/importPreview.ts')
let downloaded
const fields = load('../src/utils/employeeFields.ts', {
  '../config/bulkImportDefinitions': definitions, '../services/apiClient': {}, './employeeCtc': ctc,
  './employeeSalaryTemplate': templates, './employeeSalaryImport': salaryImport,
  './xlsx': { ...xlsx, downloadXlsx: (_, sheets) => { downloaded = sheets } },
})
const component = (id, code, method = 'Fixed Amount') => ({ id, code, name: code, active: true, calculationType: method })
const components = [component(1, 'BASIC', 'Formula'), component(2, 'HRA'), component(3, 'PHONE'), component(4, 'RATE', 'Daily Rate'), component(5, 'PF', 'Formula'), component(6, 'MISSING')]
const template = { id: 81, clientId: '42', name: 'Synthetic Main', active: true, lines: [
  { componentId: '1', value: '0' }, { componentId: '2', value: '0' }, { componentId: '3', value: '100' },
  { componentId: '4', value: '0' }, { componentId: '5', formula: 'BASIC * 12%' }, { componentId: '6', value: '777' },
] }
const employee = { id: 15, clientId: 42, employeeCode: 'SYNTHETIC-015', firstName: 'Example', lastName: '',
  salaryStructureId: '81', annualCtc: 300000, salaryComponents: { '1': 13000, BASIC: 12000, '2': 5000, '3': 0, '4': 123.4567, '5': 1560 },
  salaryJson: '{"1":13000,"BASIC":12000,"2":5000,"3":0,"4":123.4567,"5":1560}', personalDetails: {}, paymentDetails: {}, isActive: true, portalAccess: false }

function pagePreview(parseImportPreviewSheets) {
  // Exercise the actual EmployeePage parse/validation/review-file functions,
  // without mounting the app, calling a server or importing an employee.
  const source = ts.createSourceFile('EmployeePage.tsx', read('../src/pages/EmployeePage.tsx'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const names = new Set(['parseEmployeePreviewData', 'previewCell', 'importNorm', 'employeeClientIdFromSheets',
    'validateEmployeePreviewSheet', 'employeeSheetPreviewRules', 'employeePreviewFile', 'previewDate'])
  const functions = source.statements.filter(statement => ts.isFunctionDeclaration(statement) && names.has(statement.name?.text)).map(statement => statement.getText(source))
  assert.equal(functions.length, names.size)
  const code = ts.transpileModule(functions.join('\n') + '\nexport { parseEmployeePreviewData, employeePreviewFile }',
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  // This legacy-export fixture has no calculated preview columns. Formula
  // template stripping is exercised with the real helper in its XLSX suite.
  const deps = { parseImportPreviewSheets, stripEmployeeCalculatedColumns: sheet => sheet, filterEmployeeSummaryRows: mapping.filterEmployeeSummaryRows, validateImportPreview: preview.validateImportPreview, ...ctc,
    employeeSalaryImportIssues: salaryImport.employeeSalaryImportIssues, ...dates, buildXlsxBlob: xlsx.buildXlsxBlob }
  const exports = {}
  new Function('exports', 'deps', `const {${Object.keys(deps).join(',')}}=deps;\n${code}`)(exports, deps)
  return exports
}
const fileOf = sheets => new File([xlsx.buildXlsxBlob(sheets)], 'synthetic-employee.xlsx')
const column = (headers, code) => headers.findIndex(header => header.endsWith(`[${code}]`))
const rowObject = sheet => Object.fromEntries(sheet.headers.map((header, index) => [header, sheet.rows[0][index]]))

test('actual employee page parser excludes canonical TOTAL but retains identity and zero without a browser or server', async () => {
  const source = { name: 'Employees', headers: ['Employee Code', 'First Name', 'Annual CTC'], rows: [['SYN001', 'Synthetic', '0'], ['', 'TOTAL', '1000']] }
  const before = structuredClone(source)
  const page = pagePreview(async () => [source])
  const result = await page.parseEmployeePreviewData(new File(['synthetic'], 'synthetic.xlsx'), 'upsert')
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0][result.headers.indexOf('Employee Code')], 'SYN001')
  assert.equal(result.rows[0][result.headers.indexOf('Annual CTC')], '0')
  assert.deepEqual(result.excludedEmployeeRows.map(row => row.label), ['TOTAL'])
  assert.deepEqual(result.issues, [])
  assert.deepEqual(source, before)
})

test('complete export → real XLSX parser → mapping → actual employee review payload preserves corrected inputs and explicit zero',
  { skip: !process.env.FREVO_PLAYWRIGHT_MODULE }, async t => {
    const { chromium } = await import(pathToFileURL(process.env.FREVO_PLAYWRIGHT_MODULE).href)
    const browser = await chromium.launch({ headless: true, ...(process.env.FREVO_CHROMIUM_PATH ? { executablePath: process.env.FREVO_CHROMIUM_PATH } : {}) })
    try {
      const page = await browser.newPage(), requests = []
      await page.route('**/*', route => { requests.push(route.request().url()); return route.abort() })
      const parserCode = ts.transpileModule(read('../src/utils/importPreview.ts'), { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText
      const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(parserCode).toString('base64')
      const parse = async file => page.evaluate(async ({ moduleUrl, bytes }) => (await import(moduleUrl)).parseImportPreviewSheets(new File([new Uint8Array(bytes)], 'employee.xlsx')),
        { moduleUrl, bytes: [...new Uint8Array(await file.arrayBuffer())] })
      const { prepareEmployeeTemplateUpload } = load('../src/utils/employeeTemplateDownload.ts', {
        './employeeFields': fields, './employeeSalaryImport': salaryImport, './employeeSalaryTemplate': templates, './salaryTemplateContext': context,
        './salaryTemplateInput': input, './salary': {}, './payrollFormulaWorkbook': {}, './importPreview': { parseImportPreviewSheets: parse }, './xlsx': xlsx,
      })
      const pipeline = pagePreview(parse), original = structuredClone(employee)
      fields.exportCompleteEmployees([employee], fields.emptyEmployeeFields, [], [], [template], components)
      const baseline = structuredClone(downloaded), exported = (await parse(fileOf(downloaded)))[0]
      assert.equal(exported.rows[0][column(exported.headers, 'SALARY_INPUT:1')], '13000', 'stable ID takes priority over an alias; never sum them')
      assert.equal(exported.rows[0][column(exported.headers, 'SALARY_INPUT:3')], '0')
      assert.equal(exported.rows[0][column(exported.headers, 'SALARY_INPUT:6')], '', 'a missing saved input is not the template default')
      assert.equal(exported.headers.some(header => header.includes('SALARY_INPUT:5')), false, 'derived PF is not an employee input')
      assert.equal(exported.headers.includes('Salary Json'), false)

      await t.test('HRMS template route converts a legacy date and retains template ID, corrected Basic/CTC and explicit zero', async () => {
        const edited = structuredClone(baseline), [headers, row] = edited[0].rows
        row[column(headers, 'SALARY_INPUT:1')] = '14000'
        row[headers.indexOf('Monthly CTC')] = '26000'; row[headers.indexOf('Annual CTC')] = ''
        headers.push('Salary Effective From'); row.push('2030-01-01')
        const reviewed = await pipeline.parseEmployeePreviewData(await prepareEmployeeTemplateUpload(fileOf(edited)), 'update')
        assert.deepEqual(reviewed.issues, []); assert.equal(reviewed.sheets.length, 1)
        const payload = pipeline.employeePreviewFile(reviewed, reviewed.sourceSheets, 'employee.xlsx')
        const [sheet] = await parse(payload), values = rowObject(sheet)
        assert.equal(values['Annual CTC'], '312000'); assert.equal(values['Monthly CTC'], '26000')
        assert.equal(values[sheet.headers[column(sheet.headers, 'SALARY_INPUT:1')]], '14000')
        assert.equal(values[sheet.headers[column(sheet.headers, 'SALARY_INPUT:2')]], '5000')
        assert.equal(values[sheet.headers[column(sheet.headers, 'SALARY_INPUT:3')]], '0')
        assert.equal(values[sheet.headers[column(sheet.headers, 'SALARY_INPUT:4')]], '123.4567')
        assert.equal(values[sheet.headers[column(sheet.headers, 'SALARY_INPUT:6')]], '')
        assert.equal(values['Salary Template Id'], '81'); assert.equal(values['Salary Apply Mode'], 'Recurring')
        assert.equal(sheet.headers.includes('Salary Effective From'), false)
        assert.equal(values['Employee ID'], '15'); assert.equal(values['Employee Code'], employee.employeeCode)
        assert.equal((await parse(payload)).find(sheet => sheet.name === 'References').rows[0][3], employee.salaryJson)
      })
      await t.test('mapped route uses the selected template for recurring Basic Pay and derives monthly CTC from annual', async () => {
        const source = structuredClone(exported)
        source.rows[0][column(source.headers, 'SALARY_INPUT:1')] = '15000'
        source.rows[0][source.headers.indexOf('Annual CTC')] = '360000'; source.rows[0][source.headers.indexOf('Monthly CTC')] = ''
        const base = fields.employeeImportDefinition(fields.emptyEmployeeFields)
        const definition = { ...base, fields: [...base.fields.filter(field => !['SalaryJson', 'SalaryTemplate', 'SalaryTemplateId'].includes(field.code)), ...salaryImport.employeeSalaryInputFields(template, components)] }
        const mapped = mapping.autoMapBulkImportColumns(source, definition)
        assert.equal(mapped['SALARY_INPUT:1'], column(source.headers, 'SALARY_INPUT:1'))
        assert.equal(mapped.SalaryJson, undefined); assert.equal(mapped.SalaryTemplateId, undefined)
        const prepared = mapping.prepareMappedBulkImport(fileOf(baseline), source, definition, mapped,
          { operation: 'update', employeeSalaryContext: { templateId: '81' } })
        const reviewed = await pipeline.parseEmployeePreviewData(prepared.file, 'update')
        assert.deepEqual(reviewed.issues, [])
        const values = rowObject((await parse(pipeline.employeePreviewFile(reviewed, reviewed.sourceSheets, 'mapped.xlsx')))[0])
        assert.equal(values['Annual CTC'], '360000'); assert.equal(values['Monthly CTC'], '30000')
        assert.equal(values['Salary Template Id'], '81'); assert.equal(values['Salary Apply Mode'], 'Recurring')
        assert.equal(values['Salary Effective From'], undefined)
        assert.equal(values['BASIC · Monthly amount [SALARY_INPUT:1]'], '15000')
        assert.equal(values['PHONE · Monthly amount [SALARY_INPUT:3]'], '0')
        assert.equal(values['MISSING · Monthly amount [SALARY_INPUT:6]'], '')
      })
      await t.test('a stale conflicting CTC counterpart remains a review blocker in recurring mode', async () => {
        const edited = structuredClone(baseline), [headers, row] = edited[0].rows
        row[headers.indexOf('Monthly CTC')] = '26000'
        const reviewed = await pipeline.parseEmployeePreviewData(await prepareEmployeeTemplateUpload(fileOf(edited)), 'update')
        assert.ok(reviewed.issues.some(issue => issue.column === 'Monthly CTC'))
        assert.ok(!reviewed.issues.some(issue => issue.column === 'Salary Effective From'))
      })
      assert.deepEqual(employee, original); assert.deepEqual(downloaded, baseline); assert.deepEqual(requests, [])
    } finally { await browser.close() }
  })
