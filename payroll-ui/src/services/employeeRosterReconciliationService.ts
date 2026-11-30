import { apiRequest, type ApiOptions, type ApiResult } from './apiClient'
import type { EmployeeImportPreflight } from './settingsService'

export type EmployeeRosterClassification = 'Existing' | 'New' | 'Returning' | 'Conflict'
export type EmployeeRosterRow = {
  sheet: string; rowNumber: number; classification: EmployeeRosterClassification
  employeeId?: number | null; employeeCode: string; employeeName: string; reasons: string[]
}
export type EmployeeRosterMissing = { id: number; employeeCode: string; name: string }
export type EmployeeRosterCodeResolution = { sheet: string; rowNumber: number; employeeCode: string; kind: 'Generated' | 'Recovered' }
export type EmployeeRosterPreview = {
  clientId: number; asOfDate: string; completeRoster: boolean; previewToken: string; expiresAtUtc: string; rosterHash: string
  importReview: EmployeeImportPreflight; rows: EmployeeRosterRow[]; missingEmployees: EmployeeRosterMissing[]
  counts: { existing: number; new: number; returning: number; conflicts: number; missing: number }
  codeResolutions: EmployeeRosterCodeResolution[]; canResign: boolean; errors: string[]
}
export type EmployeeRosterPreviewRequest = { clientId: number; file: File; asOfDate: string; completeRoster: boolean; codePrefix?: string }

const emptyPreview: EmployeeRosterPreview = { clientId: 0, asOfDate: '', completeRoster: false, previewToken: '', expiresAtUtc: '', rosterHash: '',
  importReview: { reviewToken: '', totalRows: 0, canImport: false, requiresConfirmation: false, rows: [], errors: [] }, rows: [], missingEmployees: [],
  counts: { existing: 0, new: 0, returning: 0, conflicts: 0, missing: 0 }, codeResolutions: [], canResign: false, errors: [] }

export async function previewEmployeeRoster(request: EmployeeRosterPreviewRequest, options: ApiOptions = {}): Promise<ApiResult<EmployeeRosterPreview>> {
  const body = new FormData()
  body.append('clientId', String(request.clientId)); body.append('file', request.file)
  body.append('asOfDate', request.asOfDate); body.append('completeRoster', String(request.completeRoster))
  if (request.codePrefix?.trim()) body.append('codePrefix', request.codePrefix.trim())
  try {
    const response = await apiRequest('/api/employees/roster-reconciliation/preview', { ...options, method: 'POST', body, toast: false, loader: false, timeoutMs: 180000 })
    const value = await response.json() as EmployeeRosterPreview & { error?: string; detail?: string; message?: string }
    if ((response.ok || response.status === 422) && value.clientId === request.clientId && Array.isArray(value.rows) && Array.isArray(value.missingEmployees))
      return { ok: true, data: value, error: '', status: response.status }
    return { ok: false, data: emptyPreview, error: value.error || value.detail || value.message || 'The client list could not be compared. Review the file and try again.', status: response.status }
  } catch (error) {
    return { ok: false, data: emptyPreview, error: error instanceof Error ? error.message : 'The client list could not be compared.', status: 0 }
  }
}
