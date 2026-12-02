import type { InlineWorkflowContext, InlineWorkflowResult } from '../inlineWorkflow'
import { InlineWorkflowCancelled, inlineOperation } from '../inlineWorkflow'
import { getJsonResult } from '../../../services/apiClient'
import { createSimilarRecruitmentPipeline, normalizeRecruitmentOrchestrationLookups, saveRecruitmentPipelineConfiguration } from '../../../services/recruitmentOrchestrationService'
import { validateRecruitmentPipelineConfiguration, recruitmentPipelineStageTypePatch } from '../../../utils/recruitmentPipelineValidation'
import { pipelineOwnershipLegend } from '../../../utils/recruitmentPipelineOwnership'
import { blankRecruitmentPipelineVersion, recruitmentPipelineIdentity, standardRecruitmentHiringFlow } from '../../../utils/recruitmentPipelineDefaults'
import type { AuthRole, AuthUser } from '../../../types/payroll'
import type { RecruitmentOrchestrationLookups, RecruitmentPipelineDefinition, RecruitmentPipelineDetail, RecruitmentPipelineStage,
  RecruitmentPipelineVersion, RecruitmentPipelineTransition, RecruitmentPipelineTransitionRule, RecruitmentPipelineStageAction,
  RecruitmentStageAttachmentRequirement, RecruitmentStageProcessDocumentRequirement, RecruitmentStageActionRecipient,
  RecruitmentStageDefaultPanelMember, RecruitmentInterviewStageCompetency } from '../../../types/recruitmentOrchestration'

type Choice<T extends string | number = string | number> = { value: T; label: string; description?: string }
export type PipelineWorkflowDraft = { definition: RecruitmentPipelineDefinition; version: RecruitmentPipelineVersion }
type PipelineWorkflowOptions = { pipelineOnly?: boolean; clientName?: string; initialDraft?: PipelineWorkflowDraft; onDraft?: (draft: PipelineWorkflowDraft) => void; onSaved?: (draft: PipelineWorkflowDraft) => void }
const stageTypes = ['Screening', 'ATS', 'ExternalForm', 'Documents', 'Interview', 'HR', 'Approval', 'PreOnboarding', 'Offer', 'Joining', 'Rejected', 'Withdrawn', 'Completed']
const ruleTypes = ['ATS_SCORE', 'RESUME_REQUIRED', 'MANDATORY_DOCUMENTS_COMPLETE', 'OFFER_ACCEPTED', 'INTERVIEW_RESULT', 'INTERVIEW_SCORE', 'PANEL_FEEDBACK_COMPLETE']
const documentTypes = ['WORK_ORDER', 'JD_ANNEXURE', 'MOM', 'SIGNED_MOM', 'SCORE_ANNEXURE', 'HR_PROPOSAL', 'JOINING_INTIMATION', 'CANDIDATE_PACK']
const ruleBooleans = new Set(['RESUME_REQUIRED', 'MANDATORY_DOCUMENTS_COMPLETE', 'OFFER_ACCEPTED', 'PANEL_FEEDBACK_COMPLETE'])
// Exact names, purposes and explicit references from the existing Designer's standard flows.
const standardStageSuggestions: Record<'Position' | 'Application' | 'Hybrid', Array<{ name: string; type: string; reference?: string }>> = {
  Position: [
    { name: 'Order for Hiring (Work Order issued)', type: 'Screening', reference: 'ORDER_FOR_HIRING' }, { name: 'Sharing of Profiles for Interview', type: 'Screening', reference: 'SHARING_PROFILES' },
    { name: 'Interview / Panel Assessment', type: 'Interview', reference: 'PANEL_ASSESSMENT' }, { name: 'Signing of MOM', type: 'Approval', reference: 'SIGNING_MOM' },
    { name: 'Negotiation with Selected Candidate(s) & Sharing of MOM with HR Division', type: 'HR', reference: 'NEGOTIATION_AND_MOM_TO_HR' }, { name: 'Conveying of Approval by HR Division', type: 'Approval', reference: 'HR_DIVISION_APPROVAL' },
    { name: 'Issuance of Offer to Selected Candidate', type: 'Offer', reference: 'OFFER_ISSUANCE' }, { name: 'Conveying of Joining Date', type: 'Completed', reference: 'JOINING_DATE' }, { name: 'Rejected', type: 'Rejected', reference: 'REJECTED' },
  ],
  Hybrid: [
    { name: 'Work Order Intake', type: 'Screening' }, { name: 'Hiring Request and Approval', type: 'Approval' }, { name: 'JD and Publishing', type: 'Screening' }, { name: 'Resume Screening', type: 'ATS' },
    { name: 'Stakeholder Review', type: 'Screening' }, { name: 'Interview Coordination', type: 'Interview' }, { name: 'Decision and Offer', type: 'Offer' }, { name: 'Joining Readiness', type: 'Joining' }, { name: 'Hired', type: 'Completed' }, { name: 'Not Selected', type: 'Rejected' },
  ],
  Application: [
    { name: 'Application Screening', type: 'Screening' }, { name: 'ATS Resume Match', type: 'ATS' }, { name: 'Stakeholder Review', type: 'Screening' }, { name: 'Technical Interview', type: 'Interview' },
    { name: 'HR Review', type: 'HR' }, { name: 'Offer', type: 'Offer' }, { name: 'Hired', type: 'Completed' }, { name: 'Not Selected', type: 'Rejected' },
  ],
}
const normalizeCode = (text: string) => text.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')
const choices = <const T extends string | number,>(values: readonly T[]): Choice<T>[] => values.map(value => ({ value, label: String(value).replaceAll('_', ' ') }))
const copy = <T,>(value: T): T => structuredClone(value)
const text = (ctx: InlineWorkflowContext, title: string, value = '', required = true, maxLength = 1000) => ctx.ask<string>({ kind: 'text', title, initialValue: value, required, maxLength })
const number = (ctx: InlineWorkflowContext, title: string, value: number, min = 0, max = 1_000_000_000, precision = 0) => {
  const presets = /how many stages|how many openings/i.test(title) ? [1, 2, 3, 5, 10]
    : /days/i.test(title) && /sla|target/i.test(title) ? [0, 7, 15, 30, 45]
      : /hours/i.test(title) ? [0, 4, 8, 24, 48, 72] : undefined
  return ctx.ask<number>({ kind: 'number', title, initialValue: value, min, max, precision, suggestions: presets?.filter(item => item >= min && item <= max) })
}
const choose = <const T extends string | number,>(ctx: InlineWorkflowContext, title: string, options: Choice<T>[], preferred?: string | number) =>
  ctx.ask<T>({ kind: 'choice', title, choices: options, initialValue: options.find(option => option.value === preferred)?.value })
const yes = async (ctx: InlineWorkflowContext, title: string, value = false) => await choose(ctx, title, [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }], value ? 'yes' : 'no') === 'yes'
const multi = <T extends string | number,>(ctx: InlineWorkflowContext, title: string, options: Choice[], value: T[] = [], required = false) => ctx.ask<T[]>({ kind: 'multi', title, choices: options, initialValue: value, required })
const optionalId = async (ctx: InlineWorkflowContext, title: string, options: Choice<number>[], value?: number | null) => await choose(ctx, title,
  [{ value: 0, label: 'None / keep unconfigured' }, ...options, ...(value && !options.some(option => option.value === value) ? [{ value, label: `Saved selection #${value}` }] : [])], value || 0) || null

async function read<T>(ctx: InlineWorkflowContext, title: string, path: string): Promise<T> {
  for (;;) {
    ctx.status(title)
    let response: { ok: boolean; data: T | null; error?: string }
    try { response = await getJsonResult<T | null>(path, null, { loader: false, toast: false }) }
    catch (problem) { response = { ok: false, data: null, error: problem instanceof Error ? problem.message : 'The configuration check could not be completed.' } }
    if (!ctx.alive()) throw new InlineWorkflowCancelled()
    if (response.ok && response.data !== null) return response.data
    ctx.say(response.error || 'The saved configuration could not be checked. No changes were made.', 'error')
    if (await choose(ctx, 'Shall we retry this configuration check?', [{ value: 'retry', label: 'Retry' }, { value: 'cancel', label: 'Keep answers and return' }], 'retry') !== 'retry') throw new InlineWorkflowCancelled()
  }
}

/** Shared inline collection controls preserve untouched rows and support repeated rule/action types. */
async function collection<T extends { id: number }>(ctx: InlineWorkflowContext, title: string, rows: T[], label: (row: T) => string,
  blank: () => T, edit: (row: T) => Promise<T>): Promise<T[]> {
  const result = copy(rows)
  for (;;) {
    const operation = await choose(ctx, `What would you like to change in ${title}?`, [
      { value: 'done', label: 'Keep these entries and continue' }, { value: 'add', label: 'Add an entry' },
      ...(result.length ? [{ value: 'edit', label: 'Edit an entry' }, { value: 'remove', label: 'Remove an entry' }, { value: 'move', label: 'Change entry order' }] : []),
    ], 'done')
    if (operation === 'done') return result
    if (operation === 'add') { result.push(await edit(blank())); continue }
    const selected = Number(await choose(ctx, `Which entry in ${title}?`, result.map(row => ({ value: row.id, label: label(row) }))))
    const index = result.findIndex(row => row.id === selected)
    if (index < 0) continue
    if (operation === 'edit') result[index] = await edit(result[index])
    else if (operation === 'remove') result.splice(index, 1)
    else if (operation === 'move') { const target = await number(ctx, 'Which position should this entry have?', index + 1, 1, result.length); const [moved] = result.splice(index, 1); result.splice(target - 1, 0, moved) }
  }
}

export async function runRecruitmentPipelineWorkflow(ctx: InlineWorkflowContext, options: PipelineWorkflowOptions = {}): Promise<InlineWorkflowResult> {
  if (!ctx.permissions.some(value => ['settings.manage', 'recruitment.manage', 'recruitment.configuration.manage'].includes(value))) throw new Error('Pipeline configuration access is required.')
  if (!ctx.clientId || ctx.context.clientId !== ctx.clientId) throw new Error('Select the client before configuring its hiring process.')
  let temporary = -1
  const id = () => temporary--
  const definitions = (await read<RecruitmentPipelineDefinition[]>(ctx, 'Checking saved client processes…', `/api/recruitment-orchestration/pipelines?clientId=${ctx.clientId}`)).filter(row => row.clientId === ctx.clientId)
  const mode = options.pipelineOnly ? options.initialDraft?.definition.id || ctx.context.pipelineDefinitionId || 'new' : await choose<string | number>(ctx, 'Would you like to create a custom process or edit a saved process?', [
    { value: 'new', label: 'Create a custom process' }, { value: 'copy', label: 'Copy a saved process, then customize it' },
    ...definitions.map(row => ({ value: row.id, label: `Edit ${row.pipelineName}` })),
  ], definitions.some(row => row.id === ctx.context.pipelineDefinitionId) ? ctx.context.pipelineDefinitionId : 'new')
  let definition: RecruitmentPipelineDefinition = { id: 0, clientId: ctx.clientId, clientName: '', pipelineCode: '', pipelineName: '', description: '', isActive: true }
  let version: RecruitmentPipelineVersion = { id: 0, pipelineDefinitionId: 0, versionNumber: 1, status: 'Draft', scopeType: 'Hybrid', slaMode: 'StageEntry', overallSlaMinutes: 0, stages: [], transitions: [], allRejectedRollback: { enabled: false, targetStageCode: '' } }
  let expectedConfigurationHash: string | undefined
  let fresh = mode === 'new'
  if (options.pipelineOnly && options.initialDraft) {
    definition = copy(options.initialDraft.definition); version = copy(options.initialDraft.version)
    if (definition.clientId !== ctx.clientId) throw new Error('This pipeline draft belongs to another client.')
    expectedConfigurationHash = version.configurationHash
    fresh = !definition.id
  } else if (typeof mode === 'number') {
    const detail = await read<RecruitmentPipelineDetail>(ctx, 'Loading the saved process…', `/api/recruitment-orchestration/pipelines/${mode}`)
    if (detail.definition.clientId !== ctx.clientId) throw new Error('This process does not belong to the selected client.')
    definition = copy(detail.definition)
    const selected = detail.versions.find(row => row.id === ctx.context.pipelineVersionId) || detail.versions.find(row => row.id === definition.currentPublishedVersionId)
      || [...detail.versions].sort((a, b) => b.versionNumber - a.versionNumber)[0]
    if (selected) version = await read<RecruitmentPipelineVersion>(ctx, 'Loading process stages and mappings…', `/api/recruitment-orchestration/pipeline-versions/${selected.id}`)
    expectedConfigurationHash = version.configurationHash
  } else if (mode === 'copy') {
    const sources = await read<RecruitmentPipelineDefinition[]>(ctx, 'Checking accessible source processes…', '/api/recruitment-orchestration/pipelines')
    if (!sources.length) throw new Error('No accessible process is available to copy. Start a custom process instead.')
    const sourceId = Number(await choose(ctx, 'Which process should we copy?', sources.map(row => ({ value: row.id, label: `${row.pipelineName} · ${row.clientName || `Client #${row.clientId}`}` }))))
    const source = await read<RecruitmentPipelineDetail>(ctx, 'Loading the source versions…', `/api/recruitment-orchestration/pipelines/${sourceId}`)
    if (!source.versions.length) throw new Error('This process has no saved version to copy. Start a custom process instead.')
    const sourceVersionId = Number(await choose(ctx, 'Which saved version should we copy?', source.versions.map(row => ({ value: row.id, label: `Version ${row.versionNumber} · ${row.status}` })), source.definition.currentPublishedVersionId || source.versions[0]?.id))
    let name = `${source.definition.pipelineName} copy`, pipelineCode = normalizeCode(name)
    for (;;) {
      name = await text(ctx, 'What should the copied process be called?', name, true, 180)
      pipelineCode = normalizeCode(await text(ctx, 'What code should identify this copied process?', pipelineCode, true, 100))
      if (await ctx.ask<string>({ kind: 'review', title: 'Create this separate process draft?', rows: [{ label: 'Source', value: source.definition.pipelineName }, { label: 'Source version', value: sourceVersionId }, { label: 'Target client', value: ctx.clientId }, { label: 'New name', value: name }, { label: 'New code', value: pipelineCode }] }) === 'confirm') break
    }
    for (;;) {
      ctx.status('Copying the reviewed process…')
      let response: Awaited<ReturnType<typeof createSimilarRecruitmentPipeline>>
      try { response = await inlineOperation(ctx, `Copy hiring process ${sourceId} to client ${ctx.clientId}: ${pipelineCode}`, () => createSimilarRecruitmentPipeline(sourceId, { sourceVersionId, targetClientId: ctx.clientId, pipelineName: name, pipelineCode })) }
      catch (problem) { if (problem instanceof InlineWorkflowCancelled) throw problem; response = { ok: false, data: null, status: 0, error: problem instanceof Error ? problem.message : 'The copy could not be confirmed.' } }
      if (!ctx.alive()) throw new InlineWorkflowCancelled()
      if (response.ok && response.data) {
        definition = copy(response.data.definition); version = copy(response.data.version)
        if (definition.clientId !== ctx.clientId) throw new Error('The copied process returned a different client. Review its saved state before continuing.')
        expectedConfigurationHash = version.configurationHash
        for (const warning of response.data.warnings) ctx.say(warning, 'info')
        break
      }
      ctx.say(response.error || 'The copy could not be confirmed. Your chosen source and name are retained.', 'error')
      if (await choose(ctx, 'Retry the copy with the same reviewed details?', [{ value: 'retry', label: 'Retry explicitly' }, { value: 'cancel', label: 'Keep answers and return' }]) !== 'retry') throw new InlineWorkflowCancelled()
    }
  }
  if (options.pipelineOnly && fresh && !options.initialDraft) {
    definition = { ...definition, clientName: options.clientName || '', ...recruitmentPipelineIdentity(ctx.clientId, options.clientName || '', definitions) }
    version = blankRecruitmentPipelineVersion(0)
  }
  if (version.pipelineDefinitionId && version.pipelineDefinitionId !== definition.id) throw new Error('The saved version does not belong to this process.')
  if (options.pipelineOnly) options.onDraft?.(copy({ definition, version }))
  let lookups: RecruitmentOrchestrationLookups = { lookupSources: [], attachmentConfigurations: [], attachmentFieldConfigurations: [], workflows: [], forms: [], positions: [], atsProfiles: [] }, lookupsLoaded = false
  const loadMappings = async () => {
    if (lookupsLoaded) return
    lookups = normalizeRecruitmentOrchestrationLookups(await read<RecruitmentOrchestrationLookups>(ctx, 'Loading existing forms, documents, workflows and templates…', `/api/recruitment-orchestration/lookups?clientId=${ctx.clientId}`), ctx.clientId)
    lookupsLoaded = true
  }
  if (!options.pipelineOnly) await loadMappings()
  let security: { users: AuthUser[]; roles: AuthRole[] } | null = null
  const securityOptions = async () => {
    if (security) return security
    const [userResult, roleResult] = await Promise.all([getJsonResult<AuthUser[]>('/api/security/users', [], { loader: false, toast: false }), getJsonResult<AuthRole[]>('/api/security/roles', [], { loader: false, toast: false })])
    security = { users: (userResult.ok ? userResult.data : []).filter(row => row.isActive && (!row.clientId || row.clientId === ctx.clientId)), roles: roleResult.ok ? roleResult.data : [] }
    if (!userResult.ok || !roleResult.ok) ctx.say('Some user/role choices are not visible with this account. Existing grants remain available; no new grants are invented.', 'info')
    return security
  }
  const workflowOptions = (type: string) => lookups.workflows.filter(row => row.isActive && (!row.clientId || row.clientId === ctx.clientId) && row.resourceType === type).map(row => ({ value: row.id, label: `${row.name} · ${row.code}` }))
  const templateOptions = () => (lookups.templates || []).filter(row => row.isActive).map(row => ({ value: row.id, label: `${row.templateName} · ${row.templateCode}` }))
  const formOptions = () => lookups.forms.filter(row => (!row.clientId || row.clientId === ctx.clientId) && row.currentPublishedVersionId).map(row => ({ value: row.currentPublishedVersionId!, label: `${row.formName} · ${row.formCode}` }))
  const makeStage = (position: number): RecruitmentPipelineStage => ({ id: id(), pipelineVersionId: version.id, stageCode: `STAGE_${position}`, stageName: `Stage ${position}`, stageType: 'Screening', cardScope: version.scopeType === 'Position' ? 'Position' : 'Application', stageNumber: position, displayOrder: position,
    slaDurationMinutes: 2880, slaWarningMinutes: 240, targetOffsetMinutes: null, stakeholderCode: '', allowPause: true, pauseBehavior: 'ShiftStageAndOverall', approvalWorkflowId: null,
    requiresApproval: false, calendarEnabled: false, allowSkip: false, isInitial: position === 1, isTerminal: false, isActive: true, actions: [], atsConfiguration: null, externalFormConfiguration: null, offerConfiguration: null, interviewConfiguration: null, attachmentRequirements: [], processDocumentRequirements: [], defaultPanelMembers: [] })
  const makeTransition = (from: RecruitmentPipelineStage, to: RecruitmentPipelineStage, order: number): RecruitmentPipelineTransition => ({ id: id(), pipelineVersionId: version.id, fromStageId: from.id, toStageId: to.id, fromStageCode: from.stageCode, toStageCode: to.stageCode,
    outcomeCode: `TO_${to.stageCode}`, actionLabel: `Move to ${to.stageName}`, approvalWorkflowId: null, requiresReason: false, isActive: true, displayOrder: order, rules: [] })
  const editRule = async (rule: RecruitmentPipelineTransitionRule): Promise<RecruitmentPipelineTransitionRule> => {
    const next = copy(rule)
    next.ruleType = await choose(ctx, 'Which condition should this transition check?', choices(ruleTypes), next.ruleType)
    const numeric = ['ATS_SCORE', 'INTERVIEW_SCORE'].includes(next.ruleType), boolean = ruleBooleans.has(next.ruleType)
    next.comparisonOperator = await choose(ctx, 'How should this condition be compared?', choices(numeric ? ['EQ', 'NE', 'GT', 'GTE', 'LT', 'LTE'] : boolean ? ['EQ', 'NE'] : ['EQ', 'NE', 'CONTAINS', 'NOT_CONTAINS']), next.comparisonOperator)
    next.decimalValue = numeric ? await number(ctx, 'What numeric result is required?', next.decimalValue || next.integerValue || 0, 0, 1_000_000_000, 4) : null
    next.integerValue = null
    next.booleanValue = boolean ? await yes(ctx, 'Should this condition be true?', next.booleanValue ?? true) : null
    next.textValue = !numeric && !boolean ? await text(ctx, 'What result text should be matched?', next.textValue || 'Passed') : null
    next.isMandatory = await yes(ctx, 'Must this condition pass before the transition?', next.isMandatory)
    next.errorMessage = await text(ctx, 'What message should explain a failed condition?', next.errorMessage, false)
    return next
  }
  const editTransition = async (source: RecruitmentPipelineTransition): Promise<RecruitmentPipelineTransition> => {
    const next = copy(source)
    next.fromStageId = Number(await choose(ctx, 'Which stage does this action start from?', version.stages.map(row => ({ value: row.id, label: row.stageName })), next.fromStageId))
    next.toStageId = Number(await choose(ctx, 'Which stage does this action move to?', version.stages.filter(row => row.id !== next.fromStageId).map(row => ({ value: row.id, label: row.stageName })), next.toStageId))
    next.fromStageCode = version.stages.find(row => row.id === next.fromStageId)!.stageCode; next.toStageCode = version.stages.find(row => row.id === next.toStageId)!.stageCode
    next.actionLabel = await text(ctx, 'What should the transition action be called?', next.actionLabel, true, 180)
    next.outcomeCode = normalizeCode(await text(ctx, 'What code identifies its outcome?', next.outcomeCode, true, 100))
    next.approvalWorkflowId = await optionalId(ctx, 'Does this transition require a workflow approval?', workflowOptions('RecruitmentPipelineTransition'), next.approvalWorkflowId)
    next.requiresReason = await yes(ctx, 'Must the user provide a reason?', next.requiresReason)
    next.isActive = await yes(ctx, 'Is this transition active?', next.isActive)
    next.rules = (await collection(ctx, `conditions for ${next.actionLabel}`, next.rules, row => `${row.ruleType} ${row.comparisonOperator} ${row.decimalValue ?? row.textValue ?? row.booleanValue}`, () => ({ id: id(), transitionId: next.id, ruleType: 'ATS_SCORE', comparisonOperator: 'GTE', decimalValue: 60, isMandatory: true, errorMessage: '', displayOrder: next.rules.length + 1 }), editRule)).map((row, index) => ({ ...row, transitionId: next.id, displayOrder: index + 1 }))
    return next
  }
  const editRecipient = async (source: RecruitmentStageActionRecipient): Promise<RecruitmentStageActionRecipient> => {
    const next = copy(source)
    next.recipientType = await choose(ctx, 'Who should receive this stage notification?', choices(['Candidate', 'InterviewPanelMembers', 'StageDefaultPanelMembers', 'SpecificUser', 'UserRole', 'StaticEmail', 'HiringRequester', 'PositionRecruiter']), next.recipientType)
    next.userId = null; next.roleCode = ''; next.emailAddress = ''
    if (next.recipientType === 'SpecificUser') next.userId = await optionalId(ctx, 'Which user should receive the notification?', (await securityOptions()).users.map(row => ({ value: row.id, label: `${row.displayName} · ${row.email}` })), source.userId)
    if (next.recipientType === 'UserRole') {
      const roles = (await securityOptions()).roles.map(row => ({ value: row.code, label: row.name }))
      if (source.roleCode && !roles.some(row => row.value === source.roleCode)) roles.push({ value: source.roleCode, label: `Saved role · ${source.roleCode}` })
      if (!roles.length) throw new Error('No permitted role is available. Keep the notification recipient or choose another recipient type.')
      next.roleCode = await choose(ctx, 'Which user role should receive the notification?', roles, source.roleCode)
    }
    if (next.recipientType === 'StaticEmail') next.emailAddress = await text(ctx, 'What email address should receive it?', source.emailAddress, true, 254)
    return next
  }
  const editStage = async (source: RecruitmentPipelineStage): Promise<RecruitmentPipelineStage> => {
    const stage = copy(source), prefix = () => stage.stageName
    const suggestions = options.pipelineOnly ? standardRecruitmentHiringFlow(0, version.scopeType || 'Hybrid').stages.map(row => ({ name: row.stageName, type: row.stageType, reference: row.stageCode })) : standardStageSuggestions[version.scopeType || 'Application']
    const savedName = stage.id > 0 || !/^Stage \d+$/.test(stage.stageName) ? stage.stageName : ''
    const name = await ctx.ask<string>({ kind: 'choice', title: 'Which name should this hiring stage use?', description: 'Choose a familiar step from the existing standard hiring process, keep its saved name, or enter your own. You can review its purpose next.', choices: [
      ...(savedName && !suggestions.some(row => row.name === savedName) ? [{ value: savedName, label: `Keep current name · ${savedName}` }] : []),
      ...suggestions.map(row => ({ value: row.name, label: row.name })), { value: '__custom__', label: 'Other / use my own name' },
    ], initialValue: savedName || suggestions[Math.min(stage.displayOrder - 1, suggestions.length - 1)]?.name })
    stage.stageName = name === '__custom__' ? await text(ctx, 'What is this stage called?', savedName, true, 180) : name
    const suggested = suggestions.find(row => row.name === name)
    const reference = stage.id > 0 ? stage.stageCode : suggested?.reference || normalizeCode(stage.stageName) || stage.stageCode
    const referenceChoice = await ctx.ask<string>({ kind: 'choice', title: `${prefix()}: keep the suggested stage reference?`, description: 'This short reference links the process steps. The suggested value is ready to use; change it only when you need a different reference.', choices: [{ value: 'suggested', label: `Use ${reference}` }, { value: 'custom', label: 'Use my own reference' }], initialValue: 'suggested' })
    stage.stageCode = reference
    if (referenceChoice === 'custom') {
      for (;;) {
        const entered = normalizeCode(await text(ctx, `What short reference should identify ${prefix()}?`, reference, true, 100))
        if (entered) { stage.stageCode = entered; break }
        ctx.say('Use at least one letter or number in the stage reference. The suggested reference is still available.', 'error')
      }
    }
    const previousType = stage.stageType
    stage.stageType = await choose(ctx, `${prefix()}: what kind of step is it?`, choices(stageTypes), stage.id < 0 && suggested ? suggested.type : stage.stageType)
    if (previousType !== stage.stageType) Object.assign(stage, recruitmentPipelineStageTypePatch(stage, stage.stageType))
    const allowedScopes = choices<'Position' | 'Application'>(version.scopeType === 'Hybrid' ? ['Position', 'Application'] : [version.scopeType === 'Position' ? 'Position' : 'Application'])
    stage.cardScope = await choose(ctx, `${prefix()}: is this a hiring-demand or candidate step?`, allowedScopes, stage.cardScope)
    if (version.slaMode === 'CumulativeFromAnchor') stage.targetOffsetMinutes = Math.round(await number(ctx, `${prefix()}: what is the cumulative target in days?`, (stage.targetOffsetMinutes || 0) / 1440, 0, 10000, 2) * 1440)
    else stage.slaDurationMinutes = Math.round(await number(ctx, `${prefix()}: complete within how many hours?`, stage.slaDurationMinutes / 60, 0, 100000, 2) * 60)
    const groups = await multi<string>(ctx, `${prefix()}: which additional settings would you like to review?`, [
      { value: 'controls', label: 'SLA warnings, pause, approval and stage flags' }, ...(ctx.permissions.includes('settings.manage') ? [{ value: 'access', label: 'Responsible team and permitted roles/users' }] : []),
      { value: 'purpose', label: `${stage.stageType} settings (ATS, form, interview or offer)` }, { value: 'documents', label: 'Required candidate and process documents' }, { value: 'actions', label: 'Stage actions and notification recipients' },
    ], stage.id < 0 && ['ATS', 'ExternalForm', 'Documents', 'PreOnboarding', 'Interview', 'Offer'].includes(stage.stageType) ? ['purpose'] : [])
    if (groups.includes('controls')) {
      stage.stakeholderCode = normalizeCode(await text(ctx, `${prefix()}: what is the SLA stakeholder code?`, stage.stakeholderCode || '', false, 100))
      stage.slaWarningMinutes = Math.round(await number(ctx, `${prefix()}: warn how many hours before its deadline?`, stage.slaWarningMinutes / 60, 0, 100000, 2) * 60)
      stage.allowPause = await yes(ctx, `${prefix()}: allow SLA pause with a reason?`, stage.allowPause ?? true)
      stage.pauseBehavior = await choose(ctx, `${prefix()}: how should a pause affect due dates?`, choices(['ShiftStageAndOverall', 'ShiftStageOnly', 'NoShift']), stage.pauseBehavior || 'ShiftStageAndOverall')
      stage.approvalWorkflowId = await optionalId(ctx, `${prefix()}: which approval workflow applies?`, workflowOptions('RecruitmentPipelineTransition'), stage.approvalWorkflowId)
      stage.requiresApproval = Boolean(stage.approvalWorkflowId)
      stage.calendarEnabled = await yes(ctx, `${prefix()}: enable its calendar?`, stage.calendarEnabled)
      stage.allowSkip = await yes(ctx, `${prefix()}: allow controlled skipping?`, stage.allowSkip)
      stage.isActive = await yes(ctx, `${prefix()}: is this stage active?`, stage.isActive)
    }
    if (groups.includes('access') && ctx.permissions.includes('settings.manage')) {
        const access = stage.accessPolicy || { ownerType: 'Unassigned' as const, departmentLabel: '', restricted: false, allowedRoleCodes: [], allowedUserIds: [] }
        access.ownerType = await choose(ctx, `${prefix()}: which team owns this stage?`, pipelineOwnershipLegend.map(row => ({ value: row.ownerType, label: row.label })), access.ownerType)
        access.departmentLabel = await text(ctx, `${prefix()}: what department/team label should appear?`, access.departmentLabel, false, 100)
        access.restricted = await yes(ctx, `${prefix()}: restrict access to assigned roles or users?`, access.restricted)
        if (access.restricted) {
          const security = await securityOptions()
          access.allowedRoleCodes = await multi<string>(ctx, `${prefix()}: which roles are allowed?`, [...security.roles.map(row => ({ value: row.code, label: row.name })), ...access.allowedRoleCodes.filter(value => !security.roles.some(row => row.code === value)).map(value => ({ value, label: `Saved role · ${value}` }))], access.allowedRoleCodes)
          access.allowedUserIds = await multi<number>(ctx, `${prefix()}: which users are allowed?`, [...security.users.map(row => ({ value: row.id, label: `${row.displayName} · ${row.email}` })), ...access.allowedUserIds.filter(value => !security.users.some(row => row.id === value)).map(value => ({ value, label: `Saved user #${value}` }))], access.allowedUserIds)
        }
        stage.accessPolicy = access
    }
    if (groups.includes('purpose')) {
      if (stage.stageType === 'ATS') {
        const value = stage.atsConfiguration || { id: 0, pipelineStageId: stage.id, scoringProfileId: null, minimumAdvanceScore: 60, maximumRejectScore: 30, autoScoreOnEntry: true, autoAdvance: false, autoReject: false, requireHumanConfirmation: true, advanceOutcomeCode: 'SHORTLIST', rejectOutcomeCode: 'REJECT' }
        value.scoringProfileId = await optionalId(ctx, `${prefix()}: which ATS scoring profile applies?`, lookups.atsProfiles.filter(row => row.isActive).map(row => ({ value: row.id, label: row.profileName })), value.scoringProfileId)
        value.minimumAdvanceScore = await number(ctx, `${prefix()}: what minimum score permits advance?`, value.minimumAdvanceScore, 0, 100, 2)
        value.maximumRejectScore = await number(ctx, `${prefix()}: what maximum score permits rejection?`, value.maximumRejectScore, 0, 100, 2)
        value.autoScoreOnEntry = await yes(ctx, `${prefix()}: score automatically on entry?`, value.autoScoreOnEntry)
        value.autoAdvance = await yes(ctx, `${prefix()}: advance automatically when eligible?`, value.autoAdvance)
        value.autoReject = await yes(ctx, `${prefix()}: reject automatically under its configured rule?`, value.autoReject)
        value.requireHumanConfirmation = await yes(ctx, `${prefix()}: require human confirmation?`, value.requireHumanConfirmation)
        value.advanceOutcomeCode = normalizeCode(await text(ctx, `${prefix()}: what is the advance outcome code?`, value.advanceOutcomeCode, true, 100))
        value.rejectOutcomeCode = normalizeCode(await text(ctx, `${prefix()}: what is the rejection outcome code?`, value.rejectOutcomeCode, true, 100))
        stage.atsConfiguration = value
      }
      if (['ExternalForm', 'Documents', 'PreOnboarding'].includes(stage.stageType)) {
        const value = stage.externalFormConfiguration || { id: 0, pipelineStageId: stage.id, formVersionId: 0, submissionRequired: true, allowSaveDraft: true, actionTokenValidityMinutes: 10080, actionTokenMaximumUses: 20 }
        value.formVersionId = Number(await optionalId(ctx, `${prefix()}: which published candidate form applies?`, formOptions(), value.formVersionId))
        value.submissionRequired = await yes(ctx, `${prefix()}: must the form be submitted before advance?`, value.submissionRequired)
        value.allowSaveDraft = await yes(ctx, `${prefix()}: can the candidate save a draft?`, value.allowSaveDraft)
        value.actionTokenValidityMinutes = await number(ctx, `${prefix()}: how long is its secure action link valid (minutes)?`, value.actionTokenValidityMinutes, 1)
        value.actionTokenMaximumUses = await number(ctx, `${prefix()}: how many link uses are allowed?`, value.actionTokenMaximumUses, 1, 100000)
        stage.externalFormConfiguration = value
      }
      if (stage.stageType === 'Interview') {
        const value = stage.interviewConfiguration || { id: 0, pipelineStageId: stage.id, roundNumber: stage.stageNumber, interviewType: 'Technical', defaultDurationMinutes: 60, minimumPanelCount: 1, minimumPassingScore: 60, scoreInputMode: 'PercentageWeighted' as const, panelAggregationMethod: 'Average' as const, feedbackRequired: true, calendarEnabled: true, allowReschedule: true, competencies: [] }
        value.roundNumber = await number(ctx, `${prefix()}: what round number is this?`, value.roundNumber, 1, 100)
        value.interviewType = await text(ctx, `${prefix()}: what kind of interview is this?`, value.interviewType, true, 100)
        value.defaultDurationMinutes = await number(ctx, `${prefix()}: what is the default duration in minutes?`, value.defaultDurationMinutes, 1, 10080)
        value.minimumPanelCount = await number(ctx, `${prefix()}: what is the minimum panel size?`, value.minimumPanelCount, 1, 100)
        value.minimumPassingScore = await number(ctx, `${prefix()}: what is the minimum passing score?`, value.minimumPassingScore, 0, 100, 2)
        value.scoreInputMode = await choose(ctx, `${prefix()}: how are scores entered?`, choices(['PercentageWeighted', 'Points']), value.scoreInputMode)
        value.panelAggregationMethod = await choose(ctx, `${prefix()}: how are panel scores combined?`, choices(['Average', 'Median', 'Chairperson']), value.panelAggregationMethod)
        value.feedbackRequired = await yes(ctx, `${prefix()}: is panel feedback required?`, value.feedbackRequired)
        value.calendarEnabled = await yes(ctx, `${prefix()}: enable interview calendars?`, value.calendarEnabled)
        value.allowReschedule = await yes(ctx, `${prefix()}: allow rescheduling?`, value.allowReschedule)
        value.competencies = (await collection<RecruitmentInterviewStageCompetency>(ctx, `${prefix()} scoring competencies`, value.competencies, row => row.competencyName || `Competency #${row.competencyId}`,
          () => ({ id: id(), interviewStageConfigurationId: value.id, competencyId: 0, competencyName: '', weightPercent: 0, minimumScore: 0, displayOrder: value.competencies.length + 1 }), async row => {
            row.competencyId = Number(await optionalId(ctx, 'Which interview score component should be used?', (lookups.interviewCompetencies || []).filter(item => item.isActive).map(item => ({ value: item.id, label: item.competencyName })), row.competencyId))
            row.competencyName = (lookups.interviewCompetencies || []).find(item => item.id === row.competencyId)?.competencyName || row.competencyName
            row.weightPercent = await number(ctx, 'What weight (%) should this component carry?', row.weightPercent, 0, 100, 2)
            row.minimumScore = await number(ctx, 'What minimum component score is required?', row.minimumScore, 0, 100, 2)
            return row
          })).map((row, index) => ({ ...row, displayOrder: index + 1 }))
        stage.interviewConfiguration = value
        stage.defaultPanelMembers = (await collection<RecruitmentStageDefaultPanelMember>(ctx, `${prefix()} default panel`, stage.defaultPanelMembers || [], row => row.panelUserName || `User #${row.panelUserId}`,
          () => ({ id: id(), pipelineStageId: stage.id, panelUserId: 0, panelUserName: '', panelRole: 'Panel', isRequired: true, displayOrder: (stage.defaultPanelMembers || []).length + 1 }), async row => {
            row.panelUserId = Number(await optionalId(ctx, 'Which user is on the default panel?', (await securityOptions()).users.map(item => ({ value: item.id, label: `${item.displayName} · ${item.email}` })), row.panelUserId))
            row.panelUserName = (await securityOptions()).users.find(item => item.id === row.panelUserId)?.displayName || row.panelUserName
            row.panelRole = await text(ctx, 'What is this member’s panel role?', row.panelRole, true, 100); row.isRequired = await yes(ctx, 'Is this member required?', row.isRequired); return row
          })).map((row, index) => ({ ...row, displayOrder: index + 1 }))
      }
      if (stage.stageType === 'Offer') {
        const value = stage.offerConfiguration || { id: 0, pipelineStageId: stage.id, offerTemplateId: null, approvalWorkflowId: null, budgetBasis: 'ApprovedMaximum', maximumVariancePercent: 0, requireApprovalWhenVarianceExceeded: false, varianceApprovalWorkflowId: null, candidateResponseValidityDays: 7, requireAcceptedOfferToAdvance: true, negotiationSlaExtensionEnabled: true, negotiationThresholdPercent: 30, negotiationSlaExtensionMinutes: 7200, negotiationSlaStageCodes: '' }
        value.offerTemplateId = await optionalId(ctx, `${prefix()}: which offer template applies?`, (lookups.templates || []).filter(row => row.isActive && row.templateType.toLowerCase().includes('offer')).map(row => ({ value: row.id, label: row.templateName })), value.offerTemplateId)
        value.approvalWorkflowId = await optionalId(ctx, `${prefix()}: which offer approval workflow applies?`, workflowOptions('RecruitmentOffer'), value.approvalWorkflowId)
        value.budgetBasis = await choose(ctx, `${prefix()}: what is the approved budget basis?`, choices(['ApprovedMaximum', 'ApprovedTotal', 'SalaryRangeMaximum']), value.budgetBasis)
        value.maximumVariancePercent = await number(ctx, `${prefix()}: what budget variance (%) is allowed?`, value.maximumVariancePercent, 0, 1000, 2)
        value.requireApprovalWhenVarianceExceeded = await yes(ctx, `${prefix()}: require approval above that variance?`, value.requireApprovalWhenVarianceExceeded)
        value.varianceApprovalWorkflowId = await optionalId(ctx, `${prefix()}: which variance approval workflow applies?`, workflowOptions('RecruitmentOffer'), value.varianceApprovalWorkflowId)
        value.candidateResponseValidityDays = await number(ctx, `${prefix()}: how many days can the candidate respond?`, value.candidateResponseValidityDays, 1, 365)
        value.requireAcceptedOfferToAdvance = await yes(ctx, `${prefix()}: require an accepted offer before advance?`, value.requireAcceptedOfferToAdvance)
        value.negotiationSlaExtensionEnabled = await yes(ctx, `${prefix()}: extend SLA when negotiation starts?`, value.negotiationSlaExtensionEnabled)
        value.negotiationThresholdPercent = await number(ctx, `${prefix()}: what negotiation threshold (%) applies?`, value.negotiationThresholdPercent, 0, 100, 2)
        value.negotiationSlaExtensionMinutes = Math.round(await number(ctx, `${prefix()}: how many extra SLA days should apply?`, value.negotiationSlaExtensionMinutes / 1440, 0, 365, 2) * 1440)
        value.negotiationSlaStageCodes = (await multi<string>(ctx, `${prefix()}: which other stage targets should extend?`, version.stages.filter(row => row.id !== stage.id).map(row => ({ value: row.stageCode, label: row.stageName })), value.negotiationSlaStageCodes.split(',').filter(Boolean))).join(',')
        stage.offerConfiguration = value
      }
    }
    if (groups.includes('documents')) {
      stage.processDocumentRequirements = (await collection<RecruitmentStageProcessDocumentRequirement>(ctx, `${prefix()} process documents`, stage.processDocumentRequirements || [], row => row.documentType,
        () => ({ id: id(), pipelineStageId: stage.id, documentType: '', templateId: null, isRequired: true, requiresSignature: false, displayOrder: 1 }), async row => {
          row.documentType = await choose(ctx, 'Which process document is required?', choices(documentTypes), row.documentType)
          row.templateId = await optionalId(ctx, 'Which document template applies?', templateOptions(), row.templateId)
          row.isRequired = await yes(ctx, 'Is this process document mandatory?', row.isRequired); row.requiresSignature = await yes(ctx, 'Does this document need signatures?', row.requiresSignature); return row
        })).map((row, index) => ({ ...row, displayOrder: index + 1 }))
      if (['Documents', 'PreOnboarding'].includes(stage.stageType)) stage.attachmentRequirements = (await collection<RecruitmentStageAttachmentRequirement>(ctx, `${prefix()} candidate documents`, stage.attachmentRequirements, row => `Attachment field #${row.attachmentFieldConfigurationId}`,
        () => ({ id: id(), pipelineStageId: stage.id, attachmentFieldConfigurationId: 0, isRequired: true, minimumFileCount: 1, maximumFileCount: 1, requiresVerification: false, displayOrder: 1 }), async row => {
          row.attachmentFieldConfigurationId = Number(await optionalId(ctx, 'Which existing attachment field applies?', lookups.attachmentFieldConfigurations.filter(item => item.isActive && (!item.clientId || item.clientId === ctx.clientId)).map(item => ({ value: item.id, label: `${item.fieldLabel} · ${item.attributeName}` })), row.attachmentFieldConfigurationId))
          row.isRequired = await yes(ctx, 'Is this candidate document mandatory?', row.isRequired)
          row.minimumFileCount = await number(ctx, 'What is the minimum file count?', row.minimumFileCount, 0, 100)
          row.maximumFileCount = await number(ctx, 'What is the maximum file count?', row.maximumFileCount, Math.max(1, row.minimumFileCount), 100)
          row.requiresVerification = await yes(ctx, 'Must HR verify this document?', row.requiresVerification); return row
        })).map((row, index) => ({ ...row, displayOrder: index + 1 }))
    }
    if (groups.includes('actions')) stage.actions = await collection<RecruitmentPipelineStageAction>(ctx, `${prefix()} actions`, stage.actions, row => `${row.triggerEvent} · ${row.actionCode}`, () => ({ id: id(), pipelineStageId: stage.id, triggerEvent: 'OnEntry', actionCode: 'SEND_NOTIFICATION', executionOrder: stage.actions.length + 1, isBlocking: false, workflowId: null, templateId: null, isActive: true, recipients: [] }), async row => {
      const facing = ['ExternalForm', 'Documents', 'PreOnboarding', 'Offer'].includes(stage.stageType)
      row.actionCode = await choose(ctx, 'What should this stage action do?', choices(['SEND_NOTIFICATION', 'START_WORKFLOW', ...(facing ? ['GENERATE_ACTION_LINK'] : []), ...(stage.stageType === 'ATS' ? ['RUN_ATS_SCORE'] : []), ...(stage.cardScope === 'Application' && !stage.isTerminal ? ['AUTO_REJECT'] : [])]), row.actionCode)
      row.triggerEvent = await choose(ctx, 'When should this action run?', choices(row.actionCode === 'AUTO_REJECT' ? ['OnSlaBreach'] : ['OnEntry', 'OnExit', 'OnSlaWarning', 'OnSlaBreach', 'OnApproval', 'OnProfileBatchForward', ...(facing ? ['OnSubmission'] : []), ...(stage.stageType === 'Interview' ? ['OnInterviewScheduled', 'OnInterviewRescheduled'] : [])]), row.triggerEvent)
      row.executionOrder = await number(ctx, 'What is this action’s execution order?', row.executionOrder, 1, 1000)
      row.isBlocking = ['OnEntry', 'OnSubmission'].includes(row.triggerEvent) ? await yes(ctx, 'Must this action finish before advance?', row.isBlocking) : false
      row.isActive = await yes(ctx, 'Is this stage action active?', row.isActive)
      row.workflowId = row.actionCode === 'START_WORKFLOW' ? await optionalId(ctx, 'Which workflow should the action start?', workflowOptions('RecruitmentPipelineStageAction'), row.workflowId) : null
      row.templateId = row.actionCode === 'SEND_NOTIFICATION' ? await optionalId(ctx, 'Which notification template should be used?', templateOptions(), row.templateId) : null
      if (row.actionCode === 'SEND_NOTIFICATION') row.recipients = (await collection(ctx, 'notification recipients', row.recipients || [], value => value.recipientType,
        () => ({ id: id(), stageActionId: row.id, recipientType: 'Candidate' as const, userId: null, roleCode: '', emailAddress: '', displayOrder: 1, isActive: true }), editRecipient)).map((value, index) => ({ ...value, displayOrder: index + 1 }))
      return row
    }).then(rows => rows.map((row, index) => ({ ...row, executionOrder: index + 1 })))
    return stage
  }
  const editSections = async (initial = false) => {
    const sections = initial ? ['definition', 'sla', 'stages', 'transitions'] : await multi<string>(ctx, 'Which parts of this process would you like to edit?', choices(['definition', 'sla', 'stages', 'transitions', 'rollback']), [])
    if (options.pipelineOnly && sections.length) await loadMappings()
    if (sections.includes('definition')) {
      definition.pipelineName = await text(ctx, 'What is the hiring process name?', definition.pipelineName, true, 180)
      definition.pipelineCode = normalizeCode(await text(ctx, 'What code identifies this process?', definition.pipelineCode || normalizeCode(definition.pipelineName), true, options.pipelineOnly ? 80 : 100))
      definition.description = await text(ctx, 'How would you describe this process?', definition.description, false, options.pipelineOnly ? 1000 : 4000)
      definition.isActive = await yes(ctx, 'Is this process active for the client?', definition.isActive)
    }
    if (sections.includes('sla')) {
      version.scopeType = await choose(ctx, 'Does this process cover hiring demand, candidates, or both?', choices(['Position', 'Application', 'Hybrid']), version.scopeType || 'Application')
      version.slaMode = await choose(ctx, 'How are the process deadlines calculated?', [{ value: 'StageEntry', label: 'Each stage from its entry date' }, { value: 'CumulativeFromAnchor', label: 'Cumulative targets from the original hiring date' }], version.slaMode || 'StageEntry')
      version.overallSlaMinutes = Math.round(await number(ctx, 'What is the overall hiring SLA in days?', (version.overallSlaMinutes || 0) / 1440, version.slaMode === 'CumulativeFromAnchor' ? 0.01 : 0, 10000, 2) * 1440)
    }
    if (sections.includes('stages')) {
      if (!version.stages.length) {
        const count = await number(ctx, 'How many stages should the process have?', 2, 2, 100)
        for (let index = 0; index < count; index++) version.stages.push(await editStage(makeStage(index + 1)))
      } else version.stages = await collection(ctx, 'process stages', version.stages, row => row.stageName, () => makeStage(version.stages.length + 1), editStage)
      version.stages = version.stages.map((row, index) => ({ ...row, displayOrder: index + 1, stageNumber: index + 1 }))
      if (version.stages.length < 2) { ctx.say('Keep at least two process stages before choosing their start, finish and transitions.', 'info'); return }
      const initialId = Number(await choose(ctx, 'Which stage starts the process?', version.stages.map(row => ({ value: row.id, label: row.stageName })), version.stages.find(row => row.isInitial)?.id || version.stages[0]?.id))
      const terminalIds = await multi<number>(ctx, 'Which stages finish the process?', version.stages.map(row => ({ value: row.id, label: row.stageName })), version.stages.filter(row => row.isTerminal).map(row => row.id), true)
      version.stages = version.stages.map(row => ({ ...row, isInitial: row.id === initialId, isTerminal: terminalIds.includes(row.id) }))
      // Removing a stage removes its draft transitions, rather than leaving invalid references.
      version.transitions = version.transitions.filter(row => version.stages.some(stage => stage.id === row.fromStageId) && version.stages.some(stage => stage.id === row.toStageId))
        .map(row => ({ ...row, fromStageCode: version.stages.find(stage => stage.id === row.fromStageId)!.stageCode, toStageCode: version.stages.find(stage => stage.id === row.toStageId)!.stageCode }))
    }
    if (sections.includes('transitions')) {
      if (!version.transitions.length && version.stages.length >= 2 && await yes(ctx, 'Connect the stages in their displayed sequence?', true)) version.transitions = version.stages.slice(0, -1).map((stage, index) => makeTransition(stage, version.stages[index + 1], index + 1))
      if (version.stages.length >= 2) version.transitions = (await collection(ctx, 'stage transitions', version.transitions, row => `${row.actionLabel} · ${row.outcomeCode}`,
        () => makeTransition(version.stages[0], version.stages[1], version.transitions.length + 1), editTransition)).map((row, index) => ({ ...row, displayOrder: index + 1 }))
    }
    if (sections.includes('rollback')) {
      const enabled = await yes(ctx, 'Return the hiring demand when every linked candidate is unsuccessful?', version.allRejectedRollback?.enabled || false)
      const targets = version.stages.filter(row => row.isActive && row.cardScope === 'Position' && !row.isTerminal && version.stages.some(other => other.cardScope === 'Position' && other.displayOrder > row.displayOrder))
      if (enabled && !targets.length) {
        ctx.say('Add at least two ordered hiring-demand stages before enabling automatic rollback. Rollback remains disabled.', 'info')
        version.allRejectedRollback = { enabled: false, targetStageCode: '' }
      } else {
        const targetStageCode = enabled ? await choose(ctx, 'Which earlier hiring-demand stage should receive the rollback?', targets.map(row => ({ value: row.stageCode, label: row.stageName })), version.allRejectedRollback?.targetStageCode) : ''
        version.allRejectedRollback = { enabled, targetStageCode }
      }
    }
  }
  if (options.pipelineOnly) {
    const choice = await choose(ctx, fresh ? 'How would you like to configure this pipeline?' : 'Keep this pipeline or customize it?', [
      { value: 'default', label: fresh ? 'Use default pipeline' : 'Keep current configuration', description: version.stages.map(row => row.stageName).join(' · ') },
      { value: 'custom', label: 'Customize pipeline' },
    ], 'default')
    if (choice === 'custom') await editSections()
  } else await editSections(fresh)
  fresh = false
  for (;;) {
    const validation = validateRecruitmentPipelineConfiguration(definition, version)
    if (validation) { ctx.say(validation, 'error'); await editSections(); continue }
    if (version.cloneWarnings?.length && !version.acknowledgeCloneWarnings) {
      for (const warning of version.cloneWarnings) ctx.say(warning, 'info')
      version.acknowledgeCloneWarnings = await yes(ctx, 'Have you reviewed the copied forms, workflows, users and client mappings?', false)
      if (!version.acknowledgeCloneWarnings) { await editSections(); continue }
    }
    const technicalRows = [
      { label: 'Process', value: { name: definition.pipelineName, code: definition.pipelineCode, clientId: definition.clientId, description: definition.description, active: definition.isActive } },
      { label: 'Scope and SLA', value: { scope: version.scopeType, mode: version.slaMode, overallDays: (version.overallSlaMinutes || 0) / 1440, rollback: version.allRejectedRollback } },
      ...version.stages.map(row => ({ label: `Stage ${row.displayOrder} · ${row.stageName}`, value: row })), ...version.transitions.map(row => ({ label: `Transition · ${row.actionLabel}`, value: row })),
    ]
    const review = await ctx.ask<string>({ kind: 'review', title: options.pipelineOnly ? 'Save this pipeline?' : 'Review the full hiring process before applying it',
      description: options.pipelineOnly ? 'Only this pipeline configuration will be saved. Existing hiring records and the main setup agent are unchanged.' : 'Review the stages, SLA, access, document, interview, offer and transition settings. Your current answers stay in this conversation if saving fails.',
      choices: options.pipelineOnly ? [{ value: 'confirm', label: 'Save pipeline' }, { value: 'edit', label: 'Customize pipeline' }] : undefined,
      rows: options.pipelineOnly ? [
        { label: 'Pipeline name', value: definition.pipelineName }, { label: 'Pipeline code', value: definition.pipelineCode },
        { label: 'Stages', value: version.stages.filter(row => !['Rejected', 'Withdrawn'].includes(row.stageType)).map(row => row.stageName).join(' → ') },
        ...version.transitions.filter(row => row.isActive).map(row => ({ label: row.actionLabel, value: `${version.stages.find(stage => stage.id === row.fromStageId)?.stageName} → ${version.stages.find(stage => stage.id === row.toStageId)?.stageName}${row.requiresReason ? ' · Reason required' : ''}` })),
        { label: 'Completes the candidate journey', value: version.stages.filter(row => row.isTerminal && row.cardScope === 'Application').map(row => row.stageName).join(', ') },
      ] : technicalRows, technicalRows: options.pipelineOnly ? technicalRows : undefined })
    if (review !== 'confirm') { await editSections(); continue }
    for (;;) {
      if (!ctx.alive()) throw new InlineWorkflowCancelled()
      ctx.status('Applying the reviewed hiring process…')
      let response: Awaited<ReturnType<typeof saveRecruitmentPipelineConfiguration>>
      try { response = await inlineOperation(ctx, `Save hiring process ${definition.id || normalizeCode(definition.pipelineCode)}`, () => saveRecruitmentPipelineConfiguration({ definition: { id: definition.id, clientId: ctx.clientId, pipelineCode: normalizeCode(definition.pipelineCode), pipelineName: definition.pipelineName.trim(), description: definition.description.trim(), isActive: definition.isActive },
        configuration: { ...version, pipelineDefinitionId: definition.id, acknowledgeCloneWarnings: version.acknowledgeCloneWarnings === true }, expectedConfigurationHash })) }
      catch (problem) { if (problem instanceof InlineWorkflowCancelled) throw problem; ctx.say(problem instanceof Error ? problem.message : 'The save could not be confirmed. Your answers remain here.', 'error'); response = { ok: false, data: null, error: 'The process save could not be confirmed.', status: 0 } }
      if (!ctx.alive()) throw new InlineWorkflowCancelled()
      if (response.ok && response.data) {
        const saved = response.data
        if (saved.definition.clientId !== ctx.clientId || saved.version.pipelineDefinitionId !== saved.definition.id) throw new Error('The returned process scope could not be verified. Check its saved records before retrying.')
        options.onSaved?.({ definition: saved.definition, version: saved.version })
        return { message: `${saved.definition.pipelineName} saved (${saved.version.status}).`, patch: { pipelineDefinitionId: saved.definition.id, pipelineVersionId: saved.version.id }, pending: saved.version.status !== 'Published' }
      }
      ctx.say(response.error || 'The process could not be saved. Your reviewed answers are retained.', 'error')
      const next = await choose(ctx, 'How would you like to continue with these answers?', [{ value: 'retry', label: 'Retry this save explicitly' }, { value: 'edit', label: 'Edit the retained answers' }, { value: 'cancel', label: 'Keep the conversation and return' }])
      if (next === 'retry') continue
      if (next === 'cancel') throw new InlineWorkflowCancelled()
      await editSections(); break
    }
  }
}
