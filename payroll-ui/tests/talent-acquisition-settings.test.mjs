import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const load = (path, require = () => ({})) => {
  const result = {}
  const source = readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')
  new Function('exports', 'require', ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText)(result, require)
  return result
}
const settings = load('utils/talentAcquisitionSettings.ts')
const settingHelp = load('utils/recruitmentSettingHelp.ts')
const defaults = load('data/payrollDefaults.ts', path => {
  assert.equal(path, './workWeekPatterns.json')
  return JSON.parse(readFileSync(new URL('../src/data/workWeekPatterns.json', import.meta.url), 'utf8'))
})
const navigation = load('utils/navigationVisibility.ts', path => path === './talentAcquisitionSettings' ? settings : defaults)

test('every Talent Acquisition configuration section has a stable Settings destination and preserves client context', () => {
  for (const item of settings.talentAcquisitionSettings) {
    assert.equal(settings.talentAcquisitionSetting(item.key), item.key)
    assert.equal(settings.talentAcquisitionSettingsPath(item.key, 75), `/settings/talent-acquisition/${item.key}?clientId=75`)
  }
  assert.equal(settings.talentAcquisitionSetting('unrecognized'), 'general')
  assert.ok(settings.talentAcquisitionSettings.some(item => item.key === 'pipelines'))
  assert.ok(settings.talentAcquisitionSettings.some(item => item.key === 'assistants'))
})

test('admin navigation visibility includes the complete new Settings group', () => {
  const module = navigation.navigationVisibilityModules.find(item => item.id === 'module:Settings')
  const group = module.children.find(item => item.id === 'group:settings:talent-acquisition')
  assert.deepEqual(group.children.map(item => item.id), settings.talentAcquisitionSettings.map(item => settings.talentAcquisitionSettingsPath(item.key)))
  assert.equal(new Set(group.children.map(item => item.id)).size, group.children.length)
})

function generalSettings() {
  const slots = [], pending = [], saved = []
  let cursor = 0, effect
  const hooks = {
    useState: initial => { const index = cursor++; if (!(index in slots)) slots[index] = initial; return [slots[index], value => { slots[index] = value }] },
    useEffect: (callback, deps) => { const index = cursor++; if (slots[index] !== deps[0]) { slots[index] = deps[0]; effect = callback } },
  }
  const source = readFileSync(new URL('../src/components/RecruitmentGeneralSettings.tsx', import.meta.url), 'utf8')
  const module = {}
  new Function('exports', 'require', ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText)(module, name => {
    if (name === 'react') return hooks
    if (name === 'react/jsx-runtime') return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) }
    if (name === 'antd') return { Form: { Item: 'Item' }, Switch: 'Switch', Button: 'Button', Alert: 'Alert', Input: 'Input', InputNumber: 'InputNumber' }
    if (name === './SettingInfo') return { default: 'SettingInfo' }
    if (name === '../utils/recruitmentSettingHelp') return settingHelp
    if (name === '../services/apiClient') return { getJsonResult: () => new Promise(resolve => pending.push(resolve)) }
    if (name === '../services/settingsService') return { saveRecruitmentSetting: async row => { saved.push(row); return { ok: true, data: row } } }
    throw Error(name)
  })
  return {
    render(clientId) { cursor = 0; const tree = module.default({ clientId }); if (effect) { const callback = effect; effect = null; callback() } return tree },
    async resolve(result) { pending.shift()(result); await Promise.resolve() }, saved,
  }
}
const nodes = node => Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children)] : []

test('editing a loaded client setting preserves its record ID and other configuration fields', async () => {
  const view = generalSettings()
  view.render(75)
  await view.resolve({ ok: true, data: { settings: [{ id: 19, clientId: 75, recruitmentEnabled: true, defaultAtsScoringProfileId: 44, candidateRetentionMonths: 24 }] } })
  let tree = view.render(75)
  nodes(tree).find(node => node.type === 'Switch').props.onChange(false)
  tree = view.render(75)
  await nodes(tree).find(node => node.type === 'Button').props.onClick()
  assert.equal(view.saved.length, 1)
  assert.equal(view.saved[0].id, 19)
  assert.equal(view.saved[0].clientId, 75)
  assert.equal(view.saved[0].defaultAtsScoringProfileId, 44)
  assert.equal(view.saved[0].recruitmentEnabled, false)
})

test('failed configuration reads never expose a saveable default configuration', async () => {
  const view = generalSettings()
  view.render(75)
  await view.resolve({ ok: false, error: 'Unavailable' })
  const tree = view.render(75)
  assert.equal(tree.type, 'Alert')
  assert.equal(tree.props.message, 'Unavailable')
  assert.equal(view.saved.length, 0)
})
test('public careers address is generated and read-only even when an old arbitrary URL was stored', async () => {
  const view = generalSettings()
  view.render(75)
  await view.resolve({ ok: true, data: { publicPortalBaseUrl: 'https://litenergys.frevone.frevo.co.in', settings: [{ id: 19, clientId: 75, candidateRetentionMonths: 24, publicPortalBaseUrl: 'https://gad-hrms.frevo.co.in' }] } })
  const field = nodes(view.render(75)).find(node => node.type === 'Input')
  assert.equal(field.props.value, 'https://litenergys.frevone.frevo.co.in')
  assert.equal(field.props.readOnly, true)
  assert.equal(field.props.onChange, undefined)
})

test('new client settings show the generated address without requiring a saved setting row', async () => {
  const view = generalSettings()
  view.render(75)
  await view.resolve({ ok: true, data: { publicPortalBaseUrl: 'http://litenergys.localhost:5173', settings: [] } })
  assert.equal(nodes(view.render(75)).find(node => node.type === 'Input').props.value, 'http://litenergys.localhost:5173')
})

test('missing subdomain gives an actionable setup message instead of falling back to an old domain', async () => {
  const view = generalSettings()
  view.render(75)
  await view.resolve({ ok: true, data: { publicPortalBaseUrl: '', settings: [] } })
  const alert = nodes(view.render(75)).find(node => node.type === 'Alert')
  assert.equal(alert.props.message, 'Client subdomain needs setup')
  assert.match(alert.props.description, /Settings.*Clients/)
})
