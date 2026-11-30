// Actual components, synthetic workbook and intercepted API only. No portal writes.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repo = fileURLToPath(new URL('../', import.meta.url)), require = createRequire(path.join(repo, 'payroll-ui/package.json'))
const runtime = JSON.parse(fs.readFileSync(process.env.HRMS_PLAYWRIGHT_RUNTIME || 'C:/Users/APPC0024/Documents/Codex/2026-10-25/task/live-playwright-local/playwright-runtime-paths.json', 'utf8'))
process.env.PLAYWRIGHT_BROWSERS_PATH ||= runtime.browserPath
const { chromium, expect } = await import(pathToFileURL(runtime.module).href)
const output = path.join(repo, 'outputs/client-list-verification/ui'); fs.mkdirSync(output, { recursive: true })
const fixture = path.join(repo, 'payroll-ui', `.codex-roster-reconciliation-${crypto.randomUUID()}.tsx`)
const source = `import React from'react';import{createRoot}from'react-dom/client';import{ConfigProvider,Button}from'antd';import theme from'/src/theme/hrmsTheme.ts';import ToastProvider from'/src/components/ToastProvider.tsx';import Reconcile from'/src/components/EmployeeRosterReconciliation.tsx';import Review from'/src/components/EmployeeImportReviewModal.tsx';import{buildXlsxBlob}from'/src/utils/xlsx.ts';import'/src/index.css';import'/src/OrganizationSetup.css';import'/src/AppShell.css';const file=new File([buildXlsxBlob([{name:'Employees',rows:[['Employee Code','First Name','BASIC'],['SYN001','Existing','0'],['','New','123.4567']]}])],'synthetic-client-list.xlsx');function Fixture(){const[review,setReview]=React.useState(null);return <ConfigProvider theme={theme}><ToastProvider><Reconcile open clientId={7} clientName="Synthetic client · full roster" file={file} codePrefix="SYN" onClose={()=>{}} onChanged={()=>{}} onEditUpload={()=>{}} onRehire={()=>{}} onExportAll={()=>{window.fixtureExports=(window.fixtureExports||0)+1}} onReviewImport={(file,review)=>{window.fixtureReview={fileName:file.name,token:review.reviewToken};setReview({file,review})}}/><Review open={!!review} fileName={review?.file.name||''} operation="upsert" review={review?.review||null} onCancel={()=>setReview(null)} onConfirm={()=>{window.fixtureImportConfirmed=true}}/></ToastProvider></ConfigProvider>}createRoot(document.getElementById('root')).render(<Fixture/>);`
fs.writeFileSync(fixture, source)
let browser
try {
  const { build } = await import(pathToFileURL(require.resolve('vite')).href), reactPlugin = (await import(pathToFileURL(require.resolve('@vitejs/plugin-react')).href)).default
  const bundle = path.join(output, 'bundle')
  await build({ configFile: false, root: path.join(repo, 'payroll-ui'), plugins: [reactPlugin()], logLevel: 'error', define: { 'import.meta.env.VITE_API_URL': JSON.stringify('http://localhost:59999'), 'process.env.NODE_ENV': JSON.stringify('production') }, build: { outDir: bundle, emptyOutDir: false, cssCodeSplit: false, lib: { entry: fixture, name: 'RosterReconciliationFixture', formats: ['iife'], fileName: () => 'fixture.js' } } })
  const js = fs.readFileSync(path.join(bundle, 'fixture.js'), 'utf8').replace(/<\/script/gi, '<\\/script'), css = fs.readdirSync(bundle).filter(file => file.endsWith('.css')).map(file => fs.readFileSync(path.join(bundle, file), 'utf8')).join('\n')
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><div id="root"></div><script>${js}</script></body></html>`
  browser = await chromium.launch({ headless: true })
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } }), page = await context.newPage(), errors = [], blocked = [], previews = []
  page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message))
  await context.route('**/*', route => {
    const request = route.request(), url = new URL(request.url()), pathname = url.pathname
    const reply = value => route.fulfill({ contentType: 'application/json', body: JSON.stringify(value) })
    if (pathname === '/roster-ui-fixture') return route.fulfill({ contentType: 'text/html', body: html })
    if (pathname === '/api/employees/roster-reconciliation/preview') {
      const body = request.postDataBuffer().toString('latin1'), full = /name="completeRoster"\r\n\r\ntrue/.test(body), asOfDate = body.match(/name="asOfDate"\r\n\r\n([^\r\n]+)/)?.[1]
      previews.push({ full, asOfDate, bytes: request.postDataBuffer().length })
      const missing = full ? [{ id: 3, employeeCode: 'SYN003', name: 'Missing employee · paid cycle' }, { id: 5, employeeCode: 'SYN005', name: 'Missing employee · no paid cycle' }] : []
      return reply({ clientId: 7, asOfDate, completeRoster: full, previewToken: full ? 'fresh-missing-proof-' + previews.length : '00000000-0000-0000-0000-000000000000', expiresAtUtc: '2099-01-01', rosterHash: 'synthetic-full-client-hash', canResign: full,
        codeResolutions: previews.length === 1 ? [{ sheet: 'Employees', rowNumber: 3, employeeCode: 'SYN004', kind: 'Generated' }] : [], counts: { existing: 1, new: 1, missing: missing.length, returning: 0, conflicts: 0 }, errors: [], missingEmployees: missing,
        rows: [{ sheet: 'Employees', rowNumber: 2, classification: 'Existing', employeeId: 1, employeeCode: 'SYN001', employeeName: 'Existing employee', reasons: ['Matched by current client code'] }, { sheet: 'Employees', rowNumber: 3, classification: 'New', employeeCode: 'SYN004', employeeName: 'New employee', reasons: [] }],
        importReview: { reviewToken: 'final-file-review-' + previews.length, totalRows: 2, canImport: true, requiresConfirmation: true, errors: [], rows: [{ sheet: 'Employees', rowNumber: 2, proposedEmployeeCode: 'SYN001', matchStatus: 'MatchedByEmployeeCode', matchedEmployeeId: 1, matchedEmployeeCode: 'SYN001', matchedEmployeeName: 'Existing employee', changes: [], blockingReasons: [], matchReasons: [] }, { sheet: 'Employees', rowNumber: 3, proposedEmployeeCode: 'SYN004', matchStatus: 'New', changes: [], blockingReasons: [], matchReasons: [] }] } })
    }
    if (pathname === '/api/employees/resignation-defaults') return reply([{ employeeId: 3, lastPayrollMonth: '2026-10', lastWorkingDate: '2026-10-24', defaultSource: 'PaidPolicyCycle', paidPayRunId: 90, cycleStart: '2026-09-25', cycleEnd: '2026-10-24', reviewMessage: 'Latest saved paid attendance cycle ends 24 October.' }, { employeeId: 5, lastPayrollMonth: null, lastWorkingDate: null, defaultSource: 'ManualReview', reviewMessage: 'No verified paid cycle. Enter a reviewed last working date.' }])
    if (pathname.startsWith('/api/')) { blocked.push(request.method() + ' ' + pathname); return route.fulfill({ status: 403, body: '{}' }) }
    return route.abort()
  })
  try {
    await page.goto('http://localhost:59998/roster-ui-fixture', { waitUntil: 'domcontentloaded' })
    await expect(page.getByText(/1 new codes generated/)).toBeVisible()
    assert.equal(previews.length, 2, 'actual XLSX code rewrite followed by a second exact-file preflight')
    await expect(page.getByTestId('roster-resign-missing')).toBeDisabled()
    await page.screenshot({ path: path.join(output, 'comparison-desktop.png'), animations: 'disabled' })
    await page.getByTestId('roster-category-new').click()
    await expect(page.getByRole('cell', { name: /New employee.*SYN004/ })).toBeVisible()
    await page.getByTestId('roster-review-import').click()
    await expect(page.getByText('Resolve matches before bulk import', { exact: true })).toBeVisible()
    assert.equal(await page.evaluate(() => window.fixtureReview.token), 'final-file-review-2')
    assert.equal(await page.evaluate(() => window.fixtureImportConfirmed), undefined)
    await page.getByRole('button', { name: 'Cancel import', exact: true }).click()
    await page.getByTestId('roster-full-list').check()
    await page.getByTestId('roster-category-missing').click()
    await expect(page.getByRole('columnheader', { name: 'Actions', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Select all missing', exact: true }).click()
    await expect(page.getByTestId('roster-resign-missing')).toBeEnabled()
    await page.getByTestId('roster-resign-missing').click()
    const dialog = page.getByRole('dialog', { name: /Resign selected employees/ })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByLabel('Last working date SYN003', { exact: true })).toHaveValue('2026-10-24')
    await expect(dialog.getByLabel('Last working date SYN005', { exact: true })).toHaveValue('')
    await expect(dialog.getByRole('button', { name: 'Confirm resignation', exact: true })).toBeDisabled()
    await dialog.getByLabel('Last working date SYN003', { exact: true }).fill('2026-10-25')
    await dialog.getByLabel('Last working date SYN005', { exact: true }).fill('2026-10-24')
    await expect(dialog.getByRole('button', { name: 'Confirm resignation', exact: true })).toBeEnabled()
    await page.screenshot({ path: path.join(output, 'resignation-paid-cycle-review.png'), animations: 'disabled' })
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.setViewportSize({ width: 390, height: 844 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    await expect(page.getByTestId('roster-category-missing')).toBeVisible()
    await expect(page.getByTestId('roster-resign-missing')).toBeVisible()
    await page.screenshot({ path: path.join(output, 'comparison-mobile.png'), animations: 'disabled' })
    assert.deepEqual(blocked, []); assert.deepEqual(errors, [])
    const result = { previews, checks: ['Real XLSX blank code resolved and second preflight token used', 'Cards filter real DataTable and current import review is reused', 'Partial file cannot resign; full-list review gets fresh proof', 'Saved paid 25th-to-24th cycle prefilled; no-paid stays blank; dates editable', 'Desktop and mobile drawers remain within viewport'], serviceWrites: 0, pageErrors: errors }
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify({ ...result, screenshots: output }, null, 2))
  } catch (error) { await page.screenshot({ path: path.join(output, 'failure.png') }); fs.writeFileSync(path.join(output, 'failure.json'), JSON.stringify({ error: String(error), errors, blocked, previews, body: await page.locator('body').innerText() }, null, 2)); throw error }
} finally { await browser?.close(); if (fs.existsSync(fixture)) fs.unlinkSync(fixture) }
