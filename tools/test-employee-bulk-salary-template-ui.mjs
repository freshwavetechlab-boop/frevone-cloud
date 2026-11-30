// Isolated actual mapper UI: synthetic inputs, no portal requests or writes.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
const repo = fileURLToPath(new URL('../', import.meta.url)), require = createRequire(path.join(repo, 'payroll-ui/package.json'))
const runtime = JSON.parse(fs.readFileSync(process.env.HRMS_PLAYWRIGHT_RUNTIME || 'C:/Users/APPC0024/Documents/Codex/2026-10-25/task/live-playwright-local/playwright-runtime-paths.json', 'utf8'))
process.env.PLAYWRIGHT_BROWSERS_PATH ||= runtime.browserPath
const { chromium, expect } = await import(pathToFileURL(runtime.module).href)
const output = path.join(repo, 'outputs/client-list-verification/salary-template-intake-ui'); fs.mkdirSync(output, { recursive: true })
const fixture = path.join(repo, 'payroll-ui', `.codex-salary-intake-${crypto.randomUUID()}.tsx`)
fs.writeFileSync(fixture, `import React from'react';import{createRoot}from'react-dom/client';import{ConfigProvider}from'antd';import theme from'/src/theme/hrmsTheme.ts';import Mapper from'/src/components/SmartBulkUploadMapper.tsx';import ToastProvider from'/src/components/ToastProvider.tsx';import{employeeImportDefinition,emptyEmployeeFields}from'/src/utils/employeeFields.ts';import'/src/index.css';import'/src/OrganizationSetup.css';import'/src/AppShell.css';const which=new URLSearchParams(location.search).get('case'),ready=which==='ready',loading=which==='loading',update=which==='update';const components=[{id:'11',code:'BASIC',name:'Basic',active:true,calculationType:'Fixed Amount',value:'0'},{id:'12',code:'HRA',name:'HRA',active:true,calculationType:'Formula',formula:'BASIC * 10%'},{id:'13',code:'DAILY',name:'Daily wages',active:true,calculationType:'Daily Rate',value:'0'}];const template={id:'101',name:'Synthetic Main',clientId:'7',active:true,lines:components.map(c=>({componentId:c.id}))};createRoot(document.getElementById('root')).render(<ConfigProvider theme={theme}><ToastProvider><Mapper open clientId={7} clientCode="SYN" definition={employeeImportDefinition(emptyEmployeeFields)} initialOperation={update?'update':'insert'} salaryTemplates={ready?[template]:[]} initialSalaryTemplateId={ready?'101':undefined} salaryComponents={components} salaryLoading={loading} onCancel={()=>{}} onCreateSalaryTemplate={()=>{window.fixtureSetupRoute='/settings/salary-templates?clientId=7'}} onPrepared={()=>{window.fixturePrepared=true}} onTemplateFile={(file,operation,context)=>{window.fixtureTemplate={fileName:file.name,operation,context}}} onDownloadTemplate={(operation,fields,templateId)=>{window.fixtureDownload={operation,fields,templateId}}}/></ToastProvider></ConfigProvider>);`)
let browser
try {
  const { build } = await import(pathToFileURL(require.resolve('vite')).href), reactPlugin = (await import(pathToFileURL(require.resolve('@vitejs/plugin-react')).href)).default, bundle = path.join(output, 'bundle')
  await build({ configFile: false, root: path.join(repo, 'payroll-ui'), plugins: [reactPlugin()], logLevel: 'error', define: { 'import.meta.env.VITE_API_URL': JSON.stringify('http://localhost:59999'), 'process.env.NODE_ENV': JSON.stringify('production') }, build: { outDir: bundle, emptyOutDir: false, cssCodeSplit: false, lib: { entry: fixture, name: 'EmployeeSalaryIntakeFixture', formats: ['iife'], fileName: () => 'fixture.js' } } })
  const js = fs.readFileSync(path.join(bundle, 'fixture.js'), 'utf8').replace(/<\/script/gi, '<\\/script'), css = fs.readdirSync(bundle).filter(file => file.endsWith('.css')).map(file => fs.readFileSync(path.join(bundle, file), 'utf8')).join('\n')
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><div id="root"></div><script>${js}</script></body></html>`
  browser = await chromium.launch({ headless: true })
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } }), page = await context.newPage(), errors = [], blocked = [], checks = []
  page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message))
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/salary-intake-fixture') return route.fulfill({ contentType: 'text/html', body: html })
    if (url.pathname.startsWith('/api/')) blocked.push(route.request().method() + ' ' + url.pathname)
    return route.abort()
  })
  try {
    await page.goto('http://localhost:59998/salary-intake-fixture?case=missing', { waitUntil: 'domcontentloaded' })
    await expect(page.getByText('Kindly add salary template first', { exact: true })).toBeVisible()
    await expect(page.getByTestId('smart-bulk-file-input')).toBeDisabled()
    await expect(page.getByTestId('smart-bulk-continue')).toBeDisabled()
    await page.getByTestId('smart-bulk-create-salary-template').click()
    assert.equal(await page.evaluate(() => window.fixtureSetupRoute), '/settings/salary-templates?clientId=7')
    await page.getByRole('tab', { name: /Use HRMS template/ }).click()
    await expect(page.getByTestId('smart-bulk-template-file-input')).toBeDisabled()
    await expect(page.getByTestId('smart-bulk-selective-template-download')).toBeDisabled()
    await page.screenshot({ path: path.join(output, 'salary-required-desktop.png'), animations: 'disabled' })
    checks.push('No salary template blocks both upload modes and download; setup handoff retains client scope.')
    await page.goto('http://localhost:59998/salary-intake-fixture?case=loading', { waitUntil: 'domcontentloaded' })
    await expect(page.getByText('Loading this client’s salary templates…', { exact: true })).toBeVisible()
    await expect(page.getByText('Kindly add salary template first', { exact: true })).toHaveCount(0)
    await page.goto('http://localhost:59998/salary-intake-fixture?case=update', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('smart-bulk-file-input')).toBeEnabled()
    checks.push('Loading is distinct from missing configuration; profile-only Update stays enabled without a template.')
    await page.goto('http://localhost:59998/salary-intake-fixture?case=ready', { waitUntil: 'domcontentloaded' })
    await page.getByRole('tab', { name: /Use HRMS template/ }).click()
    await page.getByTestId('smart-bulk-selective-template-download').click()
    const download = await page.evaluate(() => window.fixtureDownload)
    assert.equal(download.templateId, '101'); assert.ok(download.fields.includes('SALARY_INPUT:11')); assert.ok(download.fields.includes('SALARY_INPUT:13')); assert.equal(download.fields.includes('SALARY_INPUT:12'), false)
    await expect(page.getByRole('combobox', { name: 'Salary template for mapping', exact: true })).toBeVisible()
    await expect(page.getByLabel('Salary effective from')).toBeVisible()
    await page.getByTestId('smart-bulk-template-file-input').setInputFiles({ name: 'filled-employee-template.csv', mimeType: 'text/csv', buffer: Buffer.from('Employee Code,First Name\nSYN001,Synthetic') })
    await expect(page.getByTestId('smart-bulk-template-continue')).toBeDisabled()
    await page.getByLabel('Salary effective from').fill('2026-10-01')
    await page.getByTestId('smart-bulk-template-continue').click()
    assert.deepEqual(await page.evaluate(() => window.fixtureTemplate.context), { templateId: '101', effectiveFrom: '2026-10-01' })
    await page.screenshot({ path: path.join(output, 'salary-fields-desktop.png'), animations: 'disabled' })
    const fieldsPicker = page.locator('.smart-bulk-template-panel .ant-select')
    await fieldsPicker.locator('.ant-select-selector').click()
    await fieldsPicker.getByRole('combobox').fill('Basic')
    await expect(page.locator('.ant-select-item-option').filter({ hasText: /Basic.*Monthly amount/ })).toBeVisible()
    await page.screenshot({ path: path.join(output, 'salary-component-field-option.png'), animations: 'disabled' })
    await fieldsPicker.getByRole('combobox').press('Escape')
    for (const [width, height] of [[768, 1024], [390, 844]]) {
      await page.setViewportSize({ width, height })
      await expect(page.getByTestId('smart-bulk-template-continue')).toBeVisible()
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `No document overflow at ${width}`)
      await page.getByTestId('smart-bulk-selective-template-download').scrollIntoViewIfNeeded()
      await expect(page.getByTestId('smart-bulk-selective-template-download')).toBeVisible()
      await page.screenshot({ path: path.join(output, `salary-fields-${width}.png`), animations: 'disabled' })
    }
    checks.push('Selected Main controls HRMS template fields and exact download ID; monthly/daily inputs included, formula-only HRA excluded; reviewed context passes on upload.')
    assert.deepEqual(blocked, []); assert.deepEqual(errors, [])
    const result = { checks, download, serviceWrites: 0, pageErrors: errors, blockedRequests: blocked }
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify({ ...result, screenshots: output }, null, 2))
  } catch (error) { await page.screenshot({ path: path.join(output, 'failure.png'), animations: 'disabled' }); fs.writeFileSync(path.join(output, 'failure.json'), JSON.stringify({ error: String(error), errors, blocked, body: await page.locator('body').innerText() }, null, 2)); throw error }
} finally { await browser?.close(); if (fs.existsSync(fixture)) fs.unlinkSync(fixture) }
