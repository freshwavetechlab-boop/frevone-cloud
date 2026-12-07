import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
const code = ts.transpileModule(readFileSync(new URL('../src/utils/recruitmentWorkOrderPolicy.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
const policy = {}
new Function('exports', code)(policy)
const definition = { id: 4, clientId: 7, isActive: true, currentPublishedVersionId: 9 }
const version = { id: 9, pipelineDefinitionId: 4, status: 'Published', stages: [{ isActive: true, stageCode: 'WORK_ORDER_INTAKE', stageName: 'Intake' }] }
const reader = (definitions = [definition], detail = version) => ({ definitions: async () => definitions, version: async () => detail })
test('only active published client work-order configuration enables review', async () => {
  assert.equal(await policy.clientHasWorkOrderProcess(7, reader()), true)
  for (const definitions of [[], [{ ...definition, clientId: 8 }], [{ ...definition, isActive: false }], [{ ...definition, currentPublishedVersionId: null }]]) {
    assert.equal(await policy.clientHasWorkOrderProcess(7, reader(definitions)), false)
  }
  for (const detail of [null, { ...version, status: 'Draft' }, { ...version, pipelineDefinitionId: 99 }, { ...version, stages: [{ ...version.stages[0], isActive: false }] }, { ...version, stages: [{ isActive: true, stageCode: 'JD_PUBLISHING', stageName: 'JD Publishing' }] }]) {
    assert.equal(await policy.clientHasWorkOrderProcess(7, reader([definition], detail)), false)
  }
})
test('explicit work-order documents or named admin stages enable the process', async () => {
  for (const stage of [{ stageName: 'Order for Hiring (Work Order issued)' }, { processDocumentRequirements: [{ documentType: 'WORK_ORDER' }] }]) {
    assert.equal(await policy.clientHasWorkOrderProcess(7, reader([definition], { ...version, stages: [{ isActive: true, stageCode: 'CUSTOM', stageName: 'Custom', ...stage }] })), true)
  }
})
test('missing client and failed configuration reads keep review unavailable', async () => {
  assert.equal(await policy.clientHasWorkOrderProcess(0, reader()), false)
  assert.equal(await policy.clientHasWorkOrderProcess(7, { definitions: async () => { throw Error('unavailable') } }), false)
})
test('disabled process ignores stale browser review while preserving existing links', () => {
  const values = { workOrderId: 13, workOrderLineNumber: 2, workOrderReview: { remarks: 'old edits' }, positionTitle: 'Engineer' }
  assert.deepEqual(policy.withoutDisabledWorkOrderReview(values, false), { workOrderId: 13, workOrderLineNumber: 2, positionTitle: 'Engineer' })
  assert.equal(policy.withoutDisabledWorkOrderReview(values, true), values)
  assert.equal(values.workOrderReview.remarks, 'old edits')
})
test('the actual hiring form hides review when disabled and keeps Save & submit available', () => {
  const source = ts.createSourceFile('manager.tsx', readFileSync(new URL('../src/components/RecruitmentRequisitionManager.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let review, submit
  const visit = node => {
    if (ts.isJsxElement(node)) {
      const id = node.openingElement.attributes.properties.find(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(source) === 'data-testid')?.initializer?.text
      if (id === 'review-work-order') review = node.parent
      if (id === 'save-submit-requisition') submit = node
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert.equal(ts.isBinaryExpression(review), true)
  assert.equal(review.left.getText(source), 'workOrderProcessEnabled')
  assert.equal(ts.isJsxElement(submit), true)
  const expression = ts.transpileModule(`const result = ${review.getText(source)}`, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React } }).outputText
  const render = enabled => new Function('workOrderProcessEnabled', 'React', 'Button', 'EyeOutlined', 'saving', 'sourceParsing', 'sourcePrefillLoading', 'textLimits', 'canReviewWorkOrder', 'requesterUnresolved', 'reviewLoading', 'openSubmissionReview', expression + ';return result')(enabled, { createElement: (type, props) => ({ type, props }) }, 'Button', 'EyeOutlined', false, false, false, [{}], true, false, false, () => {})
  assert.equal(render(false), false)
  assert.equal(render(true).props['data-testid'], 'review-work-order')
})
