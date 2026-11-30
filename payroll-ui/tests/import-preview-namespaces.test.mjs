import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {deflateRawSync} from 'node:zlib'
import ts from 'typescript'

const source=readFileSync(new URL('../src/utils/importPreview.ts',import.meta.url),'utf8')
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ES2022,target:ts.ScriptTarget.ES2022}}).outputText

// Like excel-payslip-import.test.mjs, use real browser XML DOM semantics without
// adding an application dependency or contacting any application/API.
test('general XLSX preview handles SpreadsheetML namespace prefixes and preserves import evidence',{skip:!process.env.FREVO_PLAYWRIGHT_MODULE},async t=>{
  const {chromium}=await import(pathToFileURL(process.env.FREVO_PLAYWRIGHT_MODULE).href)
  const browser=await chromium.launch({headless:true,...(process.env.FREVO_CHROMIUM_PATH?{executablePath:process.env.FREVO_CHROMIUM_PATH}:{})})
  try{
    const page=await browser.newPage(),requests=[]
    await page.route('**/*',route=>{requests.push(route.request().url());return route.abort()})
    const parse=async(files,compressed=false)=>page.evaluate(async({moduleUrl,bytes})=>{
      const parser=await import(moduleUrl),file=new File([new Uint8Array(bytes)],'anonymous.xlsx')
      const sheets=await parser.parseImportPreviewSheets(file),original=await parser.parseImportSourceSheets(file)
      return{sheets,original,selected:parser.selectImportHeader(original[0],2)}
    },{moduleUrl:'data:text/javascript;base64,'+Buffer.from(compiled).toString('base64'),bytes:[...zip(files,compressed)]})
    for(const[prefixed,compressed]of[[false,false],[true,false],[true,true]])await t.test(`${prefixed?'prefixed':'default'} XML in a ${compressed?'deflated':'stored'} ZIP retains rows, zero, blanks, cached formula precision and proof text`,async()=>{
      const parsed=await parse(fixture(prefixed),compressed),sheet=parsed.sheets[0]
      assert.equal(parsed.sheets.length,1);assert.equal(sheet.name,'Location attendance')
      assert.deepEqual(sheet.headers,['Employee code','Work location','2030-01-01','2030-01-02','Amount','Formula cached','Policy proof'])
      assert.deepEqual(sheet.rows,[['000017','North location','0','','123.456789','246.913578','{"version":1,"policy":"opaque-exact"}']])
      assert.deepEqual(parsed.original[0].rows.map(row=>row.rowNumber),[2,5])
      assert.deepEqual(parsed.selected.sourceRowNumbers,[5]);assert.equal(parsed.selected.headerRow,2)
    })
    await t.test('arbitrary relationship prefixes and absolute worksheet targets resolve the actual named sheet',async()=>{
      const files=fixture(true);files['xl/_rels/workbook.xml.rels']=files['xl/_rels/workbook.xml.rels'].replace('Target="worksheets/custom-grid.xml"','Target="/xl/worksheets/custom-grid.xml"')
      const parsed=await parse(files)
      assert.equal(parsed.sheets[0].name,'Location attendance');assert.equal(parsed.sheets[0].rows[0][0],'000017')
    })
    await t.test('strict relationship namespace aliases are resolved independently of their prefix spelling',async()=>{
      const files=fixture(true);files['xl/workbook.xml']=files['xl/workbook.xml'].replace('http://schemas.openxmlformats.org/officeDocument/2006/relationships','http://purl.oclc.org/ooxml/officeDocument/relationships')
      const parsed=await parse(files)
      assert.equal(parsed.sheets.length,1);assert.equal(parsed.sheets[0].rows[0][6],'{"version":1,"policy":"opaque-exact"}')
    })
    await t.test('multiple shared-string text runs retain their complete text and ordinary CSV behavior is unchanged',async()=>{
      const files=fixture(true);files['xl/sharedStrings.xml']=files['xl/sharedStrings.xml'].replace('<x:t>000017</x:t>','<x:r><x:t>000</x:t></x:r><x:r><x:t>017</x:t></x:r>')
      assert.equal((await parse(files)).sheets[0].rows[0][0],'000017')
      const csv=await page.evaluate(async moduleUrl=>(await import(moduleUrl)).parseImportPreviewSheets(new File(['Employee code,Value\n000017,0'],'anonymous.csv')),'data:text/javascript;base64,'+Buffer.from(compiled).toString('base64'))
      assert.deepEqual(csv,[{name:'CSV',headers:['Employee code','Value'],rows:[['000017','0']]}])
    })
    assert.deepEqual(requests,[])
  }finally{await browser.close()}
})

function fixture(prefixed){
  const main='http://schemas.openxmlformats.org/spreadsheetml/2006/main',p=prefixed?'x:':'',ns=prefixed?`xmlns:x="${main}"`:`xmlns="${main}"`
  const tag=(name,body='',attributes='')=>`<${p}${name}${attributes}>${body}</${p}${name}>`,root=(name,body)=>`<${p}${name} ${ns}>${body}</${p}${name}>`
  const cell=(reference,body='',attributes='')=>tag('c',body,` r="${reference}"${attributes}`),inline=text=>tag('is',tag('t',text))
  const headers=['Employee code','Work location','2030-01-01','2030-01-02','Amount','Formula cached','Policy proof']
  const header=tag('row',headers.map((text,i)=>cell(String.fromCharCode(65+i)+'2',inline(text),' t="inlineStr"')).join(''),' r="2"')
  const data=tag('row',cell('A5',tag('v','0'),' t="s"')+cell('B5',inline('North location'),' t="inlineStr"')+cell('C5',tag('v','0'))+cell('D5')+cell('E5',tag('v','123.456789'))+cell('F5',tag('f','E5*2')+tag('v','246.913578'))+cell('G5',inline('{"version":1,"policy":"opaque-exact"}'),' t="inlineStr"'),' r="5"')
  return{
    'xl/workbook.xml':root('workbook',tag('sheets',tag('sheet','',` name="Location attendance" sheetId="1" xmlns:link="http://schemas.openxmlformats.org/officeDocument/2006/relationships" link:id="custom-id"`))),
    'xl/_rels/workbook.xml.rels':`\uFEFF<${prefixed?'pkg:':''}Relationships xmlns${prefixed?':pkg':''}="http://schemas.openxmlformats.org/package/2006/relationships"><${prefixed?'pkg:':''}Relationship Id="custom-id" Target="worksheets/custom-grid.xml"/></${prefixed?'pkg:':''}Relationships>`,
    'xl/sharedStrings.xml':root('sst',tag('si',tag('t','000017'))),
    'xl/worksheets/custom-grid.xml':root('worksheet',tag('sheetData',header+tag('row','',' r="4"')+data)),
  }
}

function zip(files,compressed){
  const locals=[],central=[];let offset=0
  for(const[filename,xml]of Object.entries(files)){
    const name=Buffer.from(filename),data=Buffer.from(xml),payload=compressed?deflateRawSync(data):data;let crc=0xffffffff
    for(const byte of data){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^(crc&1?0xedb88320:0)}crc=(crc^0xffffffff)>>>0
    const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(compressed?8:0,8);local.writeUInt32LE(crc,14);local.writeUInt32LE(payload.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(name.length,26)
    const entry=Buffer.alloc(46);entry.writeUInt32LE(0x02014b50);entry.writeUInt16LE(20,4);entry.writeUInt16LE(20,6);entry.writeUInt16LE(compressed?8:0,10);entry.writeUInt32LE(crc,16);entry.writeUInt32LE(payload.length,20);entry.writeUInt32LE(data.length,24);entry.writeUInt16LE(name.length,28);entry.writeUInt32LE(offset,42)
    locals.push(local,name,payload);central.push(entry,name);offset+=local.length+name.length+payload.length
  }
  const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(Object.keys(files).length,8);end.writeUInt16LE(Object.keys(files).length,10);end.writeUInt32LE(central.reduce((n,b)=>n+b.length,0),12);end.writeUInt32LE(offset,16)
  return Buffer.concat([...locals,...central,end])
}
