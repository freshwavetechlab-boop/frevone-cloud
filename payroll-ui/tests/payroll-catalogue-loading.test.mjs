import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const code = ts.transpileModule(readFileSync(new URL('../src/services/payrollCalculationService.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const basic = [{ id: 1, code: 'BASIC', name: 'Basic', active: true }]
const values = [{ token: 'PAYROLL_DAYS' }, { token: 'BASIC', componentId: '1' }]
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const tick = () => new Promise(resolve => setImmediate(resolve))
function fixture(postJson) {
  let current
  const hooks = {
    useState(initial) {
      const host = current, index = host.cursor++
      host.slots[index] ||= { value: initial }
      return [host.slots[index].value, value => { host.slots[index].value = typeof value === 'function' ? value(host.slots[index].value) : value }]
    },
    useEffect(effect, deps) {
      const host = current, index = host.cursor++, previous = host.slots[index]
      if (previous?.deps.every((value, i) => Object.is(value, deps[i])) && previous.deps.length === deps.length) return
      previous?.cleanup?.(); host.slots[index] = { deps, cleanup: effect() }
    },
  }
  const api = {}
  new Function('exports', 'require', code)(api, name => name === 'react' ? hooks : name === './apiClient' ? { postJson } : {})
  const mount = (components = basic, context) => {
    const host = { slots: [], cursor: 0, components, context,
      render() { current = host; host.cursor = 0; host.result = api.usePayrollCatalogue(host.components, true, host.components.map(item => String(item.id)), undefined, host.context); return host.result },
      unmount() { host.slots.forEach(slot => slot.cleanup?.()) },
    }
    host.render(); return host
  }
  return { mount }
}

test('two formula editors share a pending catalogue request and an unmounted consumer does not strand the other', async () => {
  const pending = deferred(); let requests = 0
  const api = fixture(() => { requests++; return pending.promise })
  const first = api.mount(), second = api.mount()
  assert.equal(requests, 1); assert.equal(first.render().loading, true)
  first.unmount()
  pending.resolve({ ok: true, data: values }); await tick()
  assert.deepEqual(second.render().values, values); assert.equal(second.result.loading, false)
  const cached = api.mount(); assert.deepEqual(cached.render().values, values); assert.equal(requests, 1)
})

test('a rejected request ends loading and retry makes a fresh request', async () => {
  let requests = 0
  const api = fixture(() => ++requests === 1 ? Promise.reject(Error('network lost')) : Promise.resolve({ ok: true, data: values }))
  const host = api.mount(); await tick()
  assert.equal(host.render().loading, false); assert.match(host.result.error, /Retry/)
  host.result.reload(); host.render(); await tick()
  assert.equal(host.render().loading, false); assert.equal(host.result.error, ''); assert.equal(requests, 2)
})

test('a stalled catalogue body reaches its deadline and Retry does not reuse a stranded promise', async () => {
  const original = globalThis.setTimeout, originalClear = globalThis.clearTimeout, deadlines = []
  globalThis.setTimeout = callback => { deadlines.push(callback); return deadlines.length }
  globalThis.clearTimeout = () => {}
  try {
    let requests = 0
    const api = fixture((_url, _body, _fallback, options) => ++requests === 1 ? new Promise(resolve => options.signal.addEventListener('abort', () => resolve({ ok: false, data: [], error: 'Cancelled' }), { once: true })) : Promise.resolve({ ok: true, data: values }))
    const host = api.mount(); assert.equal(host.render().loading, true)
    deadlines[0](); await tick()
    assert.equal(host.render().loading, false); assert.match(host.result.error, /timed out/)
    host.result.reload(); host.render(); await tick()
    assert.equal(requests, 2); assert.deepEqual(host.render().values, values)
  } finally { globalThis.setTimeout = original; globalThis.clearTimeout = originalClear }
})

test('a late response from an old component/client context cannot replace the current context', async () => {
  const old = deferred(), next = deferred(); let requests = 0
  const api = fixture(() => (++requests === 1 ? old.promise : next.promise))
  const host = api.mount(basic, { clientId: 42, templateId: '70' })
  host.context = { clientId: 43, templateId: '71' }; host.render()
  next.resolve({ ok: true, data: [...values, { token: 'DA' }] }); await tick()
  old.resolve({ ok: true, data: values }); await tick()
  assert.equal(host.render().values.at(-1).token, 'DA'); assert.equal(host.result.loading, false)
})
