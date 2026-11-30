export type AgenticChoice = { value: string; label: string; description?: string; recommended?: boolean }
export type AgenticFieldValue = { value: string | number | null; other?: string }
export type AgenticAnswers = Record<string, Record<string, AgenticFieldValue>>
type FieldBase = { id: string; label: string; required?: boolean; suggestedValue?: string | number | null; placeholder?: string }
export type AgenticField = FieldBase & (
  | { kind: 'choice'; choices: readonly AgenticChoice[]; allowOther?: boolean; otherLabel?: string; otherPlaceholder?: string; maximumLength?: number }
  | { kind: 'search'; choices: readonly AgenticChoice[]; allowOther?: boolean; otherPlaceholder?: string; maximumLength?: number }
  | { kind: 'text'; multiline?: boolean; maximumLength?: number }
  | { kind: 'number'; minimum?: number; maximum?: number; precision?: number }
)
export type AgenticQuestion = {
  id: string; title: string; description?: string; context?: string; optional?: boolean
  fields: readonly [] | readonly [AgenticField] | readonly [AgenticField, AgenticField]
  when?: (answers: AgenticAnswers) => boolean
}

export const agenticOtherChoice = '__agentic_other__'

export function visibleAgenticQuestions(questions: readonly AgenticQuestion[], answers: AgenticAnswers) {
  return questions.filter(question => !question.when || question.when(answers))
}

export function agenticFieldValue(question: AgenticQuestion, field: AgenticField, answers: AgenticAnswers): AgenticFieldValue {
  return answers[question.id]?.[field.id] ?? { value: field.suggestedValue ?? null }
}

export function agenticResolvedValue(value: AgenticFieldValue): string | number | null {
  return value.value === agenticOtherChoice ? value.other?.trim() || null : typeof value.value === 'string' ? value.value.trim() : value.value
}

export function answerAgenticQuestion(answers: AgenticAnswers, questionId: string, fieldId: string, answer: AgenticFieldValue): AgenticAnswers {
  return { ...answers, [questionId]: { ...answers[questionId], [fieldId]: answer } }
}

export function validateAgenticQuestion(question: AgenticQuestion, answers: AgenticAnswers): string {
  if (question.fields.length > 2) return 'This question has too many inputs.'
  for (const field of question.fields) {
    const answer = agenticFieldValue(question, field, answers), value = agenticResolvedValue(answer)
    if (value === null || value === '') {
      if (field.required !== false) return `Please enter ${field.label.toLowerCase()}.`
      continue
    }
    if (field.kind === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) return `Enter a number for ${field.label.toLowerCase()}.`
      if (field.minimum !== undefined && value < field.minimum) return `${field.label} must be at least ${field.minimum}.`
      if (field.maximum !== undefined && value > field.maximum) return `${field.label} must be ${field.maximum} or less.`
      if (field.precision === 0 && !Number.isInteger(value)) return `${field.label} must be a whole number.`
    } else {
      if (typeof value !== 'string') return `Enter a valid ${field.label.toLowerCase()}.`
      if (field.maximumLength && value.length > field.maximumLength) return `${field.label} must be ${field.maximumLength} characters or less.`
      if ((field.kind === 'choice' || field.kind === 'search') && answer.value !== agenticOtherChoice
        && !field.choices.some(choice => choice.value === answer.value)) return `Choose an available ${field.label.toLowerCase()}.`
      if ((field.kind === 'choice' || field.kind === 'search') && answer.value === agenticOtherChoice && !field.allowOther)
        return `Choose an available ${field.label.toLowerCase()}.`
    }
  }
  return ''
}

export function materializeAgenticAnswers(questions: readonly AgenticQuestion[], answers: AgenticAnswers): AgenticAnswers {
  return Object.fromEntries(visibleAgenticQuestions(questions, answers).map(question => [question.id,
    Object.fromEntries(question.fields.map(field => [field.id, agenticFieldValue(question, field, answers)]))]))
}
