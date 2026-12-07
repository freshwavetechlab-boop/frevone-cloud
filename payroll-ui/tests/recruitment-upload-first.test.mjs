import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const read = name => readFileSync(new URL(`../src/components/${name}.tsx`, import.meta.url), 'utf8')
function extract(text, name) {
  const file = ts.createSourceFile('editor.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let result
  function visit(node) {
    if (!result && ts.isFunctionDeclaration(node) && node.name?.text === name) result = node.getText(file)
    ts.forEachChild(node, visit)
  }
  visit(file)
  assert.ok(result, name)
  return ts.transpileModule(result.replace(/^export\s+/, ''), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
}

test('selecting a JD retains the original without parsing or changing reviewed hiring fields', async () => {
  let values = { clientId: 55, positionTitle: 'Reviewed role', requiredSkills: 'Reviewed skill' }
  let parserCalls = 0, persisted = false
  const context = vm.createContext({
    form: { getFieldsValue: () => values, setFieldsValue: patch => { values = { ...values, ...patch } } },
    sourceFileRef: { current: null }, selectedClientId: 55,
    setSourceFile() {}, updateSourceParse() {}, setSourceUploadProgress() {},
    persistBrowserDraft() { persisted = true },
    parseRecruitmentRequestDocument() { parserCalls++; throw new Error('Parser must be optional') },
    message: { error(value) { throw new Error(value) } },
  })
  vm.runInContext(extract(read('RecruitmentRequisitionManager'), 'parseSourceFile'), context)
  const file = { name: 'original-jd.pdf', size: 500 }
  await context.parseSourceFile(file)
  assert.equal(parserCalls, 0)
  assert.equal(context.sourceFileRef.current, file)
  assert.equal(values.sourceDocumentName, file.name)
  assert.equal(values.positionTitle, 'Reviewed role')
  assert.equal(values.requiredSkills, 'Reviewed skill')
  assert.ok(persisted)
})

test('ATS criteria are valid without summary or responsibilities; missing must-have skills still block', () => {
  const context = vm.createContext({ jdFieldLengthIssues: () => [], skillWeightTotal: skills => skills.reduce((sum, row) => sum + row.weightPercent, 0), formatPercent: String })
  vm.runInContext(extract(read('RecruitmentJobDescriptionManager'), 'validateDescription'), context)
  const row = { title: 'Reviewed role', summary: '', responsibilities: [], skills: [{ skillName: 'Research', isRequired: true, weightPercent: 100 }] }
  assert.equal(context.validateDescription(row), '')
  assert.match(context.validateDescription({ ...row, skills: [] }), /skill/)
  assert.match(context.validateDescription({ ...row, skills: [{ ...row.skills[0], isRequired: false }] }), /must-have/)
  assert.match(context.validateDescription({ ...row, skills: [{ ...row.skills[0], weightPercent: 50 }] }), /100%/)
})
