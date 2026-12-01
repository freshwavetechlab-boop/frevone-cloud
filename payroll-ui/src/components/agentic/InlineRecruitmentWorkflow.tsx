import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Input, Select } from 'antd'
import { SendOutlined } from '@ant-design/icons'
import AgenticChat, { type AgenticChatMessage } from './AgenticChat'
import { InlineWorkflowCancelled, inlineAnswerText, inlineInitialValue, inlineQuestionProblem, inlineReviewText, type InlineQuestion, type InlineWorkflowContext, type InlineWorkflowResult } from './inlineWorkflow'
import type { AuthUser } from '../../types/payroll'
import type { RecruitmentAgenticContext, RecruitmentAgenticTaskId } from '../../utils/recruitmentAgentic'
import { mergeRecruitmentAgenticContext } from '../../utils/recruitmentAgentic'
import { guidanceForInlineQuestion } from './inlineQuestionGuidance'
import { createInlineResumeControllerAsync } from './inlineResumeController'
import type { InlineJournalIdentity } from './inlineWorkflowJournal'
import OfferLetterPreview from '../OfferLetterPreview'
import DOMPurify from 'dompurify'
import SalaryFormulaInput from '../SalaryFormulaInput'

type Props = { task: string; sessionId: string; clientId: number; clientName?: string; context: RecruitmentAgenticContext; permissions: readonly string[]; user?: AuthUser;
  runner?: (task: string, context: InlineWorkflowContext) => Promise<InlineWorkflowResult>
  journalIdentity?: InlineJournalIdentity
  messages: AgenticChatMessage[]; append: (role: 'assistant' | 'user', text: string, tone?: 'info' | 'success' | 'error') => void;
  onDone: (result: InlineWorkflowResult) => void; onCancel: () => void; onContext?: (patch: Partial<RecruitmentAgenticContext>) => void }
type InlineRecoveryController = Awaited<ReturnType<typeof createInlineResumeControllerAsync>>

/** Owns one question at a time. Native APIs run inside a workflow, never through navigation. */
export default function InlineRecruitmentWorkflow(props: Props) {
  const [question, setQuestion] = useState<(InlineQuestion & { id: string }) | null>(null)
  const [value, setValue] = useState<unknown>(null), [problem, setProblem] = useState(''), [status, setStatus] = useState('Preparing your next question…')
  const [numberRaw, setNumberRaw] = useState('')
  const [busy, setBusy] = useState(true)
  const [readyDocument, setReadyDocument] = useState('')
  const [persistenceWarning, setPersistenceWarning] = useState('')
  const [retryingSave, setRetryingSave] = useState(false)
  const active = useRef(true), resolver = useRef<{ id: string; resolve: (value: unknown) => void; reject: (error: Error) => void } | null>(null)
  const current = useRef(props); current.current = props
  const sequence = useRef(0), answered = useRef(false)
  const confirmedAnswers = useRef<Array<{ question: InlineQuestion; value: unknown }>>([])
  const recovery = useRef<InlineRecoveryController | null>(null)
  const pendingAnswer = useRef<{ key: string; ordinal: number } | null>(null)
  useEffect(() => {
    let alive = true; active.current = true
    let controller: InlineRecoveryController | null = null
    let controllerStarted = false
    let transientQuestion = false
    let preparingQuestion = false
    let keepDraft = false
    confirmedAnswers.current = []
    const ctx: InlineWorkflowContext = {
      clientId: props.clientId, context: { ...props.context }, permissions: props.permissions, user: props.user,
      alive: () => alive,
      retainDraft: () => { keepDraft = true },
      focus: patch => { if (alive) { ctx.context = mergeRecruitmentAgenticContext(ctx.context, patch); current.current.onContext?.(patch) } },
      status: text => { if (alive) { setStatus(text); setBusy(true) } },
      say: (text, tone) => { if (alive) current.current.append('assistant', text, tone) },
      ask: async <T,>(next: InlineQuestion) => {
        if (!alive) return Promise.reject(new InlineWorkflowCancelled())
        if (resolver.current || preparingQuestion) return Promise.reject(new Error('The previous question must be answered before another question can open. Your earlier answers remain in this conversation.'))
        if (['choice', 'multi'].includes(next.kind) && !next.choices?.length && next.required !== false) return Promise.reject(new Error(`No eligible choices are available for “${next.title}”. Your previous answers remain in this chat; pause this step and check its prerequisite records.`))
        preparingQuestion = true
        let prepared: Awaited<ReturnType<InlineRecoveryController['prepare']>> | undefined
        try { prepared = transientQuestion ? undefined : await controller?.prepare(next) }
        finally { preparingQuestion = false }
        if (!alive) throw new InlineWorkflowCancelled()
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
        const runWhileActive = () => { if (!alive) throw new InlineWorkflowCancelled(); return run() }
        return controller ? controller.operation(label, runWhileActive, options) : runWhileActive()
      },
    }
    const run = async () => {
      // StrictMode may clean up the first effect before its queued launch.
      await Promise.resolve()
      if (!alive) return
      setPersistenceWarning('')
      controller = props.journalIdentity ? await createInlineResumeControllerAsync(localStorage, props.journalIdentity, {
        onPersistenceChange: state => { if (alive) setPersistenceWarning(state.persistence === 'memory' ? state.error || 'This task is available in this tab, but progress could not be saved for reopening.' : '') },
      }) : null
      if (!alive) return
      recovery.current = controller
      const runner = props.runner || (await import('./workflows')).runRecruitmentInlineWorkflow
      if (!alive) return
      controllerStarted = true
      const result = await runner(props.task as RecruitmentAgenticTaskId, ctx)
      if (keepDraft && result.pending) { result.resumeDraft = true; await controller?.retainForRetry() }
      else await controller?.complete()
      if (alive) { setBusy(false); setQuestion(null); current.current.onDone(result) }
    }
    void run().catch(error => {
      if (!alive || error instanceof InlineWorkflowCancelled) return
      setBusy(false); setStatus(''); setProblem(error instanceof Error ? error.message : 'This step could not finish. Your earlier answers are retained in the conversation.')
      setQuestion(null)
    })
    return () => { alive = false; active.current = false; resolver.current?.reject(new InlineWorkflowCancelled()); resolver.current = null; if (controllerStarted) void controller?.pause().catch(() => undefined) }
  }, [props.sessionId]) // A new explicit launch owns a new workflow; renders never replay a write.
  useEffect(() => {
    if (!question || !pendingAnswer.current) return
    const id = question.id
    void recovery.current?.draft(pendingAnswer.current.key, question, value).catch(error => {
      if (active.current && resolver.current?.id === id) setProblem(error instanceof Error ? error.message : 'This draft could not be retained.')
    })
  }, [question, value])
  const answer = async (input: unknown) => {
    if (!question || answered.current || busy || !resolver.current || resolver.current.id !== question.id) return
    if (question.document && ['confirm', 'continue'].includes(String(input)) && readyDocument !== question.document.publicId) { setProblem('Wait for the actual offer PDF to open before confirming it.'); return }
    const error = inlineQuestionProblem(question, input)
    if (error) { setProblem(error); return }
    answered.current = true
    setBusy(true)
    const pending = resolver.current
    try { if (pendingAnswer.current) await recovery.current?.answer(pendingAnswer.current.key, pendingAnswer.current.ordinal, question, input) }
    catch (error) { if (active.current && resolver.current === pending) { answered.current = false; setBusy(false); setProblem(error instanceof Error ? error.message : 'The answer could not be retained.') }; return }
    if (!active.current || resolver.current !== pending) return
    confirmedAnswers.current.push({ question, value: input })
    current.current.append('assistant', question.title)
    current.current.append('user', inlineAnswerText(input, question))
    resolver.current = null; setQuestion(null); setProblem(''); setBusy(true); setStatus('Preparing the next step…'); pending.resolve(input)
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
  const retrySaving = async () => {
    const controller = recovery.current
    if (!controller || retryingSave) return
    setRetryingSave(true)
    try { await controller.retryPersistence() }
    catch { if (active.current && recovery.current === controller) setPersistenceWarning('Progress could not be saved for reopening.') }
    finally { if (active.current && recovery.current === controller) setRetryingSave(false) }
  }
  return <>
    {persistenceWarning && <Alert type="warning" showIcon className="agentic-persistence-warning" message="Keep this tab open"
      description="Your progress is currently held in this tab. You can continue reviewing; retry saving before leaving or applying changes."
      action={<Button size="small" loading={retryingSave} onClick={() => void retrySaving()}>Retry saving</Button>} />}
    <AgenticChat messages={props.messages} question={question ? { id: question.id, title: question.title, description: question.description, choices: simple ? options.map(option => ({ ...option, recommended: question.initialValue === option.value })) : [], initialValue: simple ? question.initialValue as string | number : undefined } : null}
    guidance={guidance ? { ...guidance, suggestions: simple ? [] : guidanceSuggestions } : undefined} onSuggestion={selectSuggestion}
    busy={busy} status={status} error={problem} onAnswer={answer} onCancel={cancel}
    questionContent={question?.kind === 'review' ? <>
      {question.rows?.length ? <dl className="agentic-inline-review">{question.rows.map((row, index) => <div key={index}><dt>{row.label}</dt><dd>{inlineReviewText(row.value)}</dd></div>)}</dl> : null}
      {question.technicalRows?.length ? <details className="agentic-technical-details"><summary>Technical details</summary><pre>{question.technicalRows.map(row => `${row.label}: ${JSON.stringify(row.value, null, 2)}`).join('\n')}</pre></details> : null}
      {question.htmlPreview ? <iframe title="Offer template preview" sandbox="" srcDoc={DOMPurify.sanitize(question.htmlPreview)} style={{ width: '100%', minHeight: 320, border: '1px solid #e9e7fc' }} /> : null}
      {question.document ? <OfferLetterPreview inline publicId={question.document.publicId} title={question.document.title} onReady={(publicId, ready) => setReadyDocument(ready ? publicId : '')} /> : null}
    </> : undefined}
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
              : question.kind === 'formula' ? <SalaryFormulaInput label={question.title} value={typeof value === 'string' ? value : ''} onChange={setValue} values={question.formulaContext?.values || []} includedComponentIds={question.formulaContext?.includedComponentIds || []} excludeComponentId={question.formulaContext?.excludeComponentId} nonNegative={question.formulaContext?.nonNegative} reviewTokens={question.formulaContext ? new Set(question.formulaContext.values.map(row => row.token)) : undefined} disabled={locked} />
              : ['date', 'datetime', 'month', 'time'].includes(question.kind) ? <Input aria-label={question.title} type={question.kind === 'datetime' ? 'datetime-local' : question.kind} disabled={locked} value={typeof value === 'string' ? value : ''} onChange={event => setValue(event.target.value)} />
                : <Input.TextArea aria-label={question.title} disabled={locked} value={typeof value === 'string' ? value : ''} maxLength={question.maxLength} autoSize={{ minRows: 1, maxRows: 5 }} onChange={event => setValue(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (!locked) answer(value) } }} />}
      </div>
      {question && <Button type="primary" htmlType="submit" icon={<SendOutlined />} disabled={locked || !valid}>Send</Button>}
      {question?.required === false && <Button disabled={locked} onClick={() => answer(question.kind === 'multi' || question.multiple ? [] : question.kind === 'file' || question.kind === 'number' ? null : '')}>Skip</Button>}
      <Button type="text" disabled={busy} onClick={cancel}>Pause</Button>
    </form>} />
  </>
}
