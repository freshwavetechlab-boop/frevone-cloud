import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import ts from 'typescript'
const source=ts.createSourceFile('manager.tsx',readFileSync(new URL('../src/components/RecruitmentRequisitionManager.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
let handler,closeFunction
function visit(node){
 const opening=ts.isJsxSelfClosingElement(node)?node:ts.isJsxElement(node)?node.openingElement:null
 if(opening&&opening.attributes.properties.some(p=>ts.isJsxAttribute(p)&&p.name.getText(source)==='data-testid'&&p.initializer?.getText(source).includes('prepare-jd-'))){handler=opening.attributes.properties.find(p=>ts.isJsxAttribute(p)&&p.name.getText(source)==='onClick').initializer.expression}
 if(ts.isFunctionDeclaration(node)&&node.name?.text==='closeJdWorkspace')closeFunction=node
 ts.forEachChild(node,visit)
}
visit(source)
test('JD action opens the selected request locally and can reopen the same request',()=>{
 const row={id:5,status:'Approved',jobDescriptionStatus:'Approved'};const selected=[];const navigation={current:{dirty:true,busy:true}}
 const code=ts.transpileModule('const click='+handler.getText(source),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText
 const click=new Function('row','jdWorkspaceNavigation','setJdWorkspaceRequest',code+';return click')(row,navigation,value=>selected.push(value))
 click();click();assert.deepEqual(selected,[row,row]);assert.deepEqual(navigation.current,{dirty:false,busy:false})
})
test('closing JD workspace protects unsaved changes and blocks while saving',()=>{
 const state={current:{dirty:true,busy:true}};let closed=0,confirmation
 const code=ts.transpileModule(closeFunction.getText(source),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText
 const close=new Function('jdWorkspaceNavigation','setJdWorkspaceRequest','Modal',code+';return closeJdWorkspace')(state,()=>closed++,{confirm:value=>confirmation=value})
 close();assert.equal(closed,0);assert.equal(confirmation,undefined)
 state.current.busy=false;close();assert.equal(closed,0);assert.equal(confirmation.cancelText,'Keep editing')
 confirmation.onOk();assert.equal(closed,1);assert.deepEqual(state.current,{dirty:false,busy:false})
 close();assert.equal(closed,2)
})
