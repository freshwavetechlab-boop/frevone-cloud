// Isolated synthetic UI fixture: no application restart, database, email or upstream API.
import fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, '../payroll-ui')
const require = createRequire(path.join(root, 'package.json'))
const { createServer } = await import(pathToFileURL(require.resolve('vite')).href)
const runtimeFile = process.env.HRMS_PLAYWRIGHT_RUNTIME || 'C:/Users/APPC0024/Documents/Codex/2026-10-25/task/live-playwright-local/playwright-runtime-paths.json'
const runtime = JSON.parse(await fs.readFile(runtimeFile, 'utf8'))
if (runtime.browserPath) process.env.PLAYWRIGHT_BROWSERS_PATH = runtime.browserPath
const { chromium } = await import(pathToFileURL(runtime.module).href)
const output = path.resolve(here, '../outputs/agentic-offer-setup-ui')
await fs.mkdir(output, { recursive: true })
const entry = path.join(root, '.codex-agentic-offer-fixture.tsx')
const state = { calls: [], imports: 0, pipeline: 0, preview: 0, apply: 0, retryFailed: false }
let origin = ''
const source = `import React from 'react';import{createRoot}from'react-dom/client';import{ConfigProvider,Drawer}from'antd';import Assistant from './src/components/RecruitmentOfferSetupAssistant';import 'antd/dist/reset.css';
const many=new URLSearchParams(location.search).has('many');const rows=many?Array.from({length:60},(_,i)=>({sourceRow:i+2,values:{positionTitle:'Technical Support',jobLocation:'Location '+(Math.floor(i/2)+1),projectName:'Synthetic research project'}})):[{sourceRow:2,values:{positionTitle:'Project Technical Support-III',jobLocation:'Delhi',projectName:'Synthetic research project'}},{sourceRow:3,values:{positionTitle:'Project Technical Support-III',jobLocation:'Delhi',projectName:'Synthetic research project'}}];
function App(){const[done,setDone]=React.useState(false);return <ConfigProvider theme={{token:{colorPrimary:'#754bff',fontFamily:'Arial, sans-serif'}}}><Drawer open title="Employee lists & offer letters" className="document-roster-import is-agentic" width="min(1100px,98vw)" footer={null} closable={false}>{done?<div>Fixture done</div>:<Assistant clientId={55} rows={rows} onImport={async()=>{const r=await fetch('/__fixture/import',{method:'POST'});return(await r.json()).ids}} onCancel={()=>setDone(true)} onDone={()=>setDone(true)}/>}</Drawer></ConfigProvider>}createRoot(document.getElementById('root')).render(<App/>);`
const json = async req => { const chunks = []; for await (const part of req) chunks.push(part); return JSON.parse(Buffer.concat(chunks).toString() || '{}') }
const plugin = { name: 'synthetic-agentic-offer-setup', enforce: 'pre',
  resolveId(id) { if (id === '/.codex-agentic-offer-fixture.tsx') return entry },
  load(id) { const normal = id.split('?')[0].replaceAll('\\', '/'); if (normal === entry.replaceAll('\\', '/')) return source; if (normal.endsWith('/src/services/apiBaseUrl.ts')) return 'export function resolveRuntimeApiBase(){return window.location.origin}' },
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      const url = new URL(req.url, origin || 'http://127.0.0.1'), route = url.pathname
      const reply = (value, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
      try {
        if (route === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(await server.transformIndexHtml(req.url, '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/.codex-agentic-offer-fixture.tsx"></script></body></html>')) }
        if (route === '/__fixture/reset') { state.calls = []; state.imports = 0; state.pipeline = 0; state.preview = 0; state.apply = 0; state.retryFailed = false; return reply({ ok: true }) }
        if (route === '/__fixture/import') { state.imports++; return reply({ ids: new URL(req.headers.referer || origin).searchParams.has('many') ? Array.from({ length: 60 }, (_, index) => 101 + index) : [101, 102] }) }
        if (!route.startsWith('/api/')) return next()
        const body = req.method === 'POST' ? await json(req) : {}
        state.calls.push({ route, body })
        const scenario = new URL(req.headers.referer || origin).searchParams
        if (route.endsWith('/setup/options')) {
          if (scenario.has('optionsFailure')) return reply({ error: 'Synthetic setup service unavailable' }, 503)
          const base = { key: 'support-delhi', sourceRows: [2, 3], rosterIds: [], roleTitle: 'Project Technical Support-III', workLocation: 'Delhi · Synthetic institute with a long location name', project: 'Research delivery and field coordination project with a deliberately long label', candidateCount: 2, suggestedJdName: 'Technical Support-III · Delhi', existingJds: [] }
          return reply({ clientName: 'Synthetic Research Client', pipelines: scenario.has('existing') ? [{ id: 1, clientId: 55, name: 'Existing hiring journey', versionId: 3, clientName: 'Synthetic Research Client' }] : [], workOrders: [], canCreateHiring: true, canConfigurePipelines: true, warnings: [], groups: scenario.has('many') ? Array.from({ length: 30 }, (_, index) => ({ ...base, key: `group-${index}`, sourceRows: [index * 2 + 2, index * 2 + 3], workLocation: `Location ${index + 1}`, suggestedJdName: `Technical Support · Location ${index + 1}` })) : [base] })
        }
        if (route === '/api/agentic/suggestions') { if (scenario.has('many')) await new Promise(resolve => setTimeout(resolve, 2500)); return reply({ source: 'ai', model: 'Synthetic fixture model', message: '', pipelineNames: ['Research hiring journey'], workOrderNames: ['Imported research team'], groups: scenario.has('many') ? [{ key: 'group-0', jdNames: ['Late AI title'], description: 'Late AI draft', reason: '' }] : [{ key: 'support-delhi', jdNames: ['Research support · Delhi'], description: 'AI draft: coordinate the research activities described by the imported role. Review this draft before accepting.', reason: 'Based on the role and location.' }] }) }
        if (route.endsWith('/setup/pipeline')) { state.pipeline++; return reply({ pipelineId: 1, versionId: 3, name: body.name, warnings: ['Synthetic draft needs its client responsibility bindings reviewed.'] }) }
        if (route.endsWith('/setup/preview')) { state.preview++; return reply({ previewToken: `fixture-proof-${state.preview}`, ready: 1, review: 0, groups: [], warnings: [] }) }
        if (route.endsWith('/setup/apply')) {
          state.apply++
          if (scenario.has('retry') && !state.retryFailed) { state.retryFailed = true; return reply({ error: 'Synthetic setup retry required' }, 503) }
          return reply({ createdGroups: 1, reusedGroups: 0, linkedRows: 2, createdApplications: 2, completedJourneys: 0, groups: [{ key: 'support-delhi', roleTitle: 'Technical Support', status: 'Ready', message: '', publicationStatus: 'Not requested', publicationMessage: '' }], warnings: [] })
        }
        return reply({ error: `Synthetic fixture has no endpoint: ${route}` }, 404)
      } catch (error) { return reply({ error: `Synthetic fixture error: ${error.message}` }, 500) }
    })
  },
}
const server = await createServer({ root, configFile: false, plugins: [plugin], server: { host: '127.0.0.1', port: 0 }, esbuild: { jsx: 'automatic' } })
await server.listen()
origin = `http://127.0.0.1:${server.httpServer.address().port}`
let browser
const checks = [], errors = []
try {
  browser = await chromium.launch({ headless: true })
  for (const viewport of [{ width: 1366, height: 768 }, { width: 768, height: 1024 }, { width: 390, height: 844 }]) {
    state.imports = 0; state.pipeline = 0; state.preview = 0; state.apply = 0
    const page = await browser.newPage({ viewport })
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(origin)
    await page.getByRole('heading', { name: 'This client has no hiring journey yet. How would you like to start?' }).waitFor()
    await page.waitForFunction(() => document.querySelector('.ant-drawer-content-wrapper')?.getBoundingClientRect().right <= innerWidth + 1)
    await page.screenshot({ path: path.join(output, `${viewport.width}-start.png`) })
    assert.equal(state.imports + state.pipeline + state.apply, 0, 'preparing questions performs no writes')
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await page.getByRole('button', { name: 'Other — write your answer', exact: true }).click()
    await page.getByRole('textbox', { name: 'Hiring journey name — your answer' }).fill('Custom research hiring journey')
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await page.getByRole('heading', { name: 'What should we call this JD?' }).waitFor()
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await page.getByRole('spinbutton', { name: 'Openings' }).fill('4')
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await page.getByRole('textbox', { name: 'JD details', exact: true }).waitFor()
    await page.getByRole('button', { name: 'Skip for now' }).click()
    await page.getByRole('heading', { name: 'Ready to save?' }).waitFor()
    const width = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: innerWidth }))
    assert.ok(width.scroll <= width.width, `${viewport.width}px has no page-level horizontal overflow`)
    const save = page.getByRole('button', { name: 'Save profiles and setup' })
    const box = await save.boundingBox()
    assert.ok(box && box.y >= 0 && box.y + box.height <= viewport.height, 'save stays within the viewport')
    await page.screenshot({ path: path.join(output, `${viewport.width}-review.png`) })
    assert.equal(state.imports + state.pipeline + state.apply, 0, 'review is still read-only')
    await save.click()
    await page.getByText('1 groups created · 0 reused · 0 need review', { exact: true }).waitFor()
    assert.equal(state.imports, 1); assert.equal(state.pipeline, 1); assert.equal(state.apply, 1)
    const plan = state.calls.filter(call => call.route.endsWith('/setup/apply')).at(-1).body
    assert.equal(plan.groups[0].openings, 4); assert.equal(plan.groups[0].description, ''); assert.equal(plan.groups[0].publish, false)
    assert.deepEqual(plan.groups[0].sourceRows, [2, 3])
    await page.getByText('Synthetic draft needs its client responsibility bindings reviewed.', { exact: true }).waitFor()
    checks.push(`${viewport.width}x${viewport.height}: one-question flow, custom name, editable openings, skip AI draft, fixed footer and one final save`)
    await page.close()
  }
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  page.on('pageerror', error => errors.push(error.message))
  state.imports = 0; state.pipeline = 0; state.preview = 0; state.apply = 0; state.retryFailed = false
  await page.goto(`${origin}/?optionsFailure=1`)
  await page.getByRole('button', { name: 'Save profiles without hiring setup' }).click()
  await page.getByText('Fixture done', { exact: true }).waitFor()
  assert.equal(state.imports, 1); assert.equal(state.pipeline + state.apply, 0)
  checks.push('setup service failure: explicit profiles-only save continues without any hiring write')
  await page.goto(`${origin}/?many=1&existing=1`)
  await page.getByRole('heading', { name: 'Which work order should these hiring groups belong to?' }).waitFor()
  let steps = 0
  while (await page.getByRole('button', { name: 'Continue', exact: true }).count()) {
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    if (++steps > 4) throw new Error('Bulk group review added repeated per-group questions')
  }
  assert.equal(steps, 3)
  await page.getByRole('heading', { name: 'Ready to save?' }).waitFor()
  await page.getByText('AI suggestions · Synthetic fixture model', { exact: true }).waitFor()
  assert.equal(await page.getByText('Late AI title', { exact: true }).count(), 0, 'accepted bulk defaults stay frozen after late AI')
  const lastGroup = page.getByText('Technical Support · Location 30', { exact: true })
  await lastGroup.scrollIntoViewIfNeeded()
  const lastBox = await lastGroup.boundingBox(), saveBox = await page.getByRole('button', { name: 'Save profiles and setup' }).boundingBox()
  assert.ok(lastBox && lastBox.y >= 0 && lastBox.y + lastBox.height < 768)
  assert.ok(saveBox && saveBox.y >= 0 && saveBox.y + saveBox.height <= 768)
  await page.screenshot({ path: path.join(output, '1366-thirty-groups-review.png') })
  checks.push('30 groups: three questions total with an existing journey, frozen late-AI defaults, final group reachable and save footer fixed')
  assert.deepEqual(errors, [])
  await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({ syntheticOnly: true, checks, errors }, null, 2))
  process.stdout.write(JSON.stringify({ output, checks, errors }, null, 2))
} finally { await browser?.close(); await server.close() }
