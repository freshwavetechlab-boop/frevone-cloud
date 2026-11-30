import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const exports = {}
new Function('exports', ts.transpileModule(readFileSync(new URL('../src/utils/attendanceCellSelection.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(exports)
const { attendanceCellSelectionKey: key, selectAttendanceCell: select, planAttendancePaste: paste } = exports
const rows = ['employee1:locationA', 'employee1:locationB', 'employee2:locationA']
const dates = ['2026-12-01', '2026-12-02', '2026-12-03']
const cell = (r, c) => ({ rowKey: rows[r], date: dates[c] })

test('same employee at two locations remains separately selectable; toggles never mutate prior selection', () => {
  const first = new Set([key(rows[0], dates[0])])
  const both = select(first, cell(0, 0), cell(1, 0), rows, dates, false)
  assert.deepEqual([...first], [key(rows[0], dates[0])])
  assert.equal(both.size, 2)
  assert.deepEqual([...select(both, cell(1, 0), cell(0, 0), rows, dates, false)], [key(rows[1], dates[0])])
})

test('Shift rectangles work backwards across rows and dates while retaining disjoint Ctrl selections', () => {
  const separate = key(rows[2], dates[2])
  const selection = select(new Set([separate]), cell(1, 1), cell(0, 0), rows, dates, true)
  assert.deepEqual(selection, new Set([separate, key(rows[0], dates[0]), key(rows[0], dates[1]), key(rows[1], dates[0]), key(rows[1], dates[1])]))
  const grown = select(selection, cell(1, 1), cell(2, 2), rows, dates, true)
  assert.ok(grown.has(key(rows[1], dates[2])))
  assert.ok(grown.has(key(rows[2], dates[1])))
  assert.equal(select(grown, cell(0, 0), { rowKey: 'hidden', date: dates[0] }, rows, dates, true).size, grown.size)
})

test('TSV planning retains explicit zero, normalizes line endings and skips only caller-approved blank cells', () => {
  const planned = paste('0\tP\r\n\t0.5\r\n', rows, dates, cell(0, 0), text => text === '' ? null : text)
  assert.deepEqual(planned, [
    { ...cell(0, 0), value: '0' }, { ...cell(0, 1), value: 'P' }, { ...cell(1, 1), value: '0.5' },
  ])
})

test('out-of-bounds paste is rejected before parsing any cells', () => {
  let parsed = 0
  assert.throws(() => paste('P\tA', rows, dates, cell(0, 2), text => { parsed++; return text }), /beyond the visible/)
  assert.equal(parsed, 0)
  assert.throws(() => paste('P\nA', rows, dates, cell(2, 0), text => text), /Nothing was changed/)
  assert.throws(() => paste('P', rows, dates, { rowKey: 'hidden', date: dates[0] }, text => text), /Choose a visible/)
})

test('invalid token aborts the complete plan without publishing partial edits', () => {
  let planned
  assert.throws(() => {
    planned = paste('P\tINVALID', rows, dates, cell(0, 0), text => {
      if (text === 'INVALID') throw Error('Unsupported attendance')
      return text
    })
  }, /Unsupported attendance/)
  assert.equal(planned, undefined)
})

test('planning supports 5,000 employee rows and rejects excessive paste sizes', () => {
  const manyRows = Array.from({ length: 5000 }, (_, i) => `employee${i}:locationA`)
  const month = Array.from({ length: 31 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`)
  const line = Array(31).fill('P').join('\t')
  const plan = paste(Array(5000).fill(line).join('\n'), manyRows, month, { rowKey: manyRows[0], date: month[0] }, text => text)
  assert.equal(plan.length, 155000)
  assert.deepEqual(plan.at(-1), { rowKey: manyRows.at(-1), date: month.at(-1), value: 'P' })
  assert.throws(() => paste(Array(6500).fill(line).join('\n'), manyRows, month, { rowKey: manyRows[0], date: month[0] }, text => text), /200,000/)
})
