import type { Component, StructureLine } from '../types/payroll'
import type { LocationSalaryBinding, LocationSalaryRule, LocationSalaryRulesDocument, LocationSalaryScope } from '../types/locationSalaryRules'
import { validateSalaryTemplateFormula } from './salaryTemplateFormulaValidation'
import { salaryTemplateLineFormula } from './salary'

/** Visible Main fallback only; reading it must never create a location override. */
export function locationTemplateFormula(component: Component, line?: StructureLine) {
  return line ? salaryTemplateLineFormula(line, component).trim() || '0' : '0'
}

/** Numeric legacy rules keep their existing meaning until explicitly replaced. */
export const locationRuleFormulaText = (rule?: LocationSalaryRule) => rule?.calculationType === 'Formula' ? rule.formula || '' : ''
export function locationRuleLegacyHint(rule?: LocationSalaryRule) {
  if (!rule || rule.calculationType === 'Formula') return ''
  const kind = rule.calculationType === 'Percent' ? 'percentage' : rule.calculationType === 'DailyRate' ? 'daily rate' : 'monthly amount'
  return `Saved ${kind}: ${rule.value ?? 'not supplied'}${rule.calculationType === 'Percent' ? '%' : ''} · unchanged until replaced or cleared`
}

export function locationRuleKnownTokens(tokens: Iterable<string>, component?: Pick<Component, 'code'>) {
  const own = component?.code.toUpperCase()
  return new Set([...tokens].map(token => token.toUpperCase()).filter(token => !/^LOCATION_[A-Z0-9_]+_(RATE|VALUE)$/.test(token) && (!own || ![own, `${own}_MONTHLY`, `${own}_EARNED`].includes(token))))
}

export function validateLocationRuleFormula(formula: string, knownTokens?: Set<string>, nonNegative = false) {
  return formula.trim() ? validateSalaryTemplateFormula(formula, knownTokens, { nonNegative }) : []
}

export function replaceLocationFormula(document: LocationSalaryRulesDocument, selector: { workLocationId?: number; cityCategory?: string }, componentId: string, formula: string, id: string) {
  return replaceLocationSalaryRule(document, selector, componentId, formula.trim() ? { id, componentId, ...selector, calculationType: 'Formula', formula, value: null, active: true } : null)
}

export const locationSalaryToken = (componentCode: string, type: LocationSalaryRule['calculationType']) => `LOCATION_${componentCode.toUpperCase()}_${type === 'Percent' ? 'RATE' : 'VALUE'}`
export function defaultLocationSalaryScope(component: Pick<Component, 'category' | 'componentRole' | 'statutoryType'> & Partial<Pick<Component, 'proRata' | 'calculationType'>>, line?: StructureLine): LocationSalaryScope {
  const daily = (line?.calculationType || component.calculationType) === 'Daily Rate'
  const proRata = line?.proRataOverride === 'true' ? true : line?.proRataOverride === 'false' ? false : component.proRata
  return component.category === 'Deduction' || component.category === 'Benefit' || component.componentRole === 'Information' || component.componentRole.toLowerCase().includes('deduction') || component.statutoryType && component.statutoryType !== 'None' || !daily && proRata === false ? 'Monthly' : 'PerLocation'
}

export function resolveLocationSalaryRule(document: LocationSalaryRulesDocument, componentId: string, workLocationId: number, templateId?: string) {
  const rules = document.rules.filter(rule => rule.active && rule.componentId === componentId)
  const direct = rules.find(rule => rule.workLocationId === workLocationId)
  const category = document.locations.find(location => location.workLocationId === workLocationId)?.cityCategory
  const matchesCategory = (rule: LocationSalaryRule) => !rule.workLocationId && !!category && rule.cityCategory?.toLowerCase() === category.toLowerCase()
  const boundNumeric = direct && direct.calculationType !== 'Formula' && !!templateId && document.bindings.some(binding => binding.templateId === templateId && binding.componentId === componentId && binding.source === 'LocationRule')
  if (!boundNumeric) {
    const formula = rules.find(rule => rule.workLocationId === workLocationId && rule.calculationType === 'Formula' && rule.formula?.trim())
      || rules.find(rule => matchesCategory(rule) && rule.calculationType === 'Formula' && rule.formula?.trim())
    if (formula) return formula
  }
  // With a template context, numeric legacy values only participate through
  // that template's saved binding, exactly as the payroll engine resolves them.
  if (templateId && !document.bindings.some(binding => binding.templateId === templateId && binding.componentId === componentId && binding.source === 'LocationRule')) return undefined
  return direct || rules.find(matchesCategory)
}

export function replaceLocationSalaryRule(document: LocationSalaryRulesDocument, selector: { workLocationId?: number; cityCategory?: string }, componentId: string, rule: LocationSalaryRule | null) {
  const same = (value: LocationSalaryRule) => value.componentId === componentId && (selector.workLocationId ? value.workLocationId === selector.workLocationId : !value.workLocationId && value.cityCategory === selector.cityCategory)
  return { ...document, rules: [...document.rules.filter(value => !same(value)), ...(rule ? [rule] : [])] }
}

export function replaceTemplateLocationBindings(document: LocationSalaryRulesDocument, templateId: string, bindings: LocationSalaryBinding[]) {
  return { ...document, bindings: [...document.bindings.filter(binding => binding.templateId !== templateId), ...bindings.map(binding => ({ ...binding, templateId }))] }
}

export function locationSalaryBindingProblems(document: LocationSalaryRulesDocument | null, bindings: LocationSalaryBinding[], components: Component[], lines: StructureLine[]) {
  if (!document) return []
  return bindings.filter(binding => binding.source === 'LocationRule').flatMap(binding => {
    const component = components.find(item => String(item.id) === binding.componentId), line = lines.find(item => String(item.componentId) === binding.componentId)
    if (!component || !line) return []
    const rules = document.rules.filter(rule => rule.active && rule.value != null && rule.componentId === binding.componentId)
    if (!rules.length) return []
    const expression = [line.formula, line.value, component.formula, component.value].find(text => text?.trim()) || ''
    const variables = new Set(expression.toUpperCase().match(/\b[A-Z_][A-Z0-9_]*\b/g) || [])
    const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(expression.replace(/^=/, '').trim())
    const kinds = new Set(rules.map(rule => rule.calculationType))
    const percent = locationSalaryToken(component.code, 'Percent'), value = locationSalaryToken(component.code, 'MonthlyAmount')
    if (kinds.has('Percent') && !variables.has(percent)) return [`${component.name}: enter ${percent} in the Main formula, or replace the saved numeric location rule with a full formula under Location rules.`]
    if (!numeric && ((line.calculationType || component.calculationType) === 'Formula') && (kinds.has('MonthlyAmount') || kinds.has('DailyRate')) && !variables.has(value)) return [`${component.name}: enter ${value} in the Main formula, or replace the saved numeric location rule with a full formula under Location rules.`]
    return []
  })
}

export function locationRuleValue(text: string): number | null {
  if (!text.trim()) return null
  if (!/^\d+(?:\.\d{0,4})?$/.test(text.trim())) throw Error('Enter a number from 0 to 1,000,000,000 with up to four decimal places.')
  const value = Number(text)
  if (!Number.isFinite(value) || value < 0 || value > 1_000_000_000) throw Error('Enter a number from 0 to 1,000,000,000 with up to four decimal places.')
  return value
}
