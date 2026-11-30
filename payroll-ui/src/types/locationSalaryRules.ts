export type SalaryCityCategory = '' | 'Metro' | 'NonMetro'
export type LocationSalaryCalculation = 'Formula' | 'MonthlyAmount' | 'DailyRate' | 'Percent'
export type LocationSalarySource = 'Template' | 'LocationRule'
export type LocationSalaryScope = 'PerLocation' | 'Monthly'

export type LocationSalaryRule = {
  id: string
  componentId: string
  workLocationId?: number | null
  cityCategory?: string | null
  calculationType: LocationSalaryCalculation
  value?: number | null
  formula?: string | null
  baseComponentCode?: string | null
  active: boolean
}
export type LocationSalaryBinding = {
  templateId: string
  componentId: string
  source: LocationSalarySource
  scope: LocationSalaryScope
}
export type LocationSalaryRulesDocument = {
  schemaVersion: number
  clientId: number
  revision: number
  formulaRulesEnabled?: boolean
  locations: { workLocationId: number; cityCategory: string }[]
  rules: LocationSalaryRule[]
  bindings: LocationSalaryBinding[]
  updatedAtUtc?: string | null
  updatedBy?: string
}
export type SaveLocationSalaryRulesRequest = Pick<LocationSalaryRulesDocument, 'locations' | 'rules' | 'bindings' | 'formulaRulesEnabled'> & { expectedRevision: number }
