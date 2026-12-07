import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
const jsx={jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})}
function load(file,mocks={}) {
 const result={};const source=readFileSync(new URL('../src/components/'+file,import.meta.url),'utf8')
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText
 new Function('exports','require',code)(result,name=>name in mocks?mocks[name]:name==='react/jsx-runtime'?jsx:name==='@ant-design/icons'?{CheckCircleOutlined:'CheckCircleOutlined'}:name==='antd'?{Button:'Button',Result:'Result',Space:'Space',Tag:'Tag'}:{})
 return result.default
}
function nodes(value){return Array.isArray(value)?value.flatMap(nodes):value?.props?[value,...nodes(value.props.children),...nodes(value.props.extra)]:[]}
function visibleText(value){return Array.isArray(value)?value.map(visibleText).join(' '):value?.props?[value.props.title,value.props.subTitle,visibleText(value.props.children),visibleText(value.props.extra)].filter(Boolean).join(' '):typeof value==='string'?value:''}
const Success=load('PublicApplicationSuccess.tsx')
test('submission confirmation is positive, preserves the APP reference and explains the original PIN',()=>{
 let opened=0
 const view=Success({applicationCode:'APP-TEST-0001',resumeUpdated:false,canTrack:true,onTrack:()=>opened++})
 assert.equal(view.props.status,'success');assert.equal(view.props.title,'Application submitted')
 const text=visibleText(view)
 assert.match(text,/APP-TEST-0001/);assert.match(text,/6-digit code from your first verification email/);assert.match(text,/original PIN/)
 assert.doesNotMatch(text,/ATS|processing issue|HR review|automated|error/i)
 nodes(view).find(node=>node.type==='Button').props.onClick();assert.equal(opened,1)
})
test('resume replacement has a safe success message and unverified applications are not promised a PIN',()=>{
 const view=Success({applicationCode:'APP-TEST-0001',resumeUpdated:true,canTrack:false,onTrack:()=>{throw Error('unavailable')}})
 assert.equal(view.props.title,'Resume updated');assert.match(view.props.subTitle,/received/)
 assert.equal(nodes(view).some(node=>node.type==='Button'),false);assert.doesNotMatch(visibleText(view),/PIN/)
})
test('candidate tracker omits internal processing failures while retaining the application and interview timeline',()=>{
 const Tracker=load('CandidateTrackerStatus.tsx',{'../utils/apiDateTime':{formatApiDateTime:()=> '06 Dec 2026'}})
 const view=Tracker({tracker:{candidateName:'Example Candidate',applications:[{applicationId:1,applicationCode:'APP-TEST-0001',positionTitle:'Developer',currentStatus:'Active',currentStage:'Application received',appliedAt:'2026-12-06',processingStatus:'NeedsReview',processingMessage:'PRIVATE_ATS_FAILURE_SENTINEL',timeline:[{stage:'Application received',changedAt:'2026-12-06'}],interviews:[]}]}})
 assert.doesNotMatch(visibleText(view),/PRIVATE_ATS_FAILURE_SENTINEL|NeedsReview/)
 assert.match(visibleText(view),/APP-TEST-0001/);assert.match(visibleText(view),/Application timeline/)
})
test('successful resume upload retains the file without exposing a parser failure',async()=>{
 const source=ts.createSourceFile('page.tsx',readFileSync(new URL('../src/pages/PublicCareersPage.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
 let upload
 const walk=node=>{if(ts.isVariableDeclaration(node)&&node.name.getText(source)==='upload')upload=node.initializer;ts.forEachChild(node,walk)}
 walk(source)
 const compiled=ts.transpileModule('const upload='+upload.getText(source),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText
 let notice,files=[]
 const run=new Function('session','uploadPublicApplicationFile','setFiles','setValues','mergeResumeSuggestions','setResumePrefill','setValidationError',compiled+';return upload')({sessionToken:'opaque'},async()=>({ok:true,data:{fieldId:7,originalFileName:'resume.pdf',parsingStatus:'NeedsReview',parsingError:'PRIVATE_PARSER_FAILURE_SENTINEL'}}),update=>files=update(files),()=>{},()=>{},value=>notice=value,()=>{})
 assert.equal((await run({id:7},{name:'resume.pdf'})).ok,true)
 assert.equal(files[0].originalFileName,'resume.pdf');assert.equal(notice.status,'info')
 assert.equal(notice.message,'Resume uploaded. Please complete any remaining application details.')
 assert.doesNotMatch(notice.message,/PRIVATE_PARSER_FAILURE_SENTINEL/)
})
