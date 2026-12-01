// Isolated UI verification: every API request is intercepted; no portal data is changed.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const repo = fileURLToPath(new URL('../', import.meta.url))
const runtime = JSON.parse(fs.readFileSync(process.env.HRMS_PLAYWRIGHT_RUNTIME || 'C:/Users/APPC0024/Documents/Codex/2026-10-25/task/live-playwright-local/playwright-runtime-paths.json', 'utf8'))
process.env.PLAYWRIGHT_BROWSERS_PATH ||= runtime.browserPath
const { chromium, expect } = await import(pathToFileURL(runtime.module).href)
const origin = process.env.HRMS_TEST_UI_URL || 'http://localhost:5173'
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname))
const output = path.join(repo, 'outputs/attendance-views-ui')
fs.mkdirSync(output, { recursive: true })
const fixture = `.codex-attendance-views-${crypto.randomUUID()}.tsx`
const fixturePath = path.join(repo, 'payroll-ui', fixture)
const employees = Array.from({ length: 125 }, (_, index) => ({ employeeId: index + 1, employeeCode: `TEST${index + 1}`, employeeName: index ? `Synthetic employee ${index + 1}` : 'Synthetic employee with a deliberately long readable name', workLocationId: 10, payrollDivisor: 31 }))
const policyDays = [6, 13, 20, 27].map(day => ({ employeeId: 1, day, status: 'WO', present: 0, payable: 1, pending: false, reason: 'Configured Sunday weekly off' }))
policyDays.push({ employeeId: 1, day: 8, status: 'CL', present: 0, payable: 1, pending: false, reason: 'Approved paid leave' })
let manual = { calendarDays: 31, hasLocationRules: true, policyVersion: 'synthetic-v1', employeePolicyVersions: Object.fromEntries(employees.map(employee => [employee.employeeId, 'policy-' + employee.employeeId])), needsPolicyReview: false, needsPolicyReviewEmployeeIds: [], document: { version: 1, origin: 'ManualLocationGrid', clientId: 7, month: '2026-12', revision: 0, rows: [] }, employees, locations: [{ id: 10, clientId: 7, name: 'North location with a long readable title', state: 'Synthetic State', city: 'North', isActive: true }, { id: 20, clientId: 7, name: 'South location', state: 'Synthetic State', city: 'South', isActive: true }], policyDays, recordedWorkingDays: [] }
const metadata = employees.map(employee => ({ key: 'employee:' + employee.employeeId, ...employee, employeeTemplateId: 'MAIN', employeeTemplateName: 'Single Main template', templateId: 'MAIN', templateName: 'Single Main template', payrollDays: 31, nativePart: false, issue: '' }))
const monthly = employees.map(employee => ({ ...employee, clientId: 7, month: '2026-12', department: 'Operations', workWeek: 'Sunday off', workingDays: 31, presentDays: null, payableDays: 0, lopDays: 31, sourceType: 'Monthly', remarks: '' }))
const group = { id: 1, name: 'Synthetic monthly policy', clientId: 7, employeeIds: employees.map(employee => employee.employeeId), attendanceMode: 'Monthly', workLocationId: 0, workWeek: 'Sunday off', attendanceCycleStartDay: 1, attendanceCycleEndDay: 31 }
const jsx = `import React from 'react';import ReactDOM from'react-dom/client';import{BrowserRouter}from'react-router-dom';import{ConfigProvider}from'antd';import theme from'/src/theme/hrmsTheme.ts';import AuthGate from'/src/components/AuthGate.tsx';import ToastProvider from'/src/components/ToastProvider.tsx';import Manager from'/src/components/ManualAttendanceManager.tsx';import Header from'/src/components/layout/AppPageHeader.tsx';import'/src/index.css';import'/src/OrganizationSetup.css';import'/src/AppShell.css';import'/src/components/PayrollLocationFlow.css';function Fixture(){const[month,setMonth]=React.useState('2026-12');return <ConfigProvider theme={theme}><BrowserRouter><ToastProvider><AuthGate><div className="fixture-root"><Header title="Attendance Review" icon={null} breadcrumbs={[]} workspace="attendance-review"/><main className="pay-runs payroll-attendance-page"><Manager clientId={7} group={${JSON.stringify(group)}} monthlyInputRows={${JSON.stringify(metadata)}} reviewMonth={month} onReviewMonthChange={setMonth} clientControl={<span>Synthetic client · Attendance policy</span>} headerControlsSlot="attendance-review-page-controls" onMessage={()=>{}} onPayrollNavigate={()=>{}}/></main></div></AuthGate></ToastProvider></BrowserRouter></ConfigProvider>}ReactDOM.createRoot(document.getElementById('root')).render(<Fixture/>);`
fs.writeFileSync(fixturePath, jsx)
const require = createRequire(path.join(repo, 'payroll-ui/package.json'))
const { build } = await import(pathToFileURL(require.resolve('vite')).href)
const reactPlugin = (await import(pathToFileURL(require.resolve('@vitejs/plugin-react')).href)).default
const bundlePath = path.join(output, 'bundle')
const fixtureAuth = { name: 'isolated-attendance-auth', enforce: 'pre', load(id) {
  if (id.split('?')[0].replaceAll('\\', '/').endsWith('/src/components/AuthGate.tsx')) return `const user={id:1,clientId:7,displayName:'Synthetic attendance administrator',permissions:['attendance.manage','settings.manage','payroll.run'],roles:['client_admin'],isActive:true};export function useAuthSession(){return{user,originalUser:user,activeClientId:7,selectClient:()=>true}};export default function AuthGate({children}){return children}`
} }
await build({ configFile: false, root: path.join(repo, 'payroll-ui'), plugins: [fixtureAuth, reactPlugin()], logLevel: 'error',
  define: { 'import.meta.env.VITE_API_URL': JSON.stringify('http://localhost:59999'), 'process.env.NODE_ENV': JSON.stringify('production') },
  build: { outDir: bundlePath, emptyOutDir: false, cssCodeSplit: false, lib: { entry: fixturePath, name: 'AttendanceViewsFixture', formats: ['iife'], fileName: () => 'fixture.js' } } })
const compiledJs = fs.readFileSync(path.join(bundlePath, 'fixture.js'), 'utf8').replace(/<\/script/gi, '<\\/script')
const compiledCss = fs.readdirSync(bundlePath).filter(name => name.endsWith('.css')).map(name => fs.readFileSync(path.join(bundlePath, name), 'utf8')).join('\n')
const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${compiledCss}</style><style>body{margin:0}#root,.fixture-root{height:100dvh;display:flex;flex-direction:column;min-height:0}.fixture-root>main{flex:1;min-height:0;padding:8px;box-sizing:border-box;overflow:hidden}</style></head><body><div id="root"></div><script>${compiledJs}</script></body></html>`
const browser = await chromium.launch({ headless: true })
const context = await browser.newContext({ viewport: { width: 1366, height: 768 } })
const page = await context.newPage(), saves = [], errors = [], blocked = [], checks = []
page.setDefaultTimeout(15000)
expect.setDefaultOptions?.({ timeout: 15000 })
page.on('pageerror', error => errors.push(error.stack || error.message))
await context.routeWebSocket('**/*', socket => socket.close())
await context.route('**/*', route => {
  const request = route.request(), url = new URL(request.url()), pathname = url.pathname
  const reply = data => route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) })
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) return route.abort()
  if (pathname === '/attendance-views-fixture') return route.fulfill({ contentType: 'text/html', body: html })
  if (!pathname.startsWith('/api/')) return url.origin === origin ? route.continue() : route.abort()
  if (pathname === '/api/auth/me') return reply({ id: 1, displayName: 'Synthetic admin', permissions: ['attendance.manage'], roles: ['client_admin'], isActive: true })
  if (pathname === '/api/leave-attendance/attendance/manual-locations' && request.method() === 'GET') return reply(manual)
  if (pathname.startsWith('/api/leave-attendance/attendance/manual-locations') && request.method() === 'POST') {
    const payload = request.postDataJSON()
    assert.equal(payload.clientId, 7); assert.equal(payload.month, '2026-12'); assert.equal(payload.revision, manual.document.revision)
    if (pathname.endsWith('/preview')) {
      const ids = [...new Set(payload.rows.map(row => row.employeeId))]
      return reply({ reviewHash: 'synthetic-review-' + manual.document.revision, rows: payload.rows, policyDays, totals: ids.map(employeeId => {
        const parts = payload.rows.filter(row => row.employeeId === employeeId)
        let presentDays = 0, payableDays = 0, complete = true
        for (let day = 1; day <= 31; day++) {
          const owner = parts.filter(row => row.days[day] && row.days[day] !== 'N/A')
          if (!owner.length) complete = false
          for (const row of owner) {
            const policy = policyDays.find(item => item.employeeId === employeeId && item.day === day && item.status === row.days[day])
            presentDays += policy ? policy.present : row.days[day] === 'P' ? 1 : row.days[day] === 'HD' ? .5 : 0
            payableDays += policy ? policy.payable : row.days[day] === 'P' ? 1 : row.days[day] === 'HD' ? .5 : 0
          }
        }
        return { employeeId, payrollDivisor: parts[0].payrollDivisor, presentDays, payableDays, complete }
      }) })
    }
    assert.equal(payload.reviewHash, 'synthetic-review-' + manual.document.revision)
    const ids = new Set(payload.rows.map(row => row.employeeId))
    manual = { ...manual, document: { ...manual.document, revision: manual.document.revision + 1, rows: [...manual.document.rows.filter(row => !ids.has(row.employeeId)), ...payload.rows] } }
    saves.push(payload); return reply(manual)
  }
  if (pathname === '/api/leave-attendance/attendance/monthly') return reply(monthly)
  if (pathname === '/api/leave-attendance/attendance/approval') return reply({ enabled: false, rows: [] })
  if (pathname === '/api/leave-attendance/attendance/context') return reply({ settings: { checkInTime: '09:00:00', checkOutTime: '18:00:00', minimumHoursForHalfDay: 4, minimumHoursForFullDay: 8, maximumHoursAllowedForFullDay: 12, rules: { allowManualHalfDay: true } }, preferences: { workLocationId: 0, workWeek: 'Sunday off', attendanceCycleStartDay: 1, attendanceCycleEndDay: 31 }, schedule: { workWeek: 'Sunday off' }, holidays: [], leaveBalances: [] })
  if (pathname.endsWith('/leave-types')) return reply([{ id: 1, code: 'CL', name: 'Casual Leave', isActive: true, type: 'Paid', allowNegativeLeaveBalance: false }])
  if (request.method() !== 'GET') { blocked.push(request.method() + ' ' + pathname); return route.fulfill({ status: 403, body: '{}' }) }
  return reply([])
})
try {
  await page.goto(origin + '/attendance-views-fixture', { waitUntil: 'domcontentloaded' })
  await expect(page.getByRole('tab', { name: /Location calendar/ })).toHaveAttribute('aria-selected', 'true')
  await page.getByPlaceholder('Search employee or location', { exact: true }).fill('TEST1 ')
  // Exact code matching is not assumed by the search; narrow by the unique long name.
  await page.getByPlaceholder('Search employee or location', { exact: true }).fill('deliberately long')
  const grid = page.getByRole('grid', { name: 'Location attendance calendar', exact: true })
  await expect(grid.getByRole('gridcell', { name: '1:10 2026-12-06 WO', exact: true })).toBeVisible()
  await expect(grid.getByRole('gridcell', { name: '1:10 2026-12-08 CL', exact: true })).toBeVisible()
  await expect(grid.getByRole('gridcell', { name: '1:10 2026-12-01 Pending', exact: true })).toBeVisible()
  checks.push('Actual location calendar displays policy WO and approved leave; working dates stay Pending.')
  for (const [width, height] of [[1366, 768], [768, 1024], [390, 844]]) {
    await page.setViewportSize({ width, height })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `No document overflow at ${width}`)
    await expect(page.getByRole('tab', { name: /Location calendar/ })).toBeVisible()
    await expect(page.getByRole('button', { name: /Back to payroll/ })).toBeVisible()
    const bounds = await grid.boundingBox(); assert.ok(bounds?.height >= 140, `Calendar has usable height at ${width}`)
    await page.screenshot({ path: path.join(output, `location-calendar-${width}.png`) })
  }
  await page.setViewportSize({ width: 1366, height: 768 })
  await grid.getByRole('button', { name: 'Select attendance column 2026-12-01', exact: true }).click()
  await expect(grid.getByRole('gridcell', { name: '1:10 2026-12-01 Pending', exact: true })).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('button', { name: /Clear selection/ }).click()
  await page.getByRole('tab', { name: /Monthly inputs/ }).click()
  await expect(page.getByRole('spinbutton').first()).toBeVisible()
  await expect(page.getByRole('columnheader', { name: 'Salary template', exact: true })).toBeVisible()
  await page.screenshot({ path: path.join(output, 'monthly-inputs.png') })
  await page.getByRole('spinbutton').first().fill('30')
  await page.getByRole('spinbutton', { name: 'Synthetic employee with a deliberately long readable name presentDays', exact: true }).fill('19.5')
  await expect(page.getByRole('spinbutton', { name: 'Synthetic employee with a deliberately long readable name payableDays', exact: true })).toHaveValue('19.5')
  await expect(page.getByRole('tab', { name: /Location calendar/ })).toBeDisabled()
  await page.getByTestId('monthly-attendance-review').click()
  const monthlyReview = page.getByRole('dialog').filter({ hasText: 'Review monthly attendance' })
  await expect(monthlyReview).toBeVisible()
  await expect(monthlyReview.getByRole('cell', { name: '10.5', exact: true })).toBeVisible()
  await monthlyReview.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('button', { name: /Cancel edits/ }).click()
  await page.getByRole('tab', { name: /Date calendar/ }).click()
  await expect(page.getByRole('grid', { name: 'Employee attendance calendar', exact: true })).toBeVisible()
  await page.screenshot({ path: path.join(output, 'original-date-calendar.png') })
  checks.push('All three real views retained; Monthly Present fills Payable, review derives fractional LOP, unsaved edits block switching, and the original calendar remains available.')
  // Saved split-location dates use the same source in the flat read-only calendar.
  const splitRows = [10, 20].map((workLocationId, part) => {
    const days = {}, resolvedDays = {}
    for (let day = 1; day <= 31; day++) {
      const owns = part === 0 ? day <= 15 : day > 15, off = [5, 6, 12, 13, 19, 20, 26, 27].includes(day)
      days[day] = !owns ? 'N/A' : off ? 'WO' : 'P'
      if (owns && off) resolvedDays[day] = { employeeId: 1, day, status: 'WO', present: 0, payable: 1, pending: false, reason: 'Saved paid weekly off' }
    }
    return { employeeId: 1, workLocationId, payrollDivisor: 31, days, resolvedDays }
  })
  manual = { ...manual, document: { ...manual.document, revision: 1, rows: splitRows } }
  Object.assign(monthly[0], { presentDays: 23, payableDays: 31, lopDays: 0 })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('tab', { name: /Date calendar/ }).click()
  const savedGrid = page.getByRole('grid', { name: 'Employee attendance calendar', exact: true })
  const savedIdentity = savedGrid.getByRole('rowheader').filter({ hasText: employees[0].employeeName })
  await expect(savedIdentity).toContainText('Miss 0'); await expect(savedIdentity).toContainText('Pay 31.0'); await expect(savedIdentity).toContainText('Ready')
  await expect(savedGrid.getByRole('gridcell', { name: '1 2026-12-05 WO', exact: true })).toContainText('Paid')
  await expect(savedGrid.getByRole('gridcell', { name: '1 2026-12-01 P', exact: true })).toHaveAttribute('aria-disabled', 'true')
  for (const [width, height] of [[1366, 768], [768, 1024], [390, 844]]) {
    await page.setViewportSize({ width, height })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `Saved Date calendar has no document overflow at ${width}`)
    await expect(page.getByRole('button', { name: /Location calendar/ }).last()).toBeVisible()
    const savedFirstDate = savedGrid.getByRole('gridcell', { name: '1 2026-12-01 P', exact: true })
    await savedFirstDate.scrollIntoViewIfNeeded(); await expect(savedFirstDate).toBeInViewport()
    await expect(savedIdentity.locator('strong')).toBeInViewport()
    await page.screenshot({ path: path.join(output, `saved-location-date-calendar-${width}.png`) })
  }
  checks.push('Saved December split attendance is projected without a write: 23 Present / 31 Payable / Miss 0, paid weekly offs and location-owned read-only dates; desktop/tablet/mobile remain contained.')
  assert.deepEqual(blocked, []); assert.deepEqual(errors, []); assert.equal(saves.length, 0)
  fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ checks, unexpectedWrites: blocked, pageErrors: errors, serviceWrites: saves.length }, null, 2))
  for (const name of ['failure.json', 'failure.png']) { const obsolete = path.join(output, name); if (fs.existsSync(obsolete)) fs.unlinkSync(obsolete) }
  console.log(JSON.stringify({ checks, screenshots: output, serviceWrites: saves.length }, null, 2))
} catch (error) {
  fs.writeFileSync(path.join(output, 'failure.json'), JSON.stringify({ message: String(error), errors, blocked, body: await page.locator('body').innerText().catch(() => '') }, null, 2))
  await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {})
  throw error
} finally {
  await browser.close()
  fs.unlinkSync(fixturePath)
}
