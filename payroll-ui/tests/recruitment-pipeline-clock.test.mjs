import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const compile = path => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

test('hundreds of live SLA labels share one timer and release it after the last label unmounts', () => {
  const exports = {}, subscriptions = []
  let now = 1000, startCount = 0, stopCount = 0, tick
  const react = { useSyncExternalStore(subscribe, snapshot) { subscriptions.push({ subscribe, snapshot }); return snapshot() } }
  new Function('exports', 'require', 'Date', 'setInterval', 'clearInterval', compile('../src/utils/usePipelineClock.ts'))(
    exports, () => react, { now: () => now }, fn => { startCount++; tick = fn; return 1 }, () => { stopCount++ },
  )
  let notifications = 0
  const release = Array.from({ length: 500 }, () => {
    exports.usePipelineClock()
    return subscriptions.at(-1).subscribe(() => { notifications++ })
  })
  assert.equal(startCount, 1)
  now = 2000; tick()
  assert.equal(notifications, 500)
  assert.equal(subscriptions[0].snapshot(), 2000)
  release.slice(0, -1).forEach(unsubscribe => unsubscribe())
  assert.equal(stopCount, 0)
  release.at(-1)()
  assert.equal(stopCount, 1)
})

test('paused clocks and an unfiltered pipeline do not subscribe to per-second updates', () => {
  const exports = {}
  let starts = 0, subscription
  const react = { useSyncExternalStore(subscribe, snapshot) { subscription = subscribe; return snapshot() } }
  new Function('exports', 'require', 'setInterval', compile('../src/utils/usePipelineClock.ts'))(
    exports, () => react, () => { starts++; return 1 },
  )
  exports.usePipelineClock(false)
  const unsubscribe = subscription(() => assert.fail('Inactive clock cannot tick'))
  unsubscribe()
  assert.equal(starts, 0)
})

function wheelHarness(pageScrollsVertically) {
  const exports = {}, handlers = new Map()
  class Element {}
  const root = Object.assign(new Element(), { scrollWidth: 1000, clientWidth: 300, scrollLeft: 0,
    addEventListener: (name, handler) => handlers.set(name, handler), removeEventListener: name => handlers.delete(name) })
  const react = { useState: () => [root, () => {}], useEffect: setup => setup(), useCallback: fn => fn }
  new Function('exports', 'require', 'HTMLElement', 'window', compile('../src/utils/usePipelineScroller.ts'))(
    exports, () => react, Element, { getComputedStyle: () => ({ overflowY: 'visible' }) },
  )
  exports.usePipelineScroller({ pageScrollsVertically })
  return (deltaX, deltaY, shiftKey = false) => {
    let prevented = false
    handlers.get('wheel')({ target: root, deltaX, deltaY, shiftKey, preventDefault: () => { prevented = true } })
    return { left: root.scrollLeft, prevented }
  }
}

test('Both views lets the normal mouse wheel reach the long page while retaining horizontal gestures', () => {
  const wheel = wheelHarness(true)
  assert.deepEqual(wheel(0, 120), { left: 0, prevented: false })
  assert.deepEqual(wheel(80, 0), { left: 80, prevented: true })
  assert.deepEqual(wheel(0, 120, true), { left: 200, prevented: true })
})

test('a bounded Card view retains the existing header-wheel horizontal navigation', () => {
  assert.deepEqual(wheelHarness(false)(0, 120), { left: 120, prevented: true })
})
