import type { SimulationLocationInput, SimulationResult } from '../services/payrollCalculationService'
import type { LocationSalaryBinding, LocationSalaryRulesDocument } from '../types/locationSalaryRules'

export function locationSimulationRuleContext(document: LocationSalaryRulesDocument | null | undefined, templateId?: string, componentIds?: string[], draftBindings?: LocationSalaryBinding[]) {
  const included = componentIds ? new Set(componentIds) : undefined
  const active = document?.rules.filter(rule => rule.active) ?? []
  const automaticComponentIds = [...new Set(active.filter(rule => rule.calculationType === 'Formula' && rule.formula?.trim()
    && (!included || included.has(rule.componentId))).map(rule => rule.componentId))]
  const formulaMode = document?.formulaRulesEnabled || active.some(rule => rule.calculationType === 'Formula' && rule.formula?.trim())
  const bindings = draftBindings ?? document?.bindings.filter(binding => binding.templateId === templateId) ?? []
  // A Main input is still needed at locations where an automatic formula is
  // blank. Only legacy bound inputs are globally controlled by the old mode.
  const legacyComponentIds = [...new Set(bindings.filter(binding => binding.source === 'LocationRule'
    && (!included || included.has(binding.componentId))
    && (!formulaMode || active.some(rule => rule.componentId === binding.componentId && rule.calculationType !== 'Formula' && rule.value != null)))
    .map(binding => binding.componentId))]
  // Formula mode also allows a cleared legacy cell to inherit Main. Until the
  // server resolves the selected locations, a client-wide numeric rule cannot
  // prove that every location controls this component.
  const locationComponentIds = formulaMode ? [] : legacyComponentIds
  return { enabled: automaticComponentIds.length > 0 || legacyComponentIds.length > 0, locationComponentIds, automaticComponentIds }
}

export type LocationSimulationRow = { workLocationId: number; presentDays: string; payableDays: string }
export const managedLocationSimulation = (result?: SimulationResult | null) => result?.locationAllocations?.origin === 'MainLocationRules' || !!result?.locationInputs?.length || !!result?.locationComponentIds?.length
export function savedLocationSimulationRows(result?: SimulationResult | null): LocationSimulationRow[] {
  const rows = result?.locationInputs?.length ? result.locationInputs : result?.locationAllocations?.origin === 'MainLocationRules' ? result.locationAllocations.parts : []
  return rows.map(row => ({ workLocationId: row.workLocationId, presentDays: row.presentDays == null ? '' : String(row.presentDays), payableDays: row.payableDays == null ? '' : String(row.payableDays) }))
}
export function parseLocationSimulationRows(value: string | undefined): LocationSimulationRow[] | undefined {
  if (value === undefined) return undefined
  try {
    const rows: unknown = JSON.parse(value)
    if (!Array.isArray(rows) || rows.length > 1000 || rows.some(row => !row || typeof row.workLocationId !== 'number' || typeof row.presentDays !== 'string' || typeof row.payableDays !== 'string')) throw Error()
    return rows
  } catch { throw Error('Review the temporary location attendance rows.') }
}
export function prepareLocationSimulation(rows: LocationSimulationRow[] | undefined, divisor: number | null) {
  const fail = (error: string) => ({ valid: false, error, inputs: [] as SimulationLocationInput[], presentDays: null as number | null, payableDays: null as number | null })
  if (!rows?.length) return fail('Choose a work location to test this template’s location rules.')
  if (divisor == null || !Number.isInteger(divisor) || divisor < 1 || divisor > 31) return fail('Enter a whole monthly payroll divisor from 1 to 31.')
  const seen = new Set<number>(), inputs: SimulationLocationInput[] = []
  for (const row of rows) {
    if (!Number.isSafeInteger(row.workLocationId) || row.workLocationId <= 0) return fail('Choose a work location for each attendance row.')
    if (seen.has(row.workLocationId)) return fail('This work location occurs twice. Keep one temporary attendance row per location.')
    seen.add(row.workLocationId)
    if (!row.presentDays.trim() || !row.payableDays.trim()) return fail('Enter Present and Payable days for every location. Enter 0 when intended; blank remains pending.')
    const presentDays = Number(row.presentDays), payableDays = Number(row.payableDays)
    if ([presentDays, payableDays].some(value => !Number.isFinite(value) || value < 0 || value > divisor || Math.abs(value * 10000 - Math.round(value * 10000)) > 0.000001)) return fail('Location attendance must fit the monthly divisor, with up to four decimal places.')
    inputs.push({ workLocationId: row.workLocationId, presentDays, payableDays })
  }
  const total = (field: 'presentDays' | 'payableDays') => Math.round(inputs.reduce((sum, row) => sum + row[field], 0) * 10000) / 10000
  const presentDays = total('presentDays'), payableDays = total('payableDays')
  if (presentDays > divisor || payableDays > divisor) return fail(`Combined location days exceed the monthly divisor ${divisor}. The divisor is used once.`)
  return { valid: true, error: '', inputs, presentDays, payableDays }
}
