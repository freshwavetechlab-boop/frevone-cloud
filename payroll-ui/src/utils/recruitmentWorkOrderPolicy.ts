import type { RecruitmentPipelineDefinition, RecruitmentPipelineVersion } from '../types/recruitmentOrchestration'

type PolicyReader = {
  definitions: (clientId: number) => Promise<RecruitmentPipelineDefinition[]>
  version: (id: number) => Promise<RecruitmentPipelineVersion | null>
}
const normalized = (value: string) => value.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '')

export async function clientHasWorkOrderProcess(clientId: number, reader: PolicyReader): Promise<boolean> {
  if (clientId <= 0) return false
  try {
    const definitions = (await reader.definitions(clientId)).filter(row => row.clientId === clientId && row.isActive && row.currentPublishedVersionId)
    const configured = await Promise.all(definitions.map(async definition => {
      const version = await reader.version(definition.currentPublishedVersionId!)
      if (!version || version.id !== definition.currentPublishedVersionId || version.pipelineDefinitionId !== definition.id || version.status !== 'Published') return false
      return version.stages.some(stage => stage.isActive && (
        ['WORK_ORDER', 'WORK_ORDER_INTAKE', 'ORDER_FOR_HIRING', 'ORDER_FOR_HIRING_WORK_ORDER_ISSUED'].includes(normalized(stage.stageCode))
        || ['WORK_ORDER', 'WORK_ORDER_INTAKE', 'ORDER_FOR_HIRING', 'ORDER_FOR_HIRING_WORK_ORDER_ISSUED'].includes(normalized(stage.stageName))
        || stage.processDocumentRequirements?.some(document => document.documentType === 'WORK_ORDER')
      ))
    }))
    return configured.some(Boolean)
  } catch { return false }
}

export function withoutDisabledWorkOrderReview<T extends { workOrderReview?: unknown }>(values: T, enabled: boolean): T {
  if (enabled) return values
  const { workOrderReview: _review, ...rest } = values
  return rest as T
}
