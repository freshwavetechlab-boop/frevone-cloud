import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const compile = file => ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const helpers = {}
new Function('exports', compile('../src/utils/locationSimulation.ts'))(helpers)
const row = (id, present, payable = present) => ({ workLocationId: id, presentDays: String(present), payableDays: String(payable) })

test('location formulas activate automatically only for components included in Main and retain fallback inputs', () => {
  const document = { formulaRulesEnabled: true, bindings: [], rules: [{ componentId: 'HRA', active: true, calculationType: 'Formula', formula: 'BASIC*20%', workLocationId: 1 }] }
  const context = helpers.locationSimulationRuleContext(document, 'Main', ['BASIC', 'HRA'])
  assert.equal(context.enabled, true)
  assert.deepEqual(context.automaticComponentIds, ['HRA'])
  assert.deepEqual(context.locationComponentIds, [], 'a different location may still need the employee HRA input')
  assert.equal(helpers.locationSimulationRuleContext(document, 'Another', ['BASIC']).enabled, false)
  document.rules[0].formula = '0'
  assert.equal(helpers.locationSimulationRuleContext(document, 'Main', ['HRA']).enabled, true)
  document.rules[0].formula = ' '
  assert.equal(helpers.locationSimulationRuleContext(document, 'Main', ['HRA']).enabled, false)
})

test('clearing a final rule in formula mode restores Main without silently changing legacy strict bindings', () => {
  const document = { bindings: [{ templateId: 'Main', componentId: 'HRA', source: 'LocationRule' }], rules: [] }
  assert.equal(helpers.locationSimulationRuleContext(document, 'Main', ['HRA']).enabled, true)
  document.formulaRulesEnabled = true
  assert.equal(helpers.locationSimulationRuleContext(document, 'Main', ['HRA']).enabled, false)
  document.rules.push({ componentId: 'HRA', active: true, calculationType: 'Percent', value: 20 })
  const partial = helpers.locationSimulationRuleContext(document, 'Main', ['HRA'])
  assert.equal(partial.enabled, true)
  assert.deepEqual(partial.locationComponentIds, [], 'only the native selected-location result can prove that no Main fallback is needed')
})

test('two location rows share one divisor and preserve half days', () => {
  const rows = [row(1, 15.5), row(2, 15.5)], before = JSON.stringify(rows)
  const prepared = helpers.prepareLocationSimulation(rows, 31)
  assert.equal(prepared.valid, true)
  assert.equal(prepared.presentDays, 31)
  assert.equal(prepared.payableDays, 31)
  assert.deepEqual(prepared.inputs, [{ workLocationId: 1, presentDays: 15.5, payableDays: 15.5 }, { workLocationId: 2, presentDays: 15.5, payableDays: 15.5 }])
  assert.equal(JSON.stringify(rows), before)
})

test('missing days stay pending while explicit zero is a complete override', () => {
  assert.equal(helpers.prepareLocationSimulation([row(1, 0)], 30).valid, true)
  assert.equal(helpers.prepareLocationSimulation([row(1, '', 0)], 30).valid, false)
  assert.equal(helpers.prepareLocationSimulation(undefined, 30).presentDays, null)
  assert.equal(helpers.prepareLocationSimulation([row(1, 10), row(2, '', '')], 30).payableDays, null)
})

test('location attendance rejects duplicates, overcounted days and invalid divisor without distributing a difference', () => {
  assert.match(helpers.prepareLocationSimulation([row(1, 15), row(1, 15)], 30).error, /twice/)
  assert.match(helpers.prepareLocationSimulation([row(1, 20), row(2, 20)], 31).error, /Combined/)
  for (const rows of [[row(0, 1)], [row(1, -1)], [row(1, 'NaN')], [row(1, 1.00001)]]) assert.equal(helpers.prepareLocationSimulation(rows, 31).valid, false)
  for (const divisor of [null, 0, 32, 30.5]) assert.equal(helpers.prepareLocationSimulation([row(1, 1)], divisor).valid, false)
})

test('saved pending parts and zero retain their meaning in the temporary controls', () => {
  const result = { locationInputs: [{ workLocationId: 1, presentDays: null, payableDays: null }, { workLocationId: 2, presentDays: 0, payableDays: 0 }] }
  assert.deepEqual(helpers.savedLocationSimulationRows(result), [row(1, '', ''), row(2, 0)])
  assert.equal(helpers.managedLocationSimulation(result), true)
  assert.deepEqual(helpers.savedLocationSimulationRows({ locationAllocations: { origin: 'Legacy', parts: [row(1, 10)] } }), [])
})

test('temporary location records cannot submit browser salary rates or monetary values', () => {
  const parsed = helpers.parseLocationSimulationRows(JSON.stringify([{ ...row(1, 15), rate: 999, BASIC: 900000 }]))
  assert.deepEqual(helpers.prepareLocationSimulation(parsed, 30).inputs, [{ workLocationId: 1, presentDays: 15, payableDays: 15 }])
  assert.equal(helpers.parseLocationSimulationRows(undefined), undefined)
  for (const value of ['not-json', '{}', '[{"workLocationId":"1","presentDays":"1","payableDays":"1"}]']) assert.throws(() => helpers.parseLocationSimulationRows(value))
})

const output = {}
new Function('exports', 'require', compile('../src/components/LocationSimulationControls.tsx'))(output, name => {
  if (name === 'react') return {}
  if (name === 'react/jsx-runtime') return jsx
  if (name === 'antd') return Object.fromEntries(['Alert', 'Button', 'Input', 'Select', 'Spin'].map(key => [key, key]))
  if (name === '@ant-design/icons') return new Proxy({}, { get: (_, key) => String(key) })
  if (name === '../utils/locationSimulation') return helpers
  if (name === '../services/apiClient' || name === '../services/locationSalaryRulesService' || name.endsWith('.css')) return {}
  throw Error(name)
})
const flatten = node => Array.isArray(node) ? node.flatMap(flatten) : node?.props ? [node, ...flatten(node.props.children)] : []
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? text(node.props.children) : ''
const locations = [{ id: 1, name: 'Location A', city: 'City A' }, { id: 2, name: 'Location B', city: 'City B' }]
function controls(extra = {}) {
  const changes = [], references = []
  const props = { locations, rows: [], payrollDays: 31, onChange: rows => changes.push(rows), onReferenceChange: id => references.push(id), ...extra }
  const tree = output.default(props), nodes = flatten(tree)
  return { changes, references, tree, nodes, find: label => nodes.find(node => node.props['aria-label'] === label)?.props, button: label => nodes.find(node => node.type === 'Button' && text(node) === label)?.props }
}

test('template location is explicitly chosen and default attendance does not choose the first location', () => {
  const view = controls({ defaultPresentDays: 0, defaultPayableDays: 0 })
  assert.equal(view.find('Simulation location 1').value, undefined)
  assert.equal(view.find('Simulation location 1 present days').value, '0')
  assert.deepEqual(view.changes, [])
  view.find('Simulation location 1').onChange(2)
  assert.deepEqual(view.changes, [[row(2, 0)]])
})

test('split controls edit only the selected employee/location part and never auto-pick a reference', () => {
  const saved = [row(1, 15), row(2, 16)], before = JSON.stringify(saved)
  const view = controls({ rows: saved })
  assert.equal(view.find('Simulation monthly reference location'), undefined)
  assert.equal(view.find('Simulation location 2').options.find(option => option.value === 1).disabled, true)
  view.find('Simulation location 2 payable days').onChange({ target: { value: '15.5' } })
  assert.deepEqual(view.changes[0], [row(1, 15), row(2, 16, 15.5)])
  assert.equal(JSON.stringify(saved), before)
  assert.deepEqual(view.references, [], 'monthly ambiguity remains a rule review, not a location choice')
})

test('breakdown displays native per-part values and monthly components only once', () => {
  const result = { lines: [{ name: 'HRA', code: 'HRA', formula: 'BASIC * LOCATION_HRA_RATE / 100', earned: 4700, locationParts: [{ workLocationId: 1, presentDays: 15, payableDays: 15, earned: 1500 }, { workLocationId: 2, presentDays: 16, payableDays: 16, earned: 3200 }] }, { name: 'Recovery', code: 'RECOVERY', formula: '100', earned: 100, locationParts: [{ workLocationId: 1, scope: 'Monthly', earned: 0 }, { workLocationId: 2, scope: 'Monthly', earned: 0 }] }] }
  const tree = output.LocationSimulationBreakdown({ result, locations })
  const rows = flatten(tree).filter(node => node.type === 'tr')
  assert.equal(rows.length, 4, 'header + two HRA parts + one monthly recovery')
  assert.match(text(tree), /1,500/)
  assert.match(text(tree), /3,200/)
  assert.match(text(tree), /Employee monthly total/)
  assert.equal(rows.filter(node => text(node).includes('Recovery')).length, 1)
})
