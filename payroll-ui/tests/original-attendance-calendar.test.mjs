import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const compile = path => ts.transpileModule(readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const utility = path => { const exports = {}; new Function('exports', compile(path))(exports); return exports }
const selection = utility('utils/attendanceCellSelection.ts'), shifts = utility('shared/attendanceShift.ts'), locationCalendar = utility('utils/locationAttendanceCalendar.ts')
const source = compile('components/ManualAttendanceManager.tsx') + '\nexports.TestTarget=AttendanceCalendar;'
const employee = id => ({ employeeId: id, employeeCode: `EMP${id}`, employeeName: `Employee ${id}`, clientId: 7, department: 'Operations', workLocationId: 10, workWeek: 'All days', workingDays: 31, presentDays: 0, payableDays: 0, lopDays: 31, remarks: '' })
const daily = (employeeId, date, status) => ({ employeeId, attendanceDate: date, status, id: 1, clientId: 7, payableValue: 1, remarks: '', totalHours: 0, checkInTime: null, checkOutTime: null })
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? ['children', 'message', 'description', 'footer', 'extra', 'title'].map(key => text(node.props[key])).join(' ') : ''
const walk = (predicate, node) => Array.isArray(node) ? node.flatMap(item => walk(predicate, item)) : node?.props ? [...(predicate(node.props, node) ? [node.props] : []), ...['children', 'footer', 'message', 'description', 'extra', 'title', 'action'].flatMap(key => walk(predicate, node.props[key]))] : []

function mount(options = {}) {
  const slots = [], messages = [], saves = []
  let cursor = 0, dirty = true, effects = [], tree
  const different = (a, b) => !a || !b || a.length !== b.length || a.some((value, index) => !Object.is(value, b[index]))
  const react = {
    useState: initial => { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useRef: initial => { const i = cursor++; return slots[i] ||= { current: initial } },
    useMemo: (fn, deps) => { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value },
    useEffect: (fn, deps) => { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) { const previous = slots[i]; slots[i] = { deps, cleanup: previous?.cleanup, create: fn }; effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = fn() }) } },
  }
  const ctx = {
    settings: { clientId: 7, checkInTime: '09:00:00', checkOutTime: '18:00:00', minimumHoursForHalfDay: 4, minimumHoursForFullDay: 8, maximumHoursAllowedForFullDay: 12, rules: { allowManualHalfDay: options.halfDay !== false } },
    preferences: { workLocationId: 0, workWeek: options.workWeek || 'All days', attendanceCycleStartDay: 1, attendanceCycleEndDay: 31 },
    schedule: { workWeek: options.workWeek || 'All days' }, holidays: [], leaveBalances: [{ employeeId: 2, leaveTypeCode: 'CL', balance: 31 }],
  }
  const output = {}, monthly = options.monthly || [employee(1), employee(2)]
  new Function('exports', 'require', source)(output, name => {
    if (name === 'react') return react
    if (name === 'react/jsx-runtime') return jsx
    if (name === 'antd') return { Alert: 'Alert', Button: 'Button', Card: 'Card', Input: 'Input', Space: 'Space', Typography: { Title: 'Title', Text: 'Text' } }
    if (name === '@ant-design/icons') return new Proxy({}, { get: (_, name) => String(name) })
    if (name === '../shared/attendanceShift') return shifts
    if (name === '../utils/attendanceCellSelection') return selection
    if (name === '../utils/locationAttendanceCalendar') return locationCalendar
    if (name === '../services/manualLocationAttendanceService') return { getManualLocationAttendance: async (_client, month) => options.locationError ? { ok: false, error: options.locationError } : { ok: true, data: options.locationContext || { document: { clientId: 7, month, rows: [] }, employees: [], policyDays: [], needsPolicyReview: false, needsPolicyReviewEmployeeIds: [] } } }
    if (name === '../utils/reviewedExtraPaidUnits') return { hasReviewedExtraPaidUnits: () => false, monthlyAttendanceHasIssue: () => false }
    if (name === '../services/leaveAttendanceService') return {
      getAttendanceReviewContextResult: async () => options.contextError ? ({ ok: false, error: options.contextError }) : ({ ok: true, data: ctx }), getMonthlyAttendanceResult: async () => ({ ok: true, data: monthly }),
      getLeaveTypesResult: async () => ({ ok: true, data: [{ isActive: true, code: 'CL', name: 'Casual leave', type: 'Paid', allowNegativeLeaveBalance: false }] }),
      getDailyAttendanceGridResult: async () => ({ ok: true, data: options.daily || [] }),
      startDailyAttendanceBatchJob: async (...args) => { saves.push(args); return { ok: false, error: 'No real save in this test.' } },
    }
    if (name === '../services/settingsService') return { getDropdownsResult: async () => ({ ok: true, data: [] }), getWorkLocationsResult: async () => options.locationError ? { ok: false, error: options.locationError } : { ok: true, data: options.locations || [] } }
    return { default: name, PageHeaderPortal: 'PageHeaderPortal' }
  })
  const props = { clientId: 7, reviewMonth: options.month || '2026-10', onReviewMonthChange() {}, onMessage: (...args) => messages.push(args), onOpenLocationGrid() {} }
  const render = () => { let iterations = 0; do { dirty = false; cursor = 0; effects = []; tree = output.TestTarget(props); effects.forEach(fn => fn()); if (++iterations > 25) throw Error('Render did not settle') } while (dirty); return tree }
  const all = predicate => walk(predicate, tree)
  render()
  return { render, messages, saves, all, one: predicate => all(predicate)[0], text: () => text(tree),
    replayMountEffects() { const mounted = slots.filter(slot => slot?.create); mounted.forEach(slot => slot.cleanup?.()); mounted.forEach(slot => { slot.cleanup = slot.create() }); render() },
    grid: () => all(p => p.ariaLabel === 'Employee attendance calendar')[0],
    button: label => all(p => typeof p.onClick === 'function' && text(p.children).trim() === label)[0],
    bulkStatus(value) { all(p => p.options?.some?.(choice => choice.value === 'Present'))[0].onChange(value); render() },
    rowButton(row, label) { return walk(p => typeof p.onClick === 'function' && text(p.children).trim() === label, this.grid().renderIdentity(row))[0] },
    async flush() { for (let i = 0; i < 8; i++) { await Promise.resolve(); render() } },
    close() { slots.forEach(slot => slot?.cleanup?.()) },
  }
}

const event = extras => ({ ctrlKey: false, metaKey: false, shiftKey: false, ...extras })

const splitLocationFixture = () => {
  const rows = [769, 770].map((workLocationId, part) => {
    const days = {}, resolvedDays = {}
    for (let day = 1; day <= 31; day++) {
      const owns = part === 0 ? day <= 15 : day > 15
      const weeklyOff = [5, 6, 12, 13, 19, 20, 26, 27].includes(day)
      days[day] = !owns ? 'N/A' : weeklyOff ? 'WO' : 'P'
      if (owns && weeklyOff) resolvedDays[day] = { employeeId: 1, day, status: 'WO', present: 0, payable: 1, pending: false, reason: 'Synthetic paid weekly off' }
    }
    return { employeeId: 1, workLocationId, payrollDivisor: 31, days, resolvedDays }
  })
  return { calendarDays: 31, document: { clientId: 7, month: '2026-12', rows }, employees: [{ employeeId: 1 }], policyDays: [], needsPolicyReview: false, needsPolicyReviewEmployeeIds: [] }
}

test('saved December 15+16 location dates reconcile Present 23 / Payable 31 in Date calendar without a save', async () => {
  const source = splitLocationFixture(), before = structuredClone(source)
  const projection = locationCalendar.locationAttendanceCalendar([], [source], 7)
  assert.equal(projection.length, 31)
  assert.equal(projection.filter(row => row.status === 'Present').length, 23)
  assert.equal(projection.reduce((total, row) => total + row.payableValue, 0), 31)
  assert.equal(projection.some(row => row.locationSource.reviewRequired), false)
  assert.deepEqual(source, before, 'read-only projection never rewrites the saved document')
  const view = mount({ month: '2026-12', locationContext: source, monthly: [{ ...employee(1), presentDays: 23, payableDays: 31, lopDays: 0 }] })
  try {
    await view.flush(); const grid = view.grid(), row = grid.rows[0]
    assert.match(text(grid.renderIdentity(row)), /Ready.*Pay.*31\.0.*LOP.*0\.0.*Miss.*0/)
    assert.equal(grid.getCell(row, '2026-12-01').text, 'P')
    assert.equal(grid.getCell(row, '2026-12-05').hoursText, 'Paid')
    assert.equal(grid.getCell(row, '2026-12-05').text, 'WO')
    assert.equal(grid.isCellDisabled(row), true)
    assert.equal(view.saves.length, 0); assert.deepEqual(view.messages, [])
  } finally { view.close() }
})

test('flat bulk, selection, paste and import cannot overwrite saved location ownership; normal employees remain editable', async () => {
  const view = mount({ month: '2026-12', locationContext: splitLocationFixture() })
  try {
    await view.flush(); let grid = view.grid(), [split, normal] = grid.rows
    grid.onCellClick(event({}), split, grid.dates[0]); view.render()
    assert.equal(view.grid().isEditing(split, grid.dates[0]), false)
    view.rowButton(split, 'Apply row').onClick(); view.render()
    assert.equal(view.grid().getCell(split, grid.dates[0]).text, 'P')
    view.button('Select all cells').onClick(); view.render(); grid = view.grid()
    assert.equal(grid.dates.some(date => grid.isSelected(split, date)), false)
    assert.equal(grid.dates.every(date => grid.isSelected(normal, date)), true)
    grid.onPasteCells('A\nA', split, grid.dates[0]); view.render()
    assert.match(view.messages.at(-1)[0], /saved location attendance/)
    assert.equal(view.grid().getCell(normal, grid.dates[0]).status, '', 'a rejected mixed paste is atomic')
    const csv = ['EmployeeCode,' + grid.dates.join(','), 'EMP1,' + grid.dates.map(() => 'A').join(',')].join('\n')
    await view.one(p => p.type === 'file' && p.accept === '.csv,text/csv').onChange({ target: { files: [{ text: async () => csv }], value: '' } }); view.render()
    assert.match(view.messages.at(-1)[0], /Import it in Location calendar/)
    assert.equal(view.saves.length, 0)
    view.grid().onPasteCells('A', normal, grid.dates[0]); view.render()
    assert.equal(view.grid().getCell(normal, grid.dates[0]).status, 'A')
    assert.equal(view.grid().getCell(split, grid.dates[0]).text, 'P')
  } finally { view.close() }
})

test('incomplete or changed location policy is marked for review without inventing dates from monthly totals', async () => {
  const source = splitLocationFixture(); delete source.document.rows[0].days[1]; delete source.document.rows[1].days[1]
  source.needsPolicyReview = true; source.needsPolicyReviewEmployeeIds = [1]
  const view = mount({ month: '2026-12', locationContext: source, monthly: [{ ...employee(1), presentDays: 23, payableDays: 31, lopDays: 0 }] })
  try {
    await view.flush(); const grid = view.grid(), row = grid.rows[0]
    assert.match(text(grid.renderIdentity(row)), /Check values.*Miss.*1/)
    assert.equal(grid.getCell(row, grid.dates[0]).text, '-')
    assert.equal(grid.getCell(row, '2026-12-05').hoursText, 'Review')
    assert.equal(grid.isCellDisabled(row), true); assert.equal(view.saves.length, 0)
  } finally { view.close() }
})

test('an unavailable location source shows a persistent retry instead of a successful empty Date calendar', async () => {
  const view = mount({ locationError: 'Synthetic location source unavailable' })
  try {
    await view.flush()
    assert.match(view.text(), /Attendance could not be loaded.*Synthetic location source unavailable/)
    assert.ok(view.button('Retry attendance'))
    assert.equal(view.grid().disabled, true); assert.equal(view.saves.length, 0)
  } finally { view.close() }
})

test('Date readiness keeps missing Present unknown while an explicit zero remains a valid saved monthly amount', async () => {
  const view = mount({ monthly: [{ ...employee(1), presentDays: null }, employee(2)] })
  try {
    await view.flush(); const grid = view.grid()
    assert.match(text(grid.renderIdentity(grid.rows[0])), /Missing attendance/)
    assert.match(text(grid.renderIdentity(grid.rows[1])), /Ready/)
    assert.equal(view.saves.length, 0)
  } finally { view.close() }
})

test('Date calendar finishes loading and shows eligible employees after React StrictMode replays mount effects', async () => {
  const view = mount()
  try {
    view.replayMountEffects()
    await view.flush()
    assert.equal(view.grid().rows.length, 2, 'a replayed mount must not discard every roster response')
    assert.equal(view.button('Refresh review').loading, false)
    assert.deepEqual(view.messages, [])
    assert.equal(view.saves.length, 0)
  } finally { view.close() }
})

test('a failed Date calendar request after a mount replay ends loading and reports the error instead of showing a permanent empty loading view', async () => {
  const view = mount({ contextError: 'Synthetic unavailable attendance context' })
  try {
    view.replayMountEffects()
    await view.flush()
    assert.equal(view.button('Refresh review').loading, false)
    assert.deepEqual(view.messages, [['Synthetic unavailable attendance context', 'error']])
    assert.equal(view.saves.length, 0)
  } finally { view.close() }
})

test('original calendar keeps its controls while the shared grid supports Ctrl and a cross-row Shift range', async () => {
  const view = mount()
  try {
    await view.flush(); let grid = view.grid()
    assert.equal(grid.rows.length, 2); assert.equal(grid.dates.length, 31)
    assert.ok(view.button('Apply scope')); assert.ok(view.button('Select cells')); assert.ok(view.button('Select all cells')); assert.ok(view.button('Export'))
    grid.onCellClick(event({ ctrlKey: true }), grid.rows[0], grid.dates[0]); view.render()
    grid = view.grid(); grid.onCellClick(event({ shiftKey: true }), grid.rows[1], grid.dates[2]); view.render()
    grid = view.grid()
    assert.equal(grid.rows.flatMap(row => grid.dates.filter(date => grid.isSelected(row, date))).length, 6)
    assert.equal(grid.isEditing(grid.rows[0], grid.dates[0]), false)
    grid.onCellClick(event({ metaKey: true }), grid.rows[1], grid.dates[2]); view.render()
    assert.equal(view.grid().isSelected(grid.rows[1], grid.dates[2]), false)
    assert.equal(view.saves.length, 0)
  } finally { view.close() }
})

test('date headers, Select row and Select all cells select their full visible scope', async () => {
  const view = mount()
  try {
    await view.flush(); let grid = view.grid()
    grid.onDateClick(grid.dates[4]); view.render(); grid = view.grid()
    assert.equal(grid.selectedDate, '2026-10-05')
    assert.ok(grid.rows.every(row => grid.isSelected(row, '2026-10-05')))
    assert.equal(grid.rows.flatMap(row => grid.dates.filter(date => grid.isSelected(row, date))).length, 2)
    view.rowButton(grid.rows[1], 'Select row').onClick(); view.render(); grid = view.grid()
    assert.equal(grid.dates.filter(date => grid.isSelected(grid.rows[1], date)).length, 31)
    assert.equal(grid.dates.filter(date => grid.isSelected(grid.rows[0], date)).length, 0)
    view.button('Select all cells').onClick(); view.render(); grid = view.grid()
    assert.equal(grid.rows.flatMap(row => grid.dates.filter(date => grid.isSelected(row, date))).length, 62)
  } finally { view.close() }
})

test('consecutive Shift clicks and arrows retain the first anchor until a non-Shift action sets another', async () => {
  for (const input of ['click', 'keyboard']) {
    const view = mount()
    try {
      await view.flush()
      const select = (rowIndex, dateIndex, extend) => {
        const grid = view.grid(), row = grid.rows[rowIndex], date = grid.dates[dateIndex]
        if (input === 'click') grid.onCellClick(event({ ctrlKey: !extend, shiftKey: extend }), row, date)
        else grid.onKeyboardSelect(row, date, extend)
        view.render()
      }
      // Shift may be the first keyboard action after focus enters the grid.
      select(0, 4, input === 'keyboard')
      select(1, 6, true)
      select(1, 1, true)
      let grid = view.grid()
      assert.equal(grid.rows.flatMap(row => grid.dates.filter(date => grid.isSelected(row, date))).length, 12, input)
      assert.equal(grid.isSelected(grid.rows[0], grid.dates[1]), true, input)
      select(0, 9, false)
      select(1, 11, true)
      grid = view.grid()
      assert.equal(grid.isSelected(grid.rows[0], grid.dates[10]), true, input)
      assert.equal(grid.isSelected(grid.rows[0], grid.dates[8]), false, input)
      assert.equal(view.saves.length, 0)
    } finally { view.close() }
  }
})

test('the first Shift arrow includes the focused origin and retains it across later extensions', async () => {
  const view = mount()
  try {
    await view.flush(); let grid = view.grid()
    grid.onKeyboardSelect(grid.rows[0], grid.dates[5], true, { row: grid.rows[0], date: grid.dates[4] }); view.render(); grid = view.grid()
    assert.equal(grid.isSelected(grid.rows[0], grid.dates[4]), true)
    assert.equal(grid.isSelected(grid.rows[0], grid.dates[5]), true)
    grid.onKeyboardSelect(grid.rows[1], grid.dates[7], true); view.render(); grid = view.grid()
    assert.equal(grid.rows.flatMap(row => grid.dates.filter(date => grid.isSelected(row, date))).length, 8)
    assert.ok(grid.selectionToken instanceof Set)
  } finally { view.close() }
})

test('scope and row bulk still protect weekly-off and leave days while explicit selected-cell apply is retained', async () => {
  const view = mount({ workWeek: 'Sunday off', daily: [daily(2, '2026-10-06', 'CL')] })
  try {
    await view.flush(); view.bulkStatus('A'); view.button('Apply scope').onClick(); view.render()
    let grid = view.grid()
    assert.equal(grid.getCell(grid.rows[0], '2026-10-01').status, 'A')
    assert.equal(grid.getCell(grid.rows[0], '2026-10-04').status, 'WO')
    assert.equal(grid.getCell(grid.rows[1], '2026-10-06').status, 'CL')
    view.bulkStatus('Present'); view.rowButton(grid.rows[1], 'Apply row').onClick(); view.render(); grid = view.grid()
    assert.equal(grid.getCell(grid.rows[1], '2026-10-02').status, 'Present')
    assert.equal(grid.getCell(grid.rows[1], '2026-10-04').status, 'WO')
    assert.equal(grid.getCell(grid.rows[1], '2026-10-06').status, 'CL')
    view.bulkStatus('A'); grid = view.grid()
    grid.onDateClick('2026-10-04'); view.render()
    view.one(p => typeof p.onClick === 'function' && /^Apply selected \(\s*2\s*\)/.test(text(p.children).trim())).onClick(); view.render(); grid = view.grid()
    assert.equal(grid.getCell(grid.rows[0], '2026-10-04').status, 'A')
    assert.equal(grid.getCell(grid.rows[1], '2026-10-04').status, 'A')
    assert.equal(view.saves.length, 0)
  } finally { view.close() }
})

test('Excel paste uses the original status, time, leave and half-day parser and remains unsaved', async () => {
  const view = mount()
  try {
    await view.flush(); let grid = view.grid()
    grid.onPasteCells('P\tA\n0.5\tCL', grid.rows[0], grid.dates[0]); view.render(); grid = view.grid()
    assert.equal(grid.getCell(grid.rows[0], grid.dates[0]).status, 'Present')
    assert.equal(grid.getCell(grid.rows[0], grid.dates[1]).status, 'A')
    assert.equal(grid.getCell(grid.rows[1], grid.dates[0]).status, 'P.5')
    assert.equal(grid.getCell(grid.rows[1], grid.dates[1]).status, 'CL')
    grid.onPasteCells('P 09:15-18:30', grid.rows[0], grid.dates[2]); view.render(); grid = view.grid()
    assert.equal(grid.getCell(grid.rows[0], grid.dates[2]).row.checkInTime, '09:15:00')
    assert.equal(grid.getCell(grid.rows[0], grid.dates[2]).row.checkOutTime, '18:30:00')
    assert.equal(view.saves.length, 0)
    assert.ok(view.all(p => typeof p.onClick === 'function' && /^Save/.test(text(p.children).trim())).some(p => !p.disabled))
  } finally { view.close() }
})

test('unsupported values, malformed times, disabled half-days and out-of-grid rectangles leave all cells unchanged', async () => {
  const view = mount({ halfDay: false })
  try {
    await view.flush(); let grid = view.grid()
    for (const [value, start] of [['P\tUNKNOWN', 0], ['P 99:15-18:00', 0], ['0.5', 0], ['P\tA', 30]]) {
      grid.onPasteCells(value, grid.rows[0], grid.dates[start]); view.render(); grid = view.grid()
      assert.equal(grid.getCell(grid.rows[0], grid.dates[0]).status, '')
      assert.equal(grid.getCell(grid.rows[0], grid.dates[30]).status, '')
    }
    assert.equal(view.messages.filter(([, tone]) => tone === 'warning').length, 4)
    assert.equal(view.saves.length, 0)
    assert.equal(view.button('Save').disabled, true)
  } finally { view.close() }
})

test('Date calendar export joins WorkLocation and State by client/location identity without changing day cells', async () => {
  const locations = [{ id: 10, clientId: 7, name: 'Shared name', state: 'Delhi' }, { id: 10, clientId: 8, name: 'Foreign name', state: 'Foreign state' }, { id: 20, clientId: 7, name: 'Shared name', state: '' }]
  const view = mount({ locations, monthly: [employee(1), { ...employee(2), workLocationId: 20 }, { ...employee(3), workLocationId: 30 }] })
  const originalDocument = globalThis.document, originalCreate = URL.createObjectURL, originalRevoke = URL.revokeObjectURL
  let blob, clicked = 0
  globalThis.document = { createElement: () => ({ click() { clicked++ } }) }
  URL.createObjectURL = value => { blob = value; return 'blob:synthetic-attendance' }; URL.revokeObjectURL = () => {}
  try {
    await view.flush(); await view.button('Export').onClick()
    const lines = (await blob.text()).split('\r\n').map(line => line.split(','))
    assert.deepEqual(lines[0].slice(0, 8), ['EmployeeCode', 'EmployeeName', 'EmployeeId', 'Department', 'WorkLocationId', 'WorkLocation', 'State', '2026-10-01'])
    assert.deepEqual(lines.slice(1).map(cells => cells.slice(4, 7)), [['10', 'Shared name', 'Delhi'], ['20', 'Shared name', ''], ['30', '', '']])
    assert.equal(lines[0].length, 38); assert.equal(clicked, 1); assert.equal(view.saves.length, 0)
  } finally { view.close(); globalThis.document = originalDocument; URL.createObjectURL = originalCreate; URL.revokeObjectURL = originalRevoke }
})
