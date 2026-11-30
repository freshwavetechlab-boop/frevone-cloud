import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import ts from 'typescript'

const source = readFileSync(new URL('../src/utils/apiDateTime.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
function inTimeZone(timeZone) {
  const scenario = `const exports = {}; ${compiled}
    const input = '2026-11-29T21:56';
    const iso = exports.localDateTimeToApiUtc(input);
    const mysqlWithoutZone = iso.replace(/Z$/, '');
    const savedInput = exports.apiUtcDateTimeInput(mysqlWithoutZone);
    const explicitInput = exports.apiUtcDateTimeInput(iso);
    const savedAgain = exports.localDateTimeToApiUtc(savedInput);
    const instant = exports.apiUtcDate(mysqlWithoutZone);
    const explicit = exports.apiUtcDate(iso);
    const offset = exports.apiUtcDate('2026-11-29T21:56:00+05:30').toISOString();
    const display = instant.toLocaleString('en-IN', { dateStyle:'medium', timeStyle:'short' });
    process.stdout.write(JSON.stringify({input,iso,savedInput,explicitInput,savedAgain,instant:instant.toISOString(),explicit:explicit.toISOString(),offset,localHour:instant.getHours(),localMinute:instant.getMinutes(),display}));`
  const result = spawnSync(process.execPath, ['--input-type=commonjs', '-e', scenario], { encoding: 'utf8', env: { ...process.env, TZ: timeZone } })
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}

for (const zone of ['UTC', 'Asia/Kolkata']) test(`work-order received time retains 21:56 through review, UTC save, no-Z API view and edit in ${zone}`, () => {
  const result = inTimeZone(zone)
  assert.equal(result.savedInput, result.input)
  assert.equal(result.explicitInput, result.input)
  assert.equal(result.savedAgain, result.iso, 'Editing/re-saving must not apply the offset a second time')
  assert.equal(result.instant, result.explicit)
  assert.equal(result.localHour, 21)
  assert.equal(result.localMinute, 56)
  assert.match(result.display, /9:56|21:56/)
  assert.equal(result.iso, zone === 'Asia/Kolkata' ? '2026-11-29T16:26:00.000Z' : '2026-11-29T21:56:00.000Z')
  assert.equal(result.offset, '2026-11-29T16:26:00.000Z', 'An explicit source offset identifies the same instant in every browser timezone')
})

test('native and inline WorkOrder input/save/view share the UTC boundary helpers', () => {
  const native = readFileSync(new URL('../src/components/RecruitmentWorkOrderWorkspace.tsx', import.meta.url), 'utf8')
  const planning = readFileSync(new URL('../src/components/agentic/workflows/recruitmentPlanningWorkflow.ts', import.meta.url), 'utf8')
  assert.match(native, /receivedAtUtc: apiUtcDateTimeInput\(new Date\(\)\)/)
  assert.match(native, /receivedAtUtc: apiUtcDateTimeInput\(detail.receivedAtUtc\)/)
  assert.match(native, /receivedAtUtc: localDateTimeToApiUtc\(draft.receivedAtUtc\)/)
  assert.match(native, /apiUtcDate\(value\)\.toLocaleString/)
  assert.match(planning, /receivedAtUtc: apiUtcDateTimeInput\(existing.receivedAtUtc\)/)
  assert.match(planning, /draft.receivedAtUtc = localDateTimeToApiUtc\(draft.receivedAtUtc\)/)
})
