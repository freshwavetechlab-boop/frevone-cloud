import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Button, Input, Select } from 'antd'
import { ArrowDownOutlined, CheckOutlined, ReloadOutlined, RobotOutlined, SendOutlined } from '@ant-design/icons'
import './AgenticChat.css'
import type { InlineQuestionGuidance } from './inlineQuestionGuidance'

export type AgenticChatMessage = { id: string; role: 'assistant' | 'user'; text: string; tone?: 'info' | 'success' | 'error' }
export type AgenticChatQuestion = {
  id: string; title: string; description?: string
  choices?: Array<{ value: string | number; label: string; description?: string; recommended?: boolean }>
  input?: 'select' | 'text'; initialValue?: string | number; placeholder?: string; submitLabel?: string; maximumLength?: number
}
export type AgenticChatProps = {
  messages: AgenticChatMessage[]; question?: AgenticChatQuestion | null; busy?: boolean; status?: string; error?: string
  onAnswer: (value: string | number) => void; onRetry?: () => void; onCancel?: () => void; children?: ReactNode
  questionContent?: ReactNode
  guidance?: InlineQuestionGuidance
  onSuggestion?: (value: string | number | Array<string | number>) => void
  composer?: (state: { locked: boolean; animating: boolean }) => ReactNode
}

/** A question is supplied by the owning workflow; this component never invents one. */
export default function AgenticChat({ messages, question, busy = false, status = '', error = '', onAnswer, onRetry, onCancel, children, questionContent, composer, guidance, onSuggestion }: AgenticChatProps) {
  const id = useId(), transcript = useRef<HTMLDivElement>(null), pinned = useRef(true)
  const seen = useRef(new Set<string>()), submitted = useRef('')
  const currentQuestion = useRef(question); currentQuestion.current = question
  const typingTimer = useRef<number | null>(null)
  const [atBottom, setAtBottom] = useState(true), [validation, setValidation] = useState('')
  const [answer, setAnswer] = useState<{ id: string; value?: string | number }>({ id: '' })
  const [sentId, setSentId] = useState('')
  const [selectOpen, setSelectOpen] = useState(false)
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches))
  const [typing, setTyping] = useState<{ id: string; count: number }>({ id: '', count: 0 })
  const isText = question?.input === 'text'
  const choices = question?.choices || []
  const maximumLength = Math.max(1, Math.min(question?.maximumLength || 1000, 10000))
  const initialValue = isText ? String(question?.initialValue ?? '') : choices.find(choice => choice.value === question?.initialValue)?.value
  const value = answer.id === question?.id ? answer.value : initialValue
  const valid = isText ? typeof value === 'string' && value.trim().length > 0 && value.length <= maximumLength
    : choices.some(choice => choice.value === value)
  const visibleCount = typing.id === question?.id ? typing.count : reduced || question && seen.current.has(question.id) ? question?.title.length || 0 : 0
  const animating = Boolean(question && visibleCount < question.title.length && !reduced)
  const locked = busy || sentId === question?.id || animating
  const shownTitle = animating ? question!.title.slice(0, visibleCount) : question?.title || ''
  const questionLabel = `${id}-question`, descriptionId = `${id}-description`, errorId = `${id}-error`

  useEffect(() => {
    const media = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : undefined
    if (!media) return
    const change = () => setReduced(media.matches)
    media.addEventListener?.('change', change)
    return () => media.removeEventListener?.('change', change)
  }, [])
  useEffect(() => {
    submitted.current = ''; setSentId(''); setValidation('')
    if (!question) return
    if (reduced || seen.current.has(question.id)) { setTyping({ id: question.id, count: question.title.length }); return }
    seen.current.add(question.id)
    setTyping({ id: question.id, count: 0 })
    const duration = Math.min(800, Math.max(240, question.title.length * 12)), start = Date.now()
    const timer = window.setInterval(() => {
      const fraction = Math.min(1, (Date.now() - start) / duration)
      setTyping({ id: question.id, count: Math.ceil(question.title.length * fraction) })
      if (fraction === 1) { window.clearInterval(timer); if (typingTimer.current === timer) typingTimer.current = null }
    }, 32)
    typingTimer.current = timer
    return () => { window.clearInterval(timer); if (typingTimer.current === timer) typingTimer.current = null }
  }, [question?.id, question?.title, reduced]) // A late label/options refresh never retypes a question already shown.
  useEffect(() => { if (error) { submitted.current = ''; setSentId('') } }, [error])
  useEffect(() => {
    const node = transcript.current
    if (node && pinned.current) node.scrollTop = node.scrollHeight
  }, [messages, question?.id, typing.count, status, error, validation, children])

  const change = (next: string | number | undefined) => {
    if (!question || locked || currentQuestion.current?.id !== question.id) return
    setAnswer({ id: question.id, value: next }); setValidation('')
  }
  const finishTyping = () => {
    if (typingTimer.current !== null) { window.clearInterval(typingTimer.current); typingTimer.current = null }
    if (question) setTyping({ id: question.id, count: question.title.length })
  }
  const send = () => {
    if (!question || locked || submitted.current === question.id) return
    if (!valid) { setValidation(isText ? `Enter an answer of up to ${maximumLength} characters.` : 'Choose one of the available options.'); return }
    submitted.current = question.id; setSentId(question.id); setValidation('')
    finishTyping()
    try { onAnswer(isText ? String(value).trim() : value!) }
    catch (problem) { submitted.current = ''; setSentId(''); setValidation(problem instanceof Error ? problem.message : 'The answer could not be submitted. Please retry.') }
  }
  const jumpToLatest = () => {
    pinned.current = true; setAtBottom(true)
    const node = transcript.current
    node?.scrollTo({ top: node.scrollHeight, behavior: reduced ? 'auto' : 'smooth' })
  }

  return <section className="agentic-chat" aria-label="Guided conversation">
    <div className="agentic-chat-transcript" ref={transcript} role="log" aria-label="Conversation" aria-live="polite" aria-relevant="additions" onScroll={() => {
      const node = transcript.current
      if (!node) return
      const nearBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 56
      pinned.current = nearBottom; setAtBottom(nearBottom)
    }}>
      {messages.map(message => <article key={message.id} className={`agentic-chat-message is-${message.role}${message.tone ? ` tone-${message.tone}` : ''}`}>
        <span className="agentic-chat-speaker">{message.role === 'assistant' ? <><RobotOutlined aria-hidden /> Assistant</> : 'You'}</span>
        <p>{message.text}</p>
      </article>)}
      {children && <div className="agentic-chat-context">{children}</div>}
      {question && <article key={question.id} className="agentic-chat-message is-assistant agentic-chat-current" data-testid="agentic-chat-current-question">
        <span className="agentic-chat-speaker"><RobotOutlined aria-hidden /> Assistant</span>
        <h3 id={questionLabel} className="agentic-chat-sr-only">{question.title}</h3>
        <p className="agentic-chat-question-text" aria-hidden="true">{shownTitle}{animating && <span className="agentic-chat-caret" />}</p>
        {question.description && <p id={descriptionId} className="agentic-chat-description">{question.description}</p>}
        {guidance && <aside className="agentic-question-guidance" aria-label="Answer guidance">
          <span className="agentic-guidance-label">Suggested guidance</span>
          <p className="agentic-guidance-hint">{guidance.hint}</p>
          {guidance.examples.length > 0 && <div className="agentic-guidance-examples">{guidance.examples.slice(0, 2).map((example, index) => <p key={index}><span>Example: </span>{example}</p>)}</div>}
          {guidance.suggestions.length > 0 && <div className="agentic-guidance-suggestions" role="group" aria-label="Suggested answers">{guidance.suggestions.map((suggestion, index) => <button type="button" className="agentic-guidance-suggestion" key={index} disabled={locked} title={Array.isArray(suggestion.value) ? suggestion.label : String(suggestion.value)} onClick={() => {
            if (locked || currentQuestion.current?.id !== question.id) return
            if (onSuggestion) onSuggestion(suggestion.value)
            else if (typeof suggestion.value === 'string' || typeof suggestion.value === 'number') change(suggestion.value)
          }}>{suggestion.label}</button>)}</div>}
        </aside>}
        {questionContent}
        {animating && <button className="agentic-chat-show-now" type="button" onClick={finishTyping}>Show full message</button>}
        {!isText && choices.length <= 4 && choices.length > 0 && <div className="agentic-chat-choices" role="group" aria-labelledby={questionLabel}>
          {choices.map((choice, index) => <button key={`${typeof choice.value}:${choice.value}:${index}`} type="button" className={`agentic-chat-chip${value === choice.value ? ' is-selected' : ''}`} aria-pressed={value === choice.value} disabled={locked} onClick={() => change(choice.value)}>
            <span>{value === choice.value && <CheckOutlined aria-hidden />}{choice.label}{choice.recommended && <small>Suggested</small>}</span>
            {choice.description && <span className="agentic-chat-chip-description">{choice.description}</span>}
          </button>)}
        </div>}
      </article>}
      {(busy || status) && <div className="agentic-chat-status" role="status">{busy && <span className="agentic-chat-working" aria-hidden><i /><i /><i /></span>}{status || 'Working…'}</div>}
      {error && <div className="agentic-chat-error" role="alert"><p>{error}</p>{onRetry && <Button size="small" icon={<ReloadOutlined />} disabled={busy} onClick={() => { submitted.current = ''; setSentId(''); onRetry() }}>Retry</Button>}</div>}
    </div>
    {!atBottom && <Button className="agentic-chat-latest" size="small" icon={<ArrowDownOutlined />} onClick={jumpToLatest}>Latest message</Button>}
    {composer ? composer({ locked, animating }) : <form className="agentic-chat-composer" onSubmit={event => { event.preventDefault(); send() }} aria-label="Answer the current question">
      {question ? <>
        <div className="agentic-chat-answer">
          {isText ? <Input.TextArea aria-labelledby={questionLabel} aria-describedby={[question.description ? descriptionId : '', validation ? errorId : ''].filter(Boolean).join(' ') || undefined} placeholder={question.placeholder || 'Type your answer…'} autoSize={{ minRows: 1, maxRows: 4 }} value={String(value ?? '')} maxLength={maximumLength} disabled={locked} onChange={event => change(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send() } }} />
            : choices.length > 4 ? <Select aria-labelledby={questionLabel} aria-describedby={validation ? errorId : undefined} aria-label={question.title} showSearch optionFilterProp="label" placeholder={question.placeholder || 'Search and choose an answer'} value={choices.some(choice => choice.value === value) ? value : undefined} options={choices.map(choice => ({ value: choice.value, label: choice.label, title: choice.description || choice.label }))} disabled={locked} onChange={change} onDropdownVisibleChange={setSelectOpen} onInputKeyDown={event => { if (event.key === 'Enter' && valid && !selectOpen && !event.nativeEvent.isComposing) { event.preventDefault(); send() } }} />
              : <span className="agentic-chat-answer-summary">{choices.find(choice => choice.value === value)?.label || (choices.length ? 'Choose an option above' : 'Waiting for available options…')}</span>}
          {validation && <span id={errorId} className="agentic-chat-validation" role="alert">{validation}</span>}
        </div>
        <Button className="agentic-chat-send" type="primary" htmlType="submit" icon={<SendOutlined />} disabled={!valid || locked} aria-label={question.submitLabel || 'Send answer'}>{question.submitLabel || 'Send'}</Button>
      </> : <p className="agentic-chat-composer-status">{busy ? 'Working on your last answer…' : 'The next question will appear here.'}</p>}
      {onCancel && <Button className="agentic-chat-cancel" type="text" disabled={busy} onClick={onCancel}>Cancel</Button>}
    </form>}
  </section>
}
