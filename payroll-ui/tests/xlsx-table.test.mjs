import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const exports = {}
new Function('exports', ts.transpileModule(readFileSync(new URL('../src/utils/xlsx.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(exports)
const { buildXlsxBlob: build } = exports
async function unzip(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer()), view = new DataView(bytes.buffer), decoder = new TextDecoder(), files = new Map()
  let offset = 0
  while (view.getUint32(offset, true) === 0x04034b50) {
    assert.equal(view.getUint16(offset + 8, true), 0, 'test reads the writer’s actual stored ZIP entries')
    const size = view.getUint32(offset + 18, true), length = view.getUint16(offset + 26, true), extra = view.getUint16(offset + 28, true)
    const name = decoder.decode(bytes.slice(offset + 30, offset + 30 + length)), start = offset + 30 + length + extra
    files.set(name, decoder.decode(bytes.slice(start, start + size))); offset = start + size
  }
  assert.equal(view.getUint32(offset, true), 0x02014b50, 'ZIP central directory follows the stored files')
  return files
}
const fixture = () => ({ name: 'Employees', rows: [['Employee code', 'Monthly amount', 'Calculated HRA'], ['SYN001', 10000, { value: 1000, formula: 'B2*10%', type: 'number' }], ['SYN002', 0, { value: 0, formula: 'B3*10%', type: 'number' }]], table: { name: 'EmployeeInputs_1', columns: [{ name: 'Employee code' }, { name: 'Monthly amount' }, { name: 'Calculated HRA', formula: 'B2*10%' }] }, freezeRows: 1 })

test('Excel tables carry real package parts, matching sheet relationships, range and row-relative calculated-column metadata', async () => {
  const files = await unzip(build([fixture()]))
  assert.match(files.get('[Content_Types].xml'), /PartName="\/xl\/tables\/table1.xml" ContentType="application\/vnd.openxmlformats-officedocument.spreadsheetml.table\+xml"/)
  assert.match(files.get('xl/worksheets/_rels/sheet1.xml.rels'), /Id="rId1" Type="http:\/\/schemas.openxmlformats.org\/officeDocument\/2006\/relationships\/table" Target="\.\.\/tables\/table1.xml"/)
  const sheet = files.get('xl/worksheets/sheet1.xml'), table = files.get('xl/tables/table1.xml')
  assert.match(sheet, /xmlns:r="http:\/\/schemas.openxmlformats.org\/officeDocument\/2006\/relationships"/)
  assert.match(sheet, /<\/sheetData><tableParts count="1"><tablePart r:id="rId1"\/><\/tableParts><\/worksheet>/)
  assert.match(sheet, /<c r="C2"><f>B2\*10%<\/f><v>1000<\/v><\/c>/)
  assert.match(sheet, /<c r="C3"><f>B3\*10%<\/f><v>0<\/v><\/c>/)
  assert.match(table, /id="1" name="EmployeeInputs_1" displayName="EmployeeInputs_1" ref="A1:C3" totalsRowShown="0"/)
  assert.match(table, /<autoFilter ref="A1:C3"\/>/)
  assert.match(table, /<tableColumn id="3" name="Calculated HRA"><calculatedColumnFormula>B2\*10%<\/calculatedColumnFormula><\/tableColumn>/)
  assert.equal((table.match(/<calculatedColumnFormula>/g) || []).length, 1, 'input columns remain editable values')
  assert.match(table, /<tableStyleInfo name="TableStyleMedium2"/)
  assert.match(files.get('xl/workbook.xml'), /<calcPr calcMode="auto" fullCalcOnLoad="1"\/>/)
})

test('an empty-roster scaffold is a genuine header-plus-blank-data table and preserves formula XML escaping', async () => {
  const sheet = { name: 'Empty', rows: [['Input & amount', 'Result'], ['', { value: 0, formula: 'IF(A2<1,0,A2*10%)', type: 'number', missingCachedValue: true }]], table: { name: '_EmployeeRows', columns: [{ name: 'Input & amount' }, { name: 'Result', formula: '=IF(A2<1,0,A2*10%)' }] } }
  const files = await unzip(build([sheet]))
  assert.match(files.get('xl/tables/table1.xml'), /ref="A1:B2"/)
  assert.match(files.get('xl/tables/table1.xml'), /name="Input &amp; amount"/)
  assert.match(files.get('xl/tables/table1.xml'), /<calculatedColumnFormula>IF\(A2&lt;1,0,A2\*10%\)<\/calculatedColumnFormula>/)
  assert.match(files.get('xl/worksheets/sheet1.xml'), /<c r="B2"><f>IF\(A2&lt;1,0,A2\*10%\)<\/f><\/c>/)
})

test('table IDs are workbook-wide and point to the correct worksheets when ordinary sheets are interleaved', async () => {
  const one = fixture(), two = fixture(); two.name = 'Second'; two.table.name = 'EmployeeInputs_2'
  const files = await unzip(build([{ name: 'Instructions', rows: [['Read me']] }, one, { name: 'Reference', rows: [['Key', 'Value']] }, two]))
  assert.equal(files.has('xl/worksheets/_rels/sheet1.xml.rels'), false)
  assert.equal(files.has('xl/worksheets/_rels/sheet3.xml.rels'), false)
  assert.match(files.get('xl/worksheets/_rels/sheet2.xml.rels'), /Target="\.\.\/tables\/table1.xml"/)
  assert.match(files.get('xl/worksheets/_rels/sheet4.xml.rels'), /Target="\.\.\/tables\/table2.xml"/)
  assert.match(files.get('xl/tables/table2.xml'), /id="2" name="EmployeeInputs_2"/)
  assert.equal((files.get('[Content_Types].xml').match(/spreadsheetml.table\+xml/g) || []).length, 2)
})

test('table names reject duplicates, invalid characters, Excel addresses and reserved R/C names', () => {
  for (const name of ['', '2Employees', 'Employee rows', 'A1', 'XFD1048576', 'R1C1', 'C', 'r', '.Employee', 'Employee-1', 'N'.repeat(256)]) {
    const sheet = fixture(); sheet.table.name = name; assert.throws(() => build([sheet]), /table names/, name)
  }
  const one = fixture(), duplicate = fixture(); duplicate.table.name = one.table.name.toUpperCase()
  assert.throws(() => build([one, duplicate]), /unique across/)
  const dotted = fixture(); dotted.table.name = '_Employee.Table_1'; assert.doesNotThrow(() => build([dotted]))
})

test('table headers and rectangular data are validated without changing ordinary workbook behavior', () => {
  const mutation = apply => { const sheet = fixture(); apply(sheet); return () => build([sheet]) }
  assert.throws(mutation(sheet => { sheet.rows = [sheet.rows[0]] }), /at least one data row/)
  assert.throws(mutation(sheet => { sheet.rows[1] = ['Too short'] }), /column count/)
  assert.throws(mutation(sheet => { sheet.table.columns[1].name = 'Wrong header' }), /match the worksheet headers/)
  assert.throws(mutation(sheet => { sheet.table.columns[0].name = ''; sheet.rows[0][0] = '' }), /nonempty/)
  assert.throws(mutation(sheet => { sheet.table.columns[1].name = 'EMPLOYEE CODE'; sheet.rows[0][1] = 'EMPLOYEE CODE' }), /unique/)
  assert.throws(mutation(sheet => { sheet.table.columns[0].name = 'a'.repeat(256); sheet.rows[0][0] = 'a'.repeat(256) }), /255/)
  assert.throws(mutation(sheet => { sheet.rowNumbers = [1, 3, 4] }), /consecutive/)
  assert.throws(mutation(sheet => { sheet.table.columns[2].formula = 'A'.repeat(8193) }), /8,192/)
  assert.throws(mutation(sheet => { sheet.rows.length = 1_048_577 }), /1,048,576/)
  assert.throws(mutation(sheet => { sheet.table.columns = Array.from({ length: 16_385 }, (_, i) => ({ name: `C${i}` })) }), /16,384/)
})

test('legacy no-table exports remain byte-for-byte identical to the writer before optional table support', async () => {
  const sheets = [{ name: 'Employees & Inputs', rows: [[{ value: 'Employee Code', style: 'header' }, { value: 'Amount', style: 'header' }, { value: 'Calculated', style: 'header' }], ['0001', { value: 0, style: 'input' }, { value: 0, formula: 'B2*10%', type: 'number' }]], columnWidths: [22, 16, 18], freezeRows: 1, freezeColumns: 1 }, { name: 'Reference', rows: [['Key', 'Value'], ['Zero', 0]], hidden: true }]
  const blob = build(sheets), bytes = Buffer.from(await blob.arrayBuffer()), files = await unzip(blob)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), 'd5ae5573af07879ed4da647eb4d4c4fdb356c83bf809630c06e77047b7270ab5')
  assert.equal([...files.keys()].some(name => name.includes('/tables/') || name.includes('/worksheets/_rels/')), false)
  assert.doesNotMatch(files.get('[Content_Types].xml'), /spreadsheetml.table\+xml/)
  assert.doesNotMatch(files.get('xl/worksheets/sheet1.xml'), /tableParts|xmlns:r=/)
})
