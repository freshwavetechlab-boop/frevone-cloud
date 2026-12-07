import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
const require = createRequire(import.meta.url)
const { renderToStaticMarkup } = require('react-dom/server')
const exported = {}
const source = readFileSync(new URL('../src/components/ViewMenu.tsx', import.meta.url), 'utf8')
new Function('exports', 'require', ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText)(exported, name => name.endsWith('.css') ? {} : require(name))
const control = props => exported.default(props).props.children[1]
const change = (select, value) => select.props.onChange({ target: { value } })

test('native dropdown contains all layout options and preserves the selected layout', () => {
  const selected = []
  const props = { value: 'Cards', options: [{value:'Cards',label:'Card view'}, {value:'Table',label:'Table view'}], onChange: value => selected.push(value) }
  const tree = exported.default(props)
  const html = renderToStaticMarkup(tree)
  assert.match(html, /<select[^>]*aria-label="Change view"/)
  assert.match(html, /<option value="Cards" selected="">Card view<\/option>/)
  assert.match(html, /<option value="Table">Table view<\/option>/)
  const select = control(props)
  change(select, 'Cards')
  assert.deepEqual(selected, [])
  change(select, 'Table')
  assert.deepEqual(selected, ['Table'])
  assert.match(renderToStaticMarkup(exported.default({...props,value:selected[0]})), /<option value="Table" selected="">Table view<\/option>/)
})

test('disabled and unknown options cannot change the view; numeric values keep their type', () => {
  const selected = []
  const props = { value: 1, options: [{ value: 1, label: 'Board' }, { value: 2, label: 'Table', disabled: true }, { value: 3, label: 'Flow' }], onChange: value => selected.push(value) }
  const disabled = control({ ...props, disabled: true })
  assert.equal(disabled.props.disabled, true)
  change(disabled, '3')
  const select = control(props)
  change(select, '2')
  change(select, 'unknown')
  assert.deepEqual(selected, [])
  change(select, '3')
  assert.deepEqual(selected, [3])
})

test('a single supported layout does not render a useless view control', () => {
  assert.equal(exported.default({ value: 'Table', options: ['Table'] }), null)
})
