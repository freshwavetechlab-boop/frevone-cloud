import { postJson, type ApiResult } from './apiClient'

export type EmployeeBulkMappingColumn = { columnIndex: number; sourceHeader: string; hasNumbers?: boolean; hasText?: boolean; hasFormula?: boolean }
export type EmployeeBulkMappingSuggestion = { targetCode: string; columnIndex: number; confidence: number; reason: string }
export type EmployeeBulkMappingRequest = { salaryTemplateId?: string; columns: EmployeeBulkMappingColumn[]; currentMappings?: { targetCode: string; columnIndex: number }[] }
export type EmployeeBulkMappingResult = { suggestions: EmployeeBulkMappingSuggestion[]; method: 'ai' | 'rules'; model: string; message: string }

export async function suggestEmployeeBulkMapping(clientId: number, request: EmployeeBulkMappingRequest, signal: AbortSignal): Promise<ApiResult<EmployeeBulkMappingResult | null>> {
  if (!Number.isSafeInteger(clientId) || clientId <= 0) return { ok: false, data: null, status: 400, error: 'Choose a client before checking AI mapping suggestions.' }
  const result = await postJson<EmployeeBulkMappingRequest, EmployeeBulkMappingResult | null>(`/api/employees/suggest-mapping?clientId=${clientId}`, request, null,
    { signal, loader: false, toast: false, timeoutMs: 70000 })
  if (!result.ok) return result
  const value = result.data
  if (!value || !['ai', 'rules'].includes(value.method) || typeof value.model !== 'string' || typeof value.message !== 'string'
      || !Array.isArray(value.suggestions) || value.suggestions.length > request.columns.length
      || value.suggestions.some(item => !item || typeof item.targetCode !== 'string' || !item.targetCode
        || !Number.isSafeInteger(item.columnIndex) || !request.columns.some(column => column.columnIndex === item.columnIndex)
        || !Number.isFinite(item.confidence) || item.confidence < 0 || item.confidence > 1 || typeof item.reason !== 'string')
      || new Set(value.suggestions.map(item => item.targetCode)).size !== value.suggestions.length
      || new Set(value.suggestions.map(item => item.columnIndex)).size !== value.suggestions.length) {
    return { ...result, ok: false, data: null, error: 'AI mapping suggestions could not be verified. Header suggestions remain available.' }
  }
  return result
}
