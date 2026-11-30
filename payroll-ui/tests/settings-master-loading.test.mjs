import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const read = file => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
const compile = source => ts.transpileModule(source.replaceAll('import.meta.env', '({ VITE_API_URL: "", DEV: false })'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText
function evaluate(file, imports = {}) {
  const exports = {}
  new Function('exports', 'require', compile(read(file)))(exports, name => {
    assert.ok(name in imports, `Missing dependency ${name}`)
    return imports[name]
  })
  return exports
}

const source = read('pages/SettingsPage.tsx')
const ast = ts.createSourceFile('SettingsPage.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const page = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'SettingsPage')
const load = page.body.statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations])
  .find(node => ts.isIdentifier(node.name) && node.name.text === 'load')
const loadCode = compile(`const ${load.getText(ast)};`)
const gate = page.body.statements.find(node => ts.isIfStatement(node) && node.expression.getText(ast).includes('loadedScope !== dataScope'))
const gateCode = compile(`export function renderGate(managesOwnData, loadGroup, loadedScope, dataScope, loadError, load, Alert, Button) { ${gate.getText(ast)}; return null }`)
const gateExports = {}
new Function('exports', 'require', gateCode)(gateExports, name => { assert.equal(name, 'react/jsx-runtime'); return jsx })
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
const clients = [{ id: 51, name: 'Synthetic client', isActive: true }]
const locations = [{ id: 137, clientId: 51, name: 'Synthetic location', isActive: true }]

function fixture() {
  const original = { window: globalThis.window, sessionStorage: globalThis.sessionStorage, localStorage: globalThis.localStorage, fetch: globalThis.fetch }
  globalThis.window = { location: { origin: 'https://synthetic.invalid' }, setTimeout, clearTimeout, dispatchEvent() {} }
  const storage = new Map()
  globalThis.sessionStorage = globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) }
  const access = evaluate('utils/clientAccess.ts')
  const scope = evaluate('services/clientRequestScope.ts', { '../utils/clientAccess': access })
  const api = evaluate('services/apiClient.ts', {
    '../components/ToastProvider': { toast: { error() {}, success() {} } },
    './apiBaseUrl': { resolveRuntimeApiBase: () => '' },
    './recruitmentDeleteFeedback': { recruitmentDeleteActions: () => [] },
    './clientRequestScope': scope,
    '../utils/httpErrorMessage': evaluate('utils/httpErrorMessage.ts'),
    '../utils/apiTransportFeedback': evaluate('utils/apiTransportFeedback.ts'),
  })
  const settings = evaluate('services/settingsService.ts', { './apiClient': api })
  const payroll = evaluate('services/payrollService.ts', { './apiClient': api, './clientRequestScope': scope, '../utils/payrollAdjustmentIdentity': {} })
  const h = { requests: [], state: { scope: '', error: '', locations: [], clients: [] }, version: { current: 0 }, scope, settings, payroll }
  globalThis.fetch = async (path, options) => {
    h.requests.push({ path, options })
    const response = h.respond?.(path, options)
    if (response !== undefined) return response
    return Response.json(path.startsWith('/api/clients') ? clients
      : path === '/api/work-locations' ? locations
      : path === '/api/setup' ? { tax: {}, schedule: {}, statutory: {} }
      : path === '/api/organization' || path === '/api/client-billing/module' ? {}
      : path === '/api/client-billing/advanced' ? { headers: [], lines: [] } : [])
  }
  h.load = (overrides = {}) => {
    const context = {
      ...api, ...settings, ...payroll,
      ...evaluate('utils/workspaceAccess.ts'),
      tab: 'Work Locations', managesOwnData: false, clientScopedAdmin: false, dataScope: 'General:51', loadVersion: h.version,
      session: { user: { id: 1, permissions: ['settings.manage'] } },
      settingsSetup0: {}, setup0: { tax: {}, schedule: {}, statutory: {} }, org0: {}, location0: {}, drop0: {}, billing0: {}, normalizeComponentForUi: value => value,
      setLoadError: value => { h.state.error = value }, setLoadedScope: value => { h.state.scope = value },
      setLocations: value => { h.state.locations = value }, setClients: value => { h.state.clients = value },
      getAttendanceGroups: async () => [], setOrg() {}, setSetup() {}, setDrops() {}, setEmployees() {}, setEmployeeReferencesLoaded() {},
      setAttendanceGroups() {}, setBillingEnabled() {}, setBillingAdvancedEnabled() {}, setBillingRows() {}, setBillingAdvancedHeaders() {}, setBillingAdvancedLines() {}, setStructure() {}, setPayslip() {},
      ...overrides,
    }
    return new Function(...Object.keys(context), `${loadCode}\nreturn load;`)(...Object.values(context))()
  }
  h.gate = (retry = () => h.load(), dataScope = 'General:51') => gateExports.renderGate(false, 'General', h.state.scope, dataScope, h.state.error, retry, 'Alert', 'Button')
  h.restore = () => Object.assign(globalThis, original)
  return h
}

test('initial pending settings show loading and genuinely empty successful masters remain empty', async () => {
  const h = fixture(), pending = deferred()
  h.respond = path => path === '/api/work-locations' ? pending.promise : undefined
  try {
    const reading = h.load()
    assert.equal(h.gate().props.role, 'status')
    assert.match(h.gate().props.children, /Loading settings/)
    pending.resolve(Response.json([])); await reading
    assert.equal(h.state.scope, 'General:51'); assert.equal(h.state.error, '')
    assert.deepEqual(h.state.locations, []); assert.equal(h.gate(), null)
    h.respond = path => path.startsWith('/api/clients') || path === '/api/work-locations' ? Response.json([]) : undefined
    await h.load()
    assert.equal(h.state.scope, 'General:51'); assert.equal(h.state.error, '')
    assert.deepEqual(h.state.clients, []); assert.deepEqual(h.state.locations, [])
  } finally { h.restore() }
})

for (const master of ['clients', 'work-locations']) {
  for (const failure of ['http', 'network', 'timeout', 'malformed', 'non-array']) {
    test(`${master} ${failure} failure preserves loaded records, shows Retry and recovers on a fresh read`, async () => {
      const h = fixture()
      try {
        await h.load()
        const previousLocations = h.state.locations, previousClients = h.state.clients
        h.respond = path => {
          if (!(master === 'clients' ? path.startsWith('/api/clients') : path === '/api/work-locations')) return undefined
          if (failure === 'network') throw new TypeError('Failed to fetch')
          if (failure === 'timeout') throw new DOMException('Aborted', 'AbortError')
          return failure === 'http' ? Response.json({ error: 'Synthetic transient read failure.' }, { status: 503 })
            : failure === 'malformed' ? new Response('<html>gateway</html>') : Response.json({ unavailable: true })
        }
        await h.load()
        assert.equal(h.state.scope, ''); assert.ok(h.state.error)
        assert.equal(h.state.locations, previousLocations); assert.equal(h.state.clients, previousClients)
        let retry
        const error = h.gate(() => { retry = h.load() })
        assert.equal(error.type, 'Alert'); assert.equal(error.props.type, 'error'); assert.equal(error.props.message, h.state.error)
        h.respond = undefined
        error.props.action.props.onClick(); await retry
        assert.equal(h.state.scope, 'General:51'); assert.equal(h.state.error, '')
        assert.deepEqual(h.state.locations, locations); assert.equal(h.gate(), null)
      } finally { h.restore() }
    })
  }
}

test('every settings load branch rejects failed required master reads before committing any settings', async t => {
  for (const branch of [
    { name: 'general', context: {} },
    { name: 'client settings', context: { clientScopedAdmin: true, session: { user: { clientId: 51, permissions: ['client.settings.manage'] } } } },
    { name: 'billing only', context: { session: { user: { permissions: ['billing.manage'] } } } },
    { name: 'salary templates', context: { tab: 'Salary Templates' } },
  ]) {
    for (const master of ['clients', 'work-locations']) await t.test(`${branch.name}: ${master}`, async () => {
      const h = fixture(), committed = []
      h.respond = path => (master === 'clients' ? path.startsWith('/api/clients') : path === '/api/work-locations')
        ? Response.json({ error: 'Synthetic denied read.' }, { status: 403 }) : undefined
      try {
        await h.load({ ...branch.context, setSetup: value => committed.push(value) })
        assert.equal(h.state.scope, ''); assert.equal(h.state.error, 'Synthetic denied read.')
        assert.deepEqual(h.state.clients, []); assert.deepEqual(h.state.locations, []); assert.deepEqual(committed, [])
      } finally { h.restore() }
    })
  }
})

for (const lateFailure of [false, true]) test(`a late old-client ${lateFailure ? 'failure' : 'success'} cannot replace the current client records or error state`, async () => {
  const h = fixture(), old = deferred(); let calls = 0
  const user = { id: 1, clientAccessMode: 'Selected', assignedClientIds: [51, 52], permissions: ['client.settings.manage'] }
  h.scope.configureClientRequestScope(user, 51)
  h.respond = (path, options) => path.startsWith('/api/clients') ? Response.json([...clients, { id: 52, name: 'Next client', isActive: true }, { id: 999, isActive: true }])
    : path === '/api/work-locations' ? ++calls === 1 ? old.promise : Response.json([{ ...locations[0], id: 138, clientId: Number(options.headers.get('X-Client-Id')), name: 'Current location' }]) : undefined
  try {
    const first = h.load({ clientScopedAdmin: true, session: { user: { ...user, clientId: 51 } } })
    assert.equal(h.scope.setActiveClientRequestScope(52), true)
    await h.load({ dataScope: 'General:52', clientScopedAdmin: true, session: { user: { ...user, clientId: 52 } } })
    const current = h.state.locations
    old.resolve(lateFailure ? Response.json({ error: 'Old client failure.' }, { status: 503 }) : Response.json(locations)); await first
    assert.equal(h.state.scope, 'General:52'); assert.equal(h.state.error, ''); assert.equal(h.state.locations, current)
    assert.equal(current[0].clientId, 52); assert.deepEqual(h.state.clients.map(client => client.id), [52])
    const headers = h.requests.filter(request => request.path === '/api/work-locations').map(request => request.options.headers.get('X-Client-Id'))
    assert.deepEqual(headers, ['51', '52'])
    const assigned = await h.payroll.getClientsResult(true, true)
    assert.deepEqual(assigned.data.map(client => client.id), [51, 52])
  } finally { h.restore() }
})

test('an abandoned scope never publishes a late master failure', async () => {
  const h = fixture(), pending = deferred()
  h.respond = path => path === '/api/work-locations' ? pending.promise : undefined
  try {
    const reading = h.load(); h.version.current++
    pending.resolve(Response.json({ error: 'Previous scope failure.' }, { status: 503 })); await reading
    assert.equal(h.state.scope, ''); assert.equal(h.state.error, ''); assert.deepEqual(h.state.locations, [])
  } finally { h.restore() }
})
