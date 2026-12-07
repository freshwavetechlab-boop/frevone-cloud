import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import ts from 'typescript'
const parse=file=>{const text=readFileSync(new URL('../src/'+file,import.meta.url),'utf8');return ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)}
const shell=parse('SettingsApp.tsx')
let nav
const walk=(node,visit)=>{visit(node);ts.forEachChild(node,child=>walk(child,visit))}
walk(shell,node=>{if(ts.isVariableDeclaration(node)&&node.name.getText(shell)==='recruitmentNavigation')nav=node.initializer})
const evaluate=(expression,bindings={})=>new Function(...Object.keys(bindings),'return ('+expression+')')(...Object.values(bindings))
const menu=evaluate(nav.getText(shell));const root=menu[0].children
const hiring=root.find(item=>item.key==='hiring-requests')
test('Hiring groups requests, vacancies and job postings in workflow order',()=>{
 assert.equal(hiring.label,'Hiring')
 assert.deepEqual(hiring.children.filter(item=>!item.query).map(item=>[item.view,item.label]),[['Requisitions','Hiring Requests'],['Open Positions','Vacancies'],['Job Postings','Job Postings']])
 assert.equal(root.filter(item=>item.view==='Job Postings').length,0)
 assert.equal(root.find(item=>item.view==='Hiring Pipeline').label,'Hiring Pipeline')
 assert.equal(hiring.children.find(item=>item.query==='status=pending').label,'Pending for approval')
})
test('navigation visibility retains existing permission IDs and matches the new hierarchy',()=>{
 const visibility=parse('utils/navigationVisibility.ts');let group
 walk(visibility,node=>{if(ts.isCallExpression(node)&&node.expression.getText(visibility)==='group'&&node.arguments[0]?.text==='module:TalentAcquisition')group=node})
 const catalog=evaluate(group.getText(visibility),{group:(id,label,children)=>({id,label,children}),leaf:(id,label)=>({id,label})})
 const entries=catalog.children[0].children.find(item=>item.id==='group:recruitment:hiring-requests')
 assert.equal(entries.label,'Hiring')
 assert.deepEqual(entries.children.map(item=>[item.id,item.label]),[['/recruitment/requisitions','Hiring Requests'],['/recruitment/requisitions?status=pending','Pending for approval'],['/recruitment/open-positions','Vacancies'],['/recruitment/job-postings','Job Postings']])
})
