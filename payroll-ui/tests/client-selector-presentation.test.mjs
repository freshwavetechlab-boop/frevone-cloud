import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const compile = file => ts.transpileModule(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const load = file => {
  const exports = {}
  new Function('exports', 'require', compile(file))(exports, name => {
    if (name === 'react/jsx-runtime') return jsx
    if (name === 'antd' || name === '@ant-design/icons') return new Proxy({}, { get: (_, key) => String(key) })
    if (name === './ClientOption') return client
    if (name === '../hooks/useClientMetadata') return { useClientMetadata: () => new Map(), enrichClientChoice: choice => choice }
    return {}
  })
  return exports
}
const client = load('components/ClientOption.tsx')
const SearchSelect = load('components/SearchSelect.tsx').default
const PayrollScopeSelect = load('components/PayrollScopeSelect.tsx').default
const resolve = node => Array.isArray(node) ? node.map(resolve) : node && typeof node.type === 'function' ? resolve(node.type(node.props)) : node?.props ? { ...node, props: { ...node.props, children: resolve(node.props.children) } } : node
const walk = (predicate, node) => Array.isArray(node) ? node.flatMap(item => walk(predicate, item)) : node?.props ? [...(predicate(node.props, node) ? [node.props] : []), ...walk(predicate, node.props.children)] : []
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? text(node.props.children) : ''
const logo = 'data:image/png;base64,client-logo'

test('shared client options retain authorized values, uploaded logos, employee counts and searchable name/code', () => {
  const choices = [client.clientChoice({ id: 7, name: 'Synthetic Research Client', code: 'C007', logoDataUrl: logo, activeEmployeeCount: 104 }), { ...client.clientChoice({ id: 8, name: 'Empty client', code: 'C008', activeEmployeeCount: 0 }), disabled: true }]
  const props = client.clientSelectProps(choices)
  assert.deepEqual(props.options.map(option => [option.value, option.disabled]), [[7, undefined], [8, true]])
  assert.equal(props.optionLabelProp, 'selectedLabel')
  assert.equal(props.filterOption('c007', props.options[0]), true)
  assert.equal(props.filterOption(' RESEARCH ', props.options[0]), true)
  assert.equal(props.filterOption('unrelated', props.options[0]), false)
  for (const label of ['label', 'selectedLabel']) {
    const rendered = resolve(props.options[0][label])
    assert.equal(walk((_, node) => node.type === 'img', rendered)[0].src, logo)
    assert.equal(walk(p => p['aria-label'] === '104 employees', rendered).length, 1)
    assert.equal(walk(p => p.className === 'client-choice-dot has-data', rendered).length, 1)
  }
  assert.match(text(resolve(props.options[0].label)), /C007/)
  assert.doesNotMatch(text(resolve(props.options[0].selectedLabel)), /C007/)
  assert.match(resolve(props.options[1].label).props.className, /is-empty/)
})

test('module data status, configured red markers and pending status retain their own meaning', () => {
  const choice = { value: 7, label: 'Client', count: 10, available: false, hasTemplate: true }
  const row = resolve(client.ClientOptionLabel({ choice }))
  assert.match(row.props.className, /is-empty/)
  assert.equal(walk(p => p['aria-label'] === 'Salary template configured', row).length, 1)
  assert.equal(walk(p => p['aria-label'] === '10 employees', row).length, 1)
  const monthly = resolve(client.ClientOptionLabel({ choice: { ...choice, hasTemplate: false, available: true, hasPayroll: true }, availabilityKind: 'monthly-payroll' }))
  assert.equal(walk(p => p['aria-label'] === 'Payroll exists for selected month', monthly).length, 1)
  assert.equal(walk(p => p['aria-label'] === 'Payroll exists · any month or location', monthly).length, 1)
  const pending = resolve(client.ClientOptionLabel({ choice, indicatorsPending: true }))
  assert.equal(walk(p => p['aria-label'] === 'Checking availability', pending).length, 1)
  assert.equal(walk(p => p['aria-label'] === '10 employees', pending).length, 0)
  assert.equal(walk(p => p['aria-label'] === 'Salary template configured', pending).length, 0)
})

test('missing counts stay unknown and clients without uploaded logos do not get a substitute image', () => {
  const unknown = resolve(client.ClientOptionLabel({ choice: client.clientChoice({ id: 7, name: 'No logo or count', code: '' }) }))
  assert.equal(walk((_, node) => node.type === 'img', unknown).length, 0)
  assert.equal(walk(p => p.className?.startsWith('client-choice-count'), unknown).length, 0)
  assert.equal(walk(p => p['aria-label'] === 'Data status unavailable', unknown).length, 1)
  const image = walk((_, node) => node.type === 'img', resolve(client.ClientOptionLabel({ choice: { value: 7, label: 'Client', logoDataUrl: logo } })))[0]
  const target = { hidden: false }; image.onError({ currentTarget: target })
  assert.equal(target.hidden, true)
  image.onLoad({ currentTarget: target })
  assert.equal(target.hidden, false)
})

test('SearchSelect uses the same client presentation even without a code and keeps ordinary selectors/change contracts', () => {
  const changes = []
  const scoped = SearchSelect({ value: 7, options: [client.clientChoice({ id: 7, name: 'Client', code: '', logoDataUrl: logo, activeEmployeeCount: 3 })], onChange: value => changes.push(value), disabled: true })
  assert.equal(scoped.props.value, '7')
  assert.equal(scoped.props.disabled, true)
  assert.equal(scoped.props.optionLabelProp, 'selectedLabel')
  assert.equal(scoped.props.options[0].logoDataUrl, logo)
  scoped.props.onChange(undefined); scoped.props.onChange('7')
  assert.deepEqual(changes, ['', '7'])
  const ordinary = SearchSelect({ value: 'P', options: [{ value: 'P', label: 'Present' }, { value: 'A', label: 'Absent' }] })
  assert.equal(ordinary.props.optionFilterProp, 'label')
  assert.deepEqual(ordinary.props.options.map(option => option.label), ['Present', 'Absent'])
})

test('PayrollScopeSelect shares the renderer while preserving selection type, disabled state and location availability', () => {
  const changes = [], choices = [{ value: 7, label: 'Client', code: 'C007', logoDataUrl: logo, count: 12, hasPayroll: true }]
  const selected = PayrollScopeSelect({ value: '7', options: choices, onChange: value => changes.push(value), disabled: true, ariaLabel: 'Client' })
  assert.equal(selected.props.value, 7)
  assert.equal(selected.props.disabled, true)
  assert.equal(selected.props.optionFilterProp, 'searchText')
  selected.props.onChange(7)
  assert.deepEqual(changes, [7])
  const missing = PayrollScopeSelect({ value: 99, options: choices, onChange() {}, ariaLabel: 'Client' })
  assert.equal(missing.props.value, undefined)
  const location = PayrollScopeSelect({ value: 1, options: [{ value: 1, label: 'HQ', count: 5, available: false }], onChange() {}, ariaLabel: 'Location', availabilityKind: 'monthly-payroll' })
  assert.equal(walk(p => p['aria-label'] === 'No saved payroll for selected month', resolve(location.props.options[0].label)).length, 1)
})

test('requested module entry points route client selections through the shared renderer', () => {
  const modules = {
    Dashboard: ['pages/DashboardPage.tsx', /\.map\(clientChoice\)/],
    Settings: ['pages/SettingsPage.tsx', /clientSelectProps\(clients\.map/],
    Employees: ['pages/EmployeePage.tsx', /employeeClientOptions\(clients/],
    Attendance: ['pages/PayrollAttendancePage.tsx', /clients\.map\(clientChoice\)/],
    Payroll: ['components/PayRunsPanel.tsx', /\.\.\.clientChoice\(client\)/],
    Travel: ['pages/TravelAdvancesPage.tsx', /clients\.map\(clientChoice\)/],
    Security: ['components/SecurityPanel.tsx', /clientSelectProps\(clients\.map\(clientChoice\)\)/],
    Workflows: ['components/WorkflowAdmin.tsx', /\.map\(clientChoice\)/],
    Reports: ['pages/ReportingPage.tsx', /clients\.map\(clientChoice\)/],
    'Payslip reports': ['components/PayslipRegister.tsx', /clientSelectProps\(clients\.map/],
    'Excel payslips': ['components/ExcelPayslips.tsx', /clientSelectProps\(clients\.map/],
  }
  for (const [module, [file, shared]] of Object.entries(modules)) assert.match(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), shared, module)
  const shell = readFileSync(new URL('../src/SettingsApp.tsx', import.meta.url), 'utf8')
  assert.match(shell, /ClientOptionLabel choice=\{clientChoice\(scopedClient\)\}/, 'Fixed client scope shares uploaded logo and count rendering')
  assert.match(shell, /<ClientMetadataProvider><div className=\{shellClassName\}>/, 'One provider enriches selectors across every shell module inside the agentic providers')
})
