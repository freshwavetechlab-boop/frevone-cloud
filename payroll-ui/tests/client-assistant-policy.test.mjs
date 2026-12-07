import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const compiled = ts.transpileModule(readFileSync(new URL('../src/hooks/useClientAssistantPolicy.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
function harness() {
  let state = null, effect, dependencies, cleanup
  const pending = [], listeners = new Map(), requests = []
  const window = { addEventListener: (name, handler) => listeners.set(name, handler), removeEventListener: name => listeners.delete(name) }
  const exports = {}
  new Function('exports', 'require', 'window', compiled)(exports, name => {
    if (name === 'react') return {
      useState: () => [state, value => { state = value }],
      useEffect: (callback, deps) => { if (JSON.stringify(deps) !== JSON.stringify(dependencies)) { cleanup?.(); dependencies = deps; effect = callback } },
    }
    if (name === '../services/apiClient') return { getJsonResult: path => { requests.push(path); return new Promise(resolve => pending.push(resolve)) } }
    throw new Error(`Unexpected dependency ${name}`)
  }, window)
  return {
    render(id) { const result = exports.useClientAssistantPolicy(id); if (effect) { const callback = effect; effect = null; cleanup = callback() } return result },
    resolve: async result => { pending.shift()(result); await Promise.resolve() },
    refresh: () => listeners.get('client-assistant-policy-changed')?.(),
    requests,
  }
}

test('client switches do not reuse another client policy or accept its late response', async () => {
  const h = harness()
  assert.equal(h.render(20).agenticModeEnabled, false)
  h.render(30)
  await h.resolve({ ok: true, data: { agenticModeEnabled: true, pipelineAgentEnabled: true } })
  assert.equal(h.render(30).agenticModeEnabled, false)
  await h.resolve({ ok: true, data: { agenticModeEnabled: false, pipelineAgentEnabled: true } })
  assert.deepEqual(h.render(30), { agenticModeEnabled: false, pipelineAgentEnabled: true })
  assert.deepEqual(h.requests, ['/api/clients/20/assistant-policy', '/api/clients/30/assistant-policy'])
})

test('policy save event refreshes settings and errors disable assistant entry points', async () => {
  const h = harness()
  h.render(20)
  await h.resolve({ ok: true, data: { agenticModeEnabled: true, pipelineAgentEnabled: false } })
  assert.equal(h.render(20).agenticModeEnabled, true)
  h.refresh()
  await h.resolve({ ok: false })
  assert.deepEqual(h.render(20), { agenticModeEnabled: false, pipelineAgentEnabled: false })
})

test('no client selection makes no policy request', () => {
  const h = harness()
  assert.equal(h.render(0).pipelineAgentEnabled, false)
  assert.equal(h.requests.length, 0)
})
