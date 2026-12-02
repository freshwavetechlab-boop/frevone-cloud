import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import * as react from 'react'
import ts from 'typescript'

function load(file, imports) {
  const result = {}
  const source = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  new Function('exports', 'require', source)(result, name => { assert.ok(name in imports, name); return imports[name] })
  return result
}

const amounts = load('../src/utils/employeeCtc.ts', {})
const mapping = load('../src/utils/smartBulkImport.ts', { './employeeCtc': amounts, './xlsx': {} })
const helpers = load('../src/utils/bulkImportSuggestions.ts', { './smartBulkImport': mapping })
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
const ok = suggestions => ({ ok: true, status: 200, error: '', data: { suggestions, method: 'ai', model: 'Configured model', message: 'Review before importing.' } })
const aiDepartment = { targetCode: 'Department', columnIndex: 3, confidence: .99, reason: 'Matching heading' }
const field = (code, header, required = false) => ({ code, header, label: header, group: 'Identity', type: 'text', required })
const definition = { moduleCode: 'EMPLOYEE', moduleLabel: 'Employees', fields: [field('EmployeeCode', 'Employee Code', true), field('WorkEmail', 'Email'), field('Mobile', 'Mobile'), field('Department', 'Department')] }
const source = () => ({ name: 'People', headers: ['Employee Code', 'Email', 'Mobile', 'Department'], body: [['SYN1', 'synthetic@example.test', '9000000042', 'Synthetic department']], rows: [{ rowNumber: 1 }, { rowNumber: 2 }] })

function mount(options = {}) {
  const slots = [], aiCalls = [], prepared = []
  let cursor = 0, effects = [], output, dirty = false
  const same = (left, right) => left?.length === right?.length && left.every((value, index) => Object.is(value, right[index]))
  const hooks = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = { value: typeof initial === 'function' ? initial() : initial }; return [slots[i].value, next => { slots[i].value = typeof next === 'function' ? next(slots[i].value) : next; dirty = true }] },
    useRef(initial) { const i = cursor++; if (!(i in slots)) slots[i] = { value: { current: initial } }; return slots[i].value },
    useId() { return `test-field-${cursor++}` },
    useMemo(build, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { deps, value: build() }; return slots[i].value },
    useCallback(callback, deps) { return hooks.useMemo(() => callback, deps) },
    useEffect(effect, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) { const cleanup = slots[i]?.cleanup; slots[i] = { deps }; effects.push(() => { cleanup?.(); slots[i].cleanup = effect() }) } },
    useLayoutEffect() { cursor++ },
  }
  const antd = Object.fromEntries(['Alert', 'Button', 'Checkbox', 'Drawer', 'Empty', 'Input', 'Select', 'Space', 'Tag'].map(name => [name, name]))
  const model = load('../src/components/SmartBulkUploadMapper.tsx', {
    react: hooks, 'react/jsx-runtime': jsx, antd,
    '@ant-design/icons': new Proxy({}, { get: (_, key) => String(key) }),
    '../utils/importPreview': { parseImportSourceSheets: async () => [source(), { ...source(), name: 'Other' }], selectImportHeader: (sheet, headerRow) => ({ name: sheet.name, headers: [...sheet.headers], rows: sheet.body, headerRow }) },
    './SmartBulkSourcePreview': { __esModule: true, default: 'WorkingPreview' }, './EmployeeCodeGeneration': { __esModule: true, default: 'EmployeeCodeGeneration' },
    '../utils/employeeSalaryImport': { employeeSalaryInputFields: () => [] },
    '../utils/smartBulkImport': { ...mapping, autoMapBulkImportColumns: () => ({ EmployeeCode: 0 }), prepareMappedBulkImport: (...args) => args },
    '../utils/bulkImportSuggestions': { ...helpers, suggestBulkImportMappings: () => [{ targetCode: 'WorkEmail', columnIndex: 1, confidence: 1, reason: 'Header match' }] },
    '../services/employeeBulkMappingService': { suggestEmployeeBulkMapping: (clientId, request, signal) => { const pending = deferred(); aiCalls.push({ clientId, request, signal, ...pending }); return pending.promise } },
    './EmployeeSalaryColumnPicker': { PayrollSalaryColumnPicker: 'PayrollSalaryColumnPicker' },
    './SmartBulkUploadMapper.css': {},
  }).default
  let props = { open: true, definition, clientId: 42, clientCode: 'SYN', existingEmployeeCodes: ['SYN1'], salaryTemplates: [], salaryComponents: [], salaryLoading: false, initialOperation: 'update', onCancel() {}, onPrepared: result => prepared.push(result), ...options }
  const render = () => {
    dirty = true
    for (let attempt = 0; dirty && attempt < 30; attempt++) { dirty = false; cursor = 0; effects = []; output = model(props); effects.forEach(effect => effect()) }
    assert.equal(dirty, false, 'component settles')
  }
  const find = predicate => { const results = []; const walk = value => { if (Array.isArray(value)) value.forEach(walk); else if (react.isValidElement(value)) { if (predicate(value)) results.push(value); Object.values(value.props).forEach(walk) } }; walk(output); return results }
  const control = id => find(node => node.props['data-testid'] === id)[0]?.props
  const preview = () => find(node => node.type === 'WorkingPreview')[0]?.props
  const settle = async () => { for (let i = 0; i < 3; i++) { await new Promise(resolve => setImmediate(resolve)); render() } }
  render()
  return { render, settle, control, preview, aiCalls, prepared, find,
    props: next => { props = { ...props, ...next }; render() },
    async file() { const panel = find(node => node.type?.name === 'SourceUploadPanel')[0]; await panel.props.onFile(new File(['synthetic'], 'synthetic.xlsx')); await settle() },
  }
}

test('working preview shares the suggestion action, stages header matches then active-model suggestions without importing or sending row values', async () => {
  const host = mount(); await host.file()
  assert.equal(host.preview().suggestionControls.props['data-testid'], 'smart-bulk-suggest-mapping')
  host.control('smart-bulk-suggest-mapping').onClick(); host.render()
  assert.deepEqual(host.preview().mappings, { EmployeeCode: 0, WorkEmail: 1 })
  assert.equal(host.aiCalls.length, 1)
  const request = host.aiCalls[0]
  assert.equal(request.clientId, 42)
  assert.equal(request.request.columns.length, 4)
  const serialized = JSON.stringify(request.request)
  for (const privateValue of ['SYN1', 'synthetic@example.test', '9000000042', 'Synthetic department']) assert.ok(!serialized.includes(privateValue))
  assert.deepEqual(request.request.currentMappings, [{ targetCode: 'EmployeeCode', columnIndex: 0 }, { targetCode: 'WorkEmail', columnIndex: 1 }])
  assert.equal(host.control('smart-bulk-continue').disabled, true)
  assert.equal(host.prepared.length, 0)
  request.resolve(ok([aiDepartment])); await host.settle()
  assert.deepEqual(host.preview().mappings, { EmployeeCode: 0, WorkEmail: 1, Department: 3 })
  assert.ok(host.preview().suggestedTargets.has('WorkEmail') && host.preview().suggestedTargets.has('Department'))
  assert.match(host.control('smart-bulk-suggestion-status').children[0].props.children[0].props.children, /Configured model/)
  assert.equal(host.control('smart-bulk-continue').disabled, false)
  assert.equal(host.prepared.length, 0)
})

test('manual mapping cancels a pending model request and manual unmapping survives later local and AI suggestions', async () => {
  const host = mount(); await host.file()
  host.control('smart-bulk-suggest-mapping').onClick(); host.render()
  host.preview().onMap(2, 'Mobile'); host.render()
  assert.equal(host.aiCalls[0].signal.aborted, true)
  host.aiCalls[0].resolve(ok([aiDepartment])); await host.settle()
  assert.deepEqual(host.preview().mappings, { EmployeeCode: 0, WorkEmail: 1, Mobile: 2 })
  host.preview().onUnmapSource(1); host.render()
  host.control('smart-bulk-suggest-mapping').onClick(); host.render()
  assert.equal(host.preview().mappings.WorkEmail, undefined)
  host.aiCalls[1].resolve(ok([{ targetCode: 'WorkEmail', columnIndex: 1, confidence: 1, reason: 'Heading' }, aiDepartment])); await host.settle()
  assert.deepEqual(host.preview().mappings, { EmployeeCode: 0, Mobile: 2, Department: 3 })
})

test('late AI responses cannot cross file, sheet, header, client, mode or closed-dialog contexts', async () => {
  for (const mutate of [
    async host => host.file(),
    async host => host.find(node => node.props['aria-label'] === 'Worksheet')[0].props.onChange(1),
    async host => host.control('smart-bulk-preview-header-row').onChange(2),
    async host => host.props({ clientId: 99 }),
    async host => host.find(node => node.props.options?.some(option => option.value === 'upsert'))[0].props.onChange('insert'),
    async host => host.find(node => node.props.role === 'tab' && node.props['aria-selected'] === false)[0].props.onClick(),
    async host => host.props({ open: false }),
  ]) {
    const host = mount(); await host.file()
    host.control('smart-bulk-suggest-mapping').onClick(); host.render()
    await mutate(host); host.render()
    assert.equal(host.aiCalls[0].signal.aborted, true)
    host.aiCalls[0].resolve(ok([aiDepartment])); await host.settle()
    assert.equal(host.preview()?.mappings.Department, undefined)
    assert.equal(host.prepared.length, 0)
  }
})

test('failed or cancelled AI keeps local suggestions available for explicit mapped-data review', async () => {
  const failed = mount(); await failed.file()
  failed.control('smart-bulk-suggest-mapping').onClick(); failed.render()
  failed.aiCalls[0].resolve({ ok: false, status: 503, error: 'Configured AI unavailable.', data: null }); await failed.settle()
  assert.deepEqual(failed.preview().mappings, { EmployeeCode: 0, WorkEmail: 1 })
  assert.equal(failed.control('smart-bulk-continue').disabled, false)
  assert.match(failed.control('smart-bulk-suggestion-status').children[0].props.children[0].props.children, /unavailable/)
  const cancelled = mount(); await cancelled.file()
  cancelled.control('smart-bulk-suggest-mapping').onClick(); cancelled.render()
  cancelled.control('smart-bulk-cancel-ai-mapping').onClick(); cancelled.render()
  assert.equal(cancelled.aiCalls[0].signal.aborted, true)
  cancelled.aiCalls[0].resolve(ok([aiDepartment])); await cancelled.settle()
  assert.deepEqual(cancelled.preview().mappings, { EmployeeCode: 0, WorkEmail: 1 })
  assert.equal(cancelled.control('smart-bulk-continue').disabled, false)
})

test('salary-template and name-split changes invalidate in-flight mapping evidence', async () => {
  const host = mount({ salaryTemplates: [{ id: 11, name: 'First template', active: true, lines: [] }, { id: 12, name: 'Second template', active: true, lines: [] }] })
  await host.file()
  const picker = () => host.find(node => node.props['aria-label'] === 'Salary template for mapping')[0].props
  picker().onChange('11'); host.render()
  host.control('smart-bulk-suggest-mapping').onClick(); host.render()
  assert.equal(host.aiCalls[0].request.salaryTemplateId, '11')
  picker().onChange('12'); host.render()
  assert.equal(host.aiCalls[0].signal.aborted, true)
  host.aiCalls[0].resolve(ok([aiDepartment])); await host.settle()
  assert.equal(host.preview().mappings.Department, undefined)

  host.control('smart-bulk-suggest-mapping').onClick(); host.render()
  host.preview().onSplitColumn(3, 'last-token'); host.render()
  assert.ok(host.preview().split)
  assert.equal(host.aiCalls[1].signal.aborted, true)
  host.aiCalls[1].resolve(ok([aiDepartment])); await host.settle()
  assert.equal(host.preview().mappings.Department, undefined)
  host.control('smart-bulk-suggest-mapping').onClick(); host.render()
  host.preview().onSplitStrategyChange('first-token'); host.render()
  assert.equal(host.aiCalls[2].signal.aborted, true)
  host.aiCalls[2].resolve(ok([aiDepartment])); await host.settle()
  host.control('smart-bulk-suggest-mapping').onClick(); host.render()
  host.preview().onUndoSplit(); host.render()
  assert.equal(host.aiCalls[3].signal.aborted, true)
  host.aiCalls[3].resolve(ok([aiDepartment])); await host.settle()
  assert.equal(host.preview().split, undefined)
  assert.equal(host.preview().mappings.Department, undefined)
})

test('suggestion service uses the scoped quiet endpoint and rejects malformed model responses', async () => {
  const calls = []
  let response = ok([{ ...aiDepartment, columnIndex: 0 }])
  const service = load('../src/services/employeeBulkMappingService.ts', { './apiClient': { postJson: async (...args) => { calls.push(args); return response } } })
  const signal = new AbortController().signal, request = { columns: [{ columnIndex: 0, sourceHeader: 'Department', hasText: true }] }
  assert.equal((await service.suggestEmployeeBulkMapping(42, request, signal)).ok, true)
  assert.equal(calls[0][0], '/api/employees/suggest-mapping?clientId=42')
  assert.equal(calls[0][3].signal, signal)
  assert.equal(calls[0][3].loader, false)
  assert.equal(calls[0][3].toast, false)
  response = { ...ok([]), data: { suggestions: [{ ...aiDepartment, confidence: 22 }], method: 'ai', model: 'Configured model', message: '' } }
  assert.equal((await service.suggestEmployeeBulkMapping(42, request, signal)).ok, false)
  assert.equal((await service.suggestEmployeeBulkMapping(0, request, signal)).status, 400)
  assert.equal(calls.length, 2)
})
