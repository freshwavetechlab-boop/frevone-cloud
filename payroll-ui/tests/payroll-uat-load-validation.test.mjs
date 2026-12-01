import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('../src/', import.meta.url))
const ok = data => ({ ok: true, data, status: 200, error: '' })
const failure = error => ({ ok: false, data: [], status: 0, error })
function loadModule(entry, mocks = {}) {
  const cache = new Map()
  function load(file) {
    if (cache.has(file)) return cache.get(file)
    const exports = {}; cache.set(file, exports)
    const source = ts.transpileModule(readFileSync(file, 'utf8').replaceAll('import.meta.env', '({})'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
    new Function('exports', 'require', source)(exports, name => {
      if (name in mocks) return mocks[name]
      const local = resolve(dirname(file), name + '.ts')
      if (existsSync(local)) return load(local)
      throw Error('Unexpected dependency ' + name)
    })
    return exports
  }
  return load(resolve(root, entry))
}
const client = { id: 51, code: 'TEST', name: 'Test', isActive: true }
const directory = (read, scope = () => 1) => loadModule('services/payrollService.ts', {
  './apiClient': { getJsonResult: read },
  './clientRequestScope': { clientDirectoryScopeVersion: scope, filterActiveClientOptions: rows => rows },
})

test('new salary component masters receive a valid unique ID before the existing API validates the payload', async () => {
  const writes = []
  const service = loadModule('services/settingsService.ts', { './apiClient': { postJson: async (path, body, fallback) => {
    writes.push({ path, body, fallback })
    assert.equal(path, '/api/salary-components')
    assert.ok(Number.isSafeInteger(body.component.id) && body.component.id > 0 && body.component.id <= 9007199254740991, 'matches the server ID contract')
    return ok(body.component)
  } } })
  const benefit = { id: 0, name: 'Synthetic Benefit', code: 'SYN_BENEFIT', category: 'Benefit', componentRole: 'Employer Benefit', value: '0' }
  const first = await service.saveSalaryComponent(benefit), second = await service.saveSalaryComponent({ ...benefit, code: 'SYN_OTHER' })
  assert.notEqual(first.data.id, second.data.id)
  assert.equal(benefit.id, 0, 'caller draft is not mutated')
  assert.equal(writes[0].fallback.id, writes[0].body.component.id)
  const expected = { ...first.data, name: 'Before edit' }
  await service.saveSalaryComponent(first.data, expected)
  assert.equal(writes[2].body.component.id, first.data.id)
  assert.deepEqual(writes[2].body.expected, expected)
})

test('negative constant earnings fail before review; zero, employee-dependent subtraction and corrections stay valid', () => {
  const { validateSalaryTemplateFormula: validate, nonNegativeSalaryAmount } = loadModule('utils/salaryTemplateFormulaValidation.ts')
  for (const text of ['-1', '=-1', '0-1', 'ROUND(-1,0)']) assert.match(validate(text, undefined, { nonNegative: true }).join(' '), /cannot be negative/, text)
  for (const text of ['0', 'ROUND(0,0)', 'CTC - BASIC']) assert.deepEqual(validate(text, undefined, { nonNegative: true }), [], text)
  assert.deepEqual(validate('-1'), [], 'the shared formula grammar still permits signed expressions')
  assert.equal(nonNegativeSalaryAmount({ category: 'Earning', componentRole: 'Regular Earning' }), true)
  assert.equal(nonNegativeSalaryAmount({ category: 'Earning', componentRole: 'Arrear / Correction' }), false)
})

test('client requests use the lookup endpoint, share in-flight work and retry an uncached failure', async () => {
  const calls = []; let resolveRead
  const service = directory((path, fallback, options) => { calls.push({ path, options }); return new Promise(resolve => { resolveRead = resolve }) })
  const a = service.getClientsResult(true), b = service.getClientsResult(true)
  assert.equal(calls.length, 1); assert.equal(calls[0].path, '/api/clients?lookup=true')
  resolveRead(failure('Synthetic timeout'))
  assert.equal((await a).ok, false); assert.equal((await b).ok, false)
  const retry = service.getClientsResult(true)
  assert.equal(calls.length, 2)
  resolveRead(ok([client])); assert.deepEqual((await retry).data, [client])
  assert.deepEqual((await service.getClientsResult(true)).data, [client]); assert.equal(calls.length, 2)
  const fresh = service.getClientsResult(true, false, { forceRefresh: true })
  assert.equal(calls.length, 3); resolveRead(ok([client])); await fresh
})

test('a lookup stalled before fetch times out as a whole and cannot poison a later retry', async () => {
  let count = 0, staleResolve, staleSignal
  const service = directory((_path, _fallback, options) => {
    if (++count === 1) { staleSignal = options.signal; return new Promise(resolve => { staleResolve = resolve }) }
    return Promise.resolve(ok([client]))
  })
  const failed = await service.getClientsResult(true, false, { timeoutMs: 10 })
  assert.equal(failed.ok, false); assert.match(failed.error, /timed out/); assert.equal(staleSignal.aborted, true)
  assert.deepEqual((await service.getClientsResult(true)).data, [client])
  staleResolve(ok([{ ...client, name: 'Old response' }]))
  await Promise.resolve()
  assert.equal((await service.getClientsResult(true)).data[0].name, 'Test'); assert.equal(count, 2)
})

test('an old login scope never supplies its client list to the current user', async () => {
  let scope = 1, resolveOld, reads = 0
  const service = directory(() => ++reads === 1 ? new Promise(resolve => { resolveOld = resolve }) : Promise.resolve(ok([client])), () => scope)
  const old = service.getClientsResult(true)
  scope = 2
  assert.deepEqual((await service.getClientsResult(true)).data, [client])
  resolveOld(ok([{ ...client, id: 99 }]))
  assert.equal((await old).ok, false)
  assert.deepEqual((await service.getClientsResult(true)).data, [client])
})

test('payroll reference failures are unknown data, never a successful zero-employee or no-policy workspace', async () => {
  let fail = true
  const service = loadModule('services/payrollWorkspaceService.ts', {
    './payrollService': { getClientsResult: async () => ok([client]) },
    './apiClient': { getJsonResult: async path => path === '/api/leave-attendance/groups' && fail ? failure('Synthetic policy read failed') : ok(path === '/api/setup' ? { salaryStructures: [] } : []) },
  })
  const result = await service.getPayrollWorkspaceResult()
  assert.equal(result.ok, false); assert.equal(result.data, null); assert.match(result.error, /Attendance policies.*Synthetic policy/)
  fail = false
  const retry = await service.getPayrollWorkspaceResult()
  assert.equal(retry.ok, true); assert.deepEqual(retry.data.clients, [client])
})

test('a payroll reference stalled before fetch ends with Retry and aborts the old read', async () => {
  let signal
  const service = loadModule('services/payrollWorkspaceService.ts', {
    './payrollService': { getClientsResult: async () => ok([client]) },
    './apiClient': { getJsonResult: (_path, _fallback, options) => { signal = options.signal; return new Promise(() => {}) } },
  })
  const result = await service.getPayrollWorkspaceResult(true, false, 10)
  assert.equal(result.ok, false); assert.equal(result.data, null); assert.match(result.error, /timed out/)
  assert.equal(signal.aborted, true)
})

test('payroll-only and approver roles do not gain new settings/adjustment read requirements', async () => {
  const reads = []
  const service = loadModule('services/payrollWorkspaceService.ts', {
    './payrollService': { getClientsResult: async () => ok([client]) },
    './apiClient': { getJsonResult: async path => { reads.push(path); assert.ok(!['/api/setup', '/api/payroll-adjustments'].includes(path)); return ok([]) } },
  })
  const result = await service.getPayrollWorkspaceResult(true, false, 20000, { salarySetup: false, adjustments: false })
  assert.equal(result.ok, true); assert.equal(result.data.setup, null)
  assert.ok(reads.includes('/api/leave-attendance/groups')); assert.ok(reads.includes('/api/payroll/employee-options'))
})
