import type { RecruitmentPipelineDefinition, RecruitmentPipelineStage, RecruitmentPipelineTransition, RecruitmentPipelineVersion } from '../types/recruitmentOrchestration'
import { recruitmentPipelineStageTypePatch as stageTypePatch } from './recruitmentPipelineValidation'

const localId = () => -Math.floor(Date.now() + Math.random() * 100000)

export function recruitmentPipelineIdentity(clientId: number, clientName: string, existing: readonly Pick<RecruitmentPipelineDefinition, 'pipelineCode'>[] = []) {
  const pipelineName = `${clientName.trim().slice(0, 171) || 'Client'} Pipeline`
  const prefix = `PIPE_${clientId}_`
  const codes = new Set(existing.map(row => row.pipelineCode.toUpperCase()))
  let sequence = 1
  while (codes.has(`${prefix}${String(sequence).padStart(4, '0')}`)) sequence++
  return { pipelineName, pipelineCode: `${prefix}${String(sequence).padStart(4, '0')}` }
}
export function blankRecruitmentPipelineVersion(pipelineDefinitionId: number): RecruitmentPipelineVersion {
  return { id: 0, pipelineDefinitionId, versionNumber: 1, status: 'Draft', scopeType: 'Hybrid', slaMode: 'StageEntry', overallSlaMinutes: 0, ...standardRecruitmentHiringFlow(0, 'Hybrid') }
}
export function standardRecruitmentHiringFlow(pipelineVersionId: number, scopeType: NonNullable<RecruitmentPipelineVersion['scopeType']>): Pick<RecruitmentPipelineVersion, 'stages' | 'transitions'> & Partial<Pick<RecruitmentPipelineVersion, 'slaMode' | 'overallSlaMinutes'>> {
  const specs = scopeType === 'Position'
    ? [
        { name: 'Order for Hiring (Work Order issued)', stageCode: 'ORDER_FOR_HIRING', type: 'Screening', hours: 0, targetDays: 0, cardScope: 'Position' as const },
        { name: 'Sharing of Profiles for Interview', stageCode: 'SHARING_PROFILES', type: 'Screening', hours: 25 * 24, targetDays: 25, cardScope: 'Position' as const },
        { name: 'Interview / Panel Assessment', stageCode: 'PANEL_ASSESSMENT', type: 'Interview', hours: 5 * 24, targetDays: 30, cardScope: 'Position' as const },
        { name: 'Signing of MOM', stageCode: 'SIGNING_MOM', type: 'Approval', hours: 3 * 24, targetDays: 33, cardScope: 'Position' as const },
        { name: 'Negotiation with Selected Candidate(s) & Sharing of MOM with HR Division', stageCode: 'NEGOTIATION_AND_MOM_TO_HR', type: 'HR', hours: 5 * 24, targetDays: 38, cardScope: 'Position' as const },
        { name: 'Conveying of Approval by HR Division', stageCode: 'HR_DIVISION_APPROVAL', type: 'Approval', hours: 2 * 24, targetDays: 40, cardScope: 'Position' as const },
        { name: 'Issuance of Offer to Selected Candidate', stageCode: 'OFFER_ISSUANCE', type: 'Offer', hours: 3 * 24, targetDays: 43, cardScope: 'Position' as const },
        { name: 'Conveying of Joining Date', stageCode: 'JOINING_DATE', type: 'Completed', hours: 2 * 24, targetDays: 45, cardScope: 'Position' as const },
        { name: 'Rejected', stageCode: 'REJECTED', type: 'Rejected', hours: 0, targetDays: 45, cardScope: 'Position' as const },
      ]
    : [
        ...(scopeType === 'Hybrid' ? [{ name: 'JD Publishing', stageCode: 'JD_PUBLISHING', type: 'Screening', hours: 48, cardScope: 'Position' as const }] : []),
        { name: 'Applications', stageCode: 'APPLICATIONS', type: 'Screening', hours: 48, cardScope: 'Application' as const },
        { name: 'Interview', stageCode: 'INTERVIEW', type: 'Interview', hours: 48, cardScope: 'Application' as const },
        { name: 'Hired', stageCode: 'HIRED', type: 'Completed', hours: 0, cardScope: 'Application' as const },
        { name: 'Rejected', stageCode: 'REJECTED', type: 'Rejected', hours: 0, cardScope: 'Application' as const },
      ]
  const stages = specs.map((spec, index) => {
    const source = newRecruitmentPipelineStage(index + 1, index === 0, spec.cardScope)
    const terminal = ['Rejected', 'Withdrawn', 'Completed'].includes(spec.type)
    const base = { ...source, cardScope: spec.cardScope, stageName: spec.name, stageCode: spec.stageCode, slaDurationMinutes: spec.hours * 60, slaWarningMinutes: spec.hours > 4 ? 4 * 60 : spec.hours ? 60 : 0, targetOffsetMinutes: 'targetDays' in spec ? spec.targetDays * 1440 : null, isInitial: index === 0, isTerminal: terminal, allowSkip: spec.stageCode === 'APPLICATIONS', allowPause: !terminal }
    const stage = { ...base, ...stageTypePatch(base, spec.type), isInitial: index === 0, isTerminal: terminal }
    if (stage.interviewConfiguration && scopeType !== 'Position') stage.interviewConfiguration.roundNumber = 1
    return stage
  })
  const rejected = stages.find(stage => stage.stageType === 'Rejected')
  const progressStages = stages.filter(stage => stage.stageType !== 'Rejected')
  const transitions = progressStages.slice(0, -1).map((stage, index) => ({ ...newRecruitmentPipelineTransition(pipelineVersionId, stage, progressStages[index + 1], index + 1), actionLabel: `Move to ${progressStages[index + 1].stageName}` }))
  const applications = stages.find(stage => stage.stageCode === 'APPLICATIONS')
  const hired = stages.find(stage => stage.stageCode === 'HIRED')
  if (applications && hired) transitions.push({ ...newRecruitmentPipelineTransition(pipelineVersionId, applications, hired, transitions.length + 1), outcomeCode: 'HIRE_DIRECTLY', actionLabel: 'Hire directly (skip interview)' })
  if (rejected) {
    for (const stage of progressStages.filter(stage => stage.cardScope === rejected.cardScope && !stage.isTerminal)) {
      transitions.push({ ...newRecruitmentPipelineTransition(pipelineVersionId, stage, rejected, transitions.length + 1), outcomeCode: 'REJECT', actionLabel: rejected.cardScope === 'Position' ? 'Close hiring demand as rejected' : 'Reject candidate', requiresReason: true })
    }
  }
  const stageOrder = new Map(stages.map(stage => [stage.id, stage.displayOrder]))
  transitions.sort((left, right) => (stageOrder.get(left.fromStageId)! - stageOrder.get(right.fromStageId)!) || (stageOrder.get(left.toStageId)! - stageOrder.get(right.toStageId)!))
    .forEach((transition, index) => { transition.displayOrder = index + 1 })
  return scopeType === 'Position'
    ? { stages, transitions, slaMode: 'CumulativeFromAnchor', overallSlaMinutes: 45 * 1440 }
    : { stages, transitions }
}
export function newRecruitmentPipelineStage(displayOrder: number, isInitial = false, cardScope: 'Position' | 'Application' = 'Application'): RecruitmentPipelineStage {
  const candidate = cardScope === 'Application'
  return { id: localId(), pipelineVersionId: 0, stageCode: isInitial ? (candidate ? 'NEW' : 'WORK_ORDER_INTAKE') : `STAGE_${displayOrder}`, stageName: isInitial ? (candidate ? 'New applications' : 'Work Order Intake') : `Stage ${displayOrder}`, stageType: 'Screening', cardScope, stageNumber: displayOrder, displayOrder, slaDurationMinutes: 48 * 60, slaWarningMinutes: 4 * 60, targetOffsetMinutes: null, stakeholderCode: '', allowPause: true, pauseBehavior: 'ShiftStageAndOverall', approvalWorkflowId: null, requiresApproval: false, calendarEnabled: false, allowSkip: false, isInitial, isTerminal: false, isActive: true, actions: [], atsConfiguration: null, externalFormConfiguration: null, attachmentRequirements: [], processDocumentRequirements: [], offerConfiguration: null, interviewConfiguration: null, defaultPanelMembers: [] }
}
export function newRecruitmentPipelineTransition(pipelineVersionId: number, from: RecruitmentPipelineStage, to: RecruitmentPipelineStage, displayOrder: number): RecruitmentPipelineTransition {
  return { id: localId(), pipelineVersionId, fromStageId: from.id, toStageId: to.id, fromStageCode: from.stageCode, toStageCode: to.stageCode, outcomeCode: `TO_${to.stageCode}`, actionLabel: `Move to ${to.stageName}`, approvalWorkflowId: null, requiresReason: false, isActive: true, displayOrder, rules: [] }
}
