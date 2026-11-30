import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
const exports = {}
new Function('exports', ts.transpileModule(readFileSync(new URL('../src/utils/recruitmentPipelineOwnership.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(exports)

test('legacy stages remain unassigned instead of guessing responsibility from the stage name or type', () => {
  assert.equal(exports.pipelineStageOwnership().ownerType, 'Unassigned')
  assert.equal(exports.pipelineStageOwnership({stageType:'Approval',stageName:'Client approval'}).ownerType, 'Unassigned')
})
test('responsibility has one consistent color in the designer, hiring flow and candidate board', () => {
  for (const owner of exports.pipelineOwnershipLegend) {
    const policy={ownerType:owner.ownerType,departmentLabel:'Project Cell',restricted:true,allowedRoleCodes:['project_cell'],allowedUserIds:[]}
    const before=JSON.stringify(policy)
    const resolved=exports.pipelineStageOwnership({accessPolicy:policy})
    assert.equal(resolved.color,owner.color)
    assert.match(resolved.label,/Project Cell/)
    assert.equal(JSON.stringify(policy),before)
  }
  assert.equal(new Set(exports.pipelineOwnershipLegend.map(row=>row.color)).size,4)
})

test('ownership display uses a neutral default and keeps the persisted ownership codes unchanged', () => {
  assert.deepEqual(exports.pipelineOwnershipLegend.map(row=>row.ownerType), ['GAD', 'Client', 'Shared', 'Unassigned'])
  assert.equal(exports.pipelineStageOwnership({accessPolicy:{ownerType:'GAD'}}).label, 'Organization team')
  assert.doesNotMatch(exports.pipelineOwnershipLegend.map(row=>`${row.label} ${row.description}`).join(' '), /\bGAD\b/)
  assert.equal(exports.getPipelineOwnershipLegend(' \t '), exports.pipelineOwnershipLegend)
})

test('configured organization branding is shared by the legend and stage labels without changing access grants', () => {
  const policy={ownerType:'GAD',departmentLabel:'Recruitment',restricted:true,allowedRoleCodes:['recruiter'],allowedUserIds:[21]}
  const before=structuredClone(policy)
  const legend=exports.getPipelineOwnershipLegend('  Frevo   Services ')
  const owner=exports.pipelineStageOwnership({accessPolicy:policy}, '  Frevo   Services ')
  assert.equal(legend[0].label, 'Frevo Services team')
  assert.equal(owner.label, 'Frevo Services team · Recruitment')
  assert.equal(owner.color, exports.pipelineOwnershipLegend[0].color)
  assert.deepEqual(policy, before)
  assert.equal(exports.pipelineOwnershipLegend[0].label, 'Organization team')
})
