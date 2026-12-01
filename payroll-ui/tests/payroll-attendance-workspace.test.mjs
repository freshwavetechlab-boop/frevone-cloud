import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const compile = path => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const utilities = {}
new Function('exports', compile('../src/utils/payrollLocationAttendance.ts'))(utilities)
const locationSource = compile('../src/components/PayrollLocationAttendance.tsx')
const pageSource = compile('../src/pages/PayrollAttendancePage.tsx')
const monthlySource = compile('../src/components/MonthlyAttendanceInputs.tsx')
const monthlyImportUtilities = {}
new Function('exports', compile('../src/utils/monthlyAttendanceImport.ts'))(monthlyImportUtilities)
const monthlyWorkbookUtilities = {}
new Function('exports', compile('../src/utils/monthlyAttendanceWorkbook.ts'))(monthlyWorkbookUtilities)
const navigationUtilities = {}
new Function('exports', compile('../src/utils/payrollAttendanceNavigation.ts'))(navigationUtilities)
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }

// Exercise the actual hook effects, rendered controls and save payloads without
// starting the UI/API or writing employee/attendance data.
function mount(source, initialProps, dependencies) {
  const slots = []; let cursor = 0, tree, dirty = true, effects = [], props = initialProps
  const changed = (a, b) => !a || !b || a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]))
  const react = {
    useState: initial => { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useRef: initial => { const i = cursor++; return slots[i] ||= { current: initial } },
    useMemo: (build, deps) => { const i = cursor++; if (!slots[i] || changed(slots[i].deps, deps)) slots[i] = { deps, value: build() }; return slots[i].value },
    useEffect: (effect, deps) => { const i = cursor++; if (!slots[i] || changed(slots[i].deps, deps)) { const previous = slots[i]; slots[i] = { deps, cleanup: previous?.cleanup }; effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = effect() }) } },
  }
  const exports = {}
  new Function('exports', 'require', source)(exports, path => {
    if (path === 'react') return react
    if (path === 'react/jsx-runtime') return jsx
    if (path === 'antd' || path === '@ant-design/icons') return new Proxy({}, { get: (_, name) => String(name) })
    if (path.endsWith('/agentic/PayrollAgenticBridge')) return { usePayrollNativeTool: () => null, usePayrollNativeState() {}, usePayrollAgenticPage() {} }
    if (path in dependencies) return dependencies[path](react)
    return { default: path, PageHeaderPortal: 'PageHeaderPortal' }
  })
  const render = next => { if (next) { props = { ...props, ...next }; dirty = true } let iterations = 0; do { dirty = false; cursor = 0; effects = []; tree = exports.default(props); const current = effects; effects = []; current.forEach(effect => effect()); if (++iterations > 25) throw Error('Hook render did not settle') } while (dirty); return tree }
  const all = (predicate, node) => {
    if (Array.isArray(node)) return node.flatMap(child => all(predicate, child))
    if (!node?.props) return []
    return [...(predicate(node.props, node) ? [node.props] : []), ...['children', 'footer', 'message', 'description', 'clientControl'].flatMap(key => all(predicate, node.props[key]))]
  }
  render()
  return { render, all: predicate => all(predicate, tree), one: predicate => all(predicate, tree)[0], unmount: () => slots.forEach(slot => slot?.cleanup?.()), text: () => text(tree) }
}
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? ['children', 'message', 'description', 'footer'].map(key => text(node.props[key])).join(' ') : ''
const flush = async h => { for (let i = 0; i < 5; i++) { await Promise.resolve(); h.render() } }
const auth = { user: { id: 9, clientId: 0, permissions: ['settings.manage'] } }
const row = (id, extras = {}) => ({ key: `part-${id}`, employeeId: id, employeeName: `Employee ${id}`, employeeCode: `EMP${id}`, workLocationId: 10, workLocationName: 'Synthetic HQ', templateId: 'SOURCE', templateName: 'Reviewed location calculation', employeeTemplateId: 'MAIN', employeeTemplateName: 'Main payroll template', rulesHash: 'rules', inputVersion: `input-${id}`, nativePart: true, payrollDays: 30, monthlyPayrollDays: 30, presentDays: null, payableDays: null, issue: '', recorded: false, ...extras })
const context = (rows, extras = {}) => ({ clientId: 7, month: '2026-09', policyBatchId: '', groupIds: [3], version: 'version-1', storageAvailable: true, rows, ...extras })
const group = (extras = {}) => ({ id: 3, employeeIds: [1], attendanceMode: 'Monthly', ...extras })
function location(initialContext, extras = {}) {
  const loads = [], saves = [], downloads = [], parse = extras.parse || (async file => file.sheets)
  const h = mount(locationSource, { clientId: 7, group: group(), groupIds: [3], policyBatchId: '', reviewMonth: '2026-09', initialLocationId: 0, clientControl: null, onMessage() {}, ...extras.props }, {
    './AuthGate': () => ({ useAuthSession: () => auth }),
    '../hooks/useRecruitmentPreferences': react => ({ useSessionPreference: (_, value) => react.useState(value) }),
    '../services/payrollLocationService': () => ({ getPayrollLocationAttendance: (...args) => { const pending = deferred(); loads.push({ args, ...pending }); return pending.promise }, savePayrollLocationAttendance: request => { saves.push(request); return Promise.resolve({ ok: true, data: { savedParts: request.rows.length, publishedEmployees: 1, pendingEmployees: 0, context: initialContext } }) } }),
    '../services/settingsService': () => ({ getWorkLocationsResult: async () => extras.workLocationsResult || { ok: true, data: [{ id: 10, clientId: 7, state: 'Delhi' }, { id: 20, clientId: 7, state: 'Rajasthan' }] } }),
    '../utils/payrollLocationAttendance': () => utilities,
    '../utils/importPreview': () => ({ parseImportPreviewSheets: parse }),
    '../utils/xlsx': () => ({ downloadXlsx: (...args) => downloads.push(args) }),
  })
  return Object.assign(h, { loads, saves, downloads, load: async (ctx = initialContext) => { loads.at(-1).resolve({ ok: true, data: ctx }); await flush(h) }, table: () => h.one(p => p.fillHeight && p.columns), control: id => h.one(p => p['data-testid'] === `attendance-${id}`), day: (id, field) => h.table().columns.find(c => c.key === field).render(h.table().rows.find(r => r.employeeId === id)) })
}
const cells = sheet => ({ name: 'Attendance', headers: sheet.rows[0].map(c => typeof c === 'object' ? String(c.value) : String(c)), rows: sheet.rows.slice(1).map(r => r.map(c => typeof c === 'object' ? String(c.value) : String(c))) })
const filled = ctx => { const data = cells(utilities.buildLocationAttendanceWorkbook(ctx, 0)[0]); data.rows.forEach(values => { values[data.headers.indexOf('PresentDays')] = '0'; values[data.headers.indexOf('PayableDays')] = '0' }); return data }

test('location rows show the current employee template and retain the saved calculation explicitly', async () => {
  const h = location(context([row(1, { issue: 'Main differs from saved location calculation' })])); await h.load()
  const column = h.table().columns.find(c => c.key === 'templateName')
  assert.equal(column.value(h.table().rows[0]), 'Main payroll template')
  assert.match(text(column.render(h.table().rows[0])), /Main payroll template.*Saved location calculation:.*Reviewed location calculation/)
  assert.equal(h.control('edit').disabled, true)
  assert.match(text(h.table().columns.find(c => c.key === 'status').render(h.table().rows[0])), /Main differs/)
})

test('missing storage, saved payroll and row issues remain read only while valid rows can be edited', async () => {
  const missing = location(context([row(1)], { storageAvailable: false })); await missing.load()
  assert.equal(missing.control('edit').disabled, true)
  assert.match(missing.text(), /Database setup required/)
  assert.equal(missing.one(p => p['aria-label'] === 'Upload location attendance').disabled, true)
  const ctx = context([row(1), row(2, { lockedPayRunId: 81 }), row(3, { issue: 'Review salary assignment' })])
  const h = location(ctx, { props: { group: group({ employeeIds: [1, 2, 3] }) } }); await h.load()
  h.control('edit').onClick(); h.render()
  assert.equal(h.day(1, 'presentDays').props.type, 'number')
  assert.equal(text(h.day(2, 'presentDays')).trim(), 'Pending')
  assert.equal(text(h.day(3, 'presentDays')).trim(), 'Pending')
})

test('inline edits reject blank and nonfinite days; zero is submitted as zero with the exact source binding', async () => {
  const h = location(context([row(1)])); await h.load(); h.control('edit').onClick(); h.render()
  const change = (field, value) => { h.day(1, field).props.onChange({ target: { value } }); h.render() }
  change('presentDays', '0'); h.control('review-changes').onClick(); h.render()
  assert.match(h.text(), /enter payroll, present and payable/); assert.equal(h.saves.length, 0)
  change('payableDays', 'Infinity'); h.control('review-changes').onClick(); h.render()
  assert.match(h.text(), /whole number from 1 to 31/); assert.equal(h.saves.length, 0)
  change('payableDays', '0'); h.control('review-changes').onClick(); h.render()
  assert.equal(h.one(p => p.title === 'Review location attendance').open, true)
  h.control('apply').onClick(); await flush(h)
  assert.deepEqual(h.saves[0].rows, [{ key: 'part-1', employeeId: 1, workLocationId: 10, payrollDays: 30, presentDays: 0, payableDays: 0, inputVersion: 'input-1' }])
  assert.equal(h.saves[0].contextVersion, 'version-1')
})

test('selected employees scope the displayed rows, download and upload together', async () => {
  const ctx = context([row(1), row(2, { workLocationId: 20, workLocationName: 'Other location' })])
  const h = location(ctx); await h.load()
  assert.deepEqual(h.table().rows.map(r => r.employeeId), [1])
  await h.one(p => p['aria-label'] === 'Download template').onClick()
  assert.equal(h.downloads[0][1][0].rows.length, 2)
  assert.equal(h.downloads[0][1][0].rows[1][0].value, 'EMP1')
  assert.equal(cells(h.downloads[0][1][0]).rows[0][cells(h.downloads[0][1][0]).headers.indexOf('State')], 'Delhi')
  const upload = h.one(p => p['aria-label'] === 'Upload location attendance')
  upload.onChange({ target: { files: [{ sheets: [filled(ctx)] }], value: '' } }); await flush(h)
  assert.match(h.text(), /employee or location changed/)
  assert.equal(h.one(p => p.title === 'Review location attendance').open, false)
  assert.equal(h.saves.length, 0)
})

test('late context responses and errors never replace a newer client/month or an unmounted review', async () => {
  const h = location(context([row(1)]))
  const first = h.loads[0]
  h.render({ clientId: 8, reviewMonth: '2026-10' })
  const last = h.loads.at(-1)
  last.resolve({ ok: true, data: context([row(2)], { clientId: 8, month: '2026-10' }) }); await flush(h)
  first.resolve({ ok: true, data: context([row(1)]) }); await flush(h)
  assert.equal(h.table().rows.length, 0) // employee 2 is outside the preserved selected roster
  assert.doesNotMatch(h.text(), /could not be loaded/)
  const rejected = location(context([row(1)])); rejected.loads[0].reject(Error('offline')); await flush(rejected)
  assert.match(rejected.text(), /could not be loaded/)
  const gone = location(context([row(1)])); gone.unmount(); gone.loads[0].resolve({ ok: true, data: context([row(1)]) }); await flush(gone)
  assert.equal(gone.table(), undefined)
})

test('a pending upload is discarded when the selected payroll employee scope changes', async () => {
  const pending = deferred(), ctx = context([row(1), row(2)])
  const h = location(ctx, { parse: () => pending.promise }); await h.load()
  h.one(p => p['aria-label'] === 'Upload location attendance').onChange({ target: { files: [{}], value: '' } })
  h.render({ group: group({ employeeIds: [2] }) })
  pending.resolve([filled(context([row(1)]))]); await flush(h)
  assert.equal(h.one(p => p.title === 'Review location attendance').open, false)
  assert.deepEqual(h.table().rows.map(r => r.employeeId), [2]); assert.equal(h.saves.length, 0)
})

test('an unselected source employee does not block ordinary employees behind the location-storage path', async () => {
  const h = location(context([row(1, { nativePart: false }), row(2)], { storageAvailable: false })); await h.load()
  assert.ok(h.one(p => p.headerControlsSlot === 'attendance-review-page-controls' && p.group))
  assert.equal(h.table(), undefined)
})

function page(search) {
  const clients = deferred(), policies = [], navigations = [], route = { search, key: 'route-1', state: null }
  const h = mount(pageSource, {}, {
    'react-router-dom': () => ({ useLocation: () => route, useNavigate: () => destination => navigations.push(destination) }),
    '../components/AuthGate': () => ({ useAuthSession: () => auth }),
    '../components/ClientOption': () => ({ clientChoice: c => ({ value: c.id, label: c.name, code: c.code }) }),
    '../components/ToastProvider': () => ({ useToast: () => () => {} }),
    '../services/payrollService': () => ({ getClientsResult: () => clients.promise.then(data => Array.isArray(data) ? { ok: true, data } : data) }),
    '../services/leaveAttendanceService': () => ({ getAttendanceGroupsResult: id => { const pending = deferred(); policies.push({ id, ...pending }); return pending.promise } }),
    '../utils/payrollAttendanceNavigation': () => navigationUtilities,
  })
  return Object.assign(h, { clients, policies, route, navigations, policy: () => h.one(p => p.testId === 'attendance-policy-select'), review: () => h.one(p => p.groupIds && p.group) })
}
const policy = (id, ids = [1, 2]) => ({ id, clientId: 7, name: 'Monthly attendance', workLocationName: 'Synthetic HQ', policyBatchId: 'batch-1', employeeIds: ids, isActive: true })
test('late route policies never display raw group identifiers and preserve explicit batch and employee focus', async () => {
  const h = page('?clientId=7&period=2026-10&groupIds=151&policyBatchId=batch-1&employeeIds=2')
  assert.equal(h.policy().value, '')
  assert.doesNotMatch(h.text(), /groups:151/)
  h.clients.resolve([{ id: 7, name: 'Client 7', code: 'C7', isActive: true }]); await flush(h)
  h.policies[0].resolve({ ok: true, data: [policy(151)] }); await flush(h)
  assert.equal(h.policy().options.find(o => o.value === h.policy().value).label, 'Monthly attendance - Synthetic HQ')
  assert.deepEqual(h.review().group.employeeIds, [2]); assert.equal(h.review().policyBatchId, 'batch-1')
})

test('stale group/batch routes and out-of-scope employee IDs fail closed instead of broadening attendance', async () => {
  for (const query of ['groupIds=151,999&policyBatchId=batch-1', 'policyBatchId=missing-batch']) {
    const h = page(`?clientId=7&${query}`); h.clients.resolve([{ id: 7, isActive: true }]); await flush(h)
    h.policies[0].resolve({ ok: true, data: [policy(151)] }); await flush(h)
    assert.equal(h.review(), undefined); assert.equal(h.policy().value, ''); assert.match(h.text(), /Selected attendance policy is unavailable/)
  }
  const h = page('?clientId=7&groupIds=151&employeeIds=999'); h.clients.resolve([{ id: 7, isActive: true }]); await flush(h)
  h.policies[0].resolve({ ok: true, data: [policy(151)] }); await flush(h)
  assert.deepEqual(h.review().group.employeeIds, [])
})

test('failed policy fetch stays distinct from an unconfigured client', async () => {
  const h = page('?clientId=7'); h.clients.resolve([{ id: 7, isActive: true }]); await flush(h)
  h.policies[0].resolve({ ok: false, data: [], error: 'API unavailable' }); await flush(h)
  assert.match(h.text(), /Unable to load attendance policies/); assert.doesNotMatch(h.text(), /No attendance policy configured/)
})

test('manually choosing a policy clears a stale navigation batch contract', async () => {
  const h = page('?clientId=7&groupIds=151&policyBatchId=outdated-batch'); h.clients.resolve([{ id: 7, isActive: true }]); await flush(h)
  h.policies[0].resolve({ ok: true, data: [policy(151), policy(152)] }); await flush(h)
  assert.equal(h.review().policyBatchId, 'outdated-batch')
  h.policy().onChange('group:151'); h.render()
  assert.equal(h.review().policyBatchId, '')
  assert.deepEqual(h.review().groupIds, [151])
})

test('a failed next-client policy request cannot render the prior client policy', async () => {
  const h = page('?clientId=7'); h.clients.resolve([{ id: 7, isActive: true }, { id: 8, isActive: true }]); await flush(h)
  h.policies[0].resolve({ ok: true, data: [policy(151)] }); await flush(h)
  assert.ok(h.review())
  h.route.search = '?clientId=8'; h.route.key = 'route-2'; h.render(); await flush(h)
  h.policies.at(-1).resolve({ ok: false, data: [], error: 'offline' }); await flush(h)
  assert.equal(h.review(), undefined); assert.match(h.text(), /Unable to load attendance policies/)
})

test('mixed monthly and punch policies require an explicit policy instead of inheriting the first policy mode', async () => {
  const h = page('?clientId=7'); h.clients.resolve([{ id: 7, isActive: true }]); await flush(h)
  h.policies[0].resolve({ ok: true, data: [policy(151, [1]), { ...policy(152, [2]), attendanceMode: 'Monthly' }] }); await flush(h)
  assert.equal(h.review(), undefined); assert.match(h.text(), /Select one attendance input mode/)
  h.policy().onChange('group:152'); h.render()
  assert.deepEqual(h.review().group.employeeIds, [2]); assert.equal(h.review().group.attendanceMode, 'Monthly')
})

test('returning to payroll carries the current attendance month and exact selected scope without saving', async () => {
  const h = page('?clientId=7&period=2026-10&groupIds=151&policyBatchId=batch-1&employeeIds=2')
  h.clients.resolve([{ id: 7, isActive: true }]); await flush(h)
  h.policies[0].resolve({ ok: true, data: [policy(151)] }); await flush(h)
  h.review().onPayrollNavigate('run', { month: '2026-11', workLocationId: 10 })
  const url = new URL(h.navigations[0], 'http://localhost')
  assert.equal(url.pathname, '/payroll/regular')
  assert.deepEqual(navigationUtilities.readAttendancePayrollReturn(url.searchParams), { clientId: 7, period: '2026-11', groupIds: [151], policyBatchId: 'batch-1', employeeIds: [2], workLocationId: 10, step: 'run' })
  assert.equal(h.navigations.length, 1)
})

test('both attendance branches receive guarded payroll navigation with current dirty/save state', async () => {
  const go = () => {}
  const native = location(context([row(1)]), { props: { onPayrollNavigate: go } }); await native.load()
  const nav = () => native.one(p => p.onNavigate === go)
  assert.equal(nav().hasUnsavedChanges, false)
  native.one(p => p['data-testid'] === 'attendance-edit').onClick(); native.render()
  native.day(1, 'presentDays').props.onChange({ target: { value: '0' } }); native.render()
  assert.equal(nav().hasUnsavedChanges, true)
  const ordinary = location(context([row(1, { nativePart: false })], { storageAvailable: false }), { props: { onPayrollNavigate: go } }); await ordinary.load()
  assert.equal(ordinary.one(p => p.headerControlsSlot && p.group).onPayrollNavigate, go)
})

test('ordinary and Main monthly inputs always use the existing monthly path, independently of location storage', async () => {
  for (const storageAvailable of [false, true]) {
    const h = location(context([row(1, { nativePart: false, usesEmployeeTemplatePolicy: true })], { storageAvailable })); await h.load()
    assert.deepEqual(h.one(p => p.monthlyInputRows).monthlyInputRows.map(r => r.employeeId), [1])
    assert.equal(h.table(), undefined); assert.equal(h.one(p => p.message === 'Database setup required to save attendance'), undefined)
  }
  const daily = location(context([row(1, { nativePart: false, usesEmployeeTemplatePolicy: true })]), { props: { group: group({ attendanceMode: 'Date-wise' }) } }); await daily.load()
  assert.deepEqual(daily.one(p => p.headerControlsSlot && p.group).monthlyInputRows.map(r => r.employeeId), [1])
})

test('mixed employee and reviewed native inputs stay separate without making Main depend on location storage', async () => {
  const h = location(context([row(1, { nativePart: false, usesEmployeeTemplatePolicy: true }), row(2)], { storageAvailable: false }), { props: { group: group({ employeeIds: [1, 2] }) } }); await h.load()
  assert.deepEqual(h.one(p => p.monthlyInputRows).monthlyInputRows.map(r => r.employeeId), [1])
  h.one(p => p.testId === 'attendance-input-path').onChange('location'); h.render()
  assert.deepEqual(h.table().rows.map(r => r.employeeId), [2])
  assert.equal(h.one(p => p['data-testid'] === 'attendance-edit').disabled, true)
  h.one(p => p.testId === 'attendance-input-path').onChange('main'); h.render()
  assert.deepEqual(h.one(p => p.monthlyInputRows).monthlyInputRows.map(r => r.employeeId), [1])
})

const monthlyRow = (id, extras = {}) => ({ employeeId: id, employeeCode: `EMP${id}`, employeeName: `Employee ${id}`, month: '2026-09', workLocationId: 10, workingDays: 30, presentDays: 30, payableDays: 30, lopDays: 0, sourceType: 'Monthly', remarks: '', ...extras })
function monthly(meta = [row(1, { nativePart: false, usesEmployeeTemplatePolicy: true })], extras = {}) {
  const loads = [], saves = [], messages = [], downloads = []
  const h = mount(monthlySource, { clientId: 7, reviewMonth: '2026-09', metadata: meta, navigationLocationId: 0, onMessage: (...args) => messages.push(args), ...extras.props }, {
    '../services/leaveAttendanceService': () => ({ getMonthlyAttendanceResult: (...args) => { const pending = deferred(); loads.push({ args, ...pending }); return pending.promise }, saveMonthlyAttendance: (...args) => { saves.push(args); return extras.save ? extras.save(...args) : Promise.resolve({ ok: true, data: args[2] }) } }),
    '../utils/importPreview': () => ({ parseImportPreviewSheets: extras.parse || (async file => file.sheets) }),
    '../utils/monthlyAttendanceImport': () => monthlyImportUtilities,
    '../utils/monthlyAttendanceWorkbook': () => monthlyWorkbookUtilities,
    '../utils/xlsx': () => ({ downloadXlsx: (...args) => downloads.push(args) }),
    '../services/settingsService': () => ({ getWorkLocationsResult: extras.locationRead || (async () => ({ ok: true, data: extras.locations || [{ id: 10, clientId: 7, name: 'Synthetic HQ', state: 'Delhi' }] })) }),
  })
  const table = () => h.one(p => p.fillHeight && p.columns)
  const cell = (id, field) => table().columns.find(c => c.key === field).render(table().rows.find(r => r.employeeId === id))
  const input = node => Array.isArray(node) ? node.map(input).find(Boolean) : node?.props?.type === 'number' ? node : node?.props ? input(node.props.children) : undefined
  return Object.assign(h, { loads, saves, messages, downloads, load: async (rows = [monthlyRow(1)]) => { loads.at(-1).resolve({ ok: true, data: rows }); await flush(h) }, table,
    day: (id, field) => input(cell(id, field)), cellText: (id, field) => text(cell(id, field)), status: id => table().columns.find(c => c.key === 'status').value(table().rows.find(r => r.employeeId === id)) })
}

test('monthly day edits save explicit zero and balanced LOP through the existing monthly endpoint only', async () => {
  const h = monthly(); await h.load()
  for (const field of ['presentDays', 'payableDays']) { h.day(1, field).props.onChange({ target: { value: '0' } }); h.render() }
  assert.equal(h.saves.length, 0)
  h.day(1, 'payableDays').props.onBlur(); await flush(h)
  assert.equal(h.saves.length, 1); assert.deepEqual(h.saves[0].slice(0, 2), [7, '2026-09'])
  assert.deepEqual(h.saves[0][2].map(r => [r.employeeId, r.workingDays, r.presentDays, r.payableDays, r.lopDays]), [[1, 30, 0, 0, 30]])
  assert.equal(h.table().rows[0].payableDays, 0)
})

test('editing monthly Present fills Payable including zero and clearing, with LOP derived on blur', async () => {
  const h = monthly(); await h.load()
  h.day(1, 'presentDays').props.onChange({ target: { value: '19.5' } }); h.render()
  assert.equal(h.day(1, 'payableDays').props.value, '19.5')
  assert.equal(h.one(p => p['data-testid'] === 'monthly-attendance-review'), undefined)
  assert.equal(h.one(p => p.title === 'Review monthly attendance').open, false); assert.equal(h.saves.length, 0)
  h.day(1, 'presentDays').props.onBlur(); await flush(h)
  assert.deepEqual(h.saves[0][2].map(row => [row.presentDays, row.payableDays, row.lopDays]), [[19.5, 19.5, 10.5]])
  h.day(1, 'presentDays').props.onChange({ target: { value: '0' } }); h.render()
  assert.equal(h.day(1, 'payableDays').props.value, '0')
  h.day(1, 'presentDays').props.onChange({ target: { value: '' } }); h.render()
  assert.equal(h.day(1, 'payableDays').props.value, '')
})

test('saved paid leave or weekly-off totals stay intact and Payable can be explicitly adjusted after entering Present', async () => {
  const h = monthly(); await h.load([monthlyRow(1, { presentDays: 25, payableDays: 30 })])
  assert.equal(h.day(1, 'presentDays').props.value, '25'); assert.equal(h.day(1, 'payableDays').props.value, '30')
  h.day(1, 'payableDays').props.onBlur(); await flush(h)
  assert.equal(h.saves.length, 0)
  h.day(1, 'presentDays').props.onChange({ target: { value: '19' } }); h.render()
  assert.equal(h.day(1, 'payableDays').props.value, '19')
  h.day(1, 'payableDays').props.onChange({ target: { value: '23' } }); h.render()
  h.day(1, 'payableDays').props.onBlur(); await flush(h)
  assert.deepEqual(h.saves[0][2].map(row => [row.presentDays, row.payableDays, row.lopDays]), [[19, 23, 7]])
})

test('old source days never become current monthly inputs when saved monthly attendance is missing', async () => {
  const h = monthly([row(1, { nativePart: false, presentDays: 31, payableDays: 31, payrollDays: 31 })]); await h.load([monthlyRow(1, { workingDays: 0, presentDays: null, payableDays: 0 })])
  assert.equal(h.day(1, 'workingDays').props.value, '31')
  assert.equal(h.day(1, 'presentDays').props.value, '')
  assert.equal(h.day(1, 'payableDays').props.value, '')
  assert.equal(h.table().columns.find(c => c.key === 'status').value(h.table().rows[0]), 'Pending days')
  assert.equal(h.table().rows[0].workingDays, 0); assert.equal(h.saves.length, 0)
  h.day(1, 'payableDays').props.onBlur(); await flush(h); assert.equal(h.saves.length, 0)
})

test('monthly unknown presence stays blank, missing inputs cannot become zero and saved payroll locks are retained', async () => {
  const h = monthly(); await h.load([monthlyRow(1, { workingDays: 0, presentDays: null, payableDays: 0 })])
  assert.equal(h.day(1, 'presentDays').props.value, '')
  assert.equal(h.day(1, 'payableDays').props.value, '')
  h.day(1, 'payableDays').props.onChange({ target: { value: '0' } }); h.render()
  h.day(1, 'payableDays').props.onBlur(); h.render()
  assert.match(h.cellText(1, 'presentDays'), /verified Present days/); assert.equal(h.saves.length, 0)
  const locked = monthly([row(1, { nativePart: false, lockedPayRunId: 81 })]); await locked.load()
  assert.equal(locked.day(1, 'presentDays').props.disabled, true)
  locked.day(1, 'presentDays').props.onChange({ target: { value: '1' } }); locked.render()
  locked.day(1, 'presentDays').props.onBlur(); locked.render()
  assert.equal(locked.saves.length, 0); assert.equal(locked.day(1, 'presentDays').props.value, '30')
})

test('monthly view shows saved location totals read-only and rejects edits or upload that would replace their allocations', async () => {
  const h = monthly(); await h.load([monthlyRow(1, { sourceType: 'ManualLocation', presentDays: 19, payableDays: 21, lopDays: 9 })])
  assert.equal(h.day(1, 'presentDays').props.value, '19')
  assert.equal(h.day(1, 'presentDays').props.disabled, true)
  assert.equal(h.table().columns.find(c => c.key === 'status').value(h.table().rows[0]), 'Edit dates in Location calendar')
  h.day(1, 'presentDays').props.onChange({ target: { value: '30' } }); h.render()
  h.day(1, 'presentDays').props.onBlur(); h.render()
  assert.match(h.status(1), /Edit dates in Location calendar/); assert.equal(h.day(1, 'presentDays').props.value, '19')
  assert.equal(h.one(p => p.title === 'Review monthly attendance').open, false)
  const upload = monthly(); await upload.load([monthlyRow(1, { sourceType: 'ManualLocation' })])
  const sheet = { name: 'Attendance', headers: ['EmployeeCode', 'WorkingDays', 'PresentDays', 'PayableDays', 'LopDays'], rows: [['EMP1', '30', '30', '30', '0']] }
  upload.one(p => p['aria-label'] === 'Upload monthly attendance').onChange({ target: { files: [{ sheets: [sheet] }], value: '' } }); await flush(upload)
  assert.match(upload.text(), /Edit (?:its )?dates in Location calendar/)
  assert.equal(upload.one(p => p.title === 'Review monthly attendance').open, false)
  assert.equal(h.saves.length + upload.saves.length, 0)
  const locked = monthly([row(1, { lockedPayRunId: 81 })]); await locked.load([monthlyRow(1, { sourceType: 'ManualLocation' })])
  assert.equal(locked.table().columns.find(c => c.key === 'status').value(locked.table().rows[0]), 'Saved payroll #81')
})

test('monthly uploads report busy during parsing, dirty through review, and unlock the Views control after closing', async () => {
  const pending = deferred(), states = [], controls = jsx.jsx('div', { role: 'tablist', children: 'Views' })
  const h = monthly(undefined, { props: { viewControls: controls, onOpenLocationGrid() {}, onViewStateChange: state => states.push(state) }, parse: () => pending.promise })
  await h.load()
  assert.deepEqual(states.at(-1), { dirty: false, busy: false })
  assert.ok(h.one(p => p.role === 'tablist'))
  assert.equal(h.one(p => p.children === 'Location-wise attendance'), undefined)
  h.one(p => p['aria-label'] === 'Upload monthly attendance').onChange({ target: { files: [{}], value: '' } }); h.render()
  assert.deepEqual(states.at(-1), { dirty: false, busy: true })
  pending.resolve([{ name: 'Attendance', headers: ['EmployeeCode', 'WorkingDays', 'PresentDays', 'PayableDays', 'LopDays'], rows: [['EMP1', '30', '19', '19', '11']] }]); await flush(h)
  assert.deepEqual(states.at(-1), { dirty: true, busy: false })
  h.one(p => p.title === 'Review monthly attendance').onClose(); h.render()
  assert.deepEqual(states.at(-1), { dirty: false, busy: false })
  assert.equal(h.saves.length, 0)
})

test('monthly scope changes ignore stale reads, save results and notifications without widening an empty roster', async () => {
  const pending = deferred(), h = monthly(undefined, { save: () => pending.promise }); await h.load()
  h.day(1, 'presentDays').props.onChange({ target: { value: '19' } }); h.render()
  h.day(1, 'presentDays').props.onBlur(); h.render()
  h.render({ clientId: 8, metadata: [] }); await flush(h)
  h.loads.at(-1).resolve({ ok: true, data: [monthlyRow(999)] }); await flush(h)
  pending.resolve({ ok: true, data: [monthlyRow(1)] }); await flush(h)
  assert.deepEqual(h.table().rows, []); assert.deepEqual(h.messages, [])
  assert.equal(h.one(p => p['data-testid'] === 'monthly-attendance-review'), undefined)
  const stale = monthly(); stale.render({ reviewMonth: '2026-10' }); await flush(stale)
  stale.loads.at(-1).resolve({ ok: true, data: [monthlyRow(1, { month: '2026-10' })] }); await flush(stale)
  stale.loads[0].reject(Error('old month failed')); await flush(stale)
  assert.equal(stale.table().rows[0].month, '2026-10'); assert.doesNotMatch(stale.text(), /old month failed/)
})

test('monthly template upload reuses the scoped monthly importer and requires review before saving', async () => {
  const h = monthly(); await h.load()
  await h.one(p => p.children === 'Download template').onClick()
  const data = cells(h.downloads[0][1][0]); data.rows[0][data.headers.indexOf('PresentDays')] = '0'; data.rows[0][data.headers.indexOf('PayableDays')] = '0'
  assert.equal(data.rows[0][data.headers.indexOf('WorkLocation')], 'Synthetic HQ')
  assert.equal(data.rows[0][data.headers.indexOf('WorkLocationId')], '10')
  assert.equal(data.rows[0][data.headers.indexOf('State')], 'Delhi')
  assert.equal(data.headers.includes('LopDays'), false)
  h.one(p => p['aria-label'] === 'Upload monthly attendance').onChange({ target: { files: [{ sheets: [data] }], value: '' } }); await flush(h)
  assert.equal(h.saves.length, 0); assert.equal(h.one(p => p.title === 'Review monthly attendance').open, true)
  h.one(p => p['data-testid'] === 'monthly-attendance-apply').onClick(); await flush(h)
  assert.equal(h.saves[0][2][0].presentDays, 0); assert.equal(h.saves[0][2][0].lopDays, 30)
})

test('monthly divisor and stored day precision are validated on blur; fetch failures can refresh', async () => {
  const h = monthly(); await h.load()
  h.day(1, 'workingDays').props.onChange({ target: { value: '30.5' } }); h.render()
  h.day(1, 'workingDays').props.onBlur(); h.render()
  assert.match(h.cellText(1, 'workingDays'), /whole payroll divisor/); assert.equal(h.saves.length, 0)
  h.day(1, 'workingDays').props.onChange({ target: { value: '30' } }); h.render()
  h.day(1, 'presentDays').props.onChange({ target: { value: '19.125' } }); h.render()
  h.day(1, 'presentDays').props.onBlur(); h.render()
  assert.match(h.cellText(1, 'presentDays'), /two decimals/); assert.equal(h.saves.length, 0)
  const retry = monthly(); retry.loads[0].reject(Error('temporary failure')); await flush(retry)
  retry.one(p => p.children === 'Refresh review').onClick(); await flush(retry)
  await retry.load(); assert.equal(retry.table().rows.length, 1); assert.doesNotMatch(retry.text(), /temporary failure/)
})

test('monthly uploads cannot apply rows outside the cohort or overwrite edits made while parsing', async () => {
  const pending = deferred(), h = monthly(undefined, { parse: () => pending.promise }); await h.load()
  await h.one(p => p.children === 'Download template').onClick()
  const data = cells(h.downloads[0][1][0])
  h.one(p => p['aria-label'] === 'Upload monthly attendance').onChange({ target: { files: [{}], value: '' } })
  h.day(1, 'presentDays').props.onChange({ target: { value: '19' } }); h.render()
  pending.resolve([data]); await flush(h)
  assert.equal(h.one(p => p.title === 'Review monthly attendance').open, false)
  const outside = monthly(); await outside.load()
  outside.one(p => p['aria-label'] === 'Upload monthly attendance').onChange({ target: { files: [{ sheets: [{ headers: data.headers, rows: [[...data.rows[0]].map((cell, i) => i === data.headers.indexOf('EmployeeCode') ? 'OTHER-EMPLOYEE' : cell)] }] }], value: '' } }); await flush(outside)
  assert.match(outside.text(), /outside the selected policy/); assert.equal(outside.saves.length, 0)
})

test('monthly State uses the actual client/location master and keeps blank or missing master states blank', async () => {
  const locations = [{ id: 10, clientId: 7, name: 'Same name', state: 'Delhi' }, { id: 10, clientId: 8, name: 'Same name', state: 'Foreign state' }, { id: 20, clientId: 7, name: 'Same name', state: '' }]
  const before = JSON.stringify(locations)
  const h = monthly([row(1), row(2, { workLocationId: 20 }), row(3, { workLocationId: 30 })], { locations })
  await h.load([monthlyRow(1), monthlyRow(2, { workLocationId: 20 }), monthlyRow(3, { workLocationId: 30 })])
  await h.one(p => p.children === 'Download template').onClick()
  const data = cells(h.downloads[0][1][0]), state = data.headers.indexOf('State')
  assert.equal(state, data.headers.indexOf('WorkLocation') + 1)
  assert.deepEqual(data.rows.map(row => row[state]), ['Delhi', '', ''])
  assert.equal(JSON.stringify(locations), before)
  assert.equal(h.saves.length, 0)
})

test('monthly State export does not silently download after failed master read or changed client scope', async () => {
  const h = monthly(undefined, { locationRead: async () => ({ ok: false, error: 'Synthetic master read failed' }) }); await h.load()
  await h.one(p => p.children === 'Download template').onClick(); h.render()
  assert.equal(h.downloads.length, 0); assert.match(h.text(), /master read failed/)
  const pending = deferred(), stale = monthly(undefined, { locationRead: () => pending.promise }); await stale.load()
  const download = stale.one(p => p.children === 'Download template').onClick()
  stale.render({ clientId: 8 })
  pending.resolve({ ok: true, data: [{ id: 10, clientId: 7, state: 'Delhi' }] }); await download
  assert.equal(stale.downloads.length, 0)
})

const editMonthlyDay = (h, id, field, value) => { h.day(id, field).props.onChange({ target: { value } }); h.render() }
const blurMonthlyDay = (h, id, field) => { h.day(id, field).props.onBlur(); h.render() }

test('typing 2 then 23 stays local until blur and repeated unchanged blur never posts twice', async () => {
  const h = monthly(); await h.load()
  editMonthlyDay(h, 1, 'payableDays', '2'); assert.equal(h.saves.length, 0)
  editMonthlyDay(h, 1, 'payableDays', '23'); assert.equal(h.saves.length, 0)
  assert.equal(h.status(1), 'Unsaved changes')
  blurMonthlyDay(h, 1, 'payableDays'); await flush(h)
  assert.equal(h.saves.length, 1); assert.equal(h.saves[0][2][0].payableDays, 23)
  assert.deepEqual(h.saves[0][3], { background: true })
  assert.equal(h.status(1), 'Saved'); assert.equal(h.loads.length, 1)
  blurMonthlyDay(h, 1, 'payableDays'); await flush(h); assert.equal(h.saves.length, 1)
})

test('invalid or blank cells remain editable with an inline error and post only after correction', async () => {
  const h = monthly(); await h.load()
  for (const invalid of ['-1', '31', '19.125', 'Infinity', 'letters', '']) {
    editMonthlyDay(h, 1, 'payableDays', invalid); blurMonthlyDay(h, 1, 'payableDays'); await flush(h)
    assert.equal(h.saves.length, 0); assert.equal(h.day(1, 'payableDays').props['aria-invalid'], true)
    assert.equal(h.day(1, 'payableDays').props.value, invalid); assert.equal(h.day(1, 'payableDays').props.disabled, false)
  }
  editMonthlyDay(h, 1, 'payableDays', '20.5'); blurMonthlyDay(h, 1, 'payableDays'); await flush(h)
  assert.equal(h.saves.length, 1); assert.equal(h.table().rows[0].lopDays, 9.5)
  assert.equal(h.day(1, 'payableDays').props['aria-invalid'], false)
})

test('failed auto-save keeps the typed days and retries only after the user leaves the cell again', async () => {
  let attempts = 0
  const h = monthly(undefined, { save: (...args) => Promise.resolve(++attempts === 1 ? { ok: false, error: 'Synthetic save unavailable' } : { ok: true, data: args[2] }) }); await h.load()
  editMonthlyDay(h, 1, 'payableDays', '23'); blurMonthlyDay(h, 1, 'payableDays'); await flush(h)
  assert.equal(h.status(1), 'Not saved'); assert.match(h.cellText(1, 'payableDays'), /save unavailable/)
  assert.equal(h.day(1, 'payableDays').props.value, '23'); assert.equal(h.saves.length, 1)
  await flush(h); assert.equal(h.saves.length, 1)
  blurMonthlyDay(h, 1, 'payableDays'); await flush(h)
  assert.equal(h.status(1), 'Saved'); assert.equal(h.saves.length, 2)
})

test('an unconfirmed save response never marks different persisted days as Saved', async () => {
  const h = monthly(undefined, { save: () => Promise.resolve({ ok: true, data: [monthlyRow(1, { payableDays: 22 })] }) }); await h.load()
  editMonthlyDay(h, 1, 'payableDays', '23'); blurMonthlyDay(h, 1, 'payableDays'); await flush(h)
  assert.equal(h.status(1), 'Not saved'); assert.equal(h.day(1, 'payableDays').props.value, '23')
  assert.equal(h.table().rows[0].payableDays, 30); assert.match(h.cellText(1, 'payableDays'), /did not confirm/)
})

test('a slow response never overwrites newer typing or saves it before its own blur', async () => {
  const first = deferred()
  const h = monthly(undefined, { save: (...args) => args[2][0].payableDays === 23 ? first.promise : Promise.resolve({ ok: true, data: args[2] }) }); await h.load()
  editMonthlyDay(h, 1, 'payableDays', '23'); blurMonthlyDay(h, 1, 'payableDays')
  assert.equal(h.day(1, 'payableDays').props.disabled, false)
  editMonthlyDay(h, 1, 'payableDays', '2'); editMonthlyDay(h, 1, 'payableDays', '24')
  first.resolve({ ok: true, data: h.saves[0][2] }); await flush(h)
  assert.equal(h.day(1, 'payableDays').props.value, '24'); assert.equal(h.saves.length, 1)
  assert.equal(h.table().rows[0].payableDays, 23); assert.equal(h.status(1), 'Unsaved changes')
  blurMonthlyDay(h, 1, 'payableDays'); await flush(h)
  assert.equal(h.saves.length, 2); assert.equal(h.table().rows[0].payableDays, 24); assert.equal(h.status(1), 'Saved')
})

test('quick repeated edits serialize writes and discard queued values superseded while focused', async () => {
  const first = deferred(), second = deferred()
  const h = monthly(undefined, { save: () => h.saves.length === 1 ? first.promise : second.promise }); await h.load()
  editMonthlyDay(h, 1, 'payableDays', '23'); blurMonthlyDay(h, 1, 'payableDays')
  editMonthlyDay(h, 1, 'payableDays', '24'); blurMonthlyDay(h, 1, 'payableDays')
  editMonthlyDay(h, 1, 'payableDays', '25'); assert.equal(h.saves.length, 1)
  blurMonthlyDay(h, 1, 'payableDays'); assert.equal(h.saves.length, 1)
  first.resolve({ ok: true, data: h.saves[0][2] }); await flush(h)
  assert.deepEqual(h.saves.map(call => call[2][0].payableDays), [23, 25])
  assert.equal(h.day(1, 'payableDays').props.value, '25')
  second.resolve({ ok: true, data: h.saves[1][2] }); await flush(h)
  assert.equal(h.status(1), 'Saved'); assert.equal(h.table().rows[0].payableDays, 25)
})

test('returning to the original days while a different value is saving queues the intended correction', async () => {
  const first = deferred()
  const h = monthly(undefined, { save: (...args) => args[2][0].payableDays === 23 ? first.promise : Promise.resolve({ ok: true, data: args[2] }) }); await h.load()
  editMonthlyDay(h, 1, 'payableDays', '23'); blurMonthlyDay(h, 1, 'payableDays')
  editMonthlyDay(h, 1, 'payableDays', '30'); blurMonthlyDay(h, 1, 'payableDays')
  first.resolve({ ok: true, data: h.saves[0][2] }); await flush(h)
  assert.deepEqual(h.saves.map(call => call[2][0].payableDays), [23, 30])
  assert.equal(h.table().rows[0].payableDays, 30); assert.equal(h.status(1), 'Saved')
})

test('per-cell save applies only its employee even when the server returns the whole client cohort', async () => {
  const first = deferred(), h = monthly([row(1), row(2)], { save: (...args) => args[2][0].employeeId === 1 ? first.promise : Promise.resolve({ ok: true, data: args[2] }) })
  await h.load([monthlyRow(1), monthlyRow(2)])
  editMonthlyDay(h, 1, 'payableDays', '23'); blurMonthlyDay(h, 1, 'payableDays')
  editMonthlyDay(h, 2, 'payableDays', '17')
  first.resolve({ ok: true, data: [h.saves[0][2][0], monthlyRow(2, { payableDays: 0 }), monthlyRow(999)] }); await flush(h)
  assert.equal(h.day(2, 'payableDays').props.value, '17'); assert.equal(h.table().rows[1].payableDays, 30)
  assert.deepEqual(h.table().rows.map(row => row.employeeId), [1, 2]); assert.equal(h.saves.length, 1)
  blurMonthlyDay(h, 2, 'payableDays'); await flush(h)
  assert.deepEqual(h.saves.map(call => call[2].map(row => row.employeeId)), [[1], [2]])
  assert.equal(h.table().rows[1].payableDays, 17)
})

test('changing client cancels queued cell writes and ignores the prior in-flight response', async () => {
  const first = deferred(), h = monthly([row(1), row(2)], { save: () => first.promise })
  await h.load([monthlyRow(1), monthlyRow(2)])
  editMonthlyDay(h, 1, 'payableDays', '23'); blurMonthlyDay(h, 1, 'payableDays')
  editMonthlyDay(h, 2, 'payableDays', '17'); blurMonthlyDay(h, 2, 'payableDays')
  assert.equal(h.saves.length, 1)
  h.render({ clientId: 8, metadata: [] }); h.loads.at(-1).resolve({ ok: true, data: [] }); await flush(h)
  first.resolve({ ok: true, data: h.saves[0][2] }); await flush(h)
  assert.equal(h.saves.length, 1); assert.deepEqual(h.table().rows, []); assert.deepEqual(h.messages, [])
})

test('returning to the same client cannot reuse a previous visit save response or event handler', async () => {
  const first = deferred(), meta = [row(1)]
  const h = monthly(meta, { save: (...args) => args[2][0].payableDays === 23 ? first.promise : Promise.resolve({ ok: true, data: args[2] }) }); await h.load()
  const staleCell = h.day(1, 'payableDays').props
  editMonthlyDay(h, 1, 'payableDays', '23'); blurMonthlyDay(h, 1, 'payableDays')
  h.render({ clientId: 8, metadata: [] }); await h.load([])
  h.render({ clientId: 7, metadata: meta }); await h.load()
  editMonthlyDay(h, 1, 'payableDays', '24')
  staleCell.onChange({ target: { value: '2' } }); staleCell.onBlur(); h.render()
  first.resolve({ ok: true, data: h.saves[0][2] }); await flush(h)
  assert.equal(h.day(1, 'payableDays').props.value, '24'); assert.equal(h.status(1), 'Unsaved changes')
  assert.equal(h.table().rows[0].payableDays, 30); assert.equal(h.saves.length, 1)
  blurMonthlyDay(h, 1, 'payableDays'); await flush(h)
  assert.equal(h.table().rows[0].payableDays, 24); assert.equal(h.saves.length, 2)
})

test('a failed older request does not leave a newer queued correction showing an old failure', async () => {
  const first = deferred(), second = deferred(), h = monthly(undefined, { save: () => h.saves.length === 1 ? first.promise : second.promise }); await h.load()
  editMonthlyDay(h, 1, 'payableDays', '23'); blurMonthlyDay(h, 1, 'payableDays')
  editMonthlyDay(h, 1, 'payableDays', '24'); blurMonthlyDay(h, 1, 'payableDays')
  first.resolve({ ok: false, error: 'Earlier save rejected' }); await flush(h)
  assert.equal(h.saves.length, 2); assert.equal(h.status(1), 'Saving…')
  assert.equal(h.day(1, 'payableDays').props['aria-invalid'], false)
  second.resolve({ ok: true, data: h.saves[1][2] }); await flush(h)
  assert.equal(h.status(1), 'Saved'); assert.equal(h.table().rows[0].payableDays, 24)
})

test('reverting an employee queued behind another employee removes the obsolete queued write', async () => {
  const first = deferred(), h = monthly([row(1), row(2)], { save: () => first.promise }); await h.load([monthlyRow(1), monthlyRow(2)])
  editMonthlyDay(h, 1, 'payableDays', '23'); blurMonthlyDay(h, 1, 'payableDays')
  editMonthlyDay(h, 2, 'payableDays', '17'); blurMonthlyDay(h, 2, 'payableDays')
  editMonthlyDay(h, 2, 'payableDays', '30'); blurMonthlyDay(h, 2, 'payableDays')
  first.resolve({ ok: true, data: h.saves[0][2] }); await flush(h)
  assert.equal(h.saves.length, 1); assert.equal(h.table().rows[1].payableDays, 30)
})

test('Enter leaves the number input and commits the final value once', async () => {
  const h = monthly(); await h.load()
  editMonthlyDay(h, 1, 'payableDays', '23')
  let prevented = 0, blurred = 0
  h.day(1, 'payableDays').props.onKeyDown({ key: 'Enter', preventDefault() { prevented++ }, currentTarget: { blur() { blurred++; h.day(1, 'payableDays').props.onBlur() } } })
  await flush(h)
  assert.equal(prevented, 1); assert.equal(blurred, 1); assert.equal(h.saves.length, 1); assert.equal(h.saves[0][2][0].payableDays, 23)
})

test('background attendance transport uses the existing endpoint without a page loader or toast', async () => {
  const calls = [], service = {}
  new Function('exports', 'require', compile('../src/services/leaveAttendanceService.ts'))(service, name => {
    assert.equal(name, './apiClient')
    return { postJson: (...args) => { calls.push(args); return Promise.resolve({ ok: true, data: args[1].rows }) } }
  })
  await service.saveMonthlyAttendance(7, '2026-09', [monthlyRow(1)], { background: true })
  await service.saveMonthlyAttendance(7, '2026-09', [monthlyRow(1)])
  assert.equal(calls[0][0], '/api/leave-attendance/attendance/monthly')
  assert.equal(calls[0][3].loader, false); assert.equal(calls[0][3].toast, false)
  assert.equal(calls[1][3].loader, undefined); assert.equal(calls[1][3].toast, undefined)
})
