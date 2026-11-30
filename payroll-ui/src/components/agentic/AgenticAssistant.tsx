import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Alert, Button, Input, InputNumber, Select, Spin, Tag } from 'antd'
import { ArrowLeftOutlined, ArrowRightOutlined, CheckOutlined, EditOutlined, RobotOutlined } from '@ant-design/icons'
import { agenticFieldValue, agenticOtherChoice, answerAgenticQuestion, materializeAgenticAnswers, validateAgenticQuestion, visibleAgenticQuestions,
  type AgenticAnswers, type AgenticField, type AgenticFieldValue, type AgenticQuestion } from './agenticFlow'
import './AgenticAssistant.css'

export type AgenticAssistantProps = {
  title?: string; questions: readonly AgenticQuestion[]; initialAnswers?: AgenticAnswers
  busy?: boolean; loading?: boolean; error?: string; finalLabel?: string
  onComplete: (answers: AgenticAnswers) => void | Promise<void>; onCancel: () => void
  onAnswersChange?: (answers: AgenticAnswers) => void
  onQuestionAccepted?: (question: AgenticQuestion, answers: AgenticAnswers) => void
  review?: (answers: AgenticAnswers) => ReactNode
}

export default function AgenticAssistant({ title = 'Setup assistant', questions, initialAnswers = {}, busy = false, loading = false,
  error = '', finalLabel = 'Save and continue', onComplete, onCancel, onAnswersChange, onQuestionAccepted, review }: AgenticAssistantProps) {
  const [answers, setAnswers] = useState<AgenticAnswers>(initialAnswers)
  const [activeId, setActiveId] = useState(''), [validation, setValidation] = useState(''), [reviewing, setReviewing] = useState(false)
  const [skipped, setSkipped] = useState<Set<string>>(() => new Set())
  const heading = useRef<HTMLHeadingElement>(null), submitting = useRef(false)
  const visible = visibleAgenticQuestions(questions, answers)
  const index = Math.max(0, visible.findIndex(question => question.id === activeId))
  const question = visible[index]
  const locked = busy || loading
  useEffect(() => { heading.current?.focus() }, [question?.id, reviewing])
  const change = (field: AgenticField, value: AgenticFieldValue) => {
    if (locked || !question) return
    const updated = answerAgenticQuestion(answers, question.id, field.id, value)
    setAnswers(updated); setSkipped(previous => new Set([...previous].filter(id => id !== question.id))); setValidation(''); onAnswersChange?.(updated)
  }
  const back = () => {
    if (locked) return
    setValidation('')
    if (reviewing) { setReviewing(false); setActiveId(visible.at(-1)?.id || ''); return }
    if (index > 0) setActiveId(visible[index - 1].id)
  }
  const next = async () => {
    if (locked || submitting.current) return
    if (!reviewing && question) {
      const problem = validateAgenticQuestion(question, answers)
      if (problem) { setValidation(problem); return }
      const accepted = { ...answers, ...materializeAgenticAnswers([question], answers) }
      setAnswers(accepted); onAnswersChange?.(accepted)
      onQuestionAccepted?.(question, accepted)
      const updatedQuestions = visibleAgenticQuestions(questions, accepted)
      const acceptedIndex = updatedQuestions.findIndex(item => item.id === question.id)
      if (acceptedIndex >= 0 && acceptedIndex < updatedQuestions.length - 1) { setActiveId(updatedQuestions[acceptedIndex + 1].id); setValidation(''); return }
      setReviewing(true); setValidation(''); return
    }
    const invalid = visible.find(item => !skipped.has(item.id) && validateAgenticQuestion(item, answers))
    if (invalid) { setValidation(validateAgenticQuestion(invalid, answers)); setActiveId(invalid.id); setReviewing(false); return }
    submitting.current = true
    try { await onComplete(materializeAgenticAnswers(questions, answers)) }
    catch (exception) { setValidation(exception instanceof Error ? exception.message : 'Unable to save. Your answers are retained.') }
    finally { submitting.current = false }
  }
  return <section className="agentic-assistant" aria-label={title} aria-busy={locked}>
    <header className="agentic-assistant-heading"><span className="agentic-assistant-icon"><RobotOutlined /></span><div><strong>{title}</strong><span>One question at a time</span></div>
      {!!visible.length && <Tag>{reviewing ? 'Review' : `${index + 1} / ${visible.length}`}</Tag>}</header>
    <div className="agentic-assistant-content">
      {loading ? <div className="agentic-assistant-loading"><Spin /><span>Preparing suggestions…</span></div> : <>
        <h3 ref={heading} tabIndex={-1}>{reviewing || !question ? 'Ready to save?' : question.title}</h3>
        {!reviewing && question?.context && <div className="agentic-assistant-context">{question.context}</div>}
        {!reviewing && question?.description && <p>{question.description}</p>}
        {reviewing || !question ? review?.(materializeAgenticAnswers(questions, answers))
          : <div className="agentic-assistant-fields">{question.fields.map(field => <AgenticInput key={field.id} field={field} answer={agenticFieldValue(question, field, answers)}
            disabled={locked} showLabel={question.fields.length > 1} onChange={value => change(field, value)} />)}</div>}
      </>}
      {(validation || error) && <Alert type="error" showIcon role="alert" message={validation || error} />}
    </div>
    <footer className="agentic-assistant-actions"><Button disabled={locked} onClick={onCancel}>Back to import</Button><div>
      {(reviewing || index > 0) && <Button disabled={locked} icon={<ArrowLeftOutlined />} onClick={back}>Back</Button>}
      {!reviewing && question?.optional && <Button disabled={locked} onClick={() => { const skippedAnswers = { ...answers, [question.id]: Object.fromEntries(question.fields.map(field => [field.id, { value: null }])) }; setAnswers(skippedAnswers); onAnswersChange?.(skippedAnswers); setSkipped(previous => new Set(previous).add(question.id)); if (index < visible.length - 1) setActiveId(visible[index + 1].id); else setReviewing(true); setValidation('') }}>Skip for now</Button>}
      <Button type="primary" aria-label={reviewing ? finalLabel : 'Continue'} loading={busy} disabled={loading || !questions.length} icon={reviewing ? <CheckOutlined /> : <ArrowRightOutlined />} onClick={() => void next()}>{reviewing ? finalLabel : 'Continue'}</Button>
    </div></footer>
  </section>
}

function AgenticInput({ field, answer, disabled, showLabel, onChange }: { field: AgenticField; answer: AgenticFieldValue; disabled: boolean; showLabel: boolean; onChange: (answer: AgenticFieldValue) => void }) {
  const text = typeof answer.value === 'string' ? answer.value : ''
  return <div className="agentic-assistant-field">{showLabel && <label>{field.label}</label>}
    {field.kind === 'choice' ? <div className="agentic-assistant-choices" role="group" aria-label={field.label}>{field.choices.map(choice =>
      <button key={choice.value} type="button" aria-label={choice.label} className={answer.value === choice.value ? 'is-selected' : ''} aria-pressed={answer.value === choice.value} disabled={disabled} onClick={() => onChange({ value: choice.value })}>
        <span><strong>{choice.label}</strong>{choice.recommended && <Tag color="purple">Suggested</Tag>}</span>{choice.description && <small>{choice.description}</small>}
      </button>)}{field.allowOther && <button type="button" aria-label={field.otherLabel || 'Other — write your answer'} className={answer.value === agenticOtherChoice ? 'is-selected' : ''} aria-pressed={answer.value === agenticOtherChoice} disabled={disabled}
        onClick={() => onChange({ value: agenticOtherChoice, other: answer.other || '' })}><span><EditOutlined /><strong>{field.otherLabel || 'Other — write your answer'}</strong></span></button>}</div>
      : field.kind === 'search' ? <Select aria-label={field.label} showSearch optionFilterProp="label" placeholder={field.placeholder || 'Search and select'} disabled={disabled}
        value={text || undefined} onChange={value => onChange({ value })} options={[...field.choices.map(choice => ({ value: choice.value, label: choice.label })), ...(field.allowOther ? [{ value: agenticOtherChoice, label: 'Other — write your answer' }] : [])]} />
        : field.kind === 'number' ? <InputNumber aria-label={field.label} value={typeof answer.value === 'number' ? answer.value : null} min={field.minimum} max={field.maximum} precision={field.precision}
          placeholder={field.placeholder} disabled={disabled} onChange={value => onChange({ value })} />
          : field.multiline ? <Input.TextArea aria-label={field.label} value={text} autoSize={{ minRows: 3, maxRows: 8 }} maxLength={field.maximumLength} placeholder={field.placeholder} disabled={disabled} onChange={event => onChange({ value: event.target.value })} />
            : <Input aria-label={field.label} value={text} maxLength={field.maximumLength} placeholder={field.placeholder} disabled={disabled} onChange={event => onChange({ value: event.target.value })} />}
    {(field.kind === 'choice' || field.kind === 'search') && field.allowOther && answer.value === agenticOtherChoice
      && <Input aria-label={`${field.label} — your answer`} value={answer.other || ''} maxLength={field.maximumLength} placeholder={field.otherPlaceholder || 'Write your answer'} disabled={disabled}
        onChange={event => onChange({ value: agenticOtherChoice, other: event.target.value })} />}
  </div>
}
