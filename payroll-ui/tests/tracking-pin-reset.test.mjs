import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
const jsx={jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})}
function harness({requestFails=false,confirmFails=false}={}) {
 const states=[];let index=0;const requests=[],confirms=[],reset=[]
 const result={}
 const compiled=ts.transpileModule(readFileSync(new URL('../src/components/TrackingPinReset.tsx',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText
 new Function('exports','require',compiled)(result,name=>name==='react/jsx-runtime'?jsx:name==='react'?{useEffect:()=>{},useState:initial=>{const i=index++;if(!(i in states))states[i]=initial;return [states[i],v=>states[i]=typeof v==='function'?v(states[i]):v]}}:name==='antd'?{Alert:'Alert',Button:'Button',Form:Object.assign('Form',{Item:'FormItem'}),Input:{Password:'Password'},Space:'Space'}:name==='../services/recruitmentOrchestrationService'?{
  requestTrackingPinReset:async(...args)=>{requests.push(args);return requestFails?{ok:false,error:'Please wait 60 seconds.'}:{ok:true,data:{resetToken:'opaque',resendAfterSeconds:60,message:'If the application reference and registered email match, a reset code will be sent.'}}},
  confirmTrackingPinReset:async(...args)=>{confirms.push(args);return confirmFails?{ok:false,error:'The reset code is invalid or expired.'}:{ok:true,data:{message:'PIN reset'}}},
 }:{})
 // Form is a component object because the JSX uses both Form and Form.Item.
 const render=()=>{index=0;return result.default({slug:'job-slug',initialApplicationCode:'APP-EXAMPLE-000001',onBack:()=>{},onReset:ref=>reset.push(ref)})}
 const nodes=v=>Array.isArray(v)?v.flatMap(nodes):v?.props?[v,...nodes(v.props.children)]:[]
 const find=label=>nodes(render()).find(x=>x.props['aria-label']===label)
 const button=label=>nodes(render()).find(x=>x.type==='Button'&&x.props.children===label)
 const submit=async()=>{render().props.onFinish();await new Promise(r=>setImmediate(r))}
 const set=(label,value)=>find(label).props.onChange({target:{value}})
 const send=async()=>{set('Registered email for PIN reset','candidate@example.invalid');await submit()}
 return {render,nodes,find,button,set,submit,send,requests,confirms,reset}
}
test('requests a code using reference and email without asking for the old PIN',async()=>{
 const h=harness();await h.send()
 assert.deepEqual(h.requests,[['job-slug','APP-EXAMPLE-000001','candidate@example.invalid']])
 assert.equal(h.find('Registered email for PIN reset').props.disabled,true)
 assert.equal(h.button('Resend code in 60s').props.disabled,true)
 assert.equal(h.find('Email reset code').props.autoComplete,'one-time-code')
 assert.equal(h.find('New tracking PIN').props.autoComplete,'new-password')
 assert.equal(h.confirms.length,0)
})
test('requires matching six-digit PIN fields before sending a confirmation',async()=>{
 const h=harness();await h.send()
 h.set('Email reset code','123456');h.set('New tracking PIN','012345');h.set('Confirm new tracking PIN','999999');await h.submit()
 assert.equal(h.confirms.length,0)
 assert.match(JSON.stringify(h.render()),/must match/)
 h.set('Confirm new tracking PIN','012345');await h.submit()
 assert.deepEqual(h.confirms,[['job-slug','opaque','123456','012345','012345']])
 assert.deepEqual(h.reset,['APP-EXAMPLE-000001'])
 assert.equal(h.find('New tracking PIN').props.value,'')
})
test('failed verification retains the form and never reports success',async()=>{
 const h=harness({confirmFails:true});await h.send()
 for(const [field,value] of [['Email reset code','123456'],['New tracking PIN','012345'],['Confirm new tracking PIN','012345']])h.set(field,value)
 await h.submit();assert.equal(h.reset.length,0)
 assert.match(JSON.stringify(h.render()),/invalid or expired/)
})
test('rate-limit failures do not open code entry and changing identity discards old reset proof',async()=>{
 const denied=harness({requestFails:true});await denied.send()
 assert.equal(denied.find('Email reset code'),undefined);assert.match(JSON.stringify(denied.render()),/wait 60 seconds/)
 const h=harness();await h.send()
 h.set('New tracking PIN','012345');h.button('Change reference or email').props.onClick()
 assert.equal(h.find('Email reset code'),undefined)
 assert.equal(h.find('Registered email for PIN reset').props.disabled,false)
})
