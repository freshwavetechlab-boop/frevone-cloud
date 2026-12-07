import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import ts from 'typescript'
const require=createRequire(import.meta.url)
const load=(file,mocks={})=>{const result={};const code=ts.transpileModule(readFileSync(new URL('../src/'+file,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;new Function('exports','require',code)(result,name=>name in mocks?mocks[name]:require(name));return result}
const limitsModule=load('services/requisitionTextLimits.ts')
const utils=load('utils/requisitionCorrections.ts',{'../services/requisitionTextLimits':limitsModule})
const limits=[{field:'languages',label:'Languages',maximum:250,unit:'characters'},{field:'sourceNotes',label:'Source notes',maximum:100,unit:'characters'}]
test('the screenshot case exposes the complete 506-character Languages value for correction without truncation',()=>{
 const values={languages:'L'.repeat(506)}
 const issues=utils.requisitionCorrections(values,limits)
 assert.equal(issues.length,1)
 assert.equal(issues[0].section,'popup')
 assert.equal(issues[0].label,'Languages')
 assert.match(issues[0].errors[0],/maximum 250 characters; received 506/)
 assert.equal(values.languages.length,506)
})
test('all missing-field, dropdown and length errors are merged without duplicate messages',()=>{
 const issue='Select the requester user.'
 const result=utils.requisitionCorrections({languages:'L'.repeat(506)},limits,[{name:['requesterUserId'],errors:[issue]},{name:['requesterUserId'],errors:[issue]},{name:['languages'],errors:[limitsModule.requisitionTextError('L'.repeat(506),limits[0])]}, {name:['hiringType'],errors:['Select a configured hiring type.']}])
 assert.equal(result.length,3)
 assert.equal(result.find(row=>row.name[0]==='languages').errors.length,1)
 assert.deepEqual(result.find(row=>row.name[0]==='requesterUserId').errors,[issue])
 assert.equal(result.find(row=>row.name[0]==='hiringType').section,'essentials')
 assert.equal(utils.correctionSection('sourceNotes'),'advanced')
 assert.equal(utils.correctionSection('sourceAuthority'),'advanced')
})
test('navigation scrolls to and focuses the real field without triggering another page scroll',()=>{
 const calls=[]
 utils.focusRequisitionCorrection({scrollToField:(...args)=>calls.push(['scroll',...args]),getFieldInstance:name=>({focus:options=>calls.push(['focus',name,options])})},['sourceNotes'])
 assert.deepEqual(calls,[['scroll',['sourceNotes'],{block:'center',behavior:'smooth'}],['focus',['sourceNotes'],{preventScroll:true}]])
})
const modal=load('components/RequisitionCorrectionsModal.tsx',{'react':{useRef:()=>({current:null})},'antd':{Alert:'Alert',Button:'Button',Form:{Item:'Item'},Input:{TextArea:'TextArea'},Modal:'Modal',Tag:'Tag'}}).default
const all=(node,type)=>Array.isArray(node)?node.flatMap(n=>all(n,type)):node?.props?[...(node.type===type?[node]:[]),...all(node.props.children,type)]:[]
test('the popup edits hidden fields and navigates visible fields, with no destructive shortening',()=>{
 const issues=utils.requisitionCorrections({languages:'L'.repeat(506),sourceNotes:'N'.repeat(150)},limits)
 let value='L'.repeat(506),navigated
 const tree=modal({open:true,issues,readOnly:false,getValue:()=>value,onChange:(field,next)=>{assert.equal(field,'languages');value=next},onGoToField:issue=>navigated=issue,onClose(){},afterClose(){}})
 const input=all(tree,'TextArea')[0]
 assert.equal(input.props.value.length,506)
 assert.equal(input.props.maxLength,undefined)
 assert.equal(input.props['aria-label'],'Correct Languages')
 input.props.onChange({target:{value:'English, Hindi'}})
 assert.equal(value,'English, Hindi')
 all(tree,'Button').find(button=>button.props.children==='Go to field').props.onClick()
 assert.equal(navigated.name[0],'sourceNotes')
 assert.equal(tree.props.destroyOnClose,true)
})
test('read-only requests cannot be edited through the correction popup',()=>{
 const tree=modal({open:true,issues:utils.requisitionCorrections({languages:'L'.repeat(506)},limits),readOnly:true,getValue:()=>'',onChange(){throw Error('unexpected mutation')},onGoToField(){},onClose(){},afterClose(){}})
 assert.equal(all(tree,'TextArea')[0].props.disabled,true)
})

function managerHarness(){
 const ast=ts.createSourceFile('manager.tsx',readFileSync(new URL('../src/components/RecruitmentRequisitionManager.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
 const names=['showFieldCorrections','changeCorrection','goToCorrection','finishCorrectionNavigation','checkTextLengths'],functions=[];let click
 function walk(node){
  if(ts.isFunctionDeclaration(node)&&names.includes(node.name?.text))functions.push(node.getText(ast))
  if(ts.isJsxElement(node)&&node.getText(ast).includes('>Show fields to correct</Button>')&&node.openingElement.tagName.getText(ast)==='Button')click=node.openingElement.attributes.properties.find(a=>ts.isJsxAttribute(a)&&a.name.text==='onClick').initializer.expression.getText(ast)
  ts.forEachChild(node,walk)
 }
 walk(ast);assert.equal(functions.length,5);assert.ok(click)
 const state={values:{languages:'L'.repeat(506),sourceNotes:'N'.repeat(150),sourceDocumentName:'Original.pdf'},issues:[],open:false,advanced:[],persisted:0,calls:[]}
 const form={getFieldsValue:()=>state.values,getFieldsError:()=>[{name:['requesterUserId'],errors:['Select the requester user.']}],validateFields:async()=>{throw{errorFields:form.getFieldsError()}},setFields:rows=>state.calls.push(['errors',rows]),setFieldValue:(field,value)=>state.values[field]=value,scrollToField:(...args)=>state.calls.push(['scroll',...args]),getFieldInstance:()=>({focus:options=>state.calls.push(['focus',options])})}
 const globals={form,textLimits:limits,correctionRequest:{current:0},correctionFocus:{current:null},dialogOpen:true,
  requisitionCorrections:utils.requisitionCorrections,focusRequisitionCorrection:utils.focusRequisitionCorrection,requisitionTextErrors:limitsModule.requisitionTextErrors,requisitionTextError:limitsModule.requisitionTextError,
  setCorrections:next=>state.issues=typeof next==='function'?next(state.issues):next,setCorrectionsOpen:next=>state.open=next,setAdvancedOpen:next=>state.advanced=typeof next==='function'?next(state.advanced):next,setTextErrors:next=>state.errors=next,persistBrowserDraft:()=>state.persisted++}
 const code=ts.transpileModule(functions.join('\n')+'\nreturn {'+names.join(',')+',pressShow:'+click+'}',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText
 const functionsOut=new Function(...Object.keys(globals),code)(...Object.values(globals))
 return{state,...functionsOut}
}
test('the actual Show fields to correct button opens a popup with all errors and edits persist without changing the source',async()=>{
 const h=managerHarness()
 h.pressShow();await Promise.resolve();await Promise.resolve()
 assert.equal(h.state.open,true)
 assert.equal(h.state.issues.length,3)
 h.changeCorrection('languages','English, Hindi')
 assert.equal(h.state.values.languages,'English, Hindi')
 assert.equal(h.state.values.sourceNotes.length,150)
 assert.equal(h.state.values.sourceDocumentName,'Original.pdf')
 assert.equal(h.state.issues.find(row=>row.name[0]==='languages').errors.length,0)
 assert.equal(h.state.persisted,1)
})
test('the actual Go to field handler opens Advanced and waits for the popup to close before focus',async()=>{
 const h=managerHarness();await h.showFieldCorrections()
 h.goToCorrection(h.state.issues.find(row=>row.name[0]==='sourceNotes'))
 assert.equal(h.state.open,false)
 assert.deepEqual(h.state.advanced,['advanced'])
 assert.equal(h.state.calls.some(row=>row[0]==='focus'),false)
 h.finishCorrectionNavigation()
 assert.equal(h.state.calls.some(row=>row[0]==='scroll'),true)
 assert.equal(h.state.calls.some(row=>row[0]==='focus'),true)
})
