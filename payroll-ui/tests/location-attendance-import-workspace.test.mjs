import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const compile = file => ts.transpileModule(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const utilities = {}; new Function('exports', compile('utils/manualLocationAttendance.ts'))(utilities)
const selection = {}; new Function('exports', compile('utils/attendanceCellSelection.ts'))(selection)
const source = compile('components/ManualLocationAttendanceGrid.tsx')
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? ['children', 'message', 'description', 'footer'].map(key => text(node.props[key])).join(' ') : ''
const label = node => text(node).replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').trim()
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes }); return { promise, resolve } }
const employee = id => ({ employeeId: id, employeeCode: `EMP${id}`, employeeName: `Test employee ${id}`, workLocationId: 10, payrollDivisor: 31 })
const context = () => ({ calendarDays: 31, hasLocationRules: true, policyVersion: 'p', employeePolicyVersions: { 1: 'p1', 2: 'p2', 3: 'p3' }, needsPolicyReviewEmployeeIds: [], document: { version: 1, origin: 'ManualLocationGrid', clientId: 7, month: '2026-10', revision: 0, rows: [] }, employees: [employee(1), employee(2), { ...employee(3), lockedPayRunId: 44 }], locations: [{ id: 10, name: 'City A', clientId: 7, city: 'A', state: 'S' }, { id: 20, name: 'City B', clientId: 7, city: 'B', state: 'S' }], policyDays: [], recordedWorkingDays: [] })
const asSheet = sheet => ({ name: sheet.name, headers: sheet.rows[0].map(cell => String(typeof cell === 'object' ? cell.value : cell)), rows: sheet.rows.slice(1).map(row => row.map(cell => String(typeof cell === 'object' ? cell.value : cell))) })
function fileFor(ctx, location, from, to, id = 1) {
  const all = utilities.locationAttendanceRows(ctx)
  const row = { ...all.find(row => row.employeeId === id), workLocationId: location, days: Object.fromEntries(Array.from({ length: 31 }, (_, day) => [day + 1, day + 1 >= from && day + 1 <= to ? 'P' : 'N/A'])) }
  return { name: `location-${location}.xlsx`, sheets: [asSheet(utilities.locationAttendanceWorkbook(ctx, [row], { baselineRows: all })[0])] }
}

function mount(ctx, options = {}) {
  const slots = [], timers = new Map(), downloads = [], previews = [], saves = [], messages = []
  let cursor = 0, dirty = true, effects = [], tree, nextTimer = 0
  let props = { clientId: 7, reviewMonth: '2026-10', onMessage: (...args) => messages.push(args), onBack() {}, ...options.props }
  const different = (a, b) => !a || !b || a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]))
  const react = {
    useState: initial => { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useRef: initial => { const i = cursor++; return slots[i] ||= { current: initial } },
    useMemo: (fn, deps) => { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value },
    useEffect: (fn, deps) => { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) { const old = slots[i]; slots[i] = { deps, cleanup: old?.cleanup }; effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = fn() }) } },
  }
  const previousWindow = globalThis.window
  globalThis.window = { setTimeout: fn => { timers.set(++nextTimer, fn); return nextTimer }, clearTimeout: id => timers.delete(id) }
  const output = {}
  new Function('exports', 'require', source)(output, name => {
    if (name === 'react') return react
    if (name === 'react/jsx-runtime') return jsx
    if (name === 'antd') return new Proxy({}, { get: (_, key) => String(key) })
    if (name === '@ant-design/icons') return new Proxy({}, { get: (_, key) => String(key) })
    if (name === '../utils/manualLocationAttendance') return utilities
    if (name === '../utils/attendanceCellSelection') return selection
    if (name === '../utils/importPreview') return { parseImportPreviewSheets: options.parse || (async file => file.sheets) }
    if (name === '../utils/xlsx') return { downloadXlsx: (...args) => downloads.push(args) }
    if (name === '../services/manualLocationAttendanceService') return {
      getManualLocationAttendance: async () => ({ ok: true, data: ctx }),
      previewManualLocationAttendance: async (_, rows) => { previews.push(structuredClone(rows)); return { ok: true, data: { reviewHash: 'review', rows, policyDays: [], totals: utilities.reviewLocationAttendance(ctx, rows, false).map(row => ({ employeeId: row.employeeId, payrollDivisor: row.divisor, presentDays: row.present, payableDays: row.payable, complete: row.complete })) } } },
      saveManualLocationAttendance: async (_, rows, hash) => { saves.push({ rows: structuredClone(rows), hash }); return { ok: true, data: { ...ctx, document: { ...ctx.document, revision: 1, rows } } } },
    }
    return { default: name, PageHeaderPortal: 'PageHeaderPortal' }
  })
  function render(next) { if (next) { props = { ...props, ...next }; dirty = true } let count = 0; do { dirty = false; cursor = 0; effects = []; tree = output.default(props); effects.forEach(fn => fn()); if (++count > 25) throw Error('Render did not settle') } while (dirty); return tree }
  const walk = (predicate, node) => Array.isArray(node) ? node.flatMap(item => walk(predicate, item)) : node?.props ? [...(predicate(node.props, node) ? [node.props] : []), ...['children', 'footer', 'message', 'description'].flatMap(key => walk(predicate, node.props[key]))] : []
  const all = predicate => walk(predicate, tree)
  render()
  return { render, all, one: predicate => all(predicate)[0], text: () => text(tree), previews, saves, downloads, messages,
    table: () => all(p => p.ariaLabel === 'Location attendance calendar' && p.rows && p.dates)[0],
    within: (node, predicate) => walk(predicate, node),
    button: value => all(p => typeof p.onClick === 'function' && label(p.children) === value)[0],
    async flush(runTimers = false) { for (let count = 0; count < 8; count++) { await Promise.resolve(); render(); if (runTimers) { const due = [...timers.values()]; timers.clear(); due.forEach(fn => fn()) } } },
    async upload(files, inReview = false) { all(p => p['aria-label'] === (inReview ? 'Add more location attendance files' : 'Upload location day grid'))[0].onChange({ target: { files, value: 'upload' } }); await this.flush() },
    close() { slots.forEach(slot => slot?.cleanup?.()); globalThis.window = previousWindow },
  }
}

test('two separate files stage one combined employee grid and save only after the native review', async () => {
  const ctx = context(), view = mount(ctx)
  try {
    await view.flush()
    await view.upload([fileFor(ctx, 10, 1, 16), fileFor(ctx, 20, 17, 31)])
    assert.equal(view.saves.length, 0)
    assert.equal(view.table().rows.length, 4)
    assert.deepEqual(view.table().rows.filter(row => row.employeeId === 1).map(row => row.workLocationId), [10, 20])
    assert.match(view.text(), /2 files merged.*1 employees/)
    await view.flush(true)
    assert.equal(view.previews.at(-1).length, 2, 'only affected employee is reviewed, retaining both locations')
    const save = view.one(p => p.type === 'primary' && text(p.children).includes('Save review'))
    assert.equal(save.disabled, false)
    save.onClick(); await view.flush()
    assert.equal(view.saves.length, 1)
    assert.equal(view.saves[0].hash, 'review')
    assert.equal(utilities.reviewLocationAttendance(ctx, view.saves[0].rows)[0].payable, 31)
  } finally { view.close() }
})

test('another file can be added to an unsaved review without erasing the first location', async () => {
  const ctx = context(), view = mount(ctx)
  try {
    await view.flush(); await view.upload([fileFor(ctx, 10, 1, 16)])
    assert.equal(view.one(p => p['aria-label'] === 'Add more location attendance files').disabled, false)
    await view.upload([fileFor(ctx, 20, 17, 31)], true); await view.flush(true)
    const total = utilities.reviewLocationAttendance(ctx, view.previews.at(-1))[0]
    assert.equal(total.complete, true); assert.equal(total.payable, 31)
    assert.equal(view.saves.length, 0)
    assert.equal(view.table().rows.find(row => row.employeeId === 2).days[1], '', 'unrelated employee remains pending')
  } finally { view.close() }
})

test('multi-employee location creation skips locked/existing targets and exports the current scoped draft', async () => {
  const ctx = context(), view = mount(ctx)
  try {
    await view.flush()
    view.one(p => text(p.children) === 'Add employees / location').onClick(); view.render()
    const picker = view.one(p => p['aria-label'] === 'Employees for new location')
    assert.equal(picker.mode, 'multiple'); assert.deepEqual(picker.options.map(item => item.value), [1, 2])
    view.one(p => typeof p.onClick === 'function' && text(p.children).startsWith('Select all matching')).onClick(); view.render()
    view.one(p => p['aria-label'] === 'New work location').onChange(20); view.render()
    view.one(p => p.type === 'primary' && text(p.children).startsWith('Add location rows')).onClick(); view.render()
    assert.equal(view.table().rows.length, 4, 'location filter includes selected employees and all their locations')
    assert.deepEqual(view.table().rows.filter(row => row.workLocationId === 20).map(row => row.employeeId), [1, 2])
    view.one(p => text(p.children) === 'Download template').onClick()
    const sheet = view.downloads[0][1][0]
    assert.ok(sheet.rows[0].includes('Employee code')); assert.ok(sheet.rows[0].includes('Work location'))
    assert.equal(view.downloads[0][1][1].name, 'Work locations')
    assert.equal(view.saves.length, 0)
  } finally { view.close() }
})

test('a failed second file leaves the entire batch unchanged and permits retry', async () => {
  const ctx = context(), view = mount(ctx)
  try {
    await view.flush()
    const bad = fileFor(ctx, 20, 17, 31); bad.name = 'bad.xlsx'; bad.sheets[0].headers = ['wrong']
    await view.upload([fileFor(ctx, 10, 1, 16), bad])
    assert.match(view.text(), /bad\.xlsx:.*requires/)
    assert.equal(view.table().rows.length, 3); assert.equal(view.table().rows[0].days[1], '')
    assert.equal(view.one(p => p['aria-label'] === 'Upload location day grid').disabled, false)
    assert.equal(view.saves.length, 0)
  } finally { view.close() }
})

test('a file response arriving after client/month changes cannot modify the newer scope', async () => {
  const pending = deferred(), ctx = context(), view = mount(ctx, { parse: () => pending.promise })
  try {
    await view.flush()
    view.one(p => p['aria-label'] === 'Upload location day grid').onChange({ target: { files: [{ name: 'late.xlsx' }], value: '' } }); view.render()
    assert.equal(view.one(p => p['aria-label'] === 'Upload location day grid').disabled, true)
    view.render({ reviewMonth: '2026-11' }); await view.flush()
    pending.resolve(fileFor(ctx, 10, 1, 16).sheets); await view.flush()
    assert.doesNotMatch(view.text(), /files? merged/); assert.equal(view.saves.length, 0)
  } finally { view.close() }
})

const rowFor = (view, employeeId = 1, workLocationId = 10) => view.table().rows.find(row => row.employeeId === employeeId && row.workLocationId === workLocationId)
function clickCell(view, row, date, modifiers = {}) {
  view.table().onCellClick({ ctrlKey: false, metaKey: false, shiftKey: false, ...modifiers }, row, date)
  view.render()
}
function chooseStatus(view, value) { view.one(p => p['aria-label'] === 'Calendar attendance status').onChange(value); view.render() }
const rowButton = (view, row, value) => view.within(view.table().renderIdentity(row), p => typeof p.onClick === 'function' && label(p.children) === value)[0]
const selectedCount = view => view.table().rows.reduce((sum, row) => sum + view.table().dates.filter(date => view.table().isSelected(row, date)).length, 0)

test('Ctrl, Meta and Shift select distinct employee/location cells and apply only the selected rectangle', async () => {
  const ctx = context(), base = utilities.locationAttendanceRows(ctx)
  ctx.document.rows = [base[0], { ...base[0], workLocationId: 20, days: Object.fromEntries(Array.from({ length: 31 }, (_, day) => [day + 1, 'N/A'])) }, ...base.slice(1)]
  const view = mount(ctx)
  try {
    await view.flush()
    clickCell(view, rowFor(view), '2026-10-01', { ctrlKey: true })
    clickCell(view, rowFor(view), '2026-10-02', { metaKey: true })
    clickCell(view, rowFor(view, 1, 20), '2026-10-04', { shiftKey: true })
    assert.equal(selectedCount(view), 7)
    assert.equal(view.table().isSelected(rowFor(view, 1, 20), '2026-10-01'), false, 'location is part of cell identity')
    assert.equal(view.table().isSelected(rowFor(view, 2), '2026-10-02'), false)
    chooseStatus(view, 'N/A')
    view.button('Apply selected (7)').onClick(); view.render()
    assert.deepEqual([1, 2, 3, 4].map(day => rowFor(view).days[day]), ['N/A', 'N/A', 'N/A', 'N/A'])
    assert.equal(rowFor(view).days[5], '')
    assert.equal(rowFor(view, 2).days[2], '')
    assert.equal(selectedCount(view), 0)
    assert.equal(view.saves.length, 0, 'selection changes only the local draft')
  } finally { view.close() }
})

test('date header, row and all-cell selection protect policy, employment and saved payroll cells', async () => {
  const ctx = context()
  ctx.employees[0].applicableDays = [1, 2]
  ctx.policyDays = [{ employeeId: 2, day: 2, status: 'WO', present: 0, payable: 1, pending: false, reason: 'Saved weekly off' }]
  const view = mount(ctx)
  try {
    await view.flush()
    view.table().onDateClick('2026-10-02'); view.render()
    assert.equal(selectedCount(view), 1)
    assert.equal(view.table().isSelected(rowFor(view), '2026-10-02'), true)
    chooseStatus(view, 'A'); view.button('Apply selected (1)').onClick(); view.render()
    assert.equal(rowFor(view).days[2], 'A')
    assert.equal(rowFor(view, 2).days[2], 'WO')
    assert.equal(rowFor(view, 3).days[2], '')
    assert.match(view.table().getCell(rowFor(view, 2), '2026-10-02').title, /Saved weekly off/)
    assert.match(view.table().getCell(rowFor(view), '2026-10-03').title, /Outside.*employment dates/)
    assert.match(view.table().getCell(rowFor(view, 3), '2026-10-01').title, /saved payroll/i)
    rowButton(view, rowFor(view), 'Select row').onClick(); view.render()
    assert.equal(selectedCount(view), 2)
    view.button('Clear selection').onClick(); view.render()
    view.button('Select all cells').onClick(); view.render()
    assert.equal(selectedCount(view), 32)
    assert.equal(view.table().isSelected(rowFor(view, 2), '2026-10-02'), false)
    assert.equal(view.table().isSelected(rowFor(view), '2026-10-03'), false)
    assert.equal(view.table().isSelected(rowFor(view, 3), '2026-10-01'), false)
    chooseStatus(view, 'HD'); view.button('Apply selected (32)').onClick(); view.render()
    assert.equal(rowFor(view).days[1], 'HD'); assert.equal(rowFor(view).days[2], 'HD'); assert.equal(rowFor(view).days[3], 'N/A')
    assert.equal(rowFor(view, 2).days[1], 'HD'); assert.equal(rowFor(view, 2).days[2], 'WO')
    assert.equal(rowFor(view, 3).days[1], '')
    assert.equal(view.saves.length, 0)
  } finally { view.close() }
})

test('consecutive Shift-click and Shift-arrow extensions keep the original rectangle anchor', async () => {
  const ctx = context(), view = mount(ctx)
  try {
    await view.flush()
    clickCell(view, rowFor(view), '2026-10-02', { ctrlKey: true })
    clickCell(view, rowFor(view), '2026-10-04', { shiftKey: true })
    clickCell(view, rowFor(view, 2), '2026-10-06', { shiftKey: true })
    assert.equal(selectedCount(view), 10)
    assert.equal(view.table().isSelected(rowFor(view, 2), '2026-10-02'), true)
    view.table().onKeyboardSelect(rowFor(view, 2), '2026-10-08', true); view.render()
    assert.equal(selectedCount(view), 14)
    assert.equal(view.table().isSelected(rowFor(view), '2026-10-08'), true)
    assert.equal(view.table().isSelected(rowFor(view, 2), '2026-10-01'), false)
  } finally { view.close() }
})

test('original row apply and date scopes retain protected days and support a whole visible date column', async () => {
  const ctx = context()
  ctx.policyDays = [{ employeeId: 1, day: 2, status: 'H', present: 0, payable: 1, pending: false, reason: 'Saved holiday' }]
  const view = mount(ctx)
  try {
    await view.flush()
    chooseStatus(view, 'A')
    rowButton(view, rowFor(view), 'Apply row').onClick(); view.render()
    assert.equal(rowFor(view).days[1], 'A'); assert.equal(rowFor(view).days[2], 'H')
    assert.equal(rowFor(view, 2).days[1], '', 'row action never fills another employee')
    view.one(p => p['aria-label'] === 'Calendar date scope').onChange('weekends'); view.render()
    chooseStatus(view, 'P'); view.button('Apply scope').onClick(); view.render()
    assert.equal(rowFor(view, 2).days[3], 'P'); assert.equal(rowFor(view, 2).days[4], 'P')
    assert.equal(rowFor(view, 2).days[5], '')
    assert.equal(rowFor(view, 3).days[3], '', 'saved payroll remains locked')
    view.table().onDateClick('2026-10-05'); view.render()
    assert.equal(view.one(p => p['aria-label'] === 'Calendar date scope').value, 'date')
    chooseStatus(view, 'HD'); view.button('Apply scope').onClick(); view.render()
    assert.equal(rowFor(view).days[5], 'HD'); assert.equal(rowFor(view, 2).days[5], 'HD'); assert.equal(rowFor(view, 3).days[5], '')
    assert.ok(view.messages.some(([message]) => /protected.*skipped/.test(message)))
  } finally { view.close() }
})

test('Excel TSV paste is atomic, bounded and skips protected cells without changing another location', async () => {
  const ctx = context()
  ctx.employees[0].applicableDays = [1, 2]
  ctx.policyDays = [{ employeeId: 2, day: 2, status: 'WO', present: 0, payable: 1, pending: false, reason: 'Saved weekly off' }]
  const view = mount(ctx)
  try {
    await view.flush()
    view.table().onPasteCells('1\t0.5\tP\n0\tP\tA\nP\tA\tP', rowFor(view), '2026-10-01'); view.render()
    assert.deepEqual([1, 2, 3].map(day => rowFor(view).days[day]), ['P', 'HD', 'N/A'])
    assert.deepEqual([1, 2, 3].map(day => rowFor(view, 2).days[day]), ['A', 'WO', 'A'])
    assert.equal(rowFor(view, 3).days[1], '')
    const before = structuredClone(view.table().rows)
    view.table().onPasteCells('A\tgarbled', rowFor(view), '2026-10-01'); view.render()
    assert.match(view.text(), /Unknown attendance.*garbled/)
    assert.deepEqual(view.table().rows, before, 'invalid value rejects the entire pasted rectangle')
    view.table().onPasteCells('P\tA', rowFor(view, 2), '2026-10-31'); view.render()
    assert.match(view.text(), /beyond the visible employees or selected attendance month/)
    assert.deepEqual(view.table().rows, before, 'out-of-month paste changes nothing')
    assert.equal(view.saves.length, 0)
  } finally { view.close() }
})

test('one pasted status fills a multi-cell selection and Delete restores Pending without saving', async () => {
  const ctx = context(), view = mount(ctx)
  try {
    await view.flush()
    clickCell(view, rowFor(view), '2026-10-01', { ctrlKey: true })
    clickCell(view, rowFor(view, 2), '2026-10-03', { metaKey: true })
    view.table().onPasteCells('0.5', rowFor(view), '2026-10-01'); view.render()
    assert.equal(rowFor(view).days[1], 'HD'); assert.equal(rowFor(view, 2).days[3], 'HD')
    assert.equal(rowFor(view).days[3], '')
    clickCell(view, rowFor(view), '2026-10-01', { ctrlKey: true })
    clickCell(view, rowFor(view, 2), '2026-10-03', { ctrlKey: true })
    view.table().onClearCells(rowFor(view), '2026-10-01'); view.render()
    assert.equal(rowFor(view).days[1], ''); assert.equal(rowFor(view, 2).days[3], '')
    assert.equal(view.table().getCell(rowFor(view), '2026-10-01').text, 'Pending')
    assert.equal(view.saves.length, 0)
  } finally { view.close() }
})

test('a normal cell click opens only that cell editor while names, location and controls remain readable', async () => {
  const ctx = context(), view = mount(ctx)
  try {
    await view.flush()
    const row = rowFor(view), identity = view.table().renderIdentity(row)
    assert.match(label(identity), /Test employee 1.*EMP1.*City A/)
    for (const name of ['Apply row', 'Select row', 'Remove location']) {
      const control = rowButton(view, row, name)
      assert.ok(control)
      assert.ok(Array.isArray(control.children) && control.children[0]?.props, `${name} has an icon`)
    }
    for (const name of ['Download template', 'Add employees / location', 'Refresh', 'Select cells', 'Select all cells', 'Apply scope']) assert.ok(view.button(name)?.icon, `${name} has an icon`)
    assert.ok(view.one(p => p['aria-label'] === 'Search employee or location').prefix)
    assert.ok(view.one(p => p['aria-label'] === 'Location attendance status filter').suffixIcon)
    assert.ok(view.one((p, node) => node.type === 'details' && /Move location dates/.test(text(p.children)) && !p.open), 'optional date transfer starts collapsed')
    clickCell(view, row, '2026-10-04')
    assert.equal(view.table().isEditing(row, '2026-10-04'), true)
    assert.equal(view.table().isEditing(row, '2026-10-05'), false)
    const editor = view.table().renderEditor(row, '2026-10-04')
    assert.deepEqual(editor.props.options.map(option => option.value), ['', 'P', 'A', 'HD', 'N/A'])
    editor.props.onChange('HD'); view.render()
    assert.equal(rowFor(view).days[4], 'HD')
    assert.equal(view.table().isEditing(rowFor(view), '2026-10-04'), false)
    assert.equal(view.saves.length, 0)
  } finally { view.close() }
})

test('search, status, location and month changes clear selected cells rather than applying to hidden rows', async () => {
  const ctx = context(), view = mount(ctx)
  try {
    await view.flush()
    const select = () => { clickCell(view, rowFor(view), '2026-10-01', { ctrlKey: true }); assert.equal(selectedCount(view), 1) }
    select()
    view.one(p => p['aria-label'] === 'Search employee or location').onChange({ target: { value: 'EMP2' } }); view.render()
    assert.equal(selectedCount(view), 0); assert.deepEqual(view.table().rows.map(row => row.employeeId), [2])
    view.one(p => p['aria-label'] === 'Search employee or location').onChange({ target: { value: '' } }); view.render()
    select()
    view.one(p => p['aria-label'] === 'Location attendance status filter').onChange('Saved payroll'); view.render()
    assert.equal(selectedCount(view), 0); assert.deepEqual(view.table().rows.map(row => row.employeeId), [3])
    view.one(p => p['aria-label'] === 'Location attendance status filter').onChange(''); view.render()
    select()
    view.one(p => p['aria-label'] === 'Location day grid work location').onChange(10); view.render()
    assert.equal(selectedCount(view), 0)
    select()
    view.render({ reviewMonth: '2026-11' }); await view.flush()
    assert.equal(selectedCount(view), 0)
    assert.equal(view.table().dates[0], '2026-11-01')
    assert.equal(view.saves.length, 0)
  } finally { view.close() }
})

test('Move dates uses target holiday eligibility, explicit fill and the existing WO or approved-leave alternative', async () => {
  const scoped = { employeeId: 1, day: 1, status: 'H', present: 0, payable: 1, pending: false, reason: 'City A holiday', holidayWorkLocationIds: [10] }
  const off = { employeeId: 1, day: 1, status: 'WO', present: 0, payable: 0, pending: false, reason: 'Unpaid weekly-off rule' }
  const leave = { employeeId: 1, day: 1, status: 'CL', present: 0, payable: .5, pending: false, reason: 'Approved leave' }
  for (const scenario of [
    { policies: [scoped], fill: 'P', expected: 'P', protected: false },
    { policies: [scoped], fill: '', expected: '', protected: false },
    { policies: [scoped, off], fill: 'P', expected: 'WO', protected: true },
    { policies: [scoped, leave], fill: 'P', expected: 'CL', protected: true },
    { policies: [off], fill: 'P', expected: 'WO', protected: true },
  ]) {
    const ctx = context(); ctx.employees = [{ ...ctx.employees[0], applicableDays: [1] }]; ctx.policyDays = scenario.policies
    const base = utilities.locationAttendanceRows(ctx)[0]
    ctx.document.rows = [base, { ...base, workLocationId: 20, days: Object.fromEntries(Array.from({ length: 31 }, (_, day) => [day + 1, 'N/A'])) }]
    const view = mount(ctx, { props: { initialContext: ctx } })
    try {
      await view.flush()
      assert.equal(view.table().isCellDisabled(rowFor(view, 1, 20), '2026-10-01'), scenario.protected)
      view.one(p => p['aria-label'] === 'Location row to fill').onChange('1:20'); view.render()
      chooseStatus(view, scenario.fill)
      view.button('Move dates here').onClick(); view.render()
      assert.equal(rowFor(view, 1, 10).days[1], 'N/A')
      assert.equal(rowFor(view, 1, 20).days[1], scenario.expected)
      assert.equal(view.saves.length, 0)
    } finally { view.close() }
  }
})

test('legacy initialContext with no holiday-scope field keeps employee-wide H protected when moved', async () => {
  const ctx = context(); ctx.employees = [{ ...ctx.employees[0], applicableDays: [1] }]
  ctx.policyDays = [{ employeeId: 1, day: 1, status: 'H', present: 0, payable: 1, pending: false, reason: 'Saved holiday' }]
  const base = utilities.locationAttendanceRows(ctx)[0]
  ctx.document.rows = [base, { ...base, workLocationId: 20, days: { ...base.days, 1: 'N/A' } }]
  const view = mount(ctx, { props: { initialContext: ctx } })
  try {
    await view.flush()
    assert.equal(view.table().isCellDisabled(rowFor(view, 1, 20), '2026-10-01'), true)
    view.one(p => p['aria-label'] === 'Location row to fill').onChange('1:20'); view.render()
    view.button('Move dates here').onClick(); view.render()
    assert.equal(rowFor(view, 1, 10).days[1], 'N/A'); assert.equal(rowFor(view, 1, 20).days[1], 'H')
  } finally { view.close() }
})
