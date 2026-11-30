import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const load = (file, imports = {}) => {
  const exports = {}
  const code = ts.transpileModule(readFileSync(new URL(`../src/utils/${file}.ts`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  new Function('exports', 'require', code)(exports, name => imports[name])
  return exports
}
const { canUseGlobalMailbox } = load('mailboxAccess', { './clientAccess': load('clientAccess') })
const administrator = { id: 9, isActive: true, mustChangePassword: false, clientId: null, clientAccessMode: 'Legacy', permissions: ['settings.manage'] }

test('company inbox is available to the existing unrestricted email administrator', () => {
  assert.equal(canUseGlobalMailbox(administrator), true)
  assert.equal(canUseGlobalMailbox({ ...administrator, clientId: undefined }), true)
})

test('client selection and role grants cannot expose the company inbox', () => {
  assert.equal(canUseGlobalMailbox({ ...administrator, clientId: 55 }), false)
  assert.equal(canUseGlobalMailbox({ ...administrator, clientId: 0 }), false)
  assert.equal(canUseGlobalMailbox({ ...administrator, clientAccessMode: 'Selected', assignedClientIds: [55] }), false)
  assert.equal(canUseGlobalMailbox({ ...administrator, permissions: ['employee.communication.view', 'employee.communication.send', 'recruitment.offer.issue'] }), false)
  assert.equal(canUseGlobalMailbox({ ...administrator, permissions: [], roles: ['super_admin'] }), false)
})

test('inactive or incomplete authentication cannot mount the raw inbox', () => {
  for (const identity of [null, undefined, { ...administrator, id: 0 }, { ...administrator, isActive: false }, { ...administrator, mustChangePassword: true }]) assert.equal(canUseGlobalMailbox(identity), false)
})
