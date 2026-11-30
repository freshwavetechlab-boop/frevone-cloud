import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const apiOrigin = 'https://synthetic.invalid'
const endpoint = `${apiOrigin}/api/ess/profile/documents`
const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]))
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
function load(file, imports = {}) {
  const exports = {}
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
    .replaceAll('import.meta.env', `({ VITE_API_URL: "${apiOrigin}" })`)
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
const configuration = (id, fieldLabel, overrides = {}) => ({
  id, fieldKey: `DOCUMENT_${id}`, fieldLabel, helpText: '', attributeName: 'Employee document',
  dataClassification: 'Confidential', isRequired: true, minimumFileCount: 1, allowMultiple: false,
  maximumFileCount: 1, allowedExtensionsJson: '["pdf","jpg"]', maximumFileSizeBytes: 1048576,
  ownerCanView: true, ownerCanUpload: true, ownerCanReplace: true, ownerCanDelete: true,
  requiresDocumentNumber: false, requiresIssueDate: false, requiresExpiryDate: false,
  versioningEnabled: true, ...overrides,
})
const attachment = (publicId, displayFieldConfigurationId, overrides = {}) => ({
  publicId, fieldConfigurationId: displayFieldConfigurationId, displayFieldConfigurationId,
  originalFileName: `${publicId}.pdf`, detectedMimeType: 'application/pdf', fileSizeBytes: 64,
  versionNumber: 1, documentNumber: '', issueDate: null, expiryDate: null,
  verificationStatus: 'Pending', rejectionReason: '', uploadedAtUtc: '2026-01-01T00:00:00Z',
  fromOfferDocuments: false, readOnly: false, ...overrides,
})

// Run real component handlers and the real essApi against synthetic fetch only. Timers
// and hook dependencies model commits so scope changes also exercise effect cleanup.
function fixture(initialProps = {}) {
  const globalNames = ['fetch', 'window', 'document', 'localStorage']
  const originals = new Map(globalNames.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]))
  const slots = [], timers = new Map()
  let cursor = 0, dirty = true, output, effects = [], timerId = 0, alive = true
  const h = {
    requests: [], toasts: [], busy: [], opened: [], downloads: [], confirmations: [],
    respond: () => { throw new Error('No synthetic response configured.') },
  }
  let props = { employeeId: 420, clientId: 42, canEdit: true, onBusyChange: value => h.busy.push(value), ...initialProps }
  const hooks = {
    useState(initial) {
      const index = cursor++
      if (!slots[index]) {
        const slot = slots[index] = { value: typeof initial === 'function' ? initial() : initial }
        slot.set = next => {
          if (!alive) return
          const value = typeof next === 'function' ? next(slot.value) : next
          if (!Object.is(slot.value, value)) { slot.value = value; dirty = true }
        }
      }
      return [slots[index].value, slots[index].set]
    },
    useRef(initial) { const index = cursor++; slots[index] ??= { value: { current: initial } }; return slots[index].value },
    useMemo(factory, dependencies) {
      const index = cursor++
      if (!slots[index] || !same(slots[index].dependencies, dependencies)) slots[index] = { value: factory(), dependencies: dependencies?.slice() }
      return slots[index].value
    },
    useCallback(callback, dependencies) { return hooks.useMemo(() => callback, dependencies) },
    useEffect(action, dependencies) {
      const index = cursor++
      if (slots[index] && same(slots[index].dependencies, dependencies)) return
      const previous = slots[index]
      slots[index] = { dependencies: dependencies?.slice() }
      effects.push(() => { previous?.cleanup?.(); slots[index].cleanup = action() })
    },
  }
  Object.defineProperties(globalThis, {
    fetch: { configurable: true, writable: true, value: async (url, options = {}) => {
      assert.equal(new URL(url).origin, apiOrigin, 'all requests remain inside the synthetic transport')
      h.requests.push({ url, options })
      return h.respond(url, options)
    } },
    localStorage: { configurable: true, value: { getItem: () => 'synthetic-token' } },
    window: { configurable: true, value: {
      setTimeout: callback => { timers.set(++timerId, callback); return timerId },
      clearTimeout: id => timers.delete(id),
      confirm: message => { h.confirmations.push(message); return true },
      open: (...args) => {
        const opened = { args, opener: {}, replaced: '', closed: false, location: { replace: url => { opened.replaced = url } }, close: () => { opened.closed = true } }
        h.opened.push(opened)
        return opened
      },
    } },
    document: { configurable: true, value: { createElement: tag => {
      assert.equal(tag, 'a')
      const anchor = { href: '', rel: '', clicked: false, click: () => { anchor.clicked = true } }
      h.downloads.push(anchor)
      return anchor
    } } },
  })
  const api = load('services/essApi.ts')
  const { ProfileDocuments } = load('components/ProfileDocuments.tsx', {
    react: hooks, 'react/jsx-runtime': jsx, '../services/essApi': api,
    '../utils/ui': { showToast: (...args) => h.toasts.push(args) }, './ProfileDocuments.css': {},
  })
  h.render = () => {
    for (let attempt = 0; dirty && attempt < 30; attempt++) {
      dirty = false; cursor = 0; effects = []; output = ProfileDocuments(props)
      effects.forEach(effect => effect())
    }
    assert.equal(dirty, false, 'component hook updates settle')
    return output
  }
  h.findAll = (predicate, tree = h.render()) => nodes(tree).filter(predicate)
  h.find = (predicate, tree) => h.findAll(predicate, tree)[0]
  h.text = () => text(h.render())
  h.tiles = () => h.findAll(node => node.type === 'article')
  h.tile = label => {
    const tile = h.tiles().find(node => h.find(child => child.type === 'header', node) &&
      h.findAll(child => child.type === 'b', h.find(child => child.type === 'header', node)).some(child => text(child) === `${label} *` || text(child) === label))
    assert.ok(tile, `Document tile: ${label}`)
    return tile
  }
  h.buttons = tree => h.findAll(node => node.type === 'button', tree)
  h.button = (label, tree) => { const button = h.buttons(tree).find(node => text(node) === label); assert.ok(button, `Button: ${label}`); return button }
  h.hasButton = (label, tree) => h.buttons(tree).some(node => text(node) === label)
  h.input = id => h.find(node => node.type === 'input' && node.props.id === `profile-document-file-${id}`)
  h.error = () => text(h.find(node => node.props?.role === 'alert'))
  h.status = label => text(h.find(node => node.type === 'small', h.tile(label)))
  h.update = next => { props = { ...props, ...next }; dirty = true; h.render() }
  h.flush = async () => {
    for (let step = 0; step < 5; step++) {
      h.render()
      const pending = [...timers.values()]; timers.clear(); pending.forEach(callback => callback())
      await new Promise(done => setImmediate(done))
      h.render()
    }
  }
  h.click = async (label, tree) => { h.button(label, tree).props.onClick(); await h.flush() }
  h.choose = (id, file) => {
    const currentTarget = { files: [file], value: 'synthetic-file-input' }
    h.input(id).props.onChange({ currentTarget }); h.render()
    assert.equal(currentTarget.value, '', 'file picker resets so selecting the same file again works')
  }
  h.metadata = (label, value, tree) => {
    const field = h.find(node => node.type === 'label' && text(node).startsWith(label), tree)
    assert.ok(field, `Metadata: ${label}`)
    h.find(node => node.type === 'input', field).props.onChange({ target: { value } }); h.render()
  }
  h.restore = () => {
    for (const slot of slots) slot?.cleanup?.()
    alive = false; timers.clear()
    for (const [name, original] of originals) {
      if (original) Object.defineProperty(globalThis, name, original)
      else delete globalThis[name]
    }
  }
  h.render()
  return h
}

for (const enrollment of ['direct', 'bulk']) test(`${enrollment} employees see every configured mandatory document tile`, async () => {
  const h = fixture()
  try {
    const configurations = ['Aadhaar', 'PAN', 'Bank proof', 'Photo'].map((label, index) => configuration(101 + index, label))
    h.respond = () => Response.json({ configurations: [...configurations, configuration(105, 'HR private', { ownerCanView: false, ownerCanUpload: false })], attachments: [] })
    await h.flush()
    assert.equal(h.tiles().length, 4)
    for (const row of configurations) {
      assert.equal(h.status(row.fieldLabel), '0 / 1 required')
      assert.equal(h.input(row.id).props.accept, '.pdf,.jpg')
      assert.equal(h.tile(row.fieldLabel).props.className, 'missing')
    }
    assert.equal(h.text().includes('HR private'), false)
    assert.equal(h.requests.length, 1)
    assert.equal(h.requests[0].url, endpoint)
    assert.equal(h.requests[0].options.cache, 'no-store')
    assert.equal(new Headers(h.requests[0].options.headers).get('Authorization'), 'Bearer synthetic-token')
  } finally { h.restore() }
})

test('offer files use canonical tiles, stay read only, and preview/download through their own public ID', async () => {
  const h = fixture()
  try {
    const offer = attachment('offer-pan', 102, { fieldConfigurationId: 9002, fromOfferDocuments: true, readOnly: true })
    h.respond = (url, options) => url === endpoint
      ? Response.json({ configurations: [configuration(101, 'Aadhaar'), configuration(102, 'PAN')], attachments: [offer, offer] })
      : Response.json({ url: '/synthetic-ticket', purpose: JSON.parse(options.body).purpose })
    await h.flush()
    const pan = h.tile('PAN')
    assert.equal(h.status('PAN'), '1 uploaded')
    assert.equal(h.findAll(node => node.props?.className === 'profile-document-file', pan).length, 1)
    assert.ok(text(pan).includes('Uploaded with your offer'))
    assert.equal(text(h.tile('Aadhaar')).includes(offer.originalFileName), false)
    assert.equal(h.hasButton('Delete', pan), false)
    assert.equal(h.input(102), undefined, 'read-only single-slot offer file cannot be uploaded again')
    assert.ok(h.input(101), 'other pending canonical fields remain available')
    await h.click('Preview', pan)
    await h.click('Download', h.tile('PAN'))
    assert.deepEqual(h.requests.slice(1).map(request => [request.url, request.options.method, JSON.parse(request.options.body)]), [
      [`${apiOrigin}/api/attachments/offer-pan/access-ticket`, 'POST', { purpose: 'Preview' }],
      [`${apiOrigin}/api/attachments/offer-pan/access-ticket`, 'POST', { purpose: 'Download' }],
    ])
    assert.equal(h.opened[0].opener, null)
    assert.equal(h.opened[0].replaced, `${apiOrigin}/synthetic-ticket`)
    assert.equal(h.downloads[0].href, `${apiOrigin}/synthetic-ticket`)
    assert.equal(h.downloads[0].clicked, true)
  } finally { h.restore() }
})

test('existing employee files retain permitted replacement and deletion behavior', async () => {
  const h = fixture()
  try {
    let files = [attachment('employee-bank', 103)]
    h.respond = (url, options) => {
      if (url === endpoint) return Response.json({ configurations: [configuration(103, 'Bank proof')], attachments: files })
      assert.equal(url, `${apiOrigin}/api/attachments/employee-bank`)
      assert.equal(options.method, 'DELETE')
      files = []
      return new Response(null, { status: 204 })
    }
    await h.flush()
    assert.ok(text(h.tile('Bank proof')).includes('employee-bank.pdf'))
    assert.ok(h.input(103))
    assert.ok(text(h.tile('Bank proof')).includes('Choose replacement'))
    assert.ok(h.hasButton('Preview', h.tile('Bank proof')))
    assert.ok(h.hasButton('Download', h.tile('Bank proof')))
    await h.click('Delete', h.tile('Bank proof'))
    assert.deepEqual(h.confirmations, ['Delete employee-bank.pdf?'])
    assert.equal(h.text().includes('employee-bank.pdf'), false)
    assert.equal(h.status('Bank proof'), '0 / 1 required')
    assert.deepEqual(h.toasts, [['Document deleted.', 'success']])
  } finally { h.restore() }
})

test('upload submits the canonical configuration and self employee ID using synthetic FormData', async () => {
  const h = fixture(), pending = deferred()
  try {
    let files = []
    h.respond = (url, options) => {
      if (url === endpoint) return Response.json({ configurations: [configuration(104, 'Certificate', {
        requiresDocumentNumber: true, requiresIssueDate: true, requiresExpiryDate: true,
      })], attachments: files })
      assert.equal(url, `${apiOrigin}/api/attachments`)
      assert.equal(options.method, 'POST')
      return pending.promise
    }
    await h.flush()
    const file = new File(['synthetic contents'], 'certificate.pdf', { type: 'application/pdf' })
    h.choose(104, file)
    h.metadata('Document number', '  CERT-SYNTHETIC  ', h.tile('Certificate'))
    h.metadata('Issue date', '2026-01-01', h.tile('Certificate'))
    h.metadata('Expiry date', '2099-01-01', h.tile('Certificate'))
    h.button('Upload document', h.tile('Certificate')).props.onClick(); h.render()
    assert.equal(h.button('Uploading...', h.tile('Certificate')).props.disabled, true)
    assert.equal(h.busy.at(-1), true)
    const request = h.requests[1], body = request.options.body
    assert.ok(body instanceof FormData)
    assert.deepEqual(Object.fromEntries([...body.entries()].filter(([key]) => key !== 'file')), {
      fieldConfigurationId: '104', entityType: 'EMPLOYEE', entityId: '420',
      documentNumber: 'CERT-SYNTHETIC', issueDate: '2026-01-01', expiryDate: '2099-01-01',
    })
    assert.equal(body.get('file').name, 'certificate.pdf')
    assert.equal(await body.get('file').text(), 'synthetic contents')
    assert.equal(new Headers(request.options.headers).has('Content-Type'), false)
    files = [attachment('uploaded-certificate', 104, { originalFileName: 'certificate.pdf' })]
    pending.resolve(Response.json(files[0])); await h.flush()
    assert.equal(h.busy.at(-1), false)
    assert.equal(h.status('Certificate'), '1 uploaded')
    assert.ok(h.text().includes('No file selected'))
    assert.deepEqual(h.toasts, [['Certificate uploaded.', 'success']])
    assert.equal(h.requests.filter(request => request.url === endpoint).length, 2)
  } finally { h.restore() }
})

test('locked profiles display their documents and pending requirements without upload or delete controls', async () => {
  const h = fixture({ canEdit: false })
  try {
    h.respond = () => Response.json({ configurations: [configuration(101, 'Aadhaar'), configuration(102, 'PAN')], attachments: [attachment('own-aadhaar', 101)] })
    await h.flush()
    assert.equal(h.tiles().length, 2)
    assert.ok(h.hasButton('Preview', h.tile('Aadhaar')))
    assert.ok(h.hasButton('Download', h.tile('Aadhaar')))
    assert.equal(h.hasButton('Delete'), false)
    assert.equal(h.findAll(node => node.type === 'input' && node.props.type === 'file').length, 0)
    assert.equal(h.hasButton('Upload document'), false)
    assert.equal(h.status('PAN'), '0 / 1 required')
    assert.ok(h.text().includes('request profile edit access'))
    assert.equal(h.requests.length, 1)
  } finally { h.restore() }
})

test('minimum file requirements count only non-rejected, unexpired files', async () => {
  const h = fixture()
  try {
    const today = new Date().toISOString().slice(0, 10)
    h.respond = () => Response.json({ configurations: [
      configuration(201, 'Certificates', { allowMultiple: true, minimumFileCount: 3, maximumFileCount: 6 }),
      configuration(202, 'References', { allowMultiple: true, minimumFileCount: 2, maximumFileCount: 6 }),
    ], attachments: [
      attachment('accepted', 201, { verificationStatus: 'Accepted' }),
      attachment('pending-current', 201, { expiryDate: today }),
      attachment('rejected', 201, { verificationStatus: 'rEjEcTeD' }),
      attachment('expired', 201, { expiryDate: '2000-01-01', verificationStatus: 'Accepted' }),
      attachment('reference-one', 202), attachment('reference-two', 202, { expiryDate: '2099-01-01' }),
    ] })
    await h.flush()
    assert.equal(h.status('Certificates'), '2 / 3 required')
    assert.equal(h.tile('Certificates').props.className, 'missing')
    assert.equal(h.status('References'), '2 uploaded')
    assert.equal(h.tile('References').props.className, '')
    assert.ok(text(h.tile('Certificates')).includes('rejected.pdf'), 'rejected files remain visible for review')
    assert.ok(text(h.tile('Certificates')).includes('expired.pdf'), 'expired files remain visible for review')
  } finally { h.restore() }
})

test('configuration failures show an actionable error and Retry loads all fields', async () => {
  const h = fixture()
  try {
    h.respond = () => Response.json({ error: 'Employee documents are temporarily unavailable.' }, { status: 503 })
    await h.flush()
    assert.ok(h.error().includes('Employee documents are temporarily unavailable.'))
    assert.equal(h.tiles().length, 0, 'failed configuration load cannot invent an Aadhaar-only fallback')
    assert.equal(h.button('Retry').props.disabled, false)
    h.respond = () => Response.json({ configurations: [configuration(101, 'Aadhaar'), configuration(102, 'PAN')], attachments: [] })
    await h.click('Retry')
    assert.equal(h.error(), '')
    assert.equal(h.tiles().length, 2)
    assert.equal(h.requests.length, 2)
    assert.ok(h.requests.every(request => request.url === endpoint), 'no legacy configuration/attachment fallback requests')
  } finally { h.restore() }
})

test('an old API returning 404 fails visibly with Retry instead of hiding configured documents', async () => {
  const h = fixture()
  try {
    h.respond = () => new Response('<html>Not Found</html>', { status: 404, headers: { 'Content-Type': 'text/html' } })
    await h.flush()
    assert.ok(h.error().includes('Your employee document list is unavailable. Please contact HR or retry.'))
    assert.ok(h.button('Retry'))
    assert.equal(h.tiles().length, 0)
    assert.equal(h.text().includes('No document fields are configured'), false)
    assert.equal(h.requests.length, 1)
    assert.equal(h.requests[0].url, endpoint)
  } finally { h.restore() }
})

test('legacy attachment payloads missing canonical display IDs show an error', async () => {
  const h = fixture()
  try {
    const legacy = attachment('legacy-offer', 101)
    delete legacy.displayFieldConfigurationId
    h.respond = () => Response.json({ configurations: [configuration(101, 'Aadhaar')], attachments: [legacy] })
    await h.flush()
    assert.ok(h.error().includes('Unable to load'))
    assert.equal(h.tiles().length, 0)
    assert.ok(h.button('Retry'))
  } finally { h.restore() }
})

for (const [changed, nextProps] of [
  ['employee', { employeeId: 990 }], ['client', { clientId: 99 }],
]) test(`a late document response from the old ${changed} scope cannot replace the current tiles`, async () => {
  const h = fixture(), old = deferred()
  try {
    let requests = 0
    h.respond = () => ++requests === 1 ? old.promise : Response.json({ configurations: [configuration(222, 'Current scope proof')], attachments: [] })
    await h.flush()
    assert.equal(h.requests.length, 1)
    h.update(nextProps)
    assert.equal(h.tiles().length, 0)
    await h.flush()
    assert.equal(h.tiles().length, 1)
    assert.ok(h.tile('Current scope proof'))
    old.resolve(Response.json({ configurations: [configuration(111, 'Old scope proof')], attachments: [attachment('old-private-file', 111)] }))
    await h.flush()
    assert.equal(h.tiles().length, 1)
    assert.ok(h.tile('Current scope proof'))
    assert.equal(h.text().includes('Old scope proof'), false)
    assert.equal(h.text().includes('old-private-file'), false)
    assert.equal(h.error(), '')
    assert.equal(h.requests.length, 2)
  } finally { h.restore() }
})
