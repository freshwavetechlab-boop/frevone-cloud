import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import ts from 'typescript'
const require=createRequire(import.meta.url), React=require('react')
const compile=file=>ts.transpileModule(readFileSync(new URL('../src/'+file,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText
const exported={}
new Function('exports','require',compile('services/recruitmentDeletionReview.ts'))(exported,name=>name==='./apiClient'?{}:require(name))
test('confirmation fails closed until the dependency review succeeds and is acknowledged',()=>{
 const can=exported.canConfirmRecruitmentDeletion
 assert.equal(can(null,true,false),false)
 assert.equal(can({canDelete:false,blockers:[{}]},true,false),false)
 assert.equal(can({canDelete:true,blockers:[{}]},true,false),false)
 assert.equal(can({canDelete:true,blockers:[]},false,false),false)
 assert.equal(can({canDelete:true,blockers:[]},true,true),false)
 assert.equal(can({canDelete:true,blockers:[]},true,false),true)
})
function harness(read,remove=async()=>{}){
 const state=[],refs=[],effects=[],deps=[];let cursor=0,rc=0,ec=0
 const api={...exported,getRecruitmentDeletionReview:read};const module={}
 new Function('exports','require',compile('components/RecruitmentDeleteConfirm.tsx'))(module,name=>{
  if(name==='react')return {...React,useState:initial=>{const i=cursor++;if(!(i in state))state[i]=initial;return[state[i],value=>state[i]=typeof value==='function'?value(state[i]):value]},useRef:value=>refs[rc++]??(refs[rc-1]={current:value}),useEffect:(run,next)=>{const i=ec++;if(!deps[i]||next.some((v,j)=>v!==deps[i][j])){deps[i]=next;effects.push(run)}}}
  if(name==='antd')return Object.fromEntries(['Alert','Button','Checkbox','Modal','Spin','Tooltip'].map(x=>[x,x]))
  if(name==='@ant-design/icons')return {DeleteOutlined:'DeleteIcon'}
  if(name.includes('recruitmentDeletionReview'))return api
  return require(name)
 })
 const props={kind:'applications',recordId:42,onConfirm:remove,children:React.createElement('Button',{onClick:event=>event.stopPropagation()},'Delete')}
 function render(){cursor=rc=ec=0;const tree=module.default(props);while(effects.length)effects.shift()();return tree}
 const modal=()=>render().props.children[1]
 return{props,render,modal,open:()=>render().props.children[0].props.onClick({stopPropagation(){}})}
}
const flush=()=>new Promise(resolve=>setImmediate(resolve))
const all=(node,type)=>Array.isArray(node)?node.flatMap(n=>all(n,type)):node?.props?[...(node.type===type?[node]:[]),...all(node.props.children,type)]:[]
test('clicking a row button opens review without deleting; dependency blockers keep confirm disabled',async()=>{
 let deleted=0,reads=0
 const h=harness(async()=>{reads++;return{ok:true,data:{canDelete:false,warning:'Permanent',blockers:[{count:2,label:'interviews',remedy:'Cancel and retain',href:'/recruitment/interviews?clientId=17'}]}}},async()=>{deleted++})
 h.open();await flush()
 const modal=h.modal()
 assert.equal(modal.props.open,true)
 assert.equal(reads,1)
 assert.equal(modal.props.okButtonProps.disabled,true)
 assert.equal(all(modal,'a')[0].props.href,'/recruitment/interviews?clientId=17')
 modal.props.onOk();await flush();assert.equal(deleted,0)
})
test('acknowledgement is required and repeated confirmation sends only one delete',async()=>{
 let deleted=0,finish
 const h=harness(async()=>({ok:true,data:{canDelete:true,warning:'Permanent',blockers:[]}}),()=>{deleted++;return new Promise(resolve=>finish=resolve)})
 h.open();await flush()
 assert.equal(h.modal().props.okButtonProps.disabled,true)
 all(h.modal(),'Checkbox')[0].props.onChange({target:{checked:true}})
 const modal=h.modal();assert.equal(modal.props.okButtonProps.disabled,false)
 modal.props.onOk();modal.props.onOk();await flush()
 assert.equal(deleted,1);assert.equal(h.modal().props.cancelButtonProps.disabled,true)
 finish();await flush();assert.equal(h.modal().props.open,false)
})
test('a failed review cannot authorize deletion and a changed server dependency remains visible',async()=>{
 let ok=false,deleted=0
 const h=harness(async()=>ok?{ok:true,data:{canDelete:true,warning:'Permanent',blockers:[]}}:{ok:false,error:'Review unavailable'},async()=>{deleted++;throw Error('1 linked interview: retain it')})
 h.open();await flush();assert.equal(h.modal().props.okButtonProps.disabled,true)
 h.modal().props.onOk();await flush();assert.equal(deleted,0)
 ok=true;all(h.modal(),'Button')[0].props.onClick();await flush()
 all(h.modal(),'Checkbox')[0].props.onChange({target:{checked:true}})
 h.modal().props.onOk();await flush()
 const modal=h.modal();assert.equal(modal.props.open,true);assert.equal(modal.props.okButtonProps.disabled,true)
 assert.equal(all(modal,'Alert')[0].props.description,'1 linked interview: retain it')
})

test('a review from a previous row cannot authorize deletion after switching records',async()=>{
 let resolveReview,deleted=0
 const h=harness(()=>new Promise(resolve=>resolveReview=resolve),async()=>{deleted++})
 h.open()
 h.props.recordId=99
 h.render()
 resolveReview({ok:true,data:{canDelete:true,warning:'Permanent',blockers:[]}})
 await flush()
 assert.equal(h.modal().props.open,false)
 assert.equal(h.modal().props.okButtonProps.disabled,true)
 h.modal().props.onOk();await flush();assert.equal(deleted,0)
})
