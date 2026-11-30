import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const source = ts.transpileModule(readFileSync(new URL('../src/PayHistory.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? text(node.props.children) : ''
const run = (id, clientId, extra = {}) => ({ id, clientId, clientName: `Client ${clientId}`, payPeriod: '2026-10', status: 'Approved', runName: 'Regular payroll', runType: 'Regular', employeeCount: 1, payrollCost: 100, netPay: 90, employees: [{ employeeId: id + 100, employeeCode: `EMP${id}`, employeeName: `Employee ${id}`, netPay: 90, isSkipped: false, paymentStatus: 'Unpaid' }], ...extra })

function mount({ savedClient = 0, auth = { user: { id: 9, clientId: null, permissions: ['settings.manage'] } }, runs = [run(1, 7), run(2, 8)], clients = [{ id: 7, name: 'Client 7', code: 'C007' }], clientRequest } = {}) {
  const slots = [], effects = [], detailRequests = [], writes = []
  let cursor = 0, dirty = true, tree
  const changed = (a, b) => !a || !b || a.length !== b.length || a.some((value, index) => !Object.is(value, b[index]))
  const react = {
    useState: initial => { const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial; return [slots[index], next => { const value = typeof next === 'function' ? next(slots[index]) : next; if (!Object.is(value, slots[index])) { slots[index] = value; dirty = true } }] },
    useRef: initial => { const index = cursor++; return slots[index] ||= { current: initial } },
    useMemo: (build, deps) => { const index = cursor++; if (!slots[index] || changed(slots[index].deps, deps)) slots[index] = { deps, value: build() }; return slots[index].value },
    useEffect: (effect, deps) => { const index = cursor++; if (!slots[index] || changed(slots[index].deps, deps)) { const previous = slots[index]; slots[index] = { deps, cleanup: previous?.cleanup }; effects.push(() => { slots[index].cleanup?.(); slots[index].cleanup = effect() }) } },
  }
  const exports = {}
  new Function('exports', 'require', source)(exports, path => {
    if (path === 'react') return react
    if (path === 'react/jsx-runtime') return jsx
    if (path === 'antd' || path === '@ant-design/icons') return new Proxy({}, { get: (_, key) => String(key) })
    if (path === './services/payrollService') return {
      getPayRuns: async () => runs,
      getClients: () => clientRequest || Promise.resolve(clients),
      getPayRun: id => { const request = deferred(); detailRequests.push({ id, ...request }); return request.promise },
      recordPayRunPayments: (...args) => { writes.push(['payment', ...args]); throw Error('No writes allowed in layout tests') },
      deletePayRun: (...args) => { writes.push(['delete', ...args]); throw Error('No writes allowed in layout tests') },
    }
    if (path === './components/AuthGate') return { useAuthSession: () => auth }
    if (path === './hooks/useRecruitmentPreferences') return { useSessionPreference: () => react.useState(savedClient) }
    if (path === './components/ClientOption') return { clientSelectProps: options => ({ options }) }
    if (path === './utils/salary') return { money: value => `INR ${value}` }
    return { default: path, PageHeaderPortal: 'PageHeaderPortal' }
  })
  const all = (predicate, node) => Array.isArray(node) ? node.flatMap(child => all(predicate, child)) : node?.props ? [...(predicate(node.props, node) ? [node.props] : []), ...all(predicate, node.props.children)] : []
  const render = () => { let iterations = 0; do { dirty = false; cursor = 0; tree = exports.default(); const current = effects.splice(0); current.forEach(effect => effect()); if (++iterations > 25) throw Error('Hook render did not settle') } while (dirty); return tree }
  render()
  return { render, detailRequests, writes, all: predicate => all(predicate, tree), one: predicate => all(predicate, tree)[0], text: () => text(tree), unmount: () => slots.forEach(slot => slot?.cleanup?.()), list: () => all(p => p.title === 'Pay run history', tree)[0], picker: () => all(p => p['aria-label'] === 'Pay history client', tree)[0], button: label => all(p => text(p.children) === label, tree)[0] }
}
const flush = async h => { for (let i = 0; i < 8; i++) { await Promise.resolve(); h.render() } }

test('pay history uses persistent shared controls and a bounded table without starting a payroll action', async () => {
  const h = mount(); await flush(h)
  assert.equal(h.list().fillHeight, true)
  assert.equal(h.list().rows.length, 2)
  assert.ok(h.one(p => p.slot === 'pay-history-client-controls'))
  assert.ok(h.one(p => p.slot === 'pay-history-page-controls'))
  assert.deepEqual(h.writes, [])
})

test('client picker searches client codes, retains historical inactive clients and scopes the same rows', async () => {
  const h = mount({ savedClient: 7 }); await flush(h)
  assert.deepEqual(h.list().rows.map(row => row.id), [1])
  assert.equal(h.picker().options.find(option => option.value === 7).code, 'C007')
  assert.equal(h.picker().options.find(option => option.value === 8).label, 'Client 8')
  h.picker().onChange(8); h.render()
  assert.deepEqual(h.list().rows.map(row => row.id), [2])
  assert.deepEqual(h.writes, [])
})

test('client-bound history keeps its fixed client scope and omits the editable picker', async () => {
  const h = mount({ savedClient: 8, auth: { user: { id: 9, clientId: 7, permissions: ['payroll.read'] } } }); await flush(h)
  assert.equal(h.picker(), undefined)
  assert.deepEqual(h.list().rows.map(row => row.id), [1])
  assert.deepEqual(h.writes, [])
})

test('optional client lookup failure does not hide saved payroll runs', async () => {
  const failed = deferred(); const h = mount({ clientRequest: failed.promise })
  failed.reject(Error('lookup unavailable')); await flush(h)
  assert.equal(h.list().rows.length, 2)
  assert.equal(h.list().loading, false)
  assert.equal(h.picker().options.find(option => option.value === 8).label, 'Client 8')
})

test('late run details cannot open under a different client selection or unmounted history', async () => {
  const h = mount(); await flush(h)
  void h.list().actions(h.list().rows[0]).props.onClick(); h.render()
  h.picker().onChange(8); h.render()
  h.detailRequests[0].resolve(run(1, 7)); await flush(h)
  assert.deepEqual(h.list().rows.map(row => row.id), [2])
  assert.equal(h.button('Back to history'), undefined)

  void h.list().actions(h.list().rows[0]).props.onClick(); h.render()
  h.unmount(); h.detailRequests[1].resolve(run(2, 8)); await flush(h)
  assert.equal(h.button('Back to history'), undefined)
  assert.deepEqual(h.writes, [])
})

test('opening and leaving a saved run keeps its payment rows, scopes and actions together', async () => {
  const h = mount({ savedClient: 7 }); await flush(h)
  void h.list().actions(h.list().rows[0]).props.onClick(); h.render()
  h.detailRequests[0].resolve(run(1, 7)); await flush(h)
  const detail = h.one(p => p.exportFileName === 'payment-status-2026-10')
  assert.equal(detail.fillHeight, true)
  assert.deepEqual(detail.rows.map(employee => employee.employeeId), [101])
  assert.ok(h.button('Back to history'))
  assert.ok(h.button('Hard delete'))
  h.button('Back to history').onClick(); h.render()
  assert.deepEqual(h.list().rows.map(row => row.id), [1])
  assert.deepEqual(h.writes, [])
})
