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
  const code = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText
  new Function('exports', 'require', code)(exports, name => name.endsWith('.css') ? {} : Object.hasOwn(overrides, name) ? overrides[name] : require(name))
  return exports
}
let editorProps
const Editor = props => { editorProps = props; return React.createElement('div', { 'data-testid': 'shared-rich-editor' }) }
const { default: Compose, CommunicationRecipientRow: RecipientRow, CommunicationAttachmentArea: AttachmentArea } = load('../src/components/CommunicationComposeSurface.tsx', { './CommunicationRichEditor': { __esModule: true, default: Editor } })

test('the shared composer retains To/Cc/Bcc, saved templates and subject controls for both callers', () => {
  const markup = renderToStaticMarkup(React.createElement(Compose, {
    senderName: 'Recruitment team', subject: 'Offer for {{candidateName}}', onSubjectChange() {},
    body: '<p>Candidate-specific offer.</p>', onBodyChange() {}, templateId: 17, templates: [{ id: 17, name: 'Configured offer message' }], onTemplateChange() {},
    recipients: ['to', 'cc', 'bcc'].map(field => React.createElement(RecipientRow, { key: field, field, label: field }, React.createElement('input', { 'aria-label': field }))),
    afterMessage: React.createElement('div', {}, 'Requested candidate documents'),
  }))
  for (const field of ['to', 'cc', 'bcc']) assert.ok(markup.includes(`communication-recipient-${field}`))
  assert.ok(markup.includes('Mail subject')); assert.ok(markup.includes('Configured offer message'))
  assert.ok(markup.includes('Requested candidate documents')); assert.equal(editorProps.body, undefined)
  assert.equal(editorProps.value, '<p>Candidate-specific offer.</p>')
})

test('locked released PDFs cannot be removed or replaced while ordinary attachments retain their callbacks', () => {
  const files = [{ id: 'release:71', name: 'Released offer.pdf', sizeBytes: 2048, locked: true }, { id: 'draft:91', name: 'Additional details.pdf', sizeBytes: 1024 }]
  const markup = renderToStaticMarkup(React.createElement(AttachmentArea, { files, onRemove() {}, onPreview() {} }))
  assert.ok(markup.includes('Released offer.pdf')); assert.ok(markup.includes('Included'))
  assert.equal(markup.includes('Remove Released offer.pdf'), false)
  assert.ok(markup.includes('Remove Additional details.pdf'))
  assert.ok(markup.includes('Preview Released offer.pdf'))
  assert.equal(markup.includes('type="file"'), false)
})

test('locked PDFs with an unknown size do not display a fabricated attachment size', () => {
  const markup = renderToStaticMarkup(React.createElement(AttachmentArea, { files: [{ id: 'release:71', name: 'Released offer.pdf', sizeBytes: 0, locked: true }] }))
  assert.ok(markup.includes('Size not available'))
  assert.equal(markup.includes('1 KB'), false)
})

test('failed incoming attachments retain their reason without offering an unavailable preview', () => {
  const markup = renderToStaticMarkup(React.createElement(AttachmentArea, { files: [{ id: 'incoming:71', name: 'Oversized proof.pdf', sizeBytes: 9_000_000, locked: true, status: 'Rejected', error: 'Maximum attachment size is 5 MB.', previewUnavailable: true }], onPreview() {} }))
  assert.ok(markup.includes('Oversized proof.pdf')); assert.ok(markup.includes('Rejected')); assert.ok(markup.includes('Maximum attachment size is 5 MB.'))
  assert.equal(markup.includes('Preview Oversized proof.pdf'), false)
})

test('a locked composer locks subject/template controls and passes read-only state to the existing rich editor', () => {
  const markup = renderToStaticMarkup(React.createElement(Compose, {
    senderName: 'Recruitment team', recipients: React.createElement('span', {}, 'Individual candidate delivery'),
    subject: 'Reviewed offer', onSubjectChange() {}, body: 'Reviewed body', onBodyChange() {},
    templates: [], onTemplateChange() {}, disabled: true,
  }))
  assert.equal(editorProps.disabled, true)
  assert.match(markup, /aria-label="Mail subject"[^>]*disabled/)
  assert.ok(markup.includes('ant-select-disabled'))
})

test('the existing rich editor prevents body changes and image uploads while a send snapshot is locked', () => {
  let sunProps, changed = 0, pasted = 0, uploaded = 0
  const Sun = props => { sunProps = props; return React.createElement('div') }
  const { default: RichEditor } = load('../src/components/CommunicationRichEditor.tsx', { 'suneditor-react': { __esModule: true, default: Sun } })
  renderToStaticMarkup(React.createElement(RichEditor, { value: 'reviewed', disabled: true, onChange() { changed++ }, onFilesPasted() { pasted++ } }))
  assert.equal(sunProps.disable, true); assert.equal(sunProps.readOnly, true)
  sunProps.onChange('changed'); sunProps.onPaste({ clipboardData: { files: [{ type: 'image/png' }] } })
  assert.equal(sunProps.onImageUploadBefore([{ type: 'image/png' }], {}, () => uploaded++), false)
  assert.equal(changed, 0); assert.equal(pasted, 0); assert.equal(uploaded, 0)
})

test('the shared conversation renders candidate copies and delegates HTML through the existing sanitizer boundary', () => {
  const sanitized = []
  const { default: Thread } = load('../src/components/CommunicationEmailConversation.tsx', {
    'dompurify': { __esModule: true, default: { sanitize(value) { sanitized.push(value); return '<p>Sanitized message</p>' } } },
    '../services/attachmentService': { openAttachmentWithTicket() { throw new Error('Read-only rendering must not fetch attachments') } },
  })
  const markup = renderToStaticMarkup(React.createElement(Thread, {
    senderName: 'HR team', detail: { employeeName: 'Candidate', destination: 'candidate@example.invalid', messages: [{
      id: 1, direction: 'Outbound', subject: 'Offer letter', body: '<p>Original message</p>', status: 'Sent', createdAtUtc: '2026-11-28T00:00:00Z', attachments: [],
      fromAddress: 'hr@example.invalid', toAddresses: ['candidate@example.invalid'], ccAddresses: ['manager@example.invalid'],
    }] },
  }))
  assert.deepEqual(sanitized, ['<p>Original message</p>'])
  assert.ok(markup.includes('Sanitized message')); assert.ok(markup.includes('manager@example.invalid')); assert.ok(markup.includes('<b>Cc</b>'))
  assert.ok(markup.includes('candidate@example.invalid')); assert.ok(markup.includes('hr@example.invalid'))
})

test('internal history shows outbound Bcc and the actual author of an inbound copy-recipient reply', () => {
  const { default: Thread } = load('../src/components/CommunicationEmailConversation.tsx', {
    'dompurify': { __esModule: true, default: { sanitize: value => value } },
    '../services/attachmentService': { openAttachmentWithTicket() { throw new Error('Rendering must not fetch attachments') } },
  })
  const base = { body: '<p>Message</p>', status: 'Sent', createdAtUtc: '2026-11-28T00:00:00Z', attachments: [] }
  const markup = renderToStaticMarkup(React.createElement(Thread, {
    senderName: 'Recruitment team', detail: { employeeName: 'Candidate Name', destination: 'candidate@example.invalid', messages: [
      { ...base, id: 1, direction: 'Outbound', bccAddresses: ['internal@example.invalid'] },
      { ...base, id: 2, direction: 'Inbound', fromAddress: 'manager@example.invalid', bccAddresses: ['must-not-display@example.invalid'] },
      { ...base, id: 3, direction: 'Inbound', fromAddress: 'CANDIDATE@example.invalid' },
    ] },
  }))
  assert.ok(markup.includes('<b>Bcc</b>'))
  assert.ok(markup.includes('internal@example.invalid'))
  assert.equal(markup.includes('must-not-display@example.invalid'), false)
  assert.ok(markup.includes('<h4>manager@example.invalid</h4>'))
  assert.ok(markup.includes('<h4>Candidate Name</h4>'))
  assert.ok(markup.includes('Email conversation'))
  assert.equal(markup.includes('Employee communication'), false)
})

test('plain-text incoming replies preserve literal HTML without creating remote image elements', () => {
  const { default: Thread } = load('../src/components/CommunicationEmailConversation.tsx', {
    'dompurify': { __esModule: true, default: { sanitize() { throw new Error('Plain text must be rendered as React text, not interpreted HTML') } } },
    '../services/attachmentService': {},
  })
  const body = '<img src="https://tracker.example.invalid/open">\nA literal HTML example.'
  const markup = renderToStaticMarkup(React.createElement(Thread, { senderName: 'HR', detail: { employeeName: 'Candidate', destination: 'candidate@example.invalid', messages: [{ id: 1, direction: 'Inbound', messageType: 'Text', body, status: 'Sent', createdAtUtc: '2026-11-28T00:00:00Z', attachments: [] }] } }))
  assert.ok(markup.includes('&lt;img src=&quot;https://tracker.example.invalid/open&quot;&gt;'))
  assert.equal(/<img\s+src=/.test(markup), false)
  assert.ok(markup.includes('white-space:pre-wrap'))
})
