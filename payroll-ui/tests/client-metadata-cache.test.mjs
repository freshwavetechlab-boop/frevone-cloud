import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const compile = file => ts.transpileModule(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8').replaceAll('import.meta.env', '({})'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const evaluate = (file, dependencies = {}) => { const exports = {}; new Function('exports', 'require', compile(file))(exports, name => dependencies[name] || {}); return exports }
let generation = 1
const metadata = evaluate('services/clientMetadataService.ts', {
  './payrollService': { getClients: async () => [], getEmployeeDirectoryClients: async () => [], clearClientDirectoryCache() {} },
  './clientRequestScope': { clientDirectoryScopeVersion: () => generation },
})
const choices = evaluate('hooks/useClientMetadata.ts', { react: { createContext: value => ({ value }), useContext: context => context.value } })
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const user = (extras = {}) => ({ id: 7, clientId: undefined, permissions: ['employees.view'], roles: [], ...extras })
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

test('one metadata request pair serves concurrent consumers and navigation until expiry', async () => {
  let clock = 0, clients = 0, counts = 0
  const full = deferred(), summary = deferred()
  const cache = metadata.createClientMetadataCache(() => { clients++; return full.promise }, () => { counts++; return summary.promise }, () => clock)
  const pending = Array.from({ length: 30 }, () => cache.load('scope', true)); await flush()
  assert.equal(clients, 1); assert.equal(counts, 1)
  full.resolve([{ id: 9, isActive: true, logoDataUrl: 'uploaded-logo' }]); summary.resolve([{ id: 9, isActive: true, activeEmployeeCount: 104 }])
  const rows = await Promise.all(pending)
  assert.ok(rows.every(row => row === rows[0]))
  assert.deepEqual(rows[0].get(9), { id: 9, logoDataUrl: 'uploaded-logo', activeEmployeeCount: 104 })
  clock = 59_999; await cache.load('scope', true)
  assert.equal(clients, 1); assert.equal(counts, 1)
  clock = 60_001; await cache.load('scope', true)
  assert.equal(clients, 2); assert.equal(counts, 2)
})

test('employee metadata permission checks use grants, preserve scoped access and never request counts for other users', async () => {
  assert.equal(metadata.canReadClientEmployeeCounts(user({ permissions: [], roles: ['super_admin'] })), false)
  assert.equal(metadata.canReadClientEmployeeCounts(user({ permissions: ['settings.manage'] })), false)
  assert.equal(metadata.canReadClientEmployeeCounts(user({ permissions: ['client.users.manage'] })), false)
  assert.equal(metadata.canReadClientEmployeeCounts(user({ clientId: 9, permissions: ['client.users.manage'] })), true)
  for (const permission of ['employees.view', 'employees.manage', 'security.manage']) assert.equal(metadata.canReadClientEmployeeCounts(user({ permissions: [permission] })), true)
  let counts = 0
  const cache = metadata.createClientMetadataCache(async () => [{ id: 9, logoDataUrl: 'uploaded-logo' }], async () => { counts++; return [{ id: 9, activeEmployeeCount: 0 }] })
  const rows = await cache.load('cannot-read-employees', false)
  assert.equal(counts, 0)
  assert.deepEqual(rows.get(9), { id: 9, logoDataUrl: 'uploaded-logo' })
})

test('API failures remain unknown, retry after a bounded interval and cannot replace a newer scope cache', async () => {
  let clock = 0, attempts = 0
  const cache = metadata.createClientMetadataCache(async () => [{ id: 9, logoDataUrl: 'uploaded-logo' }], async () => { if (++attempts === 1) throw Error('Optional summary unavailable'); return [{ id: 9, activeEmployeeCount: 12 }] }, () => clock)
  const failed = await cache.load('scope', true)
  assert.equal(failed.get(9).activeEmployeeCount, undefined)
  clock = 5_001
  assert.equal((await cache.load('scope', true)).get(9).activeEmployeeCount, 12)
  const old = deferred(), current = deferred(); let load = 0
  const scoped = metadata.createClientMetadataCache(() => (++load === 1 ? old.promise : current.promise), async () => [])
  const first = scoped.load('old-user', false), next = scoped.load('new-user', false)
  current.resolve([{ id: 2, logoDataUrl: 'new-logo' }]); await next
  old.resolve([{ id: 1, logoDataUrl: 'old-logo' }]); await first
  assert.deepEqual([...(await scoped.load('new-user', false)).keys()], [2])
  assert.equal(load, 2)
})

test('identity, grants, assigned clients, active scope and logout/login generation isolate cached metadata', () => {
  const base = user({ assignedClientIds: [9, 10], clientAccessMode: 'Selected' })
  const initial = metadata.clientMetadataScope(base, 9)
  assert.equal(initial, metadata.clientMetadataScope({ ...base, assignedClientIds: [10, 9] }, 9))
  for (const [next, active] of [[{ ...base, id: 8 }, 9], [{ ...base, permissions: [] }, 9], [{ ...base, assignedClientIds: [9] }, 9], [base, 10]]) assert.notEqual(initial, metadata.clientMetadataScope(next, active))
  generation++
  assert.notEqual(initial, metadata.clientMetadataScope(base, 9))
  assert.equal(metadata.clientMetadataScope(null), '')
})

test('enrichment never adds options, alters module flags or treats a location ID as a client', () => {
  const rows = metadata.mergeClientMetadata([{ id: 9, isActive: true, logoDataUrl: 'directory-logo' }, { id: 0, logoDataUrl: 'bad' }, { id: 3, isActive: false, logoDataUrl: 'inactive' }], [{ id: 9, activeEmployeeCount: 104 }, { id: 7, activeEmployeeCount: -1 }])
  assert.deepEqual([...rows.keys()], [9])
  const source = { value: 9, kind: 'client', label: 'Client', available: false, hasTemplate: true }
  const enriched = choices.enrichClientChoice(source, rows)
  assert.equal(enriched.count, 104); assert.equal(enriched.logoDataUrl, 'directory-logo')
  assert.equal(enriched.available, false); assert.equal(enriched.hasTemplate, true); assert.equal(enriched.value, 9)
  const explicit = { ...source, count: 0, logoDataUrl: 'source-logo' }
  assert.deepEqual(choices.enrichClientChoice(explicit, rows), explicit)
  const location = { value: 9, label: 'Location', count: 3 }
  assert.equal(choices.enrichClientChoice(location, rows), location)
  assert.equal(choices.enrichClientChoice({ ...source, value: 321, clientId: 9 }, rows).count, 104)
})

function payrollDirectory() {
  let scope = 1
  const requests = [], active = new Set([9, 10])
  const service = evaluate('services/payrollService.ts', {
    './apiClient': { getJsonResult: (path, _, options) => { const pending = deferred(); requests.push({ path, options, ...pending }); return pending.promise } },
    './clientRequestScope': { clientDirectoryScopeVersion: () => scope, filterActiveClientOptions: rows => rows.filter(row => active.has(row.id)) },
  })
  return { service, requests, nextScope() { scope++; active.clear(); active.add(10) } }
}

test('existing full/lookup/summary directory reads deduplicate per auth scope and failed summaries do not poison retries', async () => {
  const h = payrollDirectory(), { service } = h
  const a = service.getClients(false, false, { loader: false }), b = service.getClients(false)
  assert.equal(h.requests.length, 1)
  h.requests[0].resolve({ ok: true, data: [{ id: 9, name: 'Client', isActive: true, logoDataUrl: 'logo' }, { id: 99, isActive: true }] })
  assert.deepEqual((await a).map(row => row.id), [9]); assert.deepEqual(await b, await a)
  const c = service.getEmployeeDirectoryClients(), d = service.getEmployeeDirectoryClients()
  assert.equal(h.requests.length, 2)
  h.requests[1].resolve({ ok: false, data: [], status: 404 }); await flush()
  assert.equal(h.requests.length, 3)
  h.requests[2].resolve({ ok: true, data: [{ id: 9, name: 'Client', isActive: true }] })
  assert.equal((await c)[0].activeEmployeeCount, undefined); await d
  const retry = service.getEmployeeDirectoryClients()
  assert.equal(h.requests.length, 4)
  h.requests[3].resolve({ ok: true, data: [{ id: 9, isActive: true, activeEmployeeCount: 104 }] })
  assert.equal((await retry)[0].activeEmployeeCount, 104)
  h.nextScope(); const next = service.getClients(false)
  assert.equal(h.requests.length, 5)
  h.requests[4].resolve({ ok: true, data: [{ id: 10, isActive: true }] })
  assert.deepEqual((await next).map(row => row.id), [10])
})
