import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import ts from 'typescript'
import * as jsx from 'react/jsx-runtime'

const source=ts.transpileModule(readFileSync(new URL('../src/components/AttendanceCalendarGrid.tsx',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
const selection={attendanceCellSelectionKey:(row,date)=>`${row}|${date}`}
class ElementView{constructor(input=false){this.input=input}closest(){return this.input?this:null}}
function mount(overrides={}){
  const previousElement=globalThis.Element,previousDocument=globalThis.document,document={activeElement:null}
  globalThis.Element=ElementView;globalThis.document=document
  const slots=[],nodes=new Map();let cursor=0,dirty=true,effects=[],tree,refs=[]
  const react={
    useRef(initial){const i=cursor++;return slots[i]??(slots[i]={current:initial})},
    useState(initial){const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return[slots[i],value=>{const next=typeof value==='function'?value(slots[i]):value;if(!Object.is(next,slots[i])){slots[i]=next;dirty=true}}]},
    useEffect(effect,deps){const i=cursor++,old=slots[i];if(!old||deps.some((value,index)=>value!==old.deps[index])){slots[i]={deps};effects.push(effect)}},
  }
  const exports={};new Function('exports','require',source)(exports,name=>name==='react'?react:name==='react/jsx-runtime'?jsx:name==='antd'?{Pagination:'Pagination'}:name.includes('attendanceCellSelection')?selection:{})
  const calls={keyboard:[],paste:[],clear:[],click:[],dates:[]}
  let props={rows:[{id:'R1'},{id:'R2'},{id:'R3'}],dates:['2030-01-01','2030-01-02','2030-01-03'],getRowKey:row=>row.id,renderIdentity:row=>row.id,getCell:row=>({text:row.id}),onCellClick:(...args)=>calls.click.push(args),onKeyboardSelect:(...args)=>calls.keyboard.push(args),onPasteCells:(...args)=>calls.paste.push(args),onClearCells:(...args)=>calls.clear.push(args),onDateClick:date=>calls.dates.push(date),...overrides}
  const walk=(predicate,node)=>Array.isArray(node)?node.flatMap(child=>walk(predicate,child)):node?.props?[...(predicate(node)?[node]:[]),...walk(predicate,node.props.children)]:[]
  function render(next){if(next){props={...props,...next};dirty=true}let count=0;do{dirty=false;cursor=0;effects=[];tree=exports.default(props);refs.forEach(ref=>ref(null));refs=[]
    for(const node of walk(node=>node.type==='td'&&typeof node.props.ref==='function',tree)){
      const key=node.props['aria-label'];let element=nodes.get(key)
      if(!element){element=new ElementView();element.focus=()=>{document.activeElement=element;element.props.onFocus?.()};element.scrollIntoView=()=>{};element.querySelector=()=>({click:()=>element.props.onClick?.({target:element})});nodes.set(key,element)}
      element.props=node.props;node.props.ref(element);refs.push(node.props.ref)
    }
    effects.forEach(effect=>effect());if(++count>20)throw Error('Renderer did not settle')
  }while(dirty);return tree}
  const all=predicate=>walk(predicate,tree),cell=(id,date)=>all(node=>node.type==='td'&&node.props['aria-label']?.startsWith(`${id} ${date} `))[0]
  const event=(key,node,extra={})=>({key,target:nodes.get(node.props['aria-label']),currentTarget:nodes.get(node.props['aria-label']),shiftKey:false,preventDefault(){this.prevented=true},...extra})
  render()
  return{render,calls,all,cell,document,event,props:()=>props,node:node=>nodes.get(node.props['aria-label']),
    close(){refs.forEach(ref=>ref(null));globalThis.Element=previousElement;globalThis.document=previousDocument},
  }
}

test('keyboard arrows skip disabled cells and preserve the original cell for first Shift selection',()=>{
  const h=mount({isCellDisabled:(row,date)=>row.id==='R2'||row.id==='R1'&&date==='2030-01-02'})
  try{
    let first=h.cell('R1','2030-01-01');first.props.onKeyDown(h.event('ArrowRight',first,{shiftKey:true}));h.render()
    assert.equal(h.document.activeElement.props['aria-label'],'R1 2030-01-03 R1')
    const [row,date,extend,origin]=h.calls.keyboard[0];assert.equal(row.id,'R1');assert.equal(date,'2030-01-03');assert.equal(extend,true);assert.equal(origin.row.id,'R1');assert.equal(origin.date,'2030-01-01')
    const third=h.cell('R1','2030-01-03');third.props.onKeyDown(h.event('ArrowDown',third));h.render()
    assert.equal(h.document.activeElement.props['aria-label'],'R3 2030-01-03 R3')
  }finally{h.close()}
})

test('disabled origins do not invoke Delete, paste or keyboard selection callbacks',()=>{
  const h=mount({isCellDisabled:row=>row.id==='R2'})
  try{
    const disabled=h.cell('R2','2030-01-01')
    disabled.props.onKeyDown(h.event('Delete',disabled));disabled.props.onKeyDown(h.event('ArrowDown',disabled))
    disabled.props.onPaste(h.event('',disabled,{clipboardData:{getData:()=>'P'}}))
    assert.deepEqual(h.calls.clear,[]);assert.deepEqual(h.calls.paste,[]);assert.deepEqual(h.calls.keyboard,[])
  }finally{h.close()}
})

test('selection changes focus a selected rendered editable cell for toolbar/header copy and paste',()=>{
  let selected=new Set(),h=mount({selectionToken:selected,isSelected:(row,date)=>selected.has(selection.attendanceCellSelectionKey(row.id,date))})
  try{
    h.document.activeElement=new ElementView();selected=new Set(['R2|2030-01-02']);h.render({selectionToken:selected})
    assert.equal(h.document.activeElement.props['aria-label'],'R2 2030-01-02 R2')
    const target=h.cell('R2','2030-01-02'),copied=[]
    target.props.onCopy(h.event('',target,{clipboardData:{setData:(type,text)=>copied.push([type,text])}}))
    target.props.onPaste(h.event('',target,{clipboardData:{getData:()=>'P\tA'}}))
    assert.deepEqual(copied,[['text/plain','R2']]);assert.equal(h.calls.paste[0][0],'P\tA');assert.equal(h.calls.paste[0][1].id,'R2')
    const editor=new ElementView(true);h.document.activeElement=editor;selected=new Set(['R3|2030-01-03']);h.render({selectionToken:selected})
    assert.equal(h.document.activeElement,editor,'an active editor keeps its focus')
    target.props.onPaste(h.event('',target,{target:editor,clipboardData:{getData:()=>'A'}}));assert.equal(h.calls.paste.length,1)
  }finally{h.close()}
})

test('only one editable date cell is a Tab stop and focus updates that roving cell',()=>{
  const h=mount()
  try{
    const stops=()=>h.all(node=>node.type==='td'&&node.props.tabIndex===0)
    assert.equal(stops().length,1);assert.equal(stops()[0].props['aria-label'],'R1 2030-01-01 R1')
    h.node(h.cell('R3','2030-01-03')).focus();h.render()
    assert.equal(stops().length,1);assert.equal(stops()[0].props['aria-label'],'R3 2030-01-03 R3')
    h.render({disabled:true});assert.equal(stops().length,0)
  }finally{h.close()}
})

test('5000 employees render only one page while cross-page arrows and clipboard keep the complete scope',()=>{
  const rows=Array.from({length:5000},(_,i)=>({id:`R${i+1}`})),dates=Array.from({length:31},(_,i)=>`2030-01-${String(i+1).padStart(2,'0')}`)
  const selected=new Set(['R1|2030-01-01','R5000|2030-01-01']),h=mount({rows,dates,isSelected:(row,date)=>selected.has(selection.attendanceCellSelectionKey(row.id,date))})
  try{
    const dataCells=()=>h.all(node=>node.type==='td'&&node.props.ref)
    assert.equal(dataCells().length,3100);assert.equal(h.all(node=>node.type==='table')[0].props['aria-rowcount'],5001)
    let pagination=h.all(node=>node.type==='Pagination')[0];assert.equal(pagination.props.total,5000);assert.equal(pagination.props.pageSize,100)
    const edge=h.cell('R100','2030-01-31');edge.props.onKeyDown(h.event('ArrowDown',edge,{shiftKey:true}));h.render()
    pagination=h.all(node=>node.type==='Pagination')[0];assert.equal(pagination.props.current,2);assert.equal(dataCells().length,3100)
    assert.equal(h.document.activeElement.props['aria-label'],'R101 2030-01-31 R101');assert.equal(h.calls.keyboard.at(-1)[3].row.id,'R100')
    const target=h.cell('R101','2030-01-01'),copied=[]
    target.props.onCopy(h.event('',target,{clipboardData:{setData:(_,text)=>copied.push(text)}}))
    const lines=copied[0].split('\n');assert.equal(lines.length,5000);assert.equal(lines[0],'R1');assert.equal(lines.at(-1),'R5000')
    target.props.onPaste(h.event('',target,{clipboardData:{getData:()=>'P\nA'}}));assert.equal(h.calls.paste.at(-1)[1].id,'R101');assert.equal(h.props().rows.length,5000)
    pagination.props.onChange(1,25);h.render();assert.equal(dataCells().length,775);assert.equal(h.all(node=>node.type==='Pagination')[0].props.total,5000)
  }finally{h.close()}
})

test('up to 100 employees keep the existing unpaged calendar and full filtered column action',()=>{
  const h=mount({rows:Array.from({length:100},(_,i)=>({id:`R${i+1}`}))})
  try{
    assert.equal(h.all(node=>node.type==='Pagination').length,0);assert.equal(h.all(node=>node.type==='td'&&node.props.ref).length,300)
    const button=h.all(node=>node.type==='button'&&node.props['aria-label']==='Select attendance column 2030-01-01')[0]
    assert.equal(button.props.title,'Select all filtered employees for 2030-01-01');button.props.onClick();assert.deepEqual(h.calls.dates,['2030-01-01'])
  }finally{h.close()}
})
