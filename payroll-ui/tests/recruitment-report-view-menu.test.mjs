import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
let context
const exported = {}
const source = readFileSync(new URL('../src/components/RecruitmentReportViewMenu.tsx', import.meta.url), 'utf8')
new Function('exports', 'require', ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText)(exported, name => {
  if (name === 'react') return { useContext: () => context }
  if (name === 'react/jsx-runtime') return { jsx: (type, props) => ({ type, props }) }
  if (name.includes('useRecruitmentPreferences')) return { RecruitmentViewContext: {} }
  if (name === './ViewMenu') return { default: 'ViewMenu' }
  throw Error(name)
})
test('inline report selector updates the same saved view used by the page', () => {
  context = { view: 'Table', onViewChange: value => { context.view = value } }
  const menu = exported.default()
  assert.equal(menu.props.value, 'Table')
  assert.deepEqual(menu.props.options.map(option => option.value), ['Cards', 'Table'])
  menu.props.onChange('Cards')
  assert.equal(exported.default().props.value, 'Cards')
})
test('embedded and pipeline workspaces do not gain an unrelated record view selector', () => {
  for (const value of [null, {view:'Table'}, {view:'Cards', pipelineDisplay:'flow', onViewChange() {}}]) {
    context = value
    assert.equal(exported.default(), null)
  }
})
