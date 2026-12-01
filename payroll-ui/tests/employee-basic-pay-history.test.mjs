import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as jsxRuntime from 'react/jsx-runtime'
import ts from 'typescript'

function evaluate(file, dependencies = {}) {
  const input = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(input, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  })
  const exports = {}
  new Function('exports', 'require', outputText)(exports, name => dependencies[name])
  return exports
}

const { default: Preview } = evaluate('components/EmployeeBasicPayHistoryPreview.tsx', {
  react: React,
  'react/jsx-runtime': jsxRuntime,
  antd: {
    Alert: ({ message, description, action }) => jsxRuntime.jsxs('header', { children: [message, description, action] }),
    Button: ({ children, onClick }) => jsxRuntime.jsx('button', { onClick, children }),
  },
  '../shared/json': evaluate('shared/json.ts'),
  '../utils/salaryTemplateContext': evaluate('utils/salaryTemplateContext.ts'),
})

const record = {
  id: 2, employeeId: 5, clientId: 11, infotypeCode: '0008', effectiveFrom: '2025-01-01T00:00:00', effectiveTo: '2025-03-31T00:00:00',
  dataJson: JSON.stringify({ SalaryStructureId: 13, AnnualCtc: '120000.25', SalaryComponents: { 42: 991.1255, HARDSHIP: 0, 99: '450.8234' } }),
}
const components = [
  { id: 42, code: 'TEL', name: 'Telephone', calculationType: 'Formula', formula: 'BASIC*0.35' },
  { id: 43, code: 'HARDSHIP', name: 'Hardship', calculationType: 'Flat' },
  { id: 44, code: 'NEW', name: 'Added later', calculationType: 'Flat' },
]
const render = templates => renderToStaticMarkup(React.createElement(Preview, { record, templates, components, onBack: () => {} }))

test('Basic Pay history shows exact saved amounts without current formulas or unsaved template lines', () => {
  const markup = render([{ id: 13, name: 'Previous template', clientId: '11', active: false, lines: [{ componentId: '44' }] }])
  for (const expected of ['Previous template', '2025-01-01 to 2025-03-31', '120000.25', 'Telephone', '991.1255', 'Hardship', 'Rs 0', '99', '450.8234', 'Read-only', 'Back to current Basic Pay']) {
    assert.ok(markup.includes(expected), expected)
  }
  assert.doesNotMatch(markup, /Added later|BASIC\*0.35|<input/)
})

test('Basic Pay history keeps saved components visible when the template is unavailable to the client', () => {
  const markup = render([{ id: 13, name: 'Another client template', clientId: '12' }])
  assert.match(markup, /Template #13/)
  assert.match(markup, /Saved component/)
  assert.match(markup, /450\.8234/)
  assert.doesNotMatch(markup, /Another client template/)
})
