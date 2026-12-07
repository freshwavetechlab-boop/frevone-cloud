import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Alert, Button, Drawer, Input, Tag } from 'antd'
import { HistoryOutlined, PlusOutlined, RobotOutlined, SendOutlined } from '@ant-design/icons'
import { useAuthSession } from '../AuthGate'
import { useClientAssistantPolicy } from '../../hooks/useClientAssistantPolicy'
import { useRegisterAgenticAction } from './AgenticModeProvider'
import { useRecoverableAgenticPreference, type AgenticRecoveryStatus } from '../../hooks/useRecoverableAgenticPreference'
import { getClientsResult } from '../../services/payrollService'
import { getPayrollJourneySnapshot, type PayrollJourneySnapshot } from '../../services/payrollAgenticService'
import { availablePayrollTasks, payrollJourneyKey, payrollMonth, payrollTask, type PayrollAgenticTaskId, type PayrollJourneyContext, type PayrollToolReceipt, type PayrollToolRequest } from '../../utils/payrollAgentic'
import type { Client } from '../../types/payroll'
import AgenticChat, { type AgenticChatMessage, type AgenticChatQuestion } from './AgenticChat'
import InlineWorkflow from './InlineRecruitmentWorkflow'
import { PayrollPageContext, type PayrollPageScope } from './PayrollAgenticBridge'
import PayrollNativeTool from './PayrollNativeTool'
import { runPayrollWorkflow } from './workflows/payrollWorkflow'
import type { InlineWorkflowContext, InlineWorkflowResult } from './inlineWorkflow'
import { guidanceForInlineQuestion } from './inlineQuestionGuidance'
import { clientChoice, ClientOptionLabel } from '../ClientOption'
import './RecruitmentAgenticContext.css'
import './PayrollAgentic.css'

type SavedTask = { id: PayrollAgenticTaskId; sessionId: string; params: PayrollJourneyContext; paused?: boolean }
type Tool = { id: number; request: PayrollToolRequest; resolve: (receipt: PayrollToolReceipt) => void }
const validMonth = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-(?:0[1-9]|1[0-2])$/.test(value)
const validHistory = (value: unknown): value is Array<{ id: string; title: string }> => Array.isArray(value) && value.length <= 50
  && value.every(row => row && typeof row.id === 'string' && row.id.length > 0 && typeof row.title === 'string')
const validMessages = (value: unknown): value is AgenticChatMessage[] => Array.isArray(value) && value.length <= 120
  && value.every(row => row && typeof row.id === 'string' && ['assistant', 'user'].includes(row.role) && typeof row.text === 'string'
    && row.text.length <= 6000 && (row.tone === undefined || ['info', 'success', 'error'].includes(row.tone)))
const validSavedTask = (value: unknown): value is SavedTask | null => {
  if (value === null) return true
  if (!value || typeof value !== 'object') return false
  const task = value as SavedTask
  return typeof task.id === 'string' && Boolean(payrollTask(task.id)) && typeof task.sessionId === 'string' && task.sessionId.length > 0
    && Boolean(task.params && Number.isSafeInteger(task.params.clientId) && task.params.clientId > 0 && validMonth(task.params.period))
    && (task.paused === undefined || typeof task.paused === 'boolean')
}
export function PayrollAgenticProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const session = useAuthSession(), user = session?.user, scope = user ? payrollJourneyKey(user) : 'signed-out'
  const [open, setOpen] = useState(false), [clients, setClients] = useState<Client[]>([]), [error, setError] = useState(''), [reload, setReload] = useState(0)
  const [clientsLoading, setClientsLoading] = useState(false), [clientsScope, setClientsScope] = useState(scope)
  const [page, setPage] = useState<PayrollPageScope | null>(null), pageOwner = useRef<symbol | null>(null)
  const [savedClientId, setClientId, clientReady, clientRecovery] = useRecoverableAgenticPreference(`payroll.agentic.client:${scope}`, 0,
    (value): value is number => Number.isSafeInteger(value) && Number(value) >= 0)
  const clientId = user?.clientId || savedClientId
  const assistantPolicy = useClientAssistantPolicy(clientId)
  const register = useCallback((value: PayrollPageScope) => {
    const owner = Symbol(); pageOwner.current = owner; setPage(value)
    return () => { if (pageOwner.current === owner) { pageOwner.current = null; setPage(null) } }
  }, [])
  useEffect(() => { if (clientReady && page?.clientId) setClientId(page.clientId) }, [clientReady, page?.clientId, setClientId])
  useEffect(() => {
    if (!enabled || !user?.isActive) return
    let live = true; setError(''); setClientsLoading(true)
    if (clientsScope !== scope) { setClients([]); setClientsScope(scope) }
    void getClientsResult(true, false, { loader: false, forceRefresh: reload > 0 }).then(result => {
      if (!live) return
      if (!result.ok) { setError(result.error || 'Authorized clients could not be loaded.'); return }
      setClients(result.data.filter(row => row.isActive && (!user.clientId || row.id === user.clientId)))
    }).catch(problem => { if (live) setError(problem instanceof Error ? problem.message : 'Clients could not be loaded.') }).finally(() => { if (live) setClientsLoading(false) })
    return () => { live = false }
  }, [enabled, scope, reload])
  const available = availablePayrollTasks(user)
  useRegisterAgenticAction(enabled && (clientId <= 0 || assistantPolicy.agenticModeEnabled) && available.length ? { id: 'payroll-guided-journey', primary: true, title: 'Payroll · guided journey', description: 'Configure salary, policies, employees and attendance one question at a time.', run: () => setOpen(true) } : null)
  const changeClient = (id: number) => { if (!clientReady || !clients.some(row => row.id === id) || user?.clientId && user.clientId !== id) return; setClientId(id) }
  const visibleClients = clientsScope === scope ? clients : []
  return <PayrollPageContext.Provider value={register}>{children}{enabled && user && (clientId <= 0 || assistantPolicy.agenticModeEnabled) && <PayrollConversation key={scope} open={open} onClose={() => setOpen(false)} user={user} scope={scope} clients={visibleClients} clientsLoading={clientsLoading} clientId={visibleClients.some(row => row.id === clientId) ? clientId : 0} onClient={changeClient} page={page} error={error} onReload={() => setReload(value => value + 1)} clientReady={clientReady} clientRecovery={clientRecovery} />}</PayrollPageContext.Provider>
}
function PayrollConversation({ open, onClose, user, scope, clients, clientsLoading, clientId, onClient, page, error, onReload, clientReady, clientRecovery }: {
  open: boolean; onClose: () => void; user: NonNullable<ReturnType<typeof useAuthSession>>['user']; scope: string; clients: Client[]; clientsLoading: boolean; clientId: number; onClient: (id: number) => void; page: PayrollPageScope | null; error: string; onReload: () => void; clientReady: boolean; clientRecovery: AgenticRecoveryStatus
}) {
  const owner = `payroll.agentic:${scope}:${clientId}`
  const [history, setHistory, historyReady, historyWarning] = useRecoverableAgenticPreference<Array<{ id: string; title: string }>>(`${owner}:chats`, [{ id: 'main', title: 'Payroll journey' }], validHistory)
  const [chatId, setChatId, chatReady, chatWarning] = useRecoverableAgenticPreference(`${owner}:active`, 'main', (value): value is string => typeof value === 'string' && value.length > 0)
  const key = `${owner}:${chatId}`
  const [messages, setMessages, messagesReady, messagesWarning] = useRecoverableAgenticPreference<AgenticChatMessage[]>(`${key}:messages`, [], validMessages)
  const [period, setPeriod, periodReady, periodWarning] = useRecoverableAgenticPreference(`${key}:period`, page?.period || payrollMonth(), validMonth)
  const [task, setTask, taskReady, taskWarning] = useRecoverableAgenticPreference<SavedTask | null>(`${key}:task`, null, validSavedTask)
  const [skipped, setSkipped, skippedReady, skippedWarning] = useRecoverableAgenticPreference<string[]>(`${key}:optional-skipped`, [],
    (value): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string' && Boolean(payrollTask(item))))
  const [phase, setPhase, phaseReady, phaseWarning] = useRecoverableAgenticPreference<'month' | 'journey' | 'steps' | 'client'>(`${key}:phase`, 'journey',
    (value): value is 'month' | 'journey' | 'steps' | 'client' => typeof value === 'string' && ['month', 'journey', 'steps', 'client'].includes(value))
  const recovered = clientReady && historyReady && chatReady && messagesReady && periodReady && taskReady && skippedReady && phaseReady
  const recoveryStates = [clientRecovery, historyWarning, chatWarning, messagesWarning, periodWarning, taskWarning, skippedWarning, phaseWarning]
  const recoveryWarning = recoveryStates.find(state => state.message)?.message
  const restoreFailed = recoveryStates.some(state => state.restoreFailed)
  const taskRestoreBlocked = Boolean(task) && (recoveryStates.some(state => state.conflict) || restoreFailed && !taskWarning.hasCurrentEdits)
  const retryRecovery = () => recoveryStates.filter(state => state.restoreFailed).forEach(state => state.retry())
  const [historyOpen, setHistoryOpen] = useState(false)
  const [snapshot, setSnapshot] = useState<PayrollJourneySnapshot | null>(null), [busy, setBusy] = useState(false), [localError, setLocalError] = useState(''), [revision, setRevision] = useState(0), [turn, setTurn] = useState(0)
  const [tools, setTools] = useState<Tool[]>([]), sequence = useRef(0)
  const toolStack = useRef(tools); toolStack.current = tools
  const available = availablePayrollTasks(user), client = clients.find(row => row.id === clientId)
  const activeTask = recovered && !taskRestoreBlocked && task && task.params?.clientId === clientId && available.some(row => row.id === task.id) ? task : null
  const append = useCallback((role: AgenticChatMessage['role'], text: string, tone?: AgenticChatMessage['tone']) => setMessages(previous => [...previous, { id: `${Date.now()}:${++sequence.current}`, role, text: text.slice(0, 6000), tone }].slice(-120)), [setMessages])
  useEffect(() => {
    setSnapshot(null); setBusy(false); setLocalError(''); setTurn(0)
    for (const tool of toolStack.current) tool.resolve({ checked: false, message: 'The previous client or conversation was closed.' })
    setTools([])
    return () => { for (const tool of toolStack.current) tool.resolve({ checked: false, message: 'The assistant scope was closed.' }) }
  }, [key])
  useEffect(() => {
    if (!recovered || !open || !clientId || activeTask || tools.length) return
    let live = true; setBusy(true); setLocalError('')
    void getPayrollJourneySnapshot({ clientId, period }, available.map(row => row.id), skipped).then(value => { if (live) setSnapshot(value) }).catch(problem => { if (live) setLocalError(problem instanceof Error ? problem.message : 'Saved payroll readiness could not be checked.') }).finally(() => { if (live) setBusy(false) })
    return () => { live = false }
  }, [recovered, open, clientId, period, revision, activeTask?.sessionId, tools.length, key, user.permissions.join('|'), skipped.join('|')])
  const openTool = (request: PayrollToolRequest): Promise<PayrollToolReceipt> => {
    if (!recovered || request.clientId !== clientId || user.clientId && user.clientId !== clientId) return Promise.reject(new Error('The tool does not belong to the current recovered client.'))
    return new Promise(resolve => { const tool = { id: ++sequence.current, request, resolve }; setTools(previous => [...previous, tool]) })
  }
  const closeTool = (tool: Tool, receipt: PayrollToolReceipt) => { setTools(previous => previous.filter(row => row.id !== tool.id)); tool.resolve(receipt); setRevision(value => value + 1); if (page?.clientId === clientId) page.refresh?.() }
  const start = (id: PayrollAgenticTaskId) => {
    if (!recovered || !clientId || activeTask || !available.some(row => row.id === id)) return
    setTask({ id, sessionId: `${key}:${Date.now()}:${++sequence.current}`, params: { clientId, period } })
    setHistory(previous => previous.map(row => row.id === chatId ? { ...row, title: payrollTask(id)!.title } : row))
  }
  const questionId = `${key}:${turn}:${phase}`
  let question: AgenticChatQuestion | null = null
  if (recovered && !activeTask && !tools.length) {
    if (!clientId || phase === 'client') question = { id: questionId + ':client', title: 'Which client should we prepare payroll for?', input: clients.length > 4 ? 'select' : undefined, choices: clients.map(row => ({ value: row.id, label: `${row.name}${row.code ? ` · ${row.code}` : ''}` })) }
    else if (phase === 'month') question = { id: questionId, title: 'Which payroll month should this journey use?', description: 'The same month will be passed to attendance, simulation and payroll review.' }
    else if (!busy && snapshot) {
      question = phase === 'steps' ? { id: questionId, title: 'Which part of payroll would you like to configure or review?', input: 'select', choices: available.map(row => ({ value: `task:${row.id}`, label: row.title })) }
        : { id: questionId, title: snapshot.next ? `Shall we continue with ${payrollTask(snapshot.next)!.title.toLowerCase()}?` : 'Which part of your payroll journey shall we work on?', description: [snapshot.reason, snapshot.facts.join(' · '), ...snapshot.warnings].filter(Boolean).join('\n'), choices: [
          ...(snapshot.next ? [{ value: `task:${snapshot.next}`, label: `Continue · ${payrollTask(snapshot.next)!.title}`, recommended: true }] : []),
          ...(snapshot.optional ? [{ value: 'skip-optional', label: 'Skip this optional setup for now' }] : []),
          ...(page?.task && available.some(row => row.id === page.task) && page.task !== snapshot.next ? [{ value: `task:${page.task}`, label: `Work on this page · ${payrollTask(page.task)!.title}` }] : []),
          { value: 'steps', label: 'Choose another setup or review step' }, { value: 'month', label: `Change payroll month · ${period}` }, ...(!user.clientId ? [{ value: 'client', label: 'Change client' }] : []),
        ] }
    }
  }
  const answer = (value: string | number) => {
    if (!recovered || !question) return
    append('assistant', question.title); append('user', question.choices?.find(row => row.value === value)?.label || String(value)); setTurn(value => value + 1)
    if (!clientId || phase === 'client') { onClient(Number(value)); setPhase('month'); return }
    if (phase === 'month') { if (/^\d{4}-(?:0[1-9]|1[0-2])$/.test(String(value))) { setPeriod(String(value)); setPhase('journey') } return }
    if (value === 'skip-optional' && snapshot?.optional && snapshot.next) { setSkipped(previous => [...new Set([...previous, snapshot.next!])]); return }
    if (String(value).startsWith('task:')) start(String(value).slice(5) as PayrollAgenticTaskId)
    else setPhase(value as typeof phase)
  }
  const done = (result: InlineWorkflowResult) => {
    append('assistant', result.message, result.pending ? 'info' : 'success')
    setTask(previous => result.resumeDraft && previous ? { ...previous, paused: true } : null); setPhase('journey'); setRevision(value => value + 1); if (!result.pending && page?.clientId === clientId) page.refresh?.()
  }
  const newChat = () => { if (!recovered || tools.length) return; const id = `chat:${Date.now()}:${++sequence.current}`; setHistory(previous => [...previous, { id, title: 'New payroll journey' }].slice(-50)); setChatId(id); if (error) onReload() }
  const guidance = question ? guidanceForInlineQuestion({ kind: phase === 'month' ? 'month' : question.input === 'text' ? 'text' : 'choice', title: question.title, choices: question.choices }, { clientName: client?.name, task: 'payroll-journey' }) : undefined
  return <Drawer open={open} onClose={onClose} closable={!tools.length} maskClosable={!tools.length} keyboard={!tools.length} title={<span><RobotOutlined /> Frevo assistant · Payroll journey</span>} className="recruitment-agentic-drawer is-conversation payroll-agentic-drawer" width={tools.length ? 'min(1480px,100vw)' : historyOpen ? 'min(1080px,100vw)' : 'min(820px,100vw)'} extra={<div className="agentic-conversation-actions"><Button size="small" icon={<PlusOutlined />} disabled={!recovered || tools.length > 0} onClick={newChat}>New chat</Button><Button size="small" icon={<HistoryOutlined />} disabled={!recovered || tools.length > 0} onClick={() => setHistoryOpen(value => !value)}>History</Button></div>}>
    <div className={`agentic-conversation-shell${historyOpen ? ' has-history' : ''}`}>
      {historyOpen && <nav className="agentic-conversation-history" aria-label="Payroll conversation history">{history.slice().reverse().map(row => <button key={row.id} type="button" aria-current={row.id === chatId} disabled={!recovered} onClick={() => { if (recovered) { setChatId(row.id); setHistoryOpen(false) } }}>{row.title}</button>)}</nav>}
      <div className="agentic-conversation-main">
        <div className="agentic-current-work">{client ? <ClientOptionLabel choice={clientChoice(client)} selected /> : <strong>Choose client</strong>}<Tag color="purple">{period}</Tag>{activeTask && <Tag>{payrollTask(activeTask.id)?.title}</Tag>}</div>
        {recoveryWarning && <Alert type="warning" showIcon message={recoveryWarning} action={restoreFailed ? <Button size="small" disabled={!recovered} onClick={retryRecovery}>Retry</Button> : undefined} />}
        {tools.map((tool, index) => <div key={tool.id} className="payroll-agentic-tool-layer" style={{ display: index === tools.length - 1 ? 'flex' : 'none' }}><PayrollNativeTool request={tool.request} client={client!} onDone={receipt => closeTool(tool, receipt)} onNested={openTool} /></div>)}
        <div className="payroll-agentic-chat-layer" style={{ display: tools.length ? 'none' : 'flex' }}>
          {recovered && taskRestoreBlocked ? <AgenticChat messages={messages} question={null} onAnswer={answer} composer={() => <div className="agentic-resume-draft"><p>Your saved task is paused until this conversation can be restored.</p><Button type="primary" onClick={retryRecovery}>Retry restore</Button><Button onClick={newChat}>Start another conversation</Button></div>} />
            : activeTask?.paused ? <div className="agentic-resume-draft"><p>Your unfinished task and answers are saved in this conversation.</p><Button type="primary" onClick={() => setTask({ ...activeTask, paused: false })}>Resume draft</Button><Button onClick={newChat}>Start another conversation</Button></div>
            : activeTask ? <InlineWorkflow key={activeTask.sessionId} task={activeTask.id} sessionId={activeTask.sessionId} clientId={clientId} clientName={client?.name} context={{ clientId }} user={user} permissions={user.permissions}
              journalIdentity={{ scope: `payroll:${scope}`, clientId, conversationId: chatId, task: activeTask.id, sessionId: activeTask.sessionId }} messages={messages} append={append}
              runner={(id, ctx: InlineWorkflowContext) => runPayrollWorkflow(id, { ...ctx, payroll: activeTask.params, tool: openTool })}
              onDone={done} onCancel={() => { setTask({ ...activeTask, paused: true }); append('assistant', 'This payroll task is paused. Saved changes and the earlier answers remain available.') }} />
              : <AgenticChat messages={messages} question={question} guidance={guidance ? { ...guidance, suggestions: [] } : undefined} busy={!recovered || busy || clientsLoading} status={!recovered ? 'Restoring your saved conversation…' : clientsLoading ? 'Loading authorized clients…' : busy ? 'Checking saved payroll readiness…' : ''} error={error || localError} onAnswer={answer} onRetry={() => { onReload(); setRevision(value => value + 1) }} onCancel={recovered && phase !== 'journey' && clientId ? () => setPhase('journey') : undefined}
                composer={recovered && phase === 'month' && clientId ? ({ locked }) => <form className="agentic-chat-composer" onSubmit={event => { event.preventDefault(); if (!locked && /^\d{4}-(?:0[1-9]|1[0-2])$/.test(period)) answer(period) }}><Input type="month" aria-label="Payroll journey month" value={period} disabled={locked} onChange={event => setPeriod(event.target.value)} /><Button type="primary" icon={<SendOutlined />} htmlType="submit" disabled={locked || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(period)}>Send</Button></form> : undefined} />}
        </div>
      </div>
    </div>
  </Drawer>
}
