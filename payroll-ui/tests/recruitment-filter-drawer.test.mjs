import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import ts from 'typescript'
function harness(){
 let open=false,resets=0
 const exports={}
 const code=ts.transpileModule(readFileSync(new URL('../src/components/RecruitmentRecordList.tsx',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText
 const jsx=(type,props)=>({type,props})
 new Function('exports','require',code)(exports,name=>{
  if(name==='react')return {useState:()=>[open,value=>{open=value}],useEffect:()=>{}}
  if(name==='react/jsx-runtime')return {jsx,jsxs:jsx,Fragment:'Fragment'}
  if(name==='antd')return Object.fromEntries(['Button','Badge','Drawer','Space'].map(name=>[name,name]))
  if(name==='../hooks/useRecruitmentPreferences')return {useRecruitmentView:()=> 'Cards'}
  if(name==='@ant-design/icons')return {FilterOutlined:'FilterOutlined'}
  return {}
 })
 return {render:count=>exports.RecruitmentFilterPanel({count,children:{type:'filter-content',props:{}},onReset:()=>resets++}),resets:()=>resets}
}
const nodes=value=>Array.isArray(value)?value.flatMap(nodes):value?.props?[value,...nodes(value.props.children),...nodes(value.props.footer)]:[]
test('filters start closed, open on demand and close through Show results or the drawer close button',()=>{
 const h=harness();let tree=h.render(2)
 const find=type=>nodes(tree).find(node=>node.type===type)
 assert.equal(find('Drawer').props.open,false)
 let trigger=find('Button');assert.equal(trigger.props['aria-expanded'],false);assert.equal(trigger.props['aria-label'],'Filters (2 active)')
 trigger.props.onClick();tree=h.render(2);assert.equal(find('Drawer').props.open,true)
 nodes(find('Drawer').props.footer).find(node=>node.type==='Button'&&node.props.children==='Show results').props.onClick()
 tree=h.render(2);assert.equal(find('Drawer').props.open,false)
 find('Button').props.onClick();tree=h.render(2);find('Drawer').props.onClose();tree=h.render(2);assert.equal(find('Drawer').props.open,false)
})
test('reset invokes the existing reset handler and only the drawer contains the filter fields',()=>{
 const h=harness(),tree=h.render(3),drawer=nodes(tree).find(node=>node.type==='Drawer')
 nodes(drawer.props.footer).find(node=>node.type==='Button'&&node.props.children==='Reset filters').props.onClick()
 assert.equal(h.resets(),1);assert.equal(drawer.props.destroyOnClose,true)
 assert.equal(nodes(tree).filter(node=>node.type==='filter-content').length,1)
 assert.equal(nodes(tree).some(node=>node.props.className==='recruitment-desktop-filters'),false)
})
test('application, job posting and shared record filters are in the search toolbar',()=>{
 for(const name of ['RecruitmentRecordList','RecruitmentTalentWorkspace','RecruitmentJobPostingManager']){
  const source=ts.createSourceFile(name+'.tsx',readFileSync(new URL('../src/components/'+name+'.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
  let count=0
  const walk=node=>{
   if(ts.isJsxElement(node)&&node.openingElement.tagName.getText(source)==='RecruitmentFilterPanel'){
    count++;let parent=node.parent,inside=false
    while(parent){
     if(ts.isJsxElement(parent)&&parent.openingElement.attributes.properties.some(p=>ts.isJsxAttribute(p)&&p.name.getText(source)==='className'&&p.initializer?.text?.includes('candidate-list-toolbar')))inside=true
     parent=parent.parent
    }
    assert.equal(inside,true,name+' filter should be next to the search controls')
   }
   ts.forEachChild(node,walk)
  }
  walk(source);assert.equal(count,1)
 }
})
