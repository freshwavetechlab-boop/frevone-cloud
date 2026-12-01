import type { AuthUser } from '../../types/payroll'
import type { RecruitmentAgenticContext } from '../../utils/recruitmentAgentic'
import { validateSalaryTemplateFormula } from '../../utils/salaryTemplateFormulaValidation'
import type { PayrollValue } from '../../services/payrollCalculationService'

export type InlineChoice = { value: string | number; label: string; description?: string }
export type InlineQuestion = {
  kind: 'text' | 'number' | 'choice' | 'multi' | 'file' | 'date' | 'datetime' | 'month' | 'time' | 'formula' | 'review'
  title: string; description?: string; choices?: InlineChoice[]; initialValue?: unknown; required?: boolean
  min?: number; max?: number; precision?: number; maxLength?: number; accept?: string; multiple?: boolean
  maxBytes?: number
  suggestions?: number[]
  guidance?: { hint?: string; examples?: string[]; suggestions?: Array<{ label: string; value: string | number | Array<string | number> }> }
  rows?: Array<{ label: string; value: unknown }>
  technicalRows?: Array<{ label: string; value: unknown }>
  document?: { publicId: string; title: string }
  htmlPreview?: string
  formulaContext?: { values: PayrollValue[]; includedComponentIds: string[]; excludeComponentId?: string; nonNegative?: boolean }
}
export type InlineWorkflowContext = {
  clientId: number; permissions: readonly string[]; context: RecruitmentAgenticContext; user?: AuthUser
  ask<T = unknown>(question: InlineQuestion): Promise<T>
  say(text: string, tone?: 'info' | 'success' | 'error'): void
  status(text: string): void
  alive(): boolean
  operation?<T>(label: string, run: () => Promise<T>, options?: { readOnly?: boolean; cacheRead?: boolean }): Promise<T>
  retainDraft?(): void
  focus?(patch: Partial<RecruitmentAgenticContext>): void
}
export type InlineWorkflowResult = { message: string; patch?: Partial<RecruitmentAgenticContext>; pending?: boolean; resumeDraft?: boolean }
export class InlineWorkflowCancelled extends Error { constructor() { super('The guided task was paused.'); this.name = 'InlineWorkflowCancelled' } }

export const inlineOperation = <T,>(ctx: InlineWorkflowContext, label: string, run: () => Promise<T>, readOnly = false): Promise<T> =>
  ctx.operation ? ctx.operation(label, run, { readOnly }) : run()

export function inlineQuestionProblem(question: InlineQuestion, value: unknown): string {
  const optional = question.required === false
  if (value === null || value === undefined || value === '' && !(question.kind === 'choice' && question.choices?.some(row => row.value === '')) || Array.isArray(value) && !value.length) return optional ? '' : 'Please answer this question to continue.'
  if (question.kind === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return 'Enter a valid number.'
    if (question.min !== undefined && value < question.min) return `Enter at least ${question.min}.`
    if (question.max !== undefined && value > question.max) return `Enter ${question.max} or less.`
    if (question.precision !== undefined && Math.abs(value * 10 ** question.precision - Math.round(value * 10 ** question.precision)) > 0.000001) return `Use up to ${question.precision} decimal places.`
  } else if (question.kind === 'choice' || question.kind === 'review') {
    const choices = question.choices || (question.kind === 'review' ? [{ value: 'confirm' }, { value: 'edit' }] : [])
    if (!choices.some(item => item.value === value)) return 'Choose one of the available answers.'
  } else if (question.kind === 'multi') {
    if (!Array.isArray(value) || value.some(item => !question.choices?.some(choice => choice.value === item)) || new Set(value).size !== value.length) return 'Choose the available records without duplicates.'
    if (question.min !== undefined && value.length < question.min) return `Select at least ${question.min} records.`
    if (question.max !== undefined && value.length > question.max) return `Select at most ${question.max} records.`
  } else if (question.kind === 'file') {
    const files = Array.isArray(value) ? value : [value]
    if (!question.multiple && files.length !== 1) return 'Select one file.'
    if (question.min !== undefined && files.length < question.min) return `Choose at least ${question.min} files.`
    if (question.max !== undefined && files.length > question.max) return `Choose at most ${question.max} files.`
    if (files.some(item => typeof File !== 'undefined' && !(item instanceof File) || !item || typeof item !== 'object' || !('name' in item))) return 'Choose a valid file.'
    const extensions = (question.accept || '').split(',').map(item => item.trim().toLowerCase()).filter(item => item.startsWith('.'))
    if (extensions.length && files.some(file => !extensions.some(extension => String(file.name).toLowerCase().endsWith(extension)))) return `Choose a supported file: ${question.accept}.`
    if (question.maxBytes && files.some(file => typeof file.size === 'number' && file.size > question.maxBytes!)) return `Each file must be ${Math.round(question.maxBytes / 1024 / 1024)} MB or smaller.`
  } else {
    if (typeof value !== 'string' || !optional && !value.trim()) return 'Enter an answer.'
    if (question.maxLength && value.length > question.maxLength) return `Use ${question.maxLength} characters or less.`
    if (question.kind === 'date' && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value)) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value)) return 'Choose a valid date.'
    if (question.kind === 'month' && !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(value)) return 'Choose a valid payroll month.'
    if (question.kind === 'time' && !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value)) return 'Choose a valid time.'
    if (question.kind === 'formula') {
      const formulaContext = question.formulaContext
      const tokens = formulaContext?.values.filter(row => (!row.componentId || formulaContext.includedComponentIds.includes(row.componentId)) && (!formulaContext.excludeComponentId || row.componentId !== formulaContext.excludeComponentId)).map(row => row.token)
      const errors = validateSalaryTemplateFormula(value, tokens ? new Set(tokens) : undefined, { nonNegative: formulaContext?.nonNegative })
      if (errors.length) return errors.join(' ')
    }
    if (question.kind === 'datetime' && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) || Number.isNaN(Date.parse(value)))) return 'Choose a valid date and time.'
  }
  return ''
}

export function inlineInitialValue(question: InlineQuestion): unknown {
  const value = question.initialValue
  if (typeof value === 'string' && question.kind === 'date') return value.slice(0, 10)
  if (typeof value === 'string' && question.kind === 'datetime' && /Z$|[+-]\d\d:\d\d$/.test(value)) {
    const date = new Date(value)
    if (!Number.isNaN(date.valueOf())) {
      const pad = (part: number) => String(part).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
    }
  }
  return value ?? (question.kind === 'multi' || question.multiple ? [] : question.kind === 'number' ? null : '')
}

export function inlineReviewText(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'Not supplied'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (Array.isArray(value)) return value.map(inlineReviewText).join('\n\n') || 'None'
  if (typeof value === 'object') return Object.entries(value).filter(([key]) => key.toLowerCase() !== 'id' && !/(?:Id|Ids|Hash|Token)$/.test(key))
    .map(([key, entry]) => `${key.replace(/([A-Z])/g, ' $1').replace(/^./, first => first.toUpperCase())}: ${inlineReviewText(entry)}`).join('\n')
  return String(value)
}

export function inlineAnswerText(value: unknown, question: InlineQuestion) {
  if (value === '' || value === null || value === undefined || Array.isArray(value) && !value.length) return 'Skipped for now'
  if (question.kind === 'review' && !question.choices) {
    if (value === 'confirm') return 'Confirm and continue'
    if (value === 'edit') return 'Edit these answers'
  }
  if (question.kind === 'file') return (Array.isArray(value) ? value : [value]).map(item => item.name).join(', ')
  if (Array.isArray(value)) return value.map(item => question.choices?.find(choice => choice.value === item)?.label || String(item)).join(', ')
  return question.choices?.find(choice => choice.value === value)?.label || String(value)
}

/** An explicit retry is offered for failed reads/safe saves; never silently repeat a mutation. */
export async function inlineRequest<T>(ctx: InlineWorkflowContext, title: string, run: () => Promise<{ ok: boolean; data?: T | null; error?: string }>, retrySafe = false): Promise<T | null> {
  for (;;) {
    ctx.status(title)
    let result: { ok: boolean; data?: T | null; error?: string }
    try { result = await inlineOperation(ctx, title, run, retrySafe) } catch (problem) {
      if (problem instanceof InlineWorkflowCancelled) throw problem
      result = { ok: false, error: problem instanceof Error ? problem.message : 'The request could not be confirmed.' }
    }
    if (!ctx.alive()) throw new InlineWorkflowCancelled()
    if (result.ok) return result.data ?? null
    ctx.say(result.error || 'The request could not be confirmed. Your previous answers remain in this chat.', 'error')
    const next = await ctx.ask<string>({ kind: 'choice', title: retrySafe ? 'Would you like to retry with the same answers?' : 'The save could not be confirmed. Shall we keep these answers and check the saved records?', choices: [
      ...(retrySafe ? [{ value: 'retry', label: 'Retry with these answers' }] : []), { value: 'pause', label: 'Keep answers and return to the conversation' },
    ] })
    if (next !== 'retry') { ctx.retainDraft?.(); return null }
  }
}
