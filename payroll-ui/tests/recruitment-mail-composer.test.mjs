import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const load = (file, overrides = {}) => {
  const exports = {}
  const source = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText
  new Function('exports', 'require', source)(exports, name => name.endsWith('.css') ? {} : Object.hasOwn(overrides, name) ? overrides[name] : require(name))
  return exports
}
const utility = load('../src/utils/recruitmentMailComposer.ts')
const { candidateMailTemplate, mailAddressTokens, offerMailComposeError } = utility
const compose = overrides => ({ cc: [], bcc: [], subject: 'Your offer letter', body: '<p>Dear {{candidateName}},</p>', draftId: null, ...overrides })
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes }); return { promise, resolve } }
const success = data => ({ ok: true, data })
const defaults = { subject: 'Offer for {{candidateName}}', body: '<p>Your offer is attached.</p>', templates: [] }

// Exercise the actual hook with deferred service boundaries, without mounting
// portals or accessing any API, attachment server, or email delivery service.
function mountComposer({ mail = {}, attachments = {}, clientId = 55, scopeKey = 'roster:1,2' } = {}) {
  const slots = []
  let cursor = 0, dirty = false, effects = [], result
  let context = { clientId, scopeKey }
  const changed = (a, b) => !a || !b || a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]))
  const hooks = {
    useState(initial) {
      const i = cursor++
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
      return [slots[i], next => {
        const value = typeof next === 'function' ? next(slots[i]) : next
        if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true }
      }]
    },
    useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial } },
    useMemo(build, dependencies) {
      const i = cursor++
      if (!slots[i] || changed(slots[i].dependencies, dependencies)) slots[i] = { dependencies, value: build() }
      return slots[i].value
    },
    useCallback(fn, dependencies) { return hooks.useMemo(() => fn, dependencies) },
    useEffect(fn, dependencies) {
      const i = cursor++
      if (!slots[i] || changed(slots[i].dependencies, dependencies)) {
        const previous = slots[i]
        slots[i] = { dependencies, cleanup: previous?.cleanup }
        effects.push(() => { previous?.cleanup?.(); slots[i].cleanup = fn() })
      }
    },
  }
  const services = {
    getOfferMailCompose: async () => success(defaults),
    createOfferMailDraft: async () => success({ id: 41, attachmentFieldConfigurationId: 73 }),
    ...mail,
  }
  const attachmentServices = {
    getEffectiveAttachmentConfigurations: async () => [{ id: 73, isActive: true }],
    uploadEntityAttachment: async () => { throw new Error('Unexpected upload') },
    deleteEntityAttachment: async () => success({}),
    openAttachmentWithTicket: async () => success({}),
    ...attachments,
  }
  const { useRecruitmentMailComposer } = load('../src/hooks/useRecruitmentMailComposer.ts', {
    react: hooks, '../services/recruitmentOfferMailService': services,
    '../services/attachmentService': attachmentServices, '../utils/recruitmentMailComposer': utility,
  })
  const render = (next, runEffects = true) => {
    context = { ...context, ...next }
    let count = 0
    do {
      dirty = false; cursor = 0
      result = useRecruitmentMailComposer(context.clientId, context.scopeKey)
      if (runEffects) effects.splice(0).forEach(effect => effect())
      if (++count > 30) throw new Error('Mail composer hook did not settle')
    } while (runEffects && dirty)
    return result
  }
  render()
  return {
    render,
    current: () => result,
    async flush() { for (let i = 0; i < 8; i++) { await Promise.resolve(); render() } return result },
    close() { slots.forEach(slot => slot?.cleanup?.()) },
  }
}

test('Cc and Bcc tokenize pasted address lists, normalize case, and keep first-seen ordering', () => {
  assert.deepEqual(mailAddressTokens([' Manager@Example.invalid;hr@example.invalid ', 'manager@example.invalid\nfinance@example.invalid, hr@example.invalid']), ['manager@example.invalid', 'hr@example.invalid', 'finance@example.invalid'])
  assert.deepEqual(mailAddressTokens(['', ' \t\n,;;']), [])
})

test('combined Cc/Bcc cap and invalid addresses fail before offer submission', () => {
  const cc = Array.from({ length: 50 }, (_, i) => `cc${i}@example.invalid`)
  const bcc = Array.from({ length: 50 }, (_, i) => `bcc${i}@example.invalid`)
  assert.equal(offerMailComposeError(compose({ cc, bcc })), '')
  assert.match(offerMailComposeError(compose({ cc, bcc: [...bcc, 'extra@example.invalid'] })), /100/)
  for (const value of ['without-at', 'Name <copy@example.invalid>', 'bad@example.invalid\r\nBcc: victim@example.invalid', `${'a'.repeat(240)}@example.invalid`]) {
    assert.match(offerMailComposeError(compose({ cc: [value] })), /valid email/)
  }
})

test('empty messages, multiline subjects and oversized subjects have actionable validation', () => {
  assert.match(offerMailComposeError(compose({ subject: '  ' })), /subject/)
  assert.match(offerMailComposeError(compose({ subject: 'Offer\r\nCc: other@example.invalid' })), /one line/)
  assert.match(offerMailComposeError(compose({ subject: 'x'.repeat(501) })), /500/)
  for (const body of ['', '  ', '<p><br></p>', '<div>&nbsp;</div>']) assert.match(offerMailComposeError(compose({ body })), /message/)
  assert.equal(offerMailComposeError(compose({ subject: 'x'.repeat(500) })), '')
})

test('body size validation matches the backend 1,000,000 UTF-8 byte limit', () => {
  assert.equal(offerMailComposeError(compose({ body: 'x'.repeat(1_000_000) })), '')
  assert.match(offerMailComposeError(compose({ body: 'x'.repeat(1_000_001) })), /1 MB/)
  assert.equal(offerMailComposeError(compose({ body: 'é'.repeat(500_000) })), '')
  assert.match(offerMailComposeError(compose({ body: 'é'.repeat(500_001) })), /1 MB/)
})

test('employee templates become candidate tokens while preserving per-candidate rendering', () => {
  assert.equal(candidateMailTemplate('{{ EmployeeName }} / {{employeeFirstName}} / {{EmployeeCode}} / {{WorkEmail}} / {{employeeWorkEmail}} / {{Designation}} / {{offerNumber}} / {{unknownToken}}'), '{{candidateName}} / {{candidateFirstName}} / {{candidateCode}} / {{recipientEmail}} / {{recipientEmail}} / {{positionTitle}} / {{offerNumber}} / {{unknownToken}}')
})

test('composer ignores a former client response after a client/selection change', async () => {
  const first = deferred(), second = deferred()
  const calls = []
  const view = mountComposer({ mail: { getOfferMailCompose: client => { calls.push(client); return calls.length === 1 ? first.promise : second.promise } } })
  try {
    assert.equal(view.current().capture(), null)
    view.render({ clientId: 62, scopeKey: 'roster:3' })
    second.resolve(success({ ...defaults, subject: 'Client 62 offer' }))
    await view.flush()
    first.resolve(success({ ...defaults, subject: 'Stale client 55 offer' }))
    await view.flush()
    assert.deepEqual(calls, [55, 62])
    assert.equal(view.current().subject, 'Client 62 offer')
    assert.equal(view.current().capture().subject, 'Client 62 offer')
  } finally { view.close() }
})

test('captured composition remains immutable for an uncertain send retry and forbids later attachment changes', async () => {
  let createdDrafts = 0
  const view = mountComposer({ mail: { createOfferMailDraft: async () => { createdDrafts++; return success({ id: 41, attachmentFieldConfigurationId: 73 }) } } })
  try {
    await view.flush()
    view.current().setCc(['MANAGER@example.invalid; manager@example.invalid'])
    view.current().setBcc(['private@example.invalid'])
    view.render()
    const captured = view.current().capture()
    assert.deepEqual(captured.cc, ['manager@example.invalid'])
    assert.deepEqual(captured.bcc, ['private@example.invalid'])
    view.current().setSubject('Changed after submit')
    view.current().setCc(['other@example.invalid'])
    await view.current().uploadFile({ name: 'too-late.pdf' })
    view.render()
    assert.equal(view.current().locked, true)
    assert.equal(view.current().capture(), captured)
    assert.equal(view.current().subject, captured.subject)
    assert.deepEqual(view.current().cc, captured.cc)
    assert.equal(createdDrafts, 0)
  } finally { view.close() }
})

test('a scope-changing render cannot capture the previous locked composition before reset effects', async () => {
  const view = mountComposer()
  try {
    await view.flush()
    assert.ok(view.current().capture())
    const next = view.render({ clientId: 62, scopeKey: 'roster:3' }, false)
    assert.equal(next.capture(), null)
    await view.flush()
    assert.equal(view.current().locked, false)
  } finally { view.close() }
})

test('callbacks held by a former client cannot change or upload into the current composition', async () => {
  let drafts = 0
  const view = mountComposer({ mail: { createOfferMailDraft: async () => { drafts++; return success({ id: 41, attachmentFieldConfigurationId: 73 }) } } })
  try {
    await view.flush()
    const former = view.current()
    view.render({ clientId: 62, scopeKey: 'roster:9' })
    await view.flush()
    former.setSubject('Old client subject')
    former.setCc(['old-client-manager@example.invalid'])
    await former.uploadFile({ name: 'old-client.pdf' })
    assert.equal(former.capture(), null)
    view.render()
    assert.equal(drafts, 0)
    assert.equal(view.current().subject, defaults.subject)
    assert.deepEqual(view.current().cc, [])
  } finally { view.close() }
})

test('saved Communication templates apply candidate aliases without expanding private candidate data in the browser', async () => {
  const view = mountComposer({ mail: { getOfferMailCompose: async () => success({ ...defaults, templates: [{ id: 17, name: 'Offer', subject: 'Offer: {{EmployeeName}}', body: '<p>{{employeeCode}} / {{Designation}} / {{offerNumber}}</p>' }] }) } })
  try {
    await view.flush()
    view.current().applyTemplate(17)
    view.render()
    assert.equal(view.current().templateId, 17)
    assert.equal(view.current().subject, 'Offer: {{candidateName}}')
    assert.equal(view.current().body, '<p>{{candidateCode}} / {{positionTitle}} / {{offerNumber}}</p>')
    assert.equal(view.current().capture().subject, 'Offer: {{candidateName}}')
  } finally { view.close() }
})

test('secure uploads serialize through one client draft and block capture until all files finish', async () => {
  const first = deferred(), second = deferred(), calls = []
  let draftCalls = 0
  const view = mountComposer({
    mail: { createOfferMailDraft: async client => { draftCalls++; assert.equal(client, 55); return success({ id: 41, attachmentFieldConfigurationId: 73 }) } },
    attachments: { uploadEntityAttachment: (...args) => { calls.push(args); return calls.length === 1 ? first.promise : second.promise } },
  })
  try {
    await view.flush()
    const uploadOne = view.current().uploadFile({ name: 'details.pdf' })
    const uploadTwo = view.current().uploadFile({ name: 'context.png' })
    assert.equal(view.current().capture(), null)
    await view.flush()
    assert.equal(view.current().uploading, true)
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0].slice(0, 3), [73, 'EMPLOYEE_COMMUNICATION_DRAFT', 41])
    first.resolve(success({ publicId: 'file:1', originalFileName: 'details.pdf', fileSizeBytes: 123 }))
    await uploadOne; await view.flush()
    assert.equal(calls.length, 2)
    assert.equal(view.current().capture(), null)
    second.resolve(success({ publicId: 'file:2', originalFileName: 'context.png', fileSizeBytes: 456 }))
    await uploadTwo; await view.flush()
    assert.equal(draftCalls, 1)
    assert.equal(view.current().uploading, false)
    assert.deepEqual(view.current().files.map(file => file.publicId), ['file:1', 'file:2'])
    assert.equal(view.current().capture().draftId, 41)
  } finally { view.close() }
})

test('an upload started in an old scope never enters the next client composition', async () => {
  const upload = deferred()
  const view = mountComposer({ attachments: { uploadEntityAttachment: () => upload.promise } })
  try {
    await view.flush()
    const pending = view.current().uploadFile({ name: 'old-client.pdf' })
    await view.flush()
    view.render({ clientId: 62, scopeKey: 'roster:9' })
    upload.resolve(success({ publicId: 'old-file', originalFileName: 'old-client.pdf', fileSizeBytes: 123 }))
    await pending; await view.flush()
    assert.deepEqual(view.current().files, [])
    assert.equal(view.current().compose.draftId, null)
    assert.equal(view.current().uploading, false)
  } finally { view.close() }
})

test('attachment deletion blocks send snapshot until confirmed and removes only the requested file', async () => {
  const deletion = deferred()
  const view = mountComposer({ attachments: {
    uploadEntityAttachment: async (_field, _type, _id, file) => success({ publicId: file.name, originalFileName: file.name, fileSizeBytes: 123 }),
    deleteEntityAttachment: id => { assert.equal(id, 'one.pdf'); return deletion.promise },
  } })
  try {
    await view.flush()
    await view.current().uploadFile({ name: 'one.pdf' }); await view.flush()
    await view.current().uploadFile({ name: 'two.pdf' }); await view.flush()
    const pending = view.current().removeFile('one.pdf')
    assert.equal(view.current().capture(), null)
    deletion.resolve(success({})); await pending; await view.flush()
    assert.deepEqual(view.current().files.map(file => file.publicId), ['two.pdf'])
    assert.ok(view.current().capture())
  } finally { view.close() }
})

test('TA fields reuse the Communication surface with private To, freeform copies and locked released PDF', async () => {
  let surfaceProps, attachmentProps, editorProps
  const editor = props => { editorProps = props; return React.createElement('div', { 'data-testid': 'shared-rich-editor' }) }
  const shared = load('../src/components/CommunicationComposeSurface.tsx', { './CommunicationRichEditor': { __esModule: true, default: editor } })
  const recipientProps = [], RecipientInput = load('../src/components/MailRecipientInput.tsx', { '../utils/mailWorkspace': load('../src/utils/mailWorkspace.ts') }).default
  const { default: Fields } = load('../src/components/RecruitmentMailComposerFields.tsx', {
    './AuthGate': { useAuthSession: () => ({ user: { displayName: 'Recruiter' } }) },
    './MailRecipientInput': { __esModule: true, default: props => { recipientProps.push(props); return React.createElement(RecipientInput, props) } },
    './CommunicationComposeSurface': { __esModule: true, ...shared,
      default: props => { surfaceProps = props; return React.createElement(shared.default, props) },
      CommunicationAttachmentArea: props => { attachmentProps = props; return React.createElement(shared.CommunicationAttachmentArea, props) },
    },
  })
  const previews = [], removals = []
  const composer = {
    ...defaults, cc: ['manager@example.invalid'], bcc: ['private@example.invalid'], files: [{ publicId: 'draft:8', originalFileName: 'Extra.pdf', fileSizeBytes: 12 }],
    scope: 'client:55:roster:1,2', searchRecipients: async () => success({ items: [] }), ready: true, loading: false, uploading: false, locked: false, error: '', validationError: '',
    setSubject() {}, setBody() {}, applyTemplate() {}, setCc() {}, setBcc() {}, uploadFile() {}, refresh() {},
    previewFile: id => { previews.push(`draft:${id}`) }, removeFile: id => { removals.push(id) },
  }
  const props = { composer, recipients: [{ id: '1', name: 'Candidate one', email: 'one@example.invalid' }, { id: '2', name: 'Candidate two', email: 'two@example.invalid' }],
    lockedFiles: [{ id: 'release:71', name: 'Released offer.pdf', sizeBytes: 200, locked: true }], onPreviewLocked: file => { previews.push(file.id) },
  }
  const markup = renderToStaticMarkup(React.createElement(Fields, props))
  assert.ok(markup.includes('communication-compose-surface'))
  assert.ok(markup.includes('2 candidates · individual emails'))
  assert.ok(markup.includes('Cc email addresses')); assert.ok(markup.includes('Bcc email addresses'))
  assert.ok(markup.includes('manager@example.invalid')); assert.ok(markup.includes('private@example.invalid'))
  assert.equal(markup.includes('Remove Released offer.pdf'), false)
  assert.ok(markup.includes('Remove Extra.pdf'))
  assert.equal(editorProps.value, defaults.body)
  await attachmentProps.onPreview(attachmentProps.files[0]); await attachmentProps.onPreview(attachmentProps.files[1]); await attachmentProps.onRemove(attachmentProps.files[1])
  assert.deepEqual(previews, ['release:71', 'draft:draft:8'])
  assert.deepEqual(removals, ['draft:8'])
  assert.equal(surfaceProps.onTemplateChange, composer.applyTemplate)
  assert.equal(recipientProps.length, 2); assert.ok(recipientProps.every(input => input.loadSuggestions === composer.searchRecipients && input.scopeKey === composer.scope))
  assert.ok(recipientProps.every(input => input.excluded.includes('one@example.invalid') && input.excluded.includes('two@example.invalid')))
  for (const locking of [{ locked: true }, { uploading: true }, { loading: true }]) {
    renderToStaticMarkup(React.createElement(Fields, { ...props, composer: { ...composer, ...locking } }))
    assert.equal(surfaceProps.disabled, true)
    assert.equal(attachmentProps.disabled, true)
    assert.equal(editorProps.disabled, true)
  }
})
