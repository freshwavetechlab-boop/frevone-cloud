export type XlsxCell = string | number | { value: string | number; formula?: string; type?: 'text' | 'number' | 'error'; missingCachedValue?: boolean; style?: 'input' | 'header' | 'currency' | 'text' | 'operand' }
export type XlsxTable = { name: string; columns: { name: string; formula?: string }[] }
export type XlsxSheet = { name: string; rows: XlsxCell[][]; rowNumbers?: number[]; hidden?: boolean; hiddenColumns?: number[]; dateSystem?: '1900' | '1904'; columnWidths?: number[]; freezeRows?: number; freezeColumns?: number; headerRowHeight?: number; styleHeaderRow?: boolean; table?: XlsxTable }

const encoder = new TextEncoder()
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

export function buildXlsxBlob(sheets: XlsxSheet[]) {
  const tables = validateTables(sheets)
  const tableIds = new Map(tables.map(table => [table.sheetIndex, table.id]))
  const files: Record<string, string> = {
    '[Content_Types].xml': contentTypes(sheets.length, tables.length),
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/_rels/workbook.xml.rels': workbookRels(sheets.length),
    'xl/styles.xml': '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF233B53"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="5"><xf/><xf fontId="1" fillId="2" applyFont="1" applyFill="1" applyAlignment="1"><alignment wrapText="1" vertical="center"/></xf><xf numFmtId="2" fillId="3" applyNumberFormat="1" applyFill="1"/><xf numFmtId="4" applyNumberFormat="1"/><xf numFmtId="49" applyNumberFormat="1"/></cellXfs></styleSheet>',
    'xl/workbook.xml': workbookXml(sheets),
    ...Object.fromEntries(sheets.map((sheet, index) => [`xl/worksheets/sheet${index + 1}.xml`, sheetXml(sheet, tableIds.get(index))]))
  }
  for (const table of tables) {
    files[`xl/tables/table${table.id}.xml`] = tableXml(table.sheet, table.id)
    files[`xl/worksheets/_rels/sheet${table.sheetIndex + 1}.xml.rels`] = tableRels(table.id)
  }
  // Named formula operands retain their declared precision, without changing
  // the existing two-decimal amount-input style or any legacy workbook bytes.
  if (sheets.some(sheet => sheet.rows.some(row => row.some(cell => typeof cell === 'object' && cell.style === 'operand'))))
    files['xl/styles.xml'] = files['xl/styles.xml']
      .replace('<cellXfs count="5">', '<cellXfs count="6">')
      .replace('</cellXfs>', '<xf numFmtId="0" fillId="3" applyNumberFormat="1" applyFill="1"/></cellXfs>')
  return new Blob([zip(files)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}

export function downloadXlsx(fileName: string, sheets: XlsxSheet[]) {
  const blob = buildXlsxBlob(sheets)
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = fileName
  link.style.display = 'none'
  document.body.appendChild(link)
  link.click()
  window.setTimeout(() => { URL.revokeObjectURL(link.href); link.remove() }, 500)
}

function zip(files: Record<string, string>) {
  const locals: Uint8Array[] = [], centrals: Uint8Array[] = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const data = encoder.encode(text), filename = encoder.encode(name), crc = crc32(data)
    const local = header(30 + filename.length + data.length, view => {
      u32(view, 0, 0x04034b50); u16(view, 4, 20); u16(view, 6, 0); u16(view, 8, 0); u16(view, 10, 0); u16(view, 12, 0); u32(view, 14, crc); u32(view, 18, data.length); u32(view, 22, data.length); u16(view, 26, filename.length); u16(view, 28, 0)
    })
    local.set(filename, 30); local.set(data, 30 + filename.length); locals.push(local)
    const central = header(46 + filename.length, view => {
      u32(view, 0, 0x02014b50); u16(view, 4, 20); u16(view, 6, 20); u16(view, 8, 0); u16(view, 10, 0); u16(view, 12, 0); u16(view, 14, 0); u32(view, 16, crc); u32(view, 20, data.length); u32(view, 24, data.length); u16(view, 28, filename.length); u16(view, 30, 0); u16(view, 32, 0); u16(view, 34, 0); u16(view, 36, 0); u32(view, 38, 0); u32(view, 42, offset)
    })
    central.set(filename, 46); centrals.push(central); offset += local.length
  }
  const centralSize = centrals.reduce((sum, item) => sum + item.length, 0)
  const end = header(22, view => { u32(view, 0, 0x06054b50); u16(view, 4, 0); u16(view, 6, 0); u16(view, 8, centrals.length); u16(view, 10, centrals.length); u32(view, 12, centralSize); u32(view, 16, offset); u16(view, 20, 0) })
  const zip = new Uint8Array(offset + centralSize + end.length)
  let zipOffset = 0
  for (const part of [...locals, ...centrals, end]) { zip.set(part, zipOffset); zipOffset += part.length }
  return new Blob([zip.buffer])
}

function header(size: number, write: (view: DataView) => void) { const bytes = new Uint8Array(size); write(new DataView(bytes.buffer)); return bytes }
function u16(view: DataView, offset: number, value: number) { view.setUint16(offset, value, true) }
function u32(view: DataView, offset: number, value: number) { view.setUint32(offset, value >>> 0, true) }
function crc32(data: Uint8Array) { let crc = 0xffffffff; for (const b of data) crc = crcTable[(crc ^ b) & 255] ^ (crc >>> 8); return (crc ^ 0xffffffff) >>> 0 }
function esc(value: string) { return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[ch]!)) }
function col(n: number) { let s = ''; while (n > 0) { n--; s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) } return s }
function contentTypes(count: number, tables = 0) { return `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${Array.from({ length: count }, (_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}${Array.from({ length: tables }, (_, i) => `<Override PartName="/xl/tables/table${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"/>`).join('')}</Types>` }
function workbookRels(count: number) { return `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${Array.from({ length: count }, (_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${count + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` }
function workbookXml(sheets: XlsxSheet[]) { return `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="${sheets[0]?.dateSystem === '1904' ? 1 : 0}"/><sheets>${sheets.map((sheet, i) => `<sheet name="${esc(sheet.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"${sheet.hidden ? ' state="hidden"' : ''}/>`).join('')}</sheets><calcPr calcMode="auto" fullCalcOnLoad="1"/></workbook>` }
function sheetXml(sheet: XlsxSheet, tableId?: number) { return `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"${tableId ? ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"' : ''}>${sheetViewXml(sheet)}${sheet.columnWidths?.length ? `<cols>${sheet.columnWidths.map((width,index)=>`<col min="${index+1}" max="${index+1}" width="${width}" customWidth="1"${sheet.hiddenColumns?.includes(index) ? ' hidden="1"' : ''}/>`).join('')}</cols>` : ''}<sheetData>${sheet.rows.map((row, r) => {
  const number = sheet.rowNumbers?.[r] ?? r + 1, tableHeader = (!!tableId || sheet.styleHeaderRow) && r === 0
  return `<row r="${number}"${tableHeader || row.some(cell=>typeof cell === 'object' && cell.style === 'header') ? ` ht="${sheet.headerRowHeight || 34}" customHeight="1"` : ''}>${row.map((cell, c) => cellXml(tableHeader ? typeof cell === 'object' ? { ...cell, style: cell.style || 'header' } : { value: cell, style: 'header' } : cell, `${col(c + 1)}${number}`)).join('')}</row>`
}).join('')}</sheetData>${tableId ? '<tableParts count="1"><tablePart r:id="rId1"/></tableParts>' : ''}</worksheet>` }
function cellXml(cell: XlsxCell, reference: string) {
  const data = typeof cell === 'object' ? cell : { value: cell }, type = data.type ?? (typeof data.value === 'number' ? 'number' : 'text')
  const style = data.style ? ` s="${({ header: 1, input: 2, currency: 3, text: 4, operand: 5 })[data.style]}"` : ''
  if (data.formula) return `<c r="${reference}"${style}${type === 'error' ? ' t="e"' : type === 'text' ? ' t="str"' : ''}><f>${esc(data.formula.replace(/^=/, ''))}</f>${data.missingCachedValue ? '' : `<v>${esc(String(data.value))}</v>`}</c>`
  if (type !== 'text') return `<c r="${reference}"${style}${type === 'error' ? ' t="e"' : ''}><v>${esc(String(data.value))}</v></c>`
  return `<c r="${reference}"${style} t="inlineStr"><is><t xml:space="preserve">${esc(String(data.value))}</t></is></c>`
}

function sheetViewXml(sheet: XlsxSheet) { const x = sheet.freezeColumns || 0, y = sheet.freezeRows || 0; return x || y ? `<sheetViews><sheetView workbookViewId="0"><pane xSplit="${x}" ySplit="${y}" topLeftCell="${col(x+1)}${y+1}" activePane="${x && y ? 'bottomRight' : x ? 'topRight' : 'bottomLeft'}" state="frozen"/></sheetView></sheetViews>` : '' }

function validateTables(sheets: XlsxSheet[]) {
  const names = new Set<string>(), tables: { id: number; sheetIndex: number; sheet: XlsxSheet & { table: XlsxTable } }[] = []
  sheets.forEach((sheet, sheetIndex) => {
    if (!sheet.table) return
    const { name, columns } = sheet.table
    if (typeof name !== 'string' || name.length > 255 || !/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) || /^[RC]$/i.test(name) || isExcelCellName(name))
      throw new Error('Excel table names must start with a letter or underscore, contain only letters, numbers, underscores or periods, and cannot be cell references.')
    const key = name.toLowerCase()
    if (names.has(key)) throw new Error('Excel table names must be unique across the workbook.')
    names.add(key)
    if (!Array.isArray(columns) || !columns.length || columns.length > 16_384 || sheet.rows.length < 2 || sheet.rows.length > 1_048_576)
      throw new Error('An Excel table requires a header and at least one data row, with at most 16,384 columns and 1,048,576 rows.')
    if (sheet.rows.some(row => row.length !== columns.length) || sheet.rowNumbers?.some((number, index) => number !== index + 1))
      throw new Error('Excel table rows must match the column count and use consecutive worksheet rows starting at row 1.')
    const headers = new Set<string>()
    columns.forEach((column, index) => {
      const header = sheet.rows[0][index], value = typeof header === 'object' ? header.value : header
      if (typeof column.name !== 'string' || !column.name.trim() || column.name.length > 255 || String(value) !== column.name || headers.has(column.name.toLowerCase()))
        throw new Error('Excel table column names must match the worksheet headers, be nonempty and unique, and contain at most 255 characters.')
      if (column.formula != null && (typeof column.formula !== 'string' || column.formula.length > 8192))
        throw new Error('Excel table calculated-column formulas must be text containing at most 8,192 characters.')
      headers.add(column.name.toLowerCase())
    })
    tables.push({ id: tables.length + 1, sheetIndex, sheet: sheet as XlsxSheet & { table: XlsxTable } })
  })
  return tables
}
function isExcelCellName(name: string) {
  if (/^R[1-9]\d*C[1-9]\d*$/i.test(name)) return true
  const address = /^([A-Za-z]{1,3})([1-9]\d*)$/.exec(name)
  if (!address) return false
  const column = [...address[1].toUpperCase()].reduce((value, character) => value * 26 + character.charCodeAt(0) - 64, 0)
  return column <= 16_384 && Number(address[2]) <= 1_048_576
}
function tableXml(sheet: XlsxSheet & { table: XlsxTable }, id: number) {
  const { name, columns } = sheet.table, range = `A1:${col(columns.length)}${Math.max(2, sheet.rows.length)}`
  return `<?xml version="1.0" encoding="UTF-8"?><table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="${id}" name="${esc(name)}" displayName="${esc(name)}" ref="${range}" totalsRowShown="0"><autoFilter ref="${range}"/><tableColumns count="${columns.length}">${columns.map((column, index) => `<tableColumn id="${index + 1}" name="${esc(column.name)}">${column.formula ? `<calculatedColumnFormula>${esc(column.formula.replace(/^=/, ''))}</calculatedColumnFormula>` : ''}</tableColumn>`).join('')}</tableColumns><tableStyleInfo name="TableStyleMedium2" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/></table>`
}
function tableRels(id: number) {
  return `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table${id}.xml"/></Relationships>`
}
