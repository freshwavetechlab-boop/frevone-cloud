import { postJson } from './apiClient'

export type OfferSetupRow = { sourceRow: number; values: Record<string, string> }
export type OfferSetupJd = { id: number; title: string; description?: string; workLocationId?: number | null; workLocation?: string; project?: string; workOrderId?: number | null }
export type OfferSetupGroup = { key: string; sourceRows: number[]; rosterIds: number[]; roleTitle: string; workLocationId?: number | null; workLocation: string; project: string; candidateCount: number; suggestedJdName: string; existingJds: OfferSetupJd[] }
export type OfferSetupOptions = {
  clientName: string; pipelines: { id: number; clientId: number; name: string; versionId: number; clientName: string }[]
  workOrders: { id: number; label: string }[]; groups: OfferSetupGroup[]; canCreateHiring: boolean; canConfigurePipelines: boolean; warnings: string[]
}
export type OfferSetupPipelineChoice = { mode: 'Existing' | 'Standard' | 'Copy' | 'Skip'; pipelineVersionId?: number; sourcePipelineId?: number; sourceVersionId?: number; name?: string }
export type OfferSetupPipelineResult = { pipelineId?: number | null; versionId?: number | null; name: string; warnings: string[] }
export type OfferSetupGroupPlan = { key: string; sourceRows: number[]; title?: string; description?: string; openings?: number; existingJdId?: number; mode: 'Historical' | 'Active'; publish: boolean }
export type OfferSetupPlan = { clientId: number; rosterIds: number[]; pipelineVersionId?: number; workOrderId?: number; workOrderName?: string; workOrderNumber?: string; groups: OfferSetupGroupPlan[] }
export type OfferSetupResultGroup = { key: string; suggestedJdName?: string; roleTitle: string; status: string; message: string; publicationStatus: string; publicationMessage: string; publicUrl?: string }
export type OfferSetupPreview = { previewToken: string; canApply?: boolean; warnings?: string[]; message?: string; groups?: OfferSetupResultGroup[]; ready?: number; alreadyPrepared?: number; review?: number }
export type OfferSetupResult = { message?: string; createdGroups?: number; reusedGroups?: number; linkedRows?: number; createdApplications?: number; completedJourneys?: number; warnings?: string[]; groups?: OfferSetupResultGroup[] }
export type AgenticOfferSuggestions = { source: 'ai' | 'rules'; model: string; message: string; pipelineNames: string[]; workOrderNames: string[]; groups: { key: string; jdNames: string[]; description: string; reason: string }[] }
const root = '/api/recruitment/document-roster/setup'
export const getOfferSetupOptions = (clientId: number, rows: OfferSetupRow[] = [], rosterIds: number[] = []) =>
  postJson(`${root}/options`, { clientId, rows, rosterIds }, null as OfferSetupOptions | null, { toast: false, loader: false })
export const ensureOfferSetupPipeline = (clientId: number, choice: OfferSetupPipelineChoice) =>
  postJson(`${root}/pipeline?clientId=${clientId}`, choice, null as OfferSetupPipelineResult | null, { toast: false, loader: false })
export const previewOfferSetup = (plan: OfferSetupPlan) => postJson(`${root}/preview`, plan, null as OfferSetupPreview | null, { toast: false, loader: false, timeoutMs: 180000 })
export const applyOfferSetup = (plan: OfferSetupPlan, previewToken: string) => postJson(`${root}/apply`, { ...plan, previewToken }, null as OfferSetupResult | null, { toast: false, loader: false, timeoutMs: 180000 })
export const getAgenticOfferSuggestions = (clientId: number, options: OfferSetupOptions) => postJson('/api/agentic/suggestions', {
  clientId, module: 'recruitment-offer-import', clientName: options.clientName,
  groups: options.groups.slice(0, 12).map(({ key, roleTitle, workLocation, project, candidateCount }) => ({ key, roleTitle: roleTitle.slice(0, 180), workLocation: workLocation.slice(0, 180), project: project.slice(0, 350), candidateCount })),
}, null as AgenticOfferSuggestions | null, { toast: false, loader: false })
