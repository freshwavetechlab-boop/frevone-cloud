import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const compiled = ts.transpileModule(readFileSync(new URL('../src/hooks/useOfferDocumentRequests.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function mount(load) {
  const slots = []
  let cursor = 0, dirty = true, effects = [], value, clientId = 55
  const react = {
    useState(initial) {
      const index = cursor++
      if (!(index in slots)) slots[index] = initial
      return [slots[index], next => {
        const resolved = typeof next === 'function' ? next(slots[index]) : next
        if (!Object.is(resolved, slots[index])) { slots[index] = resolved; dirty = true }
      }]
    },
    useEffect(run, dependencies) {
      const index = cursor++, previous = slots[index]
      if (!previous || dependencies.some((item, i) => !Object.is(item, previous.dependencies[i]))) {
        slots[index] = { dependencies, cleanup: previous?.cleanup }
        effects.push(() => { previous?.cleanup?.(); slots[index].cleanup = run() })
      }
    },
  }
  const source = {}
  new Function('exports', 'require', compiled)(source, name => name === 'react' ? react : { getOfferDocumentRequestFields: load })
  const render = nextClient => {
    if (nextClient !== undefined) clientId = nextClient
    do {
      cursor = 0; dirty = false; effects = []
      value = source.useOfferDocumentRequests(clientId)
      effects.forEach(run => run())
    } while (dirty)
    return value
  }
  render()
  return {
    render, value: () => value,
    async flush() { for (let i = 0; i < 5; i++) { await Promise.resolve(); render() } },
    close() { slots.forEach(slot => slot?.cleanup?.()) },
  }
}

test('Resume/CV starts optional while previous documents retain their mandatory default, and HR can change either', async () => {
  const fields = [
    { fieldConfigurationId: 1, label: 'Aadhaar Card', isRequired: false },
    { fieldConfigurationId: 2, label: 'Resume / CV', isRequired: true, defaultRequired: false },
    { fieldConfigurationId: 3, label: 'PAN card', isRequired: false, defaultRequired: true },
  ]
  const view = mount(async () => ({ ok: true, data: { items: fields } }))
  try {
    await view.flush()
    assert.equal(view.value().ready, true)
    assert.deepEqual(view.value().fields, fields)
    assert.deepEqual(view.value().documentRequests, [
      { fieldConfigurationId: 1, required: true },
      { fieldConfigurationId: 2, required: false },
      { fieldConfigurationId: 3, required: true },
    ])
    view.value().setDocumentRequests(previous => previous.map(field => ({ ...field, required: !field.required })))
    view.render()
    assert.deepEqual(view.value().documentRequests.map(field => field.required), [false, true, false])
  } finally { view.close() }
})

test('a malformed server default cannot silently make an offer document mandatory', async () => {
  const view = mount(async () => ({ ok: true, data: { items: [
    { fieldConfigurationId: 2, label: 'Resume / CV', isRequired: true, defaultRequired: 'false' },
  ] } }))
  try {
    await view.flush()
    assert.equal(view.value().ready, false)
    assert.match(view.value().error, /Unable to load/)
    assert.deepEqual(view.value().documentRequests, [])
  } finally { view.close() }
})

test('switching clients does not reuse the previous client resume or mandatory choices', async () => {
  const pending = new Map()
  const view = mount(clientId => new Promise(resolve => pending.set(clientId, resolve)))
  try {
    view.render(70)
    pending.get(70)({ ok: true, data: { items: [{ fieldConfigurationId: 70, label: 'Resume / CV', isRequired: true, defaultRequired: false }] } })
    await view.flush()
    pending.get(55)({ ok: true, data: { items: [{ fieldConfigurationId: 55, label: 'Previous client document', isRequired: true }] } })
    await view.flush()
    assert.deepEqual(view.value().documentRequests, [{ fieldConfigurationId: 70, required: false }])
    assert.equal(view.value().fields[0].fieldConfigurationId, 70)
  } finally { view.close() }
})
