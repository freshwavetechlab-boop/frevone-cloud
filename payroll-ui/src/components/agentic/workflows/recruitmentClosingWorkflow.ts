import { getJsonResult, postJson } from '../../../services/apiClient'
import { saveOffer, generateOfferLetter, getOfferReleaseIntent, updateOfferStatus, previewEmployeeConversion, convertCandidateToEmployee, uploadCandidateResume, completeCandidateChecklistItem } from '../../../services/recruitmentTalentService'
import { getRecruitmentJoiningCandidates, acceptRecruitmentJoiningOffers, importRecruitmentJoiningCandidates } from '../../../services/recruitmentJoiningService'
import { getDocumentTemplates, prepareDocumentTemplates, getDocumentRoster, getRosterSigningAsset, uploadRosterSigningAsset, preflightRosterLetters, releaseRosterLetters } from '../../../services/recruitmentDocumentService'
import { getStandardRosterTemplate, uploadStandardRoster, type RosterExchangePreview, type RosterExchangeResult, type RosterExchangeSettings } from '../../../services/recruitmentRosterExchangeService'
import { getOfferDocumentRequestFields, getOfferMailCompose, previewOfferMail, sendOfferMail, createOfferMailDraft, type OfferDocumentRequestSelection, type OfferMailCompose } from '../../../services/recruitmentOfferMailService'
import { getEffectiveAttachmentConfigurationsResult, getEntityAttachmentsResult, uploadEntityAttachment, verifyEntityAttachment, rejectEntityAttachment } from '../../../services/attachmentService'
import type { AttachmentFieldConfiguration, ConvertCandidateToEmployeeRequest, EntityAttachment, RecruitmentCandidateApplication, RecruitmentCandidateDetail, RecruitmentOffer, WorkLocation, WorkflowRequestProgress } from '../../../types/payroll'
import type { RecruitmentOrchestrationLookups } from '../../../types/recruitmentOrchestration'
import type { WorkflowTask } from '../../WorkflowTasks'
import { candidateAttachmentConfigurations, candidateDocumentGroups } from '../../../utils/candidateAttachmentConfigurations'
import { attachmentUploadSizeError } from '../../../utils/attachmentUploadSize'
import { joiningRecords, releasedJoiningRecords, joiningAcceptanceSelection } from '../../../utils/recruitmentJoiningSelection'
import { releasedForEmployeeMaster } from '../../../utils/employeeOnboardingSelection'
import { mailAddressTokens, offerMailComposeError, candidateMailTemplate } from '../../../utils/recruitmentMailComposer'
import { parseOfferTermsInput } from '../../../utils/offerTermsInput'
import { parseImportSourceSheets, selectImportHeader } from '../../../utils/importPreview'
import { downloadStandardRosterTemplate, standardRosterSheets } from '../../../utils/recruitmentRosterExchangeTemplate'
import { buildXlsxBlob } from '../../../utils/xlsx'
import { signingAssetFileError } from '../../../utils/recruitmentRosterOperations'
import { scopedWorkflowTasks, workflowPayload, workflowPayloadId } from '../../../utils/workflowTaskScope'
import { availableRecruitmentAgenticTasks, type RecruitmentAgenticTaskId } from '../../../utils/recruitmentAgentic'
import { inlineRequest, InlineWorkflowCancelled, type InlineQuestion, type InlineWorkflowContext, type InlineWorkflowResult } from '../inlineWorkflow'

type Ctx = InlineWorkflowContext
const pending = (message: string): InlineWorkflowResult => ({ message, pending: true })
const permitted = (ctx: Ctx, ...keys: string[]) => keys.some(key => ctx.permissions.some(value => value.toLowerCase() === key))
const live = (ctx: Ctx) => { if (!ctx.alive()) throw new InlineWorkflowCancelled() }
const read = <T,>(ctx: Ctx, title: string, request: () => Promise<{ ok: boolean; data?: T | null; error?: string }>) => inlineRequest(ctx, title, request, true)
// Wrap void/204 responses so they cannot be mistaken for a paused/failed request.
const write = <T,>(ctx: Ctx, title: string, request: () => Promise<{ ok: boolean; data?: T | null; error?: string }>) => {
  live(ctx)
  return inlineRequest(ctx, title, async () => { live(ctx); const response = await request(); return { ...response, data: response.ok ? { value: response.data } : null } })
}
const ask = async <T,>(ctx: Ctx, question: InlineQuestion): Promise<T> => { live(ctx); const value = await ctx.ask<T>(question); live(ctx); return value }
const review = (ctx: Ctx, title: string, rows: NonNullable<InlineQuestion['rows']>, label = 'Save these details') => ask<string>(ctx, { kind: 'review', title, rows, choices: [{ value: 'confirm', label }, { value: 'edit', label: 'Edit my answers' }] }).then(value => value === 'confirm')
const text = (ctx: Ctx, title: string, initialValue = '', required = true, maxLength = 4000) => ask<string>(ctx, { kind: 'text', title, initialValue, required, maxLength })
const date = (ctx: Ctx, title: string, initialValue = '', required = true) => ask<string>(ctx, { kind: 'date', title, initialValue: initialValue?.slice(0, 10), required })
const number = (ctx: Ctx, title: string, initialValue = 0, min = 0) => ask<number>(ctx, { kind: 'number', title, initialValue, min, max: 1_000_000_000, precision: 2 })
const rowsOf = (value: object) => Object.entries(value).map(([label, value]) => ({ label, value }))
async function applications(ctx: Ctx) {
  const rows = await read(ctx, 'Checking current applications', () => getJsonResult<RecruitmentCandidateApplication[]>(`/api/recruitment/applications?clientId=${ctx.clientId}`, [], { loader: false, toast: false }))
  return rows?.filter(row => row.clientId === ctx.clientId && row.applicationType === 'Application') ?? null
}
async function offers(ctx: Ctx) {
  const rows = await read(ctx, 'Checking current offers', () => getJsonResult<RecruitmentOffer[]>('/api/recruitment/offers', [], { loader: false, toast: false }))
  return rows?.filter(row => row.clientId === ctx.clientId) ?? null
}
async function select<T extends { id: number }>(ctx: Ctx, title: string, source: T[], label: (row: T) => string, initialValue?: number): Promise<T | null> {
  if (!source.length) { ctx.say('No eligible records are available for this client.', 'info'); return null }
  const id = await ask<number>(ctx, { kind: 'choice', title, choices: source.map(row => ({ value: row.id, label: label(row) })), initialValue: source.some(row => row.id === initialValue) ? initialValue : undefined })
  return source.find(row => row.id === id) ?? null
}
const applicationLabel = (row: RecruitmentCandidateApplication) => `${row.candidateName} · ${row.candidateCode} · ${row.positionTitle} · ${row.currentStage}`
const offerLabel = (row: RecruitmentOffer) => `${row.candidateName} · ${row.offerNumber} · ${row.positionTitle} · ${row.status}`

async function negotiation(ctx: Ctx): Promise<InlineWorkflowResult> {
  const rows = await applications(ctx)
  if (!rows) return pending('Applications could not be checked. Your answers remain in this chat.')
  const application = await select(ctx, 'Whose negotiation terms shall we review?', rows, applicationLabel, ctx.context.applicationId)
  if (!application) return pending('No application selected.')
  type Terms = { expectedCtc?: number; approvedBudget: number; budgetBasis: string; currency: string; negotiationOverride: boolean | null; required: boolean; agreedCtc?: number; termsConfirmedAtUtc?: string; approvalStatus?: string; reviewComment?: string }
  const terms = await read(ctx, 'Reading current negotiation and approval evidence', () => getJsonResult<Terms | null>(`/api/recruitment/applications/${application.id}/negotiation`, null, { loader: false, toast: false }))
  if (!terms) return pending('Negotiation evidence is not available. No terms changed.')
  let agreedCtc = terms.agreedCtc ?? terms.expectedCtc ?? 0, mode = terms.negotiationOverride === null ? 'job' : terms.negotiationOverride ? 'yes' : 'no'
  for (;;) {
    mode = await ask<string>(ctx, { kind: 'choice', title: 'Does this application require negotiation?', choices: [{ value: 'job', label: 'Use the configured job rule' }, { value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }], initialValue: mode })
    agreedCtc = await number(ctx, 'What annual CTC was agreed with the candidate?', agreedCtc, 1)
    const action = await ask<string>(ctx, { kind: 'choice', title: 'Save a draft, or confirm these candidate-agreed terms?', choices: [{ value: 'draft', label: 'Save negotiation draft' }, { value: 'confirm', label: 'Confirm candidate-agreed terms' }] })
    if (!await review(ctx, 'Review the negotiation terms', rowsOf({ Candidate: applicationLabel(application), 'Annual agreed CTC': agreedCtc, 'Approved budget': `${terms.approvedBudget} ${terms.currency} · ${terms.budgetBasis}`, 'Current approval': terms.approvalStatus || 'Not requested', 'Approval evidence': terms.reviewComment || '', Action: action }), action === 'confirm' ? 'Confirm these terms' : 'Save draft')) continue
    const response = await write(ctx, 'Saving negotiation terms', () => postJson(`/api/recruitment/applications/${application.id}/negotiation`, { negotiationOverride: mode === 'job' ? null : mode === 'yes', agreedCtc, confirmTerms: action === 'confirm' }, null as Terms | null))
    if (!response) return pending('The negotiation save could not be confirmed. Check its saved status before retrying.')
    return { message: action === 'confirm' ? 'Candidate-agreed terms saved. Configured approval and MoM checks still apply.' : 'Negotiation draft saved.', patch: { applicationId: application.id, candidateId: application.candidateId, positionId: application.positionId } }
  }
}

async function prepareOffer(ctx: Ctx): Promise<InlineWorkflowResult> {
  const apps = await applications(ctx)
  if (!apps) return pending('The current applications could not be checked.')
  const saved = await offers(ctx)
  if (!saved) return pending('The current offers could not be checked.')
  const focusedDraft = saved.find(row => row.id === ctx.context.offerId && row.status === 'Draft')
  const action = focusedDraft ? 'edit' : await ask<string>(ctx, { kind: 'choice', title: 'Prepare a new offer or edit a saved draft?', choices: [{ value: 'new', label: 'Prepare a new offer' }, { value: 'edit', label: 'Edit a draft offer' }] })
  const draft = action === 'edit' ? await select(ctx, 'Which offer draft?', saved.filter(row => row.status === 'Draft'), offerLabel, ctx.context.offerId) : null
  if (action === 'edit' && !draft) return pending('No editable offer draft selected.')
  const app = action === 'edit' ? apps.find(row => row.id === draft?.applicationId) : await select(ctx, 'Which candidate application is this offer for?', apps.filter(row => !['Rejected', 'Withdrawn', 'Joined'].includes(row.currentStage)), applicationLabel, ctx.context.applicationId)
  if (!app) return pending('The offer has no eligible application in this client. No offer saved.')
  ctx.focus?.({ applicationId: app.id, candidateId: app.candidateId, positionId: app.positionId, offerId: draft?.id || 0 })
  if (draft && !draft.offerTemplateId && !draft.offerLetterAttachmentPublicId) ctx.say('This saved draft has no mapped offer template yet. You can save its compensation and dates; a configuration administrator must set up the Offer-stage template before PDF generation.', 'info')
  const attachments = await read(ctx, 'Checking existing offer-letter attachments', () => getEntityAttachmentsResult('CANDIDATE', app.candidateId))
  if (!attachments) return pending('Candidate attachments could not be checked.')
  const letters = attachments.filter(row => row.clientId === ctx.clientId && !row.isDeleted && row.isCurrent !== false && row.attributeCode === 'OFFER_LETTER')
  let amount = draft?.offeredCtc ?? 0, currency = draft?.currency || 'INR', joining = draft?.proposedJoiningDate || '', expiry = draft?.expiryDate || '', remarks = draft?.remarks || ''
  const combined = await text(ctx, 'Enter CTC, joining and expiry together, or skip to answer one field at a time.', '', false, 1000)
  let prefill = parseOfferTermsInput(combined, new Date().getFullYear())
  if (prefill.warnings.length) ctx.say(prefill.warnings.join(' '), 'info')
  for (;;) {
    amount = prefill.annualCtc ?? await number(ctx, 'What is the offered annual CTC?', amount)
    currency = prefill.currency ?? await text(ctx, 'Which currency?', currency, true, 10)
    joining = prefill.joining ?? await date(ctx, 'What is the proposed joining date?', joining)
    expiry = prefill.expiry ?? await date(ctx, 'When does this offer expire? You can skip this.', expiry, false)
    prefill = { warnings: [] }
    remarks = await text(ctx, 'Any offer remarks? You can skip this.', remarks, false)
    const attachment = await ask<string>(ctx, { kind: 'choice', title: 'Use an existing offer-letter file, or generate it after saving?', choices: [{ value: 'generate', label: 'Generate after saving' }, ...letters.map(row => ({ value: row.publicId, label: row.originalFileName }))], initialValue: draft?.offerLetterAttachmentPublicId || 'generate' })
    if (!await review(ctx, 'Review the offer draft', rowsOf({ Candidate: applicationLabel(app), 'Annual CTC': amount, Currency: currency, 'Proposed joining': joining, 'Expiry date': expiry, 'Offer attachment': attachment === 'generate' ? 'Generate later' : attachment, Remarks: remarks }))) continue
    const response = await write(ctx, 'Saving the offer draft', () => saveOffer({ ...(draft || {}), applicationId: app.id, offeredCtc: amount, currency: currency.trim(), proposedJoiningDate: joining, expiryDate: expiry || null, offerLetterAttachmentPublicId: attachment === 'generate' ? null : attachment, remarks }))
    if (!response?.value) return pending('The offer save could not be confirmed. Check the saved offers before retrying.')
    return { message: `Offer ${response.value.offerNumber || response.value.id} saved as ${response.value.status}.`, patch: { applicationId: app.id, candidateId: app.candidateId, offerId: response.value.id, positionId: app.positionId } }
  }
}

async function documentRequests(ctx: Ctx): Promise<{ selections: OfferDocumentRequestSelection[]; review: Array<{ Document: string; Required: boolean }> } | null> {
  const source = await read(ctx, 'Checking the configured joining document requests', () => getOfferDocumentRequestFields(ctx.clientId))
  if (!source?.items.length) { ctx.say('Configure joining document request fields before releasing an offer.', 'error'); return null }
  const fields = source.items
  const selected = await ask<number[]>(ctx, { kind: 'multi', title: 'Which documents should the candidate upload?', description: 'Mandatory configured documents remain required.', choices: fields.map(row => ({ value: row.fieldConfigurationId, label: `${row.label}${row.isRequired ? ' · mandatory' : ''}` })), initialValue: fields.filter(row => row.isRequired || row.defaultRequired).map(row => row.fieldConfigurationId) })
  const ids = new Set([...selected, ...fields.filter(row => row.isRequired).map(row => row.fieldConfigurationId)])
  const requests: OfferDocumentRequestSelection[] = []
  for (const field of fields.filter(row => ids.has(row.fieldConfigurationId))) {
    const required = field.isRequired || await ask<string>(ctx, { kind: 'choice', title: `Is ${field.label} mandatory for joining?`, choices: [{ value: 'yes', label: 'Required' }, { value: 'no', label: 'Optional' }], initialValue: field.defaultRequired ? 'yes' : 'no' }) === 'yes'
    requests.push({ fieldConfigurationId: field.fieldConfigurationId, required })
  }
  return { selections: requests, review: requests.map(row => ({ Document: fields.find(field => field.fieldConfigurationId === row.fieldConfigurationId)!.label, Required: row.required })) }
}

async function composeMail(ctx: Ctx): Promise<OfferMailCompose | null> {
  const defaults = await read(ctx, 'Loading the existing offer email composer defaults', () => getOfferMailCompose(ctx.clientId))
  if (!defaults) return null
  let subject = defaults.subject, body = defaults.body, cc = '', bcc = ''
  if (defaults.templates.length) {
    const templateId = await ask<number>(ctx, { kind: 'choice', title: 'Which email template shall we use?', choices: [{ value: 0, label: 'Use current offer email' }, ...defaults.templates.map(row => ({ value: row.id, label: row.name }))], initialValue: 0 })
    const template = defaults.templates.find(row => row.id === templateId)
    if (template) { subject = candidateMailTemplate(template.subject); body = candidateMailTemplate(template.body) }
  }
  for (;;) {
    subject = await text(ctx, 'What is the email subject?', subject, true, 500)
    body = await text(ctx, 'Review or edit the email message.', body, true, 1_000_000)
    cc = await text(ctx, 'Any Cc email addresses? You can skip this.', cc, false, 25000)
    bcc = await text(ctx, 'Any Bcc email addresses? You can skip this.', bcc, false, 25000)
    const compose: OfferMailCompose = { subject, body, cc: mailAddressTokens([cc]), bcc: mailAddressTokens([bcc]) }
    const problem = offerMailComposeError(compose)
    if (problem) { ctx.say(problem, 'error'); continue }
    const files = await ask<File[]>(ctx, { kind: 'file', title: 'Add any extra email attachments, or skip.', multiple: true, required: false })
    if (files?.length) {
      if (!await review(ctx, 'Upload these additional mail attachments?', files.map(file => ({ label: file.name, value: `${file.size} bytes` })), 'Upload attachments')) continue
      const draft = await write(ctx, 'Creating the existing mail attachment draft', () => createOfferMailDraft(ctx.clientId))
      if (!draft?.value) return null
      let configurationId = draft.value.attachmentFieldConfigurationId
      if (!configurationId) {
        const configured = await read(ctx, 'Checking mail attachment configuration', () => getEffectiveAttachmentConfigurationsResult(ctx.clientId, 'EMPLOYEE', 'EMPLOYEE_COMMUNICATION'))
        configurationId = configured?.find(row => row.isActive && [0, ctx.clientId].includes(row.clientId))?.id
      }
      if (!configurationId) { ctx.say('The email attachment configuration is unavailable.', 'error'); return null }
      for (const file of files) {
        const upload = await write(ctx, `Uploading ${file.name} to the mail draft`, () => uploadEntityAttachment(configurationId!, 'EMPLOYEE_COMMUNICATION_DRAFT', draft.value!.id, file, {}, () => {}))
        if (!upload) return null
      }
      compose.draftId = draft.value.id
    }
    return compose
  }
}

async function offerSetupHandoff(ctx: Ctx, offer: RecruitmentOffer): Promise<InlineWorkflowResult> {
  const patch = { offerId: offer.id, applicationId: offer.applicationId }
  const missing = 'No offer template is mapped to this saved draft.'
  // Only an explicitly configured setup route can own this work. A normal
  // offer-approval workflow must never be repurposed as administrator setup.
  const [lookup, requests] = await Promise.all([
    getJsonResult<RecruitmentOrchestrationLookups | null>(`/api/recruitment-orchestration/lookups?clientId=${ctx.clientId}`, null, { loader: false, toast: false }),
    getJsonResult<WorkflowRequestProgress[]>('/api/workflows/requests/mine', [], { loader: false, toast: false }),
  ])
  live(ctx)
  const routes = lookup.ok ? lookup.data?.workflows?.filter(row => row.isActive && row.resourceType === 'RecruitmentOfferSetup' && (!row.clientId || row.clientId === ctx.clientId)) || [] : []
  if (!requests.ok) return { ...pending(`${missing} Your existing setup requests could not be checked, so no duplicate task was created. A configuration administrator must map an active Offer-stage template. Resume and save this same draft after setup.`), patch }
  const existing = requests.data.find(row => row.resourceType === 'RecruitmentOfferSetup' && row.resourceId === String(offer.id) && row.status === 'Pending')
  if (existing) return { ...pending(`${missing} Setup is already pending with ${existing.pendingApproverName || existing.currentApproverType || 'the configured administrator'} · ${existing.currentStageName || existing.workflowName}. After setup, resume and save this same offer draft. No duplicate task was created.`), patch }
  if (!routes.length) return { ...pending(`${missing} A configuration administrator must map an active template in its Offer stage. There is no accessible configured administrator setup workflow, so no task was claimed as assigned. Resume and save this same draft after setup. No letter was generated or emailed.`), patch }
  const route = routes.length === 1 ? routes[0] : await select(ctx, 'Which configured administrator setup route owns this offer?', routes, row => row.name)
  if (!route) return { ...pending('Administrator setup request paused. The saved offer draft remains available.'), patch }
  const decision = await ask<string>(ctx, { kind: 'review', title: 'Request administrator setup for this same offer draft?', rows: [
    { label: 'Offer', value: offerLabel(offer) }, { label: 'Responsible setup workflow', value: route.name },
    { label: 'Required setup', value: 'Map an active offer template to the Offer stage; preserve the saved compensation and dates.' },
  ], choices: [{ value: 'request', label: 'Request setup from the configured administrator' }, { value: 'keep', label: 'Keep this draft and resume later' }] })
  if (decision !== 'request') return { ...pending('Offer draft retained. Administrator setup has not been requested.'), patch }
  const started = await write(ctx, 'Requesting the configured administrator setup task', () => postJson('/api/workflows/start', {
    workflowId: route.id, resourceType: 'RecruitmentOfferSetup', resourceId: String(offer.id),
    payloadJson: JSON.stringify({ clientId: ctx.clientId, applicationId: offer.applicationId, offerId: offer.id, offerNumber: offer.offerNumber, candidateName: offer.candidateName, requiredSetup: 'Offer-stage template mapping', resumeTask: 'offers' }),
  }, null as { id: number; status: string } | null))
  if (!started?.value?.id) return { ...pending('Administrator setup task was not confirmed. Check My Requests before retrying. Your saved offer draft remains available.'), patch }
  const progress = await getJsonResult<WorkflowRequestProgress[]>(`/api/workflows/requests/mine?instanceId=${started.value.id}`, [], { loader: false, toast: false })
  live(ctx)
  const owner = progress.ok ? progress.data.find(row => row.instanceId === started.value!.id)?.pendingApproverName : ''
  return { ...pending(`Administrator setup requested through ${route.name}${owner ? ` · ${owner}` : ''}. Resume and save offer ${offer.offerNumber} after the active template is mapped. Its existing compensation and dates remain in the same draft; no letter was generated or emailed.`), patch }
}

async function releaseOffer(ctx: Ctx, final = false): Promise<InlineWorkflowResult> {
  const saved = await offers(ctx)
  if (!saved) return pending('Offers could not be checked.')
  let offer = await select(ctx, final ? 'Which accepted offer needs final approval?' : 'Which offer shall we review for release or email?', saved.filter(row => final ? row.status === 'Accepted' && (row.canRequestFinalOffer || row.finalApprovalWorkflowInstanceId) : ['Draft', 'Approved', 'Pending Candidate'].includes(row.status)), offerLabel, ctx.context.offerId)
  if (!offer) return pending('No eligible offer selected.')
  ctx.focus?.({ offerId: offer.id, applicationId: offer.applicationId })
  if (final) {
    if (offer.finalApprovalStatus === 'Pending') return pending(`Final offer approval for ${offer.candidateName} is already pending. No duplicate request submitted.`)
    if (!await review(ctx, 'Review the final offer request', rowsOf({ Offer: offerLabel(offer), 'Current final approval': offer.finalApprovalStatus || 'Not requested', 'Signed letter': offer.finalOfferLetterAttachmentPublicId || 'Not generated', 'Generation issue': offer.finalOfferError || '' }), 'Request final offer approval')) return releaseOffer(ctx, true)
    const response = await write(ctx, 'Requesting the final offer through its configured workflow', () => postJson(`/api/recruitment/offers/${offer!.id}/final-letter`, {}, null as RecruitmentOffer | null))
    if (!response?.value) return pending('The final offer request could not be confirmed. Check its approval status before retrying.')
    const result = response.value
    return { message: result.finalOfferLetterAttachmentPublicId ? 'Final signed offer letter is available.' : `Final offer request recorded. Approval status: ${result.finalApprovalStatus || 'Pending'}.`, patch: { offerId: result.id, applicationId: result.applicationId }, pending: !result.finalOfferLetterAttachmentPublicId }
  }
  if (!offer.offerLetterAttachmentPublicId) {
    if (!offer.offerTemplateId) return offerSetupHandoff(ctx, offer)
    if (!await review(ctx, 'Generate the offer letter from its mapped template?', rowsOf({ Offer: offerLabel(offer), Template: offer.offerTemplateName || 'Saved Offer-stage template', 'Annual CTC': offer.offeredCtc }), 'Generate offer letter')) return pending('Offer letter generation paused. No offer sent.')
    const response = await write(ctx, 'Generating the existing offer letter', () => generateOfferLetter(offer!.id))
    if (!response?.value?.offerLetterAttachmentPublicId) return pending('Offer letter generation was not confirmed. No email sent.')
    offer = response.value
  }
  for (;;) {
    const decision = await ask<string>(ctx, { kind: 'review', title: 'Review the actual offer PDF before continuing', document: { publicId: offer.offerLetterAttachmentPublicId!, title: offer.offerNumber }, rows: [{ label: 'Offer', value: offerLabel(offer) }, { label: 'Joining date', value: offer.proposedJoiningDate }, { label: 'Expiry date', value: offer.expiryDate }], choices: [{ value: 'continue', label: 'PDF reviewed · check approval and delivery' }, ...(offer.offerTemplateId && ['Draft', 'Approved'].includes(offer.status) ? [{ value: 'regenerate', label: 'Regenerate from the saved draft and template' }] : []), { value: 'keep', label: 'Keep the PDF; do not release or email' }] })
    if (decision === 'keep') return { message: `Offer PDF saved for ${offer.offerNumber}. ${offer.status === 'Pending Candidate' ? 'The existing release remains; no new email was requested.' : 'It has not been released or emailed.'}`, patch: { offerId: offer.id, applicationId: offer.applicationId } }
    if (decision === 'continue') break
    const regenerated = await write(ctx, 'Regenerating the reviewed offer PDF', () => generateOfferLetter(offer!.id))
    if (!regenerated?.value?.offerLetterAttachmentPublicId) return pending('PDF regeneration was not confirmed. No release or email was requested.')
    offer = regenerated.value
  }
  const intent = await read(ctx, 'Checking the current release approval and candidate recipient', () => getOfferReleaseIntent(offer!.id))
  if (!intent) return pending('The current offer release requirements could not be checked.')
  const requested = await documentRequests(ctx)
  if (!requested) return pending('Document request review is incomplete. No offer released.')
  const requests = requested.selections
  let compose: OfferMailCompose | null = null
  const delivery = intent.requiresApproval ? 'approval' : offer.status === 'Pending Candidate' ? 'email' : await ask<string>(ctx, { kind: 'choice', title: 'How should this reviewed offer be delivered?', choices: [{ value: 'email', label: 'Release and send the reviewed email' }, { value: 'manual', label: 'Release without email · manual delivery' }] })
  if (delivery === 'email') {
    compose = await composeMail(ctx)
    if (!compose) return pending('Email review is incomplete. No email sent.')
  }
  if (!await review(ctx, intent.requiresApproval ? 'Submit this offer for its configured approval?' : delivery === 'manual' ? 'Release this offer for manual delivery without sending email?' : 'Review the offer email before sending', rowsOf({ Offer: offerLabel(offer), Recipient: intent.candidateEmail, Attachment: `${intent.fileName} · ${intent.fileSizeBytes} bytes`, 'Approval required': intent.requiresApproval, Delivery: delivery === 'manual' ? 'Manual · no email will be queued by this release' : delivery === 'approval' ? 'Approval only · delivery is reviewed after approval' : 'Email', Documents: requested.review, Email: compose }), intent.requiresApproval ? 'Submit for approval' : delivery === 'manual' ? 'Release without email' : 'Send offer email')) return releaseOffer(ctx)
  const response = await write(ctx, 'Submitting the offer release', () => delivery === 'manual'
    ? updateOfferStatus(offer!.id, 'Pending Candidate', '', requests, null, intent.requiresApproval, 'Manual')
    : updateOfferStatus(offer!.id, 'Pending Candidate', '', requests, compose, intent.requiresApproval))
  if (!response?.value) return pending('The release response could not be confirmed. Check saved offer and mail status before retrying.')
  return { message: response.value.status === 'Pending Approval' ? 'Offer submitted for approval. It has not been reported as emailed.' : `Offer release recorded: ${response.value.status}.${delivery === 'manual' ? ' Manual delivery selected; no email was requested.' : ' Check the mail delivery result; queued does not mean delivered.'} ${response.value.pipelineTransitionMessage || ''}`.trim(), pending: response.value.status === 'Pending Approval' || Boolean(delivery === 'manual' && response.value.pipelineTransitionMessage), patch: { offerId: response.value.id, applicationId: response.value.applicationId } }
}

async function joining(ctx: Ctx, onboarding = false): Promise<InlineWorkflowResult> {
  const source = await read(ctx, 'Checking released letters and employee links', () => getRecruitmentJoiningCandidates(ctx.clientId, onboarding))
  if (!source) return pending('Joining records could not be checked.')
  const all = joiningRecords(source, ctx.clientId)
  const eligible = onboarding ? all.filter(row => releasedForEmployeeMaster(row, ctx.clientId)) : releasedJoiningRecords(all)
  if (!eligible.length) return pending(onboarding ? 'No released records are waiting for Employee Master import.' : 'No released offers are waiting for acceptance.')
  const mode = await ask<string>(ctx, { kind: 'choice', title: onboarding ? 'Import one person or a group into Employee Master?' : 'Record acceptance for one person or a group?', choices: [{ value: 'single', label: 'One person' }, { value: 'bulk', label: 'Select several people' }, ...(onboarding ? [{ value: 'all', label: 'Review all ready records' }] : [])] })
  const choices = eligible.map(row => ({ value: row.id, label: `${row.candidateName} · ${row.candidateCode} · ${row.sourceType} · ${row.positionTitle}`, description: row.issue || row.jobLocation }))
  let selected: string[] = []
  for (;;) {
    selected = mode === 'single' ? [await ask<string>(ctx, { kind: 'choice', title: 'Which person?', choices, initialValue: selected[0] })] : await ask<string[]>(ctx, { kind: 'multi', title: onboarding ? 'Which released records should we import?' : 'Which people have actually accepted their offers?', choices, initialValue: selected.length ? selected : mode === 'all' ? eligible.map(row => row.id) : [] })
    const chosen = eligible.filter(row => selected.includes(row.id))
    const confirmed = await review(ctx, onboarding ? 'Review the actual Employee Master import' : 'Confirm that these people accepted their offers', chosen.map(row => ({ label: `${row.candidateName} · ${row.candidateCode}`, value: { Source: row.id, Joining: row.proposedJoiningDate, 'Annual CTC': row.offeredCtc, Location: row.jobLocation, Review: row.issue, 'Acceptance recorded': row.acceptanceRecorded } })), onboarding ? 'Import reviewed people' : 'Record selected acceptances')
    if (!confirmed) continue
    const selection = onboarding
      ? { clientId: ctx.clientId, offerIds: chosen.filter(row => row.sourceType === 'Offer').map(row => row.offerId), rosterRowIds: chosen.filter(row => row.sourceType === 'Roster').map(row => row.rosterRowId || row.sourceId), importReleasedForEss: true }
      : joiningAcceptanceSelection(eligible, selected, eligible.map(row => row.id), ctx.clientId)
    if (!selection.offerIds.length && !selection.rosterRowIds?.length) return pending('No eligible records selected. Nothing changed.')
    if (onboarding) {
      const response = await write(ctx, 'Importing through the existing joining review', () => importRecruitmentJoiningCandidates(selection))
      if (!response?.value) return pending('The Employee Master import response could not be confirmed. Check existing employee links before retrying.')
      const result = response.value
      result.items.forEach(row => ctx.say(`${row.candidateName}: ${row.status}${row.employeeCode ? ` · ${row.employeeCode}` : ''} · ${row.message}`, row.status === 'Review' ? 'error' : 'info'))
      return { message: `${result.imported} imported · ${result.alreadyImported} already imported · ${result.review} need review. Acceptance remains exactly as recorded.`, pending: result.review > 0 || result.items.length !== chosen.length }
    }
    const response = await write(ctx, 'Recording selected offer acceptances', () => acceptRecruitmentJoiningOffers(selection))
    if (!response?.value) return pending('Acceptance could not be confirmed. Check the saved status before retrying.')
    const result = response.value
    result.items.forEach(row => ctx.say(`${row.candidateName}: ${row.status} · ${row.message}`, row.status === 'Review' ? 'error' : 'info'))
    const single = chosen.length === 1 ? chosen[0] : null
    return { message: `${result.accepted} accepted · ${result.alreadyAccepted} already accepted · ${result.review} need review.`, pending: result.review > 0 || result.items.length !== chosen.length, patch: single ? { ...(single.sourceType === 'Offer' ? { offerId: single.offerId, applicationId: single.applicationId, candidateId: single.candidateId } : { rosterId: single.rosterRowId || single.sourceId }) } : { offerId: undefined, applicationId: undefined, candidateId: undefined, rosterId: undefined } }
  }
}

async function onboarding(ctx: Ctx): Promise<InlineWorkflowResult> {
  const source = await applications(ctx)
  if (!source) return pending('Applications could not be checked.')
  const application = await select(ctx, 'Which accepted application should become an employee?', source.filter(row => row.currentStage === 'Offer Accepted' && !row.joinedEmployeeId), applicationLabel, ctx.context.applicationId)
  if (!application) return pending('No eligible accepted application selected.')
  const detail = await read(ctx, 'Checking the candidate, accepted offer and checklist', () => getJsonResult<RecruitmentCandidateDetail | null>(`/api/recruitment/candidates/${application.candidateId}`, null, { loader: false, toast: false }))
  if (!detail || !detail.applications.some(row => row.id === application.id && row.clientId === ctx.clientId)) return pending('The candidate application could not be verified in this client.')
  const workLocations = await read(ctx, 'Checking existing work locations', () => getJsonResult<WorkLocation[]>('/api/work-locations', [], { loader: false, toast: false }))
  if (!workLocations) return pending('Work locations could not be checked.')
  const locations = workLocations.filter(row => row.clientId === ctx.clientId && row.isActive)
  const offer = detail.offers.find(row => row.clientId === ctx.clientId && row.applicationId === application.id && row.status === 'Accepted')
  let data: ConvertCandidateToEmployeeRequest = { employeeCode: '', dateOfJoining: offer?.proposedJoiningDate?.slice(0, 10) || '', workEmail: detail.candidate.email || application.candidateEmail || '', gender: '', department: '', designation: application.positionTitle, grade: '', workLocationId: 0, reportingManagerId: 0, reportingManagerUserId: null, portalAccess: true, salaryStructureId: '', annualCtc: offer?.offeredCtc || 0 }
  for (;;) {
    // A changed field always requires a fresh identity decision; never retain a prior link choice.
    data.existingEmployeeId = null
    data.employeeCode = await text(ctx, 'What employee code should be used?', data.employeeCode, true, 100)
    data.dateOfJoining = await date(ctx, 'What is the employee joining date?', data.dateOfJoining)
    data.workEmail = await text(ctx, 'What is the work email? You can skip this if it is not available.', data.workEmail, false, 254)
    const gender = await ask<string>(ctx, { kind: 'choice', title: 'What is the employee gender?', choices: [{ value: 'unspecified', label: 'Not specified' }, ...['Male', 'Female', 'Other'].map(value => ({ value, label: value }))], initialValue: data.gender || 'unspecified' })
    data.gender = gender === 'unspecified' ? '' : gender
    data.department = await text(ctx, 'Which department? You can skip this.', data.department, false, 200)
    data.designation = await text(ctx, 'What is the designation?', data.designation, true, 200)
    data.grade = await text(ctx, 'Which grade? You can skip this.', data.grade, false, 100)
    data.workLocationId = await ask<number>(ctx, { kind: 'choice', title: 'Which existing work location?', choices: [{ value: 0, label: 'Not assigned' }, ...locations.map(row => ({ value: row.id, label: row.name }))], initialValue: data.workLocationId })
    data.annualCtc = await number(ctx, 'What is the annual CTC?', data.annualCtc)
    data.portalAccess = await ask<string>(ctx, { kind: 'choice', title: 'Should this employee have portal access?', choices: [{ value: 'yes', label: 'Enable portal access' }, { value: 'no', label: 'Keep portal access disabled' }], initialValue: data.portalAccess ? 'yes' : 'no' }) === 'yes'
    let preview = await read(ctx, 'Running the existing employee identity and conversion preview', () => previewEmployeeConversion(application.id, data))
    if (!preview) return pending('The employee identity preview could not be checked. No employee created.')
    if (preview.identity.blockingReasons.length) {
      ctx.say(preview.identity.blockingReasons.join('\n'), 'error')
      const next = await ask<string>(ctx, { kind: 'choice', title: 'These identity checks need a correction before conversion.', choices: [{ value: 'edit', label: 'Edit these employee details' }, { value: 'pause', label: 'Keep answers for review' }] })
      if (next === 'edit') continue
      return pending('Employee identity needs review. No employee created.')
    }
    if (preview.identity.matchedEmployeeId && data.existingEmployeeId !== preview.identity.matchedEmployeeId) {
      const next = await ask<string>(ctx, { kind: 'choice', title: `A matching employee exists: ${preview.identity.matchedEmployeeName || ''} · ${preview.identity.matchedEmployeeCode || ''}.`, description: preview.identity.matchReasons.join('; '), choices: [{ value: 'link', label: 'Review linking to this existing employee' }, { value: 'edit', label: 'Edit the employee details' }] })
      if (next === 'edit') { data = { ...data, existingEmployeeId: null }; continue }
      data = { ...data, existingEmployeeId: preview.identity.matchedEmployeeId, employeeCode: preview.identity.matchedEmployeeCode || data.employeeCode }
      preview = await read(ctx, 'Rechecking the selected existing employee link', () => previewEmployeeConversion(application.id, data))
      if (!preview || preview.identity.blockingReasons.length) return pending('The existing employee link could not be confirmed. No employee changed.')
    }
    if (!await review(ctx, data.existingEmployeeId ? 'Review this existing employee link' : 'Review the new employee before onboarding', [...rowsOf(data), ...preview.identity.changes.map(row => ({ label: row.label, value: `${row.oldValue || 'Blank'} → ${row.newValue || 'Blank'}` })), ...preview.customFields.map(row => ({ label: row.label, value: `${row.oldValue || 'Blank'} → ${row.newValue || 'Blank'}` }))], data.existingEmployeeId ? 'Link this employee' : 'Create this employee')) continue
    const response = await write(ctx, 'Saving through the existing employee conversion', () => convertCandidateToEmployee(application.id, data))
    if (!response?.value?.id) return pending('Employee conversion could not be confirmed. Check the application link before retrying.')
    return { message: `Employee ${response.value.employeeCode || response.value.id} onboarded and linked to this application.`, patch: { applicationId: application.id, candidateId: application.candidateId, positionId: application.positionId, offerId: offer?.id } }
  }
}

async function documents(ctx: Ctx): Promise<InlineWorkflowResult> {
  const source = await applications(ctx)
  if (!source) return pending('Applications could not be checked.')
  const app = await select(ctx, 'Whose joining documents shall we review?', source, applicationLabel, ctx.context.applicationId)
  if (!app) return pending('No candidate selected.')
  let changed = 0
  for (;;) {
    // One owner asks the retry question after the batch. Parallel failed reads must never
    // replace each other's pending single-question resolver.
    const evidence = await read(ctx, 'Checking the current candidate document and checklist evidence', async () => {
      const [detail, files, groups, joiningFields] = await Promise.all([
        getJsonResult<RecruitmentCandidateDetail | null>(`/api/recruitment/candidates/${app.candidateId}`, null, { loader: false, toast: false }),
        getEntityAttachmentsResult('CANDIDATE', app.candidateId),
        Promise.all(['CANDIDATE_APPLICATION', 'EMPLOYEE_REFERRAL', 'PRE_ONBOARDING'].map(form => getEffectiveAttachmentConfigurationsResult(ctx.clientId, 'RECRUITMENT', form))),
        getJsonResult<AttachmentFieldConfiguration[]>(`/api/attachments/joining-document-configurations?clientId=${ctx.clientId}`, [], { loader: false, toast: false }),
      ])
      const failure = [detail, files, ...groups, joiningFields].find(result => !result.ok)
      if (failure) return { ok: false, error: failure.error || 'The current document evidence could not be checked.' }
      return { ok: true, data: { detail: detail.data, files: files.data, groups: groups.map(result => result.data), joiningFields: joiningFields.data } }
    })
    if (!evidence?.detail || !evidence.detail.applications.some(row => row.id === app.id && row.clientId === ctx.clientId)) return pending('Document evidence could not be verified. No further document changes made.')
    const { detail, files, groups, joiningFields } = evidence
    const current = files.filter(row => row.entityId === app.candidateId && !row.isDeleted && row.isCurrent !== false)
    const base = [...new Map(groups.flatMap(group => group || []).filter(row => row.isActive && [0, ctx.clientId].includes(row.clientId)).map(row => [row.id, row])).values()]
    const merged = candidateAttachmentConfigurations(base, joiningFields, current, ctx.clientId)
    const documentGroups = candidateDocumentGroups(merged.configurations, current)
    const fields = documentGroups.map(group => group.field)
    const checklist = detail.checklist.filter(row => row.applicationId === app.id)
    const missing = documentGroups.filter(group => group.missing)
    const unverified = documentGroups.flatMap(group => group.field.requiresVerification ? group.files.filter(file => !['Verified', 'Rejected'].includes(file.verificationStatus)) : [])
    const incomplete = checklist.filter(row => row.mandatory && row.status !== 'Completed')
    const action = await ask<string>(ctx, { kind: 'choice', title: `${app.candidateName}: ${current.length} documents · ${missing.length} required uploads missing · ${incomplete.length} mandatory checklist items pending.`, description: current.map(row => `${row.fieldLabel}: ${row.originalFileName} (${row.verificationStatus})`).join('\n'), choices: [{ value: 'upload', label: 'Upload or replace a document' }, ...(permitted(ctx, 'attachment.recruitment.verify', 'recruitment.manage', 'security.manage') && current.length ? [{ value: 'verify', label: 'Review a document verification decision' }] : []), ...(checklist.some(row => row.status !== 'Completed') ? [{ value: 'checklist', label: 'Review a checklist item' }] : []), { value: 'finish', label: 'Finish this document review' }] })
    if (action === 'finish') return { message: `${changed} document/checklist change(s) recorded. ${missing.length} required uploads, ${unverified.length} verification decisions and ${incomplete.length} mandatory checklist items remain.`, pending: missing.length > 0 || unverified.length > 0 || incomplete.length > 0, patch: { candidateId: app.candidateId, applicationId: app.id, positionId: app.positionId } }
    if (action === 'upload') {
      const field = await select(ctx, 'Which configured document?', fields.filter(row => !merged.supplementalIds.has(row.id)), row => `${row.fieldLabel}${row.isRequired ? ' · required' : ' · optional'}`)
      if (!field) continue
      let extensions: string[] = []
      try { extensions = JSON.parse(field.allowedExtensionsJson || '[]') } catch { /* Server remains the authority. */ }
      const file = await ask<File>(ctx, { kind: 'file', title: `Choose the ${field.fieldLabel} file.`, accept: extensions.map(value => value.startsWith('.') ? value : `.${value}`).join(',') })
      const error = attachmentUploadSizeError(field, file, current)
      if (error) { ctx.say(error, 'error'); continue }
      if (field.allowMultiple && field.maximumFileCount > 0 && current.filter(row => row.fieldConfigurationId === field.id).length >= field.maximumFileCount) { ctx.say('This document already has the maximum configured file count.', 'error'); continue }
      const metadata = { documentNumber: field.requiresDocumentNumber ? await text(ctx, 'What is the document number?', '', true, 200) : '', issueDate: field.requiresIssueDate ? await date(ctx, 'What is the document issue date?') : '', expiryDate: field.requiresExpiryDate ? await date(ctx, 'What is the document expiry date?') : '' }
      if (!await review(ctx, 'Review the candidate document upload', rowsOf({ Candidate: app.candidateName, Document: field.fieldLabel, File: file.name, ...metadata }), 'Upload document')) continue
      const upload = field.attributeCode.toUpperCase() === 'RESUME'
        ? await write(ctx, 'Uploading the resume through the existing recruitment parser', () => uploadCandidateResume(app.candidateId, field.id, file, { ...metadata, applicationId: app.id }, () => {}))
        : await write(ctx, 'Uploading the candidate document', () => uploadEntityAttachment(field.id, 'CANDIDATE', app.candidateId, file, metadata, () => {}))
      if (!upload) return pending('Document upload could not be confirmed. Check the current document version before retrying.')
      changed++; continue
    }
    if (action === 'verify') {
      const file = await select(ctx, 'Which uploaded document should be reviewed?', current, row => `${row.fieldLabel} · ${row.originalFileName} · ${row.verificationStatus}`)
      if (!file) continue
      const decision = await ask<string>(ctx, { kind: 'choice', title: `What is your verification decision for ${file.originalFileName}?`, description: `Document number: ${file.documentNumber || 'Not entered'} · Issue: ${file.issueDate || 'Not entered'} · Expiry: ${file.expiryDate || 'Not entered'}`, choices: [{ value: 'verify', label: 'I reviewed the document: verify it' }, { value: 'reject', label: 'Reject with a reason' }, { value: 'back', label: 'Leave unchanged' }] })
      if (decision === 'back') continue
      const reason = decision === 'reject' ? await text(ctx, 'Why is this document rejected?') : ''
      if (!await review(ctx, 'Confirm this document verification decision', rowsOf({ Candidate: app.candidateName, File: file.originalFileName, Decision: decision, Reason: reason }), decision === 'verify' ? 'Verify this document' : 'Reject this document')) continue
      const response = await write(ctx, 'Recording document verification', () => decision === 'verify' ? verifyEntityAttachment(file.publicId) : rejectEntityAttachment(file.publicId, reason))
      if (!response) return pending('The verification response could not be confirmed. Check the saved document status.')
      changed++; continue
    }
    const item = await select(ctx, 'Which checklist item?', checklist.filter(row => row.status !== 'Completed'), row => `${row.checklistName} · ${row.mandatory ? 'Mandatory' : 'Optional'} · ${row.status}`)
    if (!item) continue
    let attachment: EntityAttachment | null = null
    if (item.attachmentAttributeId) {
      attachment = await select(ctx, 'Which supporting document completes this item?', current.filter(row => row.attachmentAttributeId === item.attachmentAttributeId && row.verificationStatus !== 'Rejected' && (!item.requiresVerification || row.verificationStatus === 'Verified')), row => `${row.originalFileName} · ${row.verificationStatus}`)
      if (!attachment) { ctx.say('Upload and, where required, verify the matching document first.', 'error'); continue }
    }
    if (!await review(ctx, 'Confirm the checklist evidence', rowsOf({ Candidate: app.candidateName, Item: item.checklistName, Evidence: attachment?.originalFileName || 'Reviewed checklist item' }), 'Complete this checklist item')) continue
    const response = await write(ctx, 'Saving the existing candidate checklist', () => completeCandidateChecklistItem(app.id, item.id, attachment?.publicId))
    if (!response) return pending('Checklist completion could not be confirmed. Check its saved status.')
    changed++
  }
}

async function bulkExchange(ctx: Ctx, update: boolean): Promise<InlineWorkflowResult> {
  let templates = await read(ctx, 'Checking existing offer document templates', () => getDocumentTemplates(ctx.clientId))
  if (!templates) return pending('Document templates could not be checked.')
  if (!templates.length) {
    if (!await review(ctx, 'Prepare the default offer document template for this client?', [{ label: 'Client', value: ctx.clientId }], 'Prepare default template')) return pending('The client has no document template. Nothing imported.')
    const prepared = await write(ctx, 'Preparing the existing default document template', () => prepareDocumentTemplates(ctx.clientId, String(ctx.user?.id || 'agentic')))
    if (!prepared?.value) return pending('Document template preparation could not be confirmed.')
    templates = prepared.value
  }
  const template = await select(ctx, 'Which offer document template applies to this employee list?', templates.filter(row => row.clientId === ctx.clientId || row.clientId === 0), row => row.templateName)
  if (!template) return pending('No document template selected.')
  const sourceGroup = await text(ctx, 'Which import batch name should identify this list? You can leave this blank.', '', false, 200)
  const settings: RosterExchangeSettings = { clientId: ctx.clientId, templateId: template.id, sourceGroup, mode: update ? 'Update' : 'Insert', sourceRows: [], previewToken: '' }
  const schema = await read(ctx, 'Reading the current standard import columns and revision rules', () => getStandardRosterTemplate(settings))
  if (!schema || schema.clientId !== ctx.clientId || schema.templateId !== template.id) return pending('The current standard import schema could not be verified. Nothing imported.')
  const templateAction = await ask<string>(ctx, { kind: 'choice', title: 'Do you have the employee-list file, or need its standard template first?', choices: [{ value: 'upload', label: 'I have a file to upload' }, { value: 'download', label: update ? 'Download the current list with revision references' : 'Download the blank import template' }] })
  if (templateAction === 'download') { live(ctx); downloadStandardRosterTemplate(schema, settings.mode); ctx.say('The standard workbook was downloaded. Edit its values and choose that file below; keep identity and revision references.') }
  const file = await ask<File>(ctx, { kind: 'file', title: update ? 'Upload the corrected employee-list Excel or CSV.' : 'Upload the new employee-list Excel or CSV.', description: update ? 'Use the exported version where possible. Keep its Profile Code and hidden revision column so updates can be checked.' : 'The existing preview will check required fields and possible identity matches.', accept: '.xlsx,.csv' })
  const sheets = await read(ctx, 'Reading the workbook with the existing upload parser', async () => ({ ok: true, data: await parseImportSourceSheets(file) }))
  if (!sheets?.length) return pending('No usable sheet was found in this file.')
  const sheetName = await ask<string>(ctx, { kind: 'choice', title: 'Which sheet contains the employee list?', choices: sheets.map(sheet => ({ value: sheet.name, label: sheet.name })) })
  const sheet = sheets.find(sheet => sheet.name === sheetName)!
  const headerRow = await ask<number>(ctx, { kind: 'choice', title: 'Which row contains the column names?', choices: sheet.rows.slice(0, 100).map(row => ({ value: row.rowNumber, label: `Row ${row.rowNumber} · ${row.values.filter(Boolean).slice(0, 5).join(' | ')}` })) })
  const parsed = selectImportHeader(sheet, headerRow)
  const reference = parsed.headers.find(header => header.startsWith('__FREVO_TEMPLATE__:'))
  if (reference) {
    try {
      const original = JSON.parse(reference.slice('__FREVO_TEMPLATE__:'.length)) as { clientId?: number; templateId?: number; version?: string }
      if (original.clientId !== ctx.clientId || original.templateId !== template.id || original.version !== schema.version)
        return pending('This exported workbook belongs to a different client, template or schema version. Download the selected client’s current workbook; no rows imported.')
    } catch { return pending('The exported workbook reference is invalid. Download a fresh standard workbook; no rows imported.') }
  }
  const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '')
  const mapping: Record<string, number> = {}
  const used = new Set<number>()
  for (const column of schema.columns) {
    const index = parsed.headers.findIndex(header => normalize(header) === normalize(column.header) || normalize(header) === normalize(column.key))
    if (index >= 0 && !used.has(index)) { mapping[column.key] = index; used.add(index) }
  }
  const choice = await ask<string>(ctx, { kind: 'review', title: 'Review the detected column mapping', description: 'Blank values and explicit zeroes are kept. Unknown or ambiguous columns are never guessed.', rows: schema.columns.map(column => ({ label: column.header, value: mapping[column.key] === undefined ? 'Not mapped' : parsed.headers[mapping[column.key]] })), choices: [{ value: 'use', label: 'Use these matched columns' }, { value: 'map', label: 'Choose columns one by one' }] })
  if (choice === 'map') {
    used.clear()
    for (const column of schema.columns) {
      const index = await ask<number>(ctx, { kind: 'choice', title: `Which source column maps to ${column.header}?`, description: column.description, choices: [{ value: -1, label: 'Leave unmapped' }, ...parsed.headers.flatMap((header, index) => used.has(index) ? [] : [{ value: index, label: `${header || 'Unnamed column'} · column ${index + 1}` }])], initialValue: mapping[column.key] ?? -1 })
      if (index < 0) delete mapping[column.key]
      else { mapping[column.key] = index; used.add(index) }
    }
  }
  if (!Object.keys(mapping).length) return pending('No columns are mapped. Nothing imported.')
  const mappedRows = parsed.rows.filter(row => row.some(value => value.trim())).map(row => Object.fromEntries(schema.columns.map(column => [column.key, mapping[column.key] === undefined ? '' : row[mapping[column.key]] ?? ''])))
  const mapped = new File([buildXlsxBlob(standardRosterSheets({ ...schema, rows: mappedRows }, 'Update'))], `${file.name.replace(/\.[^.]+$/, '')}-mapped.xlsx`, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const preview = await read(ctx, 'Running the existing identity, required-field and revision preview', async () => ({ ok: true, data: await uploadStandardRoster<RosterExchangePreview>('preview', mapped, settings) }))
  if (!preview?.previewToken) return pending('The standard import preview could not be checked. Nothing imported.')
  const eligible = preview.rows.filter(row => update ? row.action === 'Update' : row.action === 'Insert')
  ctx.say(`${preview.rows.length} rows checked: ${eligible.length} can ${update ? 'update' : 'insert'}. Other rows remain unchanged or need review.`)
  await ask<string>(ctx, { kind: 'review', title: 'Review every parsed row and its identity decision', rows: preview.rows.map(row => ({ label: `Row ${row.sourceRow} · ${row.employeeName || row.profileCode || 'Unnamed'}`, value: { Action: row.action, 'Profile code': row.profileCode, 'Employee code': row.employeeCode, Reason: row.reason, Changes: row.changedFields, Values: row.values } })), choices: [{ value: 'reviewed', label: 'I have reviewed these row decisions' }] })
  if (!eligible.length) return pending('No eligible changed rows are ready. Identity or revision issues remain available in this review.')
  let selected: number[] = eligible.map(row => row.sourceRow)
  for (;;) {
    selected = await ask<number[]>(ctx, { kind: 'multi', title: `Which reviewed rows should ${update ? 'update existing records' : 'be inserted'}?`, choices: eligible.map(row => ({ value: row.sourceRow, label: `Row ${row.sourceRow} · ${row.employeeName} · ${row.profileCode || row.employeeCode}`, description: row.reason || row.changedFields.join(', ') })), initialValue: selected })
    if (!await review(ctx, 'Confirm the selected employee-list changes', eligible.filter(row => selected.includes(row.sourceRow)).map(row => ({ label: `${row.employeeName} · row ${row.sourceRow}`, value: { Action: row.action, Changes: row.changedFields, Reason: row.reason } })), update ? 'Update these reviewed rows' : 'Import these reviewed rows')) continue
    const response = await write(ctx, 'Saving the reviewed employee list', async () => ({ ok: true, data: await uploadStandardRoster<RosterExchangeResult>('import', mapped, { ...settings, sourceRows: selected, previewToken: preview.previewToken }) }))
    if (!response?.value) return pending('The import response could not be confirmed. Check saved records before re-uploading.')
    const result = response.value
    result.items.filter(row => row.reason).forEach(row => ctx.say(`Row ${row.sourceRow} · ${row.employeeName}: ${row.action} · ${row.reason}`))
    return { message: `${result.inserted} inserted · ${result.updated} updated · ${result.unchanged} unchanged · ${result.skipped} skipped.`, pending: result.skipped > 0 || result.items.some(row => row.action === 'Skip'), patch: { rosterId: result.savedRosterIds?.length === 1 ? result.savedRosterIds[0] : undefined, candidateId: undefined, applicationId: undefined, offerId: undefined } }
  }
}

async function bulkRelease(ctx: Ctx): Promise<InlineWorkflowResult> {
  const rows = await read(ctx, 'Checking current employee-list letters', () => getDocumentRoster(ctx.clientId))
  if (!rows) return pending('Employee-list letters could not be checked.')
  const allowed = rows.filter(row => row.clientId === ctx.clientId)
  if (!allowed.length) return pending('This client has no employee-list letters.')
  const selected = await ask<number[]>(ctx, { kind: 'multi', title: 'Which employee-list letters shall we review?', description: 'Select up to 200 letters. Each current revision is checked before release.', choices: allowed.map(row => ({ value: row.id, label: `${row.candidateName} · ${row.candidateCode} · ${row.workLocation}`, description: row.documentIssues.join('; ') })), initialValue: ctx.context.rosterId ? [ctx.context.rosterId] : [] })
  if (selected.length > 200) return pending('Select no more than 200 letters in one release.')
  const action = await ask<string>(ctx, { kind: 'choice', title: 'Release and download these letters, or email letters that are already released?', choices: [{ value: 'release', label: 'Release and download letters' }, { value: 'email', label: 'Review and email released letters' }] })
  if (action === 'email') return bulkMail(ctx, selected)
  const asset = await read(ctx, 'Checking the saved client signature and stamp', () => getRosterSigningAsset(ctx.clientId))
  if (!asset) return pending('The signature configuration could not be checked.')
  let available = asset.available
  if (permitted(ctx, 'settings.manage', 'recruitment.manage', 'recruitment.offer.manage')) {
    const mode = await ask<string>(ctx, { kind: 'choice', title: 'Which signature should these letters use?', choices: [{ value: 'plain', label: 'Release plain letters' }, ...(available ? [{ value: 'saved', label: `Use saved signature · ${asset.fileName}` }] : []), { value: 'upload', label: 'Upload a client signature and stamp' }] })
    if (mode === 'upload') {
      const file = await ask<File>(ctx, { kind: 'file', title: 'Choose the combined signature and stamp image.', accept: '.png,.jpg,.jpeg' })
      const invalid = signingAssetFileError(file)
      if (invalid) return pending(invalid)
      if (!await review(ctx, 'Save this signature for the selected client?', rowsOf({ Client: ctx.clientId, File: file.name }), 'Save client signature')) return pending('Signature upload paused. No letters released.')
      const saved = await write(ctx, 'Saving the client signature and stamp', async () => ({ ok: true, data: await uploadRosterSigningAsset(ctx.clientId, file) }))
      if (!saved?.value?.available) return pending('The signature save could not be confirmed.')
      available = true
    }
    if (mode === 'plain') available = false
  } else if (available) available = await ask<string>(ctx, { kind: 'choice', title: 'Apply the saved client signature?', choices: [{ value: 'yes', label: 'Use saved signature' }, { value: 'no', label: 'Release plain letters' }] }) === 'yes'
  const revisions = Object.fromEntries(allowed.filter(row => selected.includes(row.id)).map(row => [String(row.id), row.revision]))
  const checked = await read(ctx, 'Checking the current letter content and exact revisions', () => preflightRosterLetters(ctx.clientId, selected, available, revisions))
  if (!checked || !checked.canRelease || checked.issues.length || checked.items.length !== selected.length || checked.items.some(row => !selected.includes(row.rosterId) || !row.ready || row.revision !== revisions[String(row.rosterId)] || row.issues.length)) {
    if (checked) { checked.issues.forEach(issue => ctx.say(issue, 'error')); checked.items.filter(row => !row.ready).forEach(row => ctx.say(`${row.profileCode}: ${row.issues.join('; ')}`, 'error')) }
    return pending('The existing letter preflight requires corrections. No letters released.')
  }
  if (!await review(ctx, 'Release these checked letters now?', checked.items.map(row => ({ label: row.profileCode, value: { Template: row.templateName, Revision: row.revision, Signature: available } })), 'Release and download letters')) return pending('Letter release paused. No letters released.')
  const response = await write(ctx, 'Releasing and downloading the checked letters', async () => { await releaseRosterLetters(ctx.clientId, selected, available, revisions); return { ok: true, data: { count: selected.length } } })
  return response ? { message: `${selected.length} letters released and downloaded. Email remains a separate explicit send.`, patch: { rosterId: selected.length === 1 ? selected[0] : undefined } } : pending('The release response could not be confirmed. Check saved releases before retrying.')
}

async function bulkMail(ctx: Ctx, ids: number[]): Promise<InlineWorkflowResult> {
  const preview = await read(ctx, 'Checking recipients and immutable released letter versions', () => previewOfferMail(ctx.clientId, ids))
  if (!preview || preview.items.length !== ids.length || preview.items.some(row => !ids.includes(row.rosterId))) return pending('The mail recipient preview could not be verified. No email sent.')
  const ready = preview.items.filter(row => row.status === 'Ready' && row.releaseId && row.email)
  preview.items.filter(row => row.status !== 'Ready').forEach(row => ctx.say(`${row.candidateName}: ${row.status} · ${row.message}`, row.status === 'Skipped' ? 'info' : 'error'))
  if (!ready.length) return pending('No released letters are ready to email. Check recipient and release details.')
  const selection = await ask<number[]>(ctx, { kind: 'multi', title: 'Which ready recipients should receive their released offer?', choices: ready.map(row => ({ value: row.rosterId, label: `${row.candidateName} · ${row.email}`, description: `Released version ${row.releaseId}` })), initialValue: ready.map(row => row.rosterId) })
  const requested = await documentRequests(ctx)
  if (!requested) return pending('Document request review is incomplete. No email sent.')
  const requests = requested.selections
  const compose = await composeMail(ctx)
  if (!compose) return pending('Email composition is incomplete. No email sent.')
  const items = ready.filter(row => selection.includes(row.rosterId))
  if (!await review(ctx, 'Review the bulk offer emails', [...items.map(row => ({ label: row.candidateName, value: { Recipient: row.email, 'Released letter version': row.releaseId } })), ...rowsOf({ Documents: requested.review, Email: compose })], 'Queue these offer emails')) return pending('Email send paused. Nothing queued.')
  const requestId = crypto.randomUUID()
  const response = await write(ctx, 'Queuing the reviewed offer emails', () => sendOfferMail(ctx.clientId, selection, requestId, items, false, requests, compose))
  if (!response?.value) return pending(`The mail queue response could not be confirmed. Check existing mail jobs before sending again. Request: ${requestId}.`)
  const job = response.value
  return { message: `Offer mail job ${job.id} recorded for ${items.length} recipients. Check its delivery results; queued does not mean delivered.`, pending: true }
}

async function approvals(ctx: Ctx): Promise<InlineWorkflowResult> {
  const tasks = await read(ctx, 'Checking recruitment approvals assigned to you', () => getJsonResult<WorkflowTask[]>('/api/workflows/tasks/pending', [], { loader: false, toast: false }))
  if (!tasks) return pending('Assigned workflow tasks could not be checked.')
  const reads = new Map<string, Promise<Array<{ id: number; clientId: number }>>>()
  const listOwner = async (path: string, id: number) => {
    if (!reads.has(path)) reads.set(path, getJsonResult<Array<{ id: number; clientId: number }>>(path, [], { loader: false, toast: false }).then(result => result.ok ? result.data : []))
    return (await reads.get(path))?.find(row => row.id === id)?.clientId || null
  }
  const scoped = await scopedWorkflowTasks(tasks, { clientId: ctx.clientId, recruitmentOnly: true }, async task => {
    if (task.resourceType === 'RecruitmentJobDescription') {
      const result = await getJsonResult<{ clientId: number } | null>(`/api/workflows/tasks/${task.id}/recruitment-job-description`, null, { loader: false, toast: false })
      return result.ok ? result.data?.clientId || null : null
    }
    const hiringCaseId = workflowPayloadId(task, 'hiringCaseId')
    if (hiringCaseId) { const result = await getJsonResult<{ clientId: number } | null>(`/api/recruitment/hiring-cases/${hiringCaseId}`, null, { loader: false, toast: false }); return result.ok ? result.data?.clientId || null : null }
    const requisitionId = workflowPayloadId(task, 'requisitionId') || (['RecruitmentRequisition', 'RecruitmentBudget'].includes(task.resourceType) && /^\d+$/.test(task.resourceId) ? Number(task.resourceId) : 0)
    if (requisitionId) return listOwner(`/api/recruitment/requisitions?clientId=${ctx.clientId}`, requisitionId)
    const applicationId = workflowPayloadId(task, 'applicationId')
    if (applicationId) return listOwner(`/api/recruitment/applications?clientId=${ctx.clientId}`, applicationId)
    if (task.resourceType === 'RecruitmentInterview' && /^\d+$/.test(task.resourceId)) return listOwner('/api/recruitment/interviews', Number(task.resourceId))
    return null
  })
  live(ctx)
  let available = scoped.rows
  if (scoped.unscopedCount) {
    const scope = await ask<string>(ctx, { kind: 'choice', title: `${scoped.unscopedCount} assigned recruitment task(s) have no confirmed client.`, description: 'They stay outside this client list. You can explicitly review all recruitment approvals assigned to you, across clients.', choices: [{ value: 'client', label: 'Keep selected-client approvals only' }, { value: 'all', label: 'Review all recruitment approvals assigned to me' }], initialValue: 'client' })
    if (scope === 'all') available = (await scopedWorkflowTasks(tasks, { recruitmentOnly: true })).rows
  }
  const task = await select(ctx, 'Which assigned approval should we review?', available, row => `${row.stageName} · ${row.resourceType} #${row.resourceId} · ${row.clientId ? `Client ${row.clientId}` : 'Client ownership unavailable'}`)
  if (!task) return pending('No assigned approval selected.')
  let evidence: unknown = workflowPayload(task)
  if (task.resourceType === 'RecruitmentJobDescription') {
    evidence = await read(ctx, 'Reading the exact JD snapshot attached to this approval', () => getJsonResult<unknown>(`/api/workflows/tasks/${task.id}/recruitment-job-description`, null, { loader: false, toast: false }))
    if (!evidence) return pending('The JD approval evidence could not be read. No approval recorded.')
  }
  for (;;) {
    await ask<string>(ctx, { kind: 'review', title: 'Review the existing approval evidence', description: 'Your configured assigned-approver and transition checks still apply.', rows: [...rowsOf({ Stage: task.stageName, Resource: `${task.resourceType} #${task.resourceId}`, 'Task client': task.clientId || 'Unconfirmed', 'Created at': task.createdAt }), { label: 'Saved evidence', value: evidence }], choices: [{ value: 'reviewed', label: 'I reviewed this approval evidence' }] })
    const action = await ask<string>(ctx, { kind: 'choice', title: 'What should happen to this assigned approval?', choices: [{ value: 'Approved', label: 'Approve' }, { value: 'Sent Back', label: 'Send back for correction' }, { value: 'Rejected', label: 'Reject' }] })
    const comment = await text(ctx, action === 'Approved' ? 'Any approval remarks? You can skip this.' : 'What is the reason for this decision?', '', action !== 'Approved')
    if (!await review(ctx, 'Confirm the assigned workflow decision', rowsOf({ Task: task.id, Stage: task.stageName, Resource: `${task.resourceType} #${task.resourceId}`, Decision: action, Remarks: comment }), `${action === 'Approved' ? 'Approve' : action === 'Rejected' ? 'Reject' : 'Send back'} this task`)) continue
    const result = await write(ctx, 'Recording your assigned workflow decision', () => postJson(`/api/workflows/tasks/${task.id}/${action}`, { comment: comment.trim() }, null))
    return result ? pending(`Assigned task ${task.id} ${action.toLowerCase()}. Other workflow stages may still be pending.`) : pending('The approval response could not be confirmed. Check the current task status before retrying.')
  }
}

/** Every answer and review stays inside the agent chat; only existing native service operations execute. */
export async function runRecruitmentClosingWorkflow(taskId: RecruitmentAgenticTaskId, ctx: Ctx): Promise<InlineWorkflowResult> {
  live(ctx)
  if (!ctx.clientId || ctx.context.clientId !== ctx.clientId) return pending('Select a client before continuing.')
  if (!availableRecruitmentAgenticTasks(ctx.permissions).some(task => task.id === taskId)) return pending('Your current permissions do not allow this action.')
  switch (taskId) {
    case 'negotiation': return negotiation(ctx)
    case 'offers': return prepareOffer(ctx)
    case 'offer-release': return releaseOffer(ctx)
    case 'final-offer': return releaseOffer(ctx, true)
    case 'documents': return documents(ctx)
    case 'joining': return joining(ctx)
    case 'roster-onboarding': return joining(ctx, true)
    case 'onboarding': return onboarding(ctx)
    case 'bulk-offer-import': return bulkExchange(ctx, false)
    case 'bulk-offer-update': return bulkExchange(ctx, true)
    case 'bulk-offer-release': return bulkRelease(ctx)
    case 'approvals': return approvals(ctx)
    default: return pending('This action belongs to another recruitment workflow.')
  }
}
