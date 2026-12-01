// Isolated production UI with an in-memory HTTP fixture. Never uses the user's
// running portal, login, API, employee records or database.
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
const output = path.join(repo, 'outputs/monthly-blur-ui'); await fs.mkdir(output, { recursive: true })
const seed = () => Array.from({ length: 4 }, (_, i) => ({ employeeId: i + 1, employeeCode: `SYN${i + 1}`, employeeName: `Synthetic Employee ${i + 1}`, month: '2026-12', workLocationId: 10,
  workingDays: i === 2 ? 0 : 31, presentDays: i === 2 ? null : 31, payableDays: i === 2 ? 0 : 31, lopDays: 0, sourceType: 'Monthly', remarks: '' }))
const metadata = seed().map(row => ({ ...row, key: `row-${row.employeeId}`, workLocationName: 'Synthetic HQ', payrollDays: 31, employeeTemplateId: 'MAIN', employeeTemplateName: 'Synthetic Main', rulesHash: 'synthetic', lockedPayRunId: row.employeeId === 4 ? 88 : null, issue: '' }))
let rows = seed(), writes = [], rejectNext = false, holdNext = false, held = [], origin = ''
const unknown = [], errors = [], checks = []
const virtual = path.join(ui, '.codex-monthly-blur-fixture.tsx')
const fixture = `import React from'react';import{createRoot}from'react-dom/client';import{ConfigProvider,Button}from'antd';import theme from'./src/theme/hrmsTheme';import Header from'./src/components/layout/AppPageHeader';import Monthly from'./src/components/MonthlyAttendanceInputs';import'./src/index.css';import'./src/OrganizationSetup.css';import'./src/RecruitmentViewport.css';import'./src/components/PayrollLocationFlow.css';import'./src/AppShell.css';import'./src/PageContentScroll.css';document.documentElement.classList.add('portal-shell-mounted');document.body.classList.add('portal-shell-mounted');function App(){return <ConfigProvider theme={theme}><div className="hrms-shell"><aside className="hrms-sidebar"><div className="hrms-sidebar-head">Frevo One</div><nav>Attendance Review</nav></aside><main className="hrms-main"><div className="hrms-topbar"><div>Synthetic workspace</div><div><Button>Account</Button></div><Header title="Attendance Review" icon={null} breadcrumbs={[]} actions={<Button data-testid="header-client">Synthetic client</Button>} workspace="attendance-review"/></div><div className="hrms-content"><div className="hrms-page-body"><section className="payroll-attendance-page"><Monthly clientId={7} metadata={${JSON.stringify(metadata)}} navigationLocationId={0} reviewMonth="2026-12" headerControlsSlot="attendance-review-page-controls" onMessage={()=>{}}/></section></div></div><div id="workspace-page-footer" className="hrms-page-footer"/></main></div></ConfigProvider>}createRoot(document.getElementById('root')).render(<App/>);`
const plugin = { name: 'isolated-monthly-blur', enforce: 'pre', resolveId(id) { if (id === '/.codex-monthly-blur-fixture.tsx') return virtual }, load(id) {
  const clean = id.split('?')[0].replaceAll('\\', '/')
  if (clean === virtual.replaceAll('\\', '/')) return fixture
  if (clean.endsWith('/src/services/apiBaseUrl.ts')) return 'export function resolveRuntimeApiBase(){return window.location.origin}'
}, configureServer(server) { server.middlewares.use(async (req, res, next) => {
  const url = new URL(req.url, origin || 'http://127.0.0.1'), route = url.pathname
  const reply = (value, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
  if (route === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(await server.transformIndexHtml(req.url, '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/.codex-monthly-blur-fixture.tsx"></script></body></html>')) }
  if (!route.startsWith('/api/')) return next()
  if (route === '/api/leave-attendance/attendance/approval' && req.method === 'GET') return reply({ enabled: false, rows: [] })
  if (route === '/api/leave-attendance/attendance/monthly') {
    if (req.method === 'GET') return reply(rows)
    if (req.method === 'POST') {
      let raw = ''; for await (const chunk of req) raw += chunk
      const body = JSON.parse(raw); writes.push(body)
      assert.equal(body.clientId, 7); assert.equal(body.month, '2026-12'); assert.equal(body.rows.length, 1)
      if (rejectNext) { rejectNext = false; return reply({ error: 'Synthetic save failed; keep editing this cell.' }, 400) }
      const respond = () => { rows = rows.map(row => body.rows.find(item => item.employeeId === row.employeeId) || row); reply(rows) }
      if (holdNext) { holdNext = false; held.push(respond); return }
      return respond()
    }
  }
  unknown.push(`${req.method} ${route}`); return reply({ error: 'Unmocked synthetic route' }, 404)
}) } }
const server = await createServer({ root: ui, configFile: false, cacheDir: path.join(output, '.vite-cache'), plugins: [plugin], server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/*'] } }, esbuild: { jsx: 'automatic' } })
await server.listen(); origin = `http://127.0.0.1:${server.httpServer.address().port}`
const browser = await chromium.launch({ headless: true, channel: 'chrome' })
try {
  for (const width of [1366, 390]) {
    rows = seed(); writes = []; held = []; rejectNext = false; holdNext = false
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, reducedMotion: 'reduce' })
    page.setDefaultTimeout(12000); page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => { const url = new URL(route.request().url()); return ['http:', 'https:'].includes(url.protocol) && url.origin !== origin ? route.abort() : route.continue() })
    await page.goto(origin)
    const pay = id => page.getByLabel(`Synthetic Employee ${id} payableDays`, { exact: true })
    await pay(1).waitFor(); await pay(1).fill('2'); await page.waitForTimeout(150); assert.equal(writes.length, 0)
    await pay(1).fill('23'); await page.waitForTimeout(150); assert.equal(writes.length, 0)
    await pay(1).press('Tab'); await page.locator('.ant-tag').filter({ hasText: /^Saved$/ }).first().waitFor()
    assert.equal(writes.length, 1); assert.equal(writes[0].rows[0].payableDays, 23)
    await pay(1).focus(); await pay(1).press('Tab'); await page.waitForTimeout(100); assert.equal(writes.length, 1)
    checks.push(`${width}: typing 2 → 23 makes no request while focused; blur saves 23 once; unchanged blur is a no-op`)

    await pay(1).fill('32'); await pay(1).press('Tab'); await page.getByRole('alert').filter({ hasText: 'Payable days from 0 to 31' }).waitFor()
    assert.equal(writes.length, 1); assert.equal(await pay(1).inputValue(), '32'); assert.equal(await pay(1).getAttribute('aria-invalid'), 'true')
    await page.screenshot({ path: path.join(output, `${width}-inline-validation.png`) })
    rejectNext = true
    await pay(1).fill('21'); await pay(1).press('Tab'); await page.getByRole('alert').filter({ hasText: 'Synthetic save failed' }).waitFor()
    assert.equal(writes.length, 2); assert.equal(await pay(1).inputValue(), '21')
    await pay(1).fill('22'); await page.waitForTimeout(100); assert.equal(writes.length, 2)
    await pay(1).press('Tab'); await page.locator('.ant-tag').filter({ hasText: /^Saved$/ }).first().waitFor(); assert.equal(writes.length, 3)
    checks.push(`${width}: invalid values stay inline without posting; a rejected save keeps text and correction saves on blur`)

    holdNext = true
    await pay(1).fill('24'); await pay(1).press('Tab')
    for (let attempt = 0; !held.length && attempt < 40; attempt++) await page.waitForTimeout(25)
    assert.equal(held.length, 1)
    await pay(1).fill('2'); await pay(1).fill('25'); assert.equal(await pay(1).isDisabled(), false)
    const completed = page.waitForResponse(response => response.url().endsWith('/attendance/monthly') && response.request().method() === 'POST')
    held.shift()(); await completed; await page.waitForTimeout(150)
    assert.equal(await pay(1).inputValue(), '25'); assert.equal(writes.length, 4); assert.equal(await pay(1).evaluate(node => node === document.activeElement), true)
    await pay(1).press('Tab'); await page.locator('.ant-tag').filter({ hasText: /^Saved$/ }).first().waitFor(); assert.equal(writes.length, 5)
    checks.push(`${width}: slow save response preserves newer focused typing; newer value waits for its own blur`)

    await pay(3).fill('20'); await pay(3).press('Tab'); await page.getByRole('alert').filter({ hasText: 'verified Present days' }).waitFor(); assert.equal(writes.length, 5)
    await page.getByLabel('Synthetic Employee 3 presentDays', { exact: true }).fill('20')
    await page.getByLabel('Synthetic Employee 3 presentDays', { exact: true }).press('Tab')
    await page.getByRole('alert').filter({ hasText: 'verified Present days' }).waitFor({ state: 'hidden' })
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.ant-tag')).filter(node => node.textContent === 'Saved').length === 2)
    assert.equal(writes.length, 6); assert.equal(writes[5].rows[0].presentDays, 20); assert.equal(writes[5].rows[0].payableDays, 20)
    assert.equal(await pay(4).isDisabled(), true)
    assert.equal(await page.getByTestId('monthly-attendance-review').count(), 0)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    await page.screenshot({ path: path.join(output, `${width}-saved-cells.png`) })
    checks.push(`${width}: explicit actual presence remains required, Present fills Payable, saved payroll stays read-only, no manual review step`)
    await page.close()
  }
  assert.deepEqual(unknown, []); assert.deepEqual(errors, [])
  await fs.writeFile(path.join(output, 'result.json'), JSON.stringify({ syntheticOnly: true, checks, unknown, errors }, null, 2)); console.log(JSON.stringify({ checks, unknown, errors }, null, 2))
} finally { for (const respond of held) respond(); await browser.close(); await server.close() }
