import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
const jsx = { jsx: (type, props) => ({type,props}), jsxs: (type, props) => ({type,props}) }
function harness({approved=false, canApprove=true, failure=false}={}) {
  const states=[]; let index=0, saved=0; const posts=[]
  const exports={}
  const code=ts.transpileModule(readFileSync(new URL('../src/components/RecruitmentManualAtsApprovalButton.tsx',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText
  new Function('exports','require',code)(exports,name=>name==='react/jsx-runtime'?jsx:name==='react'?{useState:initial=>{const i=index++;if(!(i in states))states[i]=initial;return [states[i],value=>states[i]=value]}}:name==='antd'?{Alert:'Alert',Button:'Button',Checkbox:'Checkbox',Input:{TextArea:'TextArea'},Modal:'Modal',Space:'Space',Typography:{Paragraph:'Paragraph',Text:'Text'}}:name==='../services/apiClient'?{
    getJsonResult:async()=>({ok:true,data:{contextKey:'bound-context',approved,canApprove,reason:'Prior evidence',reviewer:'Reviewer'}}),
    postJson:async(url,body)=>{posts.push({url,body});return failure?{ok:false,error:'Role changed'}:{ok:true,data:{}}},
  }:{})
  const render=()=>{index=0;return exports.default({applicationId:123,approved,onChanged:async()=>saved++})}
  const nodes=value=>Array.isArray(value)?value.flatMap(nodes):value?.props?[value,...nodes(value.props.children)]:[]
  const find=(type)=>nodes(render()).find(node=>node.type===type)
  const open=async()=>{find('Button').props.onClick();await new Promise(resolve=>setImmediate(resolve))}
  return {find,open,posts,get saved(){return saved}}
}
test('approval requires reason and attestation and sends context-bound explicit approval',async()=>{
  const h=harness();await h.open()
  assert.equal(h.find('Modal').props.okButtonProps.disabled,true)
  h.find('TextArea').props.onChange({target:{value:'Degree and experience checked from the uploaded resume.'}})
  assert.equal(h.find('Modal').props.okButtonProps.disabled,true)
  h.find('Checkbox').props.onChange({target:{checked:true}})
  assert.equal(h.find('Modal').props.okButtonProps.disabled,false)
  await h.find('Modal').props.onOk()
  assert.equal(h.saved,1);assert.equal(h.posts.length,1)
  assert.equal(h.posts[0].url,'/api/recruitment/applications/123/manual-ats-approval')
  assert.equal(h.posts[0].body.contextKey,'bound-context');assert.equal(h.posts[0].body.approve,true)
  assert.equal(h.posts[0].body.requirementsReviewed,true)
  assert.equal('score' in h.posts[0].body,false)
})
test('server refusal retains the modal and displays correction without claiming success',async()=>{
  const h=harness({failure:true});await h.open()
  h.find('TextArea').props.onChange({target:{value:'Reviewed the source resume and role requirements.'}})
  h.find('Checkbox').props.onChange({target:{checked:true}})
  await h.find('Modal').props.onOk()
  assert.equal(h.saved,0);assert.equal(h.find('Modal').props.open,true)
  // Find error in rendered element payload.
  assert.match(JSON.stringify(h.find('Modal')),/Role changed/)
})
test('withdrawal records a reason without reattesting approval and unavailable permission stays disabled',async()=>{
  const h=harness({approved:true});await h.open()
  h.find('TextArea').props.onChange({target:{value:'Withdrawing approval after further evidence review.'}})
  assert.equal(h.find('Modal').props.okButtonProps.disabled,false)
  await h.find('Modal').props.onOk()
  assert.equal(h.posts[0].body.approve,false);assert.equal(h.saved,1)
  const denied=harness({canApprove:false});await denied.open()
  assert.equal(denied.find('Checkbox').props.disabled,true)
  assert.equal(denied.find('Modal').props.okButtonProps.disabled,true)
})
