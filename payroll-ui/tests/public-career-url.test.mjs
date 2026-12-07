import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import ts from 'typescript'
const code=ts.transpileModule(readFileSync(new URL('../src/services/publicCareerUrl.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
const exports={};new Function('exports',code)(exports)
const normalize=exports.normalizePublicCareerUrl
const slug='e7586e273ca24293b2967e9d1b39fd86',canonical=`https://litenergys.frevone.frevo.co.in/careers/${slug}`
test('the server-generated client destination is retained for root administrators and other browser domains',()=>{
 for(const origin of ['https://frevone.frevo.co.in','https://another.frevone.frevo.co.in','http://localhost:5173']) {
  const result={};new Function('exports','window',code)(result,{location:{origin}})
  assert.equal(result.normalizePublicCareerUrl(canonical,slug),canonical)
 }
})
test('a generated local client URL preserves its UI port and job identity',()=>{
 const url=`http://litenergys.localhost:5173/careers/${slug}`
 assert.equal(normalize(url,slug),url)
})
test('invalid paths, mismatched slugs and non-web schemes cannot become candidate links',()=>{
 for(const url of ['', 'javascript:alert(1)', 'https://host.invalid/login', 'https://host.invalid/careers/other'])assert.equal(normalize(url,slug),'')
})
test('credentials, query and fragment are removed while the generated career path is retained',()=>{
 assert.equal(normalize(`https://user:password@litenergys.frevone.frevo.co.in/careers/${slug}?tracking=old#section`,slug),canonical)
})
