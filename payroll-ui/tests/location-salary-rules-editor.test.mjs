import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const compile = file => ts.transpileModule(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const utilityCache = new Map()
function utility(name) {
  if (utilityCache.has(name)) return utilityCache.get(name)
  const exports = {}; utilityCache.set(name, exports)
  new Function('exports', 'require', compile(`utils/${name}.ts`))(exports, path => path.startsWith('./') ? utility(path.slice(2)) : require(path))
  return exports
}
const helpers = utility('locationSalaryRules'), editorSource = compile('components/LocationSalaryRulesEditor.tsx')
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const component = (id, code, extra = {}) => ({ id, code, name: code, category: 'Earning', componentRole: 'Regular Earning', calculationType: 'Formula', formula: 'BASIC * 99%', value: '', active: true, ...extra })
const components = [component(1, 'BASIC'), component(10, 'HRA'), component(11, 'SPECIAL'), component(20, 'OUTSIDE'), component(21, 'INACTIVE', { active: false })]
const locations = [{ id: 1, clientId: 42, name: 'City A', state: 'State A', city: 'A', isActive: true }, { id: 2, clientId: 42, name: 'City B', state: 'State B', city: 'B', isActive: true }, { id: 3, clientId: 43, name: 'Other client', isActive: true }]
const document = () => ({ schemaVersion: 1, clientId: 42, revision: 4, locations: [{ workLocationId: 1, cityCategory: 'Metro' }], rules: [], bindings: [] })
const lines = [{ componentId: '1', calculationType: 'Fixed Amount', value: '10000' }, { componentId: '10', calculationType: 'Formula', formula: 'BASIC * 10%', value: '' }, { componentId: '11', calculationType: 'Fixed Amount', value: '0' }]
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? ['children', 'message', 'description', 'action'].map(key => text(node.props[key])).join(' ') : ''

function mount(options = {}) {
  const slots = [], loads = [], saves = [], dirtyStates = [], busyStates = [], saved = [], catalogueCalls = []
  let cursor = 0, dirty = true, effects = [], tree
  let props = { clientId: 42, locations, components, componentIds: ['1', '10', '11'], templateLines: lines, templateId: 'Main', onDirtyChange: value => dirtyStates.push(value), onBusyChange: value => busyStates.push(value), onSaved: value => saved.push(value), ...options.props }
  const catalogue = { values: ['BASIC', 'HRA', 'SPECIAL', 'PAYABLE_DAYS', 'LOCATION_HRA_RATE'].map(token => ({ token, meaning: token, unit: 'Amount', source: 'Template' })), loading: false, error: '', reload() { catalogue.retries = (catalogue.retries || 0) + 1 }, ...options.catalogue }
  const different = (a, b) => !a || !b || a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]))
  const react = {
    useState: initial => { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useRef: initial => { const i = cursor++; return slots[i] ||= { current: initial } },
    useMemo: (build, deps) => { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) slots[i] = { deps, value: build() }; return slots[i].value },
    useEffect: (fn, deps) => { const i = cursor++; if (!slots[i] || different(slots[i].deps, deps)) { const old = slots[i]; slots[i] = { deps, cleanup: old?.cleanup }; effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = fn() }) } },
  }
  const output = {}
  new Function('exports', 'require', editorSource)(output, name => {
    if (name === 'react') return react
    if (name === 'react/jsx-runtime') return jsx
    if (name === 'antd' || name === '@ant-design/icons') return new Proxy({}, { get: (_, key) => String(key) })
    if (name === './AuthGate') return { useAuthSession: () => ({ user: { id: 7, permissions: ['settings.manage'], ...options.user } }) }
    if (name === '../hooks/useRecruitmentPreferences') return { useSessionPreference: (_, initial) => react.useState(initial) }
    if (name === '../services/payrollCalculationService') return { usePayrollCatalogue: (...args) => { catalogueCalls.push(args); return catalogue } }
    if (name === '../utils/locationSalaryRules') return helpers
    if (name === '../utils/salaryTemplateFormulaValidation') return utility('salaryTemplateFormulaValidation')
    if (name === '../utils/salaryTemplateContext') return utility('salaryTemplateContext')
    if (name === '../services/locationSalaryRulesService') return {
      getLocationSalaryRules: (...args) => { const pending = deferred(); loads.push({ args, ...pending }); return pending.promise },
      saveLocationSalaryRules: (...args) => { const pending = deferred(); saves.push({ args, ...pending }); return pending.promise },
    }
    return { __esModule: true, default: name.replace(/^.*\//, '') }
  })
  const render = next => { if (next) props = { ...props, ...next }; let count = 0; do { dirty = false; cursor = 0; effects = []; tree = output.default(props); effects.forEach(fn => fn()); if (++count > 30) throw Error('Editor did not settle') } while (dirty); return tree }
  const walk = (predicate, node) => Array.isArray(node) ? node.flatMap(item => walk(predicate, item)) : node?.props ? [...(predicate(node.props, node) ? [node.props] : []), ...['children', 'action', 'description'].flatMap(key => walk(predicate, node.props[key]))] : []
  const all = predicate => walk(predicate, tree)
  render()
  return { render, loads, saves, dirtyStates, busyStates, saved, catalogue, catalogueCalls, all,
    one: predicate => all(predicate)[0], text: () => text(tree),
    picker: type => all(p => p['aria-label'] === (type === 'locations' ? 'Location formula work locations' : 'Location formula component columns'))[0],
    choose(type, values) { this.picker(type).onChange(values); render() },
    cell: (location, code) => all(p => p.label === `${location} · ${code} formula`)[0],
    button: label => all(p => typeof p.onClick === 'function' && text(p.children).trim() === label)[0],
    async flush() { for (let i = 0; i < 8; i++) { await Promise.resolve(); render() } },
    async load(doc = document()) { loads.at(-1).resolve({ ok: true, data: doc }); await this.flush() },
    close() { slots.forEach(slot => slot?.cleanup?.()) },
  }
}

test('work locations precede component selection and the grid contains only chosen authorized rows and Main components', async () => {
  const view = mount()
  try {
    await view.load()
    assert.deepEqual(view.all(p => p.mode === 'multiple').map(p => p['aria-label']), ['Location formula work locations', 'Location formula component columns'])
    assert.deepEqual(view.picker('locations').options.map(option => option.value), [1, 2])
    assert.equal(view.picker('components').disabled, true)
    assert.equal(view.all(p => p.label?.endsWith(' formula')).length, 0)
    view.choose('locations', [2]); view.choose('components', ['10', '11'])
    assert.deepEqual(view.picker('components').options.map(option => option.value), ['1', '10', '11'])
    assert.ok(view.cell('City B', 'HRA')); assert.ok(view.cell('City B', 'SPECIAL'))
    assert.equal(view.cell('City A', 'HRA'), undefined)
    assert.equal(view.all(p => p.label?.endsWith(' formula')).length, 2)
    assert.doesNotMatch(view.text(), /Metro|Non-Metro|Select all|Category default|Choose component columns/)
  } finally { view.close() }
})

test('current template formulas, percentage expressions and explicit zero initialize visible inputs without creating overrides', async () => {
  const view = mount({ props: { templateLines: lines.map(line => line.componentId === '10' ? { componentId: '10', calculationType: 'Percentage of Component', baseComponent: 'BASIC', value: '20' } : line) } })
  try {
    await view.load(); view.choose('locations', [1]); view.choose('components', ['10', '11'])
    assert.equal(view.cell('City A', 'HRA').value, 'BASIC * 20%')
    assert.equal(view.cell('City A', 'SPECIAL').value, '0')
    assert.equal(view.dirtyStates.at(-1), false)
    assert.equal(view.button('Save location formulas').disabled, true)
    assert.deepEqual(view.saves, [])
    const formula = view.cell('City A', 'HRA')
    assert.deepEqual(formula.includedComponentIds, ['1', '10', '11'])
    assert.equal(formula.reviewTokens.has('BASIC'), true); assert.equal(formula.reviewTokens.has('HRA'), false)
    assert.equal(formula.values.some(value => value.token === 'LOCATION_HRA_RATE'), false)
    assert.ok(view.catalogueCalls.every(args => args.length === 3), 'the editor uses the context-independent basic catalogue')
  } finally { view.close() }
})

test('editing one cell keeps unselected location/component formulas, categories and bindings byte-for-byte intact', async () => {
  const untouched = { id: 'hidden', workLocationId: 2, componentId: '11', calculationType: 'Formula', formula: '  BASIC * 5%  ', active: true }
  const doc = { ...document(), rules: [untouched], bindings: [{ templateId: 'Old', componentId: '11', source: 'LocationRule', scope: 'PerLocation' }] }
  const view = mount()
  try {
    await view.load(doc); view.choose('locations', [1]); view.choose('components', ['10'])
    view.cell('City A', 'HRA').onChange('BASIC * 30%'); view.render()
    assert.equal(view.dirtyStates.at(-1), true)
    view.choose('components', ['11'])
    view.button('Save location formulas').onClick(); view.button('Save location formulas').onClick(); view.render()
    assert.equal(view.saves.length, 1)
    const posted = view.saves[0].args[0]
    assert.deepEqual(posted.rules.find(rule => rule.id === 'hidden'), untouched)
    assert.deepEqual(posted.locations, doc.locations); assert.deepEqual(posted.bindings, doc.bindings)
    assert.equal(posted.rules.find(rule => rule.workLocationId === 1 && rule.componentId === '10').formula, 'BASIC * 30%')
    assert.equal(posted.rules.some(rule => rule.workLocationId === 1 && rule.componentId === '11'), false)
    view.saves[0].resolve({ ok: true, data: { ...posted, revision: 5 } }); await view.flush()
    assert.equal(view.dirtyStates.at(-1), false); assert.equal(view.saved.length, 1)
  } finally { view.close() }
})

test('clear/reset uses Main visibly while existing defaults and legacy typed rules retain their saved meaning', async () => {
  const direct = { id: 'direct', workLocationId: 1, componentId: '10', calculationType: 'Formula', formula: 'BASIC * 30%', active: true }
  const legacy = { id: 'legacy', workLocationId: 2, componentId: '11', calculationType: 'Percent', value: 25, active: true }
  const doc = { ...document(), rules: [direct, legacy] }, view = mount()
  try {
    await view.load(doc); view.choose('locations', [1]); view.choose('components', ['10'])
    assert.equal(view.cell('City A', 'HRA').value, 'BASIC * 30%')
    view.cell('City A', 'HRA').onChange(''); view.render()
    assert.equal(view.cell('City A', 'HRA').value, '', 'clearing must leave room to type a replacement')
    view.cell('City A', 'HRA').onChange('BASIC * 40%'); view.render()
    view.one(p => p['aria-label'] === 'Clear City A HRA formula').onClick(); view.render()
    assert.equal(view.cell('City A', 'HRA').value, 'BASIC * 10%')
    view.button('Save location formulas').onClick(); view.render()
    assert.deepEqual(view.saves[0].args[0].rules, [legacy])
  } finally { view.close() }
})

test('standalone Work Location editing never labels an unknown employee template as a Main zero', async () => {
  const view = mount({ props: { componentIds: undefined, templateLines: undefined, templateId: undefined, workLocationId: 1 } })
  try {
    await view.load(); view.choose('components', ['10'])
    assert.equal(view.cell('City A', 'HRA').value, '')
    assert.equal(view.cell('City A', 'HRA').placeholder, 'Use assigned template')
    assert.match(view.text(), /Employee template/); assert.doesNotMatch(view.text(), /Main: 0/)
    assert.equal(view.dirtyStates.at(-1), false)
  } finally { view.close() }
})

test('standalone Work Locations prefills the sole applicable saved template and retains saved rules after reload', async () => {
  const template = { id: 70, clientId: '42', name: 'Main', active: true, lines }
  const props = { componentIds: undefined, templateLines: undefined, templateId: undefined, workLocationId: 1, templates: [template,
    { ...template, id: 71, clientId: '43', name: 'Other client' }, { ...template, id: 72, active: false }] }
  const view = mount({ props })
  try {
    await view.load(); view.choose('components', ['10'])
    assert.equal(view.cell('City A', 'HRA').value, 'BASIC * 10%')
    assert.match(view.text(), /Template formulas:\s*Main/)
    assert.equal(view.one(p => p['aria-label'] === 'Location formula salary template'), undefined)
    view.cell('City A', 'HRA').onChange('BASIC * 20%'); view.render()
    view.button('Save location formulas').onClick(); view.render()
    const posted = view.saves[0].args[0], persisted = { ...posted, revision: 5 }
    view.saves[0].resolve({ ok: true, data: persisted }); await view.flush()
    view.button('Reload').onClick(); view.render(); await view.load(persisted)
    assert.equal(view.cell('City A', 'HRA').value, 'BASIC * 20%')
    assert.equal(view.dirtyStates.at(-1), false)
  } finally { view.close() }
})

test('standalone ambiguous templates require an explicit scoped choice while direct template entry keeps its unsaved formulas', async () => {
  const templates = [{ id: 70, clientId: '42', name: 'Main', active: true, lines },
    { id: 71, clientId: '42', name: 'Alternate', active: true, lines: lines.map(line => line.componentId === '10' ? { ...line, formula: 'BASIC * 30%' } : line) },
    { id: 72, clientId: '43', name: 'Other client', active: true, lines }]
  const view = mount({ props: { componentIds: undefined, templateLines: undefined, templateId: undefined, workLocationId: 1, templates } })
  try {
    await view.load()
    let picker = view.one(p => p['aria-label'] === 'Location formula salary template')
    assert.deepEqual(picker.options.map(option => option.value), ['70', '71'])
    assert.equal(picker.value, undefined); assert.equal(view.picker('components').disabled, true)
    picker.onChange('71'); view.render(); view.choose('components', ['10'])
    assert.equal(view.cell('City A', 'HRA').value, 'BASIC * 30%')
    view.render({ templateId: '70' })
    assert.equal(view.cell('City A', 'HRA').value, 'BASIC * 10%', 'an explicit saved template identity takes precedence over remembered standalone context')
    view.render({ templateLines: lines.map(line => line.componentId === '10' ? { ...line, formula: 'BASIC * 25%' } : line), templateId: '70' })
    assert.equal(view.cell('City A', 'HRA').value, 'BASIC * 25%')
    assert.equal(view.one(p => p['aria-label'] === 'Location formula salary template'), undefined)
    assert.equal(view.dirtyStates.at(-1), false)
  } finally { view.close() }
})

test('formula syntax is reviewed and an unavailable catalogue offers Retry instead of an endless Loading state', async () => {
  const view = mount()
  try {
    await view.load(); view.choose('locations', [1]); view.choose('components', ['10'])
    view.cell('City A', 'HRA').onChange('IF(BASIC'); view.render()
    assert.match(view.text(), /Review \s*1\s* formula cell/)
    assert.equal(view.button('Save location formulas').disabled, true)
    view.cell('City A', 'HRA').onChange('BASIC * 20%'); view.render()
    view.catalogue.error = 'Optional formula inputs failed'; view.render()
    assert.equal(view.button('Save location formulas').disabled, true)
    assert.match(view.text(), /Retry formula inputs before saving/)
    assert.doesNotMatch(view.text(), /Loading formula inputs before save/)
    view.button('Retry').onClick(); assert.equal(view.catalogue.retries, 1)
  } finally { view.close() }
})

test('load/save errors always settle and client switches abort and ignore stale rules or save responses', async () => {
  const failed = mount()
  try {
    failed.loads[0].reject(Error('Synthetic rules request failed')); await failed.flush()
    assert.match(failed.text(), /Synthetic rules request failed/)
    assert.equal(failed.button('Reload').disabled, false)
    assert.equal(failed.one((_, node) => node.type === 'Spin'), undefined)
  } finally { failed.close() }
  const view = mount()
  try {
    await view.load(); view.choose('locations', [1]); view.choose('components', ['10'])
    view.cell('City A', 'HRA').onChange('BASIC * 20%'); view.render()
    view.button('Save location formulas').onClick(); view.render()
    view.saves[0].reject(Error('Synthetic save failed')); await view.flush()
    assert.equal(view.busyStates.at(-1), false)
    assert.match(view.text(), /Synthetic save failed/)
    view.button('Save location formulas').onClick(); view.render()
    const save = view.saves[1]; view.render({ clientId: 43 })
    assert.equal(save.args[1].signal.aborted, true)
    save.resolve({ ok: true, data: { ...document(), revision: 5 } }); await view.flush()
    assert.equal(view.saved.length, 0)
    assert.doesNotMatch(view.text(), /Location formulas saved/)
    assert.equal(view.loads[0].args[1].signal.aborted, true)
  } finally { view.close() }
})
