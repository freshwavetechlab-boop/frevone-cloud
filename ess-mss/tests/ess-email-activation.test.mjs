import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

function load(file, imports = {}) {
  const exports = {}
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
    .replaceAll('import.meta.env', '({ VITE_API_URL: "https://synthetic.invalid" })')
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText
  new Function('exports', 'require', code)(exports, name => {
    assert.ok(name in imports, `Unexpected dependency: ${name}`)
    return imports[name]
  })
  return exports
}
function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes)
  return tree && typeof tree === 'object' ? [tree, ...nodes(tree.props?.children)] : []
}
function text(tree) {
  if (Array.isArray(tree)) return tree.map(text).join('')
  return tree && typeof tree === 'object' ? text(tree.props?.children) : String(tree ?? '')
}
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }

// Exercise the component's real handlers and transport without a browser, live API or mail delivery.
function fixture() {
  const original = { fetch: globalThis.fetch, window: globalThis.window }
  const timers = new Map(), states = [], refs = [], effects = []
  let cursor = 0, refCursor = 0, effectCursor = 0, timerId = 0, alive = true, clock = Date.now()
  const window = {
    setTimeout: callback => { timers.set(++timerId, callback); return timerId },
    clearTimeout: id => timers.delete(id),
    setInterval: callback => { timers.set(++timerId, callback); return timerId },
    clearInterval: id => timers.delete(id),
  }
  globalThis.window = window
  const react = {
    useState(initial) {
      const index = cursor++
      if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial
      return [states[index], next => { if (alive) states[index] = typeof next === 'function' ? next(states[index]) : next }]
    },
    useRef(initial) { const index = refCursor++; return refs[index] ??= { current: initial } },
    useEffect(action, dependencies) {
      const index = effectCursor++, previous = effects[index]
      if (previous && dependencies.every((value, i) => Object.is(value, previous.dependencies[i]))) return
      previous?.cleanup?.()
      effects[index] = { dependencies, cleanup: action() }
    },
  }
  const api = load('services/essApi.ts')
  const { EssEmailActivation } = load('components/EssEmailActivation.tsx', {
    react, 'react/jsx-runtime': jsx, '../services/essApi': api, './EssEmailActivation.css': {},
  })
  const h = { requests: [], completed: [], respond: () => Response.json({ error: 'Synthetic missing user.' }, { status: 400 }) }
  globalThis.fetch = async (url, options) => { h.requests.push({ url, options }); return h.respond(url, options) }
  h.render = () => {
    cursor = refCursor = effectCursor = 0
    return EssEmailActivation({ initialMode: 'activate', onCancel() {}, onComplete: (...result) => h.completed.push(result) })
  }
  h.find = predicate => nodes(h.render()).find(predicate)
  h.input = id => h.find(node => node.props?.id === id)
  h.enter = (id, value) => h.input(id).props.onChange({ target: { value } })
  h.submit = async () => {
    h.find(node => node.type === 'form').props.onSubmit({ preventDefault() {} })
    await h.flush()
  }
  h.flush = async () => { for (let i = 0; i < 4; i++) await new Promise(done => setImmediate(done)) }
  h.email = () => h.input('ess-activation-email')
  h.code = () => h.input('ess-activation-code')
  h.error = () => text(h.find(node => node.props?.role === 'alert'))
  h.notice = () => text(h.find(node => node.props?.role === 'status'))
  h.advanceClock = () => {
    h.render()
    const originalNow = Date.now
    try { Date.now = () => clock += 61000; for (const callback of [...timers.values()]) callback() }
    finally { Date.now = originalNow }
  }
  h.unmount = () => { for (const effect of effects) effect?.cleanup?.(); alive = false }
  h.restore = () => { h.unmount(); Object.assign(globalThis, original) }
  return h
}
const sent = () => Response.json({ codeSent: true, challengeToken: 'synthetic-challenge', message: 'Verification code sent. Check your inbox and spam folder.', retryAfterSeconds: 60 })

for (const [label, status, message] of [
  ['unknown or ineligible email', 400, 'User not found or ESS access is not enabled for this email. Contact HR.'],
  ['unavailable SMTP', 503, 'Unable to send the verification code. Please try again later or contact HR.'],
  ['request limit', 429, 'Too many verification requests. Please try again later.'],
]) test(`${label} stays on Email and displays the server error`, async () => {
  const h = fixture()
  try {
    h.respond = () => Response.json({ error: message, retryAfterSeconds: status === 429 ? 60 : 0 }, { status })
    h.enter('ess-activation-email', '  employee@synthetic.invalid  '); await h.submit()
    assert.ok(h.email()); assert.equal(h.code(), undefined); assert.equal(h.error(), message); assert.equal(h.notice(), '')
    assert.equal(h.requests.length, 1)
    assert.deepEqual(JSON.parse(h.requests[0].options.body), { email: 'employee@synthetic.invalid' })
    assert.equal(h.requests[0].options.credentials, 'omit'); assert.equal(h.requests[0].options.cache, 'no-store')
    assert.equal(new Headers(h.requests[0].options.headers).has('Authorization'), false)
  } finally { h.restore() }
})

for (const response of [
  { challengeToken: 'legacy-success-without-delivery' },
  { codeSent: false, challengeToken: 'unsent-challenge' },
  { codeSent: true, challengeToken: '' },
]) test(`an unconfirmed send never opens Verify (${JSON.stringify(response)})`, async () => {
  const h = fixture()
  try {
    h.respond = () => Response.json(response)
    h.enter('ess-activation-email', 'employee@synthetic.invalid'); await h.submit()
    assert.ok(h.email()); assert.equal(h.code(), undefined); assert.ok(h.error()); assert.equal(h.notice(), '')
  } finally { h.restore() }
})

test('SMTP-accepted challenge opens Verify and the verified grant still completes password setup', async () => {
  const h = fixture()
  try {
    h.respond = url => url.endsWith('/request') ? sent() : url.endsWith('/verify')
      ? Response.json({ resetToken: 'synthetic-grant' }) : Response.json({ loginId: 'EMP001', message: 'Account activated.' })
    h.enter('ess-activation-email', 'employee@synthetic.invalid'); await h.submit()
    assert.equal(h.email(), undefined); assert.ok(h.code()); assert.match(h.notice(), /code sent/)
    h.enter('ess-activation-code', '123456'); await h.submit()
    assert.equal(h.code(), undefined); assert.ok(h.input('ess-activation-password'))
    h.enter('ess-activation-password', 'synthetic-password'); h.enter('ess-activation-confirm', 'synthetic-password'); await h.submit()
    assert.deepEqual(h.completed, [['EMP001', 'Account activated.']])
    assert.deepEqual(JSON.parse(h.requests[1].options.body), { challengeToken: 'synthetic-challenge', code: '123456' })
    assert.deepEqual(JSON.parse(h.requests[2].options.body), { resetToken: 'synthetic-grant', password: 'synthetic-password' })
  } finally { h.restore() }
})

test('failed resend clears the stale code and sent notice and returns to Email', async () => {
  const h = fixture()
  try {
    h.respond = sent
    h.enter('ess-activation-email', 'employee@synthetic.invalid'); await h.submit(); h.advanceClock()
    h.respond = () => Response.json({ error: 'Verification email delivery is unavailable.', errorCode: 'ESS_ACTIVATION_DELIVERY_FAILED' }, { status: 503 })
    h.find(node => node.type === 'button' && text(node) === 'Resend code').props.onClick(); await h.flush()
    assert.ok(h.email()); assert.equal(h.code(), undefined); assert.equal(h.notice(), ''); assert.match(h.error(), /unavailable/)
  } finally { h.restore() }
})

test('rate-limited resend retains the previously sent challenge and offers the proper cooldown', async () => {
  const h = fixture()
  try {
    h.respond = sent
    h.enter('ess-activation-email', 'employee@synthetic.invalid'); await h.submit(); h.advanceClock()
    h.respond = () => Response.json({ error: 'Try again in 30 seconds.', retryAfterSeconds: 30 }, { status: 429, headers: { 'Retry-After': '30' } })
    h.find(node => node.type === 'button' && text(node) === 'Resend code').props.onClick(); await h.flush()
    assert.ok(h.code()); assert.match(h.error(), /30 seconds/)
    assert.ok(h.find(node => node.type === 'button' && text(node) === 'Resend in 30s' && node.props.disabled))
    h.respond = (_url, options) => { assert.equal(JSON.parse(options.body).challengeToken, 'synthetic-challenge'); return Response.json({ resetToken: 'synthetic-grant' }) }
    h.enter('ess-activation-code', '123456'); await h.submit()
    assert.ok(h.input('ess-activation-password'))
  } finally { h.restore() }
})

test('network failure does not advance Email or automatically resend', async () => {
  const h = fixture()
  try {
    h.respond = () => { throw new TypeError('Failed to fetch') }
    h.enter('ess-activation-email', 'employee@synthetic.invalid'); await h.submit()
    assert.ok(h.email()); assert.equal(h.code(), undefined); assert.equal(h.requests.length, 1); assert.match(h.error(), /Failed to fetch/)
  } finally { h.restore() }
})

test('a late accepted response after leaving activation cannot advance the form', async () => {
  const h = fixture(), response = deferred()
  try {
    h.respond = () => response.promise
    h.enter('ess-activation-email', 'employee@synthetic.invalid'); await h.submit(); h.unmount()
    assert.equal(h.requests[0].options.signal.aborted, true)
    response.resolve(sent()); await h.flush()
    assert.ok(h.email()); assert.equal(h.code(), undefined)
  } finally { h.restore() }
})
