// Synthetic layout verification only: every request stays on this random-port
// fixture. No running portal, application API or saved employee data is used.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repo = fileURLToPath(new URL('../', import.meta.url)), ui = path.join(repo, 'payroll-ui')
const require = createRequire(path.join(ui, 'package.json'))
const { createServer } = await import(pathToFileURL(require.resolve('vite')).href)
const runtime = JSON.parse(await fs.readFile(process.env.HRMS_PLAYWRIGHT_RUNTIME || 'C:/Users/APPC0024/Documents/Codex/2026-10-25/task/live-playwright-local/playwright-runtime-paths.json', 'utf8'))
if (runtime.browserPath) process.env.PLAYWRIGHT_BROWSERS_PATH = runtime.browserPath
const { chromium } = await import(pathToFileURL(runtime.module).href)
const output = path.join(repo, 'outputs/content-scroll-ui'); await fs.mkdir(output, { recursive: true })
const employeeCount = 125
const employees = Array.from({ length: employeeCount }, (_, i) => ({ employeeId: i + 1, employeeCode: `SCROLL${String(i + 1).padStart(3, '0')}`, employeeName: `Synthetic scroll employee ${String(i + 1).padStart(3, '0')}`, workLocationId: 10, payrollDivisor: 31 }))
const group = { id: 1, name: 'Synthetic monthly policy', clientId: 7, employeeIds: employees.map(e => e.employeeId), attendanceMode: 'Monthly', workLocationId: 0, workWeek: 'Sunday off', attendanceCycleStartDay: 1, attendanceCycleEndDay: 31 }
const manual = { calendarDays: 31, hasLocationRules: true, policyVersion: 'synthetic-v1', employeePolicyVersions: Object.fromEntries(employees.map(e => [e.employeeId, `p-${e.employeeId}`])), needsPolicyReview: false, needsPolicyReviewEmployeeIds: [], document: { version: 1, origin: 'ManualLocationGrid', clientId: 7, month: '2026-12', revision: 0, rows: [] }, employees, locations: [{ id: 10, clientId: 7, name: 'Synthetic north work location', state: 'Synthetic State', city: 'North', isActive: true }], policyDays: [], recordedWorkingDays: [] }
const metadata = employees.map(e => ({ key: `employee:${e.employeeId}`, ...e, employeeTemplateId: 'MAIN', employeeTemplateName: 'Single Main template', templateId: 'MAIN', templateName: 'Single Main template', payrollDays: 31, nativePart: false, issue: '' }))
const monthly = employees.map(e => ({ ...e, clientId: 7, month: '2026-12', department: 'Operations', workWeek: 'Sunday off', workingDays: 31, presentDays: null, payableDays: 0, lopDays: 31, sourceType: 'Monthly', remarks: '' }))
const virtual = path.join(ui, '.codex-content-scroll-fixture.tsx')
const fixture = `import React from'react';import{createRoot}from'react-dom/client';import{BrowserRouter}from'react-router-dom';import{ConfigProvider,Button}from'antd';import theme from'./src/theme/hrmsTheme';import AuthGate from'./src/components/AuthGate';import ToastProvider from'./src/components/ToastProvider';import Manager from'./src/components/ManualAttendanceManager';import DataTable from'./src/components/DataTable';import RecordList from'./src/components/RecruitmentRecordList';import SalaryDesigner from'./src/components/SalaryTemplateDesigner';import Header from'./src/components/layout/AppPageHeader';import FooterPortal from'./src/components/layout/PageFooterPortal';import'./src/index.css';import'./src/OrganizationSetup.css';import'./src/RecruitmentViewport.css';import'./src/components/PayrollLocationFlow.css';import'./src/components/SalaryTemplateWorkspace.css';import'./src/components/SalaryTemplateComponents.css';import'./src/components/RecruitmentWorkspaceLayout.css';import'./src/SecurityDrawerCompact.css';import'./src/components/SecurityWorkspace.css';import'./src/components/RecruitmentPipelineWorkspace.css';import'./src/components/RecruitmentOrchestration.css';import'./src/AppShell.css';import'./src/PageContentScroll.css';
document.documentElement.classList.add('portal-shell-mounted');document.body.classList.add('portal-shell-mounted');
const salaryComponents=Array.from({length:48},(_,i)=>({id:i+1,code:'PART_'+(i+1),name:'Synthetic salary component '+String(i+1).padStart(3,'0'),category:'Earning',componentRole:'Regular Earning',calculationType:'Fixed Amount',active:true,value:'0',formula:'',proRata:false}));const salaryTemplate={id:41,clientId:'7',name:'Synthetic Main',annualCtc:'',active:true,lines:salaryComponents.map(row=>({componentId:String(row.id),calculationType:'Formula',formula:'0',value:''}))};
const records=Array.from({length:48},(_,i)=>({id:i+1,name:'Synthetic record '+String(i+1).padStart(3,'0'),code:'SCROLL'+String(i+1).padStart(3,'0'),location:'Synthetic north work location',status:'Active'}));
function SettingsFormFixture(){const[count,setCount]=React.useState(0),[dialog,setDialog]=React.useState(false);return <><form id="synthetic-settings-form" onSubmit={event=>{event.preventDefault();setCount(value=>value+1)}}><Button onClick={()=>setDialog(true)}>Open local dialog</Button><output data-testid="form-save-count">{count}</output><table className="fixture-settings-table" style={{width:'100%',borderCollapse:'collapse'}}><tbody>{records.map(row=><tr key={row.id} style={{height:52}}><td>{row.name}</td><td><input aria-label={'Setting '+row.id} defaultValue="0"/></td></tr>)}</tbody></table></form><FooterPortal><div className="workspace-form-footer"><Button type="primary" htmlType="submit" form="synthetic-settings-form">Save settings</Button></div></FooterPortal>{dialog&&<div role="dialog" aria-modal="true" data-testid="local-test-dialog" style={{position:'fixed',zIndex:1000,top:120,left:20,width:300,padding:20,background:'white',border:'1px solid #999'}}><p>Local dialog workspace</p><FooterPortal><div><Button>Local footer action</Button></div></FooterPortal><Button onClick={()=>setDialog(false)}>Close local dialog</Button></div>}</>}function GuardedRecords({screen,children}){return screen==='salary'?<div className="salary-template-workspace"><div className="salary-workspace-scroll"><div className="salary-workspace-designer"><div className="salary-template-components"><div className="salary-component-workspace"><div className="salary-component-lines">{children}</div></div></div></div></div></div>:screen==='ats'?<div className="recruitment-guided-workspace"><div className="recruitment-guided-workspace-body"><aside className="recruitment-guided-workspace-sidebar">Guided workflow</aside><div className="recruitment-guided-workspace-content">{children}</div></div></div>:screen==='security'?<section className="security-workspace"><div className="security-user-directory-panel ant-card"><div className="ant-card-body">{children}</div></div></section>:screen==='pipeline'?<section className="recruitment-pipeline-both"><div className="pipeline-results is-both"><div className="pipeline-demand-table"><div className="ant-card-body">{children}</div></div></div></section>:children}function App(){const[month,setMonth]=React.useState('2026-12'),[structure,setStructure]=React.useState(salaryTemplate);const screen=new URLSearchParams(location.search).get('screen'),isTable=['table','salary','ats','security','pipeline'].includes(screen),isCards=screen==='cards',isSalary=screen==='salary-editor',isForm=screen==='form';return <ConfigProvider theme={theme}><BrowserRouter><ToastProvider><AuthGate><div className="hrms-shell"><aside className="hrms-sidebar" data-testid="fixed-sidebar"><div className="hrms-sidebar-head"><strong>Frevo One</strong></div><nav>Attendance Review<br/>Employees<br/>Payroll</nav></aside><main className="hrms-main"><div className="hrms-topbar" data-testid="fixed-topbar"><div className="hrms-topbar-left">Synthetic organization</div><div className="hrms-topbar-tools"><Button>Agentic mode</Button><Button>Account</Button></div><Header title={isSalary?'Salary Templates':isTable||isCards?'Employees':'Attendance Review'} icon={null} breadcrumbs={[]} actions={isSalary?undefined:<Button data-testid="header-client">Synthetic client</Button>} workspace={isSalary?'salary-templates':isTable||isCards?'employees':'attendance-review'}/></div><div className="hrms-content" data-testid="page-scroller"><div className="hrms-page-body">{isForm?<SettingsFormFixture/>:isSalary?<SalaryDesigner initialClientId={7} clients={[{id:7,name:'Synthetic client',code:'SYN',isActive:true}]} components={salaryComponents} structure={structure} setStructure={setStructure} templates={[salaryTemplate]} onTemplateDeleted={()=>{}} saveTemplate={()=>false}/>:isCards?<section className="recruitment-viewport"><RecordList rows={records} view="Cards" title={r=>r.name} subtitle={r=>r.code} filters={[]} columns={[{key:'location',label:'Work location'},{key:'status',label:'Status'}]} actions={r=><Button data-testid={'card-action-'+r.id}>Open</Button>}/></section>:isTable?<section className="recruitment-viewport candidate-applications-workspace"><GuardedRecords screen={screen}><DataTable rows={records} fillHeight getRowId={r=>r.id} hideExport columns={[{key:'name',label:'Employee',width:230},{key:'code',label:'Code'},{key:'location',label:'Work location',width:250},{key:'status',label:'Status'}]} actions={r=><Button data-testid={'action-'+r.id}>Open</Button>}/></GuardedRecords></section>:<section className="pay-runs payroll-attendance-page"><Manager clientId={7} group={${JSON.stringify(group)}} monthlyInputRows={${JSON.stringify(metadata)}} reviewMonth={month} onReviewMonthChange={setMonth} clientControl={<span>Synthetic client · Attendance policy</span>} headerControlsSlot="attendance-review-page-controls" onMessage={()=>{}} onPayrollNavigate={()=>{}}/></section>}</div></div><div id="workspace-page-footer" className="hrms-page-footer"/></main></div></AuthGate></ToastProvider></BrowserRouter></ConfigProvider>}createRoot(document.getElementById('root')).render(<App/>);`
const unknown = [], writes = [], errors = [], checks = [], layouts = []
let origin = ''
const plugin = { name: 'isolated-content-scroll', enforce: 'pre', resolveId(id) { if (id === '/.codex-content-scroll-fixture.tsx') return virtual }, load(id) {
  const clean = id.split('?')[0].replaceAll('\\', '/')
  if (clean === virtual.replaceAll('\\', '/')) return fixture
  if (clean.endsWith('/src/services/apiBaseUrl.ts')) return 'export function resolveRuntimeApiBase(){return window.location.origin}'
  if (clean.endsWith('/src/components/AuthGate.tsx')) return `const user={id:1,clientId:null,displayName:'Synthetic attendance administrator',permissions:['attendance.manage','settings.manage','payroll.run'],roles:['client_admin'],isActive:true};export function useAuthSession(){return{user,originalUser:user,activeClientId:7,selectClient:()=>true}};export default function AuthGate({children}){return children}`
}, configureServer(server) { server.middlewares.use(async(req,res,next) => {
  const url = new URL(req.url, origin || 'http://127.0.0.1'), p = url.pathname
  const reply = value => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
  if (p === '/' && url.searchParams.has('reset')) {res.writeHead(200,{'content-type':'text/html'});return res.end('<html><body>Synthetic reset</body></html>')}
  if (p === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(await server.transformIndexHtml(req.url, '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/.codex-content-scroll-fixture.tsx"></script></body></html>')) }
  if (!p.startsWith('/api/')) return next()
  if (p === '/api/payroll-calculation/catalogue' && req.method === 'POST') return reply(Array.from({length:49},(_,i)=>({token:i===48?'PAYROLL_DAYS':'PART_'+(i+1),meaning:'Salary component',source:'Synthetic engine',unit:'Amount',example:'0',availability:'Available',legacy:false})))
  if (p === '/api/clients/7/location-salary-rules') return reply({schemaVersion:1,clientId:7,revision:0,locations:[],rules:[],bindings:[]})
  if (req.method !== 'GET') { writes.push(req.method + ' ' + p); res.writeHead(403); return res.end('{}') }
  if (p === '/api/leave-attendance/attendance/manual-locations') return reply(manual)
  if (p === '/api/leave-attendance/attendance/monthly') return reply(monthly)
  if (p === '/api/leave-attendance/attendance/approval') return reply({ enabled: false, rows: [] })
  if (p === '/api/leave-attendance/attendance/context') return reply({ settings: { checkInTime: '09:00:00', checkOutTime: '18:00:00', minimumHoursForHalfDay: 4, minimumHoursForFullDay: 8, maximumHoursAllowedForFullDay: 12, rules: { allowManualHalfDay: true } }, preferences: { workLocationId: 0, workWeek: 'Sunday off', attendanceCycleStartDay: 1, attendanceCycleEndDay: 31 }, schedule: { workWeek: 'Sunday off' }, holidays: [], leaveBalances: [] })
  if (p.endsWith('/leave-types') || p === '/api/dropdowns' || p === '/api/leave-attendance/attendance/daily-grid') return reply([])
  unknown.push(p); return reply([])
}) } }
const server = await createServer({ root: ui, configFile: false, cacheDir: path.join(output, '.vite-cache'), plugins: [plugin], server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/*'] } }, esbuild: { jsx: 'automatic' } })
await server.listen(); origin = `http://127.0.0.1:${server.httpServer.address().port}`
const browser = await chromium.launch({ headless: true, channel: 'chrome' })
const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' }); page.setDefaultTimeout(15000)
page.on('pageerror', error => errors.push(error.message))
const fresh = async (url=origin) => {await page.goto(origin+'/?reset=1');await page.evaluate(()=>{sessionStorage.clear();localStorage.clear()});await page.goto(url)}
const checkScroll = async (name, kind='table') => {
  await page.waitForFunction(kind=>kind==='salary'||document.querySelector('#workspace-page-footer')?.children.length>0,kind,{timeout:5000})
  const metrics = await page.evaluate(kind=>{
    const content=document.querySelector('.hrms-content'),top=document.querySelector('.hrms-topbar'),sidebar=document.querySelector('.hrms-sidebar'),header=document.querySelector('.hrms-page-header'),client=document.querySelector('.salary-workspace-client')||document.querySelector('[data-testid="header-client"]')
    const data=kind==='cards'?document.querySelector('.candidate-application-list'):kind==='salary'?document.querySelector('.salary-component-lines'):document.querySelector('.shared-attendance-calendar tbody')||document.querySelector('.ant-table-tbody')||document.querySelector('.fixture-settings-table tbody')
    const rect=node=>node?{top:node.getBoundingClientRect().top,left:node.getBoundingClientRect().left,width:node.getBoundingClientRect().width,height:node.getBoundingClientRect().height,bottom:node.getBoundingClientRect().bottom}:null
    if(!data)throw Error('No production record region found')
    let owner=data
    while(owner&&owner!==document.body){if(owner.scrollHeight>owner.clientHeight+40&&/auto|scroll/.test(getComputedStyle(owner).overflowY))break;owner=owner.parentElement}
    if(!owner||owner===document.body)throw Error('No middle data scroll owner found')
    owner.setAttribute('data-testid','active-data-scroller');owner.scrollTop=0
    const footer=document.querySelector('.attendance-calendar-pagination')||document.querySelector('.workspace-form-footer')||document.querySelector('.workspace-table-footer')||document.querySelector('.ant-smart-table .ant-pagination')||document.querySelector('.recruitment-record-pagination')||document.querySelector('.salary-component-footer')
    const footerAncestors=[];for(let n=footer;n&&n!==document.body;n=n.parentElement){const cs=getComputedStyle(n);footerAncestors.push({className:n.className,position:cs.position,overflowX:cs.overflowX,overflowY:cs.overflowY,height:n.clientHeight,scrollHeight:n.scrollHeight})}
    const rowCount=kind==='cards'?document.querySelectorAll('.candidate-application-list > article').length:kind==='salary'?document.querySelectorAll('.salary-component-template-line').length:data.querySelectorAll('tr:not(.ant-table-measure-row)').length
    return {viewport:{width:innerWidth,height:innerHeight},top:rect(top),sidebar:rect(sidebar),header:rect(header),client:rect(client),footer:rect(footer),footerAncestors,owner:{...rect(owner),scrollHeight:owner.scrollHeight,clientHeight:owner.clientHeight,className:owner.className},data:rect(data),rowCount,mainScrollHeight:content.scrollHeight,mainClientHeight:content.clientHeight,horizontalOverflow:document.documentElement.scrollWidth>innerWidth+1}
  },kind)
  layouts.push({name,...metrics})
  assert.equal(metrics.horizontalOverflow,false,`${name}: no horizontal page overflow`)
  assert.ok(metrics.owner.clientHeight>=(metrics.viewport.width<600?80:150),`${name}: usable middle data height (${metrics.owner.clientHeight})`)
  assert.ok(metrics.rowCount>=(kind==='cards'?10:25),`${name}: all current-page records are rendered (${metrics.rowCount})`)
  assert.ok(metrics.footer,`${name}: production footer/pagination exists`)
  if(!(kind==='salary'&&metrics.viewport.width<=580))assert.ok(metrics.footer.top>=metrics.top.bottom-1&&metrics.footer.bottom<=metrics.viewport.height+1,`${name}: footer visible at start (${JSON.stringify(metrics.footer)})`)
  const scroller=page.getByTestId('active-data-scroller')
  await scroller.evaluate(n=>n.scrollTop=n.scrollHeight/2)
  await page.screenshot({path:path.join(output,`${name}-middle.png`)})
  await scroller.evaluate(n=>n.scrollTop=n.scrollHeight)
  const after=await page.evaluate(()=>{
    const rect=node=>node?{top:node.getBoundingClientRect().top,left:node.getBoundingClientRect().left,bottom:node.getBoundingClientRect().bottom,height:node.getBoundingClientRect().height}:null
    return {top:rect(document.querySelector('.hrms-topbar')),header:rect(document.querySelector('.hrms-page-header')),sidebar:rect(document.querySelector('.hrms-sidebar')),client:rect(document.querySelector('.salary-workspace-client')||document.querySelector('[data-testid="header-client"]')),footer:rect(document.querySelector('.attendance-calendar-pagination')||document.querySelector('.workspace-form-footer')||document.querySelector('.workspace-table-footer')||document.querySelector('.ant-smart-table .ant-pagination')||document.querySelector('.recruitment-record-pagination')||document.querySelector('.salary-component-footer'))}
  })
  for(const key of ['top','header','sidebar','client',...(kind==='salary'&&metrics.viewport.width<=580?[]:['footer'])])assert.ok(Math.abs(after[key].top-metrics[key].top)<=1,`${name}: ${key} stays fixed while middle records scroll`)
  const finalRecord=page.locator(kind==='salary'?'.salary-component-template-line':kind==='cards'?'.candidate-application-list > article':'.shared-attendance-calendar tbody tr, .ant-table-tbody tr:not(.ant-table-measure-row), .fixture-settings-table tbody tr').last();const finalBox=await finalRecord.boundingBox();assert.ok(finalBox&&finalBox.y<metrics.viewport.height&&finalBox.y+finalBox.height>metrics.top.bottom,`${name}: final record reachable in middle region`)
  await page.screenshot({path:path.join(output,`${name}-bottom.png`)})
  await scroller.evaluate(n=>n.scrollTop=0)
  await page.screenshot({path:path.join(output,`${name}-top.png`)})
  checks.push(`${name}: ${metrics.rowCount} rendered records, middle scroll only, fixed header/client/footer, final records reachable, no horizontal overflow`)
}
const checkCards = name => checkScroll(name,'cards')
try {
  for(const [width,height]of process.env.HRMS_SCROLL_GUARDS_ONLY||process.env.HRMS_FIXED_SALARY_ONLY||process.env.HRMS_FIXED_FORM_ONLY?[]:[[1366,768],[768,1024],[390,844]]){
    await page.setViewportSize({width,height})
    for(const [label,slug]of [['Location calendar','location'],['Monthly inputs','monthly'],['Date calendar','date']]){
      await fresh()
      const tab=page.getByRole('tab',{name:new RegExp(label)})
      await tab.waitFor();await tab.click()
      if(slug==='monthly')await page.getByRole('columnheader',{name:'Salary template',exact:true}).waitFor()
      else await page.getByRole('grid',{name:slug==='location'?'Location attendance calendar':'Employee attendance calendar',exact:true}).waitFor()
      if(width===1366&&slug==='location'){
        const grid=page.getByRole('grid',{name:'Location attendance calendar',exact:true})
        const one=grid.getByRole('gridcell',{name:'1:10 2026-12-01 Pending',exact:true}),two=grid.getByRole('gridcell',{name:'2:10 2026-12-02 Pending',exact:true})
        await one.click({modifiers:['Control']});await two.click({modifiers:['Control']})
        assert.equal(await one.getAttribute('aria-selected'),'true');assert.equal(await two.getAttribute('aria-selected'),'true')
        checks.push('Location calendar retains Ctrl multi-cell selection in the scrolling page')
      }
      await checkScroll(`${width}-${slug}`)
    }
    await fresh(origin+'/?screen=table');await page.getByText('Synthetic record 001',{exact:true}).waitFor();await checkScroll(`${width}-shared-table`)
    if(width===1366){
      await page.locator('.ant-pagination-next button').last().click();const first=page.getByText('Synthetic record 026',{exact:true});await first.waitFor();await first.scrollIntoViewIfNeeded()
      assert.ok((await first.boundingBox()).y>0);const last=page.getByText('Synthetic record 048',{exact:true});await last.scrollIntoViewIfNeeded();assert.ok((await last.boundingBox()).y<768)
      checks.push('Shared table next page retains reachable first and final records after page scrolling')
    }
    await fresh(origin+'/?screen=cards');await page.getByRole('heading',{name:'Synthetic record 001',exact:true}).waitFor();await checkCards(`${width}-record-cards`)
    if(width===1366){
      await page.locator('.ant-pagination-next button').last().click();const first=page.getByRole('heading',{name:'Synthetic record 011',exact:true});await first.waitFor();await first.scrollIntoViewIfNeeded()
      assert.ok((await first.boundingBox()).y>0);checks.push('Recruitment cards next page preserves reachable records and actions')
    }
  }
  for(const width of process.env.HRMS_FIXED_SALARY_ONLY||process.env.HRMS_FIXED_FORM_ONLY?[]:[1366,390]){await page.setViewportSize({width,height:width===390?844:768});for(const guard of ['ats','security','pipeline']){await fresh(origin+'/?screen='+guard);await page.getByText('Synthetic record 001',{exact:true}).waitFor();await checkScroll(`${width}-${guard}-table`)

  }}
  if(!process.env.HRMS_SCROLL_GUARDS_ONLY&&!process.env.HRMS_FIXED_FORM_ONLY)for(const [width,height]of [[1366,768],[768,1024],[390,844]]){await page.setViewportSize({width,height});await fresh(origin+'/?screen=salary-editor');await page.getByRole('button',{name:'Components & formulas',exact:true}).click();await page.getByLabel('Salary template name',{exact:true}).waitFor();await page.getByRole('button',{name:'Save template',exact:true}).waitFor();await checkScroll(`${width}-salary-editor`,'salary');const box=await page.locator('.salary-workspace-client').boundingBox();if(width>1000)assert.ok(box.x>width/2,'salary client selector stays on the right')}
  if(!process.env.HRMS_FIXED_SALARY_ONLY&&!process.env.HRMS_SCROLL_GUARDS_ONLY)for(const [width,height]of [[1366,768],[390,844]]){await page.setViewportSize({width,height});await fresh(origin+'/?screen=form');await page.getByRole('button',{name:'Save settings',exact:true}).waitFor();await checkScroll(`${width}-settings-submit`);await page.getByRole('button',{name:'Save settings',exact:true}).click();assert.equal(await page.getByTestId('form-save-count').innerText(),'1');await page.getByRole('button',{name:'Open local dialog',exact:true}).scrollIntoViewIfNeeded();await page.getByRole('button',{name:'Open local dialog',exact:true}).click();await page.getByRole('button',{name:'Local footer action',exact:true}).waitFor();assert.equal(await page.locator('#workspace-page-footer').getByRole('button',{name:'Local footer action',exact:true}).count(),0);assert.equal(await page.getByTestId('local-test-dialog').getByRole('button',{name:'Local footer action',exact:true}).count(),1);await page.getByRole('button',{name:'Close local dialog',exact:true}).click();checks.push(`${width}: portalled Save submits its associated native form exactly once and dialog footer stays local`)}
  assert.deepEqual(writes,[]);assert.deepEqual(errors,[])
  await fs.writeFile(path.join(output,process.env.HRMS_FIXED_FORM_ONLY?'form-fixed-result.json':process.env.HRMS_FIXED_SALARY_ONLY?'salary-fixed-result.json':process.env.HRMS_SCROLL_GUARDS_ONLY?'guards-result.json':'result.json'),JSON.stringify({checks,layouts,unknown,writes,errors},null,2));console.log(JSON.stringify({checks,unknown,writes,errors},null,2))
}catch(error){await fs.writeFile(path.join(output,'failure.json'),JSON.stringify({error:String(error),layouts,unknown,writes,errors,body:await page.locator('body').innerText().catch(()=> '')},null,2));await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});throw error}
finally{await browser.close();await server.close()}
