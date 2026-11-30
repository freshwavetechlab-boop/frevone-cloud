import { useEffect, useRef, useState } from 'react'
import { Button, Input, Select } from 'antd'
import { SendOutlined } from '@ant-design/icons'
import AgenticChat, { type AgenticChatMessage } from './AgenticChat'
import { InlineWorkflowCancelled, inlineAnswerText, inlineInitialValue, inlineQuestionProblem, inlineReviewText, type InlineQuestion, type InlineWorkflowContext, type InlineWorkflowResult } from './inlineWorkflow'
import type { AuthUser } from '../../types/payroll'
import type { RecruitmentAgenticContext, RecruitmentAgenticTaskId } from '../../utils/recruitmentAgentic'
import { guidanceForInlineQuestion } from './inlineQuestionGuidance'
import { createInlineResumeController } from './inlineResumeController'
import type { InlineJournalIdentity } from './inlineWorkflowJournal'

type Props = { task: RecruitmentAgenticTaskId; sessionId: string; clientId: number; clientName?: string; context: RecruitmentAgenticContext; permissions: readonly string[]; user?: AuthUser;
  journalIdentity?: InlineJournalIdentity
  messages: AgenticChatMessage[]; append: (role: 'assistant' | 'user', text: string, tone?: 'info' | 'success' | 'error') => void;
  onDone: (result: InlineWorkflowResult) => void; onCancel: () => void }

/** Owns one question at a time. Native APIs run inside a workflow, never through navigation. */
export default function InlineRecruitmentWorkflow(props: Props) {
  const [question, setQuestion] = useState<(InlineQuestion & { id: string }) | null>(null)
  const [value, setValue] = useState<unknown>(null), [problem, setProblem] = useState(''), [status, setStatus] = useState('Preparing your next question…')
  const [numberRaw, setNumberRaw] = useState('')
  const [busy, setBusy] = useState(true)
  const active = useRef(true), resolver = useRef<{ id: string; resolve: (value: unknown) => void; reject: (error: Error) => void } | null>(null)
  const current = useRef(props); current.current = props
  const sequence = useRef(0), answered = useRef(false)
  const confirmedAnswers = useRef<Array<{ question: InlineQuestion; value: unknown }>>([])
  const recovery = useRef<ReturnType<typeof createInlineResumeController> | null>(null)
  const pendingAnswer = useRef<{ key: string; ordinal: number } | null>(null)
  useEffect(() => {
    let alive = true; active.current = true
    let controller: ReturnType<typeof createInlineResumeController> | null = null
    let transientQuestion = false
    confirmedAnswers.current = []
    const ctx: InlineWorkflowContext = {
      clientId: props.clientId, context: { ...props.context }, permissions: props.permissions, user: props.user,
      alive: () => alive,
      status: text => { if (alive) { setStatus(text); setBusy(true) } },
      say: (text, tone) => { if (alive) current.current.append('assistant', text, tone) },
      ask: <T,>(next: InlineQuestion) => {
        if (!alive) return Promise.reject(new InlineWorkflowCancelled())
        if (resolver.current) return Promise.reject(new Error('The previous question must be answered before another question can open. Your earlier answers remain in this conversation.'))
        if (['choice', 'multi'].includes(next.kind) && !next.choices?.length) return Promise.reject(new Error(`No eligible choices are available for “${next.title}”. Your previous answers remain in this chat; pause this step and check its prerequisite records.`))
        const prepared = transientQuestion ? undefined : controller?.prepare(next)
        if (prepared?.replay) { confirmedAnswers.current.push({ question: next, value: prepared.value }); return Promise.resolve(prepared.value as T) }
        next = prepared?.question || next
        pendingAnswer.current = prepared ? { key: prepared.key, ordinal: prepared.ordinal } : null
        const id = `${props.sessionId}:${++sequence.current}`
        const initial = prepared?.value !== undefined ? prepared.value : inlineInitialValue(next)
        setQuestion({ ...next, id }); setValue(initial); setNumberRaw(next.kind === 'number' ? String(initial ?? '') : '')
        setProblem(''); setStatus(''); setBusy(false); answered.current = false
        return new Promise<T>((resolve, reject) => { resolver.current = { id, resolve: input => resolve(input as T), reject } })
      },
      operation: async (label, run, options) => {
        if (controller?.needsConfirmation(label, options)) {
          transientQuestion = true
          try {
            const decision = await ctx.ask<string>({ kind: 'review', title: `Resume the reviewed action: ${label}`, description: 'Your saved answers are restored. Confirm this action before it is sent.', choices: [{ value: 'confirm', label: 'Confirm and continue' }, { value: 'pause', label: 'Keep this draft paused' }] })
            if (decision !== 'confirm') { if (alive) current.current.onCancel(); throw new InlineWorkflowCancelled() }
            controller.confirmContinuation()
          } finally { transientQuestion = false }
        }
        return controller ? controller.operation(label, run, options) : run()
      },
    }
    const run = async () => {
      controller = props.journalIdentity ? createInlineResumeController(localStorage, props.journalIdentity) : null
      recovery.current = controller
      const { runRecruitmentInlineWorkflow } = await import('./workflows')
      if (!alive) return
      const result = await runRecruitmentInlineWorkflow(props.task, ctx)
      controller?.complete()
      if (alive) { setBusy(false); setQuestion(null); current.current.onDone(result) }
    }
    void run().catch(error => {
      if (!alive || error instanceof InlineWorkflowCancelled) return
      setBusy(false); setStatus(''); setProblem(error instanceof Error ? error.message : 'This step could not finish. Your earlier answers are retained in the conversation.')
      setQuestion(null)
    })
    return () => { alive = false; active.current = false; resolver.current?.reject(new InlineWorkflowCancelled()); resolver.current = null; try { controller?.pause() } catch { /* The previous saved checkpoint remains available. */ } }
  }, [props.sessionId]) // A new explicit launch owns a new workflow; renders never replay a write.
  useEffect(() => {
    if (!question || !pendingAnswer.current) return
    try { recovery.current?.draft(pendingAnswer.current.key, question, value) }
    catch (error) { setProblem(error instanceof Error ? error.message : 'This draft could not be retained.') }
  }, [question, value])
  const answer = (input: unknown) => {
    if (!question || answered.current || busy || !resolver.current || resolver.current.id !== question.id) return
    const error = inlineQuestionProblem(question, input)
    if (error) { setProblem(error); return }
    try { if (pendingAnswer.current) recovery.current?.answer(pendingAnswer.current.key, pendingAnswer.current.ordinal, question, input) }
    catch (error) { setProblem(error instanceof Error ? error.message : 'The answer could not be retained.'); return }
    answered.current = true
    confirmedAnswers.current.push({ question, value: input })
    current.current.append('assistant', question.title)
    current.current.append('user', inlineAnswerText(input, question))
    const pending = resolver.current; resolver.current = null; setQuestion(null); setProblem(''); setBusy(true); setStatus('Preparing the next step…'); pending.resolve(input)
  }
  const cancel = () => { resolver.current?.reject(new InlineWorkflowCancelled()); resolver.current = null; current.current.onCancel() }
  const simple = question?.kind === 'choice' || question?.kind === 'review'
  const options = question?.choices || (question?.kind === 'review' ? [{ value: 'confirm', label: 'Confirm and continue' }, { value: 'edit', label: 'Edit these answers' }] : [])
  const valid = question ? !inlineQuestionProblem(question, value) : false
  const updateNumber = (next: unknown, raw?: string) => {
    if (!question || question.kind !== 'number' || resolver.current?.id !== question.id) return
    setNumberRaw(raw ?? (next === null || next === undefined ? '' : String(next))); setValue(next); setProblem(inlineQuestionProblem(question, next))
  }
  const guidance = question ? guidanceForInlineQuestion(question, { clientName: props.clientName, task: props.task, answers: confirmedAnswers.current }) : undefined
  const guidanceSuggestions = question && guidance ? guidance.suggestions.filter(suggestion => !inlineQuestionProblem(question, suggestion.value)).slice(0, 6) : []
  const selectSuggestion = (suggestion: string | number | Array<string | number>) => {
    if (!question || busy || answered.current || resolver.current?.id !== question.id || inlineQuestionProblem(question, suggestion)) return
    if (question.kind === 'number') updateNumber(suggestion)
    else { setValue(suggestion); setProblem('') }
  }
  return <AgenticChat messages={props.messages} question={question ? { id: question.id, title: question.title, description: question.description, choices: simple ? options.map(option => ({ ...option, recommended: question.initialValue === option.value })) : [], initialValue: simple ? question.initialValue as string | number : undefined } : null}
    guidance={guidance ? { ...guidance, suggestions: simple ? [] : guidanceSuggestions } : undefined} onSuggestion={selectSuggestion}
    busy={busy} status={status} error={problem} onAnswer={answer} onCancel={cancel}
    questionContent={question?.kind === 'review' && question.rows?.length ? <dl className="agentic-inline-review">{question.rows.map((row, index) => <div key={index}><dt>{row.label}</dt><dd>{inlineReviewText(row.value)}</dd></div>)}</dl> : undefined}
    composer={simple ? undefined : ({ locked }) => <form className="agentic-chat-composer" aria-label="Answer the current question" onSubmit={event => { event.preventDefault(); if (!locked) answer(value) }}>
      <div className="agentic-chat-answer">{!question ? <span>{busy ? status : 'Return to the conversation to continue with the saved records.'}</span>
        : question.kind === 'multi' ? <Select mode="multiple" aria-label={question.title} disabled={locked} showSearch optionFilterProp="label" value={Array.isArray(value) ? value as Array<string | number> : []} options={question.choices} onChange={setValue} placeholder="Select the records to review" />
          : question.kind === 'number' ? <>
            <Input type="number" inputMode={question.precision === 0 ? 'numeric' : 'decimal'} aria-label={question.title} aria-invalid={Boolean(inlineQuestionProblem(question, value))} disabled={locked}
              value={numberRaw} min={question.min} max={question.max} step={question.precision === undefined ? 'any' : 10 ** -question.precision} required={question.required !== false}
              onChange={event => { const raw = event.target.value; updateNumber(raw === '' ? null : /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw) && Number.isFinite(Number(raw)) ? Number(raw) : raw, raw) }} />
            <small className="agentic-chat-number-help">{question.min !== undefined && question.max !== undefined ? `Allowed: ${question.min}–${question.max}` : question.min !== undefined ? `Minimum: ${question.min}` : question.max !== undefined ? `Maximum: ${question.max}` : 'Enter a number'}{question.precision === 0 ? ' · Whole numbers only' : question.precision !== undefined ? ` · Up to ${question.precision} decimal places` : ''}</small>
          </>
            : question.kind === 'file' ? <label className="agentic-inline-file">Choose {question.multiple ? 'files' : 'a file'}<input aria-label={question.title} type="file" accept={question.accept} multiple={question.multiple} disabled={locked} onChange={event => {
              if (resolver.current?.id !== question.id) return
              const selected = question.multiple ? Array.from(event.target.files || []) : event.target.files?.[0] || null
              setValue(selected); setProblem(inlineQuestionProblem(question, selected))
            }} />{Boolean(value) && <small>{inlineAnswerText(value, question)}</small>}</label>
              : question.kind === 'date' || question.kind === 'datetime' ? <Input aria-label={question.title} type={question.kind === 'date' ? 'date' : 'datetime-local'} disabled={locked} value={typeof value === 'string' ? value : ''} onChange={event => setValue(event.target.value)} />
                : <Input.TextArea aria-label={question.title} disabled={locked} value={typeof value === 'string' ? value : ''} maxLength={question.maxLength} autoSize={{ minRows: 1, maxRows: 5 }} onChange={event => setValue(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (!locked) answer(value) } }} />}
      </div>
      {question && <Button type="primary" htmlType="submit" icon={<SendOutlined />} disabled={locked || !valid}>Send</Button>}
      {question?.required === false && <Button disabled={locked} onClick={() => answer(question.kind === 'multi' || question.multiple ? [] : question.kind === 'file' || question.kind === 'number' ? null : '')}>Skip</Button>}
      <Button type="text" disabled={busy} onClick={cancel}>Pause</Button>
    </form>} />
}
