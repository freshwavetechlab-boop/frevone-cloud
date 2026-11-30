import { getRecruitmentMomReadiness, getRecruitmentProcessDocumentSignatures, saveRecruitmentProcessDocument, generateRecruitmentProcessDocument, saveRecruitmentProcessDocumentSignature } from '../../../services/recruitmentCaseService'
import { getEffectiveAttachmentConfigurationsResult, getEntityAttachments, uploadEntityAttachment } from '../../../services/attachmentService'
import { getJsonResult } from '../../../services/apiClient'
import { attachmentUploadSizeError } from '../../../utils/attachmentUploadSize'
import type { RecruitmentHiringCase, RecruitmentProcessDocument, SaveRecruitmentProcessDocumentSignature } from '../../../types/recruitmentCases'
import { inlineRequest, InlineWorkflowCancelled, type InlineWorkflowContext, type InlineWorkflowResult } from '../inlineWorkflow'

const has = (ctx: InlineWorkflowContext, ...permissions: string[]) => ctx.permissions.some(value => ['settings.manage', 'recruitment.manage', ...permissions].includes(value))
const dataUrl = (file: File) => new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result || '')); reader.onerror = () => reject(new Error('The signature image could not be read.')); reader.readAsDataURL(file) })
const extensions = (raw: string) => { try { return (JSON.parse(raw) as unknown[]).filter(value => typeof value === 'string') as string[] } catch { return [] } }

/** Use the same configured case documents, readiness gates and audited signature APIs entirely in chat. */
export async function runRecruitmentCaseDocumentsWorkflow(ctx: InlineWorkflowContext, caseRow: RecruitmentHiringCase): Promise<InlineWorkflowResult> {
  if (!ctx.clientId || caseRow.clientId !== ctx.clientId || ctx.context.clientId !== ctx.clientId) throw new Error('The hiring journey must belong to the selected client.')
  const patch = { workOrderId: caseRow.workOrderId, requisitionId: caseRow.requisitionId || undefined, positionId: caseRow.positionId || undefined, candidateId: 0, applicationId: 0, interviewId: 0, offerId: 0, rosterId: 0 }
  const pending = (message: string): InlineWorkflowResult => ({ message, patch, pending: true })
  if (caseRow.isHistorical || caseRow.status === 'Superseded') return pending('This earlier hiring journey is retained for history. Select the current journey before changing documents.')
  const active = caseRow.stages.find(stage => stage.status === 'Active')
  const requirements = caseRow.stages.flatMap(stage => stage.processDocumentRequirements.filter(row => stage.id === active?.id || caseRow.isPostInterviewStage && ['MOM', 'SIGNED_MOM'].includes(row.documentType)).map(requirement => ({ stage, requirement })))
  if (!requirements.length) return pending('The current hiring stage has no configured process-document requirement.')
  const selectedId = await ctx.ask<number>({ kind: 'choice', title: 'Which required job document should we prepare or review?', choices: requirements.map((row, index) => ({ value: index, label: `${row.requirement.documentType.replaceAll('_', ' ')} · ${row.stage.stageName}${row.requirement.isRequired ? ' · Required' : ''}` })) })
  const selected = requirements[Number(selectedId)]
  if (!selected) return pending('No current document requirement was selected.')
  const { stage, requirement } = selected, mom = ['MOM', 'SIGNED_MOM'].includes(requirement.documentType)
  const response = await inlineRequest(ctx, 'Checking saved case documents…', () => getJsonResult<RecruitmentProcessDocument[]>(`/api/recruitment/process-documents?hiringCaseId=${caseRow.id}`, [], { loader: false, toast: false }), true)
  if (!response) return pending('The saved documents could not be checked. No document was prepared.')
  const cohortTime = Math.max(0, ...caseRow.events.filter(row => row.eventType === 'ProfilesReworkStarted').map(row => Date.parse(row.createdAtUtc) || 0))
  const saved = response.filter(row => row.clientId === ctx.clientId && row.hiringCaseId === caseRow.id && row.pipelineStageId === stage.pipelineStageId && row.documentType === requirement.documentType && (!mom || row.isCurrentJobMom && (!cohortTime || Date.parse(row.createdAtUtc) >= cohortTime))).sort((a, b) => b.versionNumber - a.versionNumber)
  let document = saved[0]
  if (saved.length > 1) {
    const id = await ctx.ask<number>({ kind: 'choice', title: 'Which saved document version should we review?', choices: saved.map(row => ({ value: row.id, label: `Version ${row.versionNumber} · ${row.status}` })), initialValue: document.id })
    document = saved.find(row => row.id === Number(id))!
  }
  let readiness = null as Awaited<ReturnType<typeof getRecruitmentMomReadiness>>['data']
  if (mom && document) {
    const checked = await getRecruitmentMomReadiness(document.id)
    if (!ctx.alive()) throw new InlineWorkflowCancelled()
    if (!checked.ok || !checked.data) return pending(checked.error || 'MoM readiness could not be checked. No signature or generation request was sent.')
    readiness = checked.data
    ctx.say(readiness.message, 'info')
    if (readiness.positionId && readiness.positionId !== caseRow.positionId) return pending('The MoM readiness belongs to a different job. Review the current hiring journey before continuing.')
  }
  const canManage = has(ctx, 'recruitment.document.manage'), canUpload = has(ctx, 'recruitment.document.manage', 'attachment.recruitment.upload')
  const canSign = Boolean(document && mom && document.status !== 'Signed' && document.bodySnapshot && readiness?.action === 'Sign' && readiness.canSign && ctx.user?.id)
  const action = await ctx.ask<string>({ kind: 'choice', title: 'What should we do with this job document?', choices: [
    { value: 'review', label: 'Review the document and its current evidence' },
    ...(!document && canManage ? [{ value: 'prepare', label: mom ? 'Prepare and generate this job MoM' : 'Prepare this process document' }] : []),
    ...(document && canManage && document.status !== 'Signed' && (mom ? readiness?.canGenerate : document.templateId) ? [{ value: 'generate', label: 'Generate the reviewed document from its configured template' }] : []),
    ...(document && mom && canManage && readiness?.action === 'Revise' ? [{ value: 'revise', label: 'Prepare a new job MoM version' }] : []),
    ...(canSign ? [{ value: 'sign', label: 'Sign this MoM with my own panel login' }] : []),
    ...(document && canUpload ? [{ value: 'upload', label: mom ? 'Upload the MoM file (panel signatures remain separate)' : 'Upload the document file' }, ...(mom ? [{ value: 'support', label: 'Upload a supporting MoM attachment' }] : [])] : []),
    ...(document && !mom && canManage && requirement.requiresSignature && document.status !== 'Signed' && document.hasFinalSignedAttachment ? [{ value: 'mark-signed', label: 'Mark this separately uploaded final document signed' }] : []),
    { value: 'return', label: 'Keep the current state and return to the conversation' },
  ] })
  if (action === 'return') return pending(readiness?.message || 'The current process-document state is unchanged.')
  if (action === 'review') {
    const signatures = document && mom ? await getRecruitmentProcessDocumentSignatures(document.id) : []
    await ctx.ask({ kind: 'review', title: 'Review this job document and its genuine evidence.', rows: [
      { label: 'Job', value: caseRow.positionName }, { label: 'Requirement', value: requirement }, { label: 'Saved document', value: document ? { version: document.versionNumber, status: document.status, body: document.bodySnapshot, uploadedFile: document.attachmentPublicId, signedFinalUploaded: document.hasFinalSignedAttachment } : 'Not yet prepared' },
      { label: 'Readiness', value: readiness }, { label: 'Captured panel signatures', value: signatures },
    ] })
    return pending(readiness?.message || (document ? `Document version ${document.versionNumber}: ${document.status}.` : 'This document has not yet been prepared.'))
  }
  if (action === 'prepare' || action === 'revise' || action === 'generate') {
    if (!canManage) return pending('Document management is required to prepare or generate this document.')
    const confirm = await ctx.ask<string>({ kind: 'review', title: 'Confirm this process-document preparation.', rows: [{ label: 'Job', value: caseRow.positionName }, { label: 'Stage', value: stage.stageName }, { label: 'Document', value: requirement.documentType }, { label: 'Template', value: document?.templateId || requirement.templateId || (mom ? 'Standard job MoM format' : 'Manual attachment') }, { label: 'Action', value: action }] })
    if (confirm !== 'confirm') return pending('Document preparation was not submitted. The existing document is unchanged.')
    if (!document || action === 'revise') {
      const result = await inlineRequest(ctx, 'Preparing the reviewed process document…', () => saveRecruitmentProcessDocument({ id: 0, clientId: ctx.clientId, hiringCaseId: caseRow.id, applicationId: null, interviewId: null, pipelineStageId: stage.pipelineStageId, documentType: requirement.documentType, templateId: document?.templateId || requirement.templateId || null, attachmentPublicId: null, status: 'Draft', workflowInstanceId: null }))
      if (!result) return pending('Document preparation could not be confirmed. Check the saved document before retrying.')
      document = result
      if (document.clientId !== ctx.clientId || document.hiringCaseId !== caseRow.id) throw new Error('The prepared document returned a different hiring journey.')
    }
    if (mom || action === 'generate') {
      const result = await inlineRequest(ctx, 'Generating the reviewed document…', () => generateRecruitmentProcessDocument(document!.id))
      if (!result) return pending(`Document #${document.id} is prepared, but generation is still pending. Its saved draft remains available.`)
      document = result
    }
    if (mom) { const next = await getRecruitmentMomReadiness(document.id); return pending(next.ok && next.data ? next.data.message : `MoM version ${document.versionNumber}: ${document.status}. Refresh readiness before signing.`) }
    return pending(`Document version ${document.versionNumber}: ${document.status}. Its configured evidence and approval checks remain in force.`)
  }
  if (!document) return pending('Prepare the document before uploading or signing it.')
  if (action === 'sign') {
    if (!canSign) return pending('The current signed-in panel member is not permitted to sign this MoM now.')
    const method = await ctx.ask<'Typed' | 'Image'>({ kind: 'choice', title: 'How would you like to provide your own signature?', choices: [{ value: 'Typed', label: 'Type my signature' }, { value: 'Image', label: 'Upload my PNG/JPG signature' }], initialValue: 'Typed' })
    const signerName = (await ctx.ask<string>({ kind: 'text', title: 'What full name should appear with your own signature?', initialValue: ctx.user?.displayName || '', required: true, maxLength: 300 })).trim()
    if (signerName.length < 2) return pending('Enter at least two characters for your signer name. No signature was sent.')
    let signatureDataUrl = signerName
    if (method === 'Image') {
      const file = await ctx.ask<File>({ kind: 'file', title: 'Upload your own PNG/JPG signature (up to 750 KB).', accept: '.png,.jpg,.jpeg' })
      if (!/^image\/(png|jpeg)$/i.test(file.type) || file.size > 750 * 1024) return pending('Use a PNG/JPG signature image up to 750 KB. No signature was sent.')
      signatureDataUrl = await dataUrl(file)
    }
    if (await ctx.ask<string>({ kind: 'review', title: 'Confirm your own audited MoM signature.', description: 'Your signed-in user and timestamp are recorded. Other panel members sign through their own logins.', rows: [{ label: 'Job', value: caseRow.positionName }, { label: 'Document version', value: document.versionNumber }, { label: 'MoM body', value: document.bodySnapshot }, { label: 'Signer', value: signerName }, { label: 'Signed-in user', value: ctx.user?.id }, { label: 'Method', value: method }] }) !== 'confirm') return pending('No signature was sent.')
    const signature: SaveRecruitmentProcessDocumentSignature = { signerName, signatureMethod: method, signatureDataUrl }
    const result = await inlineRequest(ctx, 'Recording your audited panel signature…', () => saveRecruitmentProcessDocumentSignature(document!.id, signature))
    if (!result) return pending('Your signature could not be confirmed. Check the captured signature list before retrying.')
    if (result.signerUserId !== ctx.user?.id || result.clientId !== ctx.clientId || result.processDocumentId !== document.id) throw new Error('The captured signature could not be verified for this signed-in user and document.')
    const next = await getRecruitmentMomReadiness(document.id)
    return pending(`Your signature was captured.${next.ok && next.data ? ` ${next.data.message}` : ' Refresh readiness to check the remaining panel signatures and approval.'}`)
  }
  if (action === 'mark-signed') {
    if (mom || !canManage || !document.hasFinalSignedAttachment) return pending('A separately uploaded signed final is required. Panel MoM signatures cannot be replaced by this action.')
    if (await ctx.ask<string>({ kind: 'review', title: 'Confirm this uploaded final document is signed.', rows: [{ label: 'Document', value: requirement.documentType }, { label: 'Version', value: document.versionNumber }, { label: 'Final signed attachment', value: document.hasFinalSignedAttachment }] }) !== 'confirm') return pending('The document status is unchanged.')
    const result = await inlineRequest(ctx, 'Recording the signed final-document status…', () => saveRecruitmentProcessDocument({ ...document, status: 'Signed' }))
    return pending(result ? `Document version ${result.versionNumber}: ${result.status}.` : 'The signed status could not be confirmed.')
  }
  if (action === 'upload' || action === 'support') {
    if (!canUpload) return pending('Attachment upload access is required.')
    const entityType = action === 'support' ? 'RECRUITMENT_PROCESS_SUPPORT' : 'RECRUITMENT_PROCESS_DOCUMENT', formCode = action === 'support' ? 'PROCESS_SUPPORT' : 'PROCESS_DOCUMENT'
    const configurations = await getEffectiveAttachmentConfigurationsResult(ctx.clientId, 'RECRUITMENT', formCode)
    if (!configurations.ok || !configurations.data.length) return pending(configurations.error || 'No effective attachment field is configured for this document.')
    const options = configurations.data.filter(row => row.isActive && (!row.clientId || row.clientId === ctx.clientId))
    if (!options.length) return pending('No effective attachment field is configured for this client.')
    const configurationId = await ctx.ask<number>({ kind: 'choice', title: 'Which configured document field should receive this file?', choices: options.map(row => ({ value: row.id, label: row.fieldLabel })) })
    const configuration = options.find(row => row.id === configurationId)!
    const file = await ctx.ask<File>({ kind: 'file', title: 'Upload the document file.', accept: extensions(configuration.allowedExtensionsJson).join(',') })
    const attachments = await getEntityAttachments(entityType, document.id), error = attachmentUploadSizeError(configuration, file, attachments)
    if (error) return pending(error)
    const metadata = { documentNumber: '', issueDate: '', expiryDate: '' }
    if (configuration.requiresDocumentNumber) metadata.documentNumber = await ctx.ask<string>({ kind: 'text', title: 'What is the document number?', required: true })
    if (configuration.requiresIssueDate) metadata.issueDate = await ctx.ask<string>({ kind: 'date', title: 'What is the document issue date?', required: true })
    if (configuration.requiresExpiryDate) metadata.expiryDate = await ctx.ask<string>({ kind: 'date', title: 'What is the document expiry date?', required: true })
    if (await ctx.ask<string>({ kind: 'review', title: 'Confirm this document upload.', rows: [{ label: 'Job', value: caseRow.positionName }, { label: 'Document', value: requirement.documentType }, { label: 'Field', value: configuration.fieldLabel }, { label: 'File', value: file.name }, { label: 'Metadata', value: metadata }] }) !== 'confirm') return pending('No file was uploaded.')
    const result = await inlineRequest(ctx, 'Uploading the reviewed document…', () => uploadEntityAttachment(configuration.id, entityType, document!.id, file, metadata, percent => ctx.status(`Uploading document · ${percent}%`)))
    return pending(result ? `${file.name} uploaded.${mom ? ' The required panel signatures remain separate.' : ' Document evidence and final signed status can now be reviewed.'}` : 'The upload could not be confirmed. Check the saved attachments before retrying.')
  }
  return pending('The document action was not submitted.')
}
