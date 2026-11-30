import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const compile = file => ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const utilityModules = new Map()
function loadUtility(name) {
  if (utilityModules.has(name)) return utilityModules.get(name)
  const output = {}; utilityModules.set(name, output)
  new Function('exports', 'require', compile('../src/utils/' + name + '.ts'))(output, path => path.startsWith('./') ? loadUtility(path.slice(2)) : require(path))
  return output
}
const helpers = loadUtility('locationSalaryRules')
const empty = () => ({ schemaVersion: 1, clientId: 42, revision: 7, locations: [{ workLocationId: 1, cityCategory: 'Metro' }], rules: [], bindings: [] })
const rule = (value, extra = {}) => ({ id: 'rule-1', componentId: '10', workLocationId: 1, calculationType: 'MonthlyAmount', value, active: true, ...extra })
const component = (extra = {}) => ({ id: 10, name: 'Synthetic HRA', code: 'HRA', category: 'Earning', componentRole: 'Regular Earning', statutoryType: 'None', calculationType: 'Formula', proRata: true, formula: '', value: '', active: true, ...extra })

test('Main fallback displays the effective percentage expression rather than treating a saved rate as rupees', () => {
  const master = component({ calculationType: 'Percentage of Component', value: '40', baseComponent: 'BASIC' })
  assert.equal(helpers.locationTemplateFormula(master, { componentId: '10', value: '20', calculationType: 'Percentage of Component', baseComponent: 'DA' }), 'DA * 20%')
  assert.equal(helpers.locationTemplateFormula(master, { componentId: '10', value: '15%', calculationType: 'Percentage of CTC' }), 'CTC * 15%')
  assert.equal(helpers.locationTemplateFormula(master, { componentId: '10', value: '0', calculationType: 'Fixed Amount' }), '0')
  assert.equal(helpers.locationTemplateFormula(master, { componentId: '10', formula: 'ROUND(BASIC * 10%, 0)', value: '' }), 'ROUND(BASIC * 10%, 0)')
  assert.equal(helpers.locationTemplateFormula(master), '0', 'components outside the current template do not acquire a master formula')
  assert.equal(helpers.locationTemplateFormula(component({ formula: 'BASIC * 5%' }), { componentId: '10', formula: '  ', value: '' }), 'BASIC * 5%', 'blank whitespace follows the engine fallback')
})

test('an unbound saved numeric rule is not shown as effective for a different Main template', () => {
  const numeric = rule(20, { calculationType: 'Percent' })
  const doc = { ...empty(), rules: [numeric], bindings: [{ templateId: 'Old', componentId: '10', source: 'LocationRule', scope: 'PerLocation' }] }
  assert.equal(helpers.resolveLocationSalaryRule(doc, '10', 1, 'Main'), undefined)
  assert.equal(helpers.resolveLocationSalaryRule(doc, '10', 1, 'Old'), numeric)
  assert.equal(doc.rules[0], numeric, 'display resolution leaves saved legacy data intact')
})

test('an explicit location zero overrides a nonzero category default', () => {
  const doc = { ...empty(), rules: [rule(20, { id: 'category', workLocationId: null, cityCategory: 'Metro', calculationType: 'Percent' }), rule(0)] }
  assert.equal(helpers.resolveLocationSalaryRule(doc, '10', 1).value, 0)
  const cleared = helpers.replaceLocationSalaryRule(doc, { workLocationId: 1 }, '10', null)
  assert.equal(helpers.resolveLocationSalaryRule(cleared, '10', 1).value, 20)
  assert.equal(helpers.resolveLocationSalaryRule(cleared, '10', 2), undefined)
})

test('editing one matrix cell retains other locations, components and bindings', () => {
  const unrelated = rule(500, { id: 'other', componentId: '11', workLocationId: 2 })
  const doc = { ...empty(), rules: [rule(10), unrelated], bindings: [{ templateId: 'Main', componentId: '10', source: 'LocationRule', scope: 'PerLocation' }] }
  const result = helpers.replaceLocationSalaryRule(doc, { workLocationId: 1 }, '10', rule(0))
  assert.equal(result.rules.find(row => row.id === 'other'), unrelated)
  assert.equal(result.bindings, doc.bindings)
  assert.equal(result.locations, doc.locations)
  assert.equal(doc.rules[0].value, 10, 'the saved baseline is not mutated')
})

test('saving Main bindings retains all other template mappings and location rules', () => {
  const other = { templateId: 'Other', componentId: '10', source: 'Template', scope: 'Monthly' }
  const doc = { ...empty(), rules: [rule(1000)], bindings: [other, { templateId: 'Main', componentId: '10', source: 'LocationRule', scope: 'PerLocation' }] }
  const result = helpers.replaceTemplateLocationBindings(doc, 'Main', [{ templateId: '', componentId: '11', source: 'LocationRule', scope: 'Monthly' }])
  assert.deepEqual(result.bindings, [other, { templateId: 'Main', componentId: '11', source: 'LocationRule', scope: 'Monthly' }])
  assert.equal(result.rules, doc.rules)
  assert.equal(result.revision, 7)
})

test('blank and zero stay distinct; invalid decimal input is not silently accepted', () => {
  assert.equal(helpers.locationRuleValue(''), null)
  assert.equal(helpers.locationRuleValue('0'), 0)
  assert.equal(helpers.locationRuleValue('1.2500'), 1.25)
  for (const value of ['-1', '1,000', '₹100', '1.12345', 'Infinity', '1000000001']) assert.throws(() => helpers.locationRuleValue(value))
})

test('scope defaults keep monthly deductions/caps once and prorated earnings per part', () => {
  assert.equal(helpers.defaultLocationSalaryScope(component()), 'PerLocation')
  assert.equal(helpers.defaultLocationSalaryScope(component({ proRata: false })), 'Monthly')
  assert.equal(helpers.defaultLocationSalaryScope(component({ proRata: false, calculationType: 'Daily Rate' })), 'PerLocation')
  assert.equal(helpers.defaultLocationSalaryScope(component({ category: 'Deduction' })), 'Monthly')
  assert.equal(helpers.defaultLocationSalaryScope(component({ category: 'Benefit' })), 'Monthly')
  assert.equal(helpers.defaultLocationSalaryScope(component({ statutoryType: 'PF' })), 'Monthly')
  assert.equal(helpers.defaultLocationSalaryScope(component({ category: 'Correction', componentRole: 'Deduction Correction' })), 'Monthly')
  assert.equal(helpers.defaultLocationSalaryScope(component(), { componentId: '10', value: '', proRataOverride: 'false' }), 'Monthly')
})

test('rule tokens keep percentage points distinct from money or daily rates', () => {
  assert.equal(helpers.locationSalaryToken('hra', 'Percent'), 'LOCATION_HRA_RATE')
  assert.equal(helpers.locationSalaryToken('TEL_ALLOW', 'MonthlyAmount'), 'LOCATION_TEL_ALLOW_VALUE')
  assert.equal(helpers.locationSalaryToken('WAGES', 'DailyRate'), 'LOCATION_WAGES_VALUE')
})

test('formula zero is explicit while clearing removes only that override and keeps opaque legacy mappings', () => {
  const opaque = { templateId: 'Old', componentId: '10', source: 'LocationRule', scope: 'PerLocation' }
  const original = { ...empty(), rules: [rule(20, { calculationType: 'Percent', baseComponentCode: 'BASIC' }), rule(300, { id: 'other', componentId: '11' })], bindings: [opaque] }
  assert.equal(helpers.locationRuleFormulaText(original.rules[0]), '', 'legacy 20 never becomes a new formula 20 or 20%')
  assert.match(helpers.locationRuleLegacyHint(original.rules[0]), /20%/)
  const zero = helpers.replaceLocationFormula(original, { workLocationId: 1 }, '10', '0', 'rule-1')
  assert.deepEqual(zero.rules.find(value => value.componentId === '10'), { id: 'rule-1', componentId: '10', workLocationId: 1, calculationType: 'Formula', formula: '0', value: null, active: true })
  assert.equal(zero.bindings, original.bindings)
  const cleared = helpers.replaceLocationFormula(zero, { workLocationId: 1 }, '10', '', 'rule-1')
  assert.deepEqual(cleared.rules, [original.rules[1]])
  assert.equal(cleared.bindings, original.bindings)
  assert.equal(original.rules[0].value, 20)
})

test('location formula diagnostics validate syntax and normal tokens without evaluating missing amounts', () => {
  const known = new Set(['BASIC', 'DA', 'PAYROLL_DAYS', 'PAYABLE_DAYS'])
  assert.deepEqual(helpers.validateLocationRuleFormula('IF(BASIC + DA >= 25000, 125, (BASIC + DA) * 0.5%)', known), [])
  assert.deepEqual(helpers.validateLocationRuleFormula('IF(PAYROLL_DAYS=0, 0, BASIC / PAYROLL_DAYS)', known), [])
  assert.deepEqual(helpers.validateLocationRuleFormula('', known), [])
  assert.ok(helpers.validateLocationRuleFormula('ROUND(BASIC * 10%', known).length)
  assert.match(helpers.validateLocationRuleFormula('MISSING + BASIC', known)[0], /Unknown value/)
})

test('only reserved technical tokens are hidden; legitimate LOCATION-prefixed components stay available', () => {
  const known = helpers.locationRuleKnownTokens(['BASIC', 'HRA', 'HRA_MONTHLY', 'LOCATION_HRA_RATE', 'LOCATION_TEL_VALUE', 'LOCATION_ALLOWANCE', 'LOCATION_PAY', 'LOCATION_BONUS'], { code: 'HRA' })
  assert.deepEqual([...known], ['BASIC', 'LOCATION_ALLOWANCE', 'LOCATION_PAY', 'LOCATION_BONUS'])
  assert.deepEqual(helpers.validateLocationRuleFormula('LOCATION_ALLOWANCE + BASIC * 10%', known), [])
  assert.match(helpers.validateLocationRuleFormula('LOCATION_HRA_RATE', known)[0], /Unknown value/)
})

test('blank direct formula inherits a category formula or Main without manufacturing zero', () => {
  const doc = { ...empty(), rules: [{ id: 'category', componentId: '10', cityCategory: 'Metro', calculationType: 'Formula', formula: 'BASIC * 10%', value: null, active: true }] }
  assert.equal(helpers.locationRuleFormulaText(helpers.resolveLocationSalaryRule(doc, '10', 1)), 'BASIC * 10%')
  assert.equal(helpers.resolveLocationSalaryRule(doc, '10', 2), undefined)
  assert.equal(helpers.locationRuleFormulaText(undefined), '')
})

test('unused legacy numeric exact does not hide a new category formula, but an exact legacy template binding remains typed', () => {
  const numeric = rule(20, { calculationType: 'Percent' })
  const category = { id: 'category', componentId: '10', cityCategory: 'metro', calculationType: 'Formula', formula: 'BASIC * 10%', value: null, active: true }
  const doc = { ...empty(), rules: [numeric, category], bindings: [{ templateId: 'Old', componentId: '10', source: 'LocationRule', scope: 'PerLocation' }] }
  assert.equal(helpers.resolveLocationSalaryRule(doc, '10', 1), category)
  assert.equal(helpers.resolveLocationSalaryRule(doc, '10', 1, 'Main'), category)
  assert.equal(helpers.resolveLocationSalaryRule(doc, '10', 1, 'Old'), numeric)
})

test('a location source cannot silently ignore its rate while the Main formula keeps an old percentage', () => {
  const doc = { ...empty(), rules: [rule(20, { calculationType: 'Percent' })] }
  const bindings = [{ templateId: 'Main', componentId: '10', source: 'LocationRule', scope: 'PerLocation' }]
  const master = component()
  assert.match(helpers.locationSalaryBindingProblems(doc, bindings, [master], [{ componentId: '10', value: '', calculationType: 'Formula', formula: 'BASIC * 20%' }])[0], /LOCATION_HRA_RATE/)
  assert.deepEqual(helpers.locationSalaryBindingProblems(doc, bindings, [master], [{ componentId: '10', value: '', calculationType: 'Formula', formula: 'BASIC * LOCATION_HRA_RATE / 100' }]), [])
  assert.deepEqual(helpers.locationSalaryBindingProblems(doc, [{ ...bindings[0], source: 'Template' }], [master], [{ componentId: '10', value: '', calculationType: 'Formula', formula: 'BASIC * 20%' }]), [])
})

function service(transport) {
  const output = {}
  new Function('exports', 'require', compile('../src/services/locationSalaryRulesService.ts'))(output, name => {
    if (name === './apiClient') return transport
    throw Error(name)
  })
  return output
}
test('configuration fetch fails closed for empty, foreign or malformed success responses', async () => {
  for (const data of [null, { ...empty(), clientId: 43 }, { ...empty(), revision: -1 }]) {
    const result = await service({ getJsonResult: async () => ({ ok: true, data, error: '', status: 200 }) }).getLocationSalaryRules(42)
    assert.equal(result.ok, false)
    assert.deepEqual(result.data.rules, [])
  }
})

test('the rules deadline covers a stalled body and caller cancellation reaches the request', async () => {
  const api = service({ getJsonResult: (_url, data, options) => new Promise(resolve => options.signal.addEventListener('abort', () => resolve({ ok: false, data, error: 'Cancelled', status: 0 }), { once: true })) })
  const timed = await api.getLocationSalaryRules(42, { timeoutMs: 5 })
  assert.equal(timed.ok, false); assert.match(timed.error, /timed out/)
  const controller = new AbortController(), pending = api.getLocationSalaryRules(42, { signal: controller.signal })
  controller.abort()
  const cancelled = await pending
  assert.equal(cancelled.ok, false); assert.equal(cancelled.error, 'Cancelled')
})

test('save sends the original revision and full untouched mappings, and rejects an unconfirmed version', async () => {
  let request
  const doc = { ...empty(), rules: [rule(0)], bindings: [{ templateId: 'Main', componentId: '10', source: 'LocationRule', scope: 'PerLocation' }] }
  const api = service({ putJson: async (url, body) => { request = { url, body }; return { ok: true, data: doc, error: '', status: 200 } } })
  const result = await api.saveLocationSalaryRules(doc)
  assert.equal(result.ok, false, 'same revision cannot falsely confirm a saved mapping')
  assert.equal(request.url, '/api/clients/42/location-salary-rules')
  assert.equal(request.body.expectedRevision, 7)
  assert.equal(request.body.formulaRulesEnabled, true)
  assert.equal(request.body.rules[0].value, 0)
  assert.equal(request.body.bindings, doc.bindings)
})
