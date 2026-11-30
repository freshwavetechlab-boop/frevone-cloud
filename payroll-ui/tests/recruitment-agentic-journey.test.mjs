import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = readFileSync(new URL('../src/utils/recruitmentAgentic.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const model = {}
new Function('exports', compiled)(model)

test('every guided hiring task has a scoped existing UI destination', () => {
  const ids = model.recruitmentAgenticTasks.map(task => task.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const id of ['jd', 'resumes', 'screening', 'candidate-journey', 'interview', 'feedback', 'interview-decision', 'offers', 'offer-release', 'documents', 'joining', 'final-offer', 'onboarding']) assert.ok(ids.includes(id))
  for (const id of ids) {
    const path = model.recruitmentAgenticPath(id, { clientId: 42 })
    assert.ok(path.startsWith('/recruitment/'))
    assert.equal(new URL(path, 'http://fixture').searchParams.get('clientId'), '42')
  }
})
test('JD and resume steps route to their existing parser workspaces with reviewed source context', () => {
  const context = { clientId: 42, workOrderId: 9, requisitionId: 11, positionId: 13 }
  assert.equal(model.recruitmentAgenticPath('hiring-request', context), '/recruitment/requisitions?clientId=42&new=1&workOrderId=9')
  assert.equal(model.recruitmentAgenticPath('jd', context), '/recruitment/requisitions?clientId=42&requisitionId=11')
  assert.equal(model.recruitmentAgenticPath('resumes', context), '/recruitment/applications?clientId=42')
  assert.equal(model.recruitmentAgenticPath('publish-job', context), '/recruitment/job-postings?clientId=42&positionId=13')
  assert.match(model.recruitmentAgenticPath('candidate-journey', context), /flow=candidates&positionId=13/)
})
test('context retains only valid native record IDs and never mixes clients', () => {
  assert.deepEqual(model.recruitmentAgenticContext(42, { clientId: 99, candidateId: 5 }), { clientId: 42 })
  assert.deepEqual(model.recruitmentAgenticContext(0, { applicationId: 2 }), { clientId: 0 })
  assert.deepEqual(model.recruitmentAgenticContext(42, { candidateId: 0, applicationId: -4, offerId: Infinity, rosterId: 1.4, positionId: 8, email: 'not retained' }), { clientId: 42, positionId: 8 })
})
test('switching candidate clears earlier application, interview and offer context', () => {
  assert.deepEqual(model.mergeRecruitmentAgenticContext({ clientId: 42, candidateId: 1, applicationId: 2, interviewId: 3, offerId: 4, rosterId: 5, positionId: 6 }, { candidateId: 7 }), { clientId: 42, candidateId: 7, positionId: 6 })
})
test('new application clears only downstream records; an unchanged application preserves its latest offer', () => {
  const before = { clientId: 42, candidateId: 1, applicationId: 2, interviewId: 3, offerId: 4 }
  assert.deepEqual(model.mergeRecruitmentAgenticContext(before, { applicationId: 8 }), { clientId: 42, candidateId: 1, applicationId: 8 })
  assert.deepEqual(model.mergeRecruitmentAgenticContext(before, { applicationId: 2 }), before)
})
test('a saved source can provide new descendants in one receipt without losing them', () => {
  const next = model.mergeRecruitmentAgenticContext({ clientId: 42, workOrderId: 1, requisitionId: 2, positionId: 3, jobDescriptionId: 4, offerId: 5 }, { workOrderId: 6, requisitionId: 7, positionId: 8, jobDescriptionId: 9 })
  assert.deepEqual(next, { clientId: 42, workOrderId: 6, requisitionId: 7, positionId: 8, jobDescriptionId: 9 })
})
test('roster and native offer identities cannot leak into each other on selection', () => {
  assert.deepEqual(model.mergeRecruitmentAgenticContext({ clientId: 42, offerId: 8 }, { rosterId: 9 }), { clientId: 42, rosterId: 9 })
  assert.deepEqual(model.mergeRecruitmentAgenticContext({ clientId: 42, rosterId: 9 }, { offerId: 8 }), { clientId: 42, offerId: 8 })
})
test('a mismatched client receipt cannot update selection', () => {
  const before = { clientId: 42, applicationId: 1 }
  assert.deepEqual(model.mergeRecruitmentAgenticContext(before, { clientId: 99, applicationId: 2 }), before)
})
test('guide options follow native action permissions and employee onboarding stays separately authorized', () => {
  assert.equal(model.availableRecruitmentAgenticTasks([]).length, 0)
  const candidate = model.availableRecruitmentAgenticTasks(['recruitment.candidate.manage']).map(task => task.id)
  assert.ok(candidate.includes('resumes')); assert.ok(candidate.includes('application')); assert.ok(!candidate.includes('offer-release')); assert.ok(!candidate.includes('onboarding'))
  const recruiter = model.availableRecruitmentAgenticTasks(['recruitment.manage']).map(task => task.id)
  assert.ok(!recruiter.includes('onboarding'))
  assert.deepEqual(model.availableRecruitmentAgenticTasks(['employees.manage']).map(task => task.id), ['onboarding', 'roster-onboarding'])
  assert.equal(model.availableRecruitmentAgenticTasks(['settings.manage']).length, model.recruitmentAgenticTasks.length)
})
test('next-step suggestions skip unavailable actions and end after final onboarding', () => {
  assert.equal(model.nextRecruitmentAgenticTask('resumes', ['resumes', 'screening', 'onboarding']), 'screening')
  assert.equal(model.nextRecruitmentAgenticTask('onboarding', ['onboarding']), undefined)
  assert.equal(model.nextRecruitmentAgenticTask('roster-onboarding', ['roster-onboarding']), undefined)
  assert.equal(model.nextRecruitmentAgenticTask('resumes', model.recruitmentAgenticTasks.map(task => task.id)), 'screening')
})
