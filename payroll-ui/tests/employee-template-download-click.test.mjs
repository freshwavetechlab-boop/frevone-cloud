import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const source = readFileSync(new URL('../src/pages/EmployeePage.tsx', import.meta.url), 'utf8')
const ast = ts.createSourceFile('EmployeePage.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const page = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'EmployeePage')
const declaration = page.body.statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations]).find(node => ts.isIdentifier(node.name) && node.name.text === 'downloadTemplate')
const directory = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'EmployeeDirectory')
assert.ok(declaration); assert.ok(directory)
const compile = text => ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const load = (text, dependencies, result) => new Function('require', 'deps', 'exports', `const {${Object.keys(dependencies).join(',')}} = deps;\n${compile(text)}\nreturn ${result};`)(name => { assert.equal(name, 'react/jsx-runtime'); return jsx }, dependencies, {})
const walk = (predicate, node) => Array.isArray(node) ? node.flatMap(item => walk(predicate, item)) : node?.props ? [...(predicate(node.props, node) ? [node.props] : []), ...walk(predicate, node.props.children)] : []

function mount(clientId = 42, options = {}) {
  const downloads = [], workbooks = [], notices = [], calls = [], uploads = [], guides = [], choices = [], chosenIds = [], helperCalls = []
  const fields = [{ code: 'EmployeeCode', header: 'Employee Code', required: true }, { code: 'Basic', header: 'Basic', required: false }]
  const employees = options.employees ?? [{ id: 1, clientId: 42, employeeCode: 'SYNTHETIC1' }, { id: 2, clientId: 99, employeeCode: 'OTHER' }]
  const templates = options.templates ?? [{ id: 81, clientId: '42', active: true, name: 'Synthetic Main', lines: [{ componentId: '1', value: '0' }] }]
  const dependencies = {
    clientFilter: clientId, currentClientFilter: { current: clientId }, dataScope: 'scope', currentDataScope: { current: 'scope' }, employees,
    setUpload: value => uploads.push(value), editorReferences: async () => ({ locations: [], managers: [], setup: { salaryStructures: templates, salaryComponents: [] } }),
    getEmployeeFields: async id => { calls.push(id); return { values: { 1: { EmployeeCode: 'SYNTHETIC1', Basic: '13000' } } } },
    employeeImportDefinition: () => ({ fields }), employeeImportFieldValue: () => '',
    preferredSalaryTemplate: options.rememberedTemplateId,
    employeeSalaryTemplates: (rows, id) => rows.filter(row => row.active && (!row.clientId || row.clientId === '0' || row.clientId.split(/[;,|]/).some(part => Number(part.split(':')[0]) === id))),
    preferredClientSalaryTemplate: rows => rows.filter(row => row.clientId === String(clientId)).length === 1 ? rows.find(row => row.clientId === String(clientId)) : undefined,
    setSalarySetupGuide: value => guides.push(value), setTemplateDownloadChoice: value => choices.push(value), setTemplateDownloadId: value => chosenIds.push(value),
    buildEmployeeTemplateDownload: value => {
      helperCalls.push(value)
      const selected=fields.filter(field=>!value.selectedFieldCodes || value.selectedFieldCodes.includes(field.code) || field.required)
      return { fieldCount:selected.length,sheets:[{name:'Employees',rows:[selected.map(field=>field.header),...(value.operation==='update'?value.employees.filter(row=>row.clientId===value.clientId).map(row=>selected.map(field=>value.exchange.values[row.id]?.[field.code]||'')):[])]},
        {name:'Instructions',rows:[['Mode',value.operation]]}] }
    },
    buildXlsxBlob: sheets => { workbooks.push(sheets); return { sheets } }, saveBlob: (blob, filename) => downloads.push({ blob, filename }), notify: (...args) => notices.push(args),
  }
  const actualDownload = load(`const ${declaration.getText(ast)};`, dependencies, 'downloadTemplate')
  const args = [], onDownloadTemplate = (...values) => { args.push(values); return actualDownload(...values) }, fullExport = () => {}
  const componentDependencies = {
    useAuthSession: () => ({ user: { id: 7, permissions: ['employees.manage'] } }),
    useEmployeeProfileCompletion: () => ({}), useSessionPreference: (_, value) => [value, () => {}],
    useMemo: build => build(), useRef: value => ({ current: value }), useState: value => [value, () => {}], useEffect() {},
    createEmployeeDocumentCheck: () => () => [], currentSalaryTemplateLabel: () => '',
    ...Object.fromEntries(['ViewMenu', 'PageHeaderPortal', 'PayrollScopeSelect', 'Space', 'Segmented', 'Checkbox', 'Button', 'Tag', 'Dropdown', 'DownOutlined', 'EmployeeResignationAction', 'TalentAcquisitionEmployeeImport', 'RecruitmentRecordList', 'EmployeeMissingInformation'].map(name => [name, name])),
    RecruitmentViewContext: { Provider: 'Provider' },
  }
  const actualDirectory = load(directory.getText(ast), componentDependencies, 'EmployeeDirectory')
  const tree = actualDirectory({ clientFilter: clientId, clients: [{ id: 42, name: 'Synthetic' }], clientScopeOptions: [], locations: [], employees: [], fieldExchange: { fields: [], values: {} }, onDownloadTemplate, onExcelExport: fullExport })
  return { downloads, workbooks, notices, calls, uploads, guides, choices, chosenIds, helperCalls, args, actualDownload,
    button: walk(p => p.children === 'Excel template', tree)[0], list: walk((_, node) => node.type === 'RecruitmentRecordList', tree)[0], fullExport }
}

test('the rendered Excel template button consumes the click event and downloads a blank insert workbook', async () => {
  const view = mount(), event = { type: 'click', nativeEvent: {}, preventDefault() {} }
  await view.button.onClick(event)
  assert.deepEqual(view.args, [[]], 'React MouseEvent must not become an import operation')
  assert.equal(view.downloads[0].filename, 'employee-insert-selected-fields.xlsx')
  assert.deepEqual(view.workbooks[0][0].rows, [['Employee Code', 'Basic']], 'header template contains no employee rows')
  assert.deepEqual(view.workbooks[0][1].rows[0], ['Mode', 'insert'])
  assert.equal(view.list.onExcelExport, view.fullExport, 'saved-input record export keeps its separate handler')
})

test('runtime operation validation cannot place an event/object/invalid mode into a filename or select update accidentally', async () => {
  for (const operation of [undefined, null, { type: 'click' }, { toString: () => 'update' }, 'invalid', 'UPDATE', 1, true]) {
    const view = mount(); await view.actualDownload(operation)
    assert.equal(view.downloads[0].filename, 'employee-insert-selected-fields.xlsx')
    assert.equal(view.workbooks[0][0].rows.length, 1)
  }
  const update = mount(); await update.actualDownload('update', ['Basic'])
  assert.equal(update.downloads[0].filename, 'employee-update-selected-fields.xlsx')
  assert.deepEqual(update.workbooks[0][0].rows, [['Employee Code', 'Basic'], ['SYNTHETIC1', '13000']])
  const upsert = mount(); await upsert.actualDownload('upsert')
  assert.equal(upsert.downloads[0].filename, 'employee-upsert-selected-fields.xlsx')
  assert.deepEqual(upsert.workbooks[0][1].rows[0], ['Mode', 'upsert'])
})

test('missing client retains the existing disabled control and guarded downloader', async () => {
  const view = mount(0)
  assert.equal(view.button.disabled, true)
  await view.button.onClick({ type: 'click' })
  assert.deepEqual(view.downloads, []); assert.deepEqual(view.calls, [])
  assert.match(view.uploads[0].summary.errors[0], /Select a client/)
})

test('an empty client directory still uses its unique saved template for the insert download',async()=>{
  const view=mount(42,{employees:[]});await view.actualDownload('insert')
  assert.equal(view.downloads.length,1);assert.equal(view.helperCalls[0].template.id,81);assert.deepEqual(view.helperCalls[0].employees,[])
  assert.deepEqual(view.workbooks[0][0].rows,[['Employee Code','Basic']]);assert.deepEqual(view.guides,[])
})

test('missing salary setup opens the guide and never downloads a misleading onboarding workbook',async()=>{
  const view=mount(42,{templates:[],employees:[]});await view.actualDownload('insert')
  assert.deepEqual(view.guides,[42]);assert.deepEqual(view.downloads,[]);assert.deepEqual(view.calls,[])
  const profile=mount(42,{templates:[]});await profile.actualDownload('update',['Basic'])
  assert.equal(profile.downloads.length,1,'an ordinary profile update still uses the existing static branch')
})

test('multiple saved templates require a choice and explicit foreign IDs are rejected',async()=>{
  const first={id:81,clientId:'42',active:true,name:'Main',lines:[{componentId:'1',value:'0'}]},second={...first,id:82,name:'Other'},foreign={...first,id:99,clientId:'99',name:'Foreign'}
  const view=mount(42,{templates:[first,second,foreign],employees:[]});await view.actualDownload('insert')
  assert.deepEqual(view.downloads,[]);assert.equal(view.choices.length,1);assert.deepEqual(view.choices[0].templates.map(row=>row.id),[81,82]);assert.deepEqual(view.chosenIds,[undefined])
  await view.actualDownload('insert',undefined,'99')
  assert.deepEqual(view.downloads,[]);assert.match(view.notices.at(-1)[0],/no longer available for this client/)
  await view.actualDownload('insert',undefined,'82')
  assert.equal(view.downloads.length,1);assert.equal(view.helperCalls[0].template.id,82)
})
