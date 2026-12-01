import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const src = fileURLToPath(new URL('../src/', import.meta.url))
const raw = file => readFileSync(path.join(src, file), 'utf8')
const compile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const pureCache = new Map()
function pure(file) { if (pureCache.has(file)) return pureCache.get(file); const exports = {}; pureCache.set(file, exports); new Function('exports', 'require', compile(readFileSync(file, 'utf8')))(exports, name => pure(path.resolve(path.dirname(file), name + '.ts'))); return exports }
const salaryFields = pure(path.join(src, 'utils/employeeSalaryImport.ts'))
const definition = { moduleCode: 'EMPLOYEE', moduleLabel: 'Employees', targetSheetName: 'Employees', fields: [
  { code: 'EmployeeCode', header: 'Employee Code', label: 'Employee Code', group: 'Identity', required: true }, { code: 'FirstName', header: 'First Name', label: 'First Name', group: 'Identity', required: true },
  { code: 'WorkEmail', header: 'Work Email', label: 'Work Email', group: 'Identity' }, { code: 'SalaryJson', header: 'Salary Json', label: 'Salary Json', group: 'Payroll' },
] }
const components = [
  { id: '11', code: 'BASIC', name: 'Basic', active: true, calculationType: 'Fixed Amount', value: '0' },
  { id: '12', code: 'HRA', name: 'HRA', active: true, calculationType: 'Formula', formula: 'BASIC * 10%' },
  { id: '13', code: 'DAILY', name: 'Daily wages', active: true, calculationType: 'Daily Rate', value: '0' },
  { id: '14', code: 'OTHER', name: 'Other allowance', active: true, calculationType: 'Fixed Amount', value: '0' },
]
const template = (id = '101') => ({ id, name: `Template ${id}`, active: true, clientId: '7', lines: (id === '101' ? ['11', '12', '13'] : ['14']).map(componentId => ({ componentId })) })
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? ['children', 'message', 'description', 'footer', 'action'].map(key => text(node.props[key])).join(' ') : ''
const walk = (node, predicate) => Array.isArray(node) ? node.flatMap(child => walk(child, predicate)) : node?.props ? [...(predicate(node.props, node) ? [node.props] : []), ...Object.values(node.props).flatMap(child => walk(child, predicate))] : []

function mount(extra = {}) {
  const slots = [], parses = [], downloads = [], reviews = [], prepared = [], setupClicks = []
  let cursor = 0, effects = [], dirty = true, tree, props = { open: true, clientId: 7, definition, salaryTemplates: [template()], salaryComponents: components, salaryLoading: false, initialOperation: 'insert', initialSalaryTemplateId: '101', onCancel() {}, onPrepared: value => prepared.push(value), onTemplateFile: (...args) => reviews.push(args), onDownloadTemplate: (...args) => downloads.push(args), onCreateSalaryTemplate: () => setupClicks.push(true), ...extra }
  const different = (a, b) => !a || !b || a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]))
  const hooks = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial } },
    useId() { const i = cursor++; return slots[i] ||= `test-field-${i}` },
    useMemo(fn, deps) { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value },
    useCallback(fn, deps) { return hooks.useMemo(() => fn, deps) },
    useEffect(fn, deps) { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) { const old = slots[i]; slots[i] = { deps, cleanup: old?.cleanup }; effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = fn() }) } },
  }; hooks.useLayoutEffect = hooks.useEffect
  const previousWindow = globalThis.window, previousObserver = globalThis.ResizeObserver
  globalThis.window = { requestAnimationFrame: fn => { fn(); return 1 }, cancelAnimationFrame() {}, addEventListener() {}, removeEventListener() {} }
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  const exports = {}, parsedSheet = { name: 'Employees', headerRow: 1, headers: ['Employee Code', 'First Name', 'Basic'], rows: [['SYN001', 'Synthetic', '0']] }
  const mappings = (sheet, value) => Object.fromEntries(value.fields.flatMap(field => { const i = sheet.headers.indexOf(field.header); return i >= 0 ? [[field.code, i]] : field.code === 'SALARY_INPUT:11' ? [[field.code, 2]] : [] }))
  new Function('exports', 'require', compile(raw('components/SmartBulkUploadMapper.tsx')) + '\nexports.TemplatePanel=TemplateUploadPanel;exports.DropZone=FileDropZone;')(exports, name => {
    if (name === 'react') return hooks
    if (name === 'react/jsx-runtime') return jsx
    if (name === 'antd' || name === '@ant-design/icons') return new Proxy({}, { get: (_, key) => String(key) })
    if (name === '../utils/employeeSalaryImport') return salaryFields
    if (name === '../utils/importPreview') return { parseImportSourceSheets: async file => { parses.push(file); return [{ name: 'Employees', rows: [{ rowNumber: 1 }, { rowNumber: 2 }] }] }, selectImportHeader: () => parsedSheet }
    if (name === '../utils/smartBulkImport') return { autoMapBulkImportColumns: mappings, employeeCodeSourceColumns: () => [], bulkImportMappingColor: () => '#754cff', normalizeBulkImportHeader: value => value.toLowerCase(), inferEmployeeCodeDigits: () => 5, nextEmployeeCodePreview: () => 'SYN001', prepareMappedBulkImport: (file, sheet, definition, mappings, options) => ({ file, sheet, definition, mappings, options }) }
    if (name === '../utils/bulkImportSuggestions') return { bulkImportMappingEvidence: () => [], mergeBulkImportSuggestions: () => ({}), suggestBulkImportMappings: () => [] }
    return { default: name }
  })
  const render = next => { if (next) props = { ...props, ...next }; let iterations = 0; do { dirty = false; cursor = 0; effects = []; tree = exports.default(props); effects.forEach(fn => fn()); if (++iterations > 40) throw Error('Mapper did not settle') } while (dirty); return tree }
  const all = predicate => walk(tree, predicate)
  render()
  return { render, all, one: predicate => all(predicate)[0], text: () => text(tree), parses, downloads, reviews, prepared, setupClicks,
    source: () => all((_, node) => node.type?.name === 'SourceUploadPanel')[0], panel: () => all((_, node) => node.type?.name === 'TemplateUploadPanel')[0],
    button: id => all(p => p['data-testid'] === id)[0], salary: () => all(p => p['aria-label'] === 'Salary template for mapping')[0],
    mode(value) { all(p => p.role === 'tab' && p['aria-selected'] === false && text(p.children).includes(value))[0].onClick(); render() },
    panelTree() { return exports.TemplatePanel(this.panel()) }, panelButton() { return walk(this.panelTree(), p => p['data-testid'] === 'smart-bulk-selective-template-download')[0] },
    drop(props) { return exports.DropZone(props) },
    async flush() { for (let i = 0; i < 8; i++) { await Promise.resolve(); render() } },
    close() { slots.forEach(slot => slot?.cleanup?.()); globalThis.window = previousWindow; globalThis.ResizeObserver = previousObserver },
  }
}

test('no client salary template blocks insert/upsert file, drop, continue and download with a permission-provided setup action', async () => {
  for (const operation of ['insert', 'upsert']) {
    const view = mount({ initialOperation: operation, salaryTemplates: [], initialSalaryTemplateId: undefined })
    try {
      assert.match(view.text(), /Kindly add salary template first/); assert.equal(view.source().busy, true); assert.equal(view.button('smart-bulk-continue').disabled, true)
      view.source().onFile(new File(['synthetic'], 'file.xlsx')); await view.flush(); assert.equal(view.parses.length, 0)
      const dropped = [], zone = view.drop({ busy: true, onFile: file => dropped.push(file), testId: 'guarded-drop' })
      zone.props.onDrop({ preventDefault() {}, dataTransfer: { files: [new File(['synthetic'], 'file.xlsx')] } }); assert.deepEqual(dropped, [])
      view.button('smart-bulk-create-salary-template').onClick(); assert.equal(view.setupClicks.length, 1)
      view.mode('Use HRMS template'); assert.equal(view.panel().busy, true); assert.equal(view.panelButton().disabled, true)
      view.panelButton().onClick(); assert.equal(view.downloads.length, 0)
      view.panel().onFile(new File(['synthetic'], 'file.xlsx')); view.render(); assert.equal(view.button('smart-bulk-template-continue').disabled, true)
    } finally { view.close() }
  }
})

test('loading remains distinct from missing setup and a missing setup permission provides guidance without a setup button', () => {
  const loading = mount({ salaryTemplates: [], initialSalaryTemplateId: undefined, salaryLoading: true })
  try { assert.match(loading.text(), /Loading this client/); assert.doesNotMatch(loading.text(), /Kindly add/); assert.equal(loading.source().busy, true) } finally { loading.close() }
  const noPermission = mount({ salaryTemplates: [], initialSalaryTemplateId: undefined, onCreateSalaryTemplate: undefined })
  try { assert.match(noPermission.text(), /Kindly add/); assert.equal(noPermission.button('smart-bulk-create-salary-template'), undefined) } finally { noPermission.close() }
})

test('profile-only Update remains available without a salary template while new-hire paths remain blocked', async () => {
  const view = mount({ salaryTemplates: [], initialSalaryTemplateId: undefined, initialOperation: 'update' })
  try {
    assert.equal(view.source().busy, false); view.source().onFile(new File(['synthetic'], 'file.xlsx')); await view.flush()
    assert.equal(view.parses.length, 1); assert.equal(view.button('smart-bulk-continue').disabled, false)
    view.button('smart-bulk-continue').onClick(); await view.flush(); assert.equal(view.prepared.length, 1); assert.equal(view.prepared[0].options.employeeSalaryContext, undefined)
  } finally { view.close() }
})

test('HRMS-template mode uses selected monthly/daily inputs, excludes formulas, and downloads the exact chosen template context', async () => {
  const view = mount()
  try {
    view.mode('Use HRMS template')
    assert.deepEqual(view.panel().definition.fields.filter(field => field.code.startsWith('SALARY_INPUT:')).map(field => field.code), ['SALARY_INPUT:11', 'SALARY_INPUT:13'])
    assert.ok(view.panel().definition.fields.find(field => field.code === 'SALARY_INPUT:13').header.includes('Daily rate'))
    assert.equal(view.panel().definition.fields.some(field => field.code === 'SalaryJson'), false)
    assert.ok(view.panel().selectedFields.includes('SALARY_INPUT:11')); assert.ok(view.panel().selectedFields.includes('SALARY_INPUT:13'))
    view.panelButton().onClick(); assert.equal(view.downloads[0][2], '101'); assert.ok(view.downloads[0][1].includes('SALARY_INPUT:11'))
    const file = new File(['synthetic'], 'filled.xlsx'); view.panel().onFile(file); view.render()
    assert.equal(view.button('smart-bulk-template-continue').disabled, true, 'new employees need a reviewed effective date')
    view.one(p => p['aria-label'] === 'Salary effective from').onChange({ target: { value: '2026-10-01' } }); view.render()
    assert.equal(view.button('smart-bulk-template-continue').disabled, false)
    view.button('smart-bulk-template-continue').onClick(); await view.flush()
    assert.deepEqual(view.reviews[0], [file, 'insert', { templateId: '101', effectiveFrom: '2026-10-01' }])
  } finally { view.close() }
})

test('manual field deselections survive refreshed catalogues and template switches without losing ordinary profile choices', () => {
  const first = template(), second = template('102'), view = mount({ salaryTemplates: [first, second] })
  try {
    view.mode('Use HRMS template')
    view.panel().onSelectedFields(view.panel().selectedFields.filter(code => !['SALARY_INPUT:11', 'WorkEmail'].includes(code))); view.render()
    view.render({ salaryTemplates: [{ ...first, lines: [...first.lines] }, second] })
    assert.equal(view.panel().selectedFields.includes('SALARY_INPUT:11'), false)
    view.salary().onChange('102'); view.render(); assert.ok(view.panel().selectedFields.includes('SALARY_INPUT:14'))
    view.salary().onChange('101'); view.render()
    assert.equal(view.panel().selectedFields.includes('SALARY_INPUT:11'), false); assert.ok(view.panel().selectedFields.includes('SALARY_INPUT:13')); assert.equal(view.panel().selectedFields.includes('WorkEmail'), false)
  } finally { view.close() }
})

test('multiple templates require a choice and inactive or empty drafts cannot unlock new employee uploads', () => {
  const view = mount({ salaryTemplates: [template(), template('102')], initialSalaryTemplateId: undefined })
  try { assert.equal(view.salary().value, undefined); assert.equal(view.source().busy, true); view.salary().onChange('102'); view.render(); assert.equal(view.source().busy, false); view.mode('Use HRMS template'); view.panelButton().onClick(); assert.equal(view.downloads[0][2], '102') }
  finally { view.close() }
  const invalid = mount({ salaryTemplates: [{ ...template(), active: false }, { ...template('102'), lines: [] }], initialSalaryTemplateId: undefined })
  try { assert.match(invalid.text(), /Kindly add/); assert.equal(invalid.source().busy, true) } finally { invalid.close() }
})

test('scoped salary-template navigation overrides an old preference once, respects fixed/allowed clients, then permits ordinary switching', () => {
  const source = raw('components/SalaryTemplateDesigner.tsx'), ast = ts.createSourceFile('Designer.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const designer = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'SalaryTemplateDesigner')
  const desired = ['requestedClientId', 'initialClientApplied', '[chosenClientId, setChosenClientId]', 'clientId']
  const statements = designer.body.statements.filter(node => ts.isVariableStatement(node) && node.declarationList.declarations.some(decl => desired.includes(decl.name.getText(ast))))
  const effect = designer.body.statements.find(node => ts.isExpressionStatement(node) && node.expression.expression?.getText(ast) === 'useEffect' && node.getText(ast).includes('initialClientApplied.current'))
  assert.equal(statements.length, 4); assert.ok(effect)
  const code = compile(`function target({fixedClientId,initialClientId,clients}) {${statements.map(node => node.getText(ast)).join('\n')}\n${effect.getText(ast)}\nreturn {clientId,setChosenClientId};}`)
  let chosen = 20, reference = { current: 0 }, effects = []
  const dependencies = { useRef: () => reference, useSessionPreference: () => [chosen, value => { chosen = value }], useEffect: fn => effects.push(fn), session: { user: { id: 1 } }, idsFor: () => [], structure: { clientId: '' } }
  const target = new Function('deps', `const {${Object.keys(dependencies).join(',')}}=deps;${code};return target;`)(dependencies)
  const render = props => { effects = []; const value = target(props); effects.forEach(fn => fn()); return value }
  const props = { clients: [{ id: 7 }, { id: 20 }], initialClientId: 7 }
  assert.equal(render(props).clientId, 7); assert.equal(chosen, 7)
  chosen = 20; assert.equal(render(props).clientId, 20, 'query handoff does not lock the normal picker')
  assert.equal(render({ ...props, initialClientId: 999 }).clientId, 20, 'foreign client query is ignored')
  assert.equal(render({ ...props, fixedClientId: 20 }).clientId, 20, 'fixed login scope wins')
  reference = { current: 0 }; chosen = 0
  assert.equal(render({ ...props, clients: [] }).clientId, 0); assert.equal(render(props).clientId, 7, 'query applies once authorized client data arrives')
})
