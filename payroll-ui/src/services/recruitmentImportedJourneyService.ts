import { postJson } from './apiClient'

export type ImportedJourneySource = { sourceType: 'Offer' | 'Roster'; sourceId: number; revision?: string }
export type ImportedJourneyItem = ImportedJourneySource & {
  candidateId: number; candidateName: string; candidateCode: string; offerNumber: string
  applicationId?: number | null; positionTitle: string; missingStages: { id: number; name: string }[]
  status: 'Ready' | 'Completed' | 'Already completed' | 'Review'; message: string
}
export type ImportedJourneyPreview = {
  previewToken: string; ready: number; alreadyCompleted: number; review: number; items: ImportedJourneyItem[]
}
export type ImportedJourneyResult = {
  completed: number; alreadyCompleted: number; review: number; items: ImportedJourneyItem[]
}
export type ImportedJourneyScope = { clientId: number; workLocationId?: number }

export const previewImportedJourneys = (scope: ImportedJourneyScope) => postJson(
  '/api/recruitment/imported-journeys/preview', scope, null as ImportedJourneyPreview | null,
  { toast: false, loader: false, timeoutMs: 120000 })

export const completeImportedJourneys = (scope: ImportedJourneyScope, previewToken: string, items: ImportedJourneySource[]) => postJson(
  '/api/recruitment/imported-journeys/apply', { ...scope, previewToken, items }, null as ImportedJourneyResult | null,
  { toast: false, loader: false, timeoutMs: 180000 })
