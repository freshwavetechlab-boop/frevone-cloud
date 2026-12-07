import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import ts from 'typescript'
const require=createRequire(import.meta.url)
const all=(node,type)=>Array.isArray(node)?node.flatMap(n=>all(n,type)):node?.props?[...(node.type===type?[node]:[]),...all(node.props.children,type)]:[]
const source=file=>ts.createSourceFile(file,readFileSync(new URL('../src/'+file,import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
function find(ast,match){let found;function walk(n){if(!found&&match(n))found=n;ts.forEachChild(n,walk)}walk(ast);assert.ok(found);return found}
function render(code,canDelete,row){
 const globals={canDelete,row,session:{user:{}},PostingStatus:'PostingStatus',canPublish:false,canAddCandidate:false,quickPublishingId:0,editor:null,editableStatuses:new Set(),onPrepareJobDescription:undefined,
 canEditHiringRequest:()=>false,hiringRequestDeleteBlock:()=>'',rosterDraftRequest:row=>row.rosterDraftRequest,jobDescriptionActionLabel:()=> 'Prepare JD',
 Button:'Button',Space:'Space',Tag:'Tag',Tooltip:'Tooltip',RecruitmentDeleteConfirm:'RecruitmentDeleteConfirm',RecruitmentDeleteUnavailable:'RecruitmentDeleteUnavailable',
 EditOutlined:'EditIcon',EyeOutlined:'EyeIcon',DeleteOutlined:'DeleteIcon',RocketOutlined:'RocketIcon',CopyOutlined:'CopyIcon',UserAddOutlined:'AddIcon'}
 const out=ts.transpileModule('const render = '+code+'; exports.render = render',{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText
 const module={};new Function('exports','require',...Object.keys(globals),out)(module,require,...Object.values(globals))
 return typeof module.render==='function'?module.render(row):module.render
}
const jobs=source('components/RecruitmentJobPostingManager.tsx')
const postingActions=find(jobs,n=>ts.isVariableDeclaration(n)&&n.name.getText(jobs)==='postingActions').initializer.getText(jobs)
const requests=source('components/RecruitmentRequisitionManager.tsx')
const requestActions='() => ('+find(requests,n=>ts.isJsxElement(n)&&n.openingElement.attributes.properties.some(a=>ts.isJsxAttribute(a)&&a.name.text==='className'&&a.initializer?.text==='rfr-row-actions')).getText(requests)+')'
const positions=source('pages/RecruitmentPage.tsx')
const positionList=find(positions,n=>ts.isVariableDeclaration(n)&&n.name.getText(positions)==='openPositionsTable').initializer
const positionActions=positionList.attributes.properties.find(a=>ts.isJsxAttribute(a)&&a.name.text==='actions').initializer.expression.getText(positions)
for(const [page,code,kind] of [['Requests',requestActions,'requisitions'],['Jobs',postingActions,'job-postings'],['Open positions',positionActions,'open-positions']]){
 for(const authorized of [false,true])test(`${page} shows ${authorized?'an active Delete action':'a visible permission explanation'} in row actions`,()=>{
  const tree=render(code,authorized,{id:42,status:'Draft',clientId:17,jobDescriptionStatus:'Draft',remainingPositions:1})
  assert.equal(all(tree,'RecruitmentDeleteConfirm').length,authorized?1:0)
  assert.equal(all(tree,'RecruitmentDeleteUnavailable').length,authorized?0:1)
  if(authorized){const action=all(tree,'RecruitmentDeleteConfirm')[0];assert.equal(action.props.kind,kind);assert.equal(action.props.recordId,42);assert.equal(all(action,'Button')[0].props.children,'Delete')}
 })
}
test('an unpublished preparation job deletes its real JD version, never its negative UI posting ID',()=>{
 const tree=render(postingActions,true,{id:-42,status:'Draft',clientId:17,jobDescriptionVersionId:73,rosterDraftRequest:{id:42}})
 const action=all(tree,'RecruitmentDeleteConfirm')[0]
 assert.equal(action.props.kind,'job-descriptions');assert.equal(action.props.recordId,73)
 assert.equal(all(action,'Button')[0].props.children,'Delete JD')
})

test('the unavailable Delete button explains the required permission and cannot trigger deletion',()=>{
 const ast=source('components/RecruitmentDeleteConfirm.tsx')
 const fn=find(ast,n=>ts.isFunctionDeclaration(n)&&n.name?.text==='RecruitmentDeleteUnavailable').getText(ast).replace(/^export /,'')
 const tree=render(fn,false,{})
 assert.match(tree.props.title,/settings.manage/)
 const button=all(tree,'Button')[0]
 assert.equal(button.props.disabled,true)
 assert.equal(button.props.children,'Delete')
 assert.equal(button.props.onClick,undefined)
})
