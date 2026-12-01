import type { RecruitmentTemplate } from '../../../types/payroll'
import type { RecruitmentPipelineDefinition, RecruitmentPipelineVersion } from '../../../types/recruitmentOrchestration'
import { getRecruitmentHiringTemplates, saveRecruitmentTemplate } from '../../../services/settingsService'
import { getJsonResult } from '../../../services/apiClient'
import { saveRecruitmentPipelineConfiguration } from '../../../services/recruitmentOrchestrationService'
import { inlineRequest, type InlineWorkflowContext, type InlineWorkflowResult } from '../inlineWorkflow'

const pending = (message: string): InlineWorkflowResult => ({ message, pending: true })
const tokens = '{{candidateName}}, {{candidateFirstName}}, {{positionTitle}}, {{clientName}}, {{currency}}, {{formattedCtc}}, {{joiningDate}}, {{expiryDate}}, {{offerDate}}, {{offerNumber}}, {{remarks}}'
const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

export async function runRecruitmentOfferTemplateWorkflow(ctx: InlineWorkflowContext): Promise<InlineWorkflowResult> {
  if (!ctx.permissions.some(value => ['settings.manage', 'recruitment.manage', 'recruitment.configuration.manage'].includes(value.toLowerCase()))) return pending('A configuration administrator must manage the offer template. Your offer draft remains unchanged.')
  const templates = await inlineRequest(ctx, 'Checking saved offer templates', () => getRecruitmentHiringTemplates(ctx.clientId), true)
  if (!templates) return pending('Offer templates could not be checked.')
  const scoped = templates.filter(row => row.clientId === ctx.clientId && row.templateType.toLowerCase().includes('offer'))
  const selected = await ctx.ask<number>({ kind: 'choice', title: 'Create an offer template, or edit an existing one?', choices: [{ value: 0, label: 'Create a client offer template' }, ...scoped.map(row => ({ value: row.id, label: `${row.templateName} · ${row.isActive ? 'Active' : 'Inactive'}` }))] })
  const original = scoped.find(row => row.id === selected)
  let draft: RecruitmentTemplate = original ? { ...original } : { id: 0, clientId: ctx.clientId, clientName: '', templateType: 'Offer Letter', templateCode: '', templateName: '', subjectTemplate: '', bodyTemplate: '', isHtml: true, isActive: true }
  for (;;) {
    draft.templateName = await ctx.ask<string>({ kind: 'text', title: 'What is the offer template name?', initialValue: draft.templateName, maxLength: 180 })
    draft.templateCode = await ctx.ask<string>({ kind: 'text', title: 'What code identifies this offer template?', initialValue: draft.templateCode || draft.templateName.toUpperCase().replace(/[^A-Z0-9]+/g, '_'), maxLength: 80 })
    draft.subjectTemplate = await ctx.ask<string>({ kind: 'text', title: 'What is the offer subject?', initialValue: draft.subjectTemplate, required: false, maxLength: 500 })
    draft.bodyTemplate = await ctx.ask<string>({ kind: 'text', title: 'What should the offer letter contain?', description: `Use the same template content as the normal editor. Supported placeholders: ${tokens}`, initialValue: draft.bodyTemplate, maxLength: 100000 })
    draft.isHtml = await ctx.ask<string>({ kind: 'choice', title: 'Is this HTML or plain text?', choices: [{ value: 'html', label: 'HTML' }, { value: 'text', label: 'Plain text / existing document layout' }], initialValue: draft.isHtml ? 'html' : 'text' }) === 'html'
    draft.isActive = await ctx.ask<string>({ kind: 'choice', title: 'Should this offer template be active?', choices: [{ value: 'yes', label: 'Active' }, { value: 'no', label: 'Keep inactive' }], initialValue: draft.isActive ? 'yes' : 'no' }) === 'yes'
    if (await ctx.ask<string>({ kind: 'review', title: 'Review the offer template before saving', description: 'Placeholders fill with the candidate’s saved data when the offer PDF is generated.', htmlPreview: draft.isHtml ? draft.bodyTemplate : `<pre>${escape(draft.bodyTemplate)}</pre>`, rows: [{ label: 'Name', value: draft.templateName }, { label: 'Code', value: draft.templateCode }, { label: 'Subject', value: draft.subjectTemplate }, { label: 'Active', value: draft.isActive }] }) === 'confirm') break
  }
  const saved = await inlineRequest(ctx, 'Saving the reviewed offer template', () => saveRecruitmentTemplate(draft))
  if (!saved) return pending('Template save was not confirmed. The reviewed answers remain in this conversation.')
  const map = saved.isActive && await ctx.ask<string>({ kind: 'choice', title: 'Map this active template to a saved Offer stage?', choices: [{ value: 'yes', label: 'Choose the process and Offer stage' }, { value: 'no', label: 'Keep the saved template only' }] }) === 'yes'
  if (!map) return { message: `Offer template “${saved.templateName}” saved (${saved.isActive ? 'active' : 'inactive'}). No stage mapping changed.` }
  const definitions = await inlineRequest(ctx, 'Checking this client’s hiring processes', () => getJsonResult<RecruitmentPipelineDefinition[]>(`/api/recruitment-orchestration/pipelines?clientId=${ctx.clientId}`, [], { loader: false, toast: false }), true)
  const eligible = definitions?.filter(row => row.clientId === ctx.clientId && row.isActive && row.currentPublishedVersionId) || []
  if (!eligible.length) return pending(`Template “${saved.templateName}” is saved. A configuration administrator must publish the hiring process before mapping its Offer stage.`)
  const selectedPipeline = await ctx.ask<number>({ kind: 'choice', title: 'Which hiring process should use this offer template?', choices: eligible.map(row => ({ value: row.id, label: row.pipelineName })), initialValue: ctx.context.pipelineDefinitionId })
  const definition = eligible.find(row => row.id === selectedPipeline)!
  const version = await inlineRequest(ctx, 'Checking the current process and its Offer stages', () => getJsonResult<RecruitmentPipelineVersion | null>(`/api/recruitment-orchestration/pipeline-versions/${definition.currentPublishedVersionId}`, null, { loader: false, toast: false }), true)
  if (!version || version.pipelineDefinitionId !== definition.id || version.id !== definition.currentPublishedVersionId) return pending('Template saved; the current pipeline version could not be confirmed. No stage mapping changed.')
  const stages = version.stages.filter(row => row.isActive && row.stageType === 'Offer')
  if (!stages.length) return pending('Template saved; this process has no active Offer stage. Its configuration administrator must add the stage before mapping.')
  const stageIds = await ctx.ask<number[]>({ kind: 'multi', title: 'Which Offer stages should use this template?', choices: stages.map(row => ({ value: row.id, label: row.stageName })), initialValue: stages.filter(row => row.offerConfiguration?.offerTemplateId === saved.id).map(row => row.id) })
  if (await ctx.ask<string>({ kind: 'review', title: 'Review this Offer-stage template mapping', rows: [{ label: 'Process', value: definition.pipelineName }, { label: 'Offer stages', value: stages.filter(row => stageIds.includes(row.id)).map(row => row.stageName) }, { label: 'Template', value: saved.templateName }] }) !== 'confirm') return pending('Template saved. Stage mapping was left unchanged.')
  const configuration = { ...version, stages: version.stages.map(stage => !stageIds.includes(stage.id) ? stage : { ...stage, offerConfiguration: { ...(stage.offerConfiguration || { id: 0, pipelineStageId: stage.id, approvalWorkflowId: null, budgetBasis: 'ApprovedMaximum', maximumVariancePercent: 0, requireApprovalWhenVarianceExceeded: false, varianceApprovalWorkflowId: null, candidateResponseValidityDays: 7, requireAcceptedOfferToAdvance: true, negotiationSlaExtensionEnabled: true, negotiationThresholdPercent: 30, negotiationSlaExtensionMinutes: 7200, negotiationSlaStageCodes: '' }), offerTemplateId: saved.id } }) }
  const mapped = await inlineRequest(ctx, 'Saving the reviewed Offer-stage mapping', () => saveRecruitmentPipelineConfiguration({ definition, configuration, expectedConfigurationHash: version.configurationHash }))
  return mapped ? { message: `“${saved.templateName}” mapped to ${stageIds.length} Offer stage(s). Reopen the existing offer draft and save it to apply the current stage template.`, patch: { pipelineDefinitionId: definition.id, pipelineVersionId: mapped.version.id } } : pending('Template saved, but the stage mapping could not be confirmed. Recheck the process before retrying.')
}
