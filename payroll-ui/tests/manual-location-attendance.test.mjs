import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = readFileSync(new URL('../src/utils/manualLocationAttendance.ts', import.meta.url), 'utf8')
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const utils = {}; new Function('exports', code)(utils)
const context = (month = '2026-10', calendarDays = 31) => ({ calendarDays, policyDays: [], hasLocationRules: true, policyVersion: 'proof', employeePolicyVersions: { 1: 'proof' }, needsPolicyReview: false,
  document: { clientId: 7, month, revision: 3, version: 1, origin: 'ManualLocationGrid', rows: [] },
  employees: [{ employeeId: 1, employeeCode: 'E1', employeeName: 'Employee One', workLocationId: 10, payrollDivisor: calendarDays, applicableDays: [1, 2] }],
  locations: [{ id: 10, name: 'Location A' }, { id: 20, name: 'Location B' }] })
const row = (c, location = 10, first = 'P') => ({ employeeId: 1, workLocationId: location, payrollDivisor: c.calendarDays, days: Object.fromEntries(Array.from({ length: c.calendarDays }, (_, day) => [day + 1, day ? 'N/A' : first])) })
const sheet = workbook => ({ headers: workbook.rows[0], rows: workbook.rows.slice(1).map(cells => cells.map(cell => String(typeof cell === 'object' ? cell.value : cell))) })
const simple = (c, rows, baselineRows = rows) => sheet(utils.locationAttendanceWorkbook(c, rows, { baselineRows })[0])
const setCell = (file, rowIndex, header, value) => { file.rows[rowIndex][file.headers.indexOf(header)] = String(value); return file }

test('same employee different locations is one monthly summary with a shared divisor', () => {
  const c = context(), a = row(c), b = row(c, 20, 'N/A'); b.days[2] = '1'
  assert.deepEqual(utils.reviewLocationAttendance(c, [a, b]), [{ employeeId: 1, present: 2, payable: 2, pending: 0, complete: true, divisor: 31 }])
  b.payrollDivisor = 30
  assert.throws(() => utils.reviewLocationAttendance(c, [a, b]), /share one monthly divisor/)
})
test('a location filter includes a transferred employee and keeps all their parts for completeness', () => {
  const c = context(), a = row(c), b = row(c, 20, 'N/A'), unrelated = { ...row(c), employeeId: 2 }
  assert.deepEqual(utils.selectLocationAttendanceRows([a, b, unrelated], 20), [a, b])
  assert.deepEqual(utils.selectLocationAttendanceRows([a, b, unrelated], 0), [a, b, unrelated])
})
test('two half-days combine once and overlapping full days or duplicate location rows fail', () => {
  const c = context()
  assert.equal(utils.reviewLocationAttendance(c, [row(c, 10, '0.5'), row(c, 20, 'HD')])[0].payable, 1)
  assert.throws(() => utils.reviewLocationAttendance(c, [row(c), row(c, 20)]), /Employee One.*E1.*day 1.*overlapping/)
  assert.throws(() => utils.reviewLocationAttendance(c, [row(c), row(c)]), /each employee\/location must occur once/)
})
test('Pending, N/A and explicit zero remain distinct through workbook roundtrip', () => {
  const c = context(), a = row(c, 10, '0'); a.days[2] = ''; a.days[3] = 'N/A'
  const file = sheet(utils.locationAttendanceWorkbook(c, [a])[0])
  const imported = utils.readLocationAttendanceWorkbook(c, [a], file)
  assert.equal(imported[0].days[1], 'A'); assert.equal(imported[0].days[2], ''); assert.equal(imported[0].days[3], 'N/A')
  assert.equal(utils.reviewLocationAttendance(c, imported)[0].complete, false)
})
test('month grid has exactly 28, 29, 30 or 31 date columns', () => {
  for (const [month, count] of [['2026-02', 28], ['2028-02', 29], ['2026-04', 30], ['2026-10', 31]]) {
    const c = context(month, count), file = utils.locationAttendanceWorkbook(c, [row(c)])[0]
    assert.equal(file.rows[0].length, count + 11)
    assert.equal(file.rows[0].at(-1), `${month}-${count}`)
    assert.equal(utils.readLocationAttendanceWorkbook(c, [row(c)], sheet(file))[0].payrollDivisor, count)
  }
})
test('legacy portal upload keeps strict client/month/revision and ID/name identities while retaining omitted locations', () => {
  const c = context(), a = row(c), b = row(c, 20, 'N/A'), original = sheet(utils.locationAttendanceWorkbook(c, [a, b], { format: 'portal' })[0])
  for (const [column, value] of [['ClientId', '8'], ['Month', '2026-09'], ['Revision', '2'], ['EmployeeId', '99'], ['EmployeeCode', 'OTHER'], ['WorkLocationId', '99'], ['Location', 'Other location'], ['PolicyVersion', 'stale-proof']]) {
    const changed = structuredClone(original); changed.rows[0][original.headers.indexOf(column)] = value
    assert.throws(() => utils.readLocationAttendanceWorkbook(c, [a, b], changed), /scope or identity changed|must match one/)
  }
  assert.deepEqual(utils.readLocationAttendanceWorkbook(c, [a, b], { ...original, rows: [original.rows[0]] }), [a, b])
})
test('saved policy codes preserve payable units and pending policy evidence without inventing payment', () => {
  const c = context(), a = row(c, 10, 'WO')
  assert.throws(() => utils.reviewLocationAttendance(c, [a]), /unknown status/)
  c.policyDays = [{ employeeId: 1, day: 1, status: 'WO', present: 0, payable: 0, pending: false, reason: 'Published unpaid weekly off' }]
  assert.equal(utils.reviewLocationAttendance(c, [a])[0].payable, 0)
  c.policyDays[0].payable = 1; c.policyDays[0].pending = true
  assert.equal(utils.reviewLocationAttendance(c, [a])[0].present, 0)
  assert.equal(utils.reviewLocationAttendance(c, [a])[0].complete, false)
})

test('verified WO, holiday and approved-leave dates seed the location calendar while unsaved working dates remain Pending', () => {
  const c = context(); c.employees[0].applicableDays = Array.from({ length: 31 }, (_, i) => i + 1)
  c.policyDays = [
    { employeeId: 1, day: 4, status: 'WO', present: 0, payable: 0, pending: false, reason: 'Configured Sunday, unpaid rule' },
    { employeeId: 1, day: 7, status: 'H', present: 0, payable: 1, pending: false, reason: 'Configured holiday' },
    { employeeId: 1, day: 8, status: 'CL', present: 0, payable: .5, pending: false, reason: 'Approved leave' },
  ]
  c.recordedWorkingDays = [{ employeeId: 1, day: 1, status: 'P', present: 1, payable: 1, pending: false, reason: 'Saved attendance' }]
  const [loaded] = utils.locationAttendanceRows(c)
  assert.equal(loaded.days[1], 'P'); assert.equal(loaded.days[2], '')
  assert.equal(loaded.days[4], 'WO'); assert.equal(loaded.days[7], 'H'); assert.equal(loaded.days[8], 'CL')
  assert.deepEqual(utils.locationDayUnits(c, loaded, 4), { present: 0, payable: 0, pending: false })
  assert.deepEqual(utils.locationDayUnits(c, loaded, 8), { present: 0, payable: .5, pending: false })
  assert.equal(utils.reviewLocationAttendance(c, [loaded])[0].complete, false)
})

test('current policy overlays an older split-location draft once on its owned location without mutating saved data', () => {
  const c = context(); c.employees[0].applicableDays = Array.from({ length: 31 }, (_, i) => i + 1)
  const a = row(c), b = row(c, 20)
  for (let day = 1; day <= 31; day++) { a.days[day] = day <= 16 ? 'P' : 'N/A'; b.days[day] = day > 16 ? 'P' : 'N/A' }
  c.document.rows = [a, b]
  c.policyDays = [
    { employeeId: 1, day: 4, status: 'WO', present: 0, payable: 1, pending: false, reason: 'Sunday' },
    { employeeId: 1, day: 20, status: 'CL', present: 0, payable: .5, pending: false, reason: 'Approved leave' },
  ]
  const loaded = utils.locationAttendanceRows(c)
  assert.equal(loaded[0].days[4], 'WO'); assert.equal(loaded[1].days[4], 'N/A')
  assert.equal(loaded[0].days[20], 'N/A'); assert.equal(loaded[1].days[20], 'CL')
  assert.equal(a.days[4], 'P'); assert.equal(b.days[20], 'P', 'GET/preview never writes stored location data')
  const total = utils.reviewLocationAttendance(c, loaded)[0]
  assert.equal(total.complete, true); assert.equal(total.present, 29); assert.equal(total.payable, 30.5)
})

test('a bulk working-day file preserves verified policy dates rather than replacing WO/H/leave with Present', () => {
  const c = context(); c.employees[0].applicableDays = Array.from({ length: 31 }, (_, i) => i + 1)
  c.policyDays = [{ employeeId: 1, day: 4, status: 'WO', present: 0, payable: 1, pending: false, reason: 'Sunday' },
    { employeeId: 1, day: 6, status: 'H', present: 0, payable: 1, pending: false, reason: 'Holiday' },
    { employeeId: 1, day: 8, status: 'CL', present: 0, payable: .5, pending: false, reason: 'Approved leave' }]
  const [base] = utils.locationAttendanceRows(c), file = simple(c, [base])
  for (let day = 1; day <= 31; day++) setCell(file, 0, `2026-10-${String(day).padStart(2, '0')}`, 'P')
  const imported = utils.readLocationAttendanceWorkbook(c, [base], file)
  assert.equal(imported[0].days[4], 'WO'); assert.equal(imported[0].days[6], 'H'); assert.equal(imported[0].days[8], 'CL')
  assert.equal(imported[0].days[9], 'P')
  assert.equal(utils.reviewLocationAttendance(c, imported)[0].payable, 30.5)
})

test('policy overlay retains outside-employment N/A, unresolved ownership and pending weekly-off evidence', () => {
  const c = context(), a = row(c, 10, 'N/A'), b = row(c, 20, 'N/A')
  c.employees[0].applicableDays = [1]
  c.document.rows = [a, b]
  c.policyDays = [{ employeeId: 1, day: 1, status: 'WO', present: 0, payable: 1, pending: true, reason: 'Adjacent attendance missing' },
    { employeeId: 1, day: 2, status: 'H', present: 0, payable: 1, pending: false, reason: 'Outside employment' }]
  let loaded = utils.locationAttendanceRows(c)
  assert.equal(loaded[0].days[1], 'N/A'); assert.equal(loaded[1].days[1], 'N/A')
  assert.equal(loaded[0].days[2], 'N/A'); assert.equal(loaded[1].days[2], 'N/A')
  assert.equal(utils.reviewLocationAttendance(c, loaded)[0].complete, false)
  c.document.rows = [{ ...a, days: { ...a.days, 1: '' } }, b]
  loaded = utils.locationAttendanceRows(c)
  assert.equal(loaded[0].days[1], 'WO'); assert.equal(loaded[1].days[1], 'N/A')
  assert.equal(utils.reviewLocationAttendance(c, loaded)[0].complete, false, 'policy Pending is not a payable proof')
})

test('location-scoped holiday metadata is strict and old initialContext policy days retain their existing meaning', () => {
  const c = context(), legacy = { employeeId: 1, day: 1, status: 'H', present: 0, payable: 1, pending: false, reason: 'Holiday' }
  assert.equal(utils.locationPolicyApplies(legacy, 20), true)
  assert.equal(utils.locationPolicyApplies({ ...legacy, holidayWorkLocationIds: null }, 20), true)
  for (const invalid of [[], [0], [-1], [10, 10], ['10'], '10', { 0: 10 }]) assert.equal(utils.locationPolicyApplies({ ...legacy, holidayWorkLocationIds: invalid }, 10), false)
  c.policyDays = [{ ...legacy, holidayWorkLocationIds: [10] }]
  assert.equal(utils.locationAttendancePolicyFor(c, 1, 10, 1).status, 'H')
  assert.equal(utils.locationAttendancePolicyFor(c, 1, 20, 1), undefined)
  const invalid = row(c, 20, 'H')
  assert.deepEqual(utils.locationDayUnits(c, invalid, 1), { present: 0, payable: 0, pending: true })
  assert.throws(() => utils.reviewLocationAttendance(c, [invalid]), /unknown status for this work location/)
  c.employees[0].workLocationId = 20
  assert.equal(utils.locationAttendanceRows(c)[0].days[1], '')
})

test('a bulk location transfer leaves a non-holiday location working or Pending and restores H when moved back', () => {
  const c = context(); c.employees[0].applicableDays = [1]
  c.policyDays = [{ employeeId: 1, day: 1, status: 'H', present: 0, payable: 1, pending: false, reason: 'Location A holiday', holidayWorkLocationIds: [10] }]
  const a = row(c, 10, 'H'), b = row(c, 20, 'N/A'), base = [a, b]
  for (const value of ['P', '']) {
    const moved = [row(c, 10, 'N/A'), row(c, 20, value)]
    const result = utils.readLocationAttendanceWorkbook(c, base, simple(c, moved, base))
    assert.equal(result[0].days[1], 'N/A'); assert.equal(result[1].days[1], value)
    assert.equal(utils.reviewLocationAttendance(c, result)[0].complete, value === 'P')
    const back = [row(c, 10, 'P'), row(c, 20, 'N/A')]
    const restored = utils.readLocationAttendanceWorkbook(c, result, simple(c, back, result))
    assert.equal(restored[0].days[1], 'H'); assert.equal(restored[1].days[1], 'N/A')
  }
})

test('a non-holiday location retains its resolved WO alternative and approved leave wins over derived holiday defaults', () => {
  const c = context(); c.employees[0].applicableDays = [1]
  c.policyDays = [{ employeeId: 1, day: 1, status: 'H', present: 0, payable: 1, pending: false, reason: 'Location A holiday', holidayWorkLocationIds: [10] },
    { employeeId: 1, day: 1, status: 'WO', present: 0, payable: 0, pending: false, reason: 'Unpaid weekly-off rule' }]
  assert.equal(utils.locationAttendancePolicyFor(c, 1, 10, 1).status, 'H')
  assert.equal(utils.locationAttendancePolicyFor(c, 1, 20, 1).status, 'WO')
  const base = [row(c, 10, 'H'), row(c, 20, 'N/A')], moved = [row(c, 10, 'N/A'), row(c, 20, 'P')]
  const result = utils.readLocationAttendanceWorkbook(c, base, simple(c, moved, base))
  assert.equal(result[1].days[1], 'WO'); assert.equal(utils.reviewLocationAttendance(c, result)[0].payable, 0)
  c.policyDays = [...c.policyDays, { employeeId: 1, day: 1, status: 'CL', present: 0, payable: .5, pending: false, reason: 'Approved leave' }]
  assert.equal(utils.locationAttendancePolicyFor(c, 1, 20, 1).status, 'CL')
})
test('all N/A on an employed date stays unallocated/pending and is complete only outside employment dates', () => {
  const c = context(), a = row(c, 10, 'N/A')
  assert.equal(utils.reviewLocationAttendance(c, [a])[0].complete, false)
  c.employees[0].applicableDays = []
  assert.equal(utils.reviewLocationAttendance(c, [a])[0].complete, true)
  a.days[1] = 'P'
  assert.throws(() => utils.reviewLocationAttendance(c, [a]), /outside employment dates/)
})

test('simple template uses readable employee/location columns and includes a client location lookup', () => {
  const c = context(), a = row(c), workbook = utils.locationAttendanceWorkbook(c, [a], { baselineRows: [a] }), file = sheet(workbook[0])
  assert.equal(file.headers.includes('WorkLocationId'), false); assert.equal(file.headers.includes('EmployeeId'), false)
  assert.equal(file.headers.includes('Employee code'), true); assert.equal(file.headers.includes('Work location'), true)
  assert.equal(file.rows[0][file.headers.indexOf('Work location')], 'Location A')
  assert.equal(file.rows[0][file.headers.indexOf('FormatVersion')], '2')
  assert.ok(workbook[0].hiddenColumns.includes(file.headers.indexOf('EmployeeLocationBaselines')))
  assert.deepEqual(workbook.find(s => s.name === 'Work locations').rows[1], ['Location A', '', ''])
})

test('separate location files merge across sequential saves; the same employee is paid once without row duplication', () => {
  const c = context(); c.employees[0].applicableDays = Array.from({ length: 31 }, (_, i) => i + 1)
  const initial = row(c, 10, ''); initial.days = Object.fromEntries(Array.from({ length: 31 }, (_, i) => [i + 1, '']))
  const first = structuredClone(initial), second = { ...structuredClone(initial), workLocationId: 20 }
  for (let day = 1; day <= 31; day++) { first.days[day] = day <= 15 ? 'P' : 'N/A'; second.days[day] = day > 15 ? 'P' : 'N/A' }
  const firstFile = simple(c, [first], [initial]), secondFile = simple(c, [second], [initial])
  const afterFirst = utils.readLocationAttendanceWorkbook(c, [initial], firstFile)
  c.document.revision++; c.document.rows = afterFirst
  const combined = utils.readLocationAttendanceWorkbook(c, afterFirst, secondFile)
  assert.equal(combined.length, 2); assert.deepEqual(combined.find(r => r.workLocationId === 10), first)
  assert.deepEqual(utils.reviewLocationAttendance(c, combined), [{ employeeId: 1, present: 31, payable: 31, pending: 0, complete: true, divisor: 31 }])
  c.document.revision++; c.document.rows = combined
  assert.deepEqual(utils.readLocationAttendanceWorkbook(c, combined, firstFile), combined)
  assert.deepEqual(utils.readLocationAttendanceWorkbook(c, combined, secondFile), combined)
})

test('one file accepts a repeated employee at different locations and keeps all unrelated employees untouched', () => {
  const c = context(), a = row(c), b = row(c, 20, 'N/A'); b.days[2] = 'P'
  const base = row(c, 10, ''), unrelated = { ...row(c), employeeId: 2 }
  const imported = utils.readLocationAttendanceWorkbook(c, [base, unrelated], simple(c, [a, b], [base, unrelated]))
  assert.deepEqual(imported, [a, b]); assert.equal(unrelated.days[1], 'P')
})

test('uploading an existing location replaces that key and never erases omitted locations or converts blanks to zero', () => {
  const c = context(), a = row(c), b = row(c, 20, 'N/A'); b.days[2] = 'P'
  const file = simple(c, [a], [a, b]); setCell(file, 0, '2026-10-01', '')
  const updated = utils.readLocationAttendanceWorkbook(c, [a, b], file)
  assert.equal(updated.length, 2); assert.equal(updated[0].days[1], ''); assert.deepEqual(updated[1], b)
  assert.equal(utils.reviewLocationAttendance(c, updated)[0].complete, false)
})

test('same-key changes since export block a stale or staged file, while a fresh baseline permits a correction', () => {
  const c = context(), original = row(c), file = simple(c, [original]), current = structuredClone(original)
  current.days[1] = 'A'; setCell(file, 0, '2026-10-01', 'HD')
  for (const revision of [3, 4]) {
    c.document.revision = revision
    assert.throws(() => utils.readLocationAttendanceWorkbook(c, [current], file), /Employee One.*E1.*Location A.*changed.*current attendance was kept/)
    assert.equal(current.days[1], 'A')
  }
  const fresh = simple(c, [current]); setCell(fresh, 0, '2026-10-01', '0.5')
  assert.equal(utils.readLocationAttendanceWorkbook(c, [current], fresh)[0].days[1], 'HD')
})

test('owned location removal is respected; a neutral unsaved baseline may safely add a row after reload', () => {
  const c = context(), owned = row(c), ownedFile = simple(c, [owned]), neutral = row(c, 10, 'N/A'), neutralFile = simple(c, [neutral])
  c.document.revision++
  assert.throws(() => utils.readLocationAttendanceWorkbook(c, [], ownedFile), /changed after this template/)
  assert.equal(utils.readLocationAttendanceWorkbook(c, [], neutralFile).length, 1)
})

test('changed Pending/N/A cells and divisor edits remain protected even when neither row owns a day', () => {
  const c = context(), baseline = row(c, 10, 'N/A'), file = simple(c, [baseline]), current = structuredClone(baseline)
  current.days[1] = ''; setCell(file, 0, '2026-10-01', 'P')
  assert.throws(() => utils.readLocationAttendanceWorkbook(c, [current], file), /changed after this template/)
  current.days[1] = 'N/A'; current.payrollDivisor = 30
  assert.throws(() => utils.readLocationAttendanceWorkbook(c, [current], file), /changed after this template/)
  const other = row(c, 20, 'N/A'), newFile = simple(c, [{ ...other, days: { ...other.days, 2: 'P' } }], [baseline])
  assert.throws(() => utils.readLocationAttendanceWorkbook(c, [baseline, other], newFile), /changed after this template/)
})

test('baseline envelope binds employee identity, scope, revision and policy even when employees share the same policy hash', () => {
  const c = context(), a = row(c), file = simple(c, [a]), key = file.headers.indexOf('EmployeeLocationBaselines')
  c.employees.push({ ...c.employees[0], employeeId: 2, employeeCode: 'E2', employeeName: 'Employee Two' }); c.employeePolicyVersions[2] = 'proof'
  const copied = structuredClone(file); setCell(copied, 0, 'Employee code', 'E2'); setCell(copied, 0, 'Employee name', 'Employee Two')
  assert.throws(() => utils.readLocationAttendanceWorkbook(c, [{ ...a, employeeId: 2 }], copied), /baseline is missing or invalid/)
  for (const [property, value] of [['version', 2], ['clientId', 8], ['employeeId', 2], ['month', '2026-09'], ['revision', 2], ['policyVersion', 'other']]) {
    const changed = structuredClone(file), proof = JSON.parse(changed.rows[0][key]); proof[property] = value; changed.rows[0][key] = JSON.stringify(proof)
    assert.throws(() => utils.readLocationAttendanceWorkbook(c, [a], changed), /baseline is missing or invalid/)
  }
  const malformed = structuredClone(file), proof = JSON.parse(malformed.rows[0][key]); proof.locations = { 10: '[31,[]]' }; malformed.rows[0][key] = JSON.stringify(proof)
  assert.throws(() => utils.readLocationAttendanceWorkbook(c, [a], malformed), /baseline is missing or invalid/)
})

test('a new target cannot overwrite attendance added by another file; identical reuploads remain idempotent', () => {
  const c = context(), a = row(c), b = row(c, 20, 'N/A'); b.days[2] = 'P'
  const file = simple(c, [b], [a]), other = structuredClone(b); other.days[2] = 'A'
  c.document.revision++
  assert.throws(() => utils.readLocationAttendanceWorkbook(c, [a, other], file), /changed after this template/)
  assert.deepEqual(utils.readLocationAttendanceWorkbook(c, [a, b], file), [a, b])
})

test('duplicate employee/location keys in one file identify the employee, location and both actual row numbers', () => {
  const c = context(), a = row(c), file = simple(c, [a]); file.rows.push(Array(file.headers.length).fill(''), [...file.rows[0]])
  assert.throws(() => utils.readLocationAttendanceWorkbook(c, [a], file), /Employee One.*E1.*Location A.*rows 2 and 4.*same employee\/location/)
})

test('code/location resolution is deterministic and client-bound, with explicit labels for duplicate location names', () => {
  const c = context(), a = row(c), file = simple(c, [a])
  setCell(file, 0, 'Employee code', 'e1'); assert.equal(utils.readLocationAttendanceWorkbook(c, [a], file)[0].employeeId, 1)
  for (const [header, value, pattern] of [['Employee code', 'Other client employee', /must match one employee/], ['Employee name', 'Different person', /identity changed/], ['Work location', 'Unknown city', /must match one location/]]) {
    const changed = simple(c, [a]); setCell(changed, 0, header, value); assert.throws(() => utils.readLocationAttendanceWorkbook(c, [a], changed), pattern)
  }
  c.locations = [{ id: 10, name: 'HQ', city: 'Delhi', state: 'Delhi' }, { id: 20, name: 'HQ', city: 'Chamoli', state: 'Uttarakhand' }]
  const distinct = simple(c, [a]); assert.match(distinct.rows[0][distinct.headers.indexOf('Work location')], /HQ.*Delhi.*\[10\]/)
  assert.equal(utils.readLocationAttendanceWorkbook(c, [a], distinct)[0].workLocationId, 10)
  setCell(distinct, 0, 'Work location', 'HQ'); assert.throws(() => utils.readLocationAttendanceWorkbook(c, [a], distinct), /duplicate names need its full label/)
  c.employees.push({ ...c.employees[0], employeeId: 2, employeeCode: 'e1' })
  assert.throws(() => utils.readLocationAttendanceWorkbook(c, [a], distinct), /must match one employee/)
})

test('v2 rejects wrong client/month, future revision, changed policy, locked payroll and malformed baseline metadata', () => {
  const c = context(), a = row(c), file = simple(c, [a])
  for (const [header, value] of [['ClientId', '99'], ['Month', '2026-09'], ['Revision', '4'], ['FormatVersion', '3'], ['PolicyVersion', 'stale-proof']]) {
    const changed = structuredClone(file); setCell(changed, 0, header, value)
    assert.throws(() => utils.readLocationAttendanceWorkbook(c, [a], changed), /scope or identity changed/)
  }
  for (const value of ['', 'null', '[]', '{broken', JSON.stringify({ 10: '[31,[]]' }), 'x'.repeat(64001), JSON.stringify(Object.fromEntries(Array.from({ length: 51 }, (_, i) => [i + 1, '[31,[]]'])))]) {
    const changed = structuredClone(file); setCell(changed, 0, 'EmployeeLocationBaselines', value)
    assert.throws(() => utils.readLocationAttendanceWorkbook(c, [a], changed), /baseline is missing or invalid/)
  }
  c.employees[0].lockedPayRunId = 123
  assert.throws(() => utils.readLocationAttendanceWorkbook(c, [a], file), /saved payroll #123 locks/)
})

test('all selected month dates are mandatory and no other month dates are accepted', () => {
  const c = context(), a = row(c), missing = simple(c, [a]); missing.headers.pop(); missing.rows[0].pop()
  assert.throws(() => utils.readLocationAttendanceWorkbook(c, [a], missing), /requires 2026-10-31 exactly once/)
  const extra = simple(c, [a]); extra.headers.push('2026-11-01'); extra.rows[0].push('P')
  assert.throws(() => utils.readLocationAttendanceWorkbook(c, [a], extra), /date column is outside/)
})

test('merged uploads still block overlaps, invalid statuses and different monthly divisors without mutating saved rows', () => {
  const c = context(), a = row(c), b = row(c, 20, 'P')
  assert.throws(() => utils.readLocationAttendanceWorkbook(c, [a], simple(c, [b], [a])), /Employee One.*E1.*2026-10-01.*overlapping locations Location A and Location B/)
  const mismatch = row(c, 20, 'N/A'); mismatch.payrollDivisor = 30
  assert.throws(() => utils.readLocationAttendanceWorkbook(c, [a], simple(c, [mismatch], [a])), /share one monthly divisor/)
  const unknown = row(c, 20, 'N/A'); unknown.days[2] = 'X'
  assert.throws(() => utils.readLocationAttendanceWorkbook(c, [a], simple(c, [unknown], [a])), /unknown status/)
  assert.equal(a.days[1], 'P')
})

test('5000 employees plus 500 second-location rows retain bounded proofs and merge only affected employees', () => {
  const c = context(), count = 5000
  c.employees = Array.from({ length: count }, (_, i) => ({ employeeId: i + 1, employeeCode: `CLIENT${i + 1}`, employeeName: `Employee ${i + 1}`, workLocationId: 10, payrollDivisor: 31 }))
  c.employeePolicyVersions = Object.fromEntries(c.employees.map(employee => [employee.employeeId, `proof-${employee.employeeId}`]))
  c.policyDays = c.employees.flatMap(employee => Array.from({ length: 31 }, (_, i) => ({ employeeId: employee.employeeId, day: i + 1, status: 'P', present: 1, payable: 1, pending: false, reason: 'Synthetic saved policy day' })))
  const primary = c.employees.map(employee => ({ employeeId: employee.employeeId, workLocationId: 10, payrollDivisor: 31, days: Object.fromEntries(Array.from({ length: 31 }, (_, i) => [i + 1, employee.employeeId <= 500 && i === 30 ? 'N/A' : 'P'])) }))
  const secondary = c.employees.slice(0, 500).map(employee => ({ employeeId: employee.employeeId, workLocationId: 20, payrollDivisor: 31, days: Object.fromEntries(Array.from({ length: 31 }, (_, i) => [i + 1, i === 30 ? 'P' : 'N/A'])) }))
  const all = [...primary, ...secondary]; c.document.rows = all
  assert.equal(utils.locationAttendanceRows(c).length, 5500)
  const file = simple(c, secondary, all), baselineIndex = file.headers.indexOf('EmployeeLocationBaselines')
  assert.equal(file.rows.length, 500); assert.ok(file.rows.every(cells => cells[baselineIndex].length < 2000))
  c.document.revision++
  const merged = utils.readLocationAttendanceWorkbook(c, all, file)
  assert.equal(merged.length, 1000); assert.equal(new Set(merged.map(utils.locationAttendanceKey)).size, 1000)
  const totals = utils.reviewLocationAttendance(c, merged)
  assert.equal(totals.length, 500); assert.ok(totals.every(total => total.complete && total.present === 31 && total.payable === 31))
})

test('daily location templates show each row State without changing location identities or legacy imports', () => {
  const c = context(), a = row(c), b = row(c, 20, 'N/A'); b.days[2] = 'A'
  c.locations[0].state = 'Delhi'; c.locations[1].state = 'Uttar Pradesh'
  const before = JSON.stringify(c)
  for (const format of ['simple', 'portal']) {
    const book = utils.locationAttendanceWorkbook(c, [a, b], { format, baselineRows: [a, b] })[0], file = sheet(book)
    const state = file.headers.indexOf('State'), location = file.headers.indexOf(format === 'portal' ? 'Location' : 'Work location')
    assert.equal(state, location + 1)
    assert.equal(file.rows[0][state], 'Delhi'); assert.equal(file.rows[1][state], 'Uttar Pradesh')
    assert.equal(book.hiddenColumns.includes(state), false)
    assert.equal(book.columnWidths.length, file.headers.length)
    const expected = utils.readLocationAttendanceWorkbook(c, [a, b], file)
    file.rows[0][state] = 'Display only'
    assert.deepEqual(utils.readLocationAttendanceWorkbook(c, [a, b], file), expected)
    file.headers.splice(state, 1); file.rows.forEach(cells => cells.splice(state, 1))
    assert.deepEqual(utils.readLocationAttendanceWorkbook(c, [a, b], file), expected)
  }
  assert.equal(JSON.stringify(c), before)
  c.locations[1].state = ''
  assert.equal(simple(c, [b]).rows[0][simple(c, [b]).headers.indexOf('State')], '')
})

test('one employee on twenty-one unique location rows retains State and combines into one 31-day attendance', () => {
  const c = context(); c.employees[0].applicableDays = Array.from({ length: 31 }, (_, i) => i + 1)
  c.locations = Array.from({ length: 21 }, (_, i) => ({ id: i + 10, name: `Site ${i + 1}`, state: `Master state ${i + 1}` }))
  const parts = c.locations.map((location, i) => ({ ...row(c, location.id), days: Object.fromEntries(Array.from({ length: 31 }, (_, d) => [d + 1, d === i || i === 20 && d >= 20 ? 'P' : 'N/A'])) }))
  const file = simple(c, parts), imported = utils.readLocationAttendanceWorkbook(c, parts, file)
  assert.equal(imported.length, 21)
  assert.equal(file.rows[20][file.headers.indexOf('State')], 'Master state 21')
  assert.deepEqual(utils.reviewLocationAttendance(c, imported).map(item => [item.employeeId, item.present, item.payable, item.complete]), [[1, 31, 31, true]])
})
