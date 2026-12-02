import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

const read = name => readFileSync(new URL(`../src/${name}.ts`, import.meta.url), 'utf8')
function load(name, imports = {}) {
  const exports = {}
  const text = ts.transpileModule(read(name), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  new Function('exports', 'require', text)(exports, name => { assert.ok(Object.hasOwn(imports, name), name); return imports[name] })
  return exports
}
const xlsx = load('utils/xlsx'), ctc = load('utils/employeeCtc'), salaryContext = load('utils/salaryTemplateContext'), input = load('utils/salaryTemplateInput')
const salaryTemplates = load('utils/employeeSalaryTemplate', { './salaryTemplateContext': salaryContext })
const salaryImport = load('utils/employeeSalaryImport', { './salaryTemplateInput': input, './employeeCtc': ctc })
const payrollFormula = load('utils/payrollFormula'), salary = load('utils/salary', { './payrollFormula': payrollFormula }), formulaWorkbook = load('utils/payrollFormulaWorkbook')
const definitions = load('config/bulkImportDefinitions')
const fields = load('utils/employeeFields', { '../config/bulkImportDefinitions': definitions, './xlsx': xlsx, './employeeCtc': ctc, '../services/apiClient': {}, './employeeSalaryTemplate': salaryTemplates, './employeeSalaryImport': salaryImport })
function helper(parse = async () => [], blob = xlsx.buildXlsxBlob) {
  return load('utils/employeeTemplateDownload', { './employeeFields': fields, './employeeSalaryImport': salaryImport, './employeeSalaryTemplate': salaryTemplates,
    './salaryTemplateContext': salaryContext, './salaryTemplateInput': input, './salary': salary, './payrollFormulaWorkbook': formulaWorkbook,
    './importPreview': { parseImportPreviewSheets: parse }, './xlsx': { ...xlsx, buildXlsxBlob: blob } })
}
const component = (id, code, calculationType = 'Fixed Amount', active = true) => ({ id,code,name:code,calculationType,active,value:'0',formula:'' })
const components = [component(1,'BASIC','Formula'),component(2,'HRA','Formula'),component(3,'PHONE'),component(4,'RATE','Daily Rate'),component(5,'PF','Formula'),component(6,'OLD','Fixed Amount',false)]
const template = { id:81,clientId:'42',name:'Synthetic Main',active:true,annualCtc:'0',lines:[{componentId:'1',value:'0'},{componentId:'2',formula:'BASIC*10%'},{componentId:'3',value:'100'},
  {componentId:'4',value:'0'},{componentId:'5',formula:'BASIC*12%'},{componentId:'6',value:'0'}] }
const custom = { code:'CUSTOM:0002:PERSONAL:CLASS',header:'Class [CUSTOM:0002:PERSONAL:CLASS]',infotypeCode:'0002',formDefinitionId:1,
  field:{stableFieldCode:'CLASS',label:'Class',fieldTypeCode:'TEXT',isRequired:false,options:[]} }
const exchange = { forms:[],fields:[custom],values:{} }
const employee = (id=11,clientId=42,assignment='81') => ({ id,clientId,employeeCode:`SYN-${id}`,firstName:'Synthetic',lastName:'Employee',salaryStructureId:assignment,annualCtc:120000,
  salaryComponents:{'1':0,BASIC:9999,PHONE:0,RATE:123.4567},salaryJson:'{"1":0,"BASIC":9999,"PHONE":0,"RATE":123.4567}',personalDetails:{},paymentDetails:{},portalAccess:false,isActive:true })
const options = overrides => ({ exchange,clientId:42,operation:'insert',template,employees:[],locations:[],managers:[],templates:[template],components,...overrides })
const { buildEmployeeTemplateDownload: build } = helper()
const smartImport = load('utils/smartBulkImport', { './xlsx': xlsx, './employeeCtc': ctc })
function salaryComponentsWorkbook(parse, write = xlsx.buildXlsxBlob) {
  return load('utils/employeeSalaryComponentsWorkbook', { './employeeSalaryImport': salaryImport, './employeeSalaryTemplate': salaryTemplates,
    './salaryTemplateInput': input, './employeeCtc': ctc, './smartBulkImport': smartImport,
    './importPreview': { parseImportPreviewSheets: parse }, './xlsx': { buildXlsxBlob: write } })
}

test('bulk salary component roundtrip sends only edited amounts and leaves untouched employees out of the job', async () => {
  const first = employee(11), second = employee(12)
  first.salaryComponents = { '1': 123.45, '4': 67.89 }
  second.salaryComponents = { '4': 40 }
  const context = { clientId: 42, employees: [first, second], setup: { salaryStructures: [template], salaryComponents: components },
    locationRules: { clientId: 42, bindings: [], rules: [] } }
  let sheets, output
  const workbook = salaryComponentsWorkbook(async () => sheets, value => { output = value; return new Blob(['xlsx']) })
  const downloaded = workbook.buildEmployeeSalaryComponentsWorkbook(context)
  sheets = downloaded.map(({ name, rows: [headers, ...rows] }) => ({ name, headers, rows: rows.map(row => row.map(String)) }))
  const file = new File(['fixture'], 'employee-salary-components.xlsx')
  const prepare = () => workbook.prepareEmployeeSalaryComponentsUpload(file, context)
  const basicIndex = sheets[0].headers.indexOf('BASIC'), rateIndex = sheets[0].headers.indexOf('RATE')
  assert.equal(sheets[0].rows[1][basicIndex], '')
  assert.deepEqual(await prepare(), { file: null, unchangedRows: 2 })

  first.salaryComponents['4'] = 80 // An unrelated update made after download.
  sheets[0].rows[0][basicIndex] = '123.4500'
  sheets[0].rows[1][basicIndex] = '0'
  sheets[0].rows[1][rateIndex] = ''
  const edited = await prepare()
  assert.equal(edited.unchangedRows, 1)
  assert.ok(edited.file)
  assert.deepEqual(output[0].rows[0].slice(0, 4), ['Employee ID', 'Employee Code', 'Salary Template Id', 'Salary Apply Mode'])
  assert.deepEqual(output[0].rows.slice(1), [['12', 'SYN-12', '81', 'Recurring', '0', '']])

  sheets[1].headers = sheets[1].headers.slice(0, 3)
  sheets[1].rows = sheets[1].rows.map(row => row.slice(0, 3))
  sheets[1].rows.find(row => row[0] === 'Client')[2] = '1'
  sheets[0].rows[0][rateIndex] = '80'
  sheets[0].rows[1][rateIndex] = '40'
  assert.deepEqual(await prepare(), { file: null, unchangedRows: 2 }, 'legacy untouched values and their default zeros are skipped too')
})

test('bulk salary component download and re-upload use only the selected columns and their original amounts', async () => {
  const context = { clientId: 42, employees: [employee()], setup: { salaryStructures: [template], salaryComponents: components },
    locationRules: { clientId: 42, bindings: [], rules: [] } }
  let sheets, output
  const workbook = salaryComponentsWorkbook(async () => sheets, value => { output = value; return new Blob(['xlsx']) })
  const downloaded = workbook.buildEmployeeSalaryComponentsWorkbook(context, ['4'])
  assert.deepEqual(downloaded[0].rows[0], ['Employee ID', 'Employee Code', 'Employee Name', 'RATE'])
  assert.deepEqual(downloaded[1].rows.slice(2), [
    ['Employee', '11', '81', '{"4":123.4567}'],
    ['Component', '4', 'RATE'],
  ])
  assert.throws(() => workbook.buildEmployeeSalaryComponentsWorkbook(context, []), /at least one salary component/)
  assert.throws(() => workbook.buildEmployeeSalaryComponentsWorkbook(context, ['2']), /no longer editable/)
  sheets = downloaded.map(({ name, rows: [headers, ...rows] }) => ({ name, headers, rows: rows.map(row => row.map(String)) }))
  const file = new File(['fixture'], 'employee-salary-components.xlsx')
  assert.deepEqual(await workbook.prepareEmployeeSalaryComponentsUpload(file, context), { file: null, unchangedRows: 1 })

  sheets[0].rows[0][3] = '0'
  const prepared = await workbook.prepareEmployeeSalaryComponentsUpload(file, context)
  assert.ok(prepared.file)
  assert.deepEqual(output[0].rows, [
    ['Employee ID', 'Employee Code', 'Salary Template Id', 'Salary Apply Mode', 'RATE · Daily rate [SALARY_INPUT:4]'],
    ['11', 'SYN-11', '81', 'Recurring', '0'],
  ])
})

test('payroll upload and update templates keep core fields and round-trip only the selected salary inputs', async () => {
  const config = { clientId: 42, templateId: '81', employees: [employee()], locations: [], operation: 'update',
    setup: { salaryStructures: [template], salaryComponents: components }, locationRules: { clientId: 42, bindings: [], rules: [] } }
  let sheets, output
  const payroll = load('utils/employeePayrollDataWorkbook', {
    './employeeSalaryTemplate': salaryTemplates, './employeeSalaryComponentsWorkbook': salaryComponentsWorkbook(),
    './employeeCtc': ctc, './importPreview': { parseImportPreviewSheets: async () => sheets }, './smartBulkImport': smartImport,
    './xlsx': { buildXlsxBlob: value => { output = value; return new Blob(['xlsx']) } },
  })
  const core = ['Employee Code', 'Emp Name', 'Email', 'Mobile', 'Location', 'Monthly CTC']
  assert.deepEqual(payroll.employeePayrollDataColumns(config, '81').map(column => column.name), ['BASIC', 'RATE'])
  assert.deepEqual(payroll.buildEmployeePayrollDataWorkbook(config)[0].rows[0], [...core, 'BASIC', 'RATE'])
  assert.deepEqual(payroll.buildEmployeePayrollDataWorkbook({ ...config, operation: 'insert' }, ['4'])[0].rows, [[...core, 'RATE']])
  assert.deepEqual(payroll.buildEmployeePayrollDataWorkbook(config, [])[0].rows[0], core)
  const changed = { ...config, locationRules: { ...config.locationRules,
    rules: [{ active: true, componentId: '4', calculationType: 'Formula', formula: 'BASIC * 0.1' }] } }
  assert.deepEqual(payroll.employeePayrollDataColumns(changed, '81').map(column => column.name), ['BASIC'])
  assert.throws(() => payroll.buildEmployeePayrollDataWorkbook(changed, ['4']), /no longer editable/)

  const [{ name, rows: [headers, ...rows] }] = payroll.buildEmployeePayrollDataWorkbook(config, ['4'])
  sheets = [{ name, headers, rows: rows.map(row => row.map(String)) }]
  sheets[0].rows[0][core.length] = '0'
  await payroll.prepareEmployeePayrollDataUpload(new File(['fixture'], 'employee-payroll-update.xlsx'), config)
  assert.deepEqual(output[0].rows[0].filter(header => header.includes('[SALARY_INPUT:')), ['RATE · Daily rate [SALARY_INPUT:4]'])
  assert.deepEqual(output[0].rows[1].slice(-4), ['', '81', 'Recurring', '0'])
})

const salaryColumn = (headers,id) => headers.findIndex(header => header.endsWith(`[SALARY_INPUT:${id}]`))
const calculatedColumn = (headers,id) => headers.findIndex(header => header.endsWith(`[SALARY_CALC:${id}]`))
const editableHeaders = headers => headers.filter(header=>!header.includes('[SALARY_CALC:'))

test('zero-employee clients download all core/custom and configured editable input headers without inventing rows', () => {
  for(const operation of ['insert','upsert']) {
    const {sheets,fieldCount}=build(options({operation,employees:[employee()]})),[header]=sheets[0].rows
    assert.equal(sheets[0].rows.length,2); assert.equal(fieldCount,header.length)
    assert.ok(sheets[0].rows[1].every(cell=>typeof cell==='object' ? cell.value==='' : cell===''),'the scaffold contains no fabricated employee or amount')
    assert.equal(sheets[0].table.name,'EmployeeSalaryInputs')
    assert.ok(header.includes(custom.header)); assert.ok(header.includes('Employee Code')); assert.ok(header.includes('Annual CTC')); assert.ok(header.includes('Monthly CTC'))
    assert.match(header[salaryColumn(header,1)],/Monthly amount/); assert.match(header[salaryColumn(header,4)],/Daily rate/)
    assert.equal(salaryColumn(header,2),-1); assert.equal(salaryColumn(header,5),-1); assert.equal(salaryColumn(header,6),-1)
    assert.ok(!header.includes('Salary Json')); assert.ok(!header.includes('Salary Template')); assert.ok(header.includes('Salary Template Id')); assert.ok(!header.includes('Salary Effective From'))
    assert.deepEqual(sheets[1].rows[0],['Mode',operation]); assert.ok(sheets[1].rows.some(row=>row[0]==='Client Id'&&row[1]==='42'))
    const reference=sheets.find(sheet=>sheet.name==='References')
    assert.ok(reference.rows.some(row=>row[1]==='PF'&&row[3]==='BASIC*12%'&&row[4]==='Calculated / reference only'))
  }
})

test('updates retain exact client-owned saved values, ID precedence, explicit zero, missing blank and rate precision', () => {
  const own=employee(),missing=employee(12),foreign=employee(13,99)
  missing.salaryComponents={};missing.salaryJson='{}'
  const original=JSON.stringify([own,missing,foreign]),{sheets}=build(options({operation:'update',employees:[own,missing,foreign]})),[header,...rows]=sheets[0].rows
  assert.equal(rows.length,2); assert.equal(rows[0][salaryColumn(header,1)],'0'); assert.equal(rows[0][salaryColumn(header,3)],'0'); assert.equal(rows[0][salaryColumn(header,4)],'123.4567')
  assert.equal(rows[1][salaryColumn(header,1)],''); assert.equal(rows[1][salaryColumn(header,3)],'','do not use the template default100')
  assert.equal(rows[0][header.indexOf('Salary Template Id')],'81'); assert.ok(!header.includes('Salary Effective From'))
  assert.equal(JSON.stringify([own,missing,foreign]),original)
})

test('an update does not switch another assigned template or label incompatible input units as the chosen units', () => {
  const other={...template,id:82,name:'Other template',lines:[{componentId:'1',value:'0'},{componentId:'4',value:'0',calculationType:'Fixed Amount'}]}
  const {sheets}=build(options({operation:'update',employees:[employee(12,42,'82')],templates:[template,other]})),[headers,row]=sheets[0].rows
  assert.equal(row[headers.indexOf('Salary Template Id')],'82'); assert.equal(row[salaryColumn(headers,1)],'0'); assert.equal(row[salaryColumn(headers,4)],'')
})

test('explicit field selection preserves required identity and includes a template reference only for salary inputs or onboarding', () => {
  const profile=build(options({operation:'update',selectedFieldCodes:['FirstName']})).sheets[0].rows[0]
  assert.deepEqual(profile.filter(header=>!header.includes('[SALARY_CALC:')),['Employee Code','First Name'])
  const basic=build(options({operation:'update',selectedFieldCodes:['SALARY_INPUT:1']})).sheets[0].rows[0]
  assert.equal(basic.filter(header=>!header.includes('[SALARY_CALC:')).length,3); assert.ok(basic.includes('Employee Code')); assert.ok(basic.includes('Salary Template Id')); assert.ok(!basic.includes('Salary Effective From'))
  assert.equal(salaryColumn(basic,3),-1); assert.ok(!basic.includes('Annual CTC'))
  const onboarding=build(options({selectedFieldCodes:['FirstName']})).sheets[0].rows[0]
  assert.deepEqual(onboarding.filter(header=>!header.includes('[SALARY_CALC:')),['Employee Code','First Name','Salary Template Id'])
  const ctcOnly=build(options({operation:'update',selectedFieldCodes:['MonthlyCtc']})).sheets[0].rows[0]
  assert.ok(ctcOnly.includes('Monthly CTC')); assert.ok(!ctcOnly.includes('Salary Effective From')); assert.equal(salaryColumn(ctcOnly,1),-1)
})

test('the no-template branch preserves static profile update headers and values', () => {
  const {sheets}=build(options({template:undefined,operation:'update',selectedFieldCodes:['FirstName','SalaryJson'],employees:[employee()]})),[headers,row]=sheets[0].rows
  assert.deepEqual(headers,['Employee Code','First Name','Salary Json']); assert.equal(row[2],employee().salaryJson)
  assert.equal(sheets.length,2); assert.ok(!headers.includes('Salary Effective From'))
})

test('foreign, inactive, missing and stale template selections fail; valid shared/multi-client selections are supported', () => {
  for(const bad of [{...template,clientId:'99'},{...template,active:false},{...template,id:99},{...template,lines:[]},{...template,lines:[{componentId:'1',value:'99'}]}])
    assert.throws(()=>build(options({template:bad})),/no longer active|does not belong/)
  assert.throws(()=>build(options({templates:[]})),/select its saved template/)
  for(const clientId of ['0','42:Client A;99:Client B']) {
    const allowed={...template,clientId}; assert.ok(build(options({template:allowed,templates:[allowed]})).fieldCount>0)
  }
})

test('conflicting code aliases are rejected only if no stable saved ID exists', () => {
  const row=employee();row.salaryComponents={basic:1,BASIC:2}
  assert.throws(()=>build(options({operation:'update',employees:[row]})),/conflicting saved input aliases/)
  row.salaryComponents['1']=0
  const [header,values]=build(options({operation:'update',employees:[row]})).sheets[0].rows
  assert.equal(values[salaryColumn(header,1)],'0')
})

test('derived columns contain row-local live formulas and matching table autofill rules at high-column addresses',async()=>{
  const {sheets}=build(options()),[header,row]=sheets[0].rows,hra=calculatedColumn(header,2),pf=calculatedColumn(header,5)
  assert.ok(hra>=26);assert.ok(pf>=26);assert.equal(row[hra].value,'');assert.equal(row[hra].type,'text')
  assert.match(row[hra].formula,/\*10%/);assert.match(row[hra].formula,/\$[A-Z]{2}2/);assert.match(row[hra].formula,/LEN\(/)
  assert.equal(sheets[0].table.columns[hra].formula,row[hra].formula);assert.equal(sheets[0].table.columns[salaryColumn(header,1)].formula,undefined)
  const xml=new TextDecoder().decode(await xlsx.buildXlsxBlob(sheets).arrayBuffer())
  assert.match(xml,/<f>/);assert.match(xml,/<calculatedColumnFormula>/);assert.match(xml,/EmployeeSalaryInputs/);assert.match(xml,/xl\/tables\/table1.xml/)
  assert.match(xml,/calcMode="auto" fullCalcOnLoad="1"/)
})

test('forward formula dependencies use the later calculated cell; circular dependencies fail clearly',()=>{
  const a=component(21,'ALLOW_A','Formula'),b=component(22,'ALLOW_B','Formula'),cs=[...components,a,b]
  const t={...template,lines:[{componentId:'21',formula:'ALLOW_B*10%'},{componentId:'22',formula:'BASIC*2'},{componentId:'1',value:'0'}]}
  const [header,row]=build(options({template:t,templates:[t],components:cs})).sheets[0].rows,bIndex=calculatedColumn(header,22)
  const letter=index=>{let result='';for(let n=index+1;n;n=Math.floor((n-1)/26))result=String.fromCharCode(65+(n-1)%26)+result;return result}
  assert.ok(row[calculatedColumn(header,21)].formula.includes(`$${letter(bIndex)}2`))
  const circular={...t,lines:[{componentId:'21',formula:'ALLOW_B+1'},{componentId:'22',formula:'ALLOW_A+1'}]}
  assert.throws(()=>build(options({template:circular,templates:[circular],components:cs})),/Circular salary formula/)
})

test('IF/MIN/MAX/ROUND/percent rules remain formulas; unsupported earned/location/slab/rounding context emits NA with an explanation',()=>{
  const cases=[
    [31,'SUPPORTED','Formula','IF(BASIC>=25000,125,ROUND(MIN(MAX(BASIC,0),25000)*0.5%,0))',undefined],
    [32,'EARNED','Formula','BASIC_EARNED*12%',undefined],[33,'LOC','Formula','BASIC*LOCATION_HRA_RATE',undefined],
    [34,'SLAB','Slab Based','0-10000:5;10000+:10',undefined],[35,'OVERRIDE','Formula','BASIC*10%','Nearest rupee'],
  ]
  const cs=[components[0],...cases.map(([id,code,type])=>component(id,code,type))],t={...template,lines:[{componentId:'1',value:'0'},...cases.map(([id,,,formula,roundingMode])=>({componentId:String(id),formula,roundingMode}))]}
  const {sheets}=build(options({template:t,templates:[t],components:cs})),[headers,row]=sheets[0].rows,reference=sheets.find(sheet=>sheet.name==='References')
  assert.match(row[calculatedColumn(headers,31)].formula,/MIN\(MAX\(/);assert.equal(reference.rows.find(r=>r[1]==='SUPPORTED')[5],'')
  for(const [id,code] of cases.slice(1)) { assert.match(row[calculatedColumn(headers,id)].formula,/NA\(\)/);assert.match(reference.rows.find(r=>r[1]===code)[5],/context|simulator|rounding|slab/i) }
})

test('foreign template guards are part of the actual cell and table formulas for both update and future new rows',()=>{
  for(const operation of ['update','insert']) {
    const {sheets}=build(options({operation,employees:[employee(11,42,'82')]})),[headers,row]=sheets[0].rows,column=calculatedColumn(headers,2)
    assert.match(row[column].formula,/<>"81"/);assert.equal(sheets[0].table.columns[column].formula,row[column].formula)
  }
})

test('a CTC-dependent formula guards inconsistent annual/monthly values without changing those input cells',()=>{
  const c=component(36,'FROM_CTC','Formula'),t={...template,lines:[{componentId:'36',formula:'MONTHLY_CTC*10%'}]}
  const own=employee();own.annualCtc=120001
  const {sheets}=build(options({operation:'update',template:t,templates:[t],components:[c],employees:[own]})),[headers,row]=sheets[0].rows
  assert.equal(row[headers.indexOf('Annual CTC')],'120001');assert.match(row[calculatedColumn(headers,36)].formula,/ABS\(ROUND\(/);assert.match(row[calculatedColumn(headers,36)].formula,/>0\.000001/)
})

test('calculated/previews are stripped with source row numbers, including cached/control-only scaffold rows; ordinary sheets remain unchanged',()=>{
  const {stripEmployeeCalculatedColumns:strip}=helper(),sheet={name:'Employees',headerRow:1,sourceRowNumbers:[2,4,7,8],headers:['Employee Code','Basic [SALARY_INPUT:1]','Salary Template Id','Salary Effective From','HRA [SALARY_CALC:2]','Days [SALARY_PREVIEW:PAYROLL_DAYS]'],
    rows:[['','','81','2026-11-01','999','31'],['SYN-0','0','81','','999','31'],['SYN-1','123.4567','','','100','31'],['','','','','','']]}
  const before=structuredClone(sheet),clean=strip(sheet)
  assert.deepEqual(clean.headers,sheet.headers.slice(0,4));assert.deepEqual(clean.rows,[['SYN-0','0','81',''],['SYN-1','123.4567','','']]);assert.deepEqual(clean.sourceRowNumbers,[4,7]);assert.equal(clean.headerRow,1);assert.deepEqual(sheet,before)
  const ordinary={name:'Employees',headers:['Employee Code'],rows:[['']]};assert.equal(strip(ordinary),ordinary)
})

test('template upload strips cached calculated amounts and uses an explicit row template without a picker choice',async()=>{
  let output;const api=helper(async()=>[{name:'Employees',headers:['Employee Code','Basic [SALARY_INPUT:1]','Salary Template Id','HRA [SALARY_CALC:2]'],rows:[['','','','999'],['SYN-1','0','81','999']]},
    {name:'References',headers:['HRA [SALARY_CALC:2]'],rows:[['do not strip this reference sheet']]}],value=>{output=value;return new Blob(['xlsx'])})
  await api.prepareEmployeeTemplateUpload(new File(['fixture'],'template.xlsx'))
  assert.deepEqual(output[0].rows,[['Employee Code','Basic [SALARY_INPUT:1]','Salary Template Id','Salary Apply Mode'],['SYN-1','0','81','Recurring']]);assert.deepEqual(output[1].rows,[['HRA [SALARY_CALC:2]'],['do not strip this reference sheet']])
})

test('canonical upload replaces old dates with recurring mode and retains zero, precision and other sheets',async()=>{
  const sheets=[{name:'Employees',headers:['Employee Code','First Name','Basic [SALARY_INPUT:1]','Salary Template Id','Salary Effective From'],
    rows:[['00017','Example','0','',''],['00018','Other','123.456789','81','2026-07-01'],['','','','','']]},
    {name:'References',headers:['Original'],rows:[['Private backup text remains untouched']]}, {name:'Instructions',headers:['Mode','insert'],rows:[['Rule','Review every row']]}]
  let output;const original=structuredClone(sheets),api=helper(async()=>sheets,value=>{output=value;return new Blob(['xlsx'])}),file=new File(['fixture'],'template.xlsx')
  const result=await api.prepareEmployeeTemplateUpload(file,{templateId:'81'},'update')
  assert.notEqual(result,file);assert.equal(result.name,'template.xlsx')
  assert.deepEqual(output[0].rows[0],['Employee Code','First Name','Basic [SALARY_INPUT:1]','Salary Template Id','Salary Apply Mode'])
  assert.deepEqual(output[0].rows[1],['00017','Example','0','81','Recurring'])
  assert.deepEqual(output[0].rows[2],['00018','Other','123.456789','81','Recurring'])
  assert.deepEqual(output[0].rows[3],['','','','']);assert.deepEqual(output[1].rows,[sheets[1].headers,...sheets[1].rows]);assert.deepEqual(output[2].rows,[sheets[2].headers,...sheets[2].rows])
  assert.deepEqual(sheets,original)
})

test('onboarding profile-only rows receive explicit assignment context; sparse update rows do not',async()=>{
  let output;const sheets=[{name:'Employees',headers:['Employee Code','First Name'],rows:[['NEW-1','Example'],['','']]}]
  const api=helper(async()=>structuredClone(sheets),value=>{output=value;return new Blob(['xlsx'])}),file=new File(['fixture'],'template.xlsx'),context={templateId:'81'}
  assert.equal(await api.prepareEmployeeTemplateUpload(file,context,'update'),file)
  await api.prepareEmployeeTemplateUpload(file,context,'insert')
  assert.deepEqual(output[0].rows[0],['Employee Code','First Name','Salary Template Id','Salary Apply Mode']);assert.deepEqual(output[0].rows[1],['NEW-1','Example','81','Recurring']);assert.deepEqual(output[0].rows[2],['',''])
  assert.equal(await api.prepareEmployeeTemplateUpload(file,context,'upsert',['NEW-1']),file)
  let parsed=false;const noContext=helper(async()=>{parsed=true;return[]})
  assert.equal(await noContext.prepareEmployeeTemplateUpload(file),file);assert.equal(parsed,true)
})

test('profile-only updates ignore the auto-selected template and recurring salary inputs work without a date',async()=>{
  const file=new File(['fixture'],'template.xlsx'),context={templateId:'81'}
  const profile=helper(async()=>[{name:'Employees',headers:['Employee Code','First Name'],rows:[['SYN-1','Example']]}])
  assert.equal(await profile.prepareEmployeeTemplateUpload(file,context,'update'),file)
  let output;const salary=helper(async()=>[{name:'Employees',headers:['Employee Code','Basic [SALARY_INPUT:1]','Salary Effective From'],rows:[['SYN-1','0','2026-07-01']]}],value=>{output=value;return new Blob(['xlsx'])})
  await salary.prepareEmployeeTemplateUpload(file,context,'update')
  assert.deepEqual(output[0].rows[1],['SYN-1','0','81','Recurring'])
  const missingDate=helper(async()=>[{name:'Employees',headers:['Employee Code','Basic [SALARY_INPUT:1]'],rows:[['SYN-1','0']]}])
  await assert.doesNotReject(()=>missingDate.prepareEmployeeTemplateUpload(file,context,'update'))
})

test('CTC-only updates are recurring and keep the existing template', async () => {
  const file = new File(['fixture'], 'template.xlsx')
  const sheet = { name: 'Employees', headers: ['Employee Code', 'Monthly CTC', 'Salary Template Id', 'Salary Effective From'],
    rows: [['SYN-1', '0', '81', '2026-07-01'], ['SYN-2', '', '', '']] }
  let output
  const capture = sheets => { output = sheets; return new Blob(['xlsx']) }
  const api = helper(async () => [sheet], capture)
  await api.prepareEmployeeTemplateUpload(file, { templateId: '81' }, 'update')
  assert.deepEqual(output[0].rows[0], ['Employee Code', 'Monthly CTC', 'Salary Template Id', 'Salary Apply Mode'])
  assert.deepEqual(output[0].rows.slice(1), [['SYN-1', '0', '', 'Recurring'], ['SYN-2', '', '']])
  const mapper = load('utils/smartBulkImport', { './xlsx': { buildXlsxBlob: capture }, './employeeCtc': ctc })
  mapper.prepareMappedBulkImport(file, sheet, fields.employeeImportDefinition(exchange), { EmployeeCode: 0, MonthlyCtc: 1 },
    { operation: 'update', employeeSalaryContext: { templateId: '81' } })
  const [headers, changed, unchanged] = output[0].rows
  assert.ok(!headers.includes('Salary Template Id'))
  assert.equal(changed[headers.indexOf('Annual CTC')], '0')
  assert.equal(changed[headers.indexOf('Salary Apply Mode')], 'Recurring')
  assert.equal(unchanged[headers.indexOf('Salary Apply Mode')], '')
  assert.deepEqual(salaryImport.employeeSalaryImportIssues(headers, Object.fromEntries(headers.map((header, index) => [header, changed[index]])), 2), [])
})

test('upload refuses a conflicting explicit template instead of overwriting it; invalid context and duplicate controls also fail',async()=>{
  const file=new File(['fixture'],'template.xlsx'),context={templateId:'81'}
  const conflicting=helper(async()=>[{name:'Employees',headers:['Employee Code','Basic [SALARY_INPUT:1]','Salary Template Id'],rows:[['SYN-1','0','82']]}])
  await assert.rejects(()=>conflicting.prepareEmployeeTemplateUpload(file,context,'update'),/row 2.*82.*81.*not overwritten/)
  await assert.rejects(()=>conflicting.prepareEmployeeTemplateUpload(file,{templateId:'invalid'}),/saved salary template/)
  const duplicate=helper(async()=>[{name:'Employees',headers:['Employee Code','Salary Template Id','SalaryTemplateId'],rows:[['SYN-1','81','81']]}])
  await assert.rejects(()=>duplicate.prepareEmployeeTemplateUpload(file,context),/duplicate Salary Template Id/)
})

test('a canonical single-sheet CSV remains supported and gains an Employees XLSX sheet after context stamping',async()=>{
  let output;const api=helper(async()=>[{name:'CSV',headers:['Employee Code','First Name'],rows:[['00017','Example']]}],value=>{output=value;return new Blob(['xlsx'])})
  const result=await api.prepareEmployeeTemplateUpload(new File(['code,name\n00017,Example'],'template.csv'),{templateId:'81'},'insert')
  assert.equal(result.name,'template.xlsx');assert.equal(output[0].name,'Employees');assert.equal(output[0].rows[1][0],'00017')
  await assert.rejects(()=>helper(async()=>[{name:'Other',headers:[],rows:[]}]).prepareEmployeeTemplateUpload(new File(['fixture'],'other.xlsx'),{templateId:'81'}),/canonical Employees/)
})

test('actual blank template XLSX → real parser → context-stamped upload preserves input headers, 0, precision and reference sheets',
  {skip:!process.env.FREVO_PLAYWRIGHT_MODULE},async()=>{
    const {chromium}=await import(pathToFileURL(process.env.FREVO_PLAYWRIGHT_MODULE).href),browser=await chromium.launch({headless:true,...(process.env.FREVO_CHROMIUM_PATH?{executablePath:process.env.FREVO_CHROMIUM_PATH}:{})})
    try {
      const page=await browser.newPage(),requests=[];await page.route('**/*',route=>{requests.push(route.request().url());return route.abort()})
      const parser=ts.transpileModule(read('utils/importPreview'),{compilerOptions:{module:ts.ModuleKind.ES2022,target:ts.ScriptTarget.ES2022}}).outputText,moduleUrl='data:text/javascript;base64,'+Buffer.from(parser).toString('base64')
      const parse=async file=>page.evaluate(async({moduleUrl,bytes,name})=>(await import(moduleUrl)).parseImportPreviewSheets(new File([new Uint8Array(bytes)],name)),{moduleUrl,bytes:[...new Uint8Array(await file.arrayBuffer())],name:file.name})
      const {sheets}=build(options()),blank=new File([xlsx.buildXlsxBlob(sheets)],'blank-template.xlsx'),[empty]=await parse(blank)
      assert.equal(empty.rows.length,0);assert.ok(empty.headers.includes(custom.header));assert.ok(salaryColumn(empty.headers,1)>=0);assert.equal(salaryColumn(empty.headers,5),-1)
      const header=sheets[0].rows[0],row=header.map(()=>''),index=name=>header.indexOf(name)
      row[index('Employee Code')]='00017';row[index('First Name')]='Example';row[salaryColumn(header,1)]='0';row[salaryColumn(header,4)]='123.456789'
      sheets[0].rows.push(row)
      const original=new File([xlsx.buildXlsxBlob(sheets)],'completed-template.xlsx'),api=helper(parse)
      const prepared=await api.prepareEmployeeTemplateUpload(original,{templateId:'81'},'insert'),result=await parse(prepared),employees=result.find(sheet=>sheet.name==='Employees')
      assert.equal(employees.rows[0][salaryColumn(employees.headers,1)],'0');assert.equal(employees.rows[0][salaryColumn(employees.headers,4)],'123.456789')
      assert.equal(employees.rows[0][employees.headers.indexOf('Salary Template Id')],'81');assert.equal(employees.rows[0][employees.headers.indexOf('Salary Apply Mode')],'Recurring');assert.ok(!employees.headers.includes('Salary Effective From'))
      assert.deepEqual(result.find(sheet=>sheet.name==='References'),(await parse(original)).find(sheet=>sheet.name==='References'));assert.deepEqual(requests,[])
    }finally{await browser.close()}
  })
