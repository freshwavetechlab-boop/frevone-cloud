import { getJsonResult, putJson, type ApiOptions, type ApiResult } from './apiClient'
import type { LocationSalaryRulesDocument, SaveLocationSalaryRulesRequest } from '../types/locationSalaryRules'

export const emptyLocationSalaryRules = (clientId: number): LocationSalaryRulesDocument => ({ schemaVersion: 1, clientId, revision: 0, locations: [], rules: [], bindings: [] })
const validDocument = (value: LocationSalaryRulesDocument | null, clientId: number): value is LocationSalaryRulesDocument => !!value && value.schemaVersion === 1 && value.clientId === clientId && Number.isSafeInteger(value.revision) && value.revision >= 0 && Array.isArray(value.locations) && Array.isArray(value.rules) && Array.isArray(value.bindings)
// Keep the deadline alive through response-body reading as well as headers.
async function rulesRequest<T>(options: ApiOptions, request: (options: ApiOptions) => Promise<ApiResult<T>>): Promise<ApiResult<T>> {
  const controller = new AbortController()
  let timedOut = false
  const timeout = setTimeout(() => { timedOut = true; controller.abort() }, options.timeoutMs ?? 30000)
  try {
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal
    const result = await request({ ...options, signal })
    return timedOut && !result.ok ? { ...result, error: options.timeoutMessage || 'Location salary rules request timed out. Reload to check the current saved version before retrying.' } : result
  } finally { clearTimeout(timeout) }
}
export const getLocationSalaryRules = async (clientId: number, options: ApiOptions = {}): Promise<ApiResult<LocationSalaryRulesDocument>> => {
  const result = await rulesRequest<LocationSalaryRulesDocument | null>({ toast: false, loader: false, ...options }, requestOptions => getJsonResult<LocationSalaryRulesDocument | null>(`/api/clients/${clientId}/location-salary-rules`, null, requestOptions))
  if (result.ok && validDocument(result.data, clientId)) return { ...result, data: result.data }
  return { ...result, ok: false, data: emptyLocationSalaryRules(clientId), error: result.error || 'The location salary rules response is missing or belongs to another client. Reload before editing.' }
}
export const saveLocationSalaryRules = async (document: LocationSalaryRulesDocument, options: ApiOptions = {}) => {
  const body: SaveLocationSalaryRulesRequest = { expectedRevision: document.revision, formulaRulesEnabled: true, locations: document.locations, rules: document.rules, bindings: document.bindings }
  const result = await rulesRequest<LocationSalaryRulesDocument | null>({ toast: false, loader: false, ...options }, requestOptions => putJson<SaveLocationSalaryRulesRequest, LocationSalaryRulesDocument | null>(`/api/clients/${document.clientId}/location-salary-rules`, body, null, requestOptions))
  if (!result.ok || !validDocument(result.data, document.clientId) || result.data.revision <= document.revision) return { ...result, ok: false, data: document, error: result.error || 'The server did not confirm the saved location salary rule version. Reload and review before retrying.' }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('payroll:location-salary-rules-updated', { detail: { clientId: document.clientId, revision: result.data.revision } }))
  return { ...result, data: result.data }
}
