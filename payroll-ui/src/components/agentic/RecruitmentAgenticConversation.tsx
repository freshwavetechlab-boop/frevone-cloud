import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Drawer, Tag } from 'antd'
import { CloseOutlined, HistoryOutlined, PlusOutlined, RobotOutlined } from '@ant-design/icons'
import AgenticChat, { type AgenticChatMessage, type AgenticChatQuestion } from './AgenticChat'
import { useSessionPreference } from '../../hooks/useRecruitmentPreferences'
import { loadRecruitmentConversationSnapshot } from '../../services/recruitmentAgenticConversation'
import type { RecruitmentConversationSnapshot } from '../../utils/recruitmentAgenticConversation'
import { matchRecruitmentWorkItems } from '../../utils/recruitmentAgenticConversation'
import { ensureOfferSetupPipeline, getOfferSetupOptions, type OfferSetupOptions } from '../../services/recruitmentOfferSetupService'
import type { RecruitmentAgenticContext, RecruitmentAgenticTaskId } from '../../utils/recruitmentAgentic'
import type { AuthUser } from '../../types/payroll'
import type { RecruitmentChatHistory, RecruitmentInlineTask } from './RecruitmentAgenticContext'
import type { InlineWorkflowResult } from './inlineWorkflow'
import InlineRecruitmentWorkflow from './InlineRecruitmentWorkflow'
import { guidanceForInlineQuestion } from './inlineQuestionGuidance'

type ChoiceValue = string | number
type NativeChoice = { title: string; description?: string; choices: Array<{ value: ChoiceValue; label: string; description?: string }>; initialValue?: ChoiceValue }
type Receipt = { id?: string; task: RecruitmentAgenticTaskId; message: string; suggestNext?: boolean }
type Phase = 'next' | 'process-method' | 'process-pick' | 'process-draft' | 'process-copy' | 'process-name' | 'process-review' | 'unavailable'
  | 'work-search' | 'work-pick'
  | 'existing-stage' | 'job-action' | 'candidate-action' | 'selection-type' | 'interview-action' | 'offer-action' | 'joining-action' | 'bulk-stage' | 'bulk-candidates' | 'bulk-offers' | 'bulk-selection'
type ProcessDraft = { mode: 'Standard' | 'Copy'; name: string; sourcePipelineId?: number; sourceVersionId?: number }
type Props = {
  open: boolean; clientId: number; clientName: string; clients: Array<{ id: number; name: string; code?: string }>; scope: string
  legacyScope?: string; conversationId?: string; history?: RecruitmentChatHistory[]; onNewConversation?: () => void; onSelectConversation?: (id: string) => void; onResumeTask?: () => void; onExitTask?: (recordLabel?: string) => void
  permissions: readonly string[]; context: RecruitmentAgenticContext; available: Array<{ id: RecruitmentAgenticTaskId; title: string }>
  attempt: { token: number; id: RecruitmentAgenticTaskId; claimed: boolean } | null; choice: NativeChoice | null
  latestReceipt?: Receipt; error?: string; retryTask?: RecruitmentAgenticTaskId | null
  inlineTask?: RecruitmentInlineTask | null; user?: AuthUser; onInlineDone?: (result: InlineWorkflowResult) => void; onInlineCancel?: () => void
  pausedTasks?: RecruitmentInlineTask[]; onResumePausedTask?: (sessionId: string) => void
  onStart: (task: RecruitmentAgenticTaskId, patch?: Partial<RecruitmentAgenticContext>) => void; onPatch: (context: Partial<RecruitmentAgenticContext>) => void
  onClientChange: (clientId: number) => void; onAnswerChoice: (value: ChoiceValue) => void; onCancelTask: () => void; onClose: () => void
}
const standardProcess = 'Work Order Intake → Hiring Request and Approval → JD and Publishing → Resume Screening → Stakeholder Review → Interview Coordination → Decision and Offer → Joining Readiness → Hired. Not Selected remains a separate outcome.'
const questionForTask: Partial<Record<RecruitmentAgenticTaskId, string>> = {
  'work-order': 'Do you have the client’s work order or hiring instruction ready?',
  'hiring-request': 'Shall we prepare the hiring request for this client?',
  'hiring-review': 'Shall we review the saved hiring request and submit it?',
  'jd': 'Shall we upload the JD and review what the parser fills in?',
  'jd-approval': 'Shall we review the JD’s approval status?',
  'publish-job': 'Shall we review the approved job and its publishing settings?',
  'resumes': 'Are the candidate resumes ready for upload and review?',
  'screening': 'Shall we review the candidates against the approved JD?',
  'interview': 'Shall we schedule the next eligible candidate interview?',
  'feedback': 'Shall we record or review the interview feedback?',
  'interview-decision': 'Shall we review the interview and record its final decision?',
  'negotiation': 'Shall we review the selected candidate’s agreed terms?',
  'offers': 'Shall we prepare the offer with the agreed compensation and joining date?',
  'offer-release': 'Shall we review the offer letter and email before releasing it?',
  'approvals': 'Shall we review the recruitment approvals assigned to you?',
  'documents': 'Shall we review the candidate’s required documents?',
  'joining': 'Shall we record the candidate’s offer acceptance?',
  'final-offer': 'Shall we review final-offer approval and the signed letter?',
  'onboarding': 'Shall we review the accepted candidate for Employee Master?',
}

/** Predefined questions drive native UI adapters. No model-generated questions or business writes. */
export default function RecruitmentAgenticConversation(props: Props) {
  const conversationId = props.conversationId || 'main'
  const key = `recruitment.agentic-chat:${props.scope}:${props.clientId}:${conversationId}`
  const legacy = <T,>(part: string, fallback: T): T => {
    if (conversationId !== 'main') return fallback
    try { const value = JSON.parse(localStorage.getItem(`recruitment.agentic-chat:${props.legacyScope || props.scope}:${props.clientId}:${part}`) ?? sessionStorage.getItem(`recruitment.agentic-chat:${props.legacyScope || props.scope}:${props.clientId}:${part}`) ?? 'null'); return value !== null && typeof value === typeof fallback && Array.isArray(value) === Array.isArray(fallback) ? value : fallback } catch { return fallback }
  }
  const [savedMessages, setMessages] = useSessionPreference<AgenticChatMessage[]>(`${key}:messages`, legacy('messages', []), 'local')
  const messages = savedMessages.filter(row => row && ['assistant', 'user'].includes(row.role) && typeof row.id === 'string' && typeof row.text === 'string').slice(-70)
  const [turn, setTurn] = useState(0), [phase, setPhase] = useSessionPreference<Phase>(`${key}:phase`, 'next', 'local')
  const phaseRef = useRef(phase); phaseRef.current = phase
  const phaseSetter = useRef(setPhase); phaseSetter.current = setPhase
  const [historyOpen, setHistoryOpen] = useState(false)
  const [recordSearch, setRecordSearch] = useSessionPreference<string>(`${key}:record-search`, '', 'local')
  const [draft, setDraft] = useSessionPreference<ProcessDraft>(`${key}:process`, legacy<ProcessDraft>('process', { mode: 'Standard', name: '' }), 'local')
  const [snapshot, setSnapshot] = useState<RecruitmentConversationSnapshot | null>(null)
  const [copyOptions, setCopyOptions] = useState<OfferSetupOptions | null>(null)
  const [busy, setBusy] = useState(false), [localError, setLocalError] = useState('')
  const [checkedKey, setCheckedKey] = useState('')
  const [seenReceipt, setSeenReceipt] = useSessionPreference<string>(`${key}:receipt`, '', 'local')
  const generation = useRef(0), submitting = useRef(false), latest = useRef(props), retryAnswer = useRef<ChoiceValue | null>(null)
  const checking = useRef<{ key: string; request: number } | null>(null)
  const lastReadAt = useRef(0)
  latest.current = props
  const append = useCallback((role: AgenticChatMessage['role'], text: string, tone?: AgenticChatMessage['tone']) => {
    setMessages(previous => [...previous.filter(row => row && typeof row.text === 'string'), { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, role, text: text.slice(0, 3000), tone }].slice(-70))
  }, [setMessages])
  const canConfigure = props.permissions.some(item => ['settings.manage', 'recruitment.manage', 'recruitment.configuration.manage'].includes(item))
  const readSetup = useCallback(async (force = false) => {
    const current = latest.current
    if (!current.clientId) return
    const checkKey = `${current.scope}:${current.clientId}:${current.latestReceipt?.id || JSON.stringify(current.latestReceipt || null)}`
    if (checking.current?.key === checkKey) return
    const request = ++generation.current
    checking.current = { key: checkKey, request }
    setBusy(true); setLocalError('')
    try {
      const next = await loadRecruitmentConversationSnapshot(current.clientId, current.context, current.permissions, current.user?.id)
      if (generation.current !== request) return
      setSnapshot(next); setCheckedKey(`${current.scope}:${current.clientId}`)
      lastReadAt.current = Date.now()
      if (['work-search', 'work-pick', 'existing-stage'].includes(phaseRef.current)) return
      if (!force && ['process-name', 'process-review', 'process-copy'].includes(phaseRef.current)) {
        if (phaseRef.current === 'process-copy') { const options = await getOfferSetupOptions(current.clientId); if (generation.current === request && options.ok && options.data) setCopyOptions(options.data) }
        return
      }
      const published = next.pipelines.filter(item => item.status === 'Published' && item.versionId)
      const selected = published.find(item => item.id === current.context.pipelineDefinitionId)
      if (next.nextTask && next.nextTask !== 'pipeline-setup') phaseSetter.current('next')
      else if (next.pipelineState === 'unavailable') phaseSetter.current('unavailable')
      else if (!next.pipelines.length || next.pipelineState === 'missing') phaseSetter.current('process-method')
      else if (!published.length) phaseSetter.current('process-draft')
      else if (selected || published.length === 1) {
        const process = selected || published[0]
        latest.current.onPatch({ pipelineDefinitionId: process.id, pipelineVersionId: process.versionId || undefined })
        phaseSetter.current('next')
      } else phaseSetter.current('process-pick')
    } catch (problem) {
      if (generation.current === request) setLocalError(problem instanceof Error ? problem.message : 'I could not check the hiring setup. Your answers are retained; please retry.')
    } finally {
      if (checking.current?.request === request) checking.current = null
      if (generation.current === request) setBusy(false)
    }
  }, [])
  const receiptKey = props.latestReceipt ? JSON.stringify(props.latestReceipt) : ''
  useEffect(() => {
    ++generation.current; checking.current = null; lastReadAt.current = 0; retryAnswer.current = null; setSnapshot(null); setCheckedKey(''); setLocalError(''); setCopyOptions(null); setTurn(0); setBusy(false)
    return () => { ++generation.current }
  }, [key])
  useEffect(() => {
    if (!props.open || !props.clientId || props.attempt || props.inlineTask) return
    const currentKey = `${props.scope}:${props.clientId}`
    if (receiptKey && receiptKey !== seenReceipt) {
      append('assistant', props.latestReceipt!.message, 'success'); setSeenReceipt(receiptKey)
      void readSetup()
    } else if (checkedKey !== currentKey || Date.now() - lastReadAt.current > 15000) void readSetup()
  }, [props.open, props.clientId, props.scope, props.attempt, props.inlineTask, receiptKey, seenReceipt, checkedKey, append, setSeenReceipt, readSetup, props.latestReceipt])

  const taskChoices = (ids: readonly RecruitmentAgenticTaskId[]) => ids.filter(id => props.available.some(item => item.id === id)).map(id => ({ value: `task:${id}`, label: props.available.find(item => item.id === id)!.title }))
  const anyTask = (ids: readonly RecruitmentAgenticTaskId[]) => taskChoices(ids).length > 0
  const published = snapshot?.pipelines.filter(item => item.status === 'Published' && item.versionId) || []
  const process = published.find(item => item.id === props.context.pipelineDefinitionId) || (published.length === 1 ? published[0] : undefined)
  const processPreview = process ? `Your saved process: ${process.name}. ${process.stages.map(item => item.name).join(' → ')}` : ''
  const recommendation = props.latestReceipt?.suggestNext !== false && snapshot?.nextTask && props.available.some(item => item.id === snapshot.nextTask) ? snapshot.nextTask : undefined
  const pendingTask = props.latestReceipt?.suggestNext === false ? props.available.find(item => item.id === props.latestReceipt?.task) : undefined
  const bulkAvailable = props.available.some(item => ['resumes', 'bulk-resume-bank', 'bulk-ats', 'bulk-interviews', 'bulk-candidate-return', 'bulk-offer-import', 'bulk-offer-update', 'bulk-offer-release', 'profile-batches', 'roster-onboarding'].includes(item.id))
  const matches = matchRecruitmentWorkItems(recordSearch, snapshot?.workItems || [])
  const currentRecordLabel = (snapshot?.workItems || []).find(item => item.context.offerId && item.context.offerId === props.context.offerId || item.context.applicationId && item.context.applicationId === props.context.applicationId)?.label
  let question: AgenticChatQuestion | null = null
  if (!props.clientId) question = { id: 'client', title: 'Which client are we hiring for?', input: 'select', choices: props.clients.map(item => ({ value: item.id, label: `${item.name}${item.code ? ` · ${item.code}` : ''}` })) }
  else if (props.choice) question = { id: `native:${props.attempt?.token}:${props.choice.title}`, ...props.choice, input: props.choice.choices.length > 4 ? 'select' : undefined }
  else if (props.attempt) question = props.attempt.claimed ? { id: 'native-review', title: 'The existing review is open. Shall we return to it?', description: 'Finish or cancel that review to continue this conversation.', choices: [{ value: 'return', label: 'Return to review' }] } : null
  else if (!busy && snapshot) {
    if (phase === 'work-search') question = { id: phase, title: 'Which candidate, offer or request would you like to work on?', input: 'text', placeholder: 'For example: Aarav offer, or an offer reference', maximumLength: 200 }
    else if (phase === 'work-pick') question = { id: phase, title: matches.length ? 'Which saved record should we continue?' : 'No matching authorized record was found for this client.', input: matches.length > 4 ? 'select' : undefined, choices: [...matches.map(item => ({ value: `work:${item.key}`, label: item.label, description: props.available.find(task => task.id === item.task)?.title })), { value: 'find', label: 'Search another name or reference' }] }
    else if (phase === 'process-method') question = { id: phase, title: `How should ${props.clientName || 'this client'} handle the complete hiring process?`, description: snapshot.pipelines.length ? 'Review the saved process or prepare another process here in this conversation.' : 'There is no saved hiring process for this client yet. We will set that up first.', choices: canConfigure ? [
      { value: 'standard', label: 'Use the standard hiring process', description: 'Work order, hiring request, JD, candidates, interviews, offer and joining.', recommended: true },
      { value: 'copy', label: 'Copy an existing process' }, { value: 'custom', label: 'Create my own process' },
    ] : [...taskChoices(['hiring-request', 'resumes', 'approvals']), { value: 'retry', label: 'Check the saved setup again' }] }
    else if (phase === 'process-pick') question = { id: phase, title: 'Which saved hiring process should we review?', input: 'select', choices: published.map(item => ({ value: item.id, label: item.name, description: item.stages.map(stage => stage.name).join(' → ') })) }
    else if (phase === 'process-draft') question = { id: phase, title: 'Your hiring process is saved as a draft. Shall we review it?', description: snapshot.pipelines.map(item => `${item.name} · ${item.status}`).join('\n'), choices: canConfigure ? [{ value: 'custom', label: 'Review and publish the saved process', recommended: true }, { value: 'copy', label: 'Copy another process' }] : [{ value: 'existing', label: 'Continue with my existing records' }, { value: 'retry', label: 'Check after the process is published' }] }
    else if (phase === 'process-copy') question = { id: phase, title: 'Which existing process would you like to copy?', input: 'select', choices: (copyOptions?.pipelines || []).map(item => ({ value: item.id, label: `${item.name} · ${item.clientName}` })) }
    else if (phase === 'process-name') question = { id: phase, title: 'What should we call this client’s hiring process?', input: 'text', initialValue: draft.name || `${props.clientName || 'Client'} hiring process`, maximumLength: 120, placeholder: 'Hiring process name' }
    else if (phase === 'process-review') question = { id: phase, title: 'Shall I save this hiring process?', description: `${draft.name}\n${draft.mode === 'Standard' ? standardProcess : `Copy from: ${copyOptions?.pipelines.find(item => item.id === draft.sourcePipelineId)?.name || 'your selected process'}. The existing copy validation and review apply.`}`, choices: [{ value: 'save-process', label: 'Save this process', recommended: true }, { value: 'rename', label: 'Edit the name' }, { value: 'method', label: 'Choose another process' }] }
    else if (phase === 'unavailable') question = { id: phase, title: 'I could not verify the saved hiring process. How would you like to continue?', description: snapshot.warnings.join(' ') || 'A failed check is not treated as a missing pipeline.', choices: [{ value: 'retry', label: 'Retry the setup check', recommended: true }, ...(recommendation ? [{ value: `task:${recommendation}`, label: 'Continue with the available hiring records' }] : []), { value: 'existing', label: 'Review an existing hiring step' }] }
    else if (phase === 'existing-stage') question = { id: phase, title: 'Which part of the existing hiring should we continue?', choices: [
      ...(anyTask(['work-order', 'hiring-request', 'jd', 'approvals']) ? [{ value: 'job-action', label: 'Work order, hiring request or JD' }] : []),
      ...(anyTask(['resumes', 'application', 'screening', 'candidate-journey']) ? [{ value: 'candidate-action', label: 'Resumes and candidate screening' }] : []),
      ...(anyTask(['interview', 'feedback', 'interview-decision', 'offers', 'negotiation', 'offer-release']) ? [{ value: 'selection-type', label: 'Interviews and offers' }] : []),
      ...(anyTask(['documents', 'joining', 'onboarding', 'roster-onboarding']) ? [{ value: 'joining-action', label: 'Documents and onboarding' }] : []),
    ] }
    else if (phase === 'job-action') question = { id: phase, title: 'What is ready in the hiring plan?', choices: taskChoices(['work-order', 'hiring-request', 'hiring-review', 'jd', 'jd-approval', 'publish-job', 'approvals', 'hiring-journey']) }
    else if (phase === 'candidate-action') question = { id: phase, title: 'What would you like to do with the candidate data?', choices: taskChoices(['resumes', 'application', 'screening', 'candidate-journey']) }
    else if (phase === 'selection-type') question = { id: phase, title: 'Are we working on interviews or offer letters?', choices: [...(anyTask(['interview', 'feedback', 'interview-decision']) ? [{ value: 'interview-action', label: 'Interviews and decisions' }] : []), ...(anyTask(['offers', 'negotiation', 'offer-release', 'final-offer']) ? [{ value: 'offer-action', label: 'Negotiation and offer letters' }] : [])] }
    else if (phase === 'interview-action') question = { id: phase, title: 'Which interview step is ready?', choices: taskChoices(['interview', 'feedback', 'interview-decision', 'hiring-journey']) }
    else if (phase === 'offer-action') question = { id: phase, title: 'Which part of the offer should we review?', choices: taskChoices(['negotiation', 'offers', 'offer-release', 'final-offer', 'offer-templates']) }
    else if (phase === 'joining-action') question = { id: phase, title: 'What is ready for joining?', choices: taskChoices(['documents', 'joining', 'onboarding', 'roster-onboarding']) }
    else if (phase === 'bulk-stage') question = { id: phase, title: 'What kind of bulk work would you like to do?', choices: [
      ...(anyTask(['resumes', 'bulk-resume-bank', 'bulk-ats', 'bulk-candidate-return']) ? [{ value: 'bulk-candidates', label: 'Resumes and candidate data' }] : []),
      ...(anyTask(['bulk-interviews', 'profile-batches']) ? [{ value: 'bulk-selection', label: 'Interviews and client profile batches' }] : []),
      ...(anyTask(['bulk-offer-import', 'bulk-offer-update', 'bulk-offer-release']) ? [{ value: 'bulk-offers', label: 'Employee lists and offer letters' }] : []), ...taskChoices(['roster-onboarding']),
    ] }
    else if (phase === 'bulk-selection') question = { id: phase, title: 'Which bulk selection process would you like to review?', choices: taskChoices(['bulk-interviews', 'profile-batches']) }
    else if (phase === 'bulk-candidates') question = { id: phase, title: 'Which bulk candidate operation do you need?', choices: taskChoices(['resumes', 'bulk-resume-bank', 'bulk-ats', 'bulk-candidate-return']) }
    else if (phase === 'bulk-offers') question = { id: phase, title: 'Would you like to upload, update or release employee-list offers?', choices: taskChoices(['bulk-offer-import', 'bulk-offer-update', 'bulk-offer-release', 'roster-onboarding']) }
    else question = { id: 'next', title: recommendation ? questionForTask[recommendation] || `Shall we continue with ${props.available.find(item => item.id === recommendation)?.title.toLowerCase()}?` : 'Which existing part of the hiring should we review?',
      description: [processPreview, snapshot.nextReason].filter(Boolean).join('\n'), choices: [
        ...(recommendation ? [{ value: `task:${recommendation}`, label: `Continue · ${props.available.find(item => item.id === recommendation)!.title}`, recommended: true }] : []),
        ...(pendingTask ? [{ value: `task:${pendingTask.id}`, label: `Review pending · ${pendingTask.title}` }] : []),
        { value: 'find', label: 'Find candidate / offer / request' }, { value: 'existing', label: 'I already have hiring data' }, ...(bulkAvailable ? [{ value: 'bulk', label: 'I need a bulk operation' }] : []),
        ...(canConfigure ? [{ value: 'method', label: 'Review the hiring process' }] : []),
      ] }
  }
  if (question) question = { ...question, id: `${key}:${turn}:${question.id}` }
  const guidance = question ? guidanceForInlineQuestion({ kind: question.input === 'text' ? 'text' : 'choice', title: question.title, description: question.description,
    choices: question.choices, initialValue: question.initialValue, required: true, maxLength: question.maximumLength }, { clientName: props.clientName, task: 'conversation' }) : undefined
  if (guidance && question) guidance.suggestions = guidance.suggestions.filter(suggestion => question.input === 'text'
    ? typeof suggestion.value === 'string' && suggestion.value.trim().length > 0 && suggestion.value.length <= (question.maximumLength || 1000)
    : question.choices?.some(choice => choice.value === suggestion.value))
  const activeQuestion = useRef(question); activeQuestion.current = question
  const answer = async (value: ChoiceValue) => {
    const asked = activeQuestion.current
    if (!asked || busy || submitting.current) return
    if (asked.input !== 'text' && !asked.choices?.some(item => item.value === value)) return
    if (asked.input === 'text' && (typeof value !== 'string' || !value.trim() || value.length > (asked.maximumLength || 120))) return
    submitting.current = true
    const request = generation.current
    const label = asked.choices?.find(item => item.value === value)?.label || String(value).trim()
    append('assistant', `${asked.title}${asked.description ? `\n${asked.description}` : ''}`); append('user', label)
    setTurn(previous => previous + 1); setLocalError(''); retryAnswer.current = null
    try {
      if (!props.clientId) return props.onClientChange(Number(value))
      if (props.choice) return props.onAnswerChoice(value)
      if (props.attempt) return props.onClose()
      if (asked.input === 'text' && phase === 'work-search') { setRecordSearch(String(value).trim()); setPhase('work-pick'); return }
      if (asked.input === 'text' && phase === 'process-name') { setDraft(previous => ({ ...previous, name: String(value).trim() })); setPhase('process-review'); return }
      if (typeof value === 'string' && value.startsWith('task:')) return props.onStart(value.slice(5) as RecruitmentAgenticTaskId)
      if (typeof value === 'string' && value.startsWith('work:')) {
        const record = matches.find(item => item.key === value.slice(5))
        if (record && props.available.some(task => task.id === record.task)) return props.onStart(record.task, record.context)
        return
      }
      if (value === 'find') { setPhase('work-search'); return }
      if (value === 'retry') return void await readSetup()
      if (value === 'existing') return setPhase('existing-stage')
      if (value === 'bulk') return setPhase('bulk-stage')
      if (value === 'method') return setPhase('process-method')
      if (['job-action', 'candidate-action', 'selection-type', 'interview-action', 'offer-action', 'joining-action', 'bulk-candidates', 'bulk-offers', 'bulk-selection'].includes(String(value))) return setPhase(value as Phase)
      if (value === 'custom') {
        const saved = phase === 'process-draft' ? snapshot?.pipelines.find(item => item.id === props.context.pipelineDefinitionId) || snapshot?.pipelines[0] : undefined
        return props.onStart('pipeline-setup', saved ? { pipelineDefinitionId: saved.id, pipelineVersionId: saved.versionId || undefined } : { pipelineDefinitionId: 0, pipelineVersionId: 0 })
      }
      if (phase === 'process-pick') {
        const selected = published.find(item => item.id === Number(value))
        if (selected) { props.onPatch({ pipelineDefinitionId: selected.id, pipelineVersionId: selected.versionId || undefined }); setPhase('next') }
        return
      }
      if (value === 'standard') { setDraft({ mode: 'Standard', name: draft.name || `${props.clientName || 'Client'} hiring process` }); setPhase('process-name'); return }
      if (value === 'copy') {
        setBusy(true)
        const result = await getOfferSetupOptions(props.clientId)
        if (request !== generation.current) return
        if (!result.ok || !result.data) throw new Error(result.error || 'The existing processes could not be loaded. Your previous answers are retained.')
        setCopyOptions(result.data)
        if (!result.data.pipelines.length) throw new Error('There is no accessible saved process to copy. Choose the standard process or create your own.')
        setDraft(previous => ({ ...previous, mode: 'Copy' })); setPhase('process-copy'); return
      }
      if (phase === 'process-copy') {
        const source = copyOptions?.pipelines.find(item => item.id === Number(value))
        if (!source) return
        setDraft({ mode: 'Copy', name: draft.name || `${props.clientName || 'Client'} hiring process`, sourcePipelineId: source.id, sourceVersionId: source.versionId }); setPhase('process-name'); return
      }
      if (value === 'rename') return setPhase('process-name')
      if (value === 'save-process') {
        if (!canConfigure || !draft.name.trim() || draft.mode === 'Copy' && (!draft.sourcePipelineId || !draft.sourceVersionId)) return
        setBusy(true)
        const result = await ensureOfferSetupPipeline(props.clientId, { ...draft, name: draft.name.trim() })
        if (request !== generation.current) return
        if (!result.ok || !result.data?.pipelineId) throw new Error(result.error || 'The saved process could not be confirmed. Keep these answers and retry the setup check.')
        props.onPatch({ pipelineDefinitionId: result.data.pipelineId, pipelineVersionId: result.data.versionId || undefined })
        append('assistant', `${result.data.name} saved.${result.data.warnings.length ? ` ${result.data.warnings.join(' ')}` : ''}`, 'success')
        await readSetup(true)
      }
    } catch (problem) {
      if (request === generation.current) { retryAnswer.current = value; setLocalError(problem instanceof Error ? problem.message : 'This step could not finish. Your answers are retained.') }
    } finally { submitting.current = false; if (request === generation.current) setBusy(false) }
  }
  return <Drawer open={props.open} onClose={props.onClose} title={<span><RobotOutlined /> Frevo assistant</span>} extra={<div className="agentic-conversation-actions">{props.onNewConversation && <Button size="small" icon={<PlusOutlined />} onClick={props.onNewConversation}>New chat</Button>}{props.history && <Button size="small" icon={<HistoryOutlined />} onClick={() => setHistoryOpen(value => !value)} aria-expanded={historyOpen}>History</Button>}</div>} className="recruitment-agentic-drawer is-conversation" width={historyOpen ? 'min(1080px,100vw)' : 'min(820px,100vw)'}
    footer={<div className="recruitment-agentic-footer"><span>{props.clientName || 'Talent Acquisition'}{process && <Tag color="purple">{process.name}</Tag>}</span><Button icon={<CloseOutlined />} onClick={props.onClose}>Close</Button></div>}>
    <div className={`agentic-conversation-shell${historyOpen ? ' has-history' : ''}`}>
    {historyOpen && <nav className="agentic-conversation-history" aria-label="Conversation history"><strong>Conversations</strong>{[...(props.history || [])].reverse().map(row => <button type="button" key={row.id} aria-current={row.id === conversationId ? 'true' : undefined} onClick={() => { props.onSelectConversation?.(row.id); setHistoryOpen(false) }}><span>{row.title}</span><small>{new Date(row.updatedAt).toLocaleString()}</small></button>)}</nav>}
    <div className="agentic-conversation-main">
    <div className="agentic-current-work" aria-label="Current hiring context"><span><strong>{props.clientName || 'Select client'}</strong><span aria-hidden> → </span>{currentRecordLabel || 'Choose a candidate or saved record'}{props.inlineTask && <Tag color="purple">{props.available.find(task => task.id === props.inlineTask?.id)?.title}</Tag>}</span><div><Button size="small" disabled={busy || Boolean(props.inlineTask && !props.inlineTask.suspended)} onClick={() => { props.onExitTask?.(currentRecordLabel); props.onPatch({ candidateId: 0, applicationId: 0, interviewId: 0, offerId: 0, rosterId: 0, positionId: 0, requisitionId: 0, workOrderId: 0 }); setPhase('work-search'); setSnapshot(null); setCheckedKey('') }}>Change candidate</Button><Button size="small" disabled={busy || Boolean(props.inlineTask && !props.inlineTask.suspended)} onClick={() => { props.onExitTask?.(currentRecordLabel); setPhase('existing-stage') }}>Change task</Button></div></div>
    {!!props.pausedTasks?.length && <details className="agentic-paused-tasks"><summary>Paused drafts ({props.pausedTasks.length})</summary>{props.pausedTasks.map(task => <Button key={task.sessionId} size="small" disabled={Boolean(props.inlineTask && !props.inlineTask.suspended)} onClick={() => props.onResumePausedTask?.(task.sessionId)}>Resume · {props.available.find(row => row.id === task.id)?.title}{task.recordLabel ? ` · ${task.recordLabel}` : ''}</Button>)}</details>}
    {props.inlineTask?.suspended ? <div className="agentic-resume-draft"><p>Your unfinished task and answers are saved in this conversation.</p><Button type="primary" onClick={props.onResumeTask}>Resume draft</Button></div> : props.inlineTask && props.inlineTask.context.clientId === props.clientId ? <InlineRecruitmentWorkflow key={props.inlineTask.sessionId} sessionId={props.inlineTask.sessionId} task={props.inlineTask.id} clientId={props.clientId} clientName={props.clientName} context={props.inlineTask.context} permissions={props.permissions} user={props.user}
      journalIdentity={{ scope: props.scope, clientId: props.clientId, conversationId, task: props.inlineTask.id, sessionId: props.inlineTask.sessionId }}
      messages={messages} append={append} onContext={props.onPatch} onDone={result => { setPhase('next'); props.onInlineDone?.(result) }} onCancel={() => { append('assistant', 'This task is paused. Confirmed changes remain saved; the earlier answers stay in this conversation.'); props.onInlineCancel?.(); void readSetup() }} />
      : <AgenticChat messages={messages} question={question} guidance={guidance ? { ...guidance, suggestions: question?.input === 'text' ? guidance.suggestions : [] } : undefined} busy={busy || Boolean(props.attempt && !props.attempt.claimed && !props.choice)}
      status={busy ? 'Checking the saved hiring setup…' : props.attempt && !props.attempt.claimed ? 'Opening the existing workspace…' : ''}
      error={localError || props.error} onAnswer={value => void answer(value)} onRetry={() => { if (props.error && props.retryTask) props.onStart(props.retryTask); else if (retryAnswer.current !== null) void answer(retryAnswer.current); else void readSetup() }}
      onCancel={props.attempt ? props.choice || !props.attempt.claimed ? props.onCancelTask : props.onClose : phase === 'next' ? undefined : () => { setPhase('next'); setTurn(previous => previous + 1); setLocalError('') }} />}
    </div></div>
  </Drawer>
}
