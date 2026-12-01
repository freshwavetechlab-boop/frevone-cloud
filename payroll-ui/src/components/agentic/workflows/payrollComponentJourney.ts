import { getJsonResult, postJson } from '../../../services/apiClient'
import { createClientSalaryTemplate, updateClientSalaryTemplate, saveSalaryComponent } from '../../../services/settingsService'
import { getLocationSalaryRules, saveLocationSalaryRules } from '../../../services/locationSalaryRulesService'
import type { Component, Setup, Structure, StructureLine } from '../../../types/payroll'
import type { PayrollValue } from '../../../services/payrollCalculationService'
import { component0, structure0 } from '../../../data/payrollDefaults'
import { calculationKind, displayFormula, employeeStatutoryTypes, employerStatutoryTypes, validateSalaryComponent } from '../../../utils/salaryComponentConfig'
import { preferredSalaryTemplate, scopeSalaryTemplates, templateForClient } from '../../../utils/salaryTemplateContext'
import { salaryTemplateReadiness } from '../../../utils/salaryTemplateReadiness'
import { nonNegativeSalaryAmount, validateSalaryTemplateFormula } from '../../../utils/salaryTemplateFormulaValidation'
import { employeeSalaryInputFields } from '../../../utils/employeeSalaryImport'
import { inlineRequest, InlineWorkflowCancelled, type InlineQuestion, type InlineWorkflowResult } from '../inlineWorkflow'
import type { PayrollWorkflowContext } from './payrollWorkflow'

type Ctx = PayrollWorkflowContext
type Source = Pick<Setup, 'salaryComponents' | 'salaryStructures'>
type Mode = 'formula' | 'location' | 'fixed' | 'employee' | 'existing' | 'daily'
type Preset = { name: string; code: string; category: string; componentRole: string; statutoryType: string; matches: (component: Component) => boolean }
const opts = { loader: false, toast: false }
const pending = (message: string): InlineWorkflowResult => ({ message, pending: true })
const alive = (ctx: Ctx) => { if (!ctx.alive()) throw new InlineWorkflowCancelled() }
const ask = async <T,>(ctx: Ctx, question: InlineQuestion) => { alive(ctx); const answer = await ctx.ask<T>(question); alive(ctx); return answer }
const choice = <T extends string | number>(ctx: Ctx, title: string, choices: Array<{ value: T; label: string }>, initialValue?: T) => ask<T>(ctx, { kind: 'choice', title, choices, initialValue })
const yes = (ctx: Ctx, title: string, initial?: boolean) => choice(ctx, title, [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }], initial === undefined ? undefined : initial ? 'yes' : 'no').then(value => value === 'yes')
const review = (ctx: Ctx, title: string, rows: NonNullable<InlineQuestion['rows']>) => ask<string>(ctx, { kind: 'review', title, rows }).then(value => value === 'confirm')
const codeOf = (row: Component) => row.code.trim().toUpperCase()
const basic: Preset = { name: 'Basic', code: 'BASIC', category: 'Earning', componentRole: 'Regular Earning', statutoryType: 'None', matches: row => row.category === 'Earning' && (/^BASIC(?:_SALARY)?$/.test(codeOf(row)) || /^basic(?: salary)?$/i.test(row.name.trim())) }
const hra: Preset = { name: 'HRA', code: 'HRA', category: 'Earning', componentRole: 'Regular Earning', statutoryType: 'None', matches: row => row.category === 'Earning' && (codeOf(row) === 'HRA' || /^(?:HRA|house rent allowance(?:\s*\(HRA\))?)$/i.test(row.name.trim())) }
const epfEmployee: Preset = { name: 'Employee EPF', code: 'EPF_EE', category: 'Deduction', componentRole: 'Statutory Deduction', statutoryType: 'PF Employee', matches: row => row.category === 'Deduction' && (row.statutoryType === 'PF Employee' || /^(?:EPF|PF|EPFO|EPF_EE|PF_EE|EPF_EMPLOYEE|PF_EMPLOYEE|EMPLOYEE_EPF)$/.test(codeOf(row))) }
const epfEmployer: Preset = { name: 'Employer PF', code: 'EPF_ER', category: 'Benefit', componentRole: 'Employer Contribution', statutoryType: 'PF Employer', matches: row => row.category === 'Benefit' && (row.statutoryType === 'PF Employer' || /^(?:EPF_ER|PF_ER|EPF_EMPLOYER|PF_EMPLOYER|EMPLOYER_PF)$/.test(codeOf(row))) }
const epfFamily = (row: Component) => epfEmployee.matches(row) || epfEmployer.matches(row) || row.statutoryType === 'EPS' || /^(?:EPF_ADMIN|PF_ADMIN|EPF_EDLI|EDLI|EPS)$/.test(codeOf(row))

/** Only draft reference reads are cached. Real saves still use native revisions/expected records. */
const checkpoint = <T,>(ctx: Ctx, label: string, run: () => Promise<T>) => ctx.operation ? ctx.operation(label, run, { readOnly: true, cacheRead: true }) : run()
const safeCode = (name: string) => name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^[^A-Z]+/, '') || 'ALLOWANCE'
function unusedCode(code: string, components: Component[]) {
  let result = code, suffix = 2
  while (components.some(row => codeOf(row) === result)) result = `${code}_${suffix++}`
  return result
}

async function createMaster(ctx: Ctx, source: Source, preset?: Preset): Promise<Component | null> {
  let draft: Component = { ...component0, ...(preset ? { name: preset.name, code: unusedCode(preset.code, source.salaryComponents), category: preset.category, componentRole: preset.componentRole, statutoryType: preset.statutoryType, taxable: preset.category === 'Earning', proRata: preset.category === 'Earning' } : {}) }
  ctx.say(preset ? `No saved ${preset.name} master was selected. Create its shared master here, then set this client's calculation in the template.` : 'Create the additional component here. Its employee amount or client formula will be configured next.')
  for (;;) {
    draft.name = await ask<string>(ctx, { kind: 'text', title: 'What is this new component called?', initialValue: draft.name, maxLength: 160 })
    draft.code = (await ask<string>(ctx, { kind: 'text', title: 'What code should identify this new component?', initialValue: draft.code || unusedCode(safeCode(draft.name), source.salaryComponents), maxLength: 80 })).toUpperCase()
    if (!preset) {
      draft.category = await choice(ctx, 'Is the new component an earning, deduction, reimbursement, benefit or correction?', ['Earning', 'Deduction', 'Reimbursement', 'Benefit', 'Correction'].map(value => ({ value, label: value })), draft.category)
      const roles = draft.category === 'Benefit' ? ['Employer Benefit', 'Employer Contribution'] : draft.category === 'Deduction' ? ['Regular Deduction', 'Statutory Deduction', 'Recovery'] : draft.category === 'Correction' ? ['Arrear / Correction'] : draft.category === 'Reimbursement' ? ['Reimbursement'] : ['Regular Earning', 'Variable Pay']
      draft.componentRole = await choice(ctx, 'How should this new component be treated in payroll?', roles.map(value => ({ value, label: value })), roles.includes(draft.componentRole) ? draft.componentRole : roles[0])
      draft.statutoryType = ['Statutory Deduction', 'Employer Contribution'].includes(draft.componentRole) ? await choice(ctx, 'Which configured statutory type does this new component use?', (draft.category === 'Benefit' ? employerStatutoryTypes : employeeStatutoryTypes).map(value => ({ value, label: value }))) : 'None'
      draft.taxable = draft.category === 'Earning'; draft.proRata = draft.category === 'Earning'
    }
    const errors = validateSalaryComponent(draft, source.salaryComponents)
    if (errors.length) { ctx.say(errors.join(' '), 'error'); continue }
    if (!await review(ctx, 'Review the new component master before creating it', [{ label: 'Name / code', value: `${draft.name} · ${draft.code}` }, { label: 'Payroll treatment', value: `${draft.category} · ${draft.componentRole}${draft.statutoryType !== 'None' ? ` · ${draft.statutoryType}` : ''}` }, { label: 'Shared master default', value: '0. Client formulas and employee-specific amounts are configured next, without rewriting another client’s master settings.' }])) continue
    const saved = await inlineRequest(ctx, `Create reviewed component master ${draft.code}`, () => saveSalaryComponent(draft, undefined, opts))
    if (!saved) return null
    source.salaryComponents.push(saved)
    return saved
  }
}

async function masterFor(ctx: Ctx, source: Source, preset: Preset): Promise<Component | null> {
  const matches = source.salaryComponents.filter(row => row.active && preset.matches(row))
  if (matches.length === 1) { ctx.say(`Reusing ${matches[0].name} · ${matches[0].code}. Its shared master settings remain unchanged.`); return matches[0] }
  if (matches.length > 1) {
    const id = await choice(ctx, `Which saved ${preset.name} component should this client use?`, [...matches.map(row => ({ value: row.id, label: `${row.name} · ${row.code}` })), { value: 0, label: 'Create a separate component master' }])
    if (id) return matches.find(row => row.id === id)!
  }
  return createMaster(ctx, source, preset)
}

/** Business questions select real component masters and put client rules in the existing template. */
export async function runPayrollComponentJourney(ctx: Ctx): Promise<InlineWorkflowResult> {
  const unfinished = (message: string) => { ctx.retainDraft?.(); return pending(message) }
  const initial = await checkpoint(ctx, 'Read component journey starting records', async () => {
    const result = await getJsonResult<Setup | null>('/api/setup', null, opts)
    return { ...result, data: result.ok && result.data ? { salaryComponents: result.data.salaryComponents, salaryStructures: scopeSalaryTemplates(result.data.salaryStructures, ctx.clientId) } : null }
  })
  alive(ctx)
  if (!initial.ok || !initial.data) return pending(initial.error || 'Saved component masters could not be checked. No missing masters have been assumed.')
  const source: Source = { salaryComponents: initial.data.salaryComponents.map(row => ({ ...row })), salaryStructures: initial.data.salaryStructures.map(row => ({ ...row, lines: row.lines.map(line => ({ ...line })) })) }
  const templates = source.salaryStructures.filter(row => row.active), preferred = preferredSalaryTemplate(templates, ctx.clientId, ctx.payroll.templateId)
  const selectedId = preferred?.id ?? (templates.length ? await choice(ctx, 'Which client template should these component rules be added to?', [...templates.map(row => ({ value: row.id, label: row.name })), { value: 0, label: 'Create a client salary template' }]) : 0)
  const original = templates.find(row => row.id === selectedId)
  let draft: Structure = original ? { ...templateForClient(original, ctx.clientId)!, lines: original.lines.map(line => ({ ...line })) } : { ...structure0, clientId: String(ctx.clientId), lines: [] }
  if (draft.lines.some(line => !source.salaryComponents.some(row => String(row.id) === line.componentId))) return pending('This template contains a missing component master. Review that saved component before changing the client rules; no line was removed automatically.')
  let expected: Structure | undefined = draft.id ? original : undefined
  if (!draft.id) draft.name = await ask<string>(ctx, { kind: 'text', title: 'What should the client template for these components be called?', initialValue: original ? `${original.name} · client copy` : 'Main salary template', maxLength: 160 })
  else ctx.say(`We will configure ${draft.name} for this client. Existing components stay in the template until you explicitly exclude them.`)
  const modes = new Map<string, Mode>(), inputs = new Set<string>()
  let edited = false, locationPending = false, editRequested = false
  const componentById = (id: string) => source.salaryComponents.find(row => String(row.id) === id)!
  const catalogue = async () => {
    const values = await inlineRequest(ctx, 'Read component journey formula tokens', () => postJson('/api/payroll-calculation/catalogue', { clientId: ctx.clientId, ...(draft.id ? { templateId: String(draft.id) } : {}), includedComponentIds: draft.lines.map(row => row.componentId), components: source.salaryComponents.filter(row => row.active).map(row => ({ id: String(row.id), code: row.code, name: row.name, active: row.active })) }, [] as PayrollValue[], opts), true)
    // A later master creation must not change an earlier draft question on resume.
    const known = new Set(source.salaryComponents.map(row => String(row.id)))
    return values?.filter(row => !row.componentId || known.has(String(row.componentId))) || null
  }
  const validate = async () => {
    if (!draft.lines.length) { ctx.say('Select at least one component before saving a client template.', 'info'); return false }
    const readiness = salaryTemplateReadiness(draft, source.salaryComponents)
    if (readiness.status !== 'Configured') { ctx.say(readiness.reason, 'error'); return false }
    const values = await catalogue(); if (!values?.length) return false
    const ids = draft.lines.map(row => row.componentId)
    const errors = draft.lines.flatMap(line => calculationKind(line.calculationType || componentById(line.componentId).calculationType) === 'Formula' ? validateSalaryTemplateFormula(line.formula || line.value || displayFormula(componentById(line.componentId)) || '0', new Set(values.filter(row => (!row.componentId || ids.includes(row.componentId)) && row.componentId !== line.componentId).map(row => row.token))).map(error => `${componentById(line.componentId).name}: ${error}`) : [])
    if (errors.length) { ctx.say(errors.join(' '), 'error'); return false }
    return true
  }
  const save = async (beforeLocation?: Component) => {
    editRequested = false
    if (!await validate()) return false
    const genericIds = [...modes].filter(([, mode]) => mode !== 'location' && mode !== 'existing').map(([id]) => id)
    const rules = genericIds.length ? await checkpoint(ctx, 'Read location overrides before component review', () => getLocationSalaryRules(ctx.clientId, opts)) : null
    alive(ctx)
    if (rules && !rules.ok) { ctx.say(rules.error || 'Existing location rules could not be checked. The component setup has not been declared complete.', 'error'); return false }
    const overridden = rules?.data.rules.filter(row => row.active && genericIds.includes(row.componentId)) || []
    const bindings = rules?.data.bindings.filter(row => row.templateId === String(draft.id) && genericIds.includes(row.componentId)) || []
    if (!await review(ctx, beforeLocation ? `Review the template before opening ${beforeLocation.name} location rules` : 'Review the chosen salary components and calculation rules', [
      { label: 'Client template', value: draft.name },
      { label: 'Components', value: draft.lines.map(line => ({ Component: `${componentById(line.componentId).name} · ${componentById(line.componentId).code}`, Calculation: modes.get(line.componentId) === 'employee' ? '0 · individual employee amount from bulk upload' : modes.get(line.componentId) === 'location' ? `Location-wise · Main fallback ${line.formula || line.value || '0'}` : line.formula || line.value || 'Use existing component setting' })) },
      ...(original ? [{ label: 'Excluded from this client template', value: original.lines.filter(line => !draft.lines.some(current => current.componentId === line.componentId)).map(line => componentById(line.componentId).name) }] : []),
      ...(inputs.size ? [{ label: 'Employee bulk mapping inputs', value: [...inputs].filter(id => draft.lines.some(row => row.componentId === id)).map(id => `${componentById(id).name} · Monthly amount [SALARY_INPUT:${id}] · explicit 0 stays zero`) }] : []),
      ...(overridden.length || bindings.length ? [{ label: 'Replace earlier location rules', value: `The listed generic/fixed/employee rules replace ${overridden.length} active location override(s) for ${[...new Set(overridden.map(row => componentById(row.componentId).name))].join(', ') || 'the selected components'} in this client. Other client templates using these component location overrides will also use their Main fallback. Other components’ rules stay saved.` }] : []),
      ...(original && !expected ? [{ label: 'Separate client copy', value: 'The shared template is preserved. This creates a template owned by this client.' }] : []),
    ])) { editRequested = true; return false }
    if (edited || !draft.id) {
      const saved = await inlineRequest(ctx, 'Save reviewed component journey template', () => expected ? updateClientSalaryTemplate(ctx.clientId, draft, expected, opts) : createClientSalaryTemplate(ctx.clientId, draft, opts))
      if (!saved) return false
      draft = { ...saved, lines: saved.lines.map(line => ({ ...line })) }; expected = { ...saved, lines: saved.lines.map(line => ({ ...line })) }; edited = false
    }
    if (rules?.ok && (overridden.length || bindings.length)) {
      const result = await inlineRequest(ctx, 'Replace reviewed location overrides with the chosen generic component rules', () => saveLocationSalaryRules({ ...rules.data, rules: rules.data.rules.filter(row => !genericIds.includes(row.componentId)), bindings: rules.data.bindings.filter(row => !(row.templateId === String(draft.id) && genericIds.includes(row.componentId))) }, opts))
      if (!result) { ctx.say('The template was saved, but replacing its earlier location overrides was not confirmed. Review the saved rules before payroll.', 'error'); return false }
    }
    modes.clear()
    return true
  }
  const configure = async (component: Component): Promise<boolean> => {
    const id = String(component.id), previous = draft.lines.find(line => line.componentId === id)
    const savedLine = expected?.lines.find(line => line.componentId === id) || original?.lines.find(line => line.componentId === id)
    let line: StructureLine = { ...(previous || { componentId: id, value: '0', formula: '', calculationType: 'Fixed Amount' }) }
    const daily = calculationKind(component.calculationType) === 'Daily Rate'
    const mode = await choice<Mode>(ctx, `How should ${component.name} be calculated for this client?`, daily ? [{ value: 'daily', label: 'Daily rate × payable days' }, { value: 'existing', label: 'Keep the existing daily-rate rule' }] : [
      { value: 'formula', label: 'One generic formula for this client' }, { value: 'location', label: 'Different formulas by work location' }, { value: 'fixed', label: 'Same fixed monthly amount for everyone' }, { value: 'employee', label: 'Different fixed amount for each employee · start at 0' },
      ...(savedLine ? [{ value: 'existing' as const, label: 'Keep its existing calculation' }] : []),
    ])
    if (mode === 'existing' && savedLine) {
      const restored = { ...savedLine }
      if (previous) draft.lines = draft.lines.map(row => row.componentId === id ? restored : row)
      else {
        // A previous No answer removed this line. Restore it, including its saved relative order.
        const savedLines = expected?.lines.some(row => row.componentId === id) ? expected.lines : original?.lines || []
        const savedOrder = new Map(savedLines.map((row, index) => [row.componentId, index]))
        const order = savedOrder.get(id) ?? -1
        const next = draft.lines.findIndex(row => (savedOrder.get(row.componentId) ?? -1) > order)
        draft.lines = next < 0 ? [...draft.lines, restored] : [...draft.lines.slice(0, next), restored, ...draft.lines.slice(next)]
      }
      edited ||= !previous || (['value', 'calculationType', 'formula', 'baseComponent', 'proRataOverride', 'roundingMode'] as const)
        .some(key => previous[key] !== savedLine[key])
      modes.delete(id); inputs.delete(id)
      return true
    }
    if (mode === 'existing') { line = { componentId: id, value: '', formula: '', calculationType: component.calculationType }; modes.set(id, mode) }
    if (mode === 'formula' || mode === 'location') {
      const base = source.salaryComponents.find(row => row.active && basic.matches(row))
      if (base && String(base.id) !== id && !draft.lines.some(row => row.componentId === String(base.id)) && await yes(ctx, `Make ${base.name} available as a formula input for ${component.name}?`, true)) {
        const savedBase = original?.lines.find(row => row.componentId === String(base.id))
        draft.lines.unshift(savedBase ? { ...savedBase } : { componentId: String(base.id), calculationType: 'Fixed Amount', value: '0', formula: '' })
        if (!savedBase) { inputs.add(String(base.id)); modes.set(String(base.id), 'employee') }
      }
      if (!draft.lines.some(row => row.componentId === id)) draft.lines.push(line)
      const values = await catalogue(); if (!values?.length) return false
      const savedExpression = previous?.formula || previous?.value || displayFormula(component) || '0'
      line.formula = await ask<string>(ctx, { kind: 'formula', title: mode === 'location' ? `What is the Main fallback formula for ${component.name}?` : `What is the generic ${component.name} formula?`, initialValue: savedExpression, maxLength: 4000,
        formulaContext: { values, includedComponentIds: draft.lines.map(row => row.componentId), excludeComponentId: id, nonNegative: nonNegativeSalaryAmount(component) },
        guidance: { hint: mode === 'location' ? 'This is used where no location override is saved. The existing location grid opens next, with this component selected.' : 'Use the approved client formula. Type a component code or function for token suggestions.', suggestions: [{ label: 'Keep the saved expression', value: savedExpression }, { label: 'Start with 0', value: '0' }, ...(hra.matches(component) && draft.lines.some(row => basic.matches(componentById(row.componentId))) ? [10, 20, 30].map(percent => ({ label: `Example · ${percent}% of Basic`, value: `${source.salaryComponents.find(row => row.active && basic.matches(row))!.code} * ${percent}%` })) : [])] } })
      line.calculationType = 'Formula'; line.value = ''
    } else if (mode === 'employee') {
      line.calculationType = 'Fixed Amount'; line.value = '0'; line.formula = ''; line.baseComponent = ''; inputs.add(id)
      ctx.say(`${component.name} starts at 0. Its ${component.name} · Monthly amount column will be available in this template's employee bulk upload/update mapping. An actual employee value of 0 stays zero.`)
    } else if (mode === 'fixed' || mode === 'daily') {
      line.value = String(await ask<number>(ctx, { kind: 'number', title: mode === 'daily' ? `What is the ${component.name} daily rate?` : `What fixed monthly ${component.name} amount applies to everyone?`, initialValue: Number(previous?.value) || 0, min: 0, max: 1_000_000_000, precision: 4 }))
      line.formula = ''; line.calculationType = mode === 'daily' ? 'Daily Rate' : 'Fixed Amount'
    }
    if (mode !== 'daily' && mode !== 'existing') line.proRataOverride = await yes(ctx, `Should the ${component.name} result reduce for partial payable days?`, previous?.proRataOverride ? previous.proRataOverride === 'true' : component.proRata) ? 'true' : 'false'
    if (line.proRataOverride === 'true' && /\b(?:PAYABLE_DAYS|PRESENT_DAYS|LOP_DAYS|[A-Z0-9_]+_EARNED)\b/i.test(line.formula || '')) ctx.say(`${component.name} already uses attendance/earned values. Review the attendance adjustment to avoid reducing it twice.`, 'info')
    const position = draft.lines.findIndex(row => row.componentId === id)
    draft.lines = position < 0 ? [...draft.lines, line] : draft.lines.map((row, index) => index === position ? line : row)
    modes.set(id, mode); edited = true
    if (mode === 'location') {
      if (!await save(component)) return editRequested ? configure(component) : false
      const open = () => ctx.tool({ kind: 'location-rules', clientId: ctx.clientId, period: ctx.payroll.period, templateId: draft.id, componentIds: [id] })
      const receipt = await checkpoint(ctx, `Review ${component.code} in the existing location rules grid`, open)
      alive(ctx); ctx.say(receipt.message, receipt.checked ? 'success' : 'info'); locationPending ||= !receipt.checked
    }
    return true
  }
  const remove = (matches: (component: Component) => boolean) => {
    const ids = draft.lines.filter(line => matches(componentById(line.componentId))).map(line => line.componentId)
    if (!ids.length) return
    ctx.say(`${ids.map(id => componentById(id).name).join(', ')} will be excluded from this client template at the final review. The shared masters and historical payroll data remain saved.`)
    draft.lines = draft.lines.filter(line => !ids.includes(line.componentId)); ids.forEach(id => { modes.delete(id); inputs.delete(id) }); edited = true
  }
  for (;;) {
    for (const preset of [basic]) {
      if (await yes(ctx, 'Does this client need Basic salary?', draft.lines.some(line => preset.matches(componentById(line.componentId))))) { const master = await masterFor(ctx, source, preset); if (!master || !await configure(master)) return unfinished('Basic salary setup is unfinished. Saved changes and reviewed answers are retained.') }
      else remove(preset.matches)
    }
    if (await yes(ctx, 'Does this client need EPF?', draft.lines.some(line => epfEmployee.matches(componentById(line.componentId)) || epfEmployer.matches(componentById(line.componentId))))) {
      const side = await choice(ctx, 'Which EPF components are needed?', [{ value: 'employee', label: 'Employee EPF deduction' }, { value: 'employer', label: 'Employer PF contribution' }, { value: 'both', label: 'Both employee and employer PF' }], 'both')
      if (side !== 'both') remove(side === 'employee' ? row => row.category === 'Benefit' && epfFamily(row) : epfEmployee.matches)
      for (const preset of side === 'both' ? [epfEmployee, epfEmployer] : [side === 'employee' ? epfEmployee : epfEmployer]) { const master = await masterFor(ctx, source, preset); if (!master || !await configure(master)) return unfinished('EPF setup is unfinished. Review saved records before continuing.') }
    } else remove(epfFamily)
    if (await yes(ctx, 'Does this client need HRA?', draft.lines.some(line => hra.matches(componentById(line.componentId))))) { const master = await masterFor(ctx, source, hra); if (!master || !await configure(master)) return unfinished('HRA setup is unfinished. Review saved records before continuing.') }
    else remove(hra.matches)
    while (await yes(ctx, 'Are any other salary components needed?', false)) {
      const available = source.salaryComponents.filter(row => row.active && row.componentRole !== 'Information')
      const id = await choice(ctx, 'Use another saved component, or create one that is missing?', [...available.map(row => ({ value: row.id, label: `${row.name} · ${row.code} · ${row.category}` })), { value: 0, label: 'Create a new component that is not saved yet' }])
      const master = id ? available.find(row => row.id === id)! : await createMaster(ctx, source)
      if (!master || !await configure(master)) return unfinished('Additional component setup is unfinished. Your saved changes are retained.')
    }
    if (edited || !draft.id) { if (!await save()) { if (editRequested || await yes(ctx, 'Would you like to review the component choices again?', true)) continue; return unfinished('Component setup remains a draft. Any earlier confirmed saves remain available.') } }
    else ctx.say('The reviewed component template is already saved.')
    const mapped = employeeSalaryInputFields(draft, source.salaryComponents).filter(field => inputs.has(field.code.slice('SALARY_INPUT:'.length)))
    if (mapped.length) ctx.say(`Employee bulk mapping is ready for ${mapped.map(field => field.header).join(', ')}. Uploading the workbook still uses the existing mapping and identity review.`)
    if (await yes(ctx, 'Open employee bulk upload/update now to fill individual salary amounts?', false)) {
      const action = await choice<'insert' | 'update'>(ctx, 'Add new employees or update existing employee salary amounts?', [{ value: 'insert', label: 'Bulk upload new employees' }, { value: 'update', label: 'Bulk update existing employees' }])
      const receipt = await ctx.tool({ kind: 'employees', clientId: ctx.clientId, period: ctx.payroll.period, templateId: draft.id, action })
      alive(ctx); ctx.say(receipt.message, receipt.checked ? 'success' : 'info')
    }
    return { message: `${draft.name} component choices saved using the shared masters.${inputs.size ? ' Individual salary inputs start at the reviewed 0 and can be filled through employee bulk mapping.' : ''}${locationPending ? ' A new location-rule save was not confirmed for at least one review; check the saved location rules before payroll.' : ''}`, pending: locationPending }
  }
}
