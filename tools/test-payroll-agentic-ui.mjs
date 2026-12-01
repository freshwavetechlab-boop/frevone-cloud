// Isolated synthetic HTTP. This runner never contacts the user's API/database or runs real payroll.
import fs from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, '../payroll-ui'), require = createRequire(path.join(root, 'package.json'))
const { createServer } = await import(pathToFileURL(require.resolve('vite')).href)
const runtime = JSON.parse(await fs.readFile(process.env.HRMS_PLAYWRIGHT_RUNTIME || 'C:/Users/APPC0024/Documents/Codex/2026-10-25/task/live-playwright-local/playwright-runtime-paths.json', 'utf8'))
if (runtime.browserPath) process.env.PLAYWRIGHT_BROWSERS_PATH = runtime.browserPath
const { chromium } = await import(pathToFileURL(runtime.module).href)
const output = path.resolve(here, '../outputs/payroll-agentic-ui'); await fs.mkdir(output, { recursive: true })
const permissions = ['settings.manage', 'client.settings.manage', 'employees.manage', 'employees.view', 'attendance.manage', 'payroll.run']
const user = { id: 92001, clientId: null, isActive: true, mustChangePassword: false, displayName: 'Synthetic administrator', permissions, roles: ['Admin'] }
const clients = [{ id: 42, code: 'SYN42', name: 'Synthetic payroll client with a long name', isActive: true, activeEmployeeCount: 3 }, { id: 99, code: 'SYN99', name: 'Other synthetic client', isActive: true }]
const component = (id, code) => ({ id, code, name: code === 'BASIC' ? 'Basic' : 'HRA', category: 'Earning', componentRole: 'Regular Earning', componentType: 'Custom Allowance', statutoryType: 'None', calculationType: 'Fixed Amount', value: '0', formula: '', baseComponent: '', payType: 'Fixed Pay', taxable: true, ctc: true, proRata: true, fbp: false, restrictFbp: false, epf: 'Never', esi: false, recurring: true, scheduled: false, investmentType: '', correctionOf: '', active: true, priority: '100' })
const seed = () => ({ writes: [], components: [component(1, 'BASIC'), component(2, 'HRA')], templates: [{ id: 10, clientId: '42', name: 'Synthetic Main', annualCtc: '', active: true, lines: [{ componentId: '1', calculationType: 'Formula', formula: '0', value: '' }, { componentId: '2', calculationType: 'Formula', formula: 'BASIC * 10%', value: '' }] }], groups: [{ id: 8, clientId: 42, name: 'Synthetic policy', workLocationId: 0, workLocationName: 'All locations', department: '', designation: '', employeeIds: [1, 2, 3], employeeCount: 3, isActive: true, workWeek: 'Monday - Saturday (Sunday off)', attendanceMode: 'Monthly', attendanceCycleStartDay: 1, attendanceCycleEndDay: 31, payrollReportGenerationDay: 28, policyBatchId: 'synthetic-policy-batch' }], leaves: [], location: { schemaVersion: 1, clientId: 42, revision: 0, locations: [], rules: [], bindings: [] } })
const locations = [5, 6, 7].map((id, index) => ({ id, clientId: 42, clientName: clients[0].name, name: ['HQ Delhi', 'Site B', 'Site C'][index], city: 'Delhi', state: 'Delhi', address: '', postalCode: '', gstin: '', isPrimary: index === 0, isActive: true, salaryCityCategory: 'Metro' }))
const employees = [1, 2, 3].map(id => ({ id, clientId: 42, clientName: clients[0].name, employeeCode: `SYN${id}`, firstName: 'Synthetic', lastName: `Employee ${id}`, isActive: true, salaryStructureId: '10', salaryStructureName: 'Synthetic Main', workLocationId: 5, workLocationName: 'HQ Delhi', department: 'Support', designation: 'Engineer', annualCtc: '240000', salaryJson: '{}', personalJson: '{}', paymentJson: '{}' }))
const drops = [{ id: 1, clientId: 0, type: 'Work Week', value: 'Monday - Saturday (Sunday off)', configJson: JSON.stringify({ workingDays: [1, 2, 3, 4, 5, 6], offSaturdays: [] }), isActive: true }]
const entry = path.join(root, '.codex-payroll-agentic-fixture.tsx')
const fixture = `import React from 'react';import{createRoot}from'react-dom/client';import{BrowserRouter}from'react-router-dom';import{ConfigProvider,Button}from'antd';import{AgenticModeProvider,AgenticModeButton}from './src/components/agentic/AgenticModeProvider';import{PayrollAgenticProvider}from './src/components/agentic/PayrollAgenticProvider';import{usePayrollAgenticPage}from './src/components/agentic/PayrollAgenticBridge';import 'antd/dist/reset.css';
function Existing(){usePayrollAgenticPage({clientId:42,task:'templates'});return <main data-testid="ordinary-workspace"><h2>Existing Frevo workspace</h2><Button>Existing page action</Button></main>};function App(){return <ConfigProvider theme={{token:{colorPrimary:'#754bff',fontFamily:'Arial'}}}><AgenticModeProvider><PayrollAgenticProvider enabled><style>{'html,body,#root{margin:0;height:100%;overflow:hidden}.fixture{height:100dvh;display:flex;flex-direction:column}.fixture>header{padding:12px}.fixture main{padding:16px}'}</style><div className="fixture"><header><AgenticModeButton/></header><Existing/></div></PayrollAgenticProvider></AgenticModeProvider></ConfigProvider>};createRoot(document.getElementById('root')).render(<BrowserRouter><App/></BrowserRouter>);`
let state = seed(), origin = '', browser
const plugin = { name: 'isolated-payroll-assistant', enforce: 'pre', resolveId(id) { if (id === '/.codex-payroll-agentic-fixture.tsx') return entry }, load(id) {
  const clean = id.split('?')[0].replaceAll('\\', '/')
  if (clean === entry.replaceAll('\\', '/')) return fixture
  if (clean.endsWith('/src/services/apiBaseUrl.ts')) return 'export function resolveRuntimeApiBase(){return window.location.origin}'
  if (clean.endsWith('/src/components/AuthGate.tsx')) return `const user=${JSON.stringify(user)};export function useAuthSession(){return{user,originalUser:user,activeClientId:0,selectClient:()=>true,logout:async()=>{}}};export default function AuthGate({children}){return children}`
}, configureServer(server) { server.middlewares.use(async (req, res, next) => {
  const url = new URL(req.url, origin || 'http://127.0.0.1'), route = url.pathname
  const reply = (data, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)) }
  try {
    if (route === '/' && url.searchParams.has('__reset')) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<html><body>Synthetic fixture reset</body></html>') }
    if (route === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(await server.transformIndexHtml(req.url, '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/.codex-payroll-agentic-fixture.tsx"></script></body></html>')) }
    if (!route.startsWith('/api/')) return next()
    if (req.method === 'GET') {
      if (['/api/clients', '/api/employees/clients'].includes(route)) return reply(clients)
      if (route === '/api/setup') return reply({ salaryComponents: state.components, salaryStructures: state.templates, payslipTemplates: [], schedule: { workWeek: drops[0].value, salaryDays: 'Actual days', fixedDays: '30', payDay: 'Last working day', firstPayPeriod: '' }, statutory: {}, tax: {} })
      if (['/api/employees', '/api/payroll/employee-options'].includes(route)) return reply(employees)
      if (route === '/api/dropdowns') return reply(drops)
      if (route === '/api/work-locations') return reply(locations)
      if (route === '/api/leave-attendance/groups') return reply(state.groups)
      if (route === '/api/leave-attendance/leave-types') return reply(state.leaves)
      if (route === '/api/clients/42/location-salary-rules') return reply(state.location)
      if (route === '/api/employees/field-configuration/catalog') return reply({ forms: [], fields: [], values: {} })
      if (route === '/api/leave-attendance/attendance/monthly' || route === '/api/leave-attendance/shifts' || route === '/api/employees/manager-users') return reply([])
      if (route === '/api/employee-profile-completion') return reply([])
      if (route === '/api/pay-runs' || route === '/api/payroll-adjustments') return reply([])
      if (route === '/api/leave-attendance/attendance/payroll-locations') return reply({ clientId: 42, month: url.searchParams.get('month'), policyBatchId: url.searchParams.get('policyBatchId'), groupIds: [8], version: 'synthetic', storageAvailable: true, rows: employees.map(row => ({ key: `synthetic:${row.id}`, assignmentId: `synthetic:${row.id}`, employeeId: row.id, employeeCode: row.employeeCode, employeeName: row.firstName + ' ' + row.lastName, workLocationId: 5, workLocationName: 'HQ Delhi', templateId: '10', templateName: 'Synthetic Main', employeeTemplateId: '10', employeeTemplateName: 'Synthetic Main', rulesHash: 'synthetic', inputVersion: 'synthetic', nativePart: true, payrollDays: 30, monthlyPayrollDays: 30, presentDays: 30, payableDays: 30, issue: '', recorded: true })) })
      return reply({ error: `Unmocked GET ${route}` }, 404)
    }
    let raw = ''; for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw || '{}')
    if (route === '/api/payroll-calculation/catalogue') return reply([...['CTC', 'ANNUAL_CTC', 'MONTHLY_CTC', 'GROSS', 'PAYROLL_DAYS', 'PAYABLE_DAYS', 'PRESENT_DAYS', 'LOP_DAYS'].map(token => ({ token })), ...state.components.map(row => ({ token: row.code, componentId: String(row.id) }))].map(row => ({ meaning: row.token, source: 'Synthetic engine catalogue', unit: 'Amount', example: '0', availability: 'Available', legacy: false, ...row })))
    state.writes.push({ route, method: req.method, body })
    if (route === '/api/salary-components') {
      const saved = body.component
      if (!Number.isSafeInteger(saved.id) || saved.id <= 0 || !saved.name?.trim() || saved.name.length > 160 || !/^[A-Z][A-Z0-9_]{0,79}$/i.test(saved.code) || !['Earning', 'Deduction', 'Reimbursement', 'Benefit', 'Correction'].includes(saved.category)) return reply({ error: 'Enter a valid component name, code and category.' }, 400)
      state.components = [...state.components.filter(row => row.id !== saved.id), saved]; return reply(saved)
    }
    if (/^\/api\/clients\/42\/salary-templates(?:\/10)?$/.test(route)) { const saved = { ...(body.template || body), clientId: '42', id: 10 }; state.templates = [saved]; return reply(saved) }
    if (route === '/api/clients/42/location-salary-rules') { assert.equal(body.expectedRevision, state.location.revision); state.location = { ...state.location, ...body, revision: state.location.revision + 1 }; return reply(state.location) }
    if (route === '/api/leave-attendance/leave-types') { const saved = { ...body, id: 9 }; state.leaves = [saved]; return reply(saved) }
    if (route === '/api/leave-attendance/groups/batch') { const saved = { ...body, id: 8, clientName: clients[0].name, employeeCount: body.employeeIds.length, workLocationId: 0 }; state.groups = [saved]; return reply([saved]) }
    if (route === '/api/leave-attendance/groups') {
      if (state.rejectPolicyOnce) { state.rejectPolicyOnce = false; return reply({ error: 'Synthetic validation rejection; no policy was saved.' }, 400) }
      if (body.department === 'All' || body.designation === 'All' || body.employeeIds.some(id => !employees.some(row => row.id === id && row.clientId === body.clientId))) return reply({ error: 'Invalid attendance policy employee scope.' }, 400)
      const sourceGroups = state.groups.filter(row => row.isActive && row.clientId === body.clientId && row.id !== body.id && (!body.policyBatchId || row.policyBatchId !== body.policyBatchId))
      const conflicts = body.employeeIds.map(employeeId => ({ employeeId, fromGroupIds: sourceGroups.filter(row => row.employeeIds.includes(employeeId)).map(row => row.id).sort((a, b) => a - b) })).filter(row => row.fromGroupIds.length)
      const confirmed = (body.reassignments || []).map(row => ({ ...row, fromGroupIds: [...row.fromGroupIds].sort((a, b) => a - b) })).sort((a, b) => a.employeeId - b.employeeId)
      if (JSON.stringify([...conflicts].sort((a, b) => a.employeeId - b.employeeId)) !== JSON.stringify(confirmed)) return reply({ error: 'Employee source policies changed or have not been confirmed.' }, 400)
      const saved = { ...body, employeeCount: body.employeeIds.length }
      state.groups = state.groups.map(row => row.id === saved.id ? saved : { ...row, employeeIds: row.employeeIds.filter(employeeId => !confirmed.some(move => move.employeeId === employeeId && move.fromGroupIds.includes(row.id))) })
      return reply(saved)
    }
    return reply({ error: `Unmocked write ${route}` }, 405)
  } catch (error) { return reply({ error: error.message }, 500) }
}) } }
const server = await createServer({ root, configFile: false, cacheDir: path.join(output, '.vite-cache'), plugins: [plugin], server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/*'] } }, esbuild: { jsx: 'automatic' } }); await server.listen(); origin = `http://127.0.0.1:${server.httpServer.address().port}`
const checks = [], errors = [], current = page => page.getByTestId('agentic-chat-current-question')
const question = async (page, pattern) => { await current(page).waitFor(); if (pattern) await current(page).getByRole('heading', { name: pattern }).waitFor(); await page.locator('.agentic-chat-show-now').waitFor({ state: 'hidden' }) }
const send = async page => { const native = page.locator('.agentic-chat-composer button[type="submit"]'); await (await native.count() ? native : page.getByRole('button', { name: 'Send answer', exact: true })).click() }
const selectOption = async (page, label, option) => { const input = page.getByRole('combobox', { name: label, exact: true }); await page.locator('.ant-select').filter({ has: input }).locator('.ant-select-selector').click(); await input.fill(option); await page.locator('.ant-select-dropdown:visible').getByText(option, { exact: true }).last().click(); await page.locator('.ant-drawer-title:visible').last().click() }
const answer = async (page, value) => { await question(page); const chip = current(page).locator('.agentic-chat-chip').filter({ hasText: value }); if (await chip.count() === 1) await chip.click(); else await selectOption(page, await current(page).getByRole('heading').innerText(), value); await send(page) }
const text = async (page, value) => { await question(page); const title = await current(page).getByRole('heading').innerText(); await page.getByLabel(title, { exact: true }).fill(value); await send(page) }
const skip = async page => { await question(page); await page.getByRole('button', { name: 'Skip', exact: true }).click() }
const task = async (page, label) => { await question(page); await answer(page, 'Choose another setup or review step'); await answer(page, label) }
const fresh = async page => {
  state = seed()
  // Each independent fixture starts clean; reloads inside a case still exercise
  // real recovery. This origin is an isolated random-port test server.
  await page.goto(origin + '/?__reset=1')
  await page.evaluate(async () => {
    localStorage.clear(); sessionStorage.clear()
    await new Promise((resolve, reject) => { const request = indexedDB.deleteDatabase('frevo.inline-workflow-recovery.v1'); request.onsuccess = resolve; request.onerror = reject; request.onblocked = () => reject(Error('Synthetic recovery reset was blocked')) })
  })
  await page.goto(origin); await page.getByRole('button', { name: 'Agentic mode', exact: true }).click(); await question(page)
}
const checkShell = async page => { assert.equal(page.url(), origin + '/'); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); assert.equal(await page.getByTestId('ordinary-workspace').getByRole('button', { name: 'Existing page action' }).count(), 1) }
const policyFailureRecovery = async page => {
  await fresh(page)
  state.groups[0].department = 'All'; state.groups[0].designation = 'All'; state.rejectPolicyOnce = true
  await task(page, 'Attendance policy'); await answer(page, 'Synthetic policy · All locations')
  for (let step = 0; step < 18; step++) {
    await question(page)
    if ((await current(page).getByRole('heading').innerText()).startsWith('Review the attendance policy')) break
    await send(page)
  }
  await question(page, /Review the attendance policy and employee scope/)
  assert.equal(state.writes.length, 0)
  await answer(page, 'Confirm and continue')
  await question(page, /The save could not be confirmed/)
  assert.equal(state.writes.filter(row => row.route === '/api/leave-attendance/groups').length, 1)
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.getByRole('button', { name: 'Resume draft', exact: true }).waitFor()
  await page.getByRole('button', { name: /New chat/ }).click(); await question(page)
  await page.getByRole('button', { name: /History/ }).click()
  await page.getByRole('navigation', { name: 'Payroll conversation history' }).getByRole('button', { name: 'Attendance policy', exact: true }).click()
  await page.getByRole('button', { name: 'Resume draft', exact: true }).click()
  await question(page, /Resume the reviewed action: Saving the reviewed attendance policy/)
  assert.equal(state.writes.filter(row => row.route === '/api/leave-attendance/groups').length, 1, 'History and Resume alone never retry the failed write')
  await answer(page, 'Confirm and continue')
  await page.getByText(/Attendance policy “Synthetic policy” saved/).waitFor()
  const writes = state.writes.filter(row => row.route === '/api/leave-attendance/groups')
  assert.equal(writes.length, 2); assert.deepEqual(writes[1].body.employeeIds, [1, 2, 3])
  assert.equal(writes[1].body.department, ''); assert.equal(writes[1].body.designation, '')
  await page.reload(); await page.getByRole('button', { name: 'Agentic mode', exact: true }).click(); await question(page)
  assert.equal(state.writes.filter(row => row.route === '/api/leave-attendance/groups').length, 2)
  checks.push('1366: saved All-scope policy keeps all employees; failed save → Cancel → New chat → History → Resume requires confirmation, succeeds once, and reload never repeats the successful save')
}
const epfEditRecovery = async page => {
  await fresh(page)
  state.components.push({ ...component(3, 'EPF_EE'), name: 'Employee EPF', category: 'Deduction', componentRole: 'Statutory Deduction', statutoryType: 'PF Employee', proRata: false }, { ...component(4, 'EPF_ER'), name: 'Employer PF', category: 'Benefit', componentRole: 'Employer Contribution', statutoryType: 'PF Employer', proRata: false })
  const savedPf = { componentId: '3', calculationType: 'Formula', formula: 'ROUND(BASIC * 12%, 0)', value: '', baseComponent: '', roundingMode: 'PreserveExisting', proRataOverride: 'false' }
  state.templates[0].lines.push(savedPf, { ...savedPf, componentId: '4' })
  await task(page, 'Salary components')
  const basicAndHra = async () => { await answer(page, 'Yes'); await answer(page, 'Keep its existing calculation') }
  await basicAndHra(); await answer(page, 'No'); await basicAndHra(); await answer(page, 'No')
  await question(page, /Review the chosen salary components/)
  assert.ok((await current(page).getByText('Excluded from this client template', { exact: true }).locator('..').innerText()).includes('Employee EPF'))
  await answer(page, 'Edit these answers')
  await basicAndHra(); await answer(page, 'Yes'); await answer(page, 'Employee EPF deduction'); await answer(page, 'Keep its existing calculation'); await basicAndHra(); await answer(page, 'No')
  await question(page, /Review the chosen salary components/)
  const componentsReview = await current(page).getByText('Components', { exact: true }).locator('..').innerText()
  const excludedReview = await current(page).getByText('Excluded from this client template', { exact: true }).locator('..').innerText()
  assert.ok(componentsReview.includes('Employee EPF')); assert.ok(componentsReview.includes(savedPf.formula))
  assert.ok(!excludedReview.includes('Employee EPF')); assert.ok(excludedReview.includes('Employer PF'))
  assert.equal(state.writes.length, 0)
  await page.screenshot({ path: path.join(output, '1366-epf-edit-corrected-review.png') })
  await answer(page, 'Confirm and continue'); await answer(page, 'No'); await question(page)
  assert.deepEqual(state.templates[0].lines.find(row => row.componentId === '3'), savedPf)
  assert.equal(state.templates[0].lines.some(row => row.componentId === '4'), false)
  assert.equal(state.writes.length, 1)
  checks.push('1366: actual EPF No → Review/Edit → Yes → Employee-only restores saved PF formula/rounding/pro-rata, excludes only employer PF and makes one final template save')
}
const policyReassignment = async page => {
  await fresh(page)
  Object.assign(state.groups[0], { employeeIds: [1, 2], employeeCount: 2 })
  state.groups.push({ ...state.groups[0], id: 9, policyBatchId: 'synthetic-daily-source', name: 'Synthetic Daily policy', attendanceMode: 'Punch', employeeIds: [1, 3], employeeCount: 2 })
  const original = structuredClone(state.groups)
  await task(page, 'Attendance policy'); await answer(page, 'Synthetic policy · All locations')
  for (let step = 0; step < 18; step++) {
    await question(page)
    if (/Move to Monthly/.test(await current(page).getByRole('heading').innerText())) break
    await send(page)
  }
  await question(page, /Synthetic Daily policy.*Move to Monthly/)
  assert.ok((await current(page).innerText()).includes('SYN1')); assert.ok((await current(page).innerText()).includes('Synthetic policy · Monthly'))
  assert.equal(state.writes.length, 0); assert.deepEqual(state.groups, original)
  await answer(page, 'Pause and keep existing mappings'); await page.getByRole('button', { name: 'Resume draft', exact: true }).click()
  await question(page, /Synthetic Daily policy.*Move to Monthly/)
  assert.equal(state.writes.length, 0); assert.deepEqual(state.groups, original)
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 }); await checkShell(page)
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.ant-drawer-content-wrapper')).some(node => {
      const bounds = node.getBoundingClientRect()
      return bounds.width > 0 && bounds.left >= -1 && bounds.right <= innerWidth + 1
    }), null, { timeout: 5000 })
    const reviewBounds = await current(page).boundingBox()
    assert.ok(reviewBounds && reviewBounds.x >= 0 && reviewBounds.x + reviewBounds.width <= width + 1, 'the reassignment review remains visible after viewport changes')
    await page.screenshot({ path: path.join(output, `${width}-policy-reassignment-confirm.png`) })
  }
  state.rejectPolicyOnce = true
  await answer(page, 'Confirm move and save'); await question(page, /The save could not be confirmed/)
  assert.deepEqual(state.groups, original, 'a rejected reviewed save never changes either membership in this synthetic transport')
  await answer(page, 'Keep answers and return to the conversation')
  await page.getByRole('button', { name: 'Resume draft', exact: true }).click(); await question(page, /Synthetic Daily policy.*Move to Monthly/)
  await answer(page, 'Confirm move and save'); await page.getByText(/1 employee\(s\) moved from the reviewed previous policies/).waitFor()
  assert.deepEqual(state.groups.find(row => row.id === 8).employeeIds, [1, 2]); assert.deepEqual(state.groups.find(row => row.id === 9).employeeIds, [3])
  assert.equal(state.groups.length, 2)
  const writes = state.writes.filter(row => row.route === '/api/leave-attendance/groups')
  assert.equal(writes.length, 2); assert.deepEqual(writes[1].body.reassignments, [{ employeeId: 1, fromGroupIds: [9] }])
  assert.ok(state.writes.every(row => row.method === 'POST' && row.route === '/api/leave-attendance/groups'), 'there is no separate delete or source-policy save')
  await page.reload(); await page.getByRole('button', { name: 'Agentic mode', exact: true }).click(); await question(page)
  assert.equal(state.writes.length, 2, 'completed reassignment is not repeated after reload')
  checks.push('Daily → Monthly conflict review: Pause preserves mappings, failed confirmation preserves both rosters, explicit reconfirm sends one destination request, source other member stays and reload never repeats the save; desktop/mobile contained')
}
try {
  browser = await chromium.launch({ headless: true, channel: 'chrome' })
  for (const width of process.env.HRMS_PAYROLL_RETEST_ONLY ? [1366] : [1366, 768, 390]) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, reducedMotion: 'reduce' }); page.on('pageerror', error => errors.push(error.message)); await fresh(page)
    if (process.env.HRMS_PAYROLL_RETEST_ONLY) { if (process.env.HRMS_PAYROLL_RETEST_ONLY === 'epf') await epfEditRecovery(page); else if (process.env.HRMS_PAYROLL_RETEST_ONLY === 'reassign') await policyReassignment(page); else await policyFailureRecovery(page); await page.close(); continue }
    await task(page, 'Salary template and formulas'); await answer(page, 'Synthetic Main'); await text(page, 'Synthetic Main')
    await question(page, /Which salary components/); await send(page)
    await question(page, /Basic formula/)
    const basicAmount = page.getByLabel(await current(page).getByRole('heading').innerText(), { exact: true })
    await basicAmount.fill('-1'); assert.equal(await page.locator('.agentic-chat-composer button[type="submit"]').isEnabled(), false)
    checks.push(`${width}: negative BASIC cannot be sent to final review, while zero remains configurable`)
    await basicAmount.fill('0'); await send(page); await question(page, /HRA formula/)
    const formula = page.getByLabel(await current(page).getByRole('heading').innerText(), { exact: true }); await formula.fill('UNKNOWN * 20%'); assert.equal(await page.locator('.agentic-chat-composer button[type="submit"]').isEnabled(), false)
    await formula.fill('BASIC * 20%'); await send(page); await skip(page); await question(page, /Review the client salary template/); assert.equal(state.writes.length, 0)
    await checkShell(page); await page.screenshot({ path: path.join(output, `${width}-template-review.png`) }); await answer(page, 'Confirm and continue'); assert.equal(state.writes.length, 1)
    await answer(page, 'Configure different formulas by work location')
    await page.getByRole('combobox', { name: 'Location formula work locations', exact: true }).waitFor()
    await selectOption(page, 'Location formula work locations', 'HQ Delhi · Delhi · Delhi'); await selectOption(page, 'Location formula work locations', 'Site B · Delhi · Delhi'); await selectOption(page, 'Location formula component columns', 'HRA · HRA')
    const hra = page.getByLabel('Site B · HRA formula', { exact: true }); await hra.waitFor(); assert.equal(await hra.inputValue(), 'BASIC * 20%'); await hra.fill('BASIC * 30%')
    await page.getByRole('button', { name: /Save location formulas/ }).click(); await page.getByRole('alert').getByText('Location formulas saved.', { exact: true }).waitFor()
    assert.equal(state.location.rules.length, 1); assert.equal(state.location.rules[0].formula, 'BASIC * 30%'); await checkShell(page); await page.screenshot({ path: path.join(output, `${width}-location-grid.png`) })
    await page.getByRole('button', { name: /Return and check saved data/ }).click(); await question(page)
    assert.equal(state.writes.filter(row => row.route.includes('location-salary-rules')).length, 1); checks.push(`${width}: real template question/review/save, invalid formula blocked, native location grid inherits Main and saves a separate formula; chat returns on same URL`)
    await task(page, 'Employees · bulk upload or update'); await answer(page, 'Synthetic Main'); await answer(page, 'Bulk update existing employees and salary inputs')
    await page.getByText('SMART BULK UPLOAD', { exact: true }).waitFor(); await page.getByTestId('smart-bulk-file-input').waitFor({ state: 'attached' })
    assert.equal(state.writes.filter(row => row.route.includes('employees/import')).length, 0); await checkShell(page)
    await page.screenshot({ path: path.join(output, `${width}-native-bulk-tools.png`) }); checks.push(`${width}: employee bulk update opens the existing upload/mapping wizard in the assistant with no route change and no unreviewed import write`)
    assert.equal(await page.getByRole('button', { name: /Back to assistant/ }).isEnabled(), false)
    await page.getByRole('button', { name: 'Cancel', exact: true }).click(); await page.getByRole('button', { name: /Return and check saved data/ }).click(); await question(page)
    await task(page, 'Review and run payroll'); await answer(page, 'One employee or a selected group'); await question(page, /Which employees should be included/)
    await selectOption(page, 'Which employees should be included in this payroll?', 'SYN2 · Synthetic Employee 2'); await send(page); await question(page, /Review payroll scope/); await answer(page, 'Confirm and continue')
    await page.getByText('1 selected · 1 available in this policy and location', { exact: true }).waitFor(); assert.equal(state.writes.some(row => row.route.startsWith('/api/pay-runs')), false)
    await checkShell(page); await page.screenshot({ path: path.join(output, `${width}-single-employee-payroll.png`) }); checks.push(`${width}: native payroll review includes exactly the requested employee, retains the policy review and performs no run without a final native click`)
    await page.getByRole('button', { name: /Return and check saved data/ }).click(); await question(page)
    await page.getByRole('button', { name: /New chat/ }).click(); await question(page)
    assert.equal(await page.locator('.agentic-chat-message.is-user').count(), 0)
    await task(page, 'Create or edit a component master'); await answer(page, 'Create a new component'); await text(page, 'Synthetic unfinished allowance'); await question(page, /What is its component code/)
    await page.getByRole('button', { name: /New chat/ }).click(); await question(page); assert.equal(await page.locator('.agentic-chat-message.is-user').count(), 0)
    await page.getByRole('button', { name: /History/ }).click(); await page.getByRole('navigation', { name: 'Payroll conversation history' }).getByRole('button', { name: 'Create or edit a component master', exact: true }).click(); await question(page, /What is its component code/)
    assert.match(await page.getByLabel('What is its component code?', { exact: true }).inputValue(), /SYNTHETIC_UNFINISHED_ALLOWANCE/)
    await page.reload(); await page.getByRole('button', { name: 'Agentic mode', exact: true }).click(); await question(page, /What is its component code/)
    assert.equal(state.writes.filter(row => row.route === '/api/salary-components').length, 0); checks.push(`${width}: New chat separates transcripts, History restores the unfinished question, and a page reload resumes the same draft without a save`)
    await page.getByRole('button', { name: /New chat/ }).click(); await question(page); await task(page, 'Salary components')
    await question(page, /Does this client need Basic salary/); await answer(page, 'Yes'); await answer(page, 'Different fixed amount for each employee · start at 0'); await answer(page, 'Yes')
    await question(page, /Does this client need EPF/); await answer(page, 'No'); await question(page, /Does this client need HRA/); await answer(page, 'Yes')
    await answer(page, 'Different formulas by work location'); await question(page, /What is the Main fallback formula for HRA/); await text(page, 'BASIC * 20%'); await answer(page, 'Yes')
    await question(page, /Review the template before opening HRA location rules/); await answer(page, 'Confirm and continue')
    await page.getByRole('combobox', { name: 'Location formula work locations', exact: true }).waitFor()
    await selectOption(page, 'Location formula work locations', 'Site C · Delhi · Delhi')
    const newLocationHra = page.getByLabel('Site C · HRA formula', { exact: true }); await newLocationHra.waitFor(); assert.equal(await newLocationHra.inputValue(), 'BASIC * 20%'); await newLocationHra.fill('BASIC * 25%')
    await page.getByRole('button', { name: /Save location formulas/ }).click(); await page.getByRole('alert').getByText('Location formulas saved.', { exact: true }).waitFor()
    assert.equal(state.location.rules.length, 2); await page.getByRole('button', { name: /Return and check saved data/ }).click()
    await question(page, /Are any other salary components needed/); await answer(page, 'Yes'); await answer(page, 'Create a new component that is not saved yet')
    await text(page, 'Telephone Allowance'); await text(page, 'TELEPHONE'); await answer(page, 'Earning'); await answer(page, 'Regular Earning')
    await question(page, /Review the new component master before creating it/); assert.equal(state.writes.filter(row => row.route === '/api/salary-components').length, 0); await answer(page, 'Confirm and continue')
    await question(page, /How should Telephone Allowance be calculated/)
    await page.reload(); await page.getByRole('button', { name: 'Agentic mode', exact: true }).click(); await question(page, /How should Telephone Allowance be calculated/)
    assert.equal(state.writes.filter(row => row.route === '/api/salary-components').length, 1)
    await answer(page, 'Different fixed amount for each employee · start at 0'); await answer(page, 'No'); await answer(page, 'No')
    await question(page, /Review the chosen salary components and calculation rules/)
    const telephoneId = state.components.find(row => row.code === 'TELEPHONE').id
    assert.ok((await current(page).innerText()).includes(`SALARY_INPUT:${telephoneId}`)); await checkShell(page); await page.screenshot({ path: path.join(output, `${width}-guided-components-review.png`) })
    await answer(page, 'Confirm and continue'); await answer(page, 'Yes'); await answer(page, 'Bulk update existing employees')
    await page.getByText('SMART BULK UPLOAD', { exact: true }).waitFor()
    assert.equal(state.components.length, 3); assert.equal(state.components[1].value, '0'); assert.equal(state.components[1].formula, '')
    assert.deepEqual(state.templates[0].lines.find(row => row.componentId === String(telephoneId)).value, '0'); assert.equal(state.templates[0].lines.find(row => row.componentId === String(telephoneId)).calculationType, 'Fixed Amount')
    assert.equal(state.location.rules.length, 2); assert.equal(state.writes.some(row => row.route.includes('employees/import') || row.route.startsWith('/api/pay-runs')), false)
    checks.push(`${width}: business questions configure Basic, EPF Yes/No, location HRA and a new Telephone earning; shared HRA master is unchanged, both saved location rules survive, and employee bulk mapping uses a real zero-valued monthly input`)

    await fresh(page); await task(page, 'Create or edit a component master'); await answer(page, 'Create a new component')
    await text(page, 'Synthetic Benefit'); await text(page, 'SYN_BENEFIT'); await answer(page, 'Benefit'); await answer(page, 'Employer Benefit'); await answer(page, 'Monthly amount'); await text(page, '0'); await answer(page, 'No'); await skip(page)
    await question(page, /Review this salary component master before saving/)
    assert.equal(state.writes.length, 0); await answer(page, 'Confirm and continue'); await question(page)
    assert.equal(state.components.find(row => row.code === 'SYN_BENEFIT')?.category, 'Benefit')
    assert.ok(state.writes.find(row => row.route === '/api/salary-components').body.component.id > 0)
    await checkShell(page); await page.screenshot({ path: path.join(output, `${width}-benefit-save.png`) })
    checks.push(`${width}: reviewed Benefit master saves through the actual client service with a server-valid positive ID`)

    if (width === 1366) {
      const clientRoute = '**/api/clients?lookup=true'
      for (const recover of ['Retry', 'New chat']) {
        await page.route(clientRoute, route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic client lookup unavailable' }) }))
        await page.reload(); await page.getByRole('button', { name: 'Agentic mode', exact: true }).click()
        await page.getByRole('alert').filter({ hasText: 'Synthetic client lookup unavailable' }).waitFor()
        await page.unroute(clientRoute)
        await page.getByRole('button', { name: new RegExp(`${recover}$`) }).click()
        await page.locator('.agentic-chat-error').waitFor({ state: 'hidden' })
        await page.locator('.agentic-current-work').filter({ hasText: clients[0].name }).waitFor(); await question(page)
        assert.ok((await page.locator('.agentic-current-work').innerText()).includes(clients[0].name))
        assert.equal(state.writes.length, 1, 'recovery must not replay the reviewed Benefit write')
        checks.push(`1366: ${recover} recovers a failed lightweight client lookup without replaying a save`)
      }
      await policyFailureRecovery(page)
      await epfEditRecovery(page)
      await policyReassignment(page)
    }
    await page.close()
  }
  const resultFile = process.env.HRMS_PAYROLL_RETEST_ONLY ? `retest-${process.env.HRMS_PAYROLL_RETEST_ONLY}-results.json` : 'results.json'
  assert.deepEqual(errors, []); await fs.writeFile(path.join(output, resultFile), JSON.stringify({ syntheticOnly: true, checks, errors }, null, 2)); process.stdout.write(JSON.stringify({ checks, errors }, null, 2))
} catch (error) { const page = browser?.contexts().at(-1)?.pages().at(-1); if (page) { await page.screenshot({ path: path.join(output, 'failure.png') }); await fs.writeFile(path.join(output, 'failure.html'), await page.content()) }; if (errors.length) process.stderr.write(JSON.stringify({ errors }) + '\n'); throw error }
finally { await browser?.close(); await server.close() }
