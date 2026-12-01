import { getJsonResult, postJson } from '../../../services/apiClient'
import { createClientSalaryTemplate, updateClientSalaryTemplate, saveSalaryComponent, saveWorkLocation, saveDropdown } from '../../../services/settingsService'
import { saveAttendanceGroupBatch, saveAttendanceGroup, saveLeaveType, type AttendancePolicyReassignment } from '../../../services/leaveAttendanceService'
import type { AttendanceGroup, AttendanceShift, Component, Drop, Employee, LeaveType, Setup, Structure, StructureLine, WorkLocation } from '../../../types/payroll'
import type { PayrollValue } from '../../../services/payrollCalculationService'
import { component0, structure0, drop0, location0, workWeekOptionsFromDrops, workWeekPatternConfigs } from '../../../data/payrollDefaults'
import { calculationChoices, calculationKind, displayFormula, validateSalaryComponent } from '../../../utils/salaryComponentConfig'
import { scopeSalaryTemplates, salaryTemplateClientIds } from '../../../utils/salaryTemplateContext'
import { nonNegativeSalaryAmount } from '../../../utils/salaryTemplateFormulaValidation'
import { salaryTemplateReadiness } from '../../../utils/salaryTemplateReadiness'
import { payrollTask, type PayrollAgenticTaskId, type PayrollJourneyContext, type PayrollToolRequest, type PayrollToolReceipt } from '../../../utils/payrollAgentic'
import { inlineOperation, inlineRequest, InlineWorkflowCancelled, type InlineQuestion, type InlineWorkflowContext, type InlineWorkflowResult } from '../inlineWorkflow'
import { runPayrollComponentJourney } from './payrollComponentJourney'
import { attendancePolicyFilters, matchesAttendancePolicyValue } from '../../../utils/attendancePolicyScope'

export type PayrollWorkflowContext = InlineWorkflowContext & { payroll: PayrollJourneyContext; tool: (request: PayrollToolRequest) => Promise<PayrollToolReceipt> }
type Ctx = PayrollWorkflowContext
const pending = (message: string): InlineWorkflowResult => ({ message, pending: true })
const options = { toast: false, loader: false }
const active = (ctx: Ctx) => { if (!ctx.alive()) throw new InlineWorkflowCancelled() }
const ask = async <T,>(ctx: Ctx, question: InlineQuestion) => { active(ctx); const value = await ctx.ask<T>(question); active(ctx); return value }
const text = (ctx: Ctx, title: string, initialValue = '', required = true, maxLength = 180) => ask<string>(ctx, { kind: 'text', title, initialValue, required, maxLength })
const num = (ctx: Ctx, title: string, initialValue = 0, min = 0, max = 1_000_000_000, precision = 4) => ask<number>(ctx, { kind: 'number', title, initialValue, min, max, precision })
const choose = <T extends string | number>(ctx: Ctx, title: string, choices: Array<{ value: T; label: string }>, initialValue?: T) => ask<T>(ctx, { kind: 'choice', title, choices, initialValue })
const yes = (ctx: Ctx, title: string, value: boolean) => choose(ctx, title, [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }], value ? 'yes' : 'no').then(value => value === 'yes')
const review = (ctx: Ctx, title: string, rows: Array<{ label: string; value: unknown }>) => ask<string>(ctx, { kind: 'review', title, rows }).then(value => value === 'confirm')
const read = <T,>(ctx: Ctx, path: string, label: string) => inlineRequest(ctx, label, () => getJsonResult<T | null>(path, null, options), true)
const setup = (ctx: Ctx) => read<Setup>(ctx, '/api/setup', 'Checking saved salary components and templates')
const employees = (ctx: Ctx) => read<Employee[]>(ctx, '/api/employees', 'Checking current employees').then(rows => rows?.filter(row => row.clientId === ctx.clientId && row.isActive))
async function pick<T extends { id: number }>(ctx: Ctx, title: string, rows: T[], label: (row: T) => string, preferred?: number) {
  if (!rows.length) return null
  const selected = await choose(ctx, title, rows.map(row => ({ value: row.id, label: label(row) })), preferred)
  return rows.find(row => row.id === selected) || null
}
async function catalogue(ctx: Ctx, components: Component[], ids = components.filter(row => row.active).map(row => String(row.id)), templateId?: string) {
  return inlineRequest(ctx, 'Loading the existing formula engine and token suggestions', () => postJson('/api/payroll-calculation/catalogue', {
    clientId: ctx.clientId, ...(templateId ? { templateId } : {}), includedComponentIds: ids,
    components: components.filter(row => row.code.trim()).map(row => ({ id: String(row.id), code: row.code, name: row.name, active: row.active })),
  }, [] as PayrollValue[], options), true)
}
function formulaGuidance(component: Component, values: PayrollValue[], master = '') {
  const suggestions = [{ label: 'Zero · employee-specific input', value: '0' }]
  if (master && master !== '0') suggestions.push({ label: 'Use the saved component expression', value: master })
  if (/\bHRA\b|house.*rent/i.test(component.code + ' ' + component.name) && values.some(row => row.token === 'BASIC'))
    for (const percent of [10, 20, 30]) suggestions.push({ label: `Example · ${percent}% of Basic`, value: `BASIC * ${percent}%` })
  return { hint: 'Use your approved client formula. Suggestions fill the editor for review; they do not set a payroll rule automatically.', examples: suggestions.map(row => row.value), suggestions }
}

async function workWeekFlow(ctx: Ctx): Promise<InlineWorkflowResult> {
  const pattern = await choose(ctx, 'Which existing working-week pattern should the master use?', [...workWeekPatternConfigs.map((row, index) => ({ value: String(index), label: row.value })), { value: 'custom', label: 'Choose working days and weekly offs myself' }])
  const preset = workWeekPatternConfigs[Number(pattern)]
  const name = await text(ctx, 'What should this working-week master be called?', preset?.value || '')
  const days = preset?.config.workingDays || await ask<number[]>(ctx, { kind: 'multi', title: 'Which weekdays are working days?', choices: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((label, value) => ({ value, label })), min: 1 })
  const offSaturdays = preset?.config.offSaturdays || (days.includes(6) ? await ask<number[]>(ctx, { kind: 'multi', title: 'Which Saturdays are weekly offs? Skip if none.', required: false, choices: [1, 2, 3, 4, 5].map(value => ({ value, label: `Saturday ${value}` })) }) : [])
  if (!await review(ctx, 'Review the working-week master before saving', [{ label: 'Name', value: name }, { label: 'Working days', value: days.map(day => ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][day]) }, { label: 'Off Saturdays', value: offSaturdays }])) return pending('Working-week master was not saved.')
  const result = await inlineRequest(ctx, 'Saving the reviewed work-week master', () => saveDropdown({ ...drop0, type: 'Work Week', value: name, configJson: JSON.stringify({ workingDays: days, offSaturdays }) }, options))
  return result ? { message: `Working-week master “${name}” saved. It is now available to attendance policies.` } : pending('Working-week save was not confirmed.')
}

async function workLocationFlow(ctx: Ctx): Promise<InlineWorkflowResult> {
  const locations = await read<WorkLocation[]>(ctx, '/api/work-locations', 'Checking work location masters'), drops = await read<Drop[]>(ctx, '/api/dropdowns', 'Checking configured state and city masters')
  if (!locations || !drops) return pending('Location masters could not be checked.')
  const scoped = locations.filter(row => row.clientId === ctx.clientId)
  const id = await choose(ctx, 'Create a work location, or edit a saved one?', [{ value: 0, label: 'Create a work location' }, ...scoped.map(row => ({ value: row.id, label: row.name }))])
  const original = scoped.find(row => row.id === id)
  let draft = { ...(original || location0), clientId: ctx.clientId }
  if (original?.salaryCityCategoryError) return pending('The saved salary city category could not be read. Retry the Work Location master before changing this record; its existing classification has not been overwritten.')
  for (;;) {
    draft.name = await text(ctx, 'What is the work location name?', draft.name)
    const previousState = draft.state
    draft.state = await choose(ctx, 'Which configured state is this location in?', [{ value: '', label: 'None / not set' }, ...[...new Set(drops.filter(row => row.isActive && row.type === 'State').map(row => row.value)), ...(draft.state ? [draft.state] : [])].filter((value, index, rows) => rows.indexOf(value) === index).map(value => ({ value, label: value }))], draft.state)
    if (draft.state !== previousState) draft.city = ''
    draft.city = await choose(ctx, 'Which configured city is this location in?', [{ value: '', label: 'None / not set' }, ...[...new Set(drops.filter(row => row.isActive && row.type === `City:${draft.state}`).map(row => row.value)), ...(draft.city ? [draft.city] : [])].filter((value, index, rows) => rows.indexOf(value) === index).map(value => ({ value, label: value }))], draft.city)
    draft.salaryCityCategory = await choose(ctx, 'What is the saved salary city category for this work location?', [{ value: '', label: 'Not set' }, { value: 'Metro', label: 'Metro' }, { value: 'NonMetro', label: 'Non-Metro' }], draft.salaryCityCategory || '')
    const details = await ask<string[]>(ctx, { kind: 'multi', title: 'Any additional location details to review? Skip to keep saved details.', required: false, choices: [{ value: 'address', label: 'Address and postal code' }, { value: 'gstin', label: 'GST registration' }, { value: 'flags', label: 'Primary / active status' }] })
    if (details.includes('address')) { draft.address = await text(ctx, 'What is the location address?', draft.address, false, 2000); draft.postalCode = await text(ctx, 'What is the postal code?', draft.postalCode, false, 12) }
    if (details.includes('gstin')) draft.gstin = await text(ctx, 'What is the GST registration number?', draft.gstin, false, 30)
    if (details.includes('flags')) { draft.isPrimary = await yes(ctx, 'Is this the primary work location?', draft.isPrimary); draft.isActive = await yes(ctx, 'Is this work location active?', draft.isActive) }
    if (!await review(ctx, 'Review the work location before saving', [{ label: 'Location', value: draft.name }, { label: 'State / city', value: `${draft.state} / ${draft.city}` }, { label: 'Salary city category', value: draft.salaryCityCategory || 'Not set' }, { label: 'Address', value: draft.address }, { label: 'Postal code', value: draft.postalCode }, { label: 'Active', value: draft.isActive }])) continue
    const saved = await inlineRequest(ctx, 'Saving the reviewed work location', () => saveWorkLocation(draft))
    return saved ? { message: `Work location “${draft.name}” saved with its state, city and salary category.` } : pending('Location save was not confirmed.')
  }
}

async function componentFlow(ctx: Ctx): Promise<InlineWorkflowResult> {
  const source = await setup(ctx); if (!source) return pending('Salary component masters could not be checked.')
  const id = await choose(ctx, 'Create a salary component, or edit an existing master?', [{ value: 0, label: 'Create a new component' }, ...source.salaryComponents.map(row => ({ value: row.id, label: `${row.name} · ${row.code} · ${row.category}` }))])
  const original = source.salaryComponents.find(row => row.id === id)
  let draft = { ...(original || component0) }
  for (;;) {
    draft.name = await text(ctx, 'What is this salary component called?', draft.name, true, 160)
    draft.code = (await text(ctx, 'What is its component code?', draft.code || draft.name.toUpperCase().replace(/[^A-Z0-9]+/g, '_'), true, 80)).toUpperCase()
    const previousCategory = draft.category
    draft.category = await choose(ctx, 'Is it an earning, deduction, reimbursement, benefit or correction?', ['Earning', 'Deduction', 'Reimbursement', 'Benefit', 'Correction'].map(value => ({ value, label: value })), draft.category)
    if (draft.category !== previousCategory) { draft.taxable = draft.category === 'Earning'; draft.proRata = draft.category === 'Earning' }
    const roles = draft.category === 'Benefit' ? ['Employer Benefit', 'Employer Contribution'] : draft.category === 'Deduction' ? ['Regular Deduction', 'Statutory Deduction', 'Recovery'] : draft.category === 'Reimbursement' ? ['Reimbursement'] : draft.category === 'Correction' ? ['Arrear / Correction'] : ['Regular Earning', 'Variable Pay']
    draft.componentRole = await choose(ctx, 'How should payroll treat this component?', roles.map(value => ({ value, label: value })), roles.includes(draft.componentRole) ? draft.componentRole : roles[0])
    draft.calculationType = await choose(ctx, 'How is this component calculated?', calculationChoices.map(row => ({ value: row.value, label: row.label })), calculationKind(draft.calculationType))
    const kind = calculationKind(draft.calculationType)
    if (kind === 'Formula') {
      const values = await catalogue(ctx, source.salaryComponents); if (!values) return pending('Formula catalogue could not be checked.')
      draft.formula = await ask<string>(ctx, { kind: 'formula', title: `What is the ${draft.name} formula?`, initialValue: displayFormula(draft) || '0', formulaContext: { values, includedComponentIds: source.salaryComponents.map(row => String(row.id)), excludeComponentId: String(draft.id), nonNegative: nonNegativeSalaryAmount(draft) }, guidance: formulaGuidance(draft, values, displayFormula(original || component0)), maxLength: 4000 })
      draft.value = ''
    } else if (['Fixed Amount', 'Daily Rate'].includes(kind)) { draft.value = String(await num(ctx, kind === 'Daily Rate' ? 'What is the daily rate?' : 'What is the default monthly amount? Use 0 for individual employee inputs.', Number(draft.value) || 0, kind === 'Daily Rate' ? 0.0001 : 0)); draft.formula = ''; if (kind === 'Daily Rate') draft.proRata = false }
    else if (kind === 'Slab Based') draft.formula = await text(ctx, 'What are the slab ranges and amounts?', draft.formula, true, 4000)
    else if (kind === 'Residual / Balancing') draft.baseComponent = await choose(ctx, 'Which total should this component balance?', ['GROSS', 'CTC', ...source.salaryComponents.filter(row => row.active && row.id !== draft.id).map(row => row.code)].map(value => ({ value, label: value })), draft.baseComponent || 'GROSS')
    if (draft.componentRole === 'Statutory Deduction' || draft.componentRole === 'Employer Contribution') {
      const types = draft.category === 'Benefit' ? ['PF Employer', 'EPS', 'ESI Employer', 'LWF Employer', 'NPS Employer', 'Workmen Compensation'] : ['TDS', 'Professional Tax', 'PF Employee', 'VPF', 'ESI Employee', 'LWF Employee', 'NPS Employee']
      draft.statutoryType = await choose(ctx, 'Which configured statutory calculation does this use?', types.map(value => ({ value, label: value })), types.includes(draft.statutoryType) ? draft.statutoryType : undefined)
    } else draft.statutoryType = 'None'
    if (kind !== 'Daily Rate') draft.proRata = await yes(ctx, 'Should a full-month result reduce when payable days are lower?', draft.proRata)
    if (draft.category !== 'Benefit') draft.taxable = await yes(ctx, 'Is this included in the taxable salary basis?', draft.taxable)
    const advanced = await ask<string[]>(ctx, { kind: 'multi', title: 'Any additional component settings to review? Skip to keep current settings.', required: false, choices: [
      { value: 'payType', label: 'Fixed / variable pay' }, { value: 'priority', label: 'Calculation priority' }, { value: 'active', label: 'Active status' },
    ] })
    for (const field of advanced) {
      if (field === 'payType') draft.payType = await choose(ctx, 'Fixed or variable pay?', ['Fixed Pay', 'Variable Pay'].map(value => ({ value, label: value })), draft.payType)
      if (field === 'priority') draft.priority = String(await num(ctx, 'What is the calculation priority?', Number(draft.priority) || 100, 0, 100000, 0))
      if (field === 'active') draft.active = await yes(ctx, 'Should this component be active?', draft.active)
    }
    const errors = validateSalaryComponent(draft, source.salaryComponents, original)
    if (errors.length) { ctx.say(errors.join(' '), 'error'); continue }
    if (!await review(ctx, 'Review this salary component master before saving', [
      { label: 'Component', value: `${draft.name} · ${draft.code}` }, { label: 'Category / treatment', value: `${draft.category} · ${draft.componentRole}` }, { label: 'Calculation', value: `${draft.calculationType} · ${draft.formula || draft.value || draft.baseComponent}` },
      { label: 'Attendance adjustment', value: draft.proRata }, { label: 'Additional settings', value: { ctc: draft.ctc, taxable: draft.taxable, payType: draft.payType, epf: draft.epf, esi: draft.esi, recurring: draft.recurring, scheduled: draft.scheduled, active: draft.active } },
      ...(draft.proRata && /\b(?:PAYABLE_DAYS|PRESENT_DAYS|LOP_DAYS|[A-Z0-9_]+_EARNED)\b/i.test(draft.formula) ? [{ label: 'Check attendance adjustment', value: 'This formula already uses attendance or an earned amount. Applying payable-day adjustment again can reduce it twice. Choose Edit if another adjustment is not intended.' }] : []),
      ...(original ? [{ label: 'Shared master update', value: 'Templates using the component setting can be affected. Explicit template overrides remain authoritative.' }] : []),
    ])) continue
    const result = await inlineRequest(ctx, 'Saving the reviewed salary component', () => saveSalaryComponent(draft, original, options))
    return result ? { message: `${result.name} (${result.code}) saved. The normal component master and templates use this same record.` } : pending('Component save was not confirmed. Your reviewed answers are retained.')
  }
}

async function templateFlow(ctx: Ctx): Promise<InlineWorkflowResult> {
  const source = await setup(ctx); if (!source) return pending('Salary setup could not be checked.')
  const activeMasters = source.salaryComponents.filter(row => row.active && row.componentRole !== 'Information')
  if (!activeMasters.length) return pending('Create salary component masters first. Select Salary components in this assistant to continue.')
  const templates = scopeSalaryTemplates(source.salaryStructures, ctx.clientId)
  const id = await choose(ctx, 'Create a salary template, or update a saved one?', [{ value: 0, label: 'Create one client salary template' }, ...templates.map(row => ({ value: row.id, label: row.name }))], ctx.payroll.templateId)
  const original = templates.find(row => row.id === id), shared = original && salaryTemplateClientIds(original.clientId).length !== 1
  if (original?.lines.some(line => !source.salaryComponents.some(row => String(row.id) === String(line.componentId)))) return pending('This template refers to a missing component master. Review that master in the existing template editor before replacing its formulas; no component has been silently removed.')
  const masters = source.salaryComponents.filter(row => activeMasters.includes(row) || original?.lines.some(line => String(line.componentId) === String(row.id)))
  let draft: Structure = { ...(original || structure0), id: shared ? 0 : original?.id || 0, clientId: String(ctx.clientId), lines: original?.lines.map(line => ({ ...line })) || [] }
  for (;;) {
    draft.name = await text(ctx, 'What should this salary template be called?', draft.name)
    const ids = await ask<string[]>(ctx, { kind: 'multi', title: 'Which salary components belong in this template?', choices: masters.map(row => ({ value: String(row.id), label: `${row.name} · ${row.code} · ${row.category}` })), initialValue: draft.lines.map(line => line.componentId), min: 1 })
    const values = await catalogue(ctx, masters, ids, draft.id ? String(draft.id) : undefined); if (!values?.length) return pending('The formula engine catalogue is unavailable. The template was not changed.')
    const lines: StructureLine[] = []
    // Keep the saved order; newly chosen components follow the selected order.
    const ordered = [...draft.lines.map(line => line.componentId).filter(id => ids.includes(id)), ...ids.filter(id => !draft.lines.some(line => line.componentId === id))]
    for (const componentId of ordered) {
      const component = masters.find(row => String(row.id) === componentId)!, previous = draft.lines.find(line => line.componentId === componentId)
      const line: StructureLine = { ...(previous || { componentId, value: '', formula: '0', calculationType: 'Formula', baseComponent: '', proRataOverride: '', roundingMode: '' }) }
      if (calculationKind(component.calculationType) === 'Daily Rate') { line.calculationType = 'Daily Rate'; line.value = String(await num(ctx, `What is the ${component.name} daily rate? 0 keeps an employee-specific input.`, Number(previous?.value) || 0)); line.formula = '' }
      else if (calculationKind(component.calculationType) === 'Manual / Variable') { line.calculationType = 'Manual / Variable'; line.value = ''; line.formula = '' }
      else {
        line.formula = await ask<string>(ctx, { kind: 'formula', title: `What is the ${component.name} formula or monthly value?`, initialValue: previous?.formula || previous?.value || '0', formulaContext: { values, includedComponentIds: ids, excludeComponentId: componentId, nonNegative: nonNegativeSalaryAmount(component) }, guidance: formulaGuidance(component, values, displayFormula(component)), maxLength: 4000 })
        line.calculationType = 'Formula'; line.value = ''
      }
      lines.push(line)
    }
    draft.lines = lines
    const custom = await ask<string[]>(ctx, { kind: 'multi', title: 'Which components need attendance overrides? Skip to use their saved settings.', required: false, choices: ordered.map(id => ({ value: id, label: masters.find(row => String(row.id) === id)!.name })) })
    for (const id of custom) {
      const line = draft.lines.find(row => row.componentId === id)!, name = masters.find(row => String(row.id) === id)!.name
      line.proRataOverride = await choose(ctx, `${name}: should payroll adjust this full-month result for payable days?`, [{ value: '', label: 'Use component setting' }, { value: 'true', label: 'Apply payable days / payroll divisor' }, { value: 'false', label: 'Use calculated value without another adjustment' }], line.proRataOverride || '')
    }
    const readiness = salaryTemplateReadiness(draft, masters)
    if (readiness.status === 'Draft') { ctx.say(readiness.reason, 'error'); continue }
    const attendanceWarnings = draft.lines.filter(line => (line.proRataOverride ? line.proRataOverride === 'true' : masters.find(row => String(row.id) === line.componentId)?.proRata) && /\b(?:PAYABLE_DAYS|PRESENT_DAYS|LOP_DAYS|[A-Z0-9_]+_EARNED)\b/i.test(line.formula || '')).map(line => masters.find(row => String(row.id) === line.componentId)!.name)
    if (attendanceWarnings.length) ctx.say(`Review attendance adjustment for ${attendanceWarnings.join(', ')}. Their expressions already use attendance/earned values; another adjustment may reduce them twice. Use Edit to change the override when that is not intended.`, 'info')
    if (!await review(ctx, 'Review the client salary template before saving', [{ label: 'Template', value: draft.name }, { label: 'Components in calculation order', value: draft.lines.map(line => ({ Component: masters.find(row => String(row.id) === line.componentId)!.name, Formula: line.formula || line.value || line.calculationType, 'Attendance override': line.proRataOverride || 'Component setting', Rounding: line.roundingMode || 'Component setting' })) }, ...(shared ? [{ label: 'Client copy', value: 'A separate copy for this client will be created from the shared template.' }] : [])])) continue
    const result = await inlineRequest(ctx, 'Saving the reviewed client salary template', () => original && !shared ? updateClientSalaryTemplate(ctx.clientId, draft, original, options) : createClientSalaryTemplate(ctx.clientId, draft, options))
    if (!result) return pending('Template save was not confirmed. The reviewed formulas remain in this draft.')
    ctx.say(`Salary template “${result.name}” saved.`, 'success')
    const next = await choose(ctx, 'Would you like to configure location formulas or check this template now?', [{ value: 'location-rules', label: 'Configure different formulas by work location' }, { value: 'simulation', label: 'Check in the existing simulator' }, { value: 'done', label: 'Continue the payroll journey' }])
    if (next !== 'done') {
      const receipt = await ctx.tool({ kind: next, clientId: ctx.clientId, period: ctx.payroll.period, templateId: result.id })
      ctx.say(receipt.message, receipt.checked ? 'success' : 'info')
    }
    return { message: `“${result.name}” saved for this client. Employee-specific amounts, including an explicit 0, can be supplied through the existing bulk employee mapping.` }
  }
}

async function attendancePolicyFlow(ctx: Ctx): Promise<InlineWorkflowResult> {
  const [groups, drops, locations, shifts, roster] = await Promise.all([
    getJsonResult<AttendanceGroup[]>(`/api/leave-attendance/groups?clientId=${ctx.clientId}`, [], options), getJsonResult<Drop[]>('/api/dropdowns', [], options), getJsonResult<WorkLocation[]>('/api/work-locations', [], options), getJsonResult<AttendanceShift[]>(`/api/leave-attendance/shifts?clientId=${ctx.clientId}`, [], options), getJsonResult<Employee[]>('/api/employees', [], options),
  ])
  active(ctx)
  if (![groups, drops, locations, shifts, roster].every(result => result.ok)) return pending('Attendance policy references could not all be checked. Failed reads have not been treated as empty data.')
  const scoped = groups.data.filter(row => row.clientId === ctx.clientId), id = await choose(ctx, 'Create an attendance policy, or update one?', [{ value: 0, label: 'Create an attendance policy' }, ...scoped.map(row => ({ value: row.id, label: `${row.name} · ${row.workLocationName || 'All locations'}` }))])
  const original = scoped.find(row => row.id === id)
  const initial: AttendanceGroup = original || { id: 0, clientId: ctx.clientId, clientName: '', name: '', workLocationId: 0, workLocationName: '', department: '', designation: '', workWeek: '', attendanceCycleStartDay: 1, attendanceCycleEndDay: 25, payrollReportGenerationDay: 28, isActive: true, employeeIds: [], employeeNames: '', employeeCount: 0, attendanceMode: 'Monthly', allowedShiftIds: [] }
  for (;;) {
    const draft = { ...initial, employeeIds: [...initial.employeeIds] }
    draft.name = await text(ctx, 'What is the attendance policy name?', draft.name)
    draft.attendanceMode = await choose<'Monthly' | 'Punch' | 'Legacy'>(ctx, 'Will attendance be entered as monthly totals or daily check-ins?', [{ value: 'Monthly', label: 'Monthly totals / bulk attendance' }, { value: 'Punch', label: 'Daily check-ins and shifts' }, ...(draft.attendanceMode === 'Legacy' ? [{ value: 'Legacy' as const, label: 'Keep existing attendance mode' }] : [])], draft.attendanceMode || 'Monthly')
    const weeks = workWeekOptionsFromDrops(drops.data, draft.workWeek)
    if (!weeks.length) return pending('Add a working-week / weekly-off master first. Choose Working week / weekly-off master in this assistant, then return to this policy.')
    draft.workWeek = await choose(ctx, 'What is the working week / weekly-off pattern?', weeks.map(row => typeof row === 'string' ? { value: row, label: row } : row), draft.workWeek || undefined)
    const cycle = await choose(ctx, 'What is the attendance payroll cycle?', [{ value: 'month', label: 'Calendar month · 1st to month end' }, { value: '26-25', label: '26th of previous month to 25th' }, { value: 'custom', label: 'Enter the start and end days' }], draft.attendanceCycleStartDay === 1 && draft.attendanceCycleEndDay === 31 ? 'month' : 'custom')
    draft.attendanceCycleStartDay = cycle === 'month' ? 1 : cycle === '26-25' ? 26 : await num(ctx, 'What is the attendance cycle start day?', draft.attendanceCycleStartDay, 1, 31, 0)
    draft.attendanceCycleEndDay = cycle === 'month' ? 31 : cycle === '26-25' ? 25 : await num(ctx, 'What is the attendance cycle end day?', draft.attendanceCycleEndDay, 1, 31, 0)
    draft.payrollReportGenerationDay = await num(ctx, 'On which day is the payroll report prepared?', draft.payrollReportGenerationDay, 1, 31, 0)
    const locationIds = await ask<number[]>(ctx, { kind: 'multi', title: 'Which work locations use this policy? Skip for all locations.', required: false, initialValue: draft.workLocationId ? [draft.workLocationId] : [], choices: locations.data.filter(row => row.clientId === ctx.clientId && row.isActive).map(row => ({ value: row.id, label: row.name })) })
    let departments = attendancePolicyFilters([draft.department || '']), designations = attendancePolicyFilters([draft.designation || ''])
    if (await yes(ctx, 'Would you like to restrict this policy by department or designation?', departments.length > 0 || designations.length > 0)) {
      const criteria = (type: 'Department' | 'Designation') => attendancePolicyFilters([
        ...drops.data.filter(row => row.isActive && row.type === type && (!row.clientId || row.clientId === ctx.clientId) && row.value.trim().toLowerCase() !== 'all').map(row => row.value),
        ...roster.data.filter(row => row.isActive && row.clientId === ctx.clientId).map(row => (type === 'Department' ? row.department : row.designation) || '').filter(value => value.trim().toLowerCase() !== 'all'),
        ...(type === 'Department' ? departments : designations),
      ]).map(value => ({ value, label: value }))
      departments = await ask<string[]>(ctx, { kind: 'multi', title: 'Which departments use this policy? Skip for all departments.', required: false, initialValue: departments, choices: criteria('Department') })
      designations = await ask<string[]>(ctx, { kind: 'multi', title: 'Which designations use this policy? Skip for all designations.', required: false, initialValue: designations, choices: criteria('Designation') })
      if (original && (departments.length > 1 || designations.length > 1)) { ctx.say('A saved policy row has one department and designation. Select one per field, or create a batch policy for several.', 'error'); continue }
    } else { departments = []; designations = [] }
    draft.department = departments[0] || ''; draft.designation = designations[0] || ''
    if (draft.attendanceMode === 'Punch') {
      const choices = shifts.data.filter(row => row.isActive).map(row => ({ value: row.id, label: row.shiftName }))
      if (!choices.length) return pending('Create an active shift first. The Shift master option is available in this assistant.')
      draft.allowedShiftIds = await ask<number[]>(ctx, { kind: 'multi', title: 'Which shifts can this policy use?', choices, initialValue: draft.allowedShiftIds || [], min: 1 })
      draft.shiftId = await choose(ctx, 'Which is the default shift?', choices.filter(row => draft.allowedShiftIds!.includes(row.value)), draft.shiftId || undefined)
    }
    const scope = roster.data.filter(row => row.clientId === ctx.clientId && row.isActive && (!locationIds.length || locationIds.includes(row.workLocationId)) && matchesAttendancePolicyValue(departments, row.department) && matchesAttendancePolicyValue(designations, row.designation))
    if (scope.length) {
      const selection = await choose(ctx, 'Which current employees should be assigned to this policy?', [{ value: 'all', label: `All ${scope.length} employees in the selected locations` }, { value: 'selected', label: 'Choose employees' }, ...(original ? [{ value: 'keep', label: 'Keep the existing employee assignment' }] : [])], original ? 'keep' : 'all')
      if (selection === 'all') draft.employeeIds = scope.map(row => row.id)
      if (selection === 'selected') draft.employeeIds = await ask<number[]>(ctx, { kind: 'multi', title: 'Select the employees for this attendance policy.', choices: scope.map(row => ({ value: row.id, label: `${row.employeeCode} · ${row.firstName} ${row.lastName}` })), initialValue: draft.employeeIds.filter(id => scope.some(row => row.id === id)), min: 1 })
    }
    const unavailableIds = draft.employeeIds.filter(employeeId => !scope.some(row => row.id === employeeId))
    if (!draft.employeeIds.length || unavailableIds.length) {
      const issue = unavailableIds.length ? `The saved assignment includes ${unavailableIds.length} employee(s) outside the selected current scope (IDs: ${unavailableIds.slice(0, 10).join(', ')}).` : 'Select at least one current employee before saving an attendance policy. An empty selection has not been expanded to all employees.'
      const correction = await ask<string>(ctx, { kind: 'review', title: 'Review the attendance policy assignment before continuing', rows: [
        { label: 'Assignment needs review', value: issue },
        { label: 'Currently selected employee IDs', value: [...draft.employeeIds] },
        { label: 'Available current employees in this scope', value: scope.map(row => `${row.employeeCode} · ${row.firstName} ${row.lastName}`) },
        { label: 'Saved assignment', value: 'No saved assignment has been removed. Choose employees explicitly or review the filters before the final save review.' },
      ], choices: [
        { value: 'pause', label: 'Pause and keep the saved assignment' },
        { value: 'filters', label: 'Review policy filters' },
        ...(scope.length ? [{ value: 'employees', label: 'Choose current employees' }] : []),
      ] })
      if (correction === 'filters') continue
      if (correction !== 'employees') { ctx.retainDraft?.(); return pending(`${issue} Review paused; no saved assignment has been removed.`) }
      draft.employeeIds = await ask<number[]>(ctx, { kind: 'multi', title: 'Choose the current employees to replace the reviewed policy assignment.', choices: scope.map(row => ({ value: row.id, label: `${row.employeeCode} · ${row.firstName} ${row.lastName}` })), initialValue: draft.employeeIds.filter(employeeId => scope.some(row => row.id === employeeId)), min: 1 })
    }
    if (original && (locationIds.length > 1 || locationIds.length === 1 && locationIds[0] !== original.workLocationId)) { ctx.say('Update each saved location row separately, or create a new policy for several locations. The current batch has not been replaced.', 'error'); continue }
    let reassignments: AttendancePolicyReassignment[] = [], editPolicy = false
    for (;;) {
      const targetBatch = original?.policyBatchId?.trim() || ''
      const sourcePolicies = scoped.filter(row => row.isActive && row.id !== original?.id && (!targetBatch || row.policyBatchId?.trim() !== targetBatch))
      const conflicts = draft.isActive ? [...new Set(draft.employeeIds)].sort((a, b) => a - b).flatMap(employeeId => {
        const sources = sourcePolicies.filter(row => row.employeeIds.includes(employeeId)).sort((a, b) => a.id - b.id)
        const employee = scope.find(row => row.id === employeeId)
        return sources.length && employee ? [{ employeeId, employee: `${employee.employeeCode} · ${employee.firstName} ${employee.lastName}`, sources }] : []
      }) : []
      const modeName = (mode?: AttendanceGroup['attendanceMode']) => mode === 'Monthly' ? 'Monthly' : mode === 'Punch' ? 'Daily' : 'Legacy'
      const rows = [{ label: 'Policy', value: draft.name }, { label: 'Attendance mode', value: draft.attendanceMode }, { label: 'Work week', value: draft.workWeek }, { label: 'Cycle', value: `${draft.attendanceCycleStartDay} → ${draft.attendanceCycleEndDay}` }, { label: 'Report day', value: draft.payrollReportGenerationDay }, { label: 'Locations', value: locationIds.length ? locations.data.filter(row => locationIds.includes(row.id)).map(row => row.name) : 'All locations' }, { label: 'Departments', value: departments.length ? departments : 'All' }, { label: 'Designations', value: designations.length ? designations : 'All' }, { label: 'Assigned current employees', value: draft.employeeIds.length }]
      if (!conflicts.length) { editPolicy = !await review(ctx, 'Review the attendance policy and employee scope', rows); break }
      // IDs are part of the reviewed evidence/key, while the conversation shows
      // employee/policy names. A changed source mapping invalidates old approval.
      const decision = await ask<string>(ctx, { kind: 'review', title: conflicts.length === 1
        ? `${conflicts[0].employee} is already mapped in ${conflicts[0].sources.map(row => row.name).join(', ')}. Move to ${modeName(draft.attendanceMode)}?`
        : `Move ${conflicts.length} employees from their current policies to ${modeName(draft.attendanceMode)}?`,
        description: 'Confirm to remove the reviewed previous policy mappings and save this policy together. Attendance records are retained.',
        rows: [...rows, ...conflicts.map(conflict => ({ label: conflict.employee, value: {
          currentPolicies: conflict.sources.map(row => `${row.name} · ${modeName(row.attendanceMode)}`),
          destinationPolicy: `${draft.name} · ${modeName(draft.attendanceMode)}`,
          employeeId: conflict.employeeId, fromGroupIds: conflict.sources.map(row => row.id),
        } }))], choices: [
          { value: 'confirm', label: 'Confirm move and save' },
          { value: 'edit', label: 'Edit employee assignment' },
          { value: 'pause', label: 'Pause and keep existing mappings' },
        ] })
      if (decision === 'pause') { ctx.retainDraft?.(); return pending('Attendance policy reassignment is paused. Existing mappings have been kept.') }
      if (decision === 'edit') {
        draft.employeeIds = await ask<number[]>(ctx, { kind: 'multi', title: 'Select the employees to include before reviewing the policy move.', choices: scope.map(row => ({ value: row.id, label: `${row.employeeCode} · ${row.firstName} ${row.lastName}` })), initialValue: [...draft.employeeIds], min: 1 })
        continue
      }
      reassignments = conflicts.map(conflict => ({ employeeId: conflict.employeeId, fromGroupIds: conflict.sources.map(row => row.id) }))
      break
    }
    if (editPolicy) continue
    const movement = reassignments.length ? { reassignments } : {}
    const result = await inlineRequest<AttendanceGroup | AttendanceGroup[]>(ctx, 'Saving the reviewed attendance policy', () => original ? saveAttendanceGroup({ ...draft, workLocationId: locationIds[0] || 0, ...movement }) : saveAttendanceGroupBatch({ ...draft, workLocationIds: locationIds, departments, designations, ...movement }))
    return result ? { message: `Attendance policy “${draft.name}” saved.${reassignments.length ? ` ${reassignments.length} employee(s) moved from the reviewed previous policies.` : ''} After new employees are uploaded, review their policy assignment here before payroll.` } : pending('Attendance policy save was not confirmed. Your answers remain in this draft.')
  }
}

const blankLeave = (clientId: number): LeaveType => ({ id: 0, clientId, name: '', code: '', type: 'Paid', description: '', entitlement: 0, entitlementPeriod: 'Yearly', proRateForNewJoinees: false, resetEnabled: false, resetFrequency: 'Yearly', carryForwardUnusedLeaves: false, maxCarryForwardLimit: null, encashUnusedLeaves: false, maxEncashmentLimit: null, allowNegativeLeaveBalance: false, allowHalfDay: true, negativeBalanceHandling: 'Mark as LOP', attendanceAction: 'Mark as leave', allowPastDates: false, pastDateLimitType: 'No limit', pastDateLimitDays: null, allowFutureDates: true, futureDateLimitType: 'No limit', futureDateLimitDays: null, applicabilityMode: 'All employees', workLocation: '', department: '', designation: '', gender: '', effectiveFrom: new Date().toISOString().slice(0, 10), expiresOn: null, postponeCreditsForNewEmployees: false, postponeCreditValue: null, postponeCreditUnit: 'Days', isActive: true })
async function leavePolicyFlow(ctx: Ctx): Promise<InlineWorkflowResult> {
  const rows = await read<LeaveType[]>(ctx, `/api/leave-attendance/leave-types?clientId=${ctx.clientId}`, 'Checking saved leave policies'); if (!rows) return pending('Leave policy records could not be checked.')
  const id = await choose(ctx, 'Create a leave policy, or update a saved one?', [{ value: 0, label: 'Create a leave policy' }, ...rows.filter(row => row.clientId === ctx.clientId).map(row => ({ value: row.id, label: `${row.name} · ${row.code}` }))])
  const original = rows.find(row => row.id === id && row.clientId === ctx.clientId)
  let draft = { ...(original || blankLeave(ctx.clientId)) }
  for (;;) {
    draft.name = await text(ctx, 'What is this leave policy called?', draft.name)
    draft.code = (await text(ctx, 'What is its leave code?', draft.code || draft.name.toUpperCase().replace(/[^A-Z0-9]+/g, '_'), true, 40)).toUpperCase()
    if (!/^[A-Z0-9_]+$/.test(draft.code)) { ctx.say('Use letters, numbers and underscores for the leave code.', 'error'); continue }
    draft.type = await choose(ctx, 'Is this paid or unpaid leave?', [{ value: 'Paid', label: 'Paid leave' }, { value: 'Unpaid', label: 'Unpaid leave' }], draft.type)
    draft.entitlement = await num(ctx, 'How many leave days are credited?', draft.entitlement, 0, 366, 2)
    draft.entitlementPeriod = await choose(ctx, 'Are these leave credits monthly or yearly?', [{ value: 'Monthly', label: 'Monthly' }, { value: 'Yearly', label: 'Yearly' }], draft.entitlementPeriod)
    draft.effectiveFrom = await ask<string>(ctx, { kind: 'date', title: 'From which date is this leave policy effective?', initialValue: draft.effectiveFrom })
    const fields = await ask<string[]>(ctx, { kind: 'multi', title: 'Which additional leave rules should we configure? Skip to keep current settings.', required: false, choices: [
      { value: 'proRateForNewJoinees', label: 'Pro-rate new joiners' }, { value: 'allowHalfDay', label: 'Half-day leave' }, { value: 'reset', label: 'Reset balance' }, { value: 'carry', label: 'Carry forward' }, { value: 'encash', label: 'Encashment' }, { value: 'negative', label: 'Negative balance / LOP' }, { value: 'attendanceAction', label: 'Attendance treatment' }, { value: 'dates', label: 'Past / future dates' }, { value: 'scope', label: 'Employee applicability' }, { value: 'postpone', label: 'Postpone new-joiner credits' }, { value: 'expires', label: 'Expiry / active status' }, { value: 'description', label: 'Description' },
    ] })
    for (const field of fields) {
      if (field === 'proRateForNewJoinees' || field === 'allowHalfDay') draft[field] = await yes(ctx, field === 'allowHalfDay' ? 'Allow half-day leave?' : 'Pro-rate leave credit for new joiners?', draft[field])
      if (field === 'reset') { draft.resetEnabled = await yes(ctx, 'Should leave balances reset?', draft.resetEnabled); if (draft.resetEnabled) draft.resetFrequency = await choose(ctx, 'How often do balances reset?', ['Monthly', 'Yearly'].map(value => ({ value: value as 'Monthly' | 'Yearly', label: value })), draft.resetFrequency) }
      if (field === 'carry') { draft.carryForwardUnusedLeaves = await yes(ctx, 'Carry forward unused leave?', draft.carryForwardUnusedLeaves); if (draft.carryForwardUnusedLeaves) draft.maxCarryForwardLimit = await num(ctx, 'What is the maximum carry-forward balance?', draft.maxCarryForwardLimit || 0, 0, 1000, 2) }
      if (field === 'encash') { draft.encashUnusedLeaves = await yes(ctx, 'Allow unused leave encashment?', draft.encashUnusedLeaves); if (draft.encashUnusedLeaves) draft.maxEncashmentLimit = await num(ctx, 'What is the maximum encashable balance?', draft.maxEncashmentLimit || 0, 0, 1000, 2) }
      if (field === 'negative') { draft.allowNegativeLeaveBalance = await yes(ctx, 'Allow a negative leave balance?', draft.allowNegativeLeaveBalance); draft.negativeBalanceHandling = await choose(ctx, 'How should a shortfall in leave balance be handled?', ['Mark as LOP', 'Without limit', 'Up to year-end limit'].map(value => ({ value: value as LeaveType['negativeBalanceHandling'], label: value })), draft.negativeBalanceHandling) }
      if (field === 'attendanceAction') draft.attendanceAction = await choose(ctx, 'How should approved leave appear in attendance?', ['Mark as leave', 'Mark as present'].map(value => ({ value: value as LeaveType['attendanceAction'], label: value })), draft.attendanceAction)
      if (field === 'dates') for (const direction of ['Past', 'Future'] as const) {
        const allowed = `allow${direction}Dates` as 'allowPastDates' | 'allowFutureDates', limit = `${direction.toLowerCase()}DateLimitType` as 'pastDateLimitType' | 'futureDateLimitType', days = `${direction.toLowerCase()}DateLimitDays` as 'pastDateLimitDays' | 'futureDateLimitDays'
        draft[allowed] = await yes(ctx, `Allow ${direction.toLowerCase()} leave dates?`, draft[allowed])
        if (draft[allowed]) { draft[limit] = await choose(ctx, `Limit ${direction.toLowerCase()} leave dates?`, ['No limit', 'Set number of days'].map(value => ({ value: value as 'No limit' | 'Set number of days', label: value })), draft[limit]); if (draft[limit] === 'Set number of days') draft[days] = await num(ctx, `How many ${direction.toLowerCase()} days are allowed?`, draft[days] || 0, 0, 3660, 0) }
      }
      if (field === 'scope') {
        draft.applicabilityMode = await choose(ctx, 'Who can use this leave policy?', ['All employees', 'Criteria based employees'].map(value => ({ value: value as LeaveType['applicabilityMode'], label: value })), draft.applicabilityMode)
        if (draft.applicabilityMode === 'Criteria based employees') {
          const [locations, drops] = await Promise.all([getJsonResult<WorkLocation[]>('/api/work-locations', [], options), getJsonResult<Drop[]>('/api/dropdowns', [], options)]); active(ctx)
          if (!locations.ok || !drops.ok) return pending('Leave applicability masters could not be checked.')
          for (const key of ['workLocation', 'department', 'designation', 'gender'] as const) {
            const choices = key === 'workLocation' ? locations.data.filter(row => row.clientId === ctx.clientId && row.isActive).map(row => row.name) : drops.data.filter(row => row.isActive && row.type === ({ department: 'Department', designation: 'Designation', gender: 'Gender' } as Record<string, string>)[key] && (!row.clientId || row.clientId === ctx.clientId)).map(row => row.value)
            draft[key] = await choose(ctx, `Which ${key.replace(/([A-Z])/g, ' $1').toLowerCase()} is applicable?`, [{ value: '', label: 'Any / None' }, ...[...new Set(choices)].map(value => ({ value, label: value }))], draft[key])
          }
        }
      }
      if (field === 'postpone') { draft.postponeCreditsForNewEmployees = await yes(ctx, 'Postpone leave credits for new employees?', draft.postponeCreditsForNewEmployees); if (draft.postponeCreditsForNewEmployees) { draft.postponeCreditValue = await num(ctx, 'For how long should credits be postponed?', draft.postponeCreditValue || 0, 0, 3660, 0); draft.postponeCreditUnit = await choose(ctx, 'Is that duration in days or months?', ['Days', 'Months'].map(value => ({ value: value as 'Days' | 'Months', label: value })), draft.postponeCreditUnit) } }
      if (field === 'expires') { draft.expiresOn = await ask<string>(ctx, { kind: 'date', title: 'When does this leave policy expire? Skip for no expiry.', initialValue: draft.expiresOn || '', required: false }) || null; draft.isActive = await yes(ctx, 'Should the leave policy be active?', draft.isActive) }
      if (field === 'description') draft.description = await text(ctx, 'Any leave policy description?', draft.description, false, 4000)
    }
    if (draft.expiresOn && draft.expiresOn < draft.effectiveFrom) { ctx.say('Expiry must be on or after the effective date.', 'error'); continue }
    if (!await review(ctx, 'Review the leave policy before saving', Object.entries(draft).filter(([key]) => !/^(id|clientId|createdAt|updatedAt)$/.test(key)).map(([key, value]) => ({ label: key.replace(/([A-Z])/g, ' $1').replace(/^./, value => value.toUpperCase()), value })))) continue
    const result = await inlineRequest(ctx, 'Saving the reviewed leave policy', () => saveLeaveType(draft))
    return result ? { message: `Leave policy “${result.name}” saved through the existing leave-policy service.` } : pending('Leave policy save was not confirmed. Your reviewed answers remain available.')
  }
}

async function nativeFlow(task: PayrollAgenticTaskId, ctx: Ctx): Promise<InlineWorkflowResult> {
  let request: PayrollToolRequest = { kind: task as PayrollToolRequest['kind'], clientId: ctx.clientId, period: ctx.payroll.period }
  if (['location-rules', 'simulation', 'assign-template', 'employees'].includes(task)) {
    const source = await setup(ctx); if (!source) return pending('Saved salary setup could not be checked.')
    const templates = scopeSalaryTemplates(source.salaryStructures.filter(row => row.active && row.lines.length), ctx.clientId)
    if (!templates.length) return pending('Create an active salary template first. Choose Salary template and formulas in this assistant, then return to this step.')
    const selected = await pick(ctx, 'Which salary template should this step use?', templates, row => row.name, ctx.payroll.templateId)
    if (!selected) return pending('No salary template was selected.')
    request.templateId = selected.id
  }
  if (task === 'employees') request.action = await choose<'insert' | 'update' | 'reconcile'>(ctx, 'Would you like to add employees, update their data, or reconcile the client list?', [{ value: 'insert', label: 'Bulk upload new employees' }, { value: 'update', label: 'Bulk update existing employees and salary inputs' }, { value: 'reconcile', label: 'Employee Sanitization · compare the client list' }])
  if (task === 'assign-template') { request.kind = 'employees'; request.action = 'assign' }
  if (task === 'attendance') request.attendanceView = await choose<'Monthly inputs' | 'Date calendar' | 'Location calendar'>(ctx, 'How would you like to enter or upload attendance for this month?', [{ value: 'Monthly inputs', label: 'Monthly inputs · present / payable totals' }, { value: 'Date calendar', label: 'Date calendar · daily statuses and bulk upload' }, { value: 'Location calendar', label: 'Location calendar · merge attendance from multiple locations' }])
  if (task === 'payroll') {
    const roster = await employees(ctx); if (!roster) return pending('Current employee scope could not be checked.')
    if (!roster.length) return pending('Upload employees first; this client has no active employees to run payroll for.')
    const scope = await choose(ctx, 'Run payroll for everyone, or selected employees?', [{ value: 'all', label: `All ${roster.length} active employees` }, { value: 'selected', label: 'One employee or a selected group' }])
    if (scope === 'selected') request.employeeIds = await ask<number[]>(ctx, { kind: 'multi', title: 'Which employees should be included in this payroll?', choices: roster.map(row => ({ value: row.id, label: `${row.employeeCode} · ${row.firstName} ${row.lastName}` })), min: 1 })
    else request.employeeIds = roster.map(row => row.id)
    if (!await review(ctx, 'Review payroll scope before opening the existing run checks', [{ label: 'Payroll month', value: request.period }, { label: 'Employees', value: roster.filter(row => request.employeeIds!.includes(row.id)).map(row => `${row.employeeCode} · ${row.firstName} ${row.lastName}`) }, { label: 'Next step', value: 'Review saved attendance, salary inputs and blockers. Calculation starts only when you explicitly choose Run payroll.' }])) return pending('Payroll review paused; no payroll was started.')
  }
  const receipt = await inlineOperation(ctx, `Review the existing ${payrollTask(task)?.title || task} controls`, () => ctx.tool(request), true)
  return { message: receipt.message, pending: !receipt.checked }
}

export async function runPayrollWorkflow(task: string, ctx: Ctx): Promise<InlineWorkflowResult> {
  const definition = payrollTask(task)
  if (!definition || !ctx.user?.isActive || ctx.user.mustChangePassword || !definition.permissions.some(permission => ctx.permissions.includes(permission))) return pending('This action is not assigned to your current login.')
  if (!ctx.clientId || ctx.payroll.clientId !== ctx.clientId || ctx.user.clientId && ctx.user.clientId !== ctx.clientId) return pending('Select an authorized client before continuing.')
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(ctx.payroll.period)) return pending('Select a valid payroll month before continuing.')
  ctx.status('Checking saved payroll setup…')
  switch (task) {
    case 'work-week': return workWeekFlow(ctx)
    case 'work-locations': return workLocationFlow(ctx)
    case 'components': return runPayrollComponentJourney(ctx)
    case 'component-master': return componentFlow(ctx)
    case 'templates': return templateFlow(ctx)
    case 'attendance-policy': return attendancePolicyFlow(ctx)
    case 'leave-policy': return leavePolicyFlow(ctx)
    default: return nativeFlow(task as PayrollAgenticTaskId, ctx)
  }
}
