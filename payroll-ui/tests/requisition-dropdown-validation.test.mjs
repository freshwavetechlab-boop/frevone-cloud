import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const compile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const helper = {}
new Function('exports', compile(readFileSync(new URL('../src/utils/requisitionDropdownValidation.ts', import.meta.url), 'utf8')))(helper)

test('optional masters can stay blank even when no active choices are configured', () => {
  for (const value of ['', undefined, null, '   ']) assert.equal(helper.requisitionDropdownError(value, [], 'Hiring type'), '')
})

test('active choices save while stale or foreign choices have an actionable field error', () => {
  assert.equal(helper.requisitionDropdownError('  Technical ', ['Technical'], 'Position category'), '')
  assert.equal(helper.requisitionDropdownError('technical', ['Technical'], 'Position category'), '')
  assert.match(helper.requisitionDropdownError('Foreign', ['Technical'], 'Position category'), /Select an active position category.*clear this optional field/)
  assert.match(helper.requisitionDropdownError('Old experience', [], 'Experience'), /No active experience.*Clear this optional field to save/)
})

test('blank operational dropdowns use displayed defaults and explicit selections are preserved', () => {
  const source = readFileSync(new URL('../src/components/RecruitmentRequisitionManager.tsx', import.meta.url), 'utf8')
  const file = ts.createSourceFile('editor.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const normalize = file.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'normalize')
  assert.ok(normalize)
  const functions = {}
  new Function('exports', compile(normalize.getText(file)))(functions)
  const blank = functions.normalize({ employmentType: '', workMode: '', hiringPriority: '', currency: '' })
  assert.equal(blank.employmentType, 'Contractual')
  assert.equal(blank.workMode, 'Office')
  assert.equal(blank.hiringPriority, 'High')
  assert.equal(blank.currency, 'INR')
  assert.equal(blank.hiringType, '')
  assert.equal(blank.positionCategory, '')
  assert.equal(blank.experienceRange, '')
  const selected = functions.normalize({ employmentType: 'Permanent', workMode: 'Remote', hiringPriority: 'Low', currency: 'USD' })
  assert.equal(selected.employmentType, 'Permanent')
  assert.equal(selected.workMode, 'Remote')
  assert.equal(selected.hiringPriority, 'Low')
  assert.equal(selected.currency, 'USD')
})
