import { blankRequest, fromRow, normalize as normalizeRequest, publishedCumulativeSlaDays, addDays } from '../../RecruitmentRequisitionManager'
import { blankDescription, cloneDescription, descriptionSuggestions, mergeDescriptionSuggestions, normalizeDescription, validateDescription } from '../../RecruitmentJobDescriptionManager'
import { getRecruitmentWorkOrders, getRecruitmentWorkOrder, saveRecruitmentWorkOrder, getRecruitmentHiringCases, getRecruitmentHiringCase, getRecruitmentHiringCaseTransitions, advanceRecruitmentHiringCase, getRecruitmentProfileBatches, createRecruitmentProfileBatch, approveRecruitmentProfileBatch, forwardRecruitmentProfileBatch } from '../../../services/recruitmentCaseService'
import { getRecruitmentRequisitions, getRecruitmentRequesters, parseRecruitmentRequestDocument, saveRecruitmentRequisition, submitRecruitmentRequisition, getRecruitmentOpenPositions, getRecruitmentMasterOptions } from '../../../services/recruitmentService'
import { getRecruitmentOrchestrationLookups, getRecruitmentJobDescriptions, getRecruitmentJobDescription, saveRecruitmentJobDescription, approveRecruitmentJobDescriptionDirectly, submitRecruitmentJobDescription, getRecruitmentJobPostings, saveRecruitmentJobPosting, publishRecruitmentJobPosting, assignRecruitmentPipeline } from '../../../services/recruitmentOrchestrationService'
import { getEffectiveAttachmentConfigurationsResult, uploadEntityAttachment } from '../../../services/attachmentService'
import { getWorkLocations, getDropdowns, saveDropdown } from '../../../services/settingsService'
import { getEmployees } from '../../../services/payrollService'
import { getApplications } from '../../../services/recruitmentTalentService'
import { getApplicationDecisionOptions, recordApplicationDecision } from '../../../services/recruitmentApplicationDecisionService'
import { getJsonResult } from '../../../services/apiClient'
import { canEditHiringRequest } from '../../../utils/requisitionAccess'
import { apiUtcDateTimeInput, localDateTimeToApiUtc } from '../../../utils/apiDateTime'
import { recruitmentRequesterOptions, recruitmentRequesterSelection, type RecruitmentRequesterSnapshot } from '../../../utils/recruitmentRequesters'
import { buildRecruitmentRequisitionOptions } from '../../../utils/recruitmentRequisitionOptions'
import { applyRecruitmentRequestDefaults, previewRecruitmentRequisition, type RecruitmentRequestDefaults } from '../../../utils/recruitmentRequestDefaults'
import { requisitionTextErrors, type RequisitionTextLimit } from '../../../services/requisitionTextLimits'
import { jdTextLimits, type JdTextField } from '../../../utils/jdFieldLength'
import type { RecruitmentAgenticTaskId } from '../../../utils/recruitmentAgentic'
import type { RecruitmentRequisition, SaveRecruitmentRequisition } from '../../../types/payroll'
import type { RecruitmentJobDescriptionVersion, SaveRecruitmentJobPosting } from '../../../types/recruitmentOrchestration'
import type { SaveRecruitmentWorkOrder } from '../../../types/recruitmentCases'
import { inlineOperation, inlineRequest, inlineQuestionProblem, type InlineQuestion, type InlineWorkflowContext, type InlineWorkflowResult } from '../inlineWorkflow'
import { runRecruitmentCaseDocumentsWorkflow } from './recruitmentCaseDocumentsWorkflow'

const today = () => new Date().toISOString().slice(0, 10)
const yesNo = [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]
const permitted = (ctx: InlineWorkflowContext, ...codes: string[]) => ctx.permissions.some(code => ['settings.manage', 'recruitment.manage', ...codes].includes(code))
const rowPick = async <T extends { id: number }>(ctx: InlineWorkflowContext, rows: T[], title: string, label: (row: T) => string, preferred?: number) => {
  if (!rows.length) { ctx.say('There are no eligible saved records for this step. Complete the earlier questions or select another record.', 'info'); return null }
  const id = await ctx.ask<number>({ kind: 'choice', title, choices: rows.map(row => ({ value: row.id, label: label(row) })), initialValue: rows.some(row => row.id === preferred) ? preferred : undefined })
  return rows.find(row => row.id === Number(id)) || null
}
type Field = { key: string; label: string; kind?: InlineQuestion['kind']; required?: boolean; min?: number; max?: number; precision?: number; maxLength?: number; choices?: InlineQuestion['choices']; suggestions?: number[]; custom?: boolean; masterType?: string; nativeOptions?: boolean }
const fieldRows = (value: Record<string, unknown>, fields: Field[]) => fields.map(field => ({ label: field.label, value: value[field.key] }))
async function askField(ctx: InlineWorkflowContext, target: Record<string, unknown>, field: Field): Promise<void> {
  const customKey = '__frevo_enter_custom_value__', current = target[field.key]
  const choices = field.choices ? [...field.choices] : undefined
  if (choices && field.nativeOptions && typeof current === 'string' && current.trim() && !choices.some(row => row.value === current)) choices.push({ value: current, label: `${current} · current value` })
  if (choices && field.nativeOptions && field.required !== true && !choices.some(row => row.value === '')) choices.push({ value: '', label: 'None / leave blank' })
  if (choices && field.custom) choices.push({ value: customKey, label: 'Other / enter my own value' })
  let answer = await ctx.ask({ kind: field.kind || 'text', title: field.label, initialValue: current, required: field.required ?? false,
    min: field.min, max: field.max, precision: field.precision, maxLength: field.maxLength || 4000, choices, suggestions: field.suggestions })
  if (answer === customKey) answer = await ctx.ask<string>({ kind: 'text', title: `Enter your own ${field.masterType || field.label.replace(/\?$/, '').toLowerCase()}.`, initialValue: typeof current === 'string' ? current : '', required: true, maxLength: field.maxLength || 4000 })
  if (field.masterType && typeof answer === 'string' && answer.trim() && !field.choices?.some(row => row.value === answer) && ctx.permissions.includes('settings.manage')) {
    const customValue = answer.trim()
    if (await ctx.ask<string>({ kind: 'review', title: `Add this ${field.masterType} to the selected client's masters?`, rows: [{ label: 'Master', value: field.masterType }, { label: 'Value', value: customValue }] }) !== 'confirm') { target[field.key] = customValue; return askField(ctx, target, field) }
    const dropdowns = await getDropdowns()
    const active = dropdowns.find(row => [0, ctx.clientId].includes(row.clientId || 0) && row.isActive && row.type.toLowerCase() === field.masterType!.toLowerCase() && row.value.trim().toLowerCase() === customValue.toLowerCase())
    if (active) { field.choices?.push({ value: active.value, label: active.value }); target[field.key] = active.value; return }
    const match = dropdowns.find(row => row.clientId === ctx.clientId && row.type.toLowerCase() === field.masterType!.toLowerCase() && row.value.trim().toLowerCase() === customValue.toLowerCase())
    const saved = await inlineRequest(ctx, `Saving the ${field.masterType} master value…`, () => saveDropdown(match ? { ...match, value: customValue, isActive: true } : { id: 0, clientId: ctx.clientId, type: field.masterType!, value: customValue, configJson: '', isActive: true }, { toast: false }))
    if (!saved) throw new Error('The master value save could not be confirmed. Your request answers are retained; check the saved master before trying that save again.')
    field.choices?.push({ value: customValue, label: customValue }); answer = customValue
  }
  target[field.key] = field.kind === 'number' && (answer === null || answer === '') ? Number(target[field.key] || 0) : field.kind === 'date' && answer === '' ? null : answer
}
async function editFields(ctx: InlineWorkflowContext, target: Record<string, unknown>, fields: Field[], title: string) {
  for (;;) {
    const review = await ctx.ask<string>({ kind: 'review', title, rows: fieldRows(target, fields) })
    if (review === 'confirm') return
    const field = await ctx.ask<string>({ kind: 'choice', title: 'Which answer would you like to change?', choices: fields.map(item => ({ value: item.key, label: item.label })) })
    const chosen = fields.find(item => item.key === field)
    if (chosen) await askField(ctx, target, chosen)
  }
}
async function attachSource(ctx: InlineWorkflowContext, requisitionId: number, file: File | null) {
  if (!file) return true
  const configurations = await getEffectiveAttachmentConfigurationsResult(ctx.clientId, 'RECRUITMENT', 'HIRING_REQUEST')
  const configuration = configurations.ok && configurations.data.find(row => row.attributeCode === 'RECRUITMENT_REQUEST_SOURCE')
  if (!configuration) { ctx.say(configurations.error || 'The request is saved, but its source attachment configuration is unavailable.', 'error'); return false }
  const result = await inlineOperation(ctx, `Attach request source ${requisitionId}: ${file.name}`, () => uploadEntityAttachment(configuration.id, 'RECRUITMENT_REQUISITION', requisitionId, file, {}, percent => ctx.status(`Attaching the source document · ${percent}%`)))
  if (!result.ok) { ctx.say(result.error || 'The record is saved, but the source attachment is still pending.', 'error'); return false }
  return true
}

async function workOrder(ctx: InlineWorkflowContext): Promise<InlineWorkflowResult> {
  if (!permitted(ctx, 'recruitment.work-order.manage')) return { message: 'Work-order management is not permitted for this account.', pending: true }
  const rows = (await getRecruitmentWorkOrders(ctx.clientId)).filter(row => row.clientId === ctx.clientId)
  const selection = await ctx.ask<string | number>({ kind: 'choice', title: 'Are we creating a new work order or updating a saved one?', choices: [{ value: 'new', label: 'Create a new work order' }, ...rows.map(row => ({ value: row.id, label: `${row.workOrderNumber} · ${row.subject}` }))], initialValue: ctx.context.workOrderId || 'new' })
  const existing = selection === 'new' ? null : await getRecruitmentWorkOrder(Number(selection))
  if (selection !== 'new' && (!existing || existing.clientId !== ctx.clientId)) return { message: 'The selected work order could not be confirmed in this client.', pending: true }
  const draft: SaveRecruitmentWorkOrder = existing ? { ...existing, receivedAtUtc: apiUtcDateTimeInput(existing.receivedAtUtc), lines: existing.lines } : { id: 0, clientId: ctx.clientId, workOrderNumber: '', receivedAtUtc: apiUtcDateTimeInput(new Date()), receivedFrom: '', subject: '', remarks: '', status: 'Active', overallSlaMinutes: 0, lines: [] }
  const fields: Field[] = [
    { key: 'workOrderNumber', label: 'What is the client work-order/reference number?', required: true, maxLength: 160 },
    { key: 'receivedAtUtc', label: 'When was this work order received?', kind: 'datetime', required: true },
    { key: 'receivedFrom', label: 'Who sent the work order?', maxLength: 300 },
    { key: 'subject', label: 'What is this hiring instruction about?', required: true, maxLength: 1000 },
    { key: 'remarks', label: 'Any additional work-order notes?' },
    { key: 'status', label: 'What is the work-order status?', kind: 'choice', required: true, choices: ['Draft', 'Active', 'Closed', 'Cancelled'].map(value => ({ value, label: value })) },
  ]
  if (!existing) for (const field of fields) await askField(ctx, draft as unknown as Record<string, unknown>, field)
  const addLines = await ctx.ask<string>({ kind: 'choice', title: 'Would you like to add role lines to this work order now?', choices: yesNo, initialValue: 'no' })
  if (addLines === 'yes') {
    let more = true
    while (more) {
      const positionName = await ctx.ask<string>({ kind: 'text', title: 'What is the role name for this line?', maxLength: 300 })
      const numberOfPositions = await ctx.ask<number>({ kind: 'number', title: 'How many openings are on this role line?', initialValue: 1, min: 1, precision: 0, suggestions: [1, 2, 3, 5, 10] })
      const location = await ctx.ask<string>({ kind: 'text', title: 'Which location is this role line for?', required: false, maxLength: 300 })
      const division = await ctx.ask<string>({ kind: 'text', title: 'Which department or division is this line for?', required: false, maxLength: 300 })
      const payBandLevelCode = await ctx.ask<string>({ kind: 'text', title: 'Is there a pay-band/level code?', required: false, maxLength: 160 })
      draft.lines.push({ id: 0, lineNumber: draft.lines.length + 1, positionName, numberOfPositions, location, division, payBandLevelCode, status: 'Draft' })
      more = await ctx.ask<string>({ kind: 'choice', title: 'Add another role line?', choices: yesNo, initialValue: 'no' }) === 'yes'
    }
  }
  await editFields(ctx, draft as unknown as Record<string, unknown>, fields, 'Review this work order before saving it.')
  if (draft.lines.length) {
    while (await ctx.ask<string>({ kind: 'review', title: 'Review every role line in this work order.', rows: draft.lines.map(row => ({ label: `Role line ${row.lineNumber}`, value: row })) }) === 'edit') {
      const selectedLine = await rowPick(ctx, draft.lines.map((row, id) => ({ ...row, id })), 'Which role line should we correct?', row => row.positionName)
      if (selectedLine) {
        const fields: Field[] = [{ key: 'positionName', label: 'Role name', required: true }, { key: 'numberOfPositions', label: 'Openings', kind: 'number', min: 1, required: true, precision: 0 }, { key: 'location', label: 'Work location' }, { key: 'division', label: 'Department or division' }, { key: 'payBandLevelCode', label: 'Pay-band/level code' }]
        await editFields(ctx, draft.lines[selectedLine.id] as unknown as Record<string, unknown>, fields, 'Review this corrected role line.')
      }
    }
  }
  draft.receivedAtUtc = localDateTimeToApiUtc(draft.receivedAtUtc)
  const saved = await inlineRequest(ctx, 'Saving the reviewed work order…', () => saveRecruitmentWorkOrder(draft))
  if (!saved) return { message: 'Work order save is not confirmed. The answers remain in this chat.', pending: true }
  if (await ctx.ask<string>({ kind: 'choice', title: 'Would you like to attach the original work order now?', choices: yesNo, initialValue: 'no' }) === 'yes') {
    const configurations = await getEffectiveAttachmentConfigurationsResult(ctx.clientId, 'RECRUITMENT', 'WORK_ORDER')
    if (!configurations.ok || !configurations.data.length) return { message: `Work order ${saved.workOrderNumber} saved. The original document is still pending because its upload configuration could not be loaded.`, patch: { workOrderId: saved.id }, pending: true }
    const fieldId = await ctx.ask<number>({ kind: 'choice', title: 'Which work-order document are you uploading?', choices: configurations.data.map(row => ({ value: row.id, label: row.fieldLabel })) })
    const field = configurations.data.find(row => row.id === fieldId)!
    let extensions = '.pdf,.docx,.doc,.jpg,.jpeg,.png'
    try { const list = JSON.parse(field.allowedExtensionsJson); if (Array.isArray(list) && list.length) extensions = list.map(value => String(value).startsWith('.') ? value : `.${value}`).join(',') } catch { /* Native upload service validates the configured content. */ }
    const file = await ctx.ask<File>({ kind: 'file', title: `Upload ${field.fieldLabel}.`, accept: extensions, maxBytes: field.maximumFileSizeBytes || undefined })
    const metadata = { documentNumber: field.requiresDocumentNumber ? await ctx.ask<string>({ kind: 'text', title: 'What is the document number?', maxLength: 200 }) : '',
      issueDate: field.requiresIssueDate ? await ctx.ask<string>({ kind: 'date', title: 'What is the document issue date?' }) : undefined,
      expiryDate: field.requiresExpiryDate ? await ctx.ask<string>({ kind: 'date', title: 'What is the document expiry date?' }) : undefined }
    ctx.status('Uploading the original work-order document…')
    const uploaded = await inlineOperation(ctx, `Attach work-order source ${saved.id}: ${file.name}`, () => uploadEntityAttachment(field.id, 'RECRUITMENT_WORK_ORDER', saved.id, file, metadata, percent => ctx.status(`Uploading the work order · ${percent}%`)))
    if (!uploaded.ok) return { message: uploaded.error || `Work order ${saved.workOrderNumber} is saved, but its document upload is not confirmed.`, patch: { workOrderId: saved.id }, pending: true }
  }
  return { message: `Work order ${saved.workOrderNumber} saved.`, patch: { workOrderId: saved.id } }
}

export type JobDescriptionConfigurationDraft = { request: SaveRecruitmentRequisition; description: RecruitmentJobDescriptionVersion | null }
type PlanningDraftOptions = JobDescriptionConfigurationDraft & {
  onRequest?: (draft: SaveRecruitmentRequisition) => void
  onDescription?: (draft: RecruitmentJobDescriptionVersion) => void
}

async function request(ctx: InlineWorkflowContext, submitOnly = false, configuration?: PlanningDraftOptions): Promise<InlineWorkflowResult> {
  if (!permitted(ctx, 'recruitment.rfr.create')) return { message: 'Hiring-request changes require an authorized recruitment user.', pending: true }
  const requests = (await getRecruitmentRequisitions({ clientId: ctx.clientId })).filter(row => row.clientId === ctx.clientId)
  if (submitOnly) {
    const selected = await rowPick(ctx, requests.filter(row => ['Draft', 'Sent Back', 'Approved', 'Pending Approval'].includes(row.status)), 'Which saved hiring request should we review?', row => `${row.rfrNumber} · ${row.positionTitle} · ${row.status}`, ctx.context.requisitionId)
    if (!selected) return { message: 'No saved hiring request was selected.', pending: true }
    if (selected.status === 'Approved' || selected.status === 'Pending Approval') return { message: `Hiring request ${selected.rfrNumber} is ${selected.status.toLowerCase()}.`, patch: { requisitionId: selected.id, positionId: selected.openPositionId || undefined }, pending: selected.status !== 'Approved' }
    const decision = await ctx.ask<string>({ kind: 'review', title: 'Submit this hiring request through its existing approval flow?', rows: [{ label: 'Reference', value: selected.rfrNumber }, { label: 'Role', value: selected.positionTitle }, { label: 'Openings', value: selected.numberOfOpenings }, { label: 'Work order', value: selected.workOrderId }] })
    if (decision !== 'confirm') return request(ctx, false)
    const saved = await inlineRequest(ctx, 'Submitting the reviewed request…', () => submitRecruitmentRequisition(selected.id))
    return saved ? { message: `Hiring request ${saved.rfrNumber}: ${saved.status}.`, patch: { requisitionId: saved.id, positionId: saved.openPositionId || undefined }, pending: saved.status !== 'Approved' } : { message: 'Submission is not confirmed. Check this saved request before retrying.', pending: true }
  }
  const editable = requests.filter(row => ctx.user ? canEditHiringRequest(ctx.user, row) : ['Draft', 'Sent Back'].includes(row.status) || ctx.permissions.includes('settings.manage'))
  const selected = configuration ? configuration.request.id : await ctx.ask<string | number>({ kind: 'choice', title: 'Create a hiring request or update an existing one?', choices: [{ value: 'new', label: 'Create a new hiring request' }, ...editable.map(row => ({ value: row.id, label: `${row.rfrNumber} · ${row.positionTitle}` }))], initialValue: editable.some(row => row.id === ctx.context.requisitionId) ? ctx.context.requisitionId : 'new' })
  const existing = editable.find(row => row.id === Number(selected))
  if (configuration?.request.id && !existing) return { message: 'This hiring request is no longer editable in the selected client.', pending: true }
  let draft: SaveRecruitmentRequisition = configuration ? structuredClone(configuration.request) : existing ? fromRow(existing) : blankRequest(ctx.clientId)
  let source: File | null = null, parsedPrefill = false
  if (!configuration && !existing && await ctx.ask<string>({ kind: 'choice', title: 'Do you have a hiring request or JD document to prefill this request?', choices: yesNo, initialValue: 'yes' }) === 'yes') {
    source = await ctx.ask<File>({ kind: 'file', title: 'Upload the client hiring request or JD.', accept: '.pdf,.docx,.txt', maxBytes: 10 * 1024 * 1024 })
    const parsed = await inlineRequest(ctx, 'Reading the document with the existing hiring/JD parser…', () => parseRecruitmentRequestDocument(source!, ctx.clientId), true)
    if (parsed) { draft = { ...draft, ...parsed.draft, id: 0, clientId: ctx.clientId }; parsedPrefill = true; ctx.say(`${parsed.detectedFields.length} fields prefilled. ${parsed.warnings.join(' ')}`) }
  }
  const [requesters, locations, workOrders, limits, dropdowns, employeeRows, hiringTypes, positionCategories, experienceRanges, priorities] = await Promise.all([
    getRecruitmentRequesters(ctx.clientId), getWorkLocations(), getRecruitmentWorkOrders(ctx.clientId), getJsonResult<RequisitionTextLimit[]>('/api/recruitment/requisitions/field-limits', [], { loader: false, toast: false }),
    getDropdowns(), getEmployees(), getRecruitmentMasterOptions('Hiring Type'), getRecruitmentMasterOptions('Position Category'), getRecruitmentMasterOptions('Experience Range'), getRecruitmentMasterOptions('Assignment Priority'),
  ])
  const requestOptions = buildRecruitmentRequisitionOptions(ctx.clientId, dropdowns, employeeRows, locations, { hiringTypes, positionCategories, experienceRanges, priorities })
  let requesterSnapshot: RecruitmentRequesterSnapshot = { clientId: ctx.clientId, rows: requesters.ok ? requesters.data : [], status: requesters.ok ? 'ready' : 'error', error: requesters.error || '' }
  const activeOrders = workOrders.filter(row => row.clientId === ctx.clientId && ['Draft', 'Active'].includes(row.status))
  const selectRoleLine = async () => {
    if (!draft.workOrderId) { draft.workOrderLineNumber = null; return true }
    const parent = await getRecruitmentWorkOrder(draft.workOrderId)
    if (!parent || parent.clientId !== ctx.clientId) { ctx.say('The selected work order is unavailable in this client. Your request answers remain in this chat.', 'error'); return false }
    const lines = parent.lines.filter(row => !row.requisitionId || row.requisitionId === draft.id)
    draft.workOrderLineNumber = await ctx.ask<number>({ kind: 'choice', title: 'Is this request for an existing role line?', choices: [{ value: 0, label: 'Create a new role line for this request' }, ...lines.map(row => ({ value: row.lineNumber, label: `Line ${row.lineNumber} · ${row.positionName}` }))], initialValue: lines.some(row => row.lineNumber === draft.workOrderLineNumber) ? draft.workOrderLineNumber : 0 }) || null
    return true
  }
  const selectWorkOrder = async () => {
    const available = draft.workOrderReview
    const selected = await ctx.ask<number | string>({ kind: 'choice', title: 'Which saved work order is this request against?', choices: [{ value: 0, label: 'No linked work order' }, ...(available ? [{ value: 'source', label: 'Review imported work-order details and create a linked work order' }] : []), ...activeOrders.map(row => ({ value: row.id, label: `${row.workOrderNumber} · ${row.subject}` }))], initialValue: activeOrders.some(row => row.id === (draft.workOrderId || ctx.context.workOrderId)) ? draft.workOrderId || ctx.context.workOrderId : available ? 'source' : 0 })
    if (selected === 'source' && available) {
      if (available.clientId !== ctx.clientId) { ctx.say('The imported work order belongs to a different client. Choose a saved work order in the selected client before saving.', 'error'); return false }
      const workOrder = { ...available, clientId: ctx.clientId, workOrderNumber: available.workOrderNumber || '', receivedAtUtc: available.receivedAtUtc || `${draft.requestDate}T00:00`, status: available.status || 'Active', remarks: available.remarks || '' }
      const fields: Field[] = [{ key: 'workOrderNumber', label: 'Imported work-order number (blank generates it on save)', maxLength: 120 }, { key: 'receivedAtUtc', label: 'When was this imported work order received?', kind: 'datetime', required: true }, { key: 'status', label: 'What is the imported work-order status?', kind: 'choice', required: true, choices: ['Draft', 'Active', 'On Hold', 'Completed', 'Cancelled'].map(value => ({ value, label: value })) }, { key: 'remarks', label: 'Imported work-order internal note', maxLength: 4000 }]
      for (;;) {
        await editFields(ctx, workOrder as unknown as Record<string, unknown>, fields, 'Review the imported work order before linking it to this request.')
        if (workOrder.receivedAtUtc && Number.isFinite(Date.parse(workOrder.receivedAtUtc)) && workOrder.workOrderNumber.trim().length <= 120) break
        ctx.say('Enter a valid work-order received date/time and a reference up to 120 characters before saving.', 'error')
      }
      draft.workOrderId = null; draft.workOrderLineNumber = null; draft.workOrderReview = workOrder
      return true
    }
    if ((Number(draft.workOrderId) || 0) !== Number(selected)) draft.workOrderLineNumber = null
    draft.workOrderId = Number(selected) || null
    draft.workOrderReview = undefined
    return selectRoleLine()
  }
  const fields: Field[] = [
    { key: 'requestDate', label: 'What is the hiring request date?', kind: 'date', required: true },
    { key: 'positionTitle', label: 'What is the role or position title?', required: true, maxLength: 300 },
    { key: 'department', label: 'Which department needs this role?', required: true, maxLength: 200 },
    { key: 'numberOfOpenings', label: 'How many openings are required?', kind: 'number', required: true, min: 1, max: 1000000, precision: 0, suggestions: [1, 2, 3, 5, 10] },
    { key: 'branchId', label: 'Which work location is this request for?', kind: 'choice', required: true, choices: [{ value: 0, label: 'Not yet assigned' }, ...locations.filter(row => row.isActive && row.clientId === ctx.clientId).map(row => ({ value: row.id, label: row.name }))] },
    ...['businessUnit', 'costCenter', 'hiringType', 'employmentType', 'positionCategory', 'hiringPriority', 'jobLocation', 'project', 'experienceRange', 'qualification', 'requiredSkills', 'preferredSkills', 'certifications', 'languages', 'benefits', 'businessJustification', 'reasonForHiring', 'externalPositionCode', 'sourceType', 'sourceReference', 'sourceDocumentName', 'sourceAuthority', 'externalApprovalStatus', 'sourceNotes'].map(key => ({ key, label: `What should we use for ${key.replace(/([A-Z])/g, ' $1').toLowerCase()}?`, maxLength: 8000 })),
    { key: 'sourceDocumentDate', label: 'What is the original source document date?', kind: 'date' },
    { key: 'ctcFlexibilityPercent', label: 'What CTC flexibility percentage is permitted?', kind: 'number', min: 0, max: 999.99, precision: 2 },
    { key: 'negotiationSlaExtensionMinutes', label: 'How many minutes may negotiation extend the SLA?', kind: 'number', min: 0, precision: 0 },
    { key: 'workMode', label: 'What is the work mode?', kind: 'choice', choices: ['Office', 'Hybrid', 'Remote'].map(value => ({ value, label: value })) },
    { key: 'salaryMin', label: 'What is the minimum annual salary?', kind: 'number', min: 0 }, { key: 'salaryMax', label: 'What is the maximum annual salary?', kind: 'number', min: 0 },
    { key: 'currency', label: 'Which salary currency should we use?', maxLength: 10 }, { key: 'targetJoiningDate', label: 'Is there a target joining date?', kind: 'date' },
  ]
  const masterTypes: Record<string, string> = { hiringType: 'Hiring Type', employmentType: 'Employment Type', positionCategory: 'Position Category', hiringPriority: 'Assignment Priority', workMode: 'Work Mode', currency: 'Currency', sourceType: 'Recruitment Request Source Type', externalApprovalStatus: 'Client Approval Status', experienceRange: 'Experience Range' }
  for (const field of fields) {
    const limit = limits.ok && limits.data.find(rule => rule.field === field.key && rule.unit === 'characters')
    if (limit) field.maxLength = limit.maximum
    const values = requestOptions[field.key as keyof typeof requestOptions]
    if (!values) continue
    field.kind = 'choice'; field.nativeOptions = true; field.choices = values.map(value => ({ value, label: value }))
    field.masterType = masterTypes[field.key]
    field.custom = !field.masterType || ctx.permissions.includes('settings.manage')
  }
  const reviewParsed = () => editFields(ctx, draft as unknown as Record<string, unknown>, fields, 'Review the parsed hiring request before choosing the requester.')
  if (parsedPrefill) await reviewParsed()
  const selectRequester = async (): Promise<boolean> => {
    if (existing) return true // The native editor and API keep a saved request's requester immutable.
    for (;;) {
      const options = recruitmentRequesterOptions(requesterSnapshot, ctx.clientId)
      if (options.length) {
        draft.requesterUserId = await ctx.ask<number>({ kind: 'choice', title: 'Who is requesting this hiring?', description: 'Your signed-in user is suggested when eligible. Choose another authorized user when they own this request.', choices: options, initialValue: recruitmentRequesterSelection(requesterSnapshot, ctx.clientId, draft.requesterUserId, ctx.user?.id) || undefined })
        return true
      }
      const action = await ctx.ask<string>({ kind: 'choice', title: 'The requester list is unavailable. What would you like to do?', description: requesterSnapshot.error || 'An active requester must have recruitment authority and access to this client. Your parsed answers are still available for review and editing.', choices: [{ value: 'retry', label: 'Retry the authorized requester list' }, { value: 'review', label: 'Review or edit the parsed request' }, { value: 'pause', label: 'Keep these answers and pause' }] })
      if (action === 'pause') return false
      if (action === 'review') { await reviewParsed(); continue }
      const response = await getRecruitmentRequesters(ctx.clientId)
      requesterSnapshot = { clientId: ctx.clientId, rows: response.ok ? response.data : [], status: response.ok ? 'ready' : 'error', error: response.error || '' }
    }
  }
  const defaultRequester = configuration && !existing && recruitmentRequesterSelection(requesterSnapshot, ctx.clientId, draft.requesterUserId, ctx.user?.id)
  if (defaultRequester) draft.requesterUserId = defaultRequester
  else if (!await selectRequester()) return { message: 'The parsed request is retained for review. An authorized requester is still required before saving.', pending: true }
  if (!configuration && !await selectWorkOrder()) return { message: 'The selected work-order link could not be checked. No request was saved.', pending: true }
  if (!existing || configuration) for (const field of fields.slice(0, 5)) {
    if ((!parsedPrefill && !configuration) || inlineQuestionProblem({ kind: field.kind || 'text', title: field.label, required: field.required, choices: field.choices, min: field.min, max: field.max, precision: field.precision }, (draft as unknown as Record<string, unknown>)[field.key])) await askField(ctx, draft as unknown as Record<string, unknown>, field)
  }
  const slaDays = await publishedCumulativeSlaDays(ctx.clientId)
  let targetJoiningManual = Boolean(draft.targetJoiningDate)
  const applyTarget = () => { if (!targetJoiningManual && slaDays && draft.requestDate) draft.targetJoiningDate = addDays(draft.requestDate, slaDays) }
  applyTarget()
  let replacementEmployeeLabel = '', budgetApproverLabel = ''
  const selectReplacementEmployee = async () => {
    const employees = (await getEmployees()).filter(row => row.clientId === ctx.clientId)
    const employee = await rowPick(ctx, employees, 'Which employee is being replaced?', row => `${row.firstName} ${row.lastName} · ${row.employeeCode}`, draft.replacementEmployeeId || undefined)
    if (!employee) { ctx.say('A replacement employee is required before saving this request.', 'error'); return false }
    draft.replacementEmployeeId = employee.id
    replacementEmployeeLabel = `${employee.firstName} ${employee.lastName} · ${employee.employeeCode}`
    return true
  }
  const selectReplacement = async () => {
    draft.isReplacement = await ctx.ask<string>({ kind: 'choice', title: 'Is this replacement hiring?', choices: yesNo, initialValue: draft.isReplacement ? 'yes' : 'no' }) === 'yes'
    if (!draft.isReplacement) { draft.replacementEmployeeId = null; return true }
    return selectReplacementEmployee()
  }
  const selectBudgetAmount = async () => {
    draft.budgetAmount = await ctx.ask<number>({ kind: 'number', title: 'What is the total annual hiring budget?', min: 0.01, initialValue: draft.budgetAmount })
  }
  const selectBudgetApprover = async () => {
    const approvers = await getJsonResult<Array<{ id: number; displayName: string; email: string }>>(`/api/recruitment/budget-approvers?clientId=${ctx.clientId}`, [], { toast: false, loader: false })
    if (!approvers.ok || !approvers.data.length) { ctx.say('No eligible budget approver could be loaded. Your answers are retained.', 'error'); return false }
    draft.budgetApproverUserId = await ctx.ask<number>({ kind: 'choice', title: 'Who should approve this budget?', choices: approvers.data.map(row => ({ value: row.id, label: `${row.displayName} · ${row.email}` })), initialValue: draft.budgetApproverUserId })
    const approver = approvers.data.find(row => row.id === draft.budgetApproverUserId)
    budgetApproverLabel = approver ? `${approver.displayName} · ${approver.email}` : ''
    return true
  }
  const selectBudget = async () => {
    draft.budgetAvailable = await ctx.ask<string>({ kind: 'choice', title: 'Does this request require budget approval?', choices: yesNo, initialValue: draft.budgetAvailable ? 'yes' : 'no' }) === 'yes'
    if (!draft.budgetAvailable) { draft.budgetAmount = 0; draft.budgetApproverUserId = null; return true }
    await selectBudgetAmount()
    return selectBudgetApprover()
  }
  if (((!configuration || draft.isReplacement) && !await selectReplacement()) || ((!configuration || draft.budgetAvailable) && !await selectBudget())) return { message: 'The replacement or budget selection is incomplete. No request was saved.', pending: true }
  for (;;) {
    const special = [{ value: 'requesterUserId', label: 'Requested by', detail: existing?.requestedByName || recruitmentRequesterOptions(requesterSnapshot, ctx.clientId).find(row => row.value === draft.requesterUserId)?.label || 'Not selected' }, { value: 'workOrderId', label: 'Linked work order', detail: draft.workOrderId ? activeOrders.find(row => row.id === draft.workOrderId)?.workOrderNumber : draft.workOrderReview || 'No linked work order' }, ...(draft.workOrderId ? [{ value: 'workOrderLineNumber', label: 'Work-order role line', detail: draft.workOrderLineNumber || 'Create a new role line' }] : []), { value: 'isReplacement', label: 'Replacement hiring', detail: draft.isReplacement }, ...(draft.isReplacement ? [{ value: 'replacementEmployeeId', label: 'Employee being replaced', detail: replacementEmployeeLabel }] : []), { value: 'budgetAvailable', label: 'Budget approval required', detail: draft.budgetAvailable }, ...(draft.budgetAvailable ? [{ value: 'budgetAmount', label: 'Annual hiring budget', detail: draft.budgetAmount }, { value: 'budgetApproverUserId', label: 'Budget approver', detail: budgetApproverLabel }] : [])]
    const decision = await ctx.ask<string>({ kind: 'review', title: configuration ? 'Hiring request: continue with these values or customize.' : 'Review the prefilled hiring request before saving.', description: configuration ? 'Without an explicit work-order selection, the existing work-order rules reuse a suitable order or create a linked draft on save.' : undefined, choices: configuration ? [{ value: 'confirm', label: 'Continue with these values' }, { value: 'edit', label: 'Customize' }] : undefined, rows: [...special.map(row => ({ label: row.label, value: row.detail })), ...fieldRows(draft as unknown as Record<string, unknown>, fields)] })
    if (decision !== 'confirm') {
      const key = await ctx.ask<string>({ kind: 'choice', title: 'Which answer would you like to change?', choices: [...special.filter(row => !existing || row.value !== 'requesterUserId').map(({ value, label }) => ({ value, label })), ...fields.map(field => ({ value: field.key, label: field.label }))] })
      let valid = true
      if (key === 'requesterUserId') valid = await selectRequester()
      else if (key === 'workOrderId') valid = await selectWorkOrder()
      else if (key === 'workOrderLineNumber') valid = await selectRoleLine()
      else if (key === 'isReplacement') valid = await selectReplacement()
      else if (key === 'replacementEmployeeId') valid = await selectReplacementEmployee()
      else if (key === 'budgetAvailable') valid = await selectBudget()
      else if (key === 'budgetAmount') await selectBudgetAmount()
      else if (key === 'budgetApproverUserId') valid = await selectBudgetApprover()
      else {
        const field = fields.find(row => row.key === key)
        if (field) await askField(ctx, draft as unknown as Record<string, unknown>, field)
        if (key === 'targetJoiningDate') targetJoiningManual = true
        if (key === 'requestDate') applyTarget()
      }
      if (!valid) return { message: 'The revised dependent selection is incomplete. No request was saved.', pending: true }
      continue
    }
    const issues = requisitionTextErrors(draft, limits.ok ? limits.data : [])
    const unconfigured = fields.filter(field => ['Hiring Type', 'Position Category', 'Experience Range'].includes(field.masterType || '') && typeof (draft as unknown as Record<string, unknown>)[field.key] === 'string' && String((draft as unknown as Record<string, unknown>)[field.key]).trim() && !field.choices?.some(row => row.value === (draft as unknown as Record<string, unknown>)[field.key]))
    if (unconfigured.length) {
      ctx.say('Match these parsed values to configured master options, or add the value with your existing master permissions before saving.', 'info')
      const key = await ctx.ask<string>({ kind: 'choice', title: 'Which unconfigured value should we review?', choices: unconfigured.map(field => ({ value: field.key, label: `${field.masterType}: ${String((draft as unknown as Record<string, unknown>)[field.key])}` })) })
      const field = unconfigured.find(row => row.key === key)
      if (field) await askField(ctx, draft as unknown as Record<string, unknown>, field)
      continue
    }
    if (!issues.length && draft.salaryMax >= draft.salaryMin) break
    ctx.say(issues.flatMap(row => row.errors).join('\n') || 'Maximum salary must be at least the minimum salary.', 'error')
  }
  if (configuration) {
    configuration.onRequest?.(normalizeRequest(draft))
    return { message: 'Hiring request configured. Continue with its JD and ATS requirements.' }
  }
  const saved = await inlineRequest(ctx, 'Saving the reviewed hiring request…', () => saveRecruitmentRequisition(normalizeRequest(draft)))
  if (!saved) return { message: 'The hiring request save could not be confirmed. Check the existing request before retrying.', pending: true }
  const attached = await attachSource(ctx, saved.id, source)
  const patch = { requisitionId: saved.id, workOrderId: saved.workOrderId || undefined, positionId: saved.openPositionId || undefined }
  if (!attached) return { message: `Hiring request ${saved.rfrNumber} saved; the source document is still pending.`, patch, pending: true }
  if (await ctx.ask<string>({ kind: 'choice', title: 'Keep this as a draft or submit it now?', choices: [{ value: 'draft', label: 'Keep the saved draft' }, { value: 'submit', label: 'Submit through the configured approval flow' }] }) === 'submit') {
    const submitted = await inlineRequest(ctx, 'Submitting the hiring request…', () => submitRecruitmentRequisition(saved.id))
    if (submitted) return { message: `Hiring request ${submitted.rfrNumber}: ${submitted.status}.`, patch: { ...patch, positionId: submitted.openPositionId || undefined }, pending: submitted.status !== 'Approved' }
  }
  return { message: `Hiring request ${saved.rfrNumber} saved as ${saved.status}.`, patch, pending: saved.status !== 'Approved' }
}

async function jd(ctx: InlineWorkflowContext, approval = false, configuration?: PlanningDraftOptions): Promise<InlineWorkflowResult> {
  const requests = configuration ? [] : (await getRecruitmentRequisitions({ clientId: ctx.clientId })).filter(row => row.clientId === ctx.clientId)
  const request = configuration ? previewRecruitmentRequisition(configuration.request) : await rowPick(ctx, requests, 'Which hiring request is this JD for?', row => `${row.rfrNumber} · ${row.positionTitle}`, ctx.context.requisitionId)
  if (!request) return { message: 'A saved hiring request is needed before preparing its JD.', pending: true }
  const versions = configuration?.description || !request.id ? [] : await getRecruitmentJobDescriptions(request.id)
  const selected = configuration ? versions.find(row => ['Draft', 'Sent Back'].includes(row.status)) || versions[0] : versions.length ? await rowPick(ctx, versions, 'Which JD version should we work on?', row => `${row.title} · v${row.versionNumber} · ${row.status}`, ctx.context.jobDescriptionId) : null
  const loaded = configuration?.description ? structuredClone(configuration.description) : selected ? await getRecruitmentJobDescription(selected.id) : blankDescription(request)
  if (!loaded || loaded.clientId !== ctx.clientId) return { message: 'The selected JD could not be loaded in this client.', pending: true }
  let draft: RecruitmentJobDescriptionVersion = loaded
  if (approval) {
    if (!draft.id) return { message: 'Save the JD before submitting it for approval.', pending: true }
    if (draft.status === 'Approved') return { message: 'This JD is already approved.', patch: { requisitionId: request.id, jobDescriptionId: draft.id } }
    if (request.status !== 'Approved') return { message: 'The hiring request must be approved before JD approval.', patch: { requisitionId: request.id, jobDescriptionId: draft.id }, pending: true }
    const lookups = await getRecruitmentOrchestrationLookups(ctx.clientId)
    const routes = lookups.workflows.filter(row => row.resourceType === 'RecruitmentJobDescription')
    const route = await ctx.ask<string | number>({ kind: 'choice', title: 'How should this JD be approved?', choices: [...(ctx.permissions.includes('settings.manage') ? [{ value: 'direct', label: 'Approve directly with an audit record' }] : []), ...routes.map(row => ({ value: row.id, label: `Submit to ${row.name}` }))] })
    if (await ctx.ask<string>({ kind: 'review', title: 'Confirm this JD approval action.', rows: [{ label: 'JD', value: draft.title }, { label: 'Version', value: draft.versionNumber }, { label: 'Action', value: route === 'direct' ? 'Direct approval' : routes.find(row => row.id === route)?.name }] }) !== 'confirm') return jd(ctx, true)
    const saved = await inlineRequest(ctx, 'Recording JD approval…', () => route === 'direct' ? approveRecruitmentJobDescriptionDirectly(draft!.id) : submitRecruitmentJobDescription(draft!.id, Number(route)))
    return saved ? { message: `JD ${saved.title}: ${saved.status}.`, patch: { requisitionId: request.id, jobDescriptionId: saved.id }, pending: saved.status !== 'Approved' } : { message: 'JD approval could not be confirmed.', pending: true }
  }
  if (!['Draft', 'Sent Back'].includes(draft.status)) {
    const revision = await ctx.ask<string>({ kind: 'choice', title: `This JD is ${draft.status}. Would you like to review it or prepare a revised draft?`, choices: [{ value: 'review', label: 'Review the saved version' }, { value: 'revise', label: 'Prepare a revised draft without changing the saved version' }] })
    if (revision !== 'revise') { await ctx.ask({ kind: 'review', title: 'Review the saved JD.', rows: [{ label: 'Title', value: draft.title }, { label: 'Summary', value: draft.summary }, { label: 'Status', value: draft.status }] }); return { message: `Saved JD reviewed: ${draft.status}.`, patch: { requisitionId: request.id, jobDescriptionId: draft.id }, pending: draft.status !== 'Approved' } }
    draft = cloneDescription(draft)
  }
  let file: File | null = null
  if (!configuration && await ctx.ask<string>({ kind: 'choice', title: 'Would you like to prefill the JD from a document?', choices: yesNo, initialValue: 'yes' }) === 'yes') {
    file = await ctx.ask<File>({ kind: 'file', title: 'Upload the JD document.', accept: '.pdf,.docx,.txt', maxBytes: 10 * 1024 * 1024 })
    const parsed = await inlineRequest(ctx, 'Parsing the JD using the existing parser…', () => parseRecruitmentRequestDocument(file!, ctx.clientId), true)
    if (parsed) {
      const lookups = await getRecruitmentOrchestrationLookups(ctx.clientId)
      const proofFields = (lookups.attachmentConfigurations || []).filter(row => row.isActive && (row.clientId === 0 || row.clientId === ctx.clientId) && row.moduleCode === 'RECRUITMENT' && ['CANDIDATE_APPLICATION', 'PUBLIC_CANDIDATE_APPLICATION', 'PRE_ONBOARDING'].includes(row.formCode) && /certif|credential/i.test(row.fieldLabel))
      const suggestions = descriptionSuggestions(request, parsed, proofFields.length === 1 ? proofFields[0].id : undefined)
      draft = mergeDescriptionSuggestions(draft, suggestions.values); ctx.say(`${suggestions.fields.length} JD fields prefilled. ${parsed.warnings.join(' ')}`)
    }
  }
  const fields: Field[] = [{ key: 'title', label: 'What is the JD title?', required: true, maxLength: jdTextLimits.title.limit }, { key: 'summary', label: 'What is the candidate-facing role summary?', required: true, maxLength: jdTextLimits.summary.limit }, { key: 'rolePurpose', label: 'What is the purpose of this role?', maxLength: jdTextLimits.rolePurpose.limit }]
  for (const field of fields) if (!draft[field.key as 'title' | 'summary' | 'rolePurpose']) await askField(ctx, draft as unknown as Record<string, unknown>, field)
  const collections = ['responsibilities', 'skills', 'qualifications', 'certifications', 'languages', 'benefits'] as const
  const editCollection = async (key: (typeof collections)[number]) => {
    const labelKey = { responsibilities: 'responsibilityText', skills: 'skillName', qualifications: 'qualificationName', certifications: 'certificationName', languages: 'languageName', benefits: 'benefitName' }[key]
    const values = draft![key] as unknown as Array<Record<string, unknown>>
    let again = true
    while (again) {
      const selection = await ctx.ask<string | number>({ kind: 'choice', title: `Which ${key} row would you like to edit?`, choices: [{ value: 'new', label: 'Add a new row' }, ...values.map((row, index) => ({ value: index, label: String(row[labelKey] || `Row ${index + 1}`) }))] })
      const index = selection === 'new' ? values.length : Number(selection)
      const value: Record<string, unknown> = values[index] || { id: 0, jobDescriptionVersionId: draft!.id, displayOrder: index + 1 }
      if (selection !== 'new' && await ctx.ask<string>({ kind: 'choice', title: 'Edit or remove this JD row?', choices: [{ value: 'edit', label: 'Edit row' }, { value: 'remove', label: 'Remove row' }] }) === 'remove') values.splice(index, 1)
      else {
        value[labelKey] = await ctx.ask<string>({ kind: 'text', title: `What is the ${key === 'responsibilities' ? 'responsibility' : key.slice(0, -1)}?`, initialValue: value[labelKey], maxLength: jdTextLimits[labelKey as JdTextField].limit })
        if (key === 'skills') {
          value.isRequired = await ctx.ask<string>({ kind: 'choice', title: 'Is this a must-have skill?', choices: yesNo, initialValue: value.isRequired === false ? 'no' : 'yes' }) === 'yes'
          value.minimumYears = await ctx.ask<number>({ kind: 'number', title: 'What is the minimum experience in this skill?', initialValue: value.minimumYears || 0, min: 0, max: 100 })
          value.minimumProficiency = await ctx.ask<string>({ kind: 'choice', title: 'What is the minimum proficiency?', choices: ['Beginner', 'Intermediate', 'Advanced', 'Expert'].map(value => ({ value, label: value })), initialValue: value.minimumProficiency || 'Intermediate' })
          value.weightPercent = await ctx.ask<number>({ kind: 'number', title: 'What is this skill’s ATS weight percentage?', initialValue: value.weightPercent || 0, min: 0, max: 100 })
        } else if (key === 'qualifications') { value.specialization = await ctx.ask<string>({ kind: 'text', title: 'Any required specialization?', initialValue: value.specialization || '', required: false, maxLength: jdTextLimits.specialization.limit }); value.isMandatory = await ctx.ask<string>({ kind: 'choice', title: 'Is this qualification mandatory?', choices: yesNo, initialValue: value.isMandatory === false ? 'no' : 'yes' }) === 'yes' }
        else if (key === 'certifications' || key === 'languages') {
          value.isMandatory = await ctx.ask<string>({ kind: 'choice', title: 'Is this requirement mandatory?', choices: yesNo, initialValue: value.isMandatory ? 'yes' : 'no' }) === 'yes'
          if (key === 'languages') value.proficiency = await ctx.ask<string>({ kind: 'text', title: 'What language proficiency is required?', initialValue: value.proficiency || 'Professional', maxLength: jdTextLimits.proficiency.limit })
          else {
            const lookups = await getRecruitmentOrchestrationLookups(ctx.clientId)
            const proofFields = (lookups.attachmentConfigurations || []).filter(row => row.isActive && (row.clientId === 0 || row.clientId === ctx.clientId) && row.moduleCode === 'RECRUITMENT' && ['CANDIDATE_APPLICATION', 'PUBLIC_CANDIDATE_APPLICATION', 'PRE_ONBOARDING'].includes(row.formCode))
            value.candidateProofAttachmentFieldConfigurationId = await ctx.ask<number>({ kind: 'choice', title: 'Which secure candidate upload should prove this certification?', choices: [{ value: 0, label: 'No proof upload required' }, ...proofFields.map(row => ({ value: row.id, label: row.fieldLabel }))], initialValue: value.candidateProofAttachmentFieldConfigurationId || 0 }) || null
          }
        }
        else if (key === 'benefits') value.description = await ctx.ask<string>({ kind: 'text', title: 'Any benefit details?', initialValue: value.description || '', required: false, maxLength: 1000 })
        values[index] = value
      }
      again = await ctx.ask<string>({ kind: 'choice', title: `Edit another ${key} row?`, choices: yesNo, initialValue: 'no' }) === 'yes'
    }
  }
  if (!draft.responsibilities.some(row => row.responsibilityText.trim())) await editCollection('responsibilities')
  if (!draft.skills.length) await editCollection('skills')
  for (;;) {
    const readableRows = [
      { label: 'Responsibilities', value: draft.responsibilities.map(row => row.responsibilityText).join('\n') },
      { label: 'ATS skills', value: draft.skills.map(row => `${row.skillName} · ${row.isRequired ? 'Must-have' : 'Preferred'} · ${row.minimumYears} years · ${row.minimumProficiency} · ${row.weightPercent}%`).join('\n') },
      { label: 'Qualifications', value: draft.qualifications.map(row => `${row.qualificationName} · ${row.specialization} · ${row.isMandatory ? 'Mandatory' : 'Preferred'}`).join('\n') },
      { label: 'Certifications', value: draft.certifications.map(row => `${row.certificationName} · ${row.isMandatory ? 'Mandatory' : 'Preferred'}`).join('\n') },
      { label: 'Languages', value: draft.languages.map(row => `${row.languageName} · ${row.proficiency} · ${row.isMandatory ? 'Mandatory' : 'Preferred'}`).join('\n') },
      { label: 'Benefits', value: draft.benefits.map(row => `${row.benefitName} ${row.description}`).join('\n') },
    ]
    const choice = await ctx.ask<string>({ kind: 'review', title: 'Review every prefilled JD section before saving.', choices: configuration ? [{ value: 'confirm', label: 'Continue with these values' }, { value: 'edit', label: 'Customize JD / ATS' }] : undefined, rows: [...fieldRows(draft as unknown as Record<string, unknown>, fields), ...(configuration ? readableRows : collections.map(key => ({ label: key, value: draft![key] })))] })
    if (choice === 'confirm') { const issue = validateDescription(draft); if (!issue) break; ctx.say(issue, 'error') }
    const key = await ctx.ask<string>({ kind: 'choice', title: 'Which JD section should we correct?', choices: [...fields.map(field => ({ value: field.key, label: field.label })), ...collections.map(value => ({ value, label: value }))] })
    const field = fields.find(item => item.key === key)
    if (field) await askField(ctx, draft as unknown as Record<string, unknown>, field)
    else if (collections.includes(key as (typeof collections)[number])) await editCollection(key as (typeof collections)[number])
  }
  if (configuration) {
    configuration.onDescription?.(draft)
    return { message: 'JD and ATS requirements configured.' }
  }
  const saved = await inlineRequest(ctx, 'Saving the reviewed JD…', () => saveRecruitmentJobDescription(normalizeDescription(draft!)))
  if (!saved) return { message: 'The JD save was not confirmed. Your reviewed data remains in this conversation.', pending: true }
  const attached = await attachSource(ctx, request.id, file)
  return { message: `JD ${saved.title} saved as ${saved.status}.${attached ? '' : ' Source attachment is still pending.'}`, patch: { requisitionId: request.id, jobDescriptionId: saved.id }, pending: true }
}

/** JD-only entry point: collect through the native planning questions, then save through its editor. */
export async function runRecruitmentJobDescriptionConfiguration(ctx: InlineWorkflowContext, options: {
  initialDraft: JobDescriptionConfigurationDraft
  onSave: (request: SaveRecruitmentRequisition, description: RecruitmentJobDescriptionVersion, source: File | null) => Promise<RecruitmentRequisition | undefined>
}): Promise<InlineWorkflowResult> {
  if (options.initialDraft.request.clientId !== ctx.clientId || !permitted(ctx, 'recruitment.rfr.create')) return { message: 'Choose an editable hiring request in your permitted client.', pending: true }
  let values = structuredClone(options.initialDraft.request)
  let description = options.initialDraft.description ? structuredClone(options.initialDraft.description) : null
  let source: File | null = null
  if (await ctx.ask<string>({ kind: 'choice', title: 'How would you like to prepare this JD?', initialValue: 'current', choices: [{ value: 'current', label: 'Use the current form and editable defaults' }, { value: 'upload', label: 'Upload a JD to prefill these details' }] }) === 'upload') {
    source = await ctx.ask<File>({ kind: 'file', title: 'Upload the JD document.', accept: '.pdf,.docx,.txt', maxBytes: 10 * 1024 * 1024 })
    const parsed = await inlineRequest(ctx, 'Reading the JD with the existing parser…', () => parseRecruitmentRequestDocument(source!, ctx.clientId), true)
    if (!parsed) { ctx.retainDraft?.(); return { message: 'The document could not be read. Your current form and earlier answers remain available.', pending: true } }
    const defaults: RecruitmentRequestDefaults = { businessUnit: values.businessUnit, costCenter: values.costCenter, project: values.project, businessJustification: values.businessJustification, reasonForHiring: values.reasonForHiring, externalPositionCode: values.externalPositionCode }
    const patch: Partial<SaveRecruitmentRequisition> = {}
    for (const field of parsed.detectedFields) {
      if (['id', 'clientId', 'requesterUserId', 'requestedByEmployeeId', 'requestDate', 'branchId', 'workOrderId', 'workOrderLineNumber', 'workOrderReview'].includes(field)) continue
      const value = parsed.draft[field as keyof SaveRecruitmentRequisition]
      if (value !== undefined && value !== null && value !== '') Object.assign(patch, { [field]: value })
    }
    values = applyRecruitmentRequestDefaults({ ...values, ...patch, sourceDocumentName: source.name, sourceParsedJson: parsed.draft.sourceParsedJson }, defaults)
    const lookups = await getRecruitmentOrchestrationLookups(ctx.clientId)
    const proofFields = (lookups.attachmentConfigurations || []).filter(row => row.isActive && (row.clientId === 0 || row.clientId === ctx.clientId) && row.moduleCode === 'RECRUITMENT' && ['CANDIDATE_APPLICATION', 'PUBLIC_CANDIDATE_APPLICATION', 'PRE_ONBOARDING'].includes(row.formCode) && /certif|credential/i.test(row.fieldLabel))
    const preview = previewRecruitmentRequisition(values)
    description = mergeDescriptionSuggestions(description || blankDescription(preview), descriptionSuggestions(preview, parsed, proofFields.length === 1 ? proofFields[0].id : undefined).values)
    ctx.say(`${parsed.detectedFields.length} fields prefilled. ${parsed.warnings.join(' ')}`)
  }
  const prepareRequest = async () => {
    const before = blankDescription(previewRecruitmentRequisition(values))
    const result = await request(ctx, false, { request: values, description, onRequest: draft => { values = draft } })
    if (!result.pending) {
      const after = blankDescription(previewRecruitmentRequisition(values))
      if (!description) description = after
      else {
        const same = (left: unknown, right: unknown) => JSON.stringify(left, (key, value) => ['id', 'jobDescriptionVersionId'].includes(key) ? undefined : value) === JSON.stringify(right, (key, value) => ['id', 'jobDescriptionVersionId'].includes(key) ? undefined : value)
        for (const key of ['title', 'summary', 'rolePurpose', 'responsibilities', 'skills', 'qualifications', 'certifications', 'languages', 'benefits'] as const) {
          if (same(description[key], before[key])) Object.assign(description, { [key]: after[key] })
        }
      }
    }
    return result
  }
  let result = await prepareRequest()
  if (result.pending) { ctx.retainDraft?.(); return result }
  for (;;) {
    result = await jd(ctx, false, { request: values, description, onDescription: draft => { description = draft } })
    if (result.pending || !description) { ctx.retainDraft?.(); return result }
    const decision = await ctx.ask<string>({ kind: 'review', title: 'Save this hiring request and JD / ATS draft?', description: 'The editor will link the work order using its existing rules.', rows: [{ label: 'Role', value: values.positionTitle }, { label: 'Openings', value: values.numberOfOpenings }, { label: 'JD', value: description.title }, { label: 'ATS skills', value: description.skills.map(row => `${row.skillName} · ${row.isRequired ? 'Must-have' : 'Preferred'}`).join(', ') }], choices: [{ value: 'save', label: 'Save draft' }, { value: 'edit', label: 'Customize' }] })
    if (decision === 'save') break
    if (await ctx.ask<string>({ kind: 'choice', title: 'Which part would you like to customize?', choices: [{ value: 'jd', label: 'JD / ATS requirements' }, { value: 'request', label: 'Hiring request details' }] }) === 'request') {
      result = await prepareRequest()
      if (result.pending) { ctx.retainDraft?.(); return result }
    }
  }
  const preparedDescription = description
  const saved = await inlineOperation(ctx, 'Save hiring request, work order and JD draft', async () => {
    const row = await options.onSave(values, preparedDescription, source)
    if (!row) throw new Error('The save was not confirmed. Your form and answers are retained. Review the editor message and current record before resuming.')
    return row
  })
  return { message: `Hiring request ${saved.rfrNumber} and its JD / ATS draft saved.`, patch: { requisitionId: saved.id, jobDescriptionId: saved.latestJobDescriptionVersionId || undefined, workOrderId: saved.workOrderId || undefined } }
}

async function publish(ctx: InlineWorkflowContext): Promise<InlineWorkflowResult> {
  if (!permitted(ctx, 'recruitment.publish')) return { message: 'Job publishing is not permitted for this account.', pending: true }
  const positions = (await getRecruitmentOpenPositions(ctx.clientId)).filter(row => row.clientId === ctx.clientId && !['Cancelled', 'Closed', 'Filled'].includes(row.status))
  const position = await rowPick(ctx, positions, 'Which approved position should we publish?', row => `${row.positionCode} · ${row.positionTitle}`, ctx.context.positionId)
  if (!position) return { message: 'No approved position is available for publishing.', pending: true }
  const [versions, postings, lookups] = await Promise.all([getRecruitmentJobDescriptions(position.requisitionId), getRecruitmentJobPostings(ctx.clientId), getRecruitmentOrchestrationLookups(ctx.clientId)])
  const description = await rowPick(ctx, versions.filter(row => row.status === 'Approved' && row.clientId === ctx.clientId), 'Which approved JD should this job use?', row => `${row.title} · v${row.versionNumber}`, ctx.context.jobDescriptionId)
  if (!description) return { message: 'An approved JD is required before publishing.', pending: true }
  const carried = postings.find(row => row.positionId === position.id && row.id === ctx.context.jobPostingId)
  let existing = carried?.status === 'Draft' ? carried : postings.find(row => row.positionId === position.id && row.status === 'Draft')
  if (carried && carried.status !== 'Draft') {
    const mode = await ctx.ask<string>({ kind: 'choice', title: `The selected job posting is ${carried.status}. What would you like to do?`, choices: [{ value: 'review', label: 'Review its saved settings' }, { value: 'new', label: 'Prepare a new draft' }] })
    if (mode === 'review') { await ctx.ask({ kind: 'review', title: 'Review the current posting.', rows: [{ label: 'Title', value: carried.publicTitle }, { label: 'Status', value: carried.status }, { label: 'Resume parsing', value: carried.enableResumeParsing }, { label: 'AI parsing', value: carried.enableAiParsing }, { label: 'Automatic ATS', value: carried.autoRunAts }] }); return { message: `Saved posting reviewed: ${carried.status}.`, patch: { positionId: position.id, jobPostingId: carried.id, jobDescriptionId: carried.jobDescriptionVersionId }, pending: carried.status !== 'Published' } }
    existing = undefined
  }
  const draft: SaveRecruitmentJobPosting = { id: existing?.id || 0, positionId: position.id, jobDescriptionVersionId: description.id, publicTitle: existing?.publicTitle || description.title, applicationFormVersionId: existing?.applicationFormVersionId || null, opensAtUtc: existing?.opensAtUtc || null, closesAtUtc: existing?.closesAtUtc || null, maximumApplications: existing?.maximumApplications || null, autoRunAts: existing?.autoRunAts ?? true, enableResumeParsing: existing?.enableResumeParsing ?? true, enableAiParsing: existing?.enableAiParsing ?? true, requireEmailOtp: existing?.requireEmailOtp ?? false, searchEngineVisible: existing?.searchEngineVisible ?? true }
  draft.publicTitle = await ctx.ask<string>({ kind: 'text', title: 'What title should candidates see?', initialValue: draft.publicTitle, maxLength: 300 })
  const forms = lookups.forms.filter(row => (row.clientId === ctx.clientId || row.clientId === 0) && row.currentPublishedVersionId)
  draft.applicationFormVersionId = await ctx.ask<number>({ kind: 'choice', title: 'Which published candidate form should this job use?', choices: [{ value: 0, label: 'No separate application form' }, ...forms.map(row => ({ value: row.currentPublishedVersionId!, label: row.formName }))], initialValue: draft.applicationFormVersionId || 0 }) || null
  for (const key of ['enableResumeParsing', 'enableAiParsing', 'autoRunAts', 'requireEmailOtp', 'searchEngineVisible'] as const) {
    if (['enableAiParsing', 'autoRunAts'].includes(key) && !draft.enableResumeParsing) { draft[key] = false; continue }
    draft[key] = await ctx.ask<string>({ kind: 'choice', title: { enableResumeParsing: 'Parse uploaded candidate resumes?', enableAiParsing: 'Use the configured AI resume parser?', autoRunAts: 'Run ATS automatically on applications?', requireEmailOtp: 'Require email OTP from applicants?', searchEngineVisible: 'Allow search engines to list this job?' }[key], choices: yesNo, initialValue: draft[key] ? 'yes' : 'no' }) === 'yes'
  }
  for (const key of ['opensAtUtc', 'closesAtUtc'] as const) { const value = await ctx.ask<string>({ kind: 'datetime', title: key === 'opensAtUtc' ? 'When should applications open?' : 'When should applications close?', initialValue: draft[key]?.slice(0, 16), required: false }); draft[key] = value ? new Date(value).toISOString() : null }
  draft.maximumApplications = await ctx.ask<number | null>({ kind: 'number', title: 'Is there a maximum application count?', initialValue: draft.maximumApplications, required: false, min: 1, precision: 0 }) || null
  const booleanLabels = { enableResumeParsing: 'Resume parsing', enableAiParsing: 'AI parsing', autoRunAts: 'Automatic ATS', requireEmailOtp: 'Applicant email OTP', searchEngineVisible: 'Search-engine listing' }
  for (;;) {
    const datesValid = !draft.opensAtUtc || !draft.closesAtUtc || draft.closesAtUtc > draft.opensAtUtc
    if (!datesValid) ctx.say('Closing time must be after opening time. Correct one of those dates here.', 'error')
    const decision = await ctx.ask<string>({ kind: 'review', title: 'Review these job settings before saving.', rows: [{ label: 'Job title', value: draft.publicTitle }, { label: 'Application form', value: forms.find(row => row.currentPublishedVersionId === draft.applicationFormVersionId)?.formName || 'No separate application form' }, ...Object.entries(booleanLabels).map(([key, label]) => ({ label, value: draft[key as keyof typeof booleanLabels] })), { label: 'Applications open', value: draft.opensAtUtc }, { label: 'Applications close', value: draft.closesAtUtc }, { label: 'Maximum applications', value: draft.maximumApplications }] })
    if (decision === 'confirm' && datesValid) break
    const field = await ctx.ask<string>({ kind: 'choice', title: 'Which job setting would you like to change?', choices: [{ value: 'publicTitle', label: 'Public title' }, { value: 'applicationFormVersionId', label: 'Application form' }, ...Object.entries(booleanLabels).map(([value, label]) => ({ value, label })), { value: 'opensAtUtc', label: 'Opening time' }, { value: 'closesAtUtc', label: 'Closing time' }, { value: 'maximumApplications', label: 'Maximum application count' }] })
    if (field in booleanLabels) {
      const key = field as keyof typeof booleanLabels
      draft[key] = await ctx.ask<string>({ kind: 'choice', title: `Enable ${booleanLabels[key].toLowerCase()}?`, choices: yesNo, initialValue: draft[key] ? 'yes' : 'no' }) === 'yes'
      if (key === 'enableResumeParsing' && !draft[key]) { draft.enableAiParsing = false; draft.autoRunAts = false }
      if ((key === 'enableAiParsing' || key === 'autoRunAts') && draft[key]) draft.enableResumeParsing = true
    } else if (field === 'publicTitle') draft.publicTitle = await ctx.ask<string>({ kind: 'text', title: 'What public title should candidates see?', initialValue: draft.publicTitle, maxLength: 300 })
    else if (field === 'applicationFormVersionId') draft.applicationFormVersionId = await ctx.ask<number>({ kind: 'choice', title: 'Which published candidate form should this job use?', choices: [{ value: 0, label: 'No separate application form' }, ...forms.map(row => ({ value: row.currentPublishedVersionId!, label: row.formName }))], initialValue: draft.applicationFormVersionId || 0 }) || null
    else if (field === 'maximumApplications') draft.maximumApplications = await ctx.ask<number | null>({ kind: 'number', title: 'What is the maximum application count?', initialValue: draft.maximumApplications, required: false, min: 1, precision: 0 }) || null
    else if (field === 'opensAtUtc' || field === 'closesAtUtc') { const value = await ctx.ask<string>({ kind: 'datetime', title: field === 'opensAtUtc' ? 'When should applications open?' : 'When should applications close?', initialValue: draft[field] || undefined, required: false }); draft[field] = value ? new Date(value).toISOString() : null }
  }
  const saved = await inlineRequest(ctx, 'Saving the reviewed job…', () => saveRecruitmentJobPosting(draft))
  if (!saved) return { message: 'The job save could not be confirmed.', pending: true }
  if (ctx.context.pipelineVersionId && await ctx.ask<string>({ kind: 'choice', title: 'Apply the hiring process selected in this conversation to this job?', choices: yesNo, initialValue: 'yes' }) === 'yes') {
    const assigned = await inlineOperation(ctx, `Assign hiring process ${ctx.context.pipelineVersionId} to posting ${saved.id}`, () => assignRecruitmentPipeline({ positionId: position.id, jobPostingId: saved.id, pipelineVersionId: ctx.context.pipelineVersionId! }))
    if (!assigned.ok) return { message: assigned.error || 'Job saved, but process assignment is not confirmed.', patch: { positionId: position.id, jobPostingId: saved.id, jobDescriptionId: description.id }, pending: true }
  }
  if (await ctx.ask<string>({ kind: 'choice', title: 'Publish this job now or keep the saved draft?', choices: [{ value: 'publish', label: 'Publish this reviewed job' }, { value: 'draft', label: 'Keep the draft' }] }) !== 'publish') return { message: 'Job draft saved.', patch: { positionId: position.id, jobPostingId: saved.id, jobDescriptionId: description.id }, pending: true }
  const result = await inlineRequest(ctx, 'Publishing through the existing job readiness checks…', () => publishRecruitmentJobPosting(saved.id))
  return result ? { message: `Job ${result.publicTitle} is ${result.status}.`, patch: { positionId: position.id, jobPostingId: result.id, jobDescriptionId: description.id } } : { message: 'Publication could not be confirmed. Check this saved job before retrying.', patch: { positionId: position.id, jobPostingId: saved.id }, pending: true }
}

async function journey(ctx: InlineWorkflowContext, candidate = false, batch = false): Promise<InlineWorkflowResult> {
  if (candidate) {
    const positions = (await getRecruitmentOpenPositions(ctx.clientId)).filter(row => row.clientId === ctx.clientId)
    const position = await rowPick(ctx, positions, 'Which job’s candidate process should we review?', row => `${row.positionCode} · ${row.positionTitle}`, ctx.context.positionId)
    if (!position) return { message: 'No candidate process was selected.', pending: true }
    const candidates = await inlineRequest(ctx, 'Checking applications for a permitted candidate decision', () => getJsonResult<import('../../../types/payroll').RecruitmentCandidateApplication[]>(`/api/recruitment/applications?clientId=${ctx.clientId}&positionId=${position.id}`, [], { loader: false, toast: false }), true)
    if (!candidates) return { message: 'The current candidate applications could not be checked.', pending: true }
    const cards = candidates.filter(row => row.clientId === ctx.clientId && row.positionId === position.id && row.applicationType === 'Application' && !row.joinedEmployeeId && !['Rejected', 'Withdrawn', 'Joined'].includes(row.currentStage))
    if (!cards.length) return { message: 'No current candidate applications are available for this decision.', pending: true }
    const selected = await ctx.ask<number>({ kind: 'choice', title: 'Which candidate’s next stage should we review?', choices: cards.map(row => ({ value: row.id, label: `${row.candidateName} · ${row.applicationCode} · ${row.eligibilityStatus || row.currentStage}` })), initialValue: ctx.context.applicationId })
    const card = cards.find(row => row.id === selected)
    if (!card) return { message: 'No current application was selected.', pending: true }
    const transitions = await inlineRequest(ctx, 'Checking the candidate’s configured decision actions', () => getApplicationDecisionOptions(card), true)
    if (!transitions?.length) return { message: 'No permitted decision action was found. A configuration administrator must review this stage’s transitions; eligibility and approvals remain in force.', pending: true }
    const decision = await ctx.ask<string>({ kind: 'choice', title: 'Which permitted next action should we review?', choices: transitions.map(row => ({ value: row.value, label: row.label })) })
    const transition = transitions.find(row => row.value === decision)
    if (!transition) return { message: 'No allowed stage transition is available. Required evidence and approvals remain in force.', pending: true }
    const reason = await ctx.ask<string>({ kind: 'text', title: 'What is the reason or note for this stage action?', required: transition.requiresReason, maxLength: 4000 })
    if (await ctx.ask<string>({ kind: 'review', title: 'Confirm this candidate stage action.', rows: [{ label: 'Candidate', value: card.candidateName }, { label: 'Action', value: transition.label }, { label: 'Note', value: reason }] }) !== 'confirm') return journey(ctx, true)
    const saved = await inlineRequest(ctx, 'Recording the reviewed stage action…', async () => { const response = await recordApplicationDecision(selected, transition, reason); return { ...response, data: response.data as { message?: string; status?: string; currentStatus?: string } | null } })
    return saved ? { message: saved.message || `Candidate decision recorded: ${saved.status || saved.currentStatus}.`, patch: { positionId: position.id, candidateId: card.candidateId, applicationId: selected }, pending: saved.status === 'Pending Approval' } : { message: 'The stage action could not be confirmed.', pending: true }
  }
  const rows = (await getRecruitmentHiringCases(ctx.clientId)).filter(row => row.clientId === ctx.clientId && row.status !== 'Superseded')
  const chosen = await rowPick(ctx, rows, batch ? 'Which job’s candidate profiles should we process in bulk?' : 'Which hiring journey should we continue?', row => `${row.positionName} · ${row.workOrderNumber}`)
  if (!chosen) return { message: 'No current hiring journey was selected.', pending: true }
  const current = await getRecruitmentHiringCase(chosen.id)
  if (!current || current.clientId !== ctx.clientId) return { message: 'The selected hiring journey could not be confirmed.', pending: true }
  const patch = { workOrderId: current.workOrderId, requisitionId: current.requisitionId || undefined, positionId: current.positionId || undefined, candidateId: 0, applicationId: 0, interviewId: 0, offerId: 0, rosterId: 0 }
  if (batch) {
    const action = await ctx.ask<string>({ kind: 'choice', title: 'What should we do with the client profile batch?', choices: [{ value: 'create', label: 'Create a reviewed candidate batch' }, { value: 'approve', label: 'Approve a saved batch' }, { value: 'forward', label: 'Forward an approved batch' }] })
    if (action === 'create') {
      const applications = (await getApplications()).filter(row => row.clientId === ctx.clientId && row.positionId === current.positionId)
      const ids = await ctx.ask<number[]>({ kind: 'multi', title: 'Which candidate applications belong in this batch?', choices: applications.map(row => ({ value: row.id, label: `${row.candidateName} · ${row.applicationCode}` })) })
      if (await ctx.ask<string>({ kind: 'review', title: 'Create this candidate submission batch?', rows: [{ label: 'Job', value: current.positionName }, { label: 'Candidates', value: applications.filter(row => ids.includes(row.id)).map(row => row.candidateName) }] }) !== 'confirm') return journey(ctx, false, true)
      const saved = await inlineRequest(ctx, 'Creating the reviewed profile batch…', () => createRecruitmentProfileBatch(current.id, ids))
      return { message: saved ? `${saved.batchNumber}: ${saved.status} · ${saved.items.length} candidate profiles. Approval and forwarding remain separate actions.` : 'Batch creation could not be confirmed.', patch, pending: true }
    }
    const batches = await getRecruitmentProfileBatches(current.id)
    const selected = await rowPick(ctx, batches, 'Which saved profile batch should we review?', row => `${row.batchNumber} · ${row.status}`)
    if (!selected) return { message: 'No saved profile batch was selected.', pending: true }
    if (await ctx.ask<string>({ kind: 'review', title: action === 'approve' ? 'Approve this reviewed batch?' : 'Forward this batch to the client?', rows: [{ label: 'Batch', value: selected.batchNumber }, { label: 'Status', value: selected.status }] }) !== 'confirm') return journey(ctx, false, true)
    const saved = await inlineRequest(ctx, action === 'approve' ? 'Approving the profile batch…' : 'Forwarding the profile batch…', () => action === 'approve' ? approveRecruitmentProfileBatch(selected.id) : forwardRecruitmentProfileBatch(selected.id))
    return { message: saved ? `${saved.batchNumber}: ${saved.status} · ${saved.items.length} candidate profiles.` : 'The batch action could not be confirmed.', patch, pending: true }
  }
  const action = await ctx.ask<string>({ kind: 'choice', title: 'What should we review in this hiring journey?', choices: [{ value: 'documents', label: 'Prepare or review required documents and MoM/signatures' }, { value: 'move', label: 'Review the permitted next stage action' }] })
  if (action === 'documents') return runRecruitmentCaseDocumentsWorkflow(ctx, current)
  const transitions = await getRecruitmentHiringCaseTransitions(current.id)
  const outcome = await ctx.ask<string>({ kind: 'choice', title: 'Which permitted hiring-stage action should we take?', choices: transitions.map(row => ({ value: row.outcomeCode, label: row.actionLabel })) })
  const transition = transitions.find(row => row.outcomeCode === outcome)
  if (!transition) return { message: 'No allowed hiring-stage action was selected.', pending: true }
  const reason = await ctx.ask<string>({ kind: 'text', title: 'What is the reason for this hiring-stage action?', required: transition.requiresReason, maxLength: 4000 })
  if (await ctx.ask<string>({ kind: 'review', title: 'Confirm this hiring journey action.', rows: [{ label: 'Job', value: current.positionName }, { label: 'Action', value: transition.actionLabel }, { label: 'Note', value: reason }] }) !== 'confirm') return journey(ctx)
  const saved = await inlineRequest(ctx, 'Recording the reviewed hiring-stage action…', () => advanceRecruitmentHiringCase(current.id, reason, outcome))
  return saved ? { message: saved.advanceMessage || `Hiring journey: ${saved.currentStageName}.`, patch, pending: saved.advanceStatus === 'Pending Approval' } : { message: 'The hiring-stage action could not be confirmed. Required documents and approvals remain in force.', patch, pending: true }
}

export async function runRecruitmentPlanningWorkflow(task: RecruitmentAgenticTaskId, ctx: InlineWorkflowContext): Promise<InlineWorkflowResult> {
  ctx.status('Loading the existing hiring records…')
  if (task === 'work-order') return workOrder(ctx)
  if (task === 'hiring-request' || task === 'hiring-review') return request(ctx, task === 'hiring-review')
  if (task === 'jd' || task === 'jd-approval') return jd(ctx, task === 'jd-approval')
  if (task === 'publish-job') return publish(ctx)
  if (task === 'hiring-journey' || task === 'candidate-journey' || task === 'profile-batches') return journey(ctx, task === 'candidate-journey', task === 'profile-batches')
  return { message: 'This guided action is not available for the current hiring stage.', pending: true }
}
