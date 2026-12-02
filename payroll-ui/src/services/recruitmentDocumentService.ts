import type { WorkLocation } from '../types/payroll'
import { rosterEditValues } from '../utils/recruitmentRosterOperations'
import { apiRequest, deleteJson, getJsonResult, postEmpty, postJson, putJson, readError } from './apiClient'

export type DocumentInput = { key: string; label: string; type: 'text' | 'date' | 'money' | 'number' | 'percent'; required: boolean; sourceHeaders: string[]; defaultValue: string; blankText: string }
export type DocumentImportPreset = { name: string; headerRow: number; defaults: Record<string, string> }
export type DocumentTemplate = { id: number; templateName: string; clientId: number; fields: DocumentInput[]; importPresets: DocumentImportPreset[] }
export type RosterImportSettings = { clientId: number; templateId: number; workLocationId?: number | null; sourceGroup: string; sheetName: string; headerRow: number; mapping: Record<string, number>; defaults: Record<string, string>; sourceRows: number[]; previewToken: string }
export type RosterSheet = { name: string; headers: string[]; sample: string[] }
export type RosterPreviewRow = { sourceRow: number; candidateName: string; email: string; phone: string; positionTitle: string; workLocation: string; workLocationId?: number | null; workLocationStatus?: 'Existing' | 'New' | 'Unassigned'; matchStatus: string; candidateId: number | null; importIssues: string[]; documentIssues: string[]; values: Record<string, string> }
export type RosterPreview = { fileName: string; fileHash: string; previewToken: string; sheets: string[]; sheetName: string; headers: string[]; mapping: Record<string, number>; fields: DocumentInput[]; rows: RosterPreviewRow[] }
export type DocumentRosterRow = { id: number; clientId: number; candidateId: number; candidateCode: string; candidateName: string; email: string; phone: string; sourceGroup: string; workLocationId?: number | null; workLocation: string; offerNumber?: string; releasedAt?: string | null; hasUnreleasedChanges?: boolean; offerMailStatus?: string; offerMailMessage?: string; canEmailOffer?: boolean; offerMailSentAtUtc?: string | null; templateId: number; templateName: string; sourceFileName: string; sourceSheetName: string; sourceRow: number; values: Record<string, string>; documentIssues: string[]; revision: string; sourceRevision?: string; employeeId?: number | null; employeeCode?: string; syncedEmployeeId?: number | null; employeeManagedFields?: string[] }
export type RosterSigningAsset = { available: boolean; fileName: string; contentType: string; width: number; height: number; sha256: string; updatedAt: string | null }
export type RosterReleasePreflight = { canRelease: boolean; checkedAtUtc: string; issues: string[]; items: { rosterId: number; profileCode: string; templateId: number; templateName: string; revision: string; ready: boolean; issues: string[] }[] }
export type RosterImportResult = { createdProfiles: number; reusedProfiles: number; savedRows: number; createdWorkLocations?: number; errors: string[] }
export type RosterClientSummary = { clientId: number; rosterCount: number; offerCount: number }
export type RosterJobDescriptionLink = { rosterId: number; jobDescriptionId: number; source: 'Simple' | 'Existing'; title: string }
export type RosterJobDescription = { id: number; source: 'Simple' | 'Existing'; title: string; summary: string; rolePurpose: string; responsibilities: string[]; skills: string[]; qualifications?: string[]; certifications?: string[]; languages?: string[]; benefits?: string[] }
const root = '/api/recruitment/document-roster'
export const getRosterClientSummary = (signal?: AbortSignal) => getJsonResult<RosterClientSummary[]>(`${root}/client-summary`, [], { signal, toast: false, loader: false })
export const getRosterJobDescriptions = (clientId: number) => getJsonResult<RosterJobDescriptionLink[]>(`${root}/simple-jds?clientId=${clientId}`, [], { toast: false, loader: false })
export const getRosterJobDescription = (clientId: number, rowId: number) => getJsonResult<RosterJobDescription | null>(`${root}/rows/${rowId}/simple-jd?clientId=${clientId}`, null, { toast: false, loader: false })
export const createRosterJobDescription = (clientId: number, row: DocumentRosterRow, positionTitle: string) => postJson(`${root}/rows/${row.id}/simple-jd?clientId=${clientId}`, { positionTitle, revision: row.sourceRevision || row.revision }, null as { jobDescription: RosterJobDescription; linkedRosterIds: number[]; created: boolean } | null, { toast: false, loader: false })
export const createRosterJobDescriptions = (clientId: number, rows: DocumentRosterRow[]) => postJson(`${root}/simple-jds?clientId=${clientId}`, { ids: rows.map(row => row.id), revisions: Object.fromEntries(rows.map(row => [String(row.id), row.sourceRevision || row.revision])) }, null as { created: number; reused: number; linkedRows: number } | null, { toast: false, loader: false })
export const getDocumentTemplates = (clientId: number) => getJsonResult<DocumentTemplate[]>(`${root}/templates?clientId=${clientId}`, [], { toast: false, loader: false })
const preparingTemplates = new Map<string, ReturnType<typeof getDocumentTemplates>>()
// Only opening the bulk workspace provisions a missing default. Do not cache
// results: later visits must see template edits and current server permissions.
export function prepareDocumentTemplates(clientId: number, accessScope: string) {
  const key = JSON.stringify([accessScope, clientId])
  const pending = preparingTemplates.get(key)
  if (pending) return pending
  const request = (async () => {
    const current = await getDocumentTemplates(clientId)
    if (!current.ok || current.data.length) return current
    return postEmpty<DocumentTemplate[]>(`${root}/templates/ensure?clientId=${clientId}`, [], { toast: false, loader: false })
  })().finally(() => { if (preparingTemplates.get(key) === request) preparingTemplates.delete(key) })
  preparingTemplates.set(key, request)
  return request
}
export const getDocumentRoster = (clientId: number) => getJsonResult<DocumentRosterRow[]>(`${root}/rows?clientId=${clientId}`, [], { toast: false, loader: false })
export const getRosterWorkLocations = (clientId: number) => getJsonResult<WorkLocation[]>(`${root}/work-locations?clientId=${clientId}`, [], { toast: false, loader: false })
export const linkRosterWorkLocation = (clientId: number, rows: DocumentRosterRow[], workLocationId: number) => postJson(`${root}/rows/work-location?clientId=${clientId}`, { ids: rows.map(row => row.id), workLocationId, revisions: Object.fromEntries(rows.map(row => [String(row.id), row.sourceRevision || row.revision])) }, null, { toast: false })
const noSigningAsset: RosterSigningAsset = { available: false, fileName: '', contentType: '', width: 0, height: 0, sha256: '', updatedAt: null }
export const getRosterSigningAsset = (clientId: number) => getJsonResult<RosterSigningAsset>(`${root}/signing-asset?clientId=${clientId}`, noSigningAsset, { toast: false, loader: false })
export const removeRosterSigningAsset = (clientId: number) => deleteJson(`${root}/signing-asset?clientId=${clientId}`, null, { toast: false })
export async function uploadRosterSigningAsset(clientId: number, file: File) {
  const form = new FormData(); form.append('file', file)
  const response = await apiRequest(`${root}/signing-asset?clientId=${clientId}`, { method: 'POST', body: form, loader: false, toast: false })
  if (!response.ok) throw new Error(await readError(response))
  return await response.json() as RosterSigningAsset
}

export async function uploadDocumentRoster<T>(action: 'inspect' | 'preview' | 'import', file: File, settings: RosterImportSettings) {
  const form = new FormData(); form.append('file', file); form.append('settings', JSON.stringify(settings))
  const response = await apiRequest(`${root}/${action}`, { method: 'POST', body: form, loader: false, toast: false, timeoutMs: action === 'import' ? 600000 : 60000 })
  if (!response.ok) throw new Error(await readError(response))
  return await response.json() as T
}
export const editDocumentRoster = (clientId: number, row: DocumentRosterRow, values: Record<string, string>, fields: DocumentInput[]) => putJson<{ values: Record<string, string>; revision: string }, null>(`${root}/rows/${row.id}?clientId=${clientId}`, { values: rosterEditValues(fields, row, values), revision: row.revision }, null, { toast: false })

export function rosterOfferPreviewPath(clientId: number, rosterId: number, canIssue: boolean, applySignature = false, revision?: string) {
  const query = new URLSearchParams({ clientId: String(clientId), applySignature: String(applySignature) })
  if (revision) query.set('revision', revision)
  return `${root}/rows/${rosterId}/${canIssue ? 'preview-pdf' : 'draft'}?${query.toString()}` as const
}

export async function downloadRosterDrafts(clientId: number, ids: number[]) {
  const single = ids.length === 1
  const response = await apiRequest(single ? `${root}/rows/${ids[0]}/draft?clientId=${clientId}` : `${root}/drafts?clientId=${clientId}`, { method: 'POST', ...(single ? {} : { body: JSON.stringify({ ids }) }), timeoutMs: 180000, loader: false, toast: false })
  if (!response.ok) throw new Error(await readError(response))
  await saveRosterDownload(response, single ? 'draft-offer.pdf' : 'draft-offers.zip')
}

export const preflightRosterLetters = (clientId: number, ids: number[], applySignature: boolean, revisions: Record<string, string>, signal?: AbortSignal) => postJson(`${root}/releases/preflight?clientId=${clientId}`, { ids, applySignature, revisions }, null as RosterReleasePreflight | null, { timeoutMs: 180000, loader: false, toast: false, signal })

export async function releaseRosterLetters(clientId: number, ids: number[], applySignature: boolean, revisions?: Record<string, string>) {
  const single = ids.length === 1
  const revision = revisions?.[String(ids[0])]
  const response = await apiRequest(single ? `${root}/rows/${ids[0]}/release?clientId=${clientId}&applySignature=${applySignature}${revision ? `&revision=${encodeURIComponent(revision)}` : ''}` : `${root}/releases?clientId=${clientId}`, { method: 'POST', ...(single ? {} : { body: JSON.stringify({ ids, applySignature, ...(revisions ? { revisions } : {}) }) }), timeoutMs: 180000, loader: false, toast: false })
  if (!response.ok) throw new Error(await readError(response))
  await saveRosterDownload(response, single ? 'offer-letter.pdf' : 'offer-letters.zip')
}

async function saveRosterDownload(response: Response, fallbackName: string) {
  const disposition = response.headers.get('content-disposition') || ''
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1]
  const name = encoded ? decodeURIComponent(encoded) : /filename="?([^";]+)/i.exec(disposition)?.[1] || fallbackName
  const blob = await response.blob(), link = document.createElement('a'), url = URL.createObjectURL(blob)
  link.href = url; link.download = name; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
