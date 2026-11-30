import type { RecruitmentPipelineDefinition, RecruitmentPipelineVersion, RecruitmentPipelineStage } from '../types/recruitmentOrchestration'

const code = (value: string) => value.toUpperCase().trim().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')

export function validateRecruitmentPipelineConfiguration(definition: RecruitmentPipelineDefinition, version: RecruitmentPipelineVersion) {
  if (!definition.clientId || !definition.pipelineName.trim() || !code(definition.pipelineCode || definition.pipelineName)) return 'Client, pipeline name and code are required.'
  if (version.stages.length < 2) return 'A pipeline needs at least two stages.'
  if (version.stages.filter(row => row.isInitial).length !== 1) return 'Select exactly one initial stage.'
  if (!version.stages.some(row => row.isTerminal)) return 'Add at least one terminal stage.'
  if (new Set(version.stages.map(row => code(row.stageCode))).size !== version.stages.length) return 'Stage codes must be unique.'
  const scopes = version.stages.map(stage => stage.cardScope ?? (version.scopeType === 'Position' ? 'Position' : 'Application'))
  if (version.scopeType === 'Application' && scopes.some(scope => scope !== 'Application')) return 'An Application pipeline can contain only candidate stages.'
  if (version.scopeType === 'Position' && scopes.some(scope => scope !== 'Position')) return 'A Position pipeline can contain only hiring-demand stages.'
  if (version.scopeType === 'Hybrid') {
    if (!scopes.includes('Position') || !scopes.includes('Application')) return 'A Hybrid pipeline needs at least one hiring-demand stage and one candidate stage.'
    const firstApplication = scopes.indexOf('Application')
    if (scopes.slice(firstApplication).includes('Position')) return 'In a Hybrid pipeline, keep all hiring-demand stages before candidate stages.'
  }
  if (version.slaMode === 'CumulativeFromAnchor') {
    if (!version.overallSlaMinutes || version.overallSlaMinutes <= 0) return 'A cumulative pipeline needs an overall SLA.'
    const targets = [...version.stages].filter(stage => stage.isActive).sort((a, b) => a.displayOrder - b.displayOrder).map(stage => stage.targetOffsetMinutes)
    if (targets.some(value => value == null || value < 0)) return 'Every active cumulative stage needs a target day; Day 0 is valid.'
    if (targets.some((value, index) => index > 0 && Number(value) < Number(targets[index - 1]))) return 'Cumulative stage targets must follow the configured order.'
    if (Math.max(...targets.map(Number)) > version.overallSlaMinutes) return 'A stage target cannot exceed the overall SLA.'
  }
  if (version.transitions.some(row => row.fromStageId === row.toStageId || !row.actionLabel.trim() || !code(row.outcomeCode))) return 'Every transition needs distinct stages, an action label and an outcome code.'
  if (version.transitions.some(transition => transition.rules.some(rule => !rule.ruleType || !rule.comparisonOperator))) return 'Every transition rule needs a type and comparison.'
  if (version.transitions.some(transition => transition.rules.some(rule => rule.ruleType === 'INTERVIEW_RESULT' && !rule.textValue?.trim()))) return 'Interview-result rules need an expected result.'
  if (version.transitions.some(transition => transition.rules.some(rule => ['RESUME_REQUIRED', 'MANDATORY_DOCUMENTS_COMPLETE', 'OFFER_ACCEPTED', 'PANEL_FEEDBACK_COMPLETE'].includes(rule.ruleType) && rule.booleanValue == null))) return 'Yes/no transition rules need an expected value.'
  if (version.stages.some(stage => ['Documents', 'PreOnboarding'].includes(stage.stageType) && stage.attachmentRequirements.some(item => !item.attachmentFieldConfigurationId))) return 'Every requested document needs a global attachment field configuration.'
  if (version.stages.some(stage => stage.stageType === 'Documents' && !stage.attachmentRequirements.length && !(stage.processDocumentRequirements ?? []).length)) return 'Every Documents stage needs at least one candidate attachment or process-document requirement.'
  if (version.stages.some(stage => ['ExternalForm', 'Documents', 'PreOnboarding'].includes(stage.stageType) && !stage.externalFormConfiguration?.formVersionId)) return 'Every candidate-facing form or document stage needs a published form version.'
  if (version.stages.some(stage => (stage.processDocumentRequirements ?? []).some(document => !document.documentType) || new Set((stage.processDocumentRequirements ?? []).map(document => document.documentType)).size !== (stage.processDocumentRequirements ?? []).length)) return 'Every process-document requirement needs a unique document type within its stage.'
  if (version.stages.some(stage => stage.slaDurationMinutes > 0 && stage.slaWarningMinutes > stage.slaDurationMinutes)) return 'An SLA warning cannot exceed its stage duration.'
  if (version.stages.some(stage => stage.requiresApproval && !stage.approvalWorkflowId)) return 'Every approval-enabled stage needs a workflow.'
  if (version.stages.some(stage => stage.offerConfiguration?.requireApprovalWhenVarianceExceeded && !stage.offerConfiguration.varianceApprovalWorkflowId)) return 'Select a variance approval workflow for the offer stage.'
  if (version.stages.some(stage => stage.offerConfiguration?.negotiationSlaExtensionEnabled && (stage.offerConfiguration.negotiationThresholdPercent < 0 || stage.offerConfiguration.negotiationThresholdPercent > 100 || stage.offerConfiguration.negotiationSlaExtensionMinutes <= 0))) return 'Complete the negotiation SLA threshold and extra days on the offer stage.'
  if (version.stages.some(stage => stage.stageType === 'Interview' && stage.interviewConfiguration && stage.interviewConfiguration.competencies.length > 0 && Math.abs(stage.interviewConfiguration.competencies.reduce((total, row) => total + Number(row.weightPercent || 0), 0) - 100) > 0.01)) return 'Interview competency weights must total exactly 100% in every interview round.'
  if (version.stages.some(stage => stage.stageType === 'Interview' && (stage.defaultPanelMembers?.length ?? 0) > 0 && (stage.defaultPanelMembers?.length ?? 0) < (stage.interviewConfiguration?.minimumPanelCount ?? 1))) return 'Each configured default panel must meet the stage minimum panel count.'
  if (version.stages.some(stage => stage.actions.some(action => action.actionCode === 'START_WORKFLOW' && !action.workflowId))) return 'Select a workflow for every START WORKFLOW stage action.'
  if (version.stages.some(stage => stage.actions.some(action => action.actionCode === 'SEND_NOTIFICATION' && !action.templateId))) return 'Select a notification template for every SEND NOTIFICATION stage action.'
  if (version.stages.some(stage => stage.actions.some(action => (action.recipients ?? []).some(recipient => recipient.recipientType === 'SpecificUser' && !recipient.userId)))) return 'Choose a user for every specific-user notification recipient.'
  if (version.stages.some(stage => stage.actions.some(action => (action.recipients ?? []).some(recipient => recipient.recipientType === 'UserRole' && !recipient.roleCode.trim())))) return 'Choose a role for every role-based notification recipient.'
  if (version.stages.some(stage => stage.actions.some(action => (action.recipients ?? []).some(recipient => recipient.recipientType === 'StaticEmail' && !/^\S+@\S+\.\S+$/.test(recipient.emailAddress))))) return 'Enter a valid static notification recipient email.'
  if (version.stages.some(stage => stage.actions.some(action => action.actionCode === 'GENERATE_ACTION_LINK' && (action.triggerEvent !== 'OnEntry' || !['ExternalForm', 'Documents', 'PreOnboarding', 'Offer'].includes(stage.stageType))))) return 'Candidate action links require On Entry on a candidate-facing stage.'
  if (version.stages.some(stage => stage.actions.some(action => action.actionCode === 'RUN_ATS_SCORE' && stage.stageType !== 'ATS'))) return 'RUN ATS SCORE can be configured only on an ATS stage.'
  if (version.stages.some(stage => stage.actions.some(action => action.actionCode === 'AUTO_REJECT' && (action.triggerEvent !== 'OnSlaBreach' || stage.cardScope !== 'Application' || stage.isTerminal)))) return 'AUTO REJECT requires SLA breach on a non-terminal candidate stage.'
  if (version.stages.some(stage => stage.actions.some(action => action.isBlocking && !['OnEntry', 'OnSubmission'].includes(action.triggerEvent)))) return 'Blocking stage actions must run on entry or candidate submission.'
  if (version.stages.some(stage => Array.from(new Set(stage.actions.map(action => action.triggerEvent))).some(trigger => { const orders = stage.actions.filter(action => action.triggerEvent === trigger).map(action => action.executionOrder); return new Set(orders).size !== orders.length }))) return 'Stage action order must be unique within each trigger.'
  if (version.stages.some(stage => Array.from(new Set(stage.actions.map(action => action.triggerEvent))).some(trigger => { const rows = stage.actions.filter(action => action.triggerEvent === trigger); const link = rows.find(action => action.actionCode === 'GENERATE_ACTION_LINK'); const notification = rows.find(action => action.actionCode === 'SEND_NOTIFICATION'); return link && notification && notification.executionOrder <= link.executionOrder }))) return 'Generate candidate links before sending their notification.'
  const nonTerminal = version.stages.filter(row => !row.isTerminal && row.isActive)
  if (nonTerminal.some(stage => !version.transitions.some(row => row.fromStageId === stage.id && row.isActive))) return 'Every active non-terminal stage needs at least one outgoing transition.'
  return ''
}

export function recruitmentPipelineStageTypePatch(stage: RecruitmentPipelineStage, stageType: string): Partial<RecruitmentPipelineStage> {
  const candidateFacing = ['ExternalForm', 'Documents', 'PreOnboarding', 'Offer'].includes(stageType)
  const canAutoReject = stage.cardScope === 'Application' && !['Rejected', 'Withdrawn', 'Completed'].includes(stageType)
  return {
    stageType, isTerminal: ['Rejected', 'Withdrawn', 'Completed'].includes(stageType), calendarEnabled: stageType === 'Interview' || stage.calendarEnabled,
    actions: stage.actions.filter(action => (action.actionCode !== 'GENERATE_ACTION_LINK' || candidateFacing) && (action.actionCode !== 'RUN_ATS_SCORE' || stageType === 'ATS') && (action.actionCode !== 'AUTO_REJECT' || canAutoReject) && (action.triggerEvent !== 'OnSubmission' || candidateFacing)),
    atsConfiguration: stageType === 'ATS' ? stage.atsConfiguration ?? { id: 0, pipelineStageId: stage.id, scoringProfileId: null, minimumAdvanceScore: 60, maximumRejectScore: 30, autoScoreOnEntry: true, autoAdvance: false, autoReject: false, requireHumanConfirmation: true, advanceOutcomeCode: 'SHORTLIST', rejectOutcomeCode: 'REJECT' } : null,
    externalFormConfiguration: ['ExternalForm', 'Documents', 'PreOnboarding'].includes(stageType) ? stage.externalFormConfiguration ?? { id: 0, pipelineStageId: stage.id, formVersionId: 0, submissionRequired: true, allowSaveDraft: true, actionTokenValidityMinutes: 10080, actionTokenMaximumUses: 20 } : null,
    interviewConfiguration: stageType === 'Interview' ? stage.interviewConfiguration ?? { id: 0, pipelineStageId: stage.id, roundNumber: stage.stageNumber, interviewType: 'Technical', defaultDurationMinutes: 60, minimumPanelCount: 1, minimumPassingScore: 60, scoreInputMode: 'PercentageWeighted', panelAggregationMethod: 'Average', feedbackRequired: true, calendarEnabled: true, allowReschedule: true, competencies: [] } : null,
    defaultPanelMembers: stageType === 'Interview' ? stage.defaultPanelMembers ?? [] : [],
    offerConfiguration: stageType === 'Offer' ? stage.offerConfiguration ?? { id: 0, pipelineStageId: stage.id, offerTemplateId: null, approvalWorkflowId: null, budgetBasis: 'ApprovedMaximum', maximumVariancePercent: 0, requireApprovalWhenVarianceExceeded: false, varianceApprovalWorkflowId: null, candidateResponseValidityDays: 7, requireAcceptedOfferToAdvance: true, negotiationSlaExtensionEnabled: true, negotiationThresholdPercent: 30, negotiationSlaExtensionMinutes: 5 * 1440, negotiationSlaStageCodes: 'HR_DIVISION_APPROVAL,OFFER_ISSUANCE,JOINING_DATE' } : null,
    attachmentRequirements: ['Documents', 'PreOnboarding'].includes(stageType) ? stage.attachmentRequirements : [],
  }
}

