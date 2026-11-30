import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const compile = file => ts.transpileModule(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText
const load = (file, resolve) => { const exports = {}; new Function('exports', 'require', compile(file))(exports, resolve); return exports }
const permissions = load('utils/requisitionAccess.ts', () => ({}))
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node)
  : node?.props ? ['children', 'message', 'description', 'footer', 'action'].map(key => text(node.props[key])).join(' ') : ''
const walk = (node, predicate) => Array.isArray(node) ? node.flatMap(child => walk(child, predicate)) : node?.props
  ? [...(predicate(node.props, node) ? [node.props] : []), ...['children', 'message', 'description', 'footer', 'action'].flatMap(key => walk(node.props[key], predicate))] : []
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes }); return { promise, resolve } }
const item = (sourceType, sourceId, status = 'Ready', extra = {}) => ({
  sourceType, sourceId, revision: `${sourceType}-${sourceId}-revision`, status, candidateId: 100 + sourceId,
  candidateName: `${sourceType} candidate ${sourceId}`, candidateCode: `SYN${sourceId}`, offerNumber: `SYN-OFFER-${sourceId}`,
  positionTitle: 'Synthetic role', missingStages: [{ id: 4, name: 'Resume screening' }], message: 'Synthetic review', ...extra,
})
const preview = (token = 'preview-current', items = [item('Offer', 17), item('Roster', 17), item('Offer', 20, 'Review'), item('Roster', 21, 'Already completed')]) => ({
  ok: true, data: { previewToken: token, ready: items.filter(row => row.status === 'Ready').length,
    alreadyCompleted: items.filter(row => row.status === 'Already completed').length, review: items.filter(row => row.status === 'Review').length, items },
})
const result = items => ({ ok: true, data: { completed: items.length, alreadyCompleted: 0, review: 0, items: items.map(row => ({ ...row, status: 'Completed' })) } })

function mount({ user = { id: 9, clientId: null, roles: [], permissions: ['recruitment.manage'] },
  previewResponse = () => preview(), applyResponse = body => result(body.items), props: supplied = {} } = {}) {
  const slots = [], calls = [], events = [], completed = []
  let cursor = 0, effects = [], dirty = true, tree, props = { clientId: 55, workLocationId: 7, onCompleted: () => completed.push(true), ...supplied }
  let actor = user
  const different = (a, b) => !a || !b || a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]))
  const hooks = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial } },
    useEffect(fn, deps) { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) { const old = slots[i]; slots[i] = { deps, cleanup: old?.cleanup }; effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = fn() }) } },
  }
  const service = load('services/recruitmentImportedJourneyService.ts', () => ({ postJson: async (url, body, fallback, options) => {
    calls.push({ url, body: structuredClone(body), fallback, options })
    return url.endsWith('/preview') ? previewResponse(body, calls.filter(call => call.url.endsWith('/preview')).length) : applyResponse(body)
  } }))
  const module = load('components/RecruitmentImportedJourneys.tsx', name => {
    if (name === 'react') return hooks
    if (name === 'react/jsx-runtime') return jsx
    if (name === './AuthGate') return { useAuthSession: () => actor ? { user: actor } : null }
    if (name === '../utils/requisitionAccess') return permissions
    if (name === '../services/recruitmentImportedJourneyService') return service
    if (name === 'antd' || name === '@ant-design/icons') return new Proxy({}, { get: (_, key) => String(key) })
    return { default: name }
  })
  const previousWindow = globalThis.window
  globalThis.window = { dispatchEvent: event => { events.push(event.type); return true } }
  const render = next => { if (next) props = { ...props, ...next }; let count = 0; do { dirty = false; cursor = 0; effects = []; tree = module.default(props); effects.forEach(fn => fn()); if (++count > 40) throw Error('Imported journey fixture did not settle') } while (dirty); return tree }
  render()
  const one = predicate => walk(tree, predicate)[0]
  return { calls, events, completed, render, one, text: () => text(tree),
    button: label => one(p => typeof p.onClick === 'function' && text(p.children).trim().replace(/\(\s+/g, '(').replace(/\s+\)/g, ')') === label),
    drawer: () => one((_, node) => node.type === 'Drawer'),
    table: () => one(p => p.title === 'Imported offer journeys' && p.columns),
    open() { const button = this.button('Complete imported journeys'); assert.ok(button); assert.equal(!!button.disabled, false); button.onClick(); render() },
    click(label) { const button = this.button(label); assert.ok(button, label); assert.equal(!!button.disabled, false, `${label} enabled`); button.onClick(); render() },
    setUser(next) { actor = next; render() },
    async flush() { for (let i = 0; i < 12; i++) { await Promise.resolve(); render() } },
    close() { slots.forEach(slot => slot?.cleanup?.()); globalThis.window = previousWindow },
  }
}

test('service preserves exact client/location, preview proof, source namespaces and reviewed revisions', async () => {
  const calls = []
  const service = load('services/recruitmentImportedJourneyService.ts', () => ({ postJson: (...args) => { calls.push(args); return Promise.resolve({ ok: true }) } }))
  const scope = { clientId: 55, workLocationId: 7 }, items = [{ sourceType: 'Offer', sourceId: 17, revision: 'offer-v2' }, { sourceType: 'Roster', sourceId: 17, revision: 'roster-v3' }]
  await service.previewImportedJourneys(scope)
  assert.deepEqual(calls[0].slice(0, 2), ['/api/recruitment/imported-journeys/preview', scope])
  await service.completeImportedJourneys(scope, 'reviewed-proof', items)
  assert.deepEqual(calls[1].slice(0, 2), ['/api/recruitment/imported-journeys/apply', { ...scope, previewToken: 'reviewed-proof', items }])
  assert.equal(calls[1][3].timeoutMs, 180000)
})

test('opening only previews; ready rows alone are selected and submitted with their exact proof and revisions', async () => {
  const view = mount()
  try {
    assert.equal(view.calls.length, 0); assert.equal(view.drawer().open, false)
    view.open(); await view.flush()
    assert.equal(view.drawer().open, true); assert.equal(view.calls.length, 1)
    assert.deepEqual(view.calls[0].body, { clientId: 55, workLocationId: 7 })
    assert.deepEqual(view.table().rowSelection.selectedRowKeys, ['Offer:17', 'Roster:17'])
    assert.equal(view.table().rowSelection.getCheckboxProps(item('Offer', 20, 'Review')).disabled, true)
    assert.equal(view.table().rowSelection.getCheckboxProps(item('Roster', 21, 'Already completed')).disabled, true)
    view.table().rowSelection.onChange(['Roster:17', 'Offer:20', 'Roster:21']); view.render()
    view.click('Complete selected (1)'); await view.flush()
    assert.deepEqual(view.calls[1].body, { clientId: 55, workLocationId: 7, previewToken: 'preview-current', items: [{ sourceType: 'Roster', sourceId: 17, revision: 'Roster-17-revision' }] })
    assert.equal(view.completed.length, 1); assert.deepEqual(view.events, ['recruitment:roster-changed'])
    assert.deepEqual(view.table().rows.map(row => row.status), ['Completed'])
  } finally { view.close() }
})

test('bulk selection never converts review/already-completed rows into writes and clearing blocks apply', async () => {
  const view = mount()
  try {
    view.open(); await view.flush(); view.click('Clear selection')
    assert.equal(view.button('Complete selected (0)').disabled, true)
    view.button('Complete selected (0)').onClick(); await view.flush(); assert.equal(view.calls.length, 1)
    view.click('Select all ready')
    assert.deepEqual(view.table().rowSelection.selectedRowKeys, ['Offer:17', 'Roster:17'])
    view.one(p => p['aria-pressed'] === false && text(p.children).includes('Needs review')).onClick(); view.render()
    assert.deepEqual(view.table().rows.map(row => row.sourceId), [20])
    assert.deepEqual(view.table().rowSelection.selectedRowKeys, ['Offer:17', 'Roster:17'])
  } finally { view.close() }
})

test('late previews from a previous client cannot replace the current scope or its selection', async () => {
  const old = deferred(), view = mount({ previewResponse: (body, count) => count === 1 ? old.promise : preview('new-proof', [item('Roster', 80, 'Ready', { candidateName: 'Current client candidate' })]) })
  try {
    view.open(); view.render({ clientId: 88, workLocationId: 9 }); await view.flush()
    assert.equal(view.drawer().open, false)
    view.open(); await view.flush()
    old.resolve(preview('old-proof', [item('Roster', 99, 'Ready', { candidateName: 'Stale client candidate' })])); await view.flush()
    assert.deepEqual(view.calls[1].body, { clientId: 88, workLocationId: 9 })
    assert.deepEqual(view.table().rows.map(row => row.candidateName), ['Current client candidate'])
    assert.deepEqual(view.table().rowSelection.selectedRowKeys, ['Roster:80'])
    view.click('Complete selected (1)'); await view.flush()
    assert.equal(view.calls[2].body.previewToken, 'new-proof'); assert.equal(view.calls[2].body.clientId, 88)
  } finally { view.close() }
})

test('failed and uncertain apply responses discard proof and require a fresh preview before retry', async () => {
  for (const failure of ['response', 'network']) {
    let attempts = 0
    const view = mount({ previewResponse: (_, count) => preview(`proof-${count}`), applyResponse: body => {
      if (++attempts === 1) { if (failure === 'network') throw Error('Connection lost after submit'); return { ok: false, error: 'Refresh the latest preview.' } }
      return result(body.items)
    } })
    try {
      view.open(); await view.flush(); view.click('Complete selected (2)'); await view.flush()
      assert.equal(view.button('Complete selected (0)').disabled, true)
      assert.equal(view.table().rowSelection, undefined)
      view.button('Complete selected (0)').onClick(); await view.flush(); assert.equal(attempts, 1)
      assert.equal(view.completed.length, 0)
      view.click('Refresh preview'); await view.flush(); view.click('Complete selected (2)'); await view.flush()
      assert.equal(attempts, 2); assert.equal(view.calls.at(-1).body.previewToken, 'proof-2')
      assert.equal(view.completed.length, 1)
    } finally { view.close() }
  }
})

test('apply is single-flight and the drawer cannot close while its result is pending', async () => {
  const pending = deferred(), view = mount({ applyResponse: () => pending.promise })
  try {
    view.open(); await view.flush()
    const apply = view.button('Complete selected (2)'); apply.onClick(); apply.onClick(); view.render()
    assert.equal(view.calls.filter(call => call.url.endsWith('/apply')).length, 1)
    assert.equal(view.drawer().closable, false); assert.equal(view.drawer().maskClosable, false)
    view.drawer().onClose(); view.render(); assert.equal(view.drawer().open, true)
    pending.resolve(result([item('Offer', 17), item('Roster', 17)])); await view.flush()
    assert.equal(view.completed.length, 1); assert.equal(view.drawer().closable, true)
  } finally { view.close() }
})

test('completed result rows stay visible beside already recorded rows without becoming selectable again', async () => {
  const completed = item('Offer', 17, 'Completed'), already = item('Roster', 17, 'Already completed'), review = item('Offer', 20, 'Review')
  const view = mount({ applyResponse: () => ({ ok: true, data: { completed: 1, alreadyCompleted: 1, review: 1, items: [completed, already, review] } }) })
  try {
    view.open(); await view.flush(); view.click('Complete selected (2)'); await view.flush()
    assert.deepEqual(view.table().rows.map(row => row.status), ['Completed', 'Already completed', 'Review'])
    view.one(p => typeof p.onClick === 'function' && text(p.children).includes('Completed / already recorded')).onClick(); view.render()
    assert.deepEqual(view.table().rows.map(row => row.status), ['Completed', 'Already completed'])
    assert.equal(view.table().rowSelection, undefined); assert.equal(view.button('Complete selected (0)').disabled, true)
  } finally { view.close() }
})

test('post-save pipeline refresh failure retains the confirmed result and cannot replay the write', async () => {
  const view = mount({ props: { onCompleted: async () => { throw Error('Pipeline reload failed') } } })
  try {
    view.open(); await view.flush(); view.click('Complete selected (2)'); await view.flush()
    assert.deepEqual(view.table().rows.map(row => row.status), ['Completed', 'Completed'])
    assert.match(view.text(), /Journey history was saved\. Refresh the pipeline/)
    assert.doesNotMatch(view.text(), /result could not be confirmed/)
    view.button('Complete selected (0)').onClick(); await view.flush()
    assert.equal(view.calls.filter(call => call.url.endsWith('/apply')).length, 1)
  } finally { view.close() }
})

test('switching scope during a pending apply never displays its result under the new client or leaves saving stuck', async () => {
  const pending = deferred(), view = mount({ applyResponse: () => pending.promise })
  try {
    view.open(); await view.flush(); view.click('Complete selected (2)')
    view.render({ clientId: 88, workLocationId: 9 }); await view.flush()
    assert.equal(view.drawer().open, false); assert.equal(view.drawer().closable, true)
    view.open(); await view.flush(); assert.equal(view.drawer().closable, true)
    pending.resolve(result([item('Offer', 17)])); await view.flush()
    assert.deepEqual(view.table().rows.map(row => row.status), ['Ready', 'Ready'])
    assert.deepEqual(view.table().rowSelection.selectedRowKeys, ['Offer:17', 'Roster:17'])
    assert.equal(view.completed.length, 0); assert.deepEqual(view.events, [])
  } finally { view.close() }
})

test('read-only users never mount the write action and missing client context disables preview', () => {
  for (const user of [null, { id: 9, clientId: 55, roles: [], permissions: ['recruitment.offer.view'] }, { id: 9, clientId: 55, roles: [], permissions: ['recruitment.offer.issue'] }]) {
    const view = mount({ user })
    try { assert.equal(view.render(), null); assert.equal(view.calls.length, 0) } finally { view.close() }
  }
  const noClient = mount({ props: { clientId: 0 } })
  try { assert.equal(noClient.button('Complete imported journeys').disabled, true); assert.equal(noClient.calls.length, 0) } finally { noClient.close() }
})
