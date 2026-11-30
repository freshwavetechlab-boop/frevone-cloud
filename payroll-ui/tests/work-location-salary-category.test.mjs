import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const read = file => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
const exports = {}
new Function('exports', 'require', ts.transpileModule(read('components/WorkLocationSalaryCategory.tsx'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText)(exports, name => name === 'react/jsx-runtime' ? jsx : { Form: { Item: 'FormItem' }, Select: 'Select' })

test('the master field offers Metro/Non-Metro/blank once and preserves an unchanged custom saved category', () => {
  const changes = [], field = exports.default({ value: 'Legacy hill region', onChange: value => changes.push(value) }).props.children.props
  assert.equal(field.value, 'Legacy hill region')
  assert.deepEqual(field.options.map(option => option.value), ['', 'Metro', 'NonMetro', 'Legacy hill region'])
  assert.deepEqual(changes, [])
  field.onChange('NonMetro'); field.onChange(''); field.onChange('unlisted')
  assert.deepEqual(changes, ['NonMetro', ''])
  assert.equal(exports.salaryCityCategoryLabel('NonMetro'), 'Non-Metro')
  assert.equal(exports.salaryCityCategoryLabel('Legacy hill region'), 'Legacy hill region')
  assert.equal(exports.salaryCityCategoryLabel(undefined), 'Not set')
})

test('the actual work-location save retains category with other fields and the master UI owns its field/column', async () => {
  const source = read('pages/SettingsPage.tsx'), ast = ts.createSourceFile('SettingsPage.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const page = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'SettingsPage')
  const declaration = page.body.statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations]).find(node => ts.isIdentifier(node.name) && node.name.text === 'saveLocation')
  const code = ts.transpileModule(`const ${declaration.getText(ast)};`, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  for (const salaryCityCategory of ['Legacy hill region', 'Metro', 'NonMetro', '', undefined, null]) {
    const saved = [], location = { id: 3, clientId: 42, name: 'Synthetic location', address: 'Updated address', salaryCityCategory }
    const save = new Function('location', 'saveWorkLocation', 'notify', 'setLocation', 'location0', 'setLocationDrawerOpen', 'load', `${code}\nreturn saveLocation;`)(location, async value => { saved.push(value); return { ok: true } }, () => {}, () => {}, {}, () => {}, async () => {})
    await save(); assert.equal(saved[0], location); assert.equal(saved[0].salaryCityCategory, salaryCityCategory)
  }
  assert.match(source, /<WorkLocationSalaryCategory value=\{location.salaryCityCategory\}/)
  assert.match(source, /key: 'salaryCityCategory', label: 'Salary city category'/)
})

test('a malformed saved category remains unavailable and read-only instead of being converted to blank', () => {
  const changes = [], field = exports.default({ value: null, error: 'Saved category requires review.', onChange: value => changes.push(value) })
  assert.equal(field.props.help, 'Saved category requires review.')
  assert.equal(field.props.children.props.disabled, true)
  assert.equal(field.props.children.props.value, undefined)
  field.props.children.props.onChange('')
  assert.deepEqual(changes, [])
})

test('location rules and work-location master drawer wrappers cannot exceed a narrow viewport', () => {
  const source = read('pages/SettingsPage.tsx'), ast = ts.createSourceFile('SettingsPage.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX), drawers = []
  const visit = node => { if (ts.isJsxOpeningElement(node) && node.tagName.getText(ast) === 'Drawer') drawers.push(node); ts.forEachChild(node, visit) }; visit(ast)
  const attribute = (node, key) => node.attributes.properties.find(prop => ts.isJsxAttribute(prop) && prop.name.text === key)?.initializer
  const rules = drawers.find(node => attribute(node, 'title')?.text === 'Location rules')
  const master = drawers.find(node => attribute(node, 'className')?.text?.includes('work-location-master-drawer'))
  assert.equal(attribute(rules, 'width').text, 'min(1180px, 100vw)')
  assert.equal(attribute(master, 'width').text, 'min(760px, 100vw)')
  for (const drawer of [rules, master]) assert.match(attribute(drawer, 'contentWrapperStyle').getText(ast), /maxWidth: '100vw'/)
})
