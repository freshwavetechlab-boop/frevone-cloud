// Real UI and inline workflows with synthetic HTTP only. Never connects to user API, DB or delivery.
import fs from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
const toolsRoot = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(toolsRoot, '../payroll-ui'), require = createRequire(path.join(root, 'package.json'))
const { createServer } = await import(pathToFileURL(require.resolve('vite')).href)
const runtime = JSON.parse(await fs.readFile(process.env.HRMS_PLAYWRIGHT_RUNTIME || 'C:/Users/APPC0024/Documents/Codex/2026-10-25/task/live-playwright-local/playwright-runtime-paths.json', 'utf8'))
if (runtime.browserPath) process.env.PLAYWRIGHT_BROWSERS_PATH = runtime.browserPath
const { chromium } = await import(pathToFileURL(runtime.module).href)
const output = path.resolve(toolsRoot, '../outputs/agentic-conversation-ui'); await fs.mkdir(output, { recursive: true })
const entry = path.join(root, '.codex-agentic-conversation-fixture.tsx'), permissions = ['settings.manage', 'employees.manage', 'recruitment.manage']
const fixtureSource = `import React from 'react';import{createRoot}from'react-dom/client';import{BrowserRouter}from'react-router-dom';import{ConfigProvider,Button}from'antd';import{AgenticModeProvider,AgenticModeButton,useRegisterAgenticAction}from './src/components/agentic/AgenticModeProvider';import{RecruitmentAgenticProvider}from './src/components/agentic/RecruitmentAgenticContext';import Chat from './src/components/agentic/AgenticChat';import AppPageHeader from './src/components/layout/AppPageHeader';import 'antd/dist/reset.css';
const query=new URLSearchParams(location.search),permissions=${JSON.stringify(permissions)},clients=[{id:42,name:'Synthetic client with a long name for responsive checks',code:'SYN42'},{id:99,name:'Other synthetic client',code:'SYN99'}];function LegacyAction(){useRegisterAgenticAction({id:'legacy',title:'Set up imported hiring',run:()=>{window.__legacyMenuClicked=true}});return null}
function Probe(){const[messages,setMessages]=React.useState([]);return <div style={{height:'100dvh',display:'flex'}}><Chat messages={messages} question={{id:'probe',title:'Which predefined hiring option would you like to review before we continue with the saved process and its actual inline questions?',choices:[{value:'one',label:'First predefined choice'},{value:'two',label:'Second predefined choice'}]}} onAnswer={value=>{window.__chatAnswers=(window.__chatAnswers||0)+1;setMessages([{id:'answer',role:'user',text:String(value)}])}}/></div>}
function App(){const[clientId,setClientId]=React.useState(42);React.useEffect(()=>{window.__fixtureSwitchClient=()=>setClientId(99)},[]);return <ConfigProvider theme={{token:{colorPrimary:'#754bff',fontFamily:'Arial'}}}><AgenticModeProvider><LegacyAction/><div className="fixture-shell"><style>{'html,body,#root{margin:0;height:100%}.fixture-shell{height:100dvh;display:flex;flex-direction:column;overflow:hidden}.fixture-controls{display:flex;gap:10px;padding:12px;border-bottom:1px solid #ddd}.fixture-content{padding:12px;flex:1;min-height:0;min-width:0;overflow:auto}'}</style><div className="fixture-controls"><span>Synthetic UI verification</span><AgenticModeButton/><Button onClick={()=>setClientId(99)}>Switch client</Button></div><RecruitmentAgenticProvider clientId={clientId} clients={clients} permissions={permissions} user={{id:91001,permissions,roles:[],isActive:true}} scope="inline-fixture" onClientChange={setClientId} onNavigate={(route,start)=>{window.__fixtureRoutes=[...(window.__fixtureRoutes||[]),route];start?.()}}><AppPageHeader title="Offers & Pre-boarding" icon="♙" breadcrumbs={[{title:'Talent Acquisition'}]} workspace="recruitment"/><main className="fixture-content" data-testid="ordinary-workspace"><h2>Existing Frevo workspace</h2><p>The ordinary workspace stays unchanged while the assistant asks questions.</p><Button>Existing page action</Button></main></RecruitmentAgenticProvider></div></AgenticModeProvider></ConfigProvider>};createRoot(document.getElementById('root')).render(<BrowserRouter>{query.has('chatOnly')?<Probe/>:<App/>}</BrowserRouter>);`
const definition = clientId => ({ id: clientId === 99 ? 900 : 100, clientId, clientName: 'Synthetic client', pipelineCode: 'SYN', pipelineName: clientId === 99 ? 'Other client saved hiring process' : 'Saved synthetic hiring process', isActive: true, currentPublishedVersionId: clientId === 99 ? 9001 : 1001 })
const version = id => ({ id: id === 900 ? 9001 : 1001, pipelineDefinitionId: id, versionNumber: 1, status: 'Published', scopeType: 'Hybrid', stages: ['Work order intake', 'Hiring request and JD', 'Resume screening', 'Interview', 'Offer and joining'].map((stageName, index) => ({ id: 201 + index, stageCode: `STAGE_${index}`, stageName, displayOrder: index + 1, cardScope: index < 2 ? 'Position' : 'Application', actions: [] })), transitions: [] })
const candidate = id => ({ sourceType: 'Offer', sourceId: id, rowKey: `offer:${id}`, offerId: id, applicationId: id * 10, candidateId: id * 100, candidateCode: `SYN-${id}`, candidateName: `Synthetic candidate ${id} with a deliberately long name`, clientId: 42, positionTitle: 'Technical Assistant', jobLocation: 'Site A', proposedJoiningDate: '2026-12-01', offeredCtc: 240000, currency: 'INR', offerStatus: 'Released', acceptanceRecorded: false, importStatus: 'Pending acceptance', issue: '' })
const task = (id, resourceType, clientId) => ({ id, instanceId: id + 1000, resourceType, resourceId: String(id + 100), stageName: `Synthetic assigned stage ${id}`, createdAt: '2026-11-30', payloadJson: JSON.stringify(clientId ? { clientId } : {}) })
const tasks = [task(401, 'RecruitmentJobDescription', 42), task(402, 'RecruitmentStageTransition', 99), task(403, 'RecruitmentStageTransition'), task(404, 'LeaveRequest', 42)]
const uatOffer = status => ({ id: 701, applicationId: 801, candidateName: 'Synthetic Offer Candidate', clientId: 42, positionTitle: 'Software Support Engineer', offerNumber: 'OFF-SYN-000701', status, offeredCtc: 420000, currency: 'INR', proposedJoiningDate: '2026-12-15', expiryDate: '2026-12-10', offerTemplateId: 6, offerTemplateName: 'Synthetic Main offer', offerLetterAttachmentPublicId: 'synthetic-offer-pdf' })
const syntheticOfferPdf = (() => {
  const text = 'BT /F1 18 Tf 72 720 Td (Synthetic Offer - Test only) Tj 0 -30 Td (Joining: 15 December 2026) Tj 0 -30 Td (Expiry: 10 December 2026) Tj ET'
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${text.length} >>\nstream\n${text}\nendstream`]
  let document = '%PDF-1.4\n'; const offsets = [0]
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(document)); document += `${index + 1} 0 obj\n${object}\nendobj\n` })
  const xref = Buffer.byteLength(document); document += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n `).join('\n')}\ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(document)
})()
const seed = () => ({ orders: [], writes: [], failed: false, pipelineCreated: false, showTasks: false, showJoining: false, candidates: Array.from({ length: 28 }, (_, i) => candidate(i + 1)) })
let state = seed(), origin = '', browser
const pendingReads = []
const plugin = { name: 'isolated-inline-agentic-ui', enforce: 'pre', resolveId(id) { if (id === '/.codex-agentic-fixture.tsx') return entry }, load(id) { const clean = id.split('?')[0].replaceAll('\\', '/'); if (clean === entry.replaceAll('\\', '/')) return fixtureSource; if (clean.endsWith('/src/services/apiBaseUrl.ts')) return 'export function resolveRuntimeApiBase(){return window.location.origin}'; if (clean.endsWith('/src/components/AuthGate.tsx')) return `export function useAuthSession(){return {user:{id:91001,isActive:true,roles:['Admin'],permissions:${JSON.stringify(permissions)}}}};export default function AuthGate({children}){return children}` }, configureServer(server) { server.middlewares.use(async (req, res, next) => {
  const url = new URL(req.url, origin || 'http://127.0.0.1'), route = url.pathname, reply = (data, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)) }
  try {
    if (route === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(await server.transformIndexHtml(req.url, '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/.codex-agentic-fixture.tsx"></script></body></html>')) }
    if (!route.startsWith('/api/')) return next()
    const scenario = new URL(req.headers.referer || origin).searchParams
    if (req.method === 'GET') {
      if (scenario.has('offerData')) {
        if (route === '/api/recruitment/offers') return reply([uatOffer(state.offerReleased ? 'Pending Candidate' : 'Draft')])
        if (route === '/api/attachments') return reply([])
        if (route === '/api/recruitment/applications') return reply([{ id: 801, clientId: 42, candidateId: 901, candidateName: 'Synthetic Offer Candidate', candidateCode: 'SYN-901', applicationType: 'Application', positionId: 601, positionTitle: 'Software Support Engineer', currentStage: 'Selected', currentStatus: 'Selected' }])
        if (route === '/api/attachments/synthetic-offer-pdf/content') { res.writeHead(200, { 'content-type': 'application/pdf' }); return res.end(syntheticOfferPdf) }
        if (route === '/api/recruitment/offers/701/release-intent') return reply({ requiresApproval: false, candidateEmail: 'synthetic@example.test', fileName: 'synthetic-offer.pdf', fileSizeBytes: syntheticOfferPdf.length })
        if (route === '/api/recruitment/document-roster/document-request-fields') return reply({ items: [{ fieldConfigurationId: 7, label: 'Resume / CV', isRequired: true }] })
      }
      if (route === '/api/recruitment-orchestration/pipelines') { const clientId = Number(url.searchParams.get('clientId')) || 42; if (scenario.has('delay') && clientId === 42) await new Promise(resolve => pendingReads.push(resolve)); if (scenario.has('retry') && !state.failed) { state.failed = true; return reply({ error: 'Synthetic read unavailable' }, 503) }; return reply(scenario.has('missing') && clientId === 42 && !state.pipelineCreated ? [] : [definition(clientId)]) }
      if (/\/pipelines\/(100|900)\/versions$/.test(route)) return reply([version(Number(route.split('/').at(-2)))])
      if (/\/pipeline-versions\/(1001|9001)$/.test(route)) return reply(version(route.endsWith('9001') ? 900 : 100))
      if (route === '/api/recruitment-orchestration/lookups') return reply({ forms: [], workflows: [], templates: [], attachmentConfigurations: [], processDocuments: [], slaRules: [], skills: [], scoringProfiles: [], offerConfigurations: [] })
      if (route === '/api/recruitment/work-orders') return reply(state.orders)
      if (/\/work-orders\/\d+$/.test(route)) return reply(state.orders.find(row => row.id === Number(route.split('/').at(-1))) || null)
      if (route === '/api/recruitment/joining-candidates') return reply(state.showJoining ? state.candidates : [])
      if (route === '/api/workflows/tasks/pending') return reply(state.showTasks ? tasks : [])
      if (route === '/api/workflows/tasks/401/recruitment-job-description') return reply({ clientId: 42, title: 'Synthetic JD evidence', responsibilities: ['Review saved snapshot'] })
      if (route === '/api/clients') return reply([{ id: 42, name: 'Synthetic client' }, { id: 99, name: 'Other synthetic client' }])
      if (['/api/recruitment/requisitions', '/api/recruitment/open-positions', '/api/recruitment/applications', '/api/recruitment/interviews', '/api/recruitment/offers', '/api/recruitment-orchestration/job-postings', '/api/recruitment/hiring-cases', '/api/work-locations'].includes(route)) return reply([])
      return reply({ error: `Unmocked GET: ${route}` }, 404)
    }
    let raw = ''; for await (const chunk of req) raw += chunk; const body = JSON.parse(raw || '{}')
    if (route === '/api/recruitment/document-roster/setup/options') return reply({ clientName: 'Synthetic client', pipelines: [{ id: 900, clientId: 99, versionId: 9001, name: 'Other client saved hiring process', clientName: 'Other synthetic client' }], workOrders: [], groups: [], canCreateHiring: true, canConfigurePipelines: true, warnings: [] })
    state.writes.push({ route, body })
    if (route === '/api/recruitment/offers/701/status') { state.offerReleased = true; return reply(uatOffer('Pending Candidate')) }
    if (route === '/api/recruitment/document-roster/setup/pipeline') { state.pipelineCreated = true; return reply({ pipelineId: 100, versionId: 1001, name: body.name, warnings: [] }) }
    if (route === '/api/recruitment/work-orders') { const saved = { ...body, id: 501, clientName: 'Synthetic client', lineCount: body.lines.length, openCaseCount: 0 }; state.orders = [saved]; return reply(saved) }
    if (route === '/api/recruitment/offers/accept-selected') return reply({ accepted: body.offerIds.length, alreadyAccepted: 0, review: 0, items: state.candidates.filter(row => body.offerIds.includes(row.offerId)).map(row => ({ ...row, status: 'Accepted', message: 'Saved acceptance' })) })
    if (route === '/api/workflows/tasks/401/Approved') { res.writeHead(204); return res.end() }
    return reply({ error: `Unmocked write: ${route}` }, 405)
  } catch (error) { return reply({ error: error.message }, 500) }
}) } }
// A clearly synthetic shared-renderer probe supplements the actual workflow tests;
// it exercises file/date/multi/review guidance without inventing business API success.
const guidanceProbePlugin = { name: 'isolated-shared-question-guidance-probe', enforce: 'pre', transform(code, id) {
  if (!id.split('?')[0].replaceAll('\\', '/').endsWith('/src/components/agentic/workflows/index.ts')) return null
  return code.replace('export async function runRecruitmentInlineWorkflow(', 'async function runNativeRecruitmentInlineWorkflow(') + `
export async function runRecruitmentInlineWorkflow(task,ctx){if(!new URLSearchParams(location.search).has('guidanceProbe'))return runNativeRecruitmentInlineWorkflow(task,ctx);const questions=[
{kind:'file',title:'Choose the supporting document to upload.',accept:'.pdf',required:false},
{kind:'date',title:'What is the proposed joining date?',required:true},
{kind:'multi',title:'Which existing records should we review?',choices:[{value:1,label:'Synthetic record one'},{value:2,label:'Synthetic record two'}]},
{kind:'review',title:'Review this synthetic request before saving.',rows:[{label:'Synthetic record',value:'No business mutation will run'}]}];for(const q of questions)await ctx.ask(q);return{message:'Synthetic shared question probe completed; no business mutation.',pending:true}}`
} }
const server = await createServer({ root, cacheDir: path.join(output, '.vite-cache'), configFile: false, plugins: [plugin, guidanceProbePlugin], server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/*'] } }, esbuild: { jsx: 'automatic' } }); await server.listen(); origin = `http://127.0.0.1:${server.httpServer.address().port}`
const checks = [], errors = [], current = page => page.getByTestId('agentic-chat-current-question')
const waitQuestion = async (page, name) => { await current(page).waitFor(); if (name) await current(page).getByRole('heading', { name }).waitFor(); await page.locator('.agentic-chat-show-now').waitFor({ state: 'hidden' }); assert.equal(await current(page).count(), 1); assert.equal(await page.locator('.recruitment-agentic-tasks').count(), 0) }
const submit = async page => { const simple = page.getByRole('button', { name: 'Send answer', exact: true }); await (await simple.count() ? simple : page.locator('.agentic-chat-composer button[type="submit"]')).click() }
const answer = async (page, label) => { await waitQuestion(page); const chip = current(page).getByRole('button', { name: new RegExp('^' + label.replace(/[.*+?^$()|[\]\\]/g, '\\$&')) }); if (await chip.count()) await chip.click(); else { const title = await current(page).getByRole('heading').innerText(), input = page.getByRole('combobox', { name: title, exact: true }); await page.locator('.ant-select').filter({ has: input }).locator('.ant-select-selector').click(); await input.fill(label); await page.locator('.ant-select-dropdown').getByText(label, { exact: true }).last().click() }; await submit(page) }
const type = async (page, value) => { await waitQuestion(page); await page.locator('.agentic-chat-composer textarea').fill(value); await submit(page) }
const skip = async page => { await waitQuestion(page); await page.getByRole('button', { name: 'Skip', exact: true }).click() }
const open = async page => { await page.getByRole('button', { name: 'Agentic mode', exact: true }).click(); await current(page).waitFor(); assert.equal(await page.getByRole('menuitem', { name: 'Set up imported hiring', exact: true }).count(), 0) }
const unchanged = async (page, url) => { assert.equal(page.url(), url); assert.equal(await page.evaluate(() => window.__fixtureRoutes?.length || 0), 0); assert.equal(await page.locator('.ant-drawer-content-wrapper:visible').count(), 1); assert.equal(await page.locator('.ant-modal-wrap:visible').count(), 0); assert.equal(await page.getByTestId('ordinary-workspace').getByRole('button', { name: 'Existing page action' }).count(), 1) }
const settle = async page => { await waitQuestion(page); await page.waitForFunction(() => { const box = document.querySelector('.recruitment-agentic-drawer')?.closest('.ant-drawer-content-wrapper')?.getBoundingClientRect(); return box && box.left >= -1 && box.right <= innerWidth + 1 }); await page.waitForFunction(() => [...document.querySelectorAll('.agentic-chat-message')].every(item => getComputedStyle(item).opacity === '1')) }
const fresh = async (page, url) => {
  await page.evaluate(() => { sessionStorage.clear(); localStorage.clear() }).catch(() => {}); await page.goto(url)
  const ready = url.includes('chatOnly=1') ? current(page) : page.getByRole('button', { name: 'Agentic mode', exact: true })
  try { await ready.waitFor({ state: 'visible', timeout: 5000 }) }
  catch (problem) {
    if (errors.length) throw problem
    // The first virtual-entry crawl can invalidate a Vite optimized-dependency URL.
    // Retry only this read-only fixture boot, before any question or mutation exists.
    await page.reload(); await ready.waitFor({ state: 'visible' })
  }
}
const offerCheck = async page => {
  state = seed(); await fresh(page, `${origin}/?offerData=1`); await open(page)
  await waitQuestion(page, /review the offer letter/); await answer(page, 'Continue · Release offer')
  await answer(page, 'Synthetic Offer Candidate · OFF-SYN-000701 · Software Support Engineer · Draft')
  await waitQuestion(page, /Review the actual offer PDF/)
  const preview = page.getByRole('button', { name: 'Download PDF', exact: true }); await preview.waitFor(); await preview.waitFor({ state: 'visible' })
  await page.waitForFunction(() => !document.querySelector('.agentic-pdf-preview button')?.disabled)
  await page.locator('.agentic-pdf-preview canvas:not([hidden])').waitFor({ state: 'visible' })
  const downloaded = page.waitForEvent('download'); await preview.click(); const file = await downloaded; await file.saveAs(path.join(output, 'synthetic-reviewed-offer.pdf')); assert.equal((await fs.readFile(await file.path())).subarray(0, 5).toString(), '%PDF-')
  await page.screenshot({ path: path.join(output, '1366-inline-offer-pdf.png') })
  await answer(page, 'PDF reviewed · check approval and delivery'); await waitQuestion(page, /Which documents/); await submit(page)
  await answer(page, 'Release without email · manual delivery'); await waitQuestion(page, /Release this offer for manual delivery/); await answer(page, 'Release without email')
  await page.getByText(/Manual delivery selected; no email was requested/).first().waitFor()
  assert.deepEqual(state.writes.map(row => row.route), ['/api/recruitment/offers/701/status']); assert.equal(state.writes[0].body.deliveryMode, 'Manual'); assert.equal(state.writes[0].body.compose, null)
  await unchanged(page, `${origin}/?offerData=1`)
  checks.push('draft offer wins over publication; real secured PDF opens/downloads in chat and manual release sends no email request')

  state = seed(); await fresh(page, `${origin}/?offerData=1`); await open(page); await answer(page, 'Find candidate / offer / request'); await type(page, 'OFF-SYN-000701 edit करो')
  await answer(page, 'Synthetic Offer Candidate · OFF-SYN-000701 · Draft'); await answer(page, 'Synthetic Offer Candidate · OFF-SYN-000701 · Software Support Engineer · Draft')
  await waitQuestion(page, /Enter CTC, joining and expiry together/); await type(page, 'CTC 4.2 lakh, joining 15 Dec 2026, expiry 10 Dec 2026, INR'); await waitQuestion(page, /Any offer remarks/); await skip(page); await answer(page, 'Generate after saving')
  await waitQuestion(page, /Review the offer draft/); await current(page).getByText('420000', { exact: true }).waitFor(); await current(page).getByText('2026-12-10', { exact: true }).waitFor()
  await page.locator('[aria-label="Current hiring context"]').getByText(/Synthetic Offer Candidate/).waitFor(); assert.equal(state.writes.length, 0)
  await page.setViewportSize({ width: 390, height: 844 }); await settle(page); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); await page.screenshot({ path: path.join(output, '390-inline-offer-combined-review.png') })
  checks.push('direct offer-reference command keeps the same record/context; combined CTC/date input reviews 420000 and 10 Dec without saving')
  const pause = page.getByRole('button', { name: 'Pause', exact: true }); await (await pause.count() ? pause : page.locator('.agentic-chat-cancel')).click()
  await page.getByRole('button', { name: 'Resume draft', exact: true }).waitFor(); await page.getByRole('button', { name: 'Change task', exact: true }).click()
  await page.locator('.agentic-paused-tasks summary').click(); await page.locator('.agentic-paused-tasks').getByRole('button', { name: /^Resume · Prepare offer/ }).click()
  await waitQuestion(page, /Review the offer draft/); await current(page).getByText('420000', { exact: true }).waitFor(); await current(page).getByText('2026-12-10', { exact: true }).waitFor()
  await page.waitForFunction(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'Change candidate')?.disabled === true)
  assert.equal(state.writes.length, 0); await page.screenshot({ path: path.join(output, '390-resumed-offer-review.png') })
  checks.push('Pause then Change task preserves the original offer draft; resuming restores 420000 and 10 Dec in the same chat without mutation')
}

const approvalCheck = async page => {
  state = seed(); state.showTasks = true; await fresh(page, origin); await open(page); await answer(page, 'I already have hiring data'); await answer(page, 'Work order, hiring request or JD'); await answer(page, 'Workflow approvals · My Tasks'); await answer(page, 'Keep selected-client approvals only'); await waitQuestion(page, /Which assigned approval/)
  assert.equal(await current(page).getByRole('button', { name: /Synthetic assigned stage/ }).count(), 1)
  await answer(page, 'Synthetic assigned stage 401 · RecruitmentJobDescription #501 · Client 42'); await answer(page, 'I reviewed this approval evidence'); await answer(page, 'Approve'); await skip(page); await waitQuestion(page, /Confirm the assigned workflow/); assert.equal(state.writes.length, 0)
  await answer(page, 'Approve this task'); await page.getByText('Assigned task 401 approved. Other workflow stages may still be pending.', { exact: true }).waitFor(); await waitQuestion(page, /Which existing part of the hiring should we review/)
  assert.equal(state.writes.length, 1); await unchanged(page, origin + '/')
  // More than four current actions use the same searchable dropdown as the
  // normal question renderer. Assert the real options in either presentation.
  const dropdown = page.getByRole('combobox', { name: await current(page).getByRole('heading').innerText(), exact: true })
  let options = current(page)
  if (await dropdown.count()) { await page.locator('.ant-select').filter({ has: dropdown }).locator('.ant-select-selector').click(); options = page.locator('.ant-select-dropdown').filter({ visible: true }); await options.getByText('Review pending · Workflow approvals · My Tasks', { exact: true }).waitFor() }
  assert.equal(await options.getByText(/^Continue ·/).count(), 0, 'pending assigned approval offers no next-stage shortcut')
  assert.equal(await options.getByText('Review pending · Workflow approvals · My Tasks', { exact: true }).count(), 1, 'pending receipt resumes its actual task')
  assert.equal(await options.getByText('I already have hiring data', { exact: true }).count(), 1)
  assert.equal(await options.getByText('I need a bulk operation', { exact: true }).count(), 1)
  if (await dropdown.count()) await dropdown.press('Escape')
  checks.push('assigned approval client scope, JD snapshot, explicit204decision all inline; pending receipt has no Continue-next while existing and bulk choices remain')
}
const beginCustom = async (page, width) => {
  state = seed(); await fresh(page, `${origin}/?missing=1`); await open(page); await answer(page, 'Create my own process'); await answer(page, 'Create a custom process'); await type(page, `Custom chat process ${width}`); await type(page, `CUSTOM_${width}`); await skip(page); await answer(page, 'Yes'); await answer(page, 'Application'); await answer(page, 'Each stage from its entry date'); await waitQuestion(page, /overall hiring SLA/)
}
const numericGuard = async (page, invalidValues) => {
  await waitQuestion(page)
  const input = page.locator('.agentic-chat-composer input[type="number"]'), send = page.locator('.agentic-chat-composer button[type="submit"]')
  assert.equal(await input.count(), 1, 'numeric questions use a native number input')
  const title = await current(page).getByRole('heading').innerText()
  await input.fill(''); await input.pressSequentially('abc')
  assert.equal(await input.inputValue(), '', 'alphabets cannot remain in numeric input'); assert.equal(await send.isEnabled(), false, 'alphabets/empty input cannot be submitted')
  for (const value of invalidValues) { await input.fill(value); assert.equal(await send.isEnabled(), false, `${value} cannot be sent`); await input.press('Tab'); assert.equal(await input.inputValue(), value, 'invalid numeric answers are not silently clamped on blur'); assert.equal(await send.isEnabled(), false, 'blur cannot make an invalid answer submittable'); assert.equal(await current(page).getByRole('heading').innerText(), title); assert.equal(state.writes.length, 0, 'invalid answers cause no mutation') }
  await input.fill(''); assert.equal(await send.isEnabled(), false, 'required number stays blocked when empty')
}
const numericCheck = async page => {
  await beginCustom(page, 1366); await numericGuard(page, ['-1', '10001']); await settle(page); await page.screenshot({ path: path.join(output, '1366-inline-invalid-sla-input.png') }); await page.locator('.agentic-chat-composer input[type="number"]').fill('-1'); await page.locator('.agentic-chat-composer input[type="number"]').press('Tab'); assert.equal(await page.locator('.agentic-chat-composer button[type="submit"]').isEnabled(), false); await page.screenshot({ path: path.join(output, '1366-inline-negative-number.png') })
  const sla = page.locator('.agentic-chat-composer input[type="number"]'); await sla.fill(''); await sla.pressSequentially('1.5'); assert.equal(await sla.inputValue(), '1.5', 'typing a valid decimal keeps the decimal point'); assert.equal(await page.locator('.agentic-chat-composer button[type="submit"]').isEnabled(), true); await sla.press('Tab'); assert.equal(await sla.inputValue(), '1.5', 'valid decimal remains unchanged on blur')
  await page.getByRole('group', { name: 'Suggested answers' }).getByRole('button', { name: '30', exact: true }).click(); await submit(page)
  await waitQuestion(page, /How many stages/); await numericGuard(page, ['-1', '1', '1.5', '2.5', '101']); await settle(page); await page.screenshot({ path: path.join(output, '1366-inline-invalid-stage-count.png') }); assert.deepEqual(await page.getByRole('group', { name: 'Suggested answers' }).getByRole('button').evaluateAll(buttons => buttons.map(button => button.title)), ['2', '3', '5', '10']); await page.getByRole('group', { name: 'Suggested answers' }).locator('button[title="2"]').click(); assert.equal(await page.locator('.agentic-chat-composer input[type="number"]').inputValue(), '2'); await submit(page)
  await waitQuestion(page, /Which name should this hiring stage use/)
  const stagePicker = page.getByRole('combobox', { name: 'Which name should this hiring stage use?', exact: true }); await page.locator('.ant-select').filter({ has: stagePicker }).locator('.ant-select-selector').click(); await page.locator('.ant-select-dropdown').getByText('Other / use my own name', { exact: true }).scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(output, '1366-inline-stage-name-options.png') }); await stagePicker.press('Escape')
  await answer(page, 'Application Screening'); await waitQuestion(page, /keep the suggested stage reference/); await answer(page, 'Use APPLICATION_SCREENING'); await waitQuestion(page, /what kind of step/)
  assert.equal(await page.locator('.agentic-chat-composer .ant-select-selection-item').getAttribute('title'), 'Screening', 'predefined stage pre-fills its actual native purpose')
  await unchanged(page, `${origin}/?missing=1`); assert.equal(state.writes.length, 0)
  checks.push('native numeric questions reject letters/empty/negative/fractional-count/out-of-range values and disable Send even after blur; decimal SLA1.5 and valid count2 work without invalid mutation')
  checks.push('predefined stage name uses its suggested reference and native purpose without requiring manual typing')
  await beginCustom(page, 1366); await page.locator('.agentic-chat-composer input[type="number"]').fill('30'); await submit(page); await waitQuestion(page, /How many stages/); await page.locator('.agentic-chat-composer input[type="number"]').fill('2'); await submit(page)
  await waitQuestion(page, /Which name should this hiring stage use/); await answer(page, 'Other / use my own name'); await waitQuestion(page, /What is this stage called/); await type(page, 'Custom verification stage'); await waitQuestion(page, /keep the suggested stage reference/)
  assert.equal(await current(page).getByRole('button', { name: /^Use CUSTOM_VERIFICATION_STAGE/ }).count(), 1)
  await unchanged(page, `${origin}/?missing=1`); assert.equal(state.writes.length, 0)
  checks.push('Other/custom stage name remains supported in the same chat and receives an editable suggested reference')
}
const guidance = page => page.locator('.agentic-question-guidance')
const requireGuidance = async page => { await waitQuestion(page); await guidance(page).waitFor(); assert.ok((await guidance(page).innerText()).trim().length > 20, 'the question has useful guidance'); assert.equal((await guidance(page).innerText()).includes('Other synthetic client'), false, 'guidance stays inside the selected client') }
const guidedPrefill = async page => {
  await requireGuidance(page); const title = await current(page).getByRole('heading').innerText()
  await guidance(page).locator('.agentic-guidance-suggestion').first().click(); assert.equal(await current(page).getByRole('heading').innerText(), title, 'suggestion never submits or advances'); assert.ok((await page.locator('.agentic-chat-composer textarea').inputValue()).length); assert.equal(state.writes.length, 0)
}
const guidanceCheck = async page => {
  for (const viewport of [{ width: 1366, height: 768 }, { width: 768, height: 1024 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport); state = seed(); await fresh(page, `${origin}/?missing=1`); await open(page); await answer(page, 'Create my own process'); await answer(page, 'Create a custom process'); await waitQuestion(page, /hiring process name/)
    await guidedPrefill(page); await type(page, `Guided synthetic process ${viewport.width}`); await waitQuestion(page, /code identifies/); await guidedPrefill(page); await type(page, `GUIDED_${viewport.width}`); await waitQuestion(page, /describe this process/)
    await guidedPrefill(page); await page.locator('.agentic-chat-composer textarea').fill(`Synthetic process notes edited manually ${viewport.width}`); assert.equal(await current(page).getByRole('heading').innerText(), 'How would you describe this process?'); assert.equal(state.writes.length, 0); await unchanged(page, `${origin}/?missing=1`); await settle(page)
    const box = await page.locator('.agentic-chat-composer').boundingBox(); assert.ok(box && box.y >= 0 && box.y + box.height <= viewport.height); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); await page.screenshot({ path: path.join(output, `${viewport.width}-inline-description-guidance.png`) })
    await submit(page); await waitQuestion(page, /Is this process active/); assert.equal(state.writes.length, 0)
    checks.push(`${viewport.width}: actual pipeline name/code/description show same-client guidance and examples; suggestions only prefill, remain editable and require Send, with responsive composer/no routing`)
  }
  state = seed(); await page.setViewportSize({ width: 1366, height: 768 }); await fresh(page, `${origin}/?missing=1&guidanceProbe=1`); await open(page); await answer(page, 'Create my own process')
  await waitQuestion(page, /Choose the supporting document/); await requireGuidance(page); assert.equal(await page.locator('.agentic-chat-composer input[type="file"]').count(), 1); assert.equal(await guidance(page).locator('.agentic-guidance-suggestion').count(), 0, 'files are never invented as suggested answers'); await skip(page)
  await waitQuestion(page, /proposed joining date/); await requireGuidance(page); await page.locator('.agentic-chat-composer input[type="date"]').fill('2026-12-01'); await submit(page)
  await waitQuestion(page, /Which existing records/); await requireGuidance(page); await answer(page, 'Synthetic record one'); await waitQuestion(page, /Review this synthetic request/); await requireGuidance(page); await unchanged(page, `${origin}/?missing=1&guidanceProbe=1`); await settle(page); await page.screenshot({ path: path.join(output, '1366-shared-file-date-multi-review-guidance.png') }); await answer(page, 'Confirm and continue'); await page.getByText('Synthetic shared question probe completed; no business mutation.', { exact: true }).waitFor(); assert.equal(state.writes.length, 0)
  checks.push('shared real question renderer has file/date/multi/review guidance with no fabricated file, selection or business mutation')
}
const resumeCurrent = async page => {
  const paused = page.getByRole('button', { name: 'Resume draft', exact: true })
  if (await paused.count()) await paused.click()
}
const resumeCheck = async page => {
  for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport); state = seed(); const url = `${origin}/?missing=1`; await fresh(page, url); await open(page); await answer(page, 'Create my own process'); await answer(page, 'Create a custom process'); await type(page, `Resume process ${viewport.width}`); await type(page, `RESUME_${viewport.width}`); await waitQuestion(page, /describe this process/)
    const draft = `Unsent description for resume ${viewport.width}`; await page.locator('.agentic-chat-composer textarea').fill(draft)
    await page.waitForFunction(value => Object.values(localStorage).some(raw => raw.includes(value)), draft)
    await page.reload(); await open(page); await resumeCurrent(page); await waitQuestion(page, /describe this process/); assert.equal(await page.locator('.agentic-chat-composer textarea').inputValue(), draft); assert.equal(state.writes.length, 0)
    await page.getByRole('button', { name: /New chat$/ }).click(); await waitQuestion(page, /complete hiring process/); assert.equal(await page.locator('.agentic-chat-message.is-user').filter({ hasText: `Resume process ${viewport.width}` }).count(), 0, 'new chat has a fresh transcript')
    await page.getByRole('button', { name: /History$/ }).click(); const history = page.getByRole('navigation', { name: 'Conversation history' }); await history.getByRole('button').filter({ hasText: 'Hiring process' }).click(); await resumeCurrent(page); await waitQuestion(page, /describe this process/); assert.equal(await page.locator('.agentic-chat-composer textarea').inputValue(), draft)
    await unchanged(page, url); await settle(page); await page.screenshot({ path: path.join(output, `${viewport.width}-inline-resumed-conversation.png`) })
    assert.equal(state.writes.length, 0); checks.push(`${viewport.width}: unfinished pipeline resumes pending description and unsent edit after reload; New chat is fresh, History restores the original task/answers without writes`)
  }
  const storageState = await page.context().storageState(), relogin = await browser.newContext({ storageState, viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' })
  const nextPage = await relogin.newPage(); nextPage.on('pageerror', error => errors.push(error.message)); await nextPage.goto(`${origin}/?missing=1`); await open(nextPage); await resumeCurrent(nextPage); await waitQuestion(nextPage, /describe this process/); assert.equal(await nextPage.locator('.agentic-chat-composer textarea').inputValue(), 'Unsent description for resume 390'); assert.equal(state.writes.length, 0); await relogin.close()
  checks.push('same owner remount in a fresh browser context retains local draft/history without copying sessionStorage or mutating authentication')
  state = seed(); await fresh(page, origin); await open(page); await answer(page, 'Continue · Work order'); await answer(page, 'Create a new work order'); await type(page, 'RESUME-WO-1'); await waitQuestion(page, /When was/); await page.locator('.agentic-chat-composer input[type="datetime-local"]').fill('2026-11-30T12:00'); await submit(page); await type(page, 'Synthetic client'); await type(page, 'Checkpointed work order'); await skip(page); await answer(page, 'Active'); await answer(page, 'No'); await answer(page, 'Confirm and continue'); await waitQuestion(page, /attach the original work order/); assert.equal(state.writes.length, 1)
  await page.reload(); await open(page); await resumeCurrent(page); await waitQuestion(page, /attach the original work order/); assert.equal(state.writes.length, 1, 'recovery never repeats a confirmed native save'); await answer(page, 'No'); await waitQuestion(page, /prepare the hiring request/); assert.equal(state.writes.length, 1); checks.push('reload after actual confirmed Work Order save resumes optional source attachment without reissuing the save')
  state = seed(); await fresh(page, `${origin}/?missing=1&guidanceProbe=1`); await open(page); await answer(page, 'Create my own process'); await waitQuestion(page, /Choose the supporting document/); await page.locator('.agentic-chat-composer input[type="file"]').setInputFiles({ name: 'unsupported.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic unsupported extension') }); await page.getByText(/Choose a supported file:.*\.pdf/).waitFor(); assert.equal(await page.locator('.agentic-chat-composer button[type="submit"]').isEnabled(), false); assert.equal(state.writes.length, 0); checks.push('unsupported .txt file shows immediate inline extension error and disables Send before any upload')
}
try {
  browser = await chromium.launch({ headless: true })
  if (process.env.HRMS_AGENTIC_SCENARIO === 'offers') {
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 }, reducedMotion: 'reduce' }); page.on('pageerror', error => errors.push(error.message)); await offerCheck(page); assert.deepEqual(errors, []); await fs.writeFile(path.join(output, 'offer-results.json'), JSON.stringify({ syntheticOnly: true, allInline: true, checks, errors }, null, 2)); process.stdout.write(JSON.stringify({ checks, errors }, null, 2)); await page.close()
  } else if (process.env.HRMS_AGENTIC_SCENARIO === 'resume') {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' }); page.on('pageerror', error => errors.push(error.message)); await resumeCheck(page); assert.deepEqual(errors, []); await fs.writeFile(path.join(output, 'resume-results.json'), JSON.stringify({ syntheticOnly: true, allInline: true, checks, errors }, null, 2)); process.stdout.write(JSON.stringify({ checks, errors }, null, 2)); await page.close()
  } else if (process.env.HRMS_AGENTIC_SCENARIO === 'guidance') {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' }); page.on('pageerror', error => errors.push(error.message)); await guidanceCheck(page); assert.deepEqual(errors, []); await fs.writeFile(path.join(output, 'guidance-results.json'), JSON.stringify({ syntheticOnly: true, allInline: true, sharedRendererProbe: true, checks, errors }, null, 2)); process.stdout.write(JSON.stringify({ checks, errors }, null, 2)); await page.close()
  } else if (process.env.HRMS_AGENTIC_SCENARIO === 'numeric') {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' }); page.on('pageerror', error => errors.push(error.message)); await numericCheck(page); await settle(page); await page.screenshot({ path: path.join(output, '1366-inline-numeric-and-stage-options.png') }); assert.deepEqual(errors, []); await fs.writeFile(path.join(output, 'numeric-results.json'), JSON.stringify({ syntheticOnly: true, allInline: true, checks, errors }, null, 2)); process.stdout.write(JSON.stringify({ checks, errors }, null, 2)); await page.close()
  } else if (process.env.HRMS_AGENTIC_SCENARIO === 'approvals') {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } }); page.on('pageerror', error => errors.push(error.message)); await approvalCheck(page); await settle(page); await page.screenshot({ path: path.join(output, '1366-inline-approval-receipt.png') }); assert.deepEqual(errors, []); await fs.writeFile(path.join(output, 'approval-results.json'), JSON.stringify({ syntheticOnly: true, allInline: true, checks, errors }, null, 2)); process.stdout.write(JSON.stringify({ checks, errors }, null, 2)); await page.close()
  } else {
  for (const viewport of [{ width: 1366, height: 768 }, { width: 768, height: 1024 }, { width: 390, height: 844 }]) {
    state = seed(); const page = await browser.newPage({ viewport }); page.on('pageerror', error => errors.push(error.message)); await fresh(page, origin); await open(page); await waitQuestion(page, /work order or hiring instruction/)
    await current(page).locator('.agentic-chat-description').filter({ hasText: /Your saved process: Saved synthetic hiring process/ }).waitFor(); assert.equal(state.writes.length, 0)
    await answer(page, 'Continue · Work order'); await answer(page, 'Create a new work order'); await type(page, `CHAT-WO-${viewport.width}`)
    await waitQuestion(page, /When was/); await page.locator('.agentic-chat-composer input[type="datetime-local"]').fill('2026-11-30T12:00'); await submit(page)
    await type(page, 'Synthetic client desk'); await type(page, 'Synthetic technician hiring'); await skip(page); await answer(page, 'Active'); await answer(page, 'No')
    await waitQuestion(page, /Review this work order before saving/); assert.equal(state.writes.length, 0); await unchanged(page, origin + '/'); await settle(page); await page.screenshot({ path: path.join(output, `${viewport.width}-inline-work-order-review.png`) })
    await answer(page, 'Confirm and continue'); await waitQuestion(page, /attach the original work order/); await answer(page, 'No'); await waitQuestion(page, /prepare the hiring request/); assert.deepEqual(state.writes.map(item => item.route), ['/api/recruitment/work-orders']); assert.equal(state.writes[0].body.workOrderNumber, `CHAT-WO-${viewport.width}`)
    await unchanged(page, origin + '/'); await settle(page); const box = await page.locator('.agentic-chat-composer').boundingBox(); assert.ok(box && box.y >= 0 && box.y + box.height <= viewport.height); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); await page.screenshot({ path: path.join(output, `${viewport.width}-inline-receipt.png`) })
    await page.reload(); await open(page); await waitQuestion(page, /prepare the hiring request/); assert.equal(state.writes.length, 1)
    checks.push(`${viewport.width}: actual pipeline read, inline work-order questions/review/save, same URL and Frevo chat, no native form, unchanged ordinary workspace, responsive composer, refresh no replay`); await page.close()
  }
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' }); page.on('pageerror', error => errors.push(error.message))
  for (const mode of ['standard', 'copy']) { state = seed(); await fresh(page, `${origin}/?missing=1`); await open(page); await answer(page, mode === 'standard' ? 'Use the standard hiring process' : 'Copy an existing process'); if (mode === 'copy') await answer(page, 'Other client saved hiring process · Other synthetic client'); await type(page, `${mode} guided process`); await waitQuestion(page, /Shall I save/); assert.equal(state.writes.length, 0); await unchanged(page, `${origin}/?missing=1`); await answer(page, 'Save this process'); await waitQuestion(page, /work order or hiring instruction/); assert.equal(state.writes.length, 1); assert.equal(state.writes[0].body.mode, mode === 'standard' ? 'Standard' : 'Copy'); checks.push(`missing process ${mode}: name, review and explicit existing-API save without routing`) }
  for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport); await beginCustom(page, viewport.width)
    await waitQuestion(page, /overall hiring SLA/); await page.locator('.agentic-chat-composer input').fill('30'); await submit(page); await waitQuestion(page, /How many stages/); await page.locator('.agentic-chat-composer input').fill('2'); await submit(page); await waitQuestion(page, /Which name should this hiring stage use/); await answer(page, 'Other / use my own name'); await waitQuestion(page, /What is this stage called/); await type(page, 'Synthetic first screening'); await waitQuestion(page, /keep the suggested stage reference/)
    await unchanged(page, `${origin}/?missing=1`); assert.equal(state.writes.length, 0); await settle(page); await page.screenshot({ path: path.join(output, `${viewport.width}-custom-pipeline-inline-stage.png`) }); const pause = page.getByRole('button', { name: 'Pause', exact: true }); await (await pause.count() ? pause : page.locator('.agentic-chat-cancel')).click(); await page.getByRole('button', { name: 'Resume draft', exact: true }).waitFor(); assert.equal(state.writes.length, 0); checks.push(`${viewport.width}: custom pipeline questions remain in the same chat; pause retains resumable draft without writes`)
  }
  await page.setViewportSize({ width: 1366, height: 768 }); await numericCheck(page); await guidanceCheck(page)
  state = seed(); state.showJoining = true; await fresh(page, origin); await open(page); await answer(page, 'I already have hiring data'); await answer(page, 'Documents and onboarding'); await answer(page, 'Confirm joining'); await answer(page, 'One person'); await answer(page, 'Synthetic candidate 28 with a deliberately long name · SYN-28 · Offer · Technical Assistant'); await waitQuestion(page, /Confirm that these people/); await unchanged(page, origin + '/'); assert.equal(state.writes.length, 0); await answer(page, 'Record selected acceptances'); await waitQuestion(page); assert.deepEqual(state.writes[0].body.offerIds, [28]); await unchanged(page, origin + '/'); checks.push('search actual record, explicit single acceptance and receipt all inside chat without person drawer')
  await approvalCheck(page)
  state = seed(); await fresh(page, `${origin}/?retry=1`); await open(page); await waitQuestion(page, /could not verify/); await answer(page, 'Retry the setup check'); await waitQuestion(page, /work order or hiring instruction/); assert.equal(state.writes.length, 0); checks.push('failed read retry retains answers and never invents empty configuration or duplicate writes')
  state = seed(); await fresh(page, `${origin}/?delay=1`); await page.getByRole('button', { name: 'Agentic mode', exact: true }).click(); const deadline = Date.now() + 10000; while (!pendingReads.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25)); assert.ok(pendingReads.length); await page.evaluate(() => window.__fixtureSwitchClient()); await waitQuestion(page, /work order or hiring instruction/); await current(page).locator('.agentic-chat-description').filter({ hasText: /Other client saved hiring process/ }).waitFor(); pendingReads.splice(0).forEach(resolve => resolve()); assert.equal(state.writes.length, 0); checks.push('client switch invalidates old pending setup read')
  await fresh(page, `${origin}/?chatOnly=1`); await current(page).waitFor(); if (await page.locator('.agentic-chat-caret').count()) assert.equal(await page.getByRole('button', { name: 'Send answer' }).isEnabled(), false); await answer(page, 'First predefined choice'); assert.equal(await page.evaluate(() => window.__chatAnswers), 1)
  const reduced = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' }); reduced.on('pageerror', error => errors.push(error.message)); await reduced.goto(`${origin}/?chatOnly=1`); await waitQuestion(reduced); assert.equal(await reduced.locator('.agentic-chat-caret').count(), 0); checks.push('shared chat gates bounded typing and respects reduced motion')
  await resumeCheck(page)
  assert.deepEqual(errors, []); await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({ syntheticOnly: true, allInline: true, realComponents: ['RecruitmentAgenticProvider', 'RecruitmentAgenticConversation', 'InlineRecruitmentWorkflow', 'AgenticChat'], checks, errors }, null, 2)); process.stdout.write(JSON.stringify({ output, checks, errors }, null, 2)); await reduced.close(); await page.close()
  }
} catch (error) { if (errors.length) process.stderr.write(JSON.stringify({ pageErrors: errors }) + '\n'); const page = browser?.contexts().at(-1)?.pages().at(-1); if (page) { await page.screenshot({ path: path.join(output, 'failure.png') }); await fs.writeFile(path.join(output, 'failure.html'), await page.content()) }; throw error }
finally { pendingReads.splice(0).forEach(resolve => resolve()); await browser?.close(); await server.close() }


