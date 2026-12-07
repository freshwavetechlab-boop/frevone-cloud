import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url), ts = require('typescript'), react = require('react'), jsx = require('react/jsx-runtime')
const root = fileURLToPath(new URL('../src/', import.meta.url))
const symbol = name => Object.assign(() => null, { displayName: name })
const antd = Object.fromEntries(['Alert', 'Button', 'Checkbox', 'Drawer', 'Dropdown', 'Input', 'Segmented', 'Select'].map(name => [name, symbol(name)]))
const FormulaInput = symbol('SalaryFormulaInput'), ComponentsPanel = symbol('SalaryTemplateComponents')
const equalDeps = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]))

// Render the production component and exercise its real event handlers. Child
// widgets/transport are mocked; no DOM, browser, service or database is started.
function mount(name, buildProps, overrides = {}) {
  const slots = [], cache = new Map(); let cursor = 0, dirty = true, output, effects = [], props
  const setProps = patch => { props = { ...props, ...patch }; dirty = true }
  props = typeof buildProps === 'function' ? buildProps(setProps) : buildProps
  const hooks = { ...react,
    useState(initial) { const index = cursor++; slots[index] ||= { value: typeof initial === 'function' ? initial() : initial }; return [slots[index].value, next => { const value = typeof next === 'function' ? next(slots[index].value) : next; if (!Object.is(value, slots[index].value)) { slots[index].value = value; dirty = true } }] },
    useRef(initial) { const index = cursor++; slots[index] ||= { value: { current: initial } }; return slots[index].value },
    useId() { const index = cursor++; slots[index] ||= { value: `test-id-${index}` }; return slots[index].value },
    useMemo(factory, deps) { const index = cursor++; if (!slots[index] || !equalDeps(slots[index].deps, deps)) slots[index] = { value: factory(), deps }; return slots[index].value },
    useEffect(effect, deps) { const index = cursor++; if (!slots[index] || !equalDeps(slots[index].deps, deps)) { const previous = slots[index]; slots[index] = { deps }; effects.push(() => { previous?.cleanup?.(); slots[index].cleanup = effect() }) } },
  }
  const load = path => {
    if (path.endsWith('.css')) return {}
    if (cache.has(path)) return cache.get(path)
    const exports = {}; cache.set(path, exports)
    const source = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
    new Function('exports', 'require', source)(exports, dependency => {
      if (dependency === 'react') return hooks
      if (dependency === 'react/jsx-runtime') return jsx
      if (dependency === 'antd') return antd
      if (dependency === '@ant-design/icons') return new Proxy({}, { get: (_, key) => symbol(String(key)) })
      if (dependency === './agentic/PayrollAgenticBridge') return { usePayrollAgenticPage() {} }
      if (dependency === '../hooks/useRecruitmentPreferences' && dependency in overrides) return { ...overrides[dependency], useSessionPreference: (_key, initial) => hooks.useState(initial) }
      if (dependency in overrides) return Object.hasOwn(overrides[dependency], 'default') ? { __esModule: true, ...overrides[dependency] } : overrides[dependency]
      if (!dependency.startsWith('.')) return require(dependency)
      let target = fileURLToPath(new URL(dependency, 'file:///' + path.replaceAll('\\', '/')))
      if (!/\.(css|tsx?)$/.test(target)) target += '.ts'
      return load(target)
    })
    return exports
  }
  const Component = load(root + 'components/' + name + '.tsx').default
  const render = () => {
    for (let attempts = 0; attempts < 30 && dirty; attempts++) { dirty = false; cursor = 0; effects = []; output = Component(props); for (const effect of effects) effect() }
    assert.equal(dirty, false, 'component hooks settle'); return output
  }
  const all = predicate => {
    const matches = []
    const visit = node => { if (Array.isArray(node)) node.forEach(visit); else if (react.isValidElement(node)) { if (predicate(node)) matches.push(node); Object.values(node.props).forEach(visit) } }
    visit(output); return matches
  }
  const one = predicate => { const matches = all(predicate); assert.equal(matches.length, 1); return matches[0] }
  const button = label => one(node => node.type === antd.Button && node.props.children === label)
  const settle = async () => { for (let count = 0; count < 8; count++) { await new Promise(resolve => setImmediate(resolve)); render() } }
  render(); return { render, settle, all, one, button, setProps, props: () => props }
}

const component = (id, code, name) => ({ id, code, name, active: true, category: 'Earning', componentRole: 'Regular Earning', calculationType: 'Fixed Amount', formula: '', value: '0', priority: String(id), proRata: true, payType: 'Fixed Pay' })
const components = [component(1, 'BASIC', 'Basic'), component(2, 'HRA', 'HRA')]
const lines = [{ componentId: '1', calculationType: 'Formula', formula: '10000', value: '' }, { componentId: '2', calculationType: 'Formula', formula: 'BASIC * 10%', value: '' }]
const panelProps = extra => ({ components, lines, selectedLineId: '2', onSelect() {}, onAdd() {}, onRemove() {}, onMove() {}, onUpdate() {}, onConfigure() {}, ...extra })
const panel = props => mount('SalaryTemplateComponents', props, { './SalaryFormulaInput': { default: FormulaInput } })

test('highlighted Location rules is immediately beside Add components and opens the supplied action without per-line source/scope selectors', () => {
  let opened = 0
  const host = panel(panelProps({ onOpenLocationRules: () => opened++ }))
  const add = host.button('Add components'), location = host.button('Location rules')
  const children = node => [node.props.children].flat(Infinity)
  const container = host.one(node => children(node).includes(add) && children(node).includes(location))
  const siblings = children(container)
  assert.equal(siblings.indexOf(location), siblings.indexOf(add) + 1)
  assert.equal(location.props.type, 'primary'); assert.equal(location.props.disabled, false)
  location.props.onClick(); assert.equal(opened, 1)
  const rows = host.all(node => node.type === 'article' && node.props['data-component-id'])
  assert.equal(rows.length, 2)
  assert.equal(host.all(node => node.type === antd.Select || /source|scope|basis/i.test(node.props['aria-label'] || '')).length, 0)
  add.props.onClick(); host.render()
  assert.equal(host.one(node => node.type === antd.Drawer).props.open, true, 'component library still opens independently')
})

test('Location rules respects disabled/empty templates and is omitted when the action is unavailable', () => {
  assert.equal(panel(panelProps({ disabled: true, onOpenLocationRules() {} })).button('Location rules').props.disabled, true)
  assert.equal(panel(panelProps({ lines: [], onOpenLocationRules() {} })).button('Location rules').props.disabled, true)
  assert.equal(panel(panelProps()).all(node => node.type === antd.Button && node.props.children === 'Location rules').length, 0)
})

test('Main formula edits still select and update their line while preserving autocomplete, syntax review and explicit zero behavior', () => {
  const selections = [], updates = [], values = [{ token: 'BASIC', componentId: '1', meaning: 'Monthly Basic' }], tokens = new Set(['BASIC'])
  const host = panel(panelProps({ formulaValues: values, reviewTokens: tokens, onSelect: id => selections.push(id), onUpdate: (id, patch) => updates.push({ id, patch }) }))
  const editor = host.one(node => node.type === FormulaInput && node.props.label === 'HRA formula or value')
  assert.equal(editor.props.values, values); assert.deepEqual(editor.props.includedComponentIds, ['1', '2']); assert.equal(editor.props.excludeComponentId, '2')
  assert.equal(editor.props.reviewTokens, tokens); assert.equal(editor.props.reviewSyntax, true); assert.equal(editor.props.defaultOnClear, true)
  editor.props.onFocus(); editor.props.onChange('IF(BASIC > 25000, BASIC * 20%, BASIC * 10%)')
  assert.deepEqual(selections, ['2'])
  assert.deepEqual(updates, [{ id: '2', patch: { calculationType: 'Formula', formula: 'IF(BASIC > 25000, BASIC * 20%, BASIC * 10%)', value: '' } }])
  const other = host.one(node => node.type === FormulaInput && node.props.label === 'Basic formula or value')
  assert.equal(other.props.reviewSyntax, false); assert.equal(other.props.reviewTokens, undefined)
})

async function designer(saveResult = true) {
  const originalWindow = globalThis.window, listeners = new Map(), writes = [], saves = [], opened = []
  globalThis.window = { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name), confirm: () => true }
  const structure = { id: 70, clientId: '42', name: 'Main template', annualCtc: '120000', active: true, lines: structuredClone(lines) }
  const catalogue = { loading: false, error: '', values: [{ token: 'BASIC', componentId: '1', meaning: 'Monthly Basic', source: 'Template', unit: 'Amount', availability: 'Available' }], reload() {} }
  const transports = new Proxy({}, { get: (_target, name) => name === 'getLocationSalaryRules' ? async clientId => ({ ok: true, data: { clientId, revision: 3, locations: [], rules: [], bindings: [] } }) : async (...args) => { writes.push({ name: String(name), args }); throw Error('Designer must not write location bindings') } })
  const defaults = Object.fromEntries(['ViewMenu', 'RecruitmentRecordList', 'PayrollScopeSelect', 'SalaryTemplateDeleteDialog', 'SalaryFieldHelp', 'PayrollAdvisor', 'PayrollSimulation', 'SalaryTemplateExcelExtractor', 'SalaryTemplateExcelDownload'].map(name => ['./' + name, { default: symbol(name) }]))
  const host = mount('SalaryTemplateDesigner', setProps => ({ fixedClientId: 42, clients: [{ id: 42, code: 'C42', name: 'Synthetic client', isActive: true }], components,
    structure: structuredClone(structure), templates: [structuredClone(structure)], onTemplateDeleted() {}, setStructure: value => setProps({ structure: value }),
    onOpenLocationSalaryRules: (...args) => opened.push(args), saveTemplate: async (...args) => { saves.push(args); return saveResult } }), {
    ...defaults, './SalaryFormulaInput': { default: FormulaInput }, './SalaryTemplateComponents': { default: ComponentsPanel },
    './layout/AppPageHeader': { PageHeaderPortal: symbol('PageHeaderPortal') },
    './AuthGate': { useAuthSession: () => ({ user: { id: 1, permissions: ['settings.manage'] } }) },
    '../hooks/useRecruitmentPreferences': { RecruitmentViewContext: { Provider: symbol('ViewProvider') } },
    '../services/locationSalaryRulesService': transports, '../services/apiClient': transports,
    '../services/payrollCalculationService': { usePayrollCatalogue: () => catalogue, valueOptions: items => items.map(item => ({ value: item.token, label: item.token })), valueHints: () => '' },
    '../services/payrollAdvisorService': { reviewSnapshot: () => ({}) }, '../utils/salary': { calculateSalaryDetails: () => [] },
  })
  await host.settle()
  host.one(node => node.type === 'button' && node.props.children === 'Components & formulas').props.onClick(); await host.settle()
  return { host, saves, writes, opened, structure, close: () => { globalThis.window = originalWindow } }
}

test('designer location action receives the client and current Main lines; Save delegates only to saveTemplate', async () => {
  const fixture = await designer()
  try {
    const { host } = fixture, child = host.one(node => node.type === ComponentsPanel)
    child.props.onUpdate('2', { formula: 'BASIC * 20%', value: '', calculationType: 'Formula' }); host.render()
    host.one(node => node.type === ComponentsPanel).props.onOpenLocationRules()
    assert.equal(fixture.opened[0][0], 42); assert.deepEqual(fixture.opened[0][1], ['1', '2'])
    assert.equal(fixture.opened[0][2][1].formula, 'BASIC * 20%'); assert.notEqual(fixture.opened[0][2], host.props().structure.lines)
    assert.equal(fixture.opened[0][3], '70', 'saved template identity accompanies the location-rule context')
    const save = host.button('Save template'); assert.equal(save.props.disabled, false)
    save.props.onClick(); await host.settle()
    assert.equal(fixture.saves.length, 1); assert.deepEqual(fixture.saves[0][0], []); assert.deepEqual(fixture.saves[0][1], fixture.structure)
    assert.deepEqual(fixture.writes, [], 'Main Save must not issue a second location-binding PUT')
  } finally { fixture.close() }
})

test('a rejected template Save keeps the editor and never persists location bindings', async () => {
  const fixture = await designer(false)
  try {
    fixture.host.button('Save template').props.onClick(); await fixture.host.settle()
    assert.equal(fixture.saves.length, 1); assert.deepEqual(fixture.writes, [])
    assert.equal(fixture.host.all(node => node.type === ComponentsPanel).length, 1)
  } finally { fixture.close() }
})

test('native Main template editor blocks negative BASIC before saving but keeps zero and variable subtraction configurable', async () => {
  const fixture = await designer()
  try {
    const { host } = fixture
    const change = formula => { host.one(node => node.type === ComponentsPanel).props.onUpdate('1', { formula, value: '', calculationType: 'Formula' }); host.render() }
    change('-1')
    assert.equal(host.button('Save template').props.disabled, true)
    host.button('Save template').props.onClick(); await host.settle()
    assert.ok(host.all(node => node.type === antd.Alert && String(node.props.description).includes('salary amount cannot be negative')).length || host.all(node => /cannot be negative/.test(JSON.stringify(node.props.children))).length)
    assert.equal(fixture.saves.length, 0)
    change('0'); assert.equal(host.button('Save template').props.disabled, false)
    change('CTC - HRA'); assert.equal(host.button('Save template').props.disabled, false, 'employee-dependent formulas are checked during simulation')
  } finally { fixture.close() }
})
