import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

const read = name => readFileSync(new URL(`../src/utils/${name}.ts`, import.meta.url), 'utf8')
const load = name => {
  const exports = {}
  new Function('exports', ts.transpileModule(read(name), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(exports)
  return exports
}
const { buildMonthlyAttendanceWorkbook: workbook } = load('monthlyAttendanceWorkbook')
const { buildXlsxBlob } = load('xlsx')
const { prepareMonthlyAttendanceImport: prepare } = load('monthlyAttendanceImport')
const employee = (id, code, present, payable) => ({ employeeId:id,employeeCode:code,employeeName:`Synthetic ${id}`,workLocationId:42,workLocationName:'North location',
  department:'',month:'2026-10',workingDays:31,presentDays:present,payableDays:payable,lopDays:31-payable,sourceType:'Monthly',remarks:'' })
const value = cell => typeof cell === 'object' ? cell.value : cell

test('monthly export includes stable readable locations, links ordinary Payable to Present and preserves explicit paid differences', () => {
  const rows=[{...employee(11,'00017',20.5,20.5),workLocationState:'Delhi'},employee(12,'SYN-002',18,22),employee(13,'SYN-003',10,0),{...employee(14,'SYN-004',null,0),hasRecordedAttendance:false}]
  const before=JSON.stringify(rows),[sheet]=workbook(rows,'2026-10'), headers=sheet.rows[0].map(value)
  assert.deepEqual(headers,['EmployeeId','EmployeeCode','EmployeeName','WorkLocationId','WorkLocation','State','WorkingDays','PresentDays','PayableDays','Remarks'])
  assert.equal(headers.includes('LopDays'),false); assert.equal(sheet.freezeRows,1); assert.equal(sheet.freezeColumns,3)
  assert.equal(value(sheet.rows[1][1]),'00017'); assert.equal(value(sheet.rows[1][3]),'42'); assert.equal(value(sheet.rows[1][4]),'North location')
  assert.equal(value(sheet.rows[1][5]),'Delhi'); assert.equal(value(sheet.rows[2][5]),'')
  assert.equal(sheet.rows[1][8].formula,'IF(H2="","",H2)'); assert.equal(value(sheet.rows[1][8]),20.5)
  assert.equal(sheet.rows[2][8].formula,undefined); assert.equal(value(sheet.rows[2][8]),22)
  assert.equal(sheet.rows[3][8].formula,undefined); assert.equal(value(sheet.rows[3][8]),0)
  assert.equal(value(sheet.rows[4][7]),''); assert.equal(value(sheet.rows[4][8]),''); assert.equal(sheet.rows[4][8].type,'text')
  assert.equal(JSON.stringify(rows),before)
  assert.throws(()=>workbook(rows,'2026-13'),/valid payroll month/)
})

test('saved payable-only totals retain known paid units and zero while unknown actual presence stays blank', () => {
  const rows=[employee(11,'SYN-PAID',null,31),employee(12,'SYN-ZERO',null,0),{...employee(13,'SYN-MISSING',null,0),workingDays:0}]
  const [sheet]=workbook(rows,'2026-10')
  for(const [index,paid] of [[1,31],[2,0]]) {
    assert.equal(value(sheet.rows[index][7]),''); assert.equal(value(sheet.rows[index][8]),paid); assert.equal(sheet.rows[index][8].formula,undefined)
  }
  assert.equal(value(sheet.rows[3][8]),''); assert.equal(sheet.rows[3][8].formula,'IF(H4="","",H4)')
})

test('generated monthly XLSX → real browser parser → reviewed payload retains identity, location, fractions and paid differences',
  { skip: !process.env.FREVO_PLAYWRIGHT_MODULE }, async t => {
    const { chromium } = await import(pathToFileURL(process.env.FREVO_PLAYWRIGHT_MODULE).href)
    const browser=await chromium.launch({headless:true,...(process.env.FREVO_CHROMIUM_PATH ? {executablePath:process.env.FREVO_CHROMIUM_PATH} : {})})
    try {
      const page=await browser.newPage(),requests=[]
      await page.route('**/*',route=>{requests.push(route.request().url());return route.abort()})
      const parser=ts.transpileModule(read('importPreview'),{compilerOptions:{module:ts.ModuleKind.ES2022,target:ts.ScriptTarget.ES2022}}).outputText
      const moduleUrl='data:text/javascript;base64,'+Buffer.from(parser).toString('base64')
      const parse=async sheets=>page.evaluate(async({moduleUrl,bytes})=>(await import(moduleUrl)).parseImportPreviewSheets(new File([new Uint8Array(bytes)],'monthly-attendance.xlsx')),
        {moduleUrl,bytes:[...new Uint8Array(await buildXlsxBlob(sheets).arrayBuffer())]})
      const roster=[{...employee(11,'00017',20.5,20.5),workLocationState:'Delhi'},employee(12,'SYN-002',18,22),employee(13,'SYN-003',10,0)],sheets=workbook(roster,'2026-10')
      const importSheets=async file=>{const [sheet]=await parse(file);return prepare([sheet.headers,...sheet.rows],roster,'2026-10')}
      const reviewed=await importSheets(sheets)
      assert.equal(reviewed[0].employeeCode,'00017'); assert.equal(reviewed[0].workLocationId,42); assert.equal(reviewed[0].presentDays,20.5); assert.equal(reviewed[0].payableDays,20.5); assert.equal(reviewed[0].lopDays,10.5)
      assert.equal(reviewed[1].presentDays,18); assert.equal(reviewed[1].payableDays,22); assert.equal(reviewed[1].lopDays,9)
      assert.equal(reviewed[2].payableDays,0); assert.equal(reviewed[2].lopDays,31)
      await t.test('State is informational and does not become an employee or location master update',async()=>{
        const edited=structuredClone(sheets); edited[0].rows[1][5]='Another state'
        const [row]=await importSheets(edited)
        assert.equal(row.workLocationState,'Delhi'); assert.equal(row.workLocationId,42); assert.equal(row.presentDays,20.5)
      })
      await t.test('Excel-recalculated Present/Payable cache and optional blank Payable both follow the entered Present',async()=>{
        const edited=structuredClone(sheets); edited[0].rows[1][7].value=19.25; edited[0].rows[1][8].value=19.25
        const [row]=await importSheets(edited); assert.equal(row.presentDays,19.25); assert.equal(row.payableDays,19.25); assert.equal(row.lopDays,11.75)
        edited[0].rows[1][8]={value:'',style:'input'}
        assert.equal((await importSheets(edited))[0].payableDays,19.25)
      })
      await t.test('foreign or stale location identities and blank Present are rejected before any save',async()=>{
        for (const [column,changed] of [[0,'999'],[3,'43'],[4,'Other location'],[7,'']]) {
          const invalid=structuredClone(sheets); invalid[0].rows[1][column]={value:changed,type:'text'}
          await assert.rejects(()=>importSheets(invalid),/does not match|explicit valid PresentDays/)
        }
      })
      assert.deepEqual(requests,[])
    } finally {await browser.close()}
  })
