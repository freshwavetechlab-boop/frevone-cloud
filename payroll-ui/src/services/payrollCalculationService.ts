import { useEffect, useState } from 'react'
import type { Component, Structure } from '../types/payroll'
import { getJsonResult, postJson } from './apiClient'
import { reviewSnapshot, type ReviewSnapshot } from './payrollAdvisorService'
import type { LocationSalaryBinding } from '../types/locationSalaryRules'

export type PayrollValue = { token: string; meaning: string; source: string; unit: string; example: string; availability: string; legacy: boolean; componentId?: string | null }
export type SimulationLocationInput = { workLocationId: number; presentDays: number; payableDays: number }
export type SimulationLocationComponentPart = { partKey?: string; workLocationId: number; payrollDays?: number; presentDays?: number; payableDays?: number; scope?: string; formula?: string; monthly?: number; earned?: number }
export type SimulationLine = { code: string; name: string; category: string; formula: string; substituted: string; raw: number; monthly: number; earned: number; unroundedEarned?: number | null; proRata: boolean; source: string; rounding: string; inputs: Record<string, number>; componentId?: string; calculationType?: string; baseComponent?: string; payType?: string; dailyRate?: number | null; amountOverride?: boolean; monthlyTarget?: number | null; namedOperands?: NamedFormulaInputContext | null; namedOperandParts?: Record<string, NamedFormulaInputContext> | null; locationParts?: SimulationLocationComponentPart[] | null }
export type NamedFormulaInputDefinition = { key: string; label: string; unit: 'Amount' | 'PercentPoints' | 'Hours' | 'Days'; precision: number; minimum: number; maximum: number; required: boolean; purpose: 'FormulaOperandOnly' }
export type NamedFormulaInputContext = { definitions: NamedFormulaInputDefinition[]; values: Record<string, number>; declarationHash: string; manifestHash: string }
export type FormulaWorkbookEmployee = { employeeId: number; employeeCode: string; employeeName: string; calculation: SimulationResult; reviewedExtraDutyUnits?: boolean; namedInputs?: NamedFormulaInputContext | null; location?: { key: string; assignmentId: string; workLocationId: number; workLocationName: string; rulesHash: string; contextVersion: string; inputVersion: string } | null }
export type FormulaWorkbookRequest={clientId:number;payPeriod:string;employeeIds:number[];attendancePolicyBatchId:string;attendanceGroupIds:number[];includeLocationParts?:boolean;attendanceContextVersion?:string;workLocationId?:number}
export const getPayrollFormulaWorkbook = (request:FormulaWorkbookRequest) => postJson('/api/payroll-calculation/formula-workbook', request, [] as FormulaWorkbookEmployee[], { toast: false, timeoutMs: 600000 })
export type AttendanceInputEvidence = { sourceKind: string; payPeriod: string; workingDays: number | null; presentDays: number | null; actualPresenceKnown?: boolean; payableDays: number | null; weeklyOffPayableUnits: number | null; holidayPayableUnits: number | null; cycleStart: string | null; cycleEnd: string | null; temporaryDayOverrides: boolean; policyValidationError: string; explanation: string }
export type SimulationLocationAllocations = { version: number; origin?: string; clientId: number; employeeId: number; payPeriod: string; referenceAssignmentId?: string | null; parts: { partKey: string; assignmentId: string; workLocationId: number; salaryStructureId: string; payrollDays: number; presentDays: number; payableDays: number }[] }
export type SimulationResult = { clientId?: number; employeeId?: number | null; employeeCode?: string; employeeName?: string; workLocationId?: number; workLocationName?: string; locations?: { workLocationId: number; workLocationName: string; templateId: string }[]; payPeriod?: string; locationAllocations?: SimulationLocationAllocations | null; locationInputs?: { workLocationId: number; presentDays: number | null; payableDays: number | null }[]; locationComponentIds?: string[]; attendanceEvidence?: AttendanceInputEvidence | null; componentInputs?: Record<string, number | null> | null; mode: string; templateId: string; employee: string; complete: boolean; coverage: string; issues: { severity: string; component: string; message: string; action: string }[]; inputs: { name: string; value: number | null; source: string; unit: string }[]; lines: SimulationLine[]; gross: number | null; deductions: number | null; benefits: number | null; net: number | null }
export type SimulationMode = 'Template' | 'Employee' | 'EmployeeTemplate'
export type SimulationEmployee = { id: number; code: string; name: string; isActive?: boolean }
export type SimulationClientEmployees = { items: SimulationEmployee[]; total: number }
const catalogueCache = new Map<string, PayrollValue[]>()
const catalogueRequests = new Map<string, Promise<{ values: PayrollValue[]; error: string }>>()
function loadPayrollCatalogue(key: string) {
  const pending = catalogueRequests.get(key)
  if (pending) return pending
  const controller = new AbortController()
  const deadline = setTimeout(() => controller.abort(), 30000)
  const request = postJson('/api/payroll-calculation/catalogue', JSON.parse(key), [] as PayrollValue[], { toast: false, loader: false, signal: controller.signal })
    .then(result => {
      const valid = result.ok && Array.isArray(result.data) && result.data.some(value => value.token === 'PAYROLL_DAYS')
      if (valid) {
        if (catalogueCache.size > 30) catalogueCache.clear()
        catalogueCache.set(key, result.data)
      }
      return { values: valid ? result.data : [], error: valid ? '' : controller.signal.aborted ? 'Formula suggestions timed out. Retry loading them.' : result.error || 'Engine input catalogue is unavailable. Retry loading formula suggestions.' }
    })
    .catch(() => ({ values: [] as PayrollValue[], error: 'Formula suggestions could not be loaded. Retry loading them.' }))
    .finally(() => { clearTimeout(deadline); if (catalogueRequests.get(key) === request) catalogueRequests.delete(key) })
  catalogueRequests.set(key, request)
  return request
}
export function usePayrollCatalogue(components: Component[], enabled = true, included?: string[], exclude?: string, context?: { clientId?: number; templateId?: string }) {
  const key = JSON.stringify({ components: components.filter(c => c.code.trim()).map(c => ({ id: String(c.id), code: c.code, name: c.name, active: c.active })), includedComponentIds: included, excludeComponentId: exclude, ...(context?.clientId ? { clientId: context.clientId } : {}), ...(context?.templateId ? { templateId: context.templateId } : {}) })
  const [state, setState] = useState<{ key: string; values: PayrollValue[]; error: string; loading: boolean }>({ key: '', values: [], error: '', loading: false })
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const cached = catalogueCache.get(key)
    if (cached) { setState({ key, values: cached, error: '', loading: false }); return }
    setState({ key, values: [], error: '', loading: true })
    void loadPayrollCatalogue(key).then(result => {
      if (cancelled) return
      setState({ key, ...result, loading: false })
    })
    return () => { cancelled = true }
  }, [key, enabled, retry])
  return { values: state.key === key ? state.values : [], error: state.key === key ? state.error : '', loading: enabled && (state.key !== key || state.loading), reload: () => { catalogueCache.delete(key); setRetry(n => n + 1) } }
}
export const valueOptions = (values: PayrollValue[]) => values.map(v => ({ value: v.token, label: `${v.token} - ${v.meaning}`, disabled: v.availability.startsWith('Missing from') }))
export const valueHints = (values: PayrollValue[]) => values.map(v => ({ label: v.token, meaning: `${v.meaning} Source: ${v.source}. ${v.availability}.`, example: v.example }))
export const simulationEmployees = (clientId: number, search: string, templateId?: string, payPeriod?: string) => getJsonResult(`/api/payroll-calculation/employees?clientId=${clientId}&search=${encodeURIComponent(search)}${templateId == null ? '' : `&templateId=${encodeURIComponent(templateId)}`}${payPeriod == null ? '' : `&payPeriod=${encodeURIComponent(payPeriod)}`}`, [] as SimulationEmployee[], { toast: false, loader: false })
export const getSimulationClientEmployees = (clientId: number, search: string) => getJsonResult<SimulationClientEmployees | null>(`/api/payroll-calculation/employees?scope=Client&clientId=${clientId}&search=${encodeURIComponent(search)}`, null, { toast: false, loader: false })
export type SourceSalaryScenario = { mode: 'Template'; clientId: number; templateId: string; snapshot: ReviewSnapshot; payrollDays: number; presentDays: number; payableDays: number; annualCtc: number; amountOverrides: Record<string, number>; reviewedExtraDutyUnits?: boolean; payPeriod?: string }
export function simulateSalary(args: { mode: SimulationMode; clientId: number; employeeId?: number; template: Structure; components: Component[]; snapshot?: ReviewSnapshot; payPeriod: string; payrollDays: number | null; presentDays: number | null; payableDays: number | null; annualCtc: number | null; amountOverrides: Record<string, number>; clearedComponentIds?: string[]; clearAnnualCtc?: boolean; reviewedExtraDutyUnits?: boolean; workLocationId?: number; locationInputs?: SimulationLocationInput[]; locationBindings?: LocationSalaryBinding[] }) {
  return postJson('/api/payroll-calculation/simulate', { ...args, locationBindings: args.mode === 'Employee' ? undefined : args.locationBindings, template: undefined, components: undefined, templateId: String(args.template.id || ''), snapshot: args.mode !== 'Employee' ? args.snapshot ?? reviewSnapshot(args.components, undefined, args.template, args.clientId) : undefined }, null as SimulationResult | null, { toast: false, loader: false, timeoutMs: 90000 })
}
