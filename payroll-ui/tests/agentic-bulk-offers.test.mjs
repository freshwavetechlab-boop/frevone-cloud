import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url), ts = require('typescript'), react = require('react'), jsx = require('react/jsx-runtime')
const node = name => Object.assign(() => null, { displayName: name })
const antd = Object.fromEntries(['Alert', 'Button', 'Drawer', 'Dropdown', 'Form', 'Input', 'InputNumber', 'Select', 'Space', 'Spin', 'Switch', 'Tag'].map(name => [name, node(name)]))
antd.Form.Item = node('Form.Item'); antd.Input.Search = node('Input.Search'); antd.Input.TextArea = node('Input.TextArea')
const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
const template = { id: 'synthetic-template', templateName: 'Synthetic offer', fields: [], importPresets: [] }
const row = { id: 71, clientId: 42, templateId: template.id, sourceGroup: 'Synthetic batch', candidateCode: 'SYN71', candidateName: 'Synthetic employee', workLocationId: 1, revision: 'v1', values: { positionTitle: 'Technician' }, documentIssues: [] }
globalThis.window ||= { addEventListener() {}, removeEventListener() {}, dispatchEvent() {} }
function mount(inner = false, initialProps = {}, activeTask = 'bulk-offer-import') {
  let props = { clientId: 42, onChanged: async () => {}, templates: [template], onClose() {}, ...initialProps }, cursor = 0, dirty = true, effects = [], output
  const slots = [], tasks = new Map(), completed = [], cancelled = [], reads = [], releases = []
  const hooks = { ...react,
    useState(initial) { const i = cursor++; slots[i] ||= { value: typeof initial === 'function' ? initial() : initial }; return [slots[i].value, next => { const value = typeof next === 'function' ? next(slots[i].value) : next; if (!Object.is(slots[i].value, value)) { slots[i].value = value; dirty = true } }] },
    useRef(initial) { const i = cursor++; slots[i] ||= { value: { current: initial } }; return slots[i].value },
    useMemo(factory, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { value: factory(), deps }; return slots[i].value },
    useCallback(factory, deps) { return hooks.useMemo(() => factory, deps) },
    useEffect(effect, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) { const cleanup = slots[i]?.cleanup; slots[i] = { deps }; effects.push(() => { cleanup?.(); slots[i].cleanup = effect() }) } },
  }
  const source = ts.transpileModule(readFileSync(new URL('../src/components/RecruitmentDocumentRoster.tsx', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText + '\nexports.TestRoster = RecruitmentDocumentRoster;exports.TestRelease = RosterReleaseDrawer;'
  const exported = {}, components = new Map()
  new Function('exports', 'require', source)(exported, name => {
    if (name === 'react') return hooks
    if (name === 'react/jsx-runtime') return jsx
    if (name === 'antd') return antd
    if (name === '@ant-design/icons') return new Proxy({}, { get: (_, key) => node(String(key)) })
    if (name === 'react-router-dom') return { useLocation: () => ({ search: '' }) }
    if (name === './AuthGate') return { useAuthSession: () => ({ user: { id: 9100, permissions: ['settings.manage', 'employees.manage'] } }) }
    if (name === '../hooks/useRecruitmentPreferences') return { useSessionPreference: (_, initial) => hooks.useState(initial) }
    if (name === './agentic/AgenticModeProvider') return { useRegisterAgenticAction() {} }
    if (name === './agentic/RecruitmentAgenticContext') return { useRecruitmentAgenticTask: value => { tasks.set(value.id, value); return { active: value.id === activeTask, complete: (...args) => completed.push({ task: value.id, args }), cancel: () => { if (value.id === activeTask) cancelled.push(value.id) } } } }
    if (name === '../hooks/useRecruitmentOfferMail') return { useRecruitmentOfferMail: () => ({ jobs: [], refresh() {}, loading: false }) }
    if (name === '../utils/recruitmentOfferDeletion') return { canHardDeleteRecruitmentOffers: () => false }
    if (name === '../utils/requisitionAccess') return { canCreateHiringRequests: () => true }
    if (name === '../utils/recruitmentRosterOperations') return { rosterPermissions: () => ({ canImport: true, canManageOffers: true, canRelease: true }), filterRosterRows: rows => rows, selectedRosterRows: (rows, selected) => rows.filter(row => selected.includes(row.id)), mergeRosterSelection: (_, next) => next, rosterReleaseReady: () => true, rosterLocationName: () => 'Synthetic location' }
    if (name === '../services/recruitmentDocumentService') return {
      getDocumentTemplates: async () => { reads.push('templates'); return { ok: true, data: [template] } }, prepareDocumentTemplates: async () => { reads.push('prepare'); return { ok: true, data: [template] } },
      getDocumentRoster: async () => ({ ok: true, data: [row] }), getRosterWorkLocations: async () => ({ ok: true, data: [] }), getRosterJobDescriptions: async () => ({ ok: true, data: [] }),
      getRosterSigningAsset: async () => ({ ok: true, data: { available: false } }), preflightRosterLetters: async () => ({ ok: true, data: { canRelease: true, issues: [], items: [{ rosterId: 71, ready: true, revision: 'v1' }] } }), releaseRosterLetters: async (...args) => { releases.push(args) },
    }
    if (name.endsWith('.css')) return {}
    if (!components.has(name)) components.set(name, node(name))
    return { __esModule: true, default: components.get(name), PageHeaderPortal: components.get(name), OfferMailProgress: components.get(name) }
  })
  const render = next => {
    if (next) { props = { ...props, ...next }; dirty = true }
    for (let i = 0; dirty && i < 25; i++) { dirty = false; cursor = 0; effects = []; output = (inner === 'release' ? exported.TestRelease : inner ? exported.TestRoster : exported.default)(props); effects.forEach(effect => effect()) }
    assert.equal(dirty, false, 'roster component settles')
  }
  const find = predicate => { const result = [], walk = value => { if (Array.isArray(value)) value.forEach(walk); else if (react.isValidElement(value)) { if (predicate(value)) result.push(value); Object.values(value.props).forEach(walk) } }; walk(output); return result }
  const settle = async () => { for (let i = 0; i < 5; i++) { await new Promise(resolve => setImmediate(resolve)); render() } }
  render()
  return { render, settle, tasks, completed, cancelled, reads, releases, find, roster: () => find(value => value.type === exported.TestRoster)[0], exchange: () => find(value => value.type === components.get('./RecruitmentRosterExchangeDrawer'))[0], parent: () => find(value => value.type === antd.Drawer && value.props.title === 'Employee lists & offer letters')[0] }
}
test('bulk task launcher opens the existing exchange mode and waits for its real result before completing', async () => {
  for (const [id, mode] of [['bulk-offer-import', 'Insert'], ['bulk-offer-update', 'Update']]) {
    const host = mount(false, {}, id); await host.settle(); await host.tasks.get(id).run({ clientId: 42 }); host.render()
    assert.equal(host.roster().props.bulkRequest.mode, mode); assert.equal(host.completed.length, 0)
    assert.deepEqual(host.reads, ['templates'], 'ready native template needs no extra setup write')
    const receipt = { inserted: mode === 'Insert' ? 2 : 0, updated: mode === 'Update' ? 2 : 0, unchanged: 1, skipped: 1 }
    host.roster().props.onBulkComplete(mode, receipt); host.render()
    assert.equal(host.completed.length, 1); assert.equal(host.completed[0].task, id); assert.match(host.completed[0].args[0], /1 unchanged · 1 skipped/)
  }
})
test('native roster hides its parent during exchange and cancellation never reports import success', async () => {
  for (const mode of ['Insert', 'Update']) {
    const completed = [], cancelled = []
    const host = mount(true, { bulkRequest: { request: 1, mode }, onBulkComplete: (...args) => completed.push(args), onBulkCancel: () => cancelled.push(true) })
    await host.settle()
    assert.equal(host.exchange().props.mode, mode); assert.equal(host.parent().props.open, false)
    host.exchange().props.onClose(); host.render()
    assert.equal(host.exchange(), undefined); assert.equal(cancelled.length, 1); assert.equal(completed.length, 0)
  }
})
test('bulk release starts with no selection and waits for the native release receipt', async () => {
  const launcher = mount(false, {}, 'bulk-offer-release'); await launcher.settle(); await launcher.tasks.get('bulk-offer-release').run({ clientId: 42 }); launcher.render()
  assert.equal(launcher.roster().props.bulkRequest.mode, 'Release'); assert.equal(launcher.completed.length, 0)
  launcher.roster().props.onBulkReleaseComplete('1 offer letter released and downloaded.'); launcher.render()
  assert.equal(launcher.completed[0].task, 'bulk-offer-release'); assert.deepEqual(launcher.completed[0].args.at(-1), { suggestNext: false })
  const completed = [], inner = mount(true, { bulkRequest: { request: 1, mode: 'Release' }, onBulkReleaseComplete: text => completed.push(text) })
  await inner.settle()
  const table = inner.find(value => value.type?.displayName === './DataTable')[0]
  assert.deepEqual(table.props.rowSelection.selectedRowKeys, []); assert.equal(inner.exchange(), undefined); assert.equal(inner.releases.length, 0)
  table.props.onVisibleRowsChange([row]); inner.render()
  inner.find(value => value.type?.displayName === './DataTable')[0].props.rowSelection.onChange([71]); inner.render()
  const releaseButton = inner.find(value => value.type === antd.Button && Array.isArray(value.props.children) && value.props.children.join('') === 'Release selected (1)')[0]
  releaseButton.props.onClick(); inner.render()
  const review = inner.find(value => value.type?.name === 'RosterReleaseDrawer')[0]
  assert.deepEqual(review.props.ids, [71]); assert.equal(inner.parent().props.open, false); assert.equal(completed.length, 0)
  await review.props.onReleased(1); await inner.settle(); assert.deepEqual(completed, ['1 offer letter released and downloaded.'])
})
test('native release preflight and explicit final click remain authoritative and duplicate clicks release once', async () => {
  const receipts = [], host = mount('release', { ids: [71], revisions: { 71: 'v1' }, canRelease: true, canManageAsset: true, onReleased: async count => receipts.push(count) })
  await host.settle(); assert.equal(host.releases.length, 0); assert.equal(receipts.length, 0)
  const release = host.find(value => value.type === antd.Button && Array.isArray(value.props.children) && value.props.children.join('') === 'Release & download (1)')[0]
  assert.equal(release.props.disabled, false); release.props.onClick(); release.props.onClick(); await host.settle()
  assert.equal(host.releases.length, 1); assert.deepEqual(host.releases[0], [42, [71], false, { 71: 'v1' }]); assert.deepEqual(receipts, [1])
})
test('bulk mail leaves partial failures in the native progress review and reports only fully queued receipts', async () => {
  for (const status of ['Failed', 'Missing email', 'Queued']) {
    const completed = [], host = mount(true, { bulkRequest: { request: 1, mode: 'Release' }, onBulkReleaseComplete: text => completed.push(text) })
    await host.settle()
    const table = host.find(value => value.type?.displayName === './DataTable')[0]
    table.props.onVisibleRowsChange([row]); host.render(); host.find(value => value.type?.displayName === './DataTable')[0].props.rowSelection.onChange([71]); host.render()
    host.find(value => value.type === antd.Button && Array.isArray(value.props.children) && value.props.children.join('') === 'Email selected (1)')[0].props.onClick(); host.render()
    const mail = host.find(value => value.type?.displayName === './RecruitmentOfferMail' && Array.isArray(value.props.ids))[0]
    assert.deepEqual(mail.props.ids, [71]); assert.equal(host.parent().props.open, false); assert.equal(completed.length, 0)
    mail.props.onQueued({ totalEmails: 1, items: [{ rosterId: 71, status }] }); host.render()
    assert.equal(completed.length, status === 'Queued' ? 1 : 0)
    if (status === 'Queued') assert.match(completed[0], /queued or tracked.*Delivery progress/)
    else assert.equal(host.parent().props.open, true, 'failed recipients remain in the existing list/progress for review')
  }
})
