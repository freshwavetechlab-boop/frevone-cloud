import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import ts from 'typescript'
const require=createRequire(import.meta.url)
const load=(file,mocks={})=>{
 const result={}
 const code=ts.transpileModule(readFileSync(new URL('../src/'+file,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText
 new Function('exports','require',code)(result,name=>name in mocks?mocks[name]:name.endsWith('.css')?{}:require(name))
 return result
}
const help=load('utils/recruitmentSettingHelp.ts')
test('every boolean recruitment setting has a plain-language label, summary and both On/Off explanations',()=>{
 const ast=ts.createSourceFile('payroll.ts',readFileSync(new URL('../src/types/payroll.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true)
 const model=ast.statements.find(node=>ts.isTypeAliasDeclaration(node)&&node.name.text==='RecruitmentSetting')
 const booleans=model.type.members.filter(member=>member.type?.kind===ts.SyntaxKind.BooleanKeyword).map(member=>member.name.text)
 assert.ok(booleans.length>20)
 assert.deepEqual(Object.keys(help.recruitmentSettingHelp).sort(),booleans.sort())
 for(const group of [help.recruitmentSettingHelp,help.assistantSettingHelp,help.atsSettingHelp])for(const item of Object.values(group)){
  for(const field of ['label','summary','on','off'])assert.ok(item[field]?.length>5,`${item.label}: ${field}`)
  assert.notEqual(item.on,item.off)
 }
})
test('help explains current limitations and precedence rather than promising unsupported behavior',()=>{
 assert.match(help.recruitmentSettingHelp.enableResumeParsing.note,/take priority/)
 assert.match(help.recruitmentSettingHelp.allowEmployeeRfrCreation.note,/role permissions/)
 assert.match(help.recruitmentSettingHelp.allowDuplicateCandidate.note,/does not bypass/)
 assert.match(help.recruitmentSettingHelp.autoGenerateRfrNumber.note,/either state/)
 assert.match(help.recruitmentSettingHelp.enableBackgroundVerification.note,/does not start an external/)
 assert.match(help.recruitmentSettingHelp.enableTalentPool.note,/does not hide/)
 assert.match(help.recruitmentSettingHelp.enableOfferApproval.note,/still require approval/)
})
const info=load('components/SettingInfo.tsx',{'antd':{Button:'Button',Popover:'Popover'},'@ant-design/icons':{InfoCircleOutlined:'Icon'}}).default
const all=(node,type)=>Array.isArray(node)?node.flatMap(n=>all(n,type)):node?.props?[...(node.type===type?[node]:[]),...all(node.props.children,type)]:[]
const text=node=>Array.isArray(node)?node.map(text).join(' '):typeof node==='string'?node:node?.props?text(node.props.children):''
test('info is available by click, hover and keyboard focus and displays On and Off with the real effect',()=>{
 const entry=help.recruitmentSettingHelp.enableAtsScoring
 const tree=info({help:entry}),popover=all(tree,'Popover')[0],button=all(tree,'Button')[0]
 assert.deepEqual(popover.props.trigger,['hover','focus','click'])
 assert.equal(button.props['aria-label'],`Help: ${entry.label}`)
 const content=text(popover.props.content)
 for(const value of ['On','Off',entry.on,entry.off,entry.note])assert.ok(content.includes(value))
})
test('opening an info icon inside a checkbox label prevents changing that checkbox',()=>{
 const tree=info({help:help.atsSettingHelp.enableAiScoring})
 let prevented=0,stopped=0
 all(tree,'Button')[0].props.onClick({preventDefault(){prevented++},stopPropagation(){stopped++}})
 assert.equal(prevented,1);assert.equal(stopped,1)
})
