// Offline geometry check: actual header/navigation/Ant Design markup and styles,
// with representative toolbars. No API, portal data, service or browser session.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const repo = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(path.join(repo, 'payroll-ui/package.json'))
const ts = require('typescript'), React = require('react'), { renderToStaticMarkup } = require('react-dom/server')
const { Button, Input, Select } = require('antd'), icons = require('@ant-design/icons')
const { StyleProvider, createCache, extractStyle } = require('@ant-design/cssinjs')
const h = React.createElement
const compile = file => ts.transpileModule(fs.readFileSync(path.join(repo, 'payroll-ui/src', file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const load = file => { const exports = {}; new Function('exports', 'require', compile(file))(exports, name => name === './layout/AppPageHeader' ? header : require(name)); return exports }
const header = load('components/layout/AppPageHeader.tsx'), Navigation = load('components/AttendancePayrollNavigation.tsx').default
const css = ['index.css', 'OrganizationSetup.css', 'AppShell.css', 'components/PayrollLocationFlow.css'].map(file => fs.readFileSync(path.join(repo, 'payroll-ui/src', file), 'utf8')).join('\n')
const runtime = JSON.parse(fs.readFileSync(process.env.HRMS_PLAYWRIGHT_RUNTIME || 'C:/Users/APPC0024/Documents/Codex/2026-10-25/task/live-playwright-local/playwright-runtime-paths.json', 'utf8'))
process.env.PLAYWRIGHT_BROWSERS_PATH ||= runtime.browserPath
const { chromium } = await import(pathToFileURL(runtime.module).href)
const output = path.join(repo, 'outputs/attendance-header-layout-ui'); fs.mkdirSync(output, { recursive: true })

function fixture(view) {
  const cache = createCache(), render = node => renderToStaticMarkup(h(StyleProvider, { cache }, node))
  const field = (kind, caption, child) => h('label', { className: `attendance-review-field attendance-review-${kind}` }, h('span', null, caption), child)
  const policy = field('policy', 'Attendance policy', h(Select, { 'aria-label': 'Attendance policy', value: 1, options: [{ value: 1, label: 'NHIDCL October 2026 / saved attendance policy with a long name' }] }))
  const location = field('location', 'Work location', h(Select, { 'aria-label': 'Work location', value: 0, options: [{ value: 0, label: 'All work locations' }] }))
  const month = field('month', 'Payroll month', [h(Input, { key: 'month', 'aria-label': 'Payroll month', type: 'month', value: '2026-10', readOnly: true }), view === 'Date calendar' && h('small', { key: 'cycle' }, '01 Oct–31 Oct 2026')])
  const views = h('div', { className: 'attendance-views' }, h('div', { role: 'tablist', 'aria-label': 'Attendance views', className: 'attendance-view-tabs' }, h('span', null, 'Views'), ...['Monthly inputs', 'Date calendar', 'Location calendar'].map(name => h(Button, { key: name, role: 'tab', 'aria-selected': name === view }, name))))
  const refresh = h(Button, { className: 'attendance-review-refresh', 'aria-label': 'Refresh review', title: 'Refresh review', icon: h(icons.ReloadOutlined) }, 'Refresh review')
  const actions = view === 'Date calendar' ? null : h('div', { className: 'attendance-review-actions' },
    h(Button, { icon: h(icons.DownloadOutlined) }, 'Download template'), h(Button, { className: 'attendance-file-action', icon: h(icons.UploadOutlined) }, 'Upload & review'),
    view === 'Location calendar' && h(Button, { icon: h(icons.PlusOutlined) }, 'Add employees / location'), h(Button, { type: 'primary', icon: h(icons.CheckOutlined) }, 'Review changes (0)'), h(Button, { disabled: true, icon: h(icons.UndoOutlined) }, 'Cancel edits'))
  const controls = h('div', { className: 'attendance-review-toolbar' }, h('div', { className: 'attendance-review-controls' }, policy, location, month, refresh, views), actions)
  const client = h('label', { className: 'attendance-review-client' }, h('span', null, 'Client'), h(Select, { 'aria-label': 'Client', className: 'app-search-select', value: 7, options: [{ value: 7, label: 'NHIDCL · 296 employees' }] }))
  let heading = render(h(header.default, { workspace: 'attendance-review', title: 'Attendance Review', description: '', icon: h(icons.CalendarOutlined), breadcrumbs: [{ title: 'Leave & Attendance' }, { title: 'Attendance Review' }], actions: client }))
  const nav = render(h(Navigation, { onNavigate() {}, month: '2026-10', workLocationId: 0, employeeIds: [1, 2], busy: false, hasUnsavedChanges: false, canContinue: true }))
  heading = heading.replace('<span id="attendance-review-navigation-controls"></span>', `<span id="attendance-review-navigation-controls">${nav}</span>`)
    .replace('<span id="attendance-review-page-controls"></span>', `<span id="attendance-review-page-controls">${render(controls)}</span>`)
  const rows = Array.from({ length: 100 }, (_, i) => `<div>Employee ${i + 1} · salary template Main · recorded attendance</div>`).join('')
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${extractStyle(cache)}<style>${css}</style><style>body{margin:0}.fixture-grid{flex:1;min-height:140px;overflow:auto;border:1px solid #e4e8ef}.fixture-grid>div{height:34px;padding:6px 10px;border-bottom:1px solid #edf0f5}.hrms-topbar-left{min-height:35px}.fixture-heading{font-weight:700;color:#075b8f}</style></head><body><div class="hrms-shell"><aside class="hrms-sidebar"><div class="hrms-sidebar-head">Frevo One</div><div class="hrms-sidebar-context">Attendance</div></aside><main class="hrms-main"><div class="hrms-topbar"><div class="hrms-topbar-left">Frevo One HR</div><div class="hrms-topbar-tools">Admin</div>${heading}</div><div class="hrms-content"><div class="hrms-page-body"><section class="pay-runs payroll-attendance-page"><section class="card payroll-location-attendance"><div class="attendance-review-readiness">100 employees · ${view}</div><div class="fixture-grid">${rows}</div></section></section></div></div></main></div></body></html>`
}

const browser = await chromium.launch({ headless: true }), page = await browser.newPage(), checks = []
await page.route('**/*', route => route.abort())
try {
  for (const view of ['Monthly inputs', 'Date calendar', 'Location calendar']) {
    const html = fixture(view)
    for (const [width, height] of [[1366, 768], [768, 1024], [390, 844]]) {
      await page.setViewportSize({ width, height }); await page.setContent(html)
      const result = await page.evaluate(() => {
        const rect = selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height } }
        return { overflow: document.documentElement.scrollWidth > innerWidth + 1, title: rect('h1'), client: rect('.attendance-review-client'), back: rect('.attendance-back-payroll'), next: rect('.attendance-next-payroll'), fields: [...document.querySelectorAll('.attendance-review-controls > label')].map(el => { const r = el.getBoundingClientRect(); return { x: r.x, right: r.right, y: r.y } }), controls: rect('.attendance-review-controls'), grid: rect('.fixture-grid'), header: rect('.hrms-page-header'), backColor: getComputedStyle(document.querySelector('.attendance-back-payroll')).backgroundColor }
      })
      assert.equal(result.overflow, false, `${view} ${width}: document overflow`)
      assert.ok(result.client.bottom <= result.title.y + 2, `${view} ${width}: client stays above title`)
      assert.ok(result.controls.y >= result.title.bottom, `${view} ${width}: controls follow title row`)
      assert.ok(result.back.x >= 0 && result.next.right <= width + 1, `${view} ${width}: navigation remains reachable`)
      assert.equal(result.backColor, 'rgb(117, 76, 255)', `${view} ${width}: purple Back`)
      assert.ok(result.fields.every(field => field.x >= 0 && field.right <= width + 1), `${view} ${width}: fields stay within viewport`)
      if (width > 820) assert.ok(Math.abs(result.back.y - result.next.y) <= 1 && Math.abs(result.title.y + result.title.height / 2 - result.back.y - result.back.height / 2) < 3, `${view} ${width}: title/navigation share a row`)
      else assert.ok(Math.abs(result.back.y - result.next.y) <= 1, `${view} ${width}: Back and Continue stay aligned below the title`)
      assert.ok(result.grid.height >= 140, `${view} ${width}: records remain usable`)
      const previousHeader = result.header.y
      await page.locator('.fixture-grid').evaluate(el => { el.scrollTop = el.scrollHeight })
      assert.equal(await page.locator('.hrms-page-header').evaluate(el => el.getBoundingClientRect().y), previousHeader, 'record scrolling retains header actions')
      await page.screenshot({ path: path.join(output, `${view.toLowerCase().replaceAll(' ', '-')}-${width}.png`) })
      checks.push({ view, width, height, headerHeight: result.header.height, gridHeight: result.grid.height })
    }
  }
  fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ checks, networkAccess: false, serviceWrites: 0 }, null, 2))
  console.log(JSON.stringify({ checks, screenshots: output, serviceWrites: 0 }, null, 2))
} catch (error) {
  await page.screenshot({ path: path.join(output, 'failure.png') })
  throw error
} finally { await browser.close() }
