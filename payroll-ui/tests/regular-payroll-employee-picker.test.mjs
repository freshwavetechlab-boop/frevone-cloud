import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const source = ts.transpileModule(readFileSync(new URL('../src/components/RegularPayrollEmployeePicker.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const employee = (id, extras = {}) => ({ id, clientId: 7, employeeCode: `EMP${String(id).padStart(2, '0')}`, firstName: `Employee ${id}`, lastName: 'Synthetic', isActive: true, ...extras })
const text = node => Array.isArray(node) ? node.map(text).join('') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? text(node.props.children) : ''

function mount(extra = {}) {
  const slots = [], emissions = []
  let cursor = 0, tree, dirty = true, effects = [], props
  const changed = (a, b) => !a || !b || a.length !== b.length || a.some((value, index) => !Object.is(value, b[index]))
  const react = {
    useState: initial => { const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial; return [slots[index], next => { const value = typeof next === 'function' ? next(slots[index]) : next; if (!Object.is(value, slots[index])) { slots[index] = value; dirty = true } }] },
    useRef: initial => { const index = cursor++; return slots[index] ||= { current: initial } },
    useMemo: (build, deps) => { const index = cursor++; if (!slots[index] || changed(slots[index].deps, deps)) slots[index] = { deps, value: build() }; return slots[index].value },
    useEffect: (effect, deps) => { const index = cursor++; if (!slots[index] || changed(slots[index].deps, deps)) { slots[index] = { deps }; effects.push(effect) } },
  }
  const exports = {}
  new Function('exports', 'require', source)(exports, path => {
    if (path === 'react') return react
    if (path === 'react/jsx-runtime') return jsx
    if (path === 'antd') return { Button: 'Button', Select: 'Select', Radio: { Group: 'Radio.Group' } }
    if (path.endsWith('.css')) return {}
    throw Error(`Unexpected runtime dependency ${path}`)
  })
  props = { clientId: 7, employees: [employee(1), employee(2)], includedIds: [1], ...extra, onChange: ids => { emissions.push(ids); props = { ...props, includedIds: ids }; dirty = true } }
  const render = () => {
    let iterations = 0
    do { dirty = false; cursor = 0; effects = []; tree = exports.default(props); const pending = effects; effects = []; pending.forEach(effect => effect()); if (++iterations > 25) throw Error('Picker hooks did not settle') } while (dirty)
  }
  const all = (predicate, node) => Array.isArray(node) ? node.flatMap(child => all(predicate, child)) : node?.props ? [...(predicate(node.props, node) ? [node.props] : []), ...all(predicate, node.props.children)] : []
  const one = predicate => all(predicate, tree)[0]
  render()
  return { render, emissions, update: next => { props = { ...props, ...next }; dirty = true; render() },
    one, mode: () => one(p => p['aria-label'] === 'Payroll employee selection mode'), single: () => one(p => p['data-testid'] === 'regular-payroll-single-employee'),
    multiple: () => one(p => p['data-testid'] === 'regular-payroll-multiple-employees'), button: label => one(p => text(p.children) === label), text: () => text(tree) }
}

test('one selected employee is visible by code and name and searchable by either', () => {
  const h = mount()
  assert.equal(h.mode().value, 'one')
  assert.equal(h.single().value, 1)
  assert.equal(h.single().options[0].label, 'EMP01 · Employee 1 Synthetic')
  assert.equal(h.single().filterOption('emp02', h.single().options[1]), true)
  assert.equal(h.single().filterOption('EMPLOYEE 2', h.single().options[1]), true)
  assert.equal(h.single().filterOption('absent', h.single().options[1]), false)
  assert.deepEqual(h.emissions, [])
})

test('single choice replaces the entire selection and clearing never means all', () => {
  const h = mount()
  h.single().onChange(2); h.render()
  assert.deepEqual(h.emissions, [[2]])
  assert.equal(h.single().value, 2)
  h.single().onChange(undefined); h.render()
  assert.deepEqual(h.emissions, [[2], []])
  assert.equal(h.single().value, undefined)
  assert.match(h.text(), /0 selected/)
})

test('switching a bulk roster to One employee clears it rather than selecting the first person', () => {
  const h = mount({ includedIds: [1, 2] })
  assert.equal(h.mode().value, 'multiple')
  h.mode().onChange({ target: { value: 'one' } }); h.render()
  assert.equal(h.mode().value, 'one')
  assert.equal(h.single().value, undefined)
  assert.deepEqual(h.emissions, [[]])
  h.single().onChange(2); h.render()
  assert.deepEqual(h.emissions, [[], [2]])
})

test('multiple mode selects all only from the active client policy/location roster', () => {
  const h = mount({ employees: [employee(1), employee(2), employee(1), employee(3, { clientId: 8 }), employee(4, { isActive: false }), employee(0)], includedIds: [] })
  h.mode().onChange({ target: { value: 'multiple' } }); h.render()
  assert.deepEqual(h.multiple().options.map(option => option.value), [1, 2])
  h.button('Select all (2)').onClick(); h.render()
  assert.deepEqual(h.emissions, [[1, 2]])
  h.button('Clear selection').onClick(); h.render()
  assert.deepEqual(h.emissions, [[1, 2], []])
  assert.equal(h.mode().value, 'multiple')
})

test('foreign, duplicate, malformed and stale roster IDs never emit a selection', () => {
  const h = mount({ includedIds: [1, 2] })
  for (const ids of [[1, 99], [1, 1], ['1'], [-1], [1.5]]) h.multiple().onChange(ids)
  assert.deepEqual(h.emissions, [])
  const oldChange = h.multiple().onChange
  h.update({ clientId: 8, employees: [employee(3, { clientId: 8 })], includedIds: [] })
  oldChange([1]); h.render()
  assert.deepEqual(h.emissions, [])
  h.multiple().onChange([3]); h.render()
  assert.deepEqual(h.emissions, [[3]])
})

test('disabled or loading controls reject even previously captured event handlers', () => {
  for (const state of [{ disabled: true }, { loading: true }]) {
    const h = mount({ includedIds: [1, 2] })
    const select = h.multiple().onChange, mode = h.mode().onChange, clear = h.button('Clear selection').onClick, all = h.button('Select all (2)').onClick
    h.update(state)
    assert.equal(h.mode().disabled, true)
    assert.equal(h.multiple().disabled, true)
    select([2]); mode({ target: { value: 'one' } }); clear(); all(); h.render()
    assert.deepEqual(h.emissions, [])
  }
})

test('external bulk selection enables Multiple mode and one or empty selection does not reset it', () => {
  const h = mount()
  h.update({ includedIds: [1, 2] })
  assert.equal(h.mode().value, 'multiple')
  h.multiple().onChange([2]); h.render()
  assert.equal(h.mode().value, 'multiple')
  h.multiple().onChange([]); h.render()
  assert.equal(h.mode().value, 'multiple')
  assert.deepEqual(h.multiple().value, [])
})

test('out-of-scope existing IDs are not shown as valid and an empty roster cannot select anybody', () => {
  const h = mount({ includedIds: [99] })
  assert.equal(h.single().value, undefined)
  assert.match(h.text(), /Review the employee selection/)
  h.single().onChange(99)
  assert.deepEqual(h.emissions, [])
  h.update({ employees: [], includedIds: [] })
  h.mode().onChange({ target: { value: 'multiple' } }); h.render()
  assert.equal(h.button('Select all (0)').disabled, true)
  h.button('Select all (0)').onClick(); h.render()
  assert.deepEqual(h.emissions, [])
})

test('saved run note explains that employee choices prepare a new payroll without running anything', () => {
  const h = mount({ savedRunId: 17 })
  assert.match(h.text(), /Saved run #17 remains in Run history/)
  assert.deepEqual(h.emissions, [])
  h.single().onChange(2); h.render()
  assert.deepEqual(h.emissions, [[2]])
})
