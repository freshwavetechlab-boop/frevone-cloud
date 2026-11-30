import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const helper = {}
new Function('exports', ts.transpileModule(readFileSync(new URL('../src/utils/recruitmentRequisitionOptions.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(helper)

test('RFR native/chat options preserve master defaults and actual global/client values without foreign or inactive records', () => {
  const drops = [
    { clientId: 0, isActive: true, type: 'Department', value: 'Shared department' },
    { clientId: 55, isActive: true, type: 'Department', value: 'Client department' },
    { clientId: 99, isActive: true, type: 'Department', value: 'Foreign department' },
    { clientId: 55, isActive: false, type: 'Department', value: 'Inactive department' },
    { clientId: 55, isActive: true, type: 'Currency', value: 'JPY' },
    { clientId: 55, isActive: true, type: 'Employment Type', value: 'Consultant' },
  ]
  const result = helper.buildRecruitmentRequisitionOptions(55, drops, [{ clientId: 55, department: 'Employee department' }, { clientId: 99, department: 'Foreign employee department' }], [{ clientId: 55, isActive: true, name: 'HQ', city: 'Delhi', state: 'Delhi' }, { clientId: 99, isActive: true, name: 'Foreign location' }, { clientId: 55, isActive: false, name: 'Inactive location' }], { hiringTypes: ['Project staff'], positionCategories: ['Technical'], experienceRanges: ['3–5 years'], priorities: ['Urgent'] })
  assert.deepEqual(result.department, ['Shared department', 'Client department', 'Employee department'])
  assert.deepEqual(result.jobLocation, ['HQ', 'Delhi, Delhi'])
  assert.deepEqual(result.employmentType, ['Consultant', 'Contractual', 'Permanent', 'Contract', 'Intern'])
  assert.deepEqual(result.currency, ['JPY', 'INR', 'USD', 'EUR', 'GBP'])
  assert.deepEqual(result.hiringType, ['Project staff', 'Contractual'])
  assert.deepEqual(result.positionCategory, ['Technical']); assert.deepEqual(result.experienceRange, ['3–5 years'])
  assert.deepEqual(result.hiringPriority, ['Urgent', 'Low', 'Normal', 'High', 'Critical'])
})
