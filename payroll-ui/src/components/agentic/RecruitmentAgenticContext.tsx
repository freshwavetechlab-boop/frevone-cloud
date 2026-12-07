import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Tag } from 'antd'
import { RobotOutlined } from '@ant-design/icons'
import { useRegisterAgenticAction } from './AgenticModeProvider'
import { useClientAssistantPolicy } from '../../hooks/useClientAssistantPolicy'
import { PageHeaderPortal } from '../layout/AppPageHeader'
import { useSessionPreference } from '../../hooks/useRecruitmentPreferences'
import { availableRecruitmentAgenticTasks, mergeRecruitmentAgenticContext, recruitmentAgenticContext,
  recruitmentAgenticTasks, type RecruitmentAgenticContext, type RecruitmentAgenticTaskId } from '../../utils/recruitmentAgentic'
import './RecruitmentAgenticContext.css'
import { notifyRecruitmentChanged } from '../../hooks/useRecruitmentRefresh'
import RecruitmentAgenticConversation from './RecruitmentAgenticConversation'
import type { AuthUser } from '../../types/payroll'
import type { InlineWorkflowResult } from './inlineWorkflow'

export type { RecruitmentAgenticContext, RecruitmentAgenticTaskId } from '../../utils/recruitmentAgentic'
type ChoiceValue = string | number
type Choice = { title: string; description?: string; choices: Array<{ value: ChoiceValue; label: string; description?: string }>; initialValue?: ChoiceValue }
type Attempt = { token: number; id: RecruitmentAgenticTaskId; context: RecruitmentAgenticContext; claimed: boolean }
type TaskOptions = { id: RecruitmentAgenticTaskId; clientId: number; ready?: boolean; enabled?: boolean; run: (context: RecruitmentAgenticContext) => void | Promise<void> }
type CompletionOptions = { suggestNext?: boolean }
type Registry = {
  attempt: Attempt | null
  claim: (id: RecruitmentAgenticTaskId, clientId: number, token: number) => boolean
  complete: (token: number, message: string, patch?: Partial<RecruitmentAgenticContext>, options?: CompletionOptions) => void
  cancel: (token: number) => void
  choose: (token: number, choice: Choice) => Promise<ChoiceValue | null>
  fail: (token: number, error: unknown) => void
}
const Context = createContext<Registry | null>(null)

/** UI orchestration only. Adapters own their existing permissions, parsers and save APIs. */
export function useRecruitmentAgenticTask({ id, clientId, ready = true, enabled = true, run }: TaskOptions) {
  const registry = useContext(Context)
  const callback = useRef(run)
  callback.current = run
  const attempt = registry?.attempt
  const active = Boolean(enabled && attempt?.id === id && attempt.context.clientId === clientId)
  const token = active ? attempt!.token : 0
  const claim = registry?.claim, fail = registry?.fail
  useEffect(() => {
    if (!active || !ready || !token || !attempt || !claim?.(id, clientId, token)) return
    Promise.resolve().then(() => callback.current(attempt.context)).catch(error => fail?.(token, error))
  }, [active, ready, token, id, clientId, claim, fail, attempt])
  return {
    active,
    context: active ? attempt!.context : recruitmentAgenticContext(clientId),
    complete: (message: string, patch?: Partial<RecruitmentAgenticContext>, options?: CompletionOptions) => { if (token) registry?.complete(token, message, patch, options) },
    cancel: () => { if (token) registry?.cancel(token) },
    choose: (choice: Choice): Promise<ChoiceValue | null> => token && registry ? registry.choose(token, choice) : Promise.resolve(null),
  }
}

type Props = { children: ReactNode; clientId: number; clients: Array<{ id: number; name: string; code?: string }>; permissions: readonly string[];
  scope: string; historyScope?: string; user?: AuthUser; allowGlobalTalent?: boolean; onClientChange: (id: number) => void; onNavigate?: (path: string, start: () => boolean) => void }
export type RecruitmentInlineTask = { id: RecruitmentAgenticTaskId; sessionId: string; context: RecruitmentAgenticContext; suspended?: boolean; recordLabel?: string }
export type RecruitmentChatHistory = { id: string; title: string; updatedAt: string }
function legacyPreference<T>(key: string, fallback: T): T {
  try { const value = JSON.parse(localStorage.getItem(key) ?? sessionStorage.getItem(key) ?? 'null'); return value !== null && typeof value === typeof fallback && Array.isArray(value) === Array.isArray(fallback) ? value : fallback } catch { return fallback }
}
type Receipt = { id?: string; task: RecruitmentAgenticTaskId; message: string; suggestNext?: boolean }
function validReceipt(value: unknown): value is Receipt {
  if (!value || typeof value !== 'object') return false
  const row = value as Partial<Receipt>
  return typeof row.message === 'string' && row.message.length <= 1000 && recruitmentAgenticTasks.some(task => task.id === row.task)
    && (row.suggestNext === undefined || typeof row.suggestNext === 'boolean')
}
export function RecruitmentAgenticProvider({ children, clientId, clients, permissions, scope, historyScope, user, allowGlobalTalent = true, onClientChange }: Props) {
  const assistantPolicy = useClientAssistantPolicy(clientId)
  const [open, setOpen] = useState(false), [attempt, setAttempt] = useState<Attempt | null>(null)
  const conversationOwner = historyScope || (user?.id ? String(user.id) : scope)
  const historyKey = `recruitment.agentic-history:${conversationOwner}:${clientId}`
  const [savedHistory, setHistory] = useSessionPreference<RecruitmentChatHistory[]>(`${historyKey}:index`, [{ id: 'main', title: 'Current conversation', updatedAt: new Date().toISOString() }], 'local')
  const history = savedHistory.filter(row => row && typeof row.id === 'string' && typeof row.title === 'string' && typeof row.updatedAt === 'string').slice(-50)
  const [savedConversationId, setConversationId] = useSessionPreference(`${historyKey}:active`, 'main', 'local')
  const conversationId = history.some(row => row.id === savedConversationId) ? savedConversationId : history[0]?.id || 'main'
  const preferenceKey = `recruitment.agentic:${conversationOwner}:${clientId}:${conversationId}`
  const [storedTask, setInlineTask] = useSessionPreference<RecruitmentInlineTask | null>(`${preferenceKey}:task`, null, 'local')
  const inlineTask = storedTask && typeof storedTask.sessionId === 'string' && storedTask.context?.clientId === clientId && recruitmentAgenticTasks.some(row => row.id === storedTask.id) ? storedTask : null
  const [storedPausedTasks, setPausedTasks] = useSessionPreference<RecruitmentInlineTask[]>(`${preferenceKey}:paused-tasks`, [], 'local')
  const pausedTasks = storedPausedTasks.filter(row => row && typeof row.sessionId === 'string' && row.context?.clientId === clientId && availableRecruitmentAgenticTasks(permissions).some(task => task.id === row.id)).slice(-30)
  const oldPreferenceKey = `recruitment.agentic:${scope}:${clientId}`
  const [savedContext, setContext] = useSessionPreference<RecruitmentAgenticContext>(`${preferenceKey}:context`, conversationId === 'main' ? legacyPreference(`${oldPreferenceKey}:context`, { clientId }) : { clientId }, 'local')
  const context = recruitmentAgenticContext(clientId, savedContext)
  const [savedReceipts, setReceipts] = useSessionPreference<Receipt[]>(`${preferenceKey}:receipts`, conversationId === 'main' ? legacyPreference(`${oldPreferenceKey}:receipts`, []) : [], 'local')
  const receipts = savedReceipts.filter(validReceipt).slice(-30)
  const [error, setError] = useState('')
  const [choice, setChoice] = useState<Choice | null>(null), [failedTask, setFailedTask] = useState<RecruitmentAgenticTaskId | null>(null)
  const sequence = useRef(0), current = useRef<Attempt | null>(null)
  const resolver = useRef<((value: ChoiceValue | null) => void) | null>(null)
  const available = useMemo(() => assistantPolicy.agenticModeEnabled ? availableRecruitmentAgenticTasks(permissions).filter(item => (assistantPolicy.pipelineAgentEnabled || item.id !== 'pipeline-setup') && (allowGlobalTalent || !['bulk-resume-bank', 'bulk-ats'].includes(item.id))) : [], [permissions, allowGlobalTalent, assistantPolicy.agenticModeEnabled, assistantPolicy.pipelineAgentEnabled])
  const closeChoice = useCallback((value: ChoiceValue | null = null) => {
    const resolve = resolver.current; resolver.current = null; setChoice(null); resolve?.(value)
  }, [])
  useEffect(() => {
    ++sequence.current; current.current = null; setAttempt(null); closeChoice()
    setError(''); setFailedTask(null)
    return () => { ++sequence.current; current.current = null; resolver.current?.(null); resolver.current = null }
  }, [clientId, scope, conversationId, closeChoice, assistantPolicy.agenticModeEnabled, assistantPolicy.pipelineAgentEnabled])
  const cancel = useCallback((token: number) => {
    if (current.current?.token !== token) return
    current.current = null; setAttempt(null); closeChoice(); setOpen(true)
  }, [closeChoice])
  const claim = useCallback((id: RecruitmentAgenticTaskId, targetClient: number, token: number) => {
    const pending = current.current
    if (!pending || pending.claimed || pending.token !== token || pending.id !== id || pending.context.clientId !== targetClient) return false
    pending.claimed = true
    setError(''); setOpen(false)
    setAttempt({ ...pending })
    return true
  }, [])
  const fail = useCallback((token: number, problem: unknown) => {
    if (current.current?.token !== token) return
    setFailedTask(current.current.id)
    current.current = null; setAttempt(null); closeChoice(); setError(problem instanceof Error ? problem.message : 'This action could not finish. Review its latest status before retrying.'); setOpen(true)
  }, [closeChoice])
  const complete = useCallback((token: number, text: string, patch: Partial<RecruitmentAgenticContext> = {}, options: CompletionOptions = {}) => {
    const pending = current.current
    if (!pending || pending.token !== token || patch.clientId && patch.clientId !== pending.context.clientId) return
    setContext(mergeRecruitmentAgenticContext(pending.context, patch))
    setReceipts(previous => [...previous.filter(validReceipt), { id: `${Date.now()}:${token}`, task: pending.id, message: text.slice(0, 1000), ...options }].slice(-30))
    current.current = null; setAttempt(null); closeChoice(); setError(''); setOpen(true)
  }, [closeChoice, setContext, setReceipts])
  const choose = useCallback((token: number, question: Choice): Promise<ChoiceValue | null> => {
    if (current.current?.token !== token) return Promise.resolve(null)
    closeChoice()
    if (!question.choices.length) { fail(token, new Error('No eligible records are available for this step. Complete its prerequisites or choose another step.')); return Promise.resolve(null) }
    setChoice(question); setOpen(true)
    return new Promise(resolve => { resolver.current = resolve })
  }, [closeChoice, fail])
  const registry = useMemo(() => ({ attempt, claim, complete, cancel, choose, fail }), [attempt, claim, complete, cancel, choose, fail])
  const start = (taskId: RecruitmentAgenticTaskId, patch: Partial<RecruitmentAgenticContext> = {}) => {
    if (!clientId || current.current || inlineTask && available.some(task => task.id === inlineTask.id) || !available.some(task => task.id === taskId)) return
    const next = mergeRecruitmentAgenticContext(context, patch)
    setContext(next); setError(''); setFailedTask(null); setOpen(true)
    setInlineTask({ id: taskId, sessionId: `${scope}:${clientId}:${Date.now()}:${++sequence.current}`, context: next })
    setHistory(previous => previous.map(row => row.id === conversationId ? { ...row, title: recruitmentAgenticTasks.find(item => item.id === taskId)?.title || row.title, updatedAt: new Date().toISOString() } : row))
  }
  const finishInline = (result: InlineWorkflowResult) => {
    if (!inlineTask || inlineTask.context.clientId !== clientId) return
    setContext(mergeRecruitmentAgenticContext(inlineTask.context, result.patch || {}))
    setReceipts(previous => [...previous.filter(validReceipt), { id: `${Date.now()}:${inlineTask.sessionId}`, task: inlineTask.id, message: result.message.slice(0, 1000), suggestNext: !result.pending }].slice(-30))
    setInlineTask(result.resumeDraft ? { ...inlineTask, suspended: true } : null); setOpen(true)
    notifyRecruitmentChanged({ clientId, taskId: inlineTask.id })
  }
  useEffect(() => {
    if (!attempt || attempt.claimed) return
    const timer = window.setTimeout(() => { if (current.current?.token === attempt.token && !current.current.claimed) setOpen(true) }, 20000)
    return () => window.clearTimeout(timer)
  }, [attempt])
  useRegisterAgenticAction(available.length ? { id: 'recruitment-full-journey', primary: true, title: 'Talent Acquisition · guided journey', description: 'Continue hiring one question at a time.', run: () => setOpen(true) } : null)
  const task = recruitmentAgenticTasks.find(item => item.id === attempt?.id)
  const client = clients.find(item => item.id === clientId)
  const selectConversation = (id: string) => { if (history.some(row => row.id === id)) { setConversationId(id); setOpen(true) } }
  const newConversation = () => {
    const id = `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    setHistory(previous => [...previous, { id, title: 'New conversation', updatedAt: new Date().toISOString() }].slice(-50)); setConversationId(id); setOpen(true)
  }
  const parkTask = (recordLabel?: string) => {
    if (inlineTask) setPausedTasks(previous => [...previous.filter(row => row.sessionId !== inlineTask.sessionId), { ...inlineTask, suspended: true, recordLabel: recordLabel || inlineTask.recordLabel }].slice(-30))
    setInlineTask(null)
  }
  const resumePausedTask = (sessionId: string) => {
    const saved = pausedTasks.find(row => row.sessionId === sessionId)
    if (!saved || inlineTask && !inlineTask.suspended) return
    setPausedTasks(previous => [...previous.filter(row => row.sessionId !== sessionId && row.sessionId !== inlineTask?.sessionId), ...(inlineTask ? [{ ...inlineTask, suspended: true }] : [])].slice(-30))
    setContext(recruitmentAgenticContext(clientId, saved.context)); setInlineTask({ ...saved, suspended: false }); setOpen(true)
  }
  return <Context.Provider value={registry}>{children}
    {attempt && !open && <PageHeaderPortal slot="recruitment-page-controls"><Tag color="purple" icon={<RobotOutlined />} aria-live="polite">Agent · {task?.title}</Tag></PageHeaderPortal>}
    {assistantPolicy.agenticModeEnabled && <RecruitmentAgenticConversation key={`${conversationOwner}:${clientId}:${conversationId}`} open={open && assistantPolicy.agenticModeEnabled} clientId={clientId} clientName={client?.name || ''} clients={clients} scope={conversationOwner} legacyScope={scope} conversationId={conversationId} history={history} onNewConversation={newConversation} onSelectConversation={selectConversation} permissions={permissions}
      context={context} available={available} attempt={attempt} choice={choice} latestReceipt={receipts.at(-1)} error={error} retryTask={failedTask}
      inlineTask={inlineTask && available.some(row => row.id === inlineTask.id) ? inlineTask : null} pausedTasks={pausedTasks} onResumePausedTask={resumePausedTask} user={user} onInlineDone={finishInline} onInlineCancel={() => setInlineTask(previous => previous ? { ...previous, suspended: true } : null)} onResumeTask={() => setInlineTask(previous => previous ? { ...previous, suspended: false } : null)} onExitTask={parkTask}
      onStart={start} onPatch={patch => { setContext(previous => mergeRecruitmentAgenticContext(previous, patch)); setInlineTask(previous => previous ? { ...previous, context: mergeRecruitmentAgenticContext(previous.context, patch) } : previous) }} onClientChange={onClientChange}
      onClose={() => setOpen(false)} onCancelTask={() => { if (attempt) cancel(attempt.token) }} onAnswerChoice={value => { if (!choice?.choices.some(item => item.value === value)) return; setOpen(false); closeChoice(value) }} />}
  </Context.Provider>
}
