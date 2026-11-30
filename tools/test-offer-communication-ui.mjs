// LOCAL UI fixture only. No browser automation, database, SMTP, or upstream API.
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../payroll-ui')
const output = path.resolve(here, '../outputs/offer-communication-20261128')
const require = createRequire(path.join(root, 'package.json'))
const { createServer } = await import(pathToFileURL(require.resolve('vite')).href)
const entry = path.join(root, '.codex-offer-communication-local.tsx')
const workspaceEntry = path.join(root, '.codex-mail-workspace-local.tsx')
const port = Number(process.env.HRMS_OFFER_COMMUNICATION_FIXTURE_PORT || 5193)
if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) throw new Error('Choose a loopback fixture port from 1024 to 65535.')
const origin = `http://127.0.0.1:${port}`
const user = { id: 900, displayName: 'LOCAL QA recruiter', email: 'recruiter@example.invalid', isActive: true, roles: ['super_admin'], permissions: ['recruitment.offer.issue', 'recruitment.offer.view'], clientId: null, clientAccessMode: 'All' }
const candidates = [
  { rosterId: 101, candidateCode: 'LOCAL-CAN-001', candidateName: 'Asha Synthetic Candidate', email: 'asha@example.invalid', releaseId: 501 },
  { rosterId: 102, candidateCode: 'LOCAL-CAN-002', candidateName: 'Ravi Synthetic Candidate', email: 'ravi@example.invalid', releaseId: 502 },
].map(item => ({ ...item, workLocationId: 17, queueId: null, conversationId: 700 + item.rosterId, status: 'Ready', message: 'LOCAL: this released offer is eligible for an individual mock email.', sentCopyStatus: 'Not sent', deliveryStatus: 'Not queued' }))
const names = ['Educational certificates', 'Experience / relieving letter', 'Last three months pay slips', 'Address proof', 'Passport-size photographs', 'PAN card', 'Aadhaar card', 'Family date-of-birth proof', 'Bank pass book', 'Police verification certificate', 'Offer letter']
const fields = names.map((label, i) => ({ fieldConfigurationId: 81 + i, label, isRequired: true }))
let sequence = 900, revision = 0
const calls = [], submissions = [], jobs = new Map(), attachments = new Map(), drafts = new Map(), replies = new Map(), uncertain = new Set(), conversations = new Map()
const now = () => new Date().toISOString()
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))
const pdf = (() => {
  const content = 'BT /F1 14 Tf 36 110 Td (LOCAL QA - Synthetic released offer. No real employee data.) Tj 0 -30 Td (This file is produced only by the local fixture.) Tj ET'
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 620 180] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`]
  let text = '%PDF-1.4\n'; const offsets = [0]
  objects.forEach((object, i) => { offsets.push(Buffer.byteLength(text)); text += `${i + 1} 0 obj\n${object}\nendobj\n` })
  const xref = Buffer.byteLength(text)
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(text)
})()
function message(candidate, body, subject, compose = {}, release = false) {
  return { id: ++sequence, conversationId: candidate.conversationId, direction: 'Outbound', messageType: 'Html', subject, body, status: 'Queued', createdAtUtc: now(), sentAtUtc: null,
    fromAddress: 'recruiter@example.invalid', toAddresses: [candidate.email], ccAddresses: compose.cc || [], bccAddresses: compose.bcc || [], errorMessage: '',
    attachments: [...attachments.values()].filter(file => file.entityId === compose.draftId).map(file => ({ id: file.id, publicId: file.publicId, fileName: file.originalFileName, fileSizeBytes: file.fileSizeBytes })),
    releasedOffer: release ? { releaseId: candidate.releaseId, rosterId: candidate.rosterId, fileName: `${candidate.candidateCode}-released-offer.pdf`, fileSizeBytes: pdf.length } : null }
}
function reset() {
  calls.length = 0; submissions.length = 0; jobs.clear(); attachments.clear(); drafts.clear(); replies.clear(); uncertain.clear(); conversations.clear(); revision++
  for (const candidate of candidates) conversations.set(candidate.rosterId, { id: candidate.conversationId, clientId: 55, employeeId: null, candidateId: candidate.rosterId + 1000, rosterId: candidate.rosterId, offerId: null, employeeName: candidate.candidateName, employeeCode: candidate.candidateCode, destination: candidate.email, channel: 'Email', status: 'Open', unreadCount: 0, messages: [] })
  const candidate = candidates[0]
  conversations.get(candidate.rosterId).messages.push({ ...message(candidate, '<p>Dear Asha,</p><p>This is your <strong>synthetic released offer</strong>. We look forward to welcoming you.</p><p>Regards,<br>LOCAL QA recruitment team</p>', 'Synthetic released offer · LOCAL-CAN-001', { cc: ['manager@example.invalid'] }, true), status: 'Sent', sentAtUtc: '2026-11-28T09:00:00Z' })
}
reset()
const bytes = async req => { const chunks = []; for await (const chunk of req) chunks.push(chunk); return Buffer.concat(chunks) }
const json = async req => JSON.parse((await bytes(req)).toString('utf8') || '{}')
const render = (text, candidate) => String(text || '').replace(/{{\s*(\w+)\s*}}/g, (token, key) => ({ candidateName: candidate.candidateName, candidateFirstName: candidate.candidateName.split(' ')[0], candidateCode: candidate.candidateCode, recipientEmail: candidate.email, offerNumber: `LOCAL-OFFER-${candidate.releaseId}`, joiningDate: '01 December 2026', positionTitle: 'Research Coordinator', organizationName: 'GA Digital' })[key] ?? token)
function validateCompose(compose) {
  if (!compose || !compose.subject?.trim() || !compose.body?.trim()) return 'Enter a subject and message.'
  if ([...compose.cc, ...compose.bcc].some(email => !String(email).endsWith('@example.invalid'))) return 'LOCAL QA accepts only @example.invalid copy recipients.'
  return ''
}
const state = () => ({ localOnly: true, realEmails: 0, productionWrites: 0, revision, calls, submissions, jobs: [...jobs.values()], conversations: [...conversations.values()], attachments: [...attachments.values()].map(({ buffer, ...metadata }) => metadata) })
const plugin = {
  name: 'local-offer-communication-fixture', enforce: 'pre',
  resolveId(id) { if (id === '/.codex-offer-communication-local.tsx') return entry; if (id === '/.codex-mail-workspace-local.tsx') return workspaceEntry },
  async load(id) {
    const normal = id.split('?')[0].replaceAll('\\', '/')
    if (normal === entry.replaceAll('\\', '/')) { const fixture = path.join(here, 'fixtures/OfferCommunication.fixture.tsx'); this.addWatchFile(fixture); return fs.readFile(fixture, 'utf8') }
    if (normal === workspaceEntry.replaceAll('\\', '/')) { const fixture = path.join(here, 'fixtures/MailWorkspace.fixture.tsx'); this.addWatchFile(fixture); return fs.readFile(fixture, 'utf8') }
    if (normal.endsWith('/src/services/apiBaseUrl.ts')) return 'export function resolveRuntimeApiBase(){return window.location.origin}'
    if (normal.endsWith('/src/components/AuthGate.tsx')) return `export const useAuthSession=()=>({user:${JSON.stringify(user)}});export default function AuthGate({children}){return children}`
  },
  transform(code, id) { if (id.split('?')[0].endsWith('.css')) return code.replace(/@import\s+url\(['"]?https?:[^;]+;/g, '') },
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      const url = new URL(req.url, origin), route = url.pathname
      const reply = (body, status = 200) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)) }
      const sendPdf = (download = false) => { res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': `${download ? 'attachment' : 'inline'}; filename="LOCAL-synthetic-offer.pdf"` }); res.end(pdf) }
      try {
        if (['/', '/offer-communication', '/mail-workspace'].includes(route)) {
          res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': `default-src 'self'; connect-src 'self' ws://127.0.0.1:${port}; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; object-src 'self' blob:; frame-src 'self' blob:; base-uri 'self'; form-action 'self'` })
          return res.end(await server.transformIndexHtml(req.url, `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>LOCAL Mail QA</title></head><body><div id="root"></div><script type="module" src="/${route === '/mail-workspace' ? '.codex-mail-workspace-local.tsx' : '.codex-offer-communication-local.tsx'}"></script></body></html>`))
        }
        if (route === '/__fixture/state') return reply(state())
        if (route === '/__fixture/reset' && req.method === 'POST') { reset(); return reply({ ok: true }) }
        if (route === '/__fixture/sample.pdf') return sendPdf(url.searchParams.has('download'))
        if (route.startsWith('/__fixture/attachment/')) { const file = attachments.get(decodeURIComponent(route.split('/').at(-1))); if (!file) return reply({ error: 'Local attachment not found.' }, 404); res.writeHead(200, { 'content-type': file.declaredMimeType || 'application/octet-stream' }); return res.end(file.buffer) }
        if (!route.startsWith('/api/')) return next()
        calls.push({ method: req.method, route, at: now() })
        if (route.endsWith('/document-roster/mail-compose')) return reply({ subject: 'Offer letter · {{candidateName}}', body: '<p>Dear {{candidateName}},</p><p>Please find your released offer letter attached.</p><p>Offer reference: <strong>{{offerNumber}}</strong><br>Joining date: {{joiningDate}}</p><p>Regards,<br>GA Digital recruitment team</p>', templates: [
          { id: 17, name: 'Communication · Formal offer', subject: 'Offer for {{EmployeeName}}', body: '<p>Dear {{EmployeeName}},</p><p>We are pleased to offer you the position of <strong>{{Designation}}</strong>. Your reference is {{offerNumber}}.</p><p>Regards,<br>GA Digital</p>' },
          { id: 18, name: 'Communication · Joining reminder', subject: 'Joining reminder · {{candidateName}}', body: '<p>Dear {{candidateName}},</p><p>Please complete your requested documents before {{joiningDate}}.</p>' },
        ] })
        if (route.endsWith('/document-roster/document-request-fields')) return reply({ items: fields })
        if (route.endsWith('/document-roster/mail-preview') && req.method === 'POST') { const body = await json(req); return reply({ items: candidates.filter(item => body.ids.includes(item.rosterId)) }) }
        if (route.endsWith('/document-roster/mail-drafts') && req.method === 'POST') { const draft = { id: ++sequence, clientId: 55, channel: 'Email', attachmentFieldConfigurationId: 73 }; drafts.set(draft.id, draft); return reply(draft) }
        if (route === '/api/attachment-configurations/effective') return reply([{ id: 73, fieldKey: 'MESSAGE_ATTACHMENTS', isActive: true }])
        if (route === '/api/attachments' && req.method === 'POST') {
          const form = await new Request(origin + route, { method: 'POST', headers: req.headers, body: await bytes(req) }).formData(), file = form.get('file')
          if (!file || typeof file === 'string') return reply({ error: 'Choose a local sample file.' }, 400)
          if (file.size > 5 * 1024 * 1024) return reply({ error: `The file ${file.name} is too large. Maximum size is 5 MB.` }, 400)
          const id = ++sequence, publicId = `local-attachment-${id}`
          const row = { id, publicId, clientId: 55, fieldConfigurationId: 73, entityType: String(form.get('entityType')), entityId: Number(form.get('entityId')), storageServerName: 'LOCAL in-memory fixture', originalFileName: file.name, fileSizeBytes: file.size, declaredMimeType: file.type, uploadedAtUtc: now(), buffer: Buffer.from(await file.arrayBuffer()) }
          attachments.set(publicId, row); await delay(600)
          const { buffer, ...metadata } = row; return reply(metadata)
        }
        const attachment = /^\/api\/attachments\/([^/]+)(\/access-ticket)?$/.exec(route)
        if (attachment) {
          const publicId = decodeURIComponent(attachment[1])
          if (!attachments.has(publicId)) return reply({ error: 'Local attachment not found.' }, 404)
          if (req.method === 'DELETE') { attachments.delete(publicId); return reply({ ok: true }) }
          if (attachment[2] && req.method === 'POST') return reply({ url: `/__fixture/attachment/${encodeURIComponent(publicId)}`, expiresAtUtc: '2099-01-01T00:00:00Z', purpose: 'Preview' })
        }
        if (/\/document-roster\/rows\/\d+\/released-pdf$/.test(route)) return sendPdf()
        const thread = /\/document-roster\/rows\/(\d+)\/conversation(\/reply)?$/.exec(route)
        if (thread) {
          const id = Number(thread[1]), detail = conversations.get(id), candidate = candidates.find(item => item.rosterId === id)
          if (!detail || !candidate) return reply({ error: 'Synthetic candidate not found.' }, 404)
          if (!thread[2]) return reply(detail)
          const body = await json(req), invalid = validateCompose(body)
          if (invalid) return reply({ error: invalid }, 400)
          const previous = replies.get(body.idempotencyKey)
          if (previous && previous !== JSON.stringify(body)) return reply({ error: 'LOCAL: retry content changed.' }, 409)
          submissions.push({ kind: 'reply', clientId: 55, rosterId: id, payload: body })
          if (!previous) { replies.set(body.idempotencyKey, JSON.stringify(body)); detail.messages.push(message(candidate, render(body.body, candidate), render(body.subject, candidate), body)); revision++ }
          await delay(300); return reply(detail)
        }
        if (route.endsWith('/document-roster/mail-jobs') && req.method === 'POST') {
          const body = await json(req), invalid = validateCompose(body.compose)
          if (invalid) return reply({ error: invalid }, 400)
          if (!body.documentRequests?.length) return reply({ error: 'Select at least one document.' }, 400)
          const existing = jobs.get(body.requestId)
          if (existing && existing.fixtureFingerprint !== JSON.stringify(body)) return reply({ error: 'LOCAL: retry content changed.' }, 409)
          submissions.push({ kind: 'bulk-offer', clientId: 55, payload: body })
          if (!existing) {
            const selected = candidates.filter(item => body.ids.includes(item.rosterId))
            const job = { id: body.requestId, clientId: 55, clientName: 'LOCAL synthetic client', createdBy: user.displayName, createdAtUtc: now(), dismissedAtUtc: null, status: 'Processing', isComplete: false, total: selected.length, completed: 0, queued: selected.length, failed: 0, missingEmail: 0, skipped: 0, unknown: 0, percentComplete: 0, totalEmails: selected.length, acceptedEmails: 0, sentCopySavedEmails: 0, sentCopyUnverifiedEmails: 0, deliveredEmails: 0, message: 'LOCAL: emails exist only in fixture memory. Nothing sent.', items: selected.map(item => ({ ...item, status: 'Queued', queueId: ++sequence, message: 'LOCAL mock queue only.' })), fixtureFingerprint: JSON.stringify(body) }
            jobs.set(body.requestId, job)
            for (const candidate of selected) conversations.get(candidate.rosterId).messages.push(message(candidate, render(body.compose.body, candidate) + '<p><a href="/__fixture/sample.pdf">LOCAL document-upload link placeholder</a></p>', render(body.compose.subject, candidate), body.compose, true))
            revision++
          }
          await delay(350)
          if (String(req.headers.referer || '').includes('uncertain=1') && !uncertain.has(body.requestId)) { uncertain.add(body.requestId); return reply({ error: 'LOCAL simulated lost response after commit. Retry the same action; content must stay locked.' }, 503) }
          return reply(jobs.get(body.requestId))
        }
        return reply({ error: `LOCAL fixture has no endpoint for ${req.method} ${route}. No external API was contacted.` }, 404)
      } catch (error) { return reply({ error: `LOCAL fixture error: ${error.message}` }, 500) }
    })
  },
}
await fs.mkdir(output, { recursive: true })
await fs.writeFile(path.join(output, 'LOCAL-extra-attachment.pdf'), pdf)
await fs.writeFile(path.join(output, 'LOCAL-fixture-README.txt'), `LOCAL ONLY - Offer Communication and Mail Workspace UI QA\nStart: node tools/test-offer-communication-ui.mjs\nReusable mail workspace (75 messages, injected browser-memory adapter): ${origin}/mail-workspace\nOffer composer: ${origin}/offer-communication\nUncertain response: ${origin}/offer-communication?uncertain=1\nRead-only offer API state: ${origin}/__fixture/state\nMail workspace payloads: use the Read-only local payloads button on that page.\nSample attachment: ${path.join(output, 'LOCAL-extra-attachment.pdf')}\nOnly fake @example.invalid recipients. All requests use fixture memory; no SMTP, database, or upstream API.\nStop: Ctrl+C in the serving terminal (or terminate only this fixture process after verifying its command line).\n`)
const server = await createServer({ root, configFile: false, plugins: [plugin], cacheDir: path.join(os.tmpdir(), `frevo-offer-communication-fixture-${port}`), server: { host: '127.0.0.1', port, strictPort: true, open: false } })
await server.listen()
console.log(`LOCAL ONLY offer communication QA: ${origin}/offer-communication`)
console.log(`LOCAL ONLY reusable mail workspace (75 messages): ${origin}/mail-workspace`)
console.log(`Read-only state: ${origin}/__fixture/state`)
console.log(`Sample upload: ${path.join(output, 'LOCAL-extra-attachment.pdf')}`)
console.log('Cleanup: Ctrl+C or terminate only this Node fixture process. No browser was launched.')
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => { await server.close(); process.exit(0) })
