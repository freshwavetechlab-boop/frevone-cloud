import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

test('retry transport posts only to the selected saved-run route with no new calculation body', async () => {
  const source = readFileSync(new URL('../src/services/payrollService.ts', import.meta.url), 'utf8')
  const ast = ts.createSourceFile('payrollService.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const declaration = ast.statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations]).find(node => ts.isIdentifier(node.name) && node.name.text === 'retryPayRun')
  assert.ok(declaration)
  const calls = [], result = { ok: true, data: { id: 99, status: 'Queued' } }
  const code = ts.transpileModule(`const ${declaration.getText(ast)};`, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const retry = new Function('postEmpty', `${code}\nreturn retryPayRun;`)((...args) => { calls.push(args); return Promise.resolve(result) })
  assert.equal(await retry(99), result)
  assert.deepEqual(calls, [['/api/pay-runs/99/retry', null, { timeoutMs: 180000, toast: false }]])
})
