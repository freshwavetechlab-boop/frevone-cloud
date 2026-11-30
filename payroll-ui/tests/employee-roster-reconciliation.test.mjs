import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const raw = file => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
const compile = file => ts.transpileModule(raw(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? ['children', 'message', 'description', 'footer', 'extra'].map(key => text(node.props[key])).join(' ') : ''
const walk = (node, predicate) => Array.isArray(node) ? node.flatMap(child => walk(child, predicate)) : node?.props ? [...(predicate(node.props, node) ? [node.props] : []), ...['children', 'message', 'description', 'footer', 'extra'].flatMap(key => walk(node.props[key], predicate))] : []
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes }); return { promise, resolve } }
function mount(file, initial, dependencies) {
  const slots = []; let cursor = 0, dirty = true, effects = [], tree, props = initial
  const differs = (a, b) => !a || !b || a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]))
  const react = {
    useState: initial => { const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial; return [slots[index], next => { const value = typeof next === 'function' ? next(slots[index]) : next; if (!Object.is(value, slots[index])) { slots[index] = value; dirty = true } }] },
    useRef: value => { const index = cursor++; return slots[index] ||= { current: value } },
    useEffect: (fn, deps) => { const index = cursor++; if (!slots[index] || differs(slots[index].deps, deps)) { const previous = slots[index]; slots[index] = { deps, cleanup: previous?.cleanup }; effects.push(() => { slots[index].cleanup?.(); slots[index].cleanup = fn() }) } },
  }
  const previousWindow = globalThis.window; globalThis.window = { requestAnimationFrame: fn => fn() }
  const exports = {}
  new Function('exports', 'require', compile(file))(exports, name => name === 'react' ? react : name === 'react/jsx-runtime' ? jsx : dependencies[name] || (name === 'antd' || name === '@ant-design/icons' ? new Proxy({}, { get: (_, key) => key === 'Form' ? { Item: 'FormItem' } : String(key) }) : { default: name }))
  const render = next => { if (next) props = { ...props, ...next }; let count = 0; do { dirty = false; cursor = 0; effects = []; tree = exports.default(props); effects.forEach(fn => fn()); if (++count > 30) throw Error('Hook fixture did not settle') } while (dirty); return tree }
  render()
  return { render, all: predicate => walk(tree, predicate), one: predicate => walk(tree, predicate)[0], text: () => text(tree),
    async flush() { for (let i = 0; i < 10; i++) { await Promise.resolve(); render() } }, close() { slots.forEach(slot => slot?.cleanup?.()); globalThis.window = previousWindow } }
}

const originalFile = () => new File(['synthetic'], 'client-list.xlsx')
function reply(request, patch = {}) {
  const missing = request.completeRoster ? [{ id: 3, employeeCode: 'SYN003', name: 'Missing employee' }] : []
  return { ok: true, error: '', status: 200, data: { clientId: request.clientId, asOfDate: request.asOfDate, completeRoster: request.completeRoster,
    previewToken: 'proof-current', expiresAtUtc: '2099-01-01', rosterHash: 'full-client-hash', canResign: request.completeRoster,
    importReview: { reviewToken: 'import-current', totalRows: 2, rows: [], requiresConfirmation: true, canImport: true, errors: [] },
    rows: [{ sheet: 'Employees', rowNumber: 2, classification: 'Existing', employeeId: 1, employeeCode: 'SYN001', employeeName: 'Existing employee', reasons: ['Existing code'] }, { sheet: 'Employees', rowNumber: 3, classification: 'New', employeeCode: 'SYN004', employeeName: 'New employee', reasons: [] }], missingEmployees: missing,
    counts: { existing: 1, new: 1, returning: 0, conflicts: 0, missing: missing.length }, codeResolutions: [], errors: [], ...patch } }
}
function roster(responder = request => reply(request), extra = {}) {
  const requests = [], imports = [], rehires = [], exports = [], edits = [], listeners = [], resolved = [], file = originalFile()
  const view = mount('components/EmployeeRosterReconciliation.tsx', { clientId: 7, clientName: 'Synthetic client', file, open: true, codePrefix: 'SYN', onClose() {}, onChanged() {}, onReviewImport: (...args) => imports.push(args), onRehire: id => rehires.push(id), onExportAll: () => exports.push(true), onEditUpload: value => edits.push(value), ...extra }, {
    '../services/employeeRosterReconciliationService': { previewEmployeeRoster: async (request, options) => { requests.push({ request, options }); return responder(request, requests.length) } },
    '../services/employeeMasterChanges': { onEmployeeMasterSaved: (_, callback) => { listeners.push(callback); return () => {} } },
    '../utils/employeeRosterReconciliation': { applyRosterEmployeeCodes: async (source, resolutions) => { const next = new File(['resolved'], 'resolved.xlsx'); resolved.push({ source, resolutions, next }); return next } },
  })
  return Object.assign(view, { requests, imports, rehires, exports, edits, listeners, resolved, file,
    click(id) { const button = this.one(p => p['data-testid'] === id); assert.ok(button, id); assert.equal(!!button.disabled, false, `${id} enabled`); button.onClick(); this.render() },
    table() { return this.one(p => p.title === 'Client list comparison' && p.columns) },
    full(checked) { this.one(p => p['data-testid'] === 'roster-full-list').onChange({ target: { checked } }); this.render() },
  })
}

test('code recovery/generation rewrites once, re-previews the exact final file, and only explicit review opens the normal import path', async () => {
  const view = roster((request, call) => reply(request, call === 1 ? { codeResolutions: [{ sheet: 'Employees', rowNumber: 3, employeeCode: 'SYN004', kind: 'Generated' }] } : { importReview: { reviewToken: 'final-file-token', rows: [], totalRows: 2, canImport: true } }))
  try {
    await view.flush(); assert.equal(view.requests.length, 2); assert.equal(view.resolved.length, 1)
    assert.equal(view.requests[1].request.file, view.resolved[0].next)
    assert.equal(view.imports.length, 0)
    view.click('roster-review-import')
    assert.equal(view.imports[0][0], view.resolved[0].next); assert.equal(view.imports[0][1].reviewToken, 'final-file-token')
    assert.match(view.text(), /1 new codes generated/)
    view.listeners[0](); await view.flush()
    assert.equal(view.requests.at(-1).request.file, view.resolved[0].next, 'post-import refresh keeps canonical resolved codes')
    assert.equal(view.imports.length, 1, 'roster refresh does not import or resign automatically')
  } finally { view.close() }
})

test('clickable cards filter the displayed comparison, full-list confirmation gates missing selection, and resignation always gets a fresh proof', async () => {
  const view = roster((request, count) => reply(request, { previewToken: `proof-${count}` }))
  try {
    await view.flush(); assert.equal(view.one(p => p['data-testid'] === 'roster-resign-missing').disabled, true)
    view.full(true); await view.flush(); view.click('roster-category-missing')
    assert.deepEqual(view.table().rows.map(row => row.employeeId), [3])
    assert.equal(view.table().actions, undefined, 'missing rows do not reserve an empty fixed Actions column')
    view.table().rowSelection.onChange(['missing:3']); view.render()
    assert.equal(view.one(p => p['data-testid'] === 'roster-resign-missing').disabled, false)
    view.click('roster-resign-missing'); await view.flush()
    const action = view.one(p => p.rosterPreviewToken)
    assert.equal(action.rosterPreviewToken, 'proof-3'); assert.deepEqual(action.employees, [{ id: 3, employeeCode: 'SYN003', name: 'Missing employee' }])
    assert.equal(view.requests.length, 3); assert.equal(view.imports.length, 0)
  } finally { view.close() }
})

test('identity review can suspend and restore the comparison without resetting the resolved file, full-list declaration or missing selection', async () => {
  const view = roster((request, call) => reply(request, call === 1 ? { codeResolutions: [{ sheet: 'Employees', rowNumber: 3, employeeCode: 'SYN004', kind: 'Generated' }] } : {}))
  try {
    await view.flush(); view.full(true); await view.flush(); view.click('roster-category-missing')
    view.table().rowSelection.onChange(['missing:3']); view.render()
    const requests = view.requests.length
    view.render({ open: false }); await view.flush()
    view.render({ open: true }); await view.flush()
    assert.equal(view.requests.length, requests, 'opening identity review is navigation, not a new comparison')
    assert.equal(view.one(p => p['data-testid'] === 'roster-full-list').checked, true)
    assert.deepEqual(view.table().rowSelection.selectedRowKeys, ['missing:3'])
    assert.match(view.text(), /1 new codes generated/)
    view.click('roster-review-import')
    assert.equal(view.imports[0][0], view.resolved[0].next, 'the canonical code-resolved workbook survives navigation')
  } finally { view.close() }
})

test('server canResign, changed missing identities and changed dates block exits without disabling identity review', async () => {
  const view = roster((request, count) => reply(request, count === 3 ? { missingEmployees: [], counts: { existing: 1, new: 1, returning: 0, conflicts: 0, missing: 0 } } : {}))
  try {
    await view.flush(); view.full(true); await view.flush()
    view.table().rowSelection.onChange(['missing:3']); view.render(); view.click('roster-resign-missing'); await view.flush()
    assert.equal(view.one(p => p.rosterPreviewToken), undefined); assert.match(view.text(), /client list changed/)
    view.one(p => p['aria-label'] === 'Client list as of date').onChange({ target: { value: '2020-01-01' } }); view.render()
    assert.equal(view.one(p => p['data-testid'] === 'roster-review-import').disabled, true)
    assert.equal(view.one(p => p['data-testid'] === 'roster-resign-missing').disabled, true)
  } finally { view.close() }
  const blocked = roster(request => reply(request, { canResign: false, errors: ['Resolve identity conflicts before resignation.'], rows: [{ sheet: 'Employees', rowNumber: 2, classification: 'Conflict', employeeCode: 'SYN001', employeeName: 'Conflict employee', reasons: ['Compare two employee targets'] }], counts: { existing: 0, new: 0, returning: 0, conflicts: 1, missing: 1 } }))
  try {
    await blocked.flush(); blocked.full(true); await blocked.flush(); blocked.table().rowSelection.onChange(['missing:3']); blocked.render()
    assert.equal(blocked.one(p => p['data-testid'] === 'roster-resign-missing').disabled, true)
    blocked.click('roster-review-import'); assert.equal(blocked.imports.length, 1, 'identity errors remain reviewable')
  } finally { blocked.close() }
})

test('a returning inactive employee is reviewed for Rehire, never sent as a new import automatically', async () => {
  const view = roster(request => reply(request, { rows: [{ sheet: 'Employees', rowNumber: 2, classification: 'Returning', employeeId: 8, employeeCode: 'SYN008', employeeName: 'Returning employee', reasons: ['Use the dated Rehire action'] }], counts: { existing: 0, new: 0, returning: 1, conflicts: 0, missing: 0 }, canResign: false }))
  try {
    await view.flush(); view.click('roster-category-returning')
    const row = view.table().rows[0], action = view.table().actions(row)
    action.props.onClick(); assert.deepEqual(view.rehires, [8]); assert.equal(view.imports.length, 0)
    assert.equal(view.one(p => p['data-testid'] === 'roster-review-import').disabled, true)
  } finally { view.close() }
})

test('stale client/file replies are discarded and a new file never inherits the prior full-list declaration', async () => {
  const pending = deferred(), view = roster((request, count) => count === 1 ? pending.promise : reply(request))
  try {
    const previous = view.requests[0]
    view.render({ clientId: 9, file: originalFile() }); await view.flush()
    pending.resolve(reply(previous.request, { rows: [{ sheet: 'Employees', rowNumber: 2, classification: 'New', employeeCode: 'OLD', employeeName: 'Stale employee' }] })); await view.flush()
    assert.equal(previous.options.signal.aborted, true); assert.doesNotMatch(view.text(), /Stale employee/)
    view.full(true); await view.flush(); view.render({ file: originalFile() }); await view.flush()
    assert.equal(view.one(p => p['data-testid'] === 'roster-full-list').checked, false)
    assert.equal(view.requests.at(-1).request.completeRoster, false)
  } finally { view.close() }
})

test('a second code-resolution response fails closed instead of importing a token for a different file', async () => {
  const view = roster(request => reply(request, { codeResolutions: [{ sheet: 'Employees', rowNumber: 2, employeeCode: 'SYN009', kind: 'Generated' }] }))
  try { await view.flush(); assert.equal(view.requests.length, 2); assert.match(view.text(), /review changed again/); assert.equal(view.one(p => p['data-testid'] === 'roster-review-import').disabled, true) }
  finally { view.close() }
})

test('resignation suggestions use exact paid cycle proof and reconciliation saves go only to the proof endpoint with the chosen IDs', async () => {
  const calls = [], saved = [], pending = deferred()
  const view = mount('components/EmployeeResignationAction.tsx', { clientId: 7, employees: [{ id: 3, employeeCode: 'SYN003', name: 'Missing employee' }], open: true, hideTrigger: true, rosterPreviewToken: 'fresh-proof', onSaved: () => saved.push(true) }, {
    '../services/apiClient': { postJson: async (url, body) => { calls.push({ url, body }); return url.endsWith('/resignation-defaults') ? { ok: true, data: [{ employeeId: 3, lastPayrollMonth: '2026-10', lastWorkingDate: '2026-10-25', defaultSource: 'PaidPolicyCycle', reviewMessage: 'Saved paid cycle ends on 25 October.', cycleStart: '2026-09-26', cycleEnd: '2026-10-25' }] } : pending.promise } },
  })
  try {
    await view.flush(); assert.equal(view.one(p => p['aria-label'] === 'Last working date').value, '2026-10-25')
    assert.match(view.text(), /2026-09-26.*2026-10-25/)
    const modal = view.one(p => p.okText === 'Confirm resignation'); modal.onOk(); modal.onOk()
    assert.equal(calls.length, 2); assert.equal(calls[1].url, '/api/employees/roster-reconciliation/resign')
    assert.equal(calls[1].body.previewToken, 'fresh-proof'); assert.deepEqual(calls[1].body.employeeIds, [3]); assert.equal(calls[1].body.lastWorkingDates[3], '2026-10-25')
    pending.resolve({ ok: true }); await view.flush(); assert.equal(saved.length, 1)
  } finally { view.close() }
})

test('unverified calendar or legacy resignation dates stay blank and require a manually reviewed date', async () => {
  for (const defaultSource of ['ManualReview', undefined]) {
    const view = mount('components/EmployeeResignationAction.tsx', { clientId: 7, employees: [{ id: 3, employeeCode: 'SYN003', name: 'Employee' }], open: true, onSaved() {} }, { '../services/apiClient': { postJson: async () => ({ ok: true, data: [{ employeeId: 3, lastPayrollMonth: '2026-10', lastWorkingDate: '2026-10-31', defaultSource }] }) } })
    try {
      await view.flush(); assert.equal(view.one(p => p['aria-label'] === 'Last working date').value, '')
      assert.equal(view.one(p => p.okText === 'Confirm resignation').okButtonProps.disabled, true)
      view.one(p => p['aria-label'] === 'Last working date').onChange({ target: { value: '2026-10-26' } }); view.render()
      assert.equal(view.one(p => p.okText === 'Confirm resignation').okButtonProps.disabled, false)
    } finally { view.close() }
  }
})

test('more than 1,000 selected missing employees stay selected but require a smaller explicit resignation batch', async () => {
  const missingEmployees = Array.from({ length: 1001 }, (_, i) => ({ id: i + 10, employeeCode: `SYN${i + 10}`, name: `Missing ${i}` }))
  const view = roster(request => reply(request, { missingEmployees, counts: { existing: 1, new: 1, returning: 0, conflicts: 0, missing: 1001 } }))
  try {
    await view.flush(); view.full(true); await view.flush(); view.click('roster-category-missing')
    view.one(p => p.children === 'Select all missing').onClick(); view.render()
    assert.equal(view.table().rowSelection.selectedRowKeys.length, 1001)
    assert.equal(view.one(p => p['data-testid'] === 'roster-resign-missing').disabled, true)
    assert.match(view.text(), /up to 1,000/)
  } finally { view.close() }
})

const pageAst = ts.createSourceFile('EmployeePage.tsx', raw('pages/EmployeePage.tsx'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const page = pageAst.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'EmployeePage')
const pageArrow = name => page.body.statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations]).find(node => ts.isIdentifier(node.name) && node.name.text === name).initializer.getText(pageAst)
function expression(source, dependencies) {
  const output = ts.transpileModule(`const target=${source};`, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
  return new Function('deps', `const {${Object.keys(dependencies).join(',')}}=deps;${output};return target;`)(dependencies)
}

test('resolving duplicate rows preserves reconciliation purpose through the actual EmployeePage confirmation handler', async () => {
  for (const reconcile of [true, false]) {
    const sheet = { name: 'Employees', headers: ['Employee Code', 'First Name'], rows: [['SYN001', 'First'], ['SYN001', 'Repeated']] }
    const employeePreviewSource = { sheets: [sheet], clientId: 7, fileName: 'synthetic.xlsx', operation: 'upsert', reconcile }
    let nextSource, nextPreview; const parsed = { headers: sheet.headers, rows: [sheet.rows[0]], issues: [], sheets: [{ ...sheet, rows: [sheet.rows[0]] }], sourceSheets: [{ ...sheet, rows: [sheet.rows[0]] }] }
    const resolve = expression(pageArrow('resolveEmployeeDuplicates'), { employeePreviewSource, resolveDuplicateEmployeeSheets: sheets => sheets, buildXlsxBlob: () => new Blob(['synthetic']), parseEmployeePreviewData: async (_, __, allowBlank) => { assert.equal(allowBlank, reconcile); return parsed }, mappedPreviewColumns: {}, setPreview: value => { nextPreview = value }, setEmployeePreviewSource: value => { nextSource = value } })
    await resolve('skip', 'Employees', { sheets: [sheet] }); assert.equal(nextSource.reconcile, reconcile)
    const rosterFiles = [], imports = [], file = originalFile()
    const confirm = expression(pageArrow('confirmEmployeePreview'), { employeePreviewSource: nextSource, currentClientFilter: { current: 7 }, dataScope: 'auth-scope', setPreviewImporting() {}, setPreview() {}, setEmployeePreviewSource() {}, emptyBulkUploadPreview: {}, employeePreviewFile: () => file, setRosterFile: value => rosterFiles.push(value), reviewEmployeeImportIdentity: (...args) => imports.push(args) })
    await confirm(nextPreview)
    assert.equal(rosterFiles.length, reconcile ? 1 : 0); assert.equal(imports.length, reconcile ? 0 : 1)
    if (reconcile) assert.equal(rosterFiles[0].file, file)
  }
})

test('the actual Bulk tools handler starts reconciliation in Upsert and full export ignores directory filters', () => {
  const actions = [], handler = expression(pageArrow('openSalaryTools'), { clientFilter: 7, currentClientFilter: { current: 7 }, dataScope: 'scope', currentDataScope: { current: 'scope' }, notify() {}, setAssignmentIds() {}, setAssignmentClient() {}, setReconcileUpload: value => actions.push(['reconcile', value]), setBulkOperation: value => actions.push(['mode', value]), setBulkMapperOpen: value => actions.push(['open', value]), setBulkSalaryLoading() {}, editorReferences: async () => ({}) })
  handler('reconcile', [{ id: 1, clientId: 7, isActive: true }])
  assert.deepEqual(actions, [['reconcile', true], ['mode', 'upsert'], ['open', true]])
  const nodes = []; const visit = node => { nodes.push(node); ts.forEachChild(node, visit) }; visit(pageAst)
  const component = nodes.filter(ts.isJsxSelfClosingElement).find(node => node.tagName.getText(pageAst) === 'EmployeeRosterReconciliation')
  const onExport = component.attributes.properties.find(prop => prop.name?.text === 'onExportAll').initializer.expression
  const employees = [{ id: 1, clientId: 7, visible: true }, { id: 2, clientId: 7, visible: false }, { id: 3, clientId: 9, visible: true }], exported = []
  expression(onExport.getText(pageAst), { employees, clientFilter: 7, exportEmployees: rows => exported.push(rows) })()
  assert.deepEqual(exported[0].map(row => row.id), [1, 2], 'full authorized client data, including hidden rows')
})

test('code resolution changes only proven code cells and preserves salary zeros, decimal strings and other worksheets', async () => {
  const sheets = [{ name: 'Employees', headers: ['Employee Code', 'First Name', 'BASIC', 'ALLOWANCE'], rows: [['', 'New', '0', '123.4567'], ['SYN001', 'Existing', '9000', '0']] }, { name: 'References', headers: ['Type', 'Value'], rows: [['Client', 'Synthetic']] }]
  let written
  const output = {}
  new Function('exports', 'require', compile('utils/employeeRosterReconciliation.ts'))(output, name => name === './importPreview' ? { parseImportPreviewSheets: async () => structuredClone(sheets) } : name === './employeePreviewCodes' ? { employeeCodeColumn: headers => headers.indexOf('Employee Code') } : { buildXlsxBlob: value => { written = value; return new Blob(['synthetic']) } })
  const file = originalFile(), resolved = await output.applyRosterEmployeeCodes(file, [{ sheet: 'Employees', rowNumber: 2, employeeCode: 'SYN004', kind: 'Generated' }])
  assert.notEqual(resolved, file); assert.deepEqual(written[0].rows[1], ['SYN004', 'New', '0', '123.4567']); assert.deepEqual(written[0].rows[2], sheets[0].rows[1]); assert.deepEqual(written[1].rows, [sheets[1].headers, ...sheets[1].rows])
  assert.equal(sheets[0].rows[0][0], '')
  await assert.rejects(() => output.applyRosterEmployeeCodes(file, [{ sheet: 'Employees', rowNumber: 3, employeeCode: 'WRONG', kind: 'Generated' }]), /cannot be replaced/)
  await assert.rejects(() => output.applyRosterEmployeeCodes(file, [{ sheet: 'Other', rowNumber: 2, employeeCode: 'SYN004', kind: 'Generated' }]), /no longer match/)
})

test('the preview service sends only multipart scoped comparison data and retains actionable 422 rows', async () => {
  const calls = [], output = {}, file = originalFile(), expected = reply({ clientId: 7, asOfDate: '2026-10-25', completeRoster: false }).data
  new Function('exports', 'require', compile('services/employeeRosterReconciliationService.ts'))(output, () => ({ apiRequest: async (path, options) => { calls.push({ path, options }); return { ok: false, status: 422, json: async () => expected } } }))
  const result = await output.previewEmployeeRoster({ clientId: 7, file, asOfDate: '2026-10-25', completeRoster: false, codePrefix: ' SYN ' })
  assert.equal(result.ok, true); assert.equal(result.data, expected)
  assert.equal(calls[0].path, '/api/employees/roster-reconciliation/preview'); assert.equal(calls[0].options.method, 'POST')
  const body = calls[0].options.body; assert.equal(body.get('clientId'), '7'); assert.equal(body.get('completeRoster'), 'false'); assert.equal(body.get('codePrefix'), 'SYN'); assert.equal(body.get('file'), file)
  assert.equal(calls.length, 1)
})
