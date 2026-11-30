import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
const exports = {}
new Function('exports', ts.transpileModule(readFileSync(new URL('../src/utils/monthlyAttendanceImport.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(exports)
const { prepareMonthlyAttendanceImport: prepare } = exports
const header = ['EmployeeCode','WorkingDays','PresentDays','PayableDays','LopDays','Remarks']
const roster = [{employeeId:11,employeeCode:'001',sourceType:'',presentDays:null}]
test('monthly totals preserve reviewed fractional days and roster identity without creating dates', () => {
  const before=JSON.stringify(roster)
  const [row]=prepare([header,['001','26','20.5','20.5','5.5','Owner-reviewed totals']],roster,'2026-09')
  assert.equal(row.employeeId,11); assert.equal(row.employeeCode,'001'); assert.equal(row.presentDays,20.5); assert.equal(row.payableDays,20.5); assert.equal(row.month,'2026-09'); assert.equal(row.actualPresenceKnown,true)
  assert.equal(JSON.stringify(roster),before); assert.equal(row.attendanceDate,undefined)
  assert.equal(prepare([header,['001','26','0','0','26']],roster,'2026-09')[0].presentDays,0)
})
test('missing presence, duplicates, foreign codes and invalid day inputs are rejected', () => {
  for(const row of [['001','26','','20','6'],['001','26','27','27','0'],['unknown','26','20','20','6'],['001','26','NaN','20','6'],['001','26','20.555','20.555','5.445'],['001','26.5','20','20','6.5'],['001','26','20','27','0']]) assert.throws(()=>prepare([header,row],roster,'2026-09'))
  assert.throws(()=>prepare([header,['001','26','20','20','6'],['001','26','20','20','6']],roster,'2026-09'),/duplicated/)
  assert.throws(()=>prepare([header,['001','26','20','20','6']],[...roster,...roster],'2026-09'),/outside/)
  assert.throws(()=>prepare([['EmployeeCode'],['001']],roster,'2026-09'),/requires/)
})

test('Present defaults Payable when the field is absent or blank; LOP is always derived', () => {
  for (const cells of [
    [['EmployeeCode','WorkingDays','PresentDays'], ['001','31','19.25']],
    [header, ['001','31','19.25','','bad or stale LOP']],
    [header, ['001','31','19.25','19.25','0']],
  ]) {
    const [row] = prepare(cells, roster, '2026-10')
    assert.equal(row.presentDays,19.25); assert.equal(row.payableDays,19.25); assert.equal(row.lopDays,11.75)
  }
  const [zero] = prepare([['EmployeeCode','WorkingDays','PresentDays'],['001','31','0']],roster,'2026-10')
  assert.equal(zero.payableDays,0); assert.equal(zero.lopDays,31)
})

test('older explicit Payable preserves paid leave/WO differences and explicit zero instead of copying Present', () => {
  const [paid] = prepare([header,['001','31','19','23','0']],roster,'2026-10')
  assert.equal(paid.presentDays,19); assert.equal(paid.payableDays,23); assert.equal(paid.lopDays,8)
  const [zero] = prepare([header,['001','31','19','0','0']],roster,'2026-10')
  assert.equal(zero.payableDays,0); assert.equal(zero.lopDays,31)
})

test('optional stable IDs and location columns validate existing ownership without changing the master', () => {
  const owned = [{...roster[0],workLocationId:42,workLocationName:'North location'}], before=JSON.stringify(owned)
  const fields=['EmployeeId','EmployeeCode','WorkLocationId','WorkLocation','WorkingDays','PresentDays','PayableDays']
  const values=['11','001','42','North location','31','20','']
  const [row]=prepare([fields,values],owned,'2026-10')
  assert.equal(row.employeeId,11); assert.equal(row.workLocationId,42); assert.equal(row.workLocationName,'North location'); assert.equal(row.payableDays,20)
  assert.equal(JSON.stringify(owned),before)
  for(const [column,value] of [[0,'12'],[2,'43'],[2,''],[3,'Other location']]) {
    const wrong=[...values]; wrong[column]=value
    assert.throws(()=>prepare([fields,wrong],owned,'2026-10'),/does not match/)
  }
  assert.throws(()=>prepare([fields,values],[], '2026-10'),/outside/)
})

test('legacy code-only files and unassigned primary locations remain supported', () => {
  const [legacy] = prepare([header,['001','26','20','21','999']], [{...roster[0],workLocationId:42,workLocationName:'North'}], '2026-09')
  assert.equal(legacy.workLocationId,42); assert.equal(legacy.payableDays,21); assert.equal(legacy.lopDays,5)
  const [unassigned] = prepare([['EmployeeId','EmployeeCode','WorkLocationId','WorkLocation','WorkingDays','PresentDays'],['11','001','0','','31','0']], [{...roster[0],workLocationId:0}], '2026-10')
  assert.equal(unassigned.workLocationId,0); assert.equal(unassigned.presentDays,0)
})

test('location-part totals cannot overwrite the location calendar and duplicate employee parts are never summed', () => {
  assert.throws(()=>prepare([header,['001','31','15','15','16']],[{...roster[0],sourceType:'ManualLocation'}],'2026-10'),/Location calendar/)
  assert.throws(()=>prepare([header,['001','31','15','15','16'],['001','31','16','16','15']],roster,'2026-10'),/one row per employee/)
})

test('repeated headings are rejected and common spacing variants retain the same identity', () => {
  const fields=['Employee Code','Working Days','Present Days','Payable Days']
  assert.equal(prepare([fields,['001','31','0','']],roster,'2026-10')[0].payableDays,0)
  assert.throws(()=>prepare([[...fields,'PayableDays'],['001','31','20','20','21']],roster,'2026-10'),/unique/)
})
