import RecruitmentDeleteConfirm from './RecruitmentDeleteConfirm'
import ViewMenu from './ViewMenu'
import RecruitmentOfferClientSelect from './RecruitmentOfferClientSelect'
import { recruitmentEligibility } from '../utils/recruitmentEligibility'
import { pipelineStageOwnership } from '../utils/recruitmentPipelineOwnership'
import RecruitmentEligibilityBadge from './RecruitmentEligibilityBadge'
import RecruitmentJourneyPath from './RecruitmentJourneyPath'
import RecruitmentNegotiationAction from './RecruitmentNegotiationAction'
import RecruitmentInterviewRounds from './RecruitmentInterviewRounds'
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  CalendarOutlined, ClockCircleOutlined, DeleteOutlined, FileProtectOutlined, PauseCircleOutlined, PlayCircleOutlined,
  HistoryOutlined, RollbackOutlined, SearchOutlined, UserOutlined,
} from '@ant-design/icons'
import { Badge, Button, Card, Checkbox, Drawer, Empty, Form, Input, Modal, Select, Space, Tag, message } from 'antd'
import { useAuthSession } from './AuthGate'
import { useRecruitmentAgenticTask } from './agentic/RecruitmentAgenticContext'
import { deleteApplication } from '../services/recruitmentTalentService'
import {
  getRecruitmentApplicationStageHistory, getRecruitmentApplicationTransitions, getRecruitmentPipelineTargets, getRecruitmentPipelineBoard, getRecruitmentWorkLocations,
  pauseRecruitmentApplication, resumeRecruitmentApplication, transitionRecruitmentApplication,
} from '../services/recruitmentOrchestrationService'
import type {
  RecruitmentJobPosting, RecruitmentPipelineBoard as Board, RecruitmentPipelineBoardCard,
  RecruitmentApplicationStageTimelineItem, RecruitmentPipelineBoardLane, RecruitmentPipelineTransition, RecruitmentUnifiedPipelineLane,
} from '../types/recruitmentOrchestration'
import type { RecruitmentOpenPosition, WorkLocation } from '../types/payroll'
import { useSessionPreference } from '../hooks/useRecruitmentPreferences'
import { matchesRecruitmentWorkLocation, recruitmentWorkLocationLabel } from '../utils/recruitmentWorkLocation'
import type { RecruitmentPipelineDisplayMode } from '../types/recruitmentPipelineView'
import { recruitmentPipelineDisplayOptions, recruitmentPipelineDisplayStorageKey } from '../types/recruitmentPipelineView'
import { usePipelineScroller } from '../utils/usePipelineScroller'
import { usePipelineClock } from '../utils/usePipelineClock'
import DataTable from './DataTable'
import RecruitmentCandidateActionManager from './RecruitmentCandidateActionManager'
import RecruitmentProcessDocumentPanel from './RecruitmentProcessDocumentPanel'
import './RecruitmentOrchestration.css'

type Props = {
  initialClientId?: number
  clientScopeManaged?: boolean
  availableClients: Array<{ value: number; label: string; code?: string }>
  positionId?: number
  onOpenCandidate?: (candidateId: number, applicationId: number) => void
  onScheduleInterview?: (applicationId: number) => void
  embedded?: boolean
  displayMode?: RecruitmentPipelineDisplayMode
  onDisplayModeChange?: (mode: RecruitmentPipelineDisplayMode) => void
  clientPipelineCandidateCount?: number
  onCandidateCountChange?: (count: number | null) => void
  clientPipelineLanes?: RecruitmentUnifiedPipelineLane[]
  workLocationId?: number
}
type TransitionDraft = { card: RecruitmentPipelineBoardCard; transition: RecruitmentPipelineTransition; reason: string }
type PauseDraft = { card: RecruitmentPipelineBoardCard; reason: string }
type RecoveryDraft = { lane: RecruitmentPipelineBoardLane; cards: RecruitmentPipelineBoardCard[]; transitions: RecruitmentPipelineTransition[]; transitionId: number; reason: string }
type DocumentDraft = { lane: RecruitmentPipelineBoardLane; card: RecruitmentPipelineBoardCard }
type PipelineTarget = {
  key: string
  clientId: number
  clientName: string
  positionId: number
  postingId: number
  label: string
  workLocationName: string
  workLocationId: number
}
type PipelineTableRow = {
  id: number
  lane: RecruitmentPipelineBoardLane
  card: RecruitmentPipelineBoardCard
  sla: ReturnType<typeof slaState>
  liveElapsed: number
}

export default function RecruitmentPipelineBoard({ availableClients, initialClientId = 0, clientScopeManaged = false, positionId: suppliedPositionId = 0, onOpenCandidate, onScheduleInterview, embedded = false, displayMode, onDisplayModeChange, clientPipelineCandidateCount, onCandidateCountChange, clientPipelineLanes = [], workLocationId: suppliedWorkLocationId }: Props) {
  const session = useAuthSession()
  const canDelete = Boolean(session?.user.permissions.includes('settings.manage'))
  const [postings, setPostings] = useState<RecruitmentJobPosting[]>([])
  const [positions, setPositions] = useState<RecruitmentOpenPosition[]>([])
  const [postingId, setPostingId] = useState(0)
  const [positionId, setPositionId] = useState(suppliedPositionId)
  const [clientId, setClientId] = useState(initialClientId)
  const [localWorkLocationId, setLocalWorkLocationId] = useSessionPreference(`recruitment.pipeline.location:${session?.user.id ?? 'guest'}:${clientId}`, 0)
  const workLocationId = suppliedWorkLocationId ?? localWorkLocationId
  const [workLocations, setWorkLocations] = useState<WorkLocation[]>([])
  const [board, setBoard] = useState<Board | null>(null)
  const [query, setQuery] = useState('')
  const [slaFilter, setSlaFilter] = useState('All')
  const [internalViewMode, setInternalViewMode] = useState<RecruitmentPipelineDisplayMode>(() => {
    if (typeof window === 'undefined') return 'pipeline'
    const saved = window.localStorage.getItem(recruitmentPipelineDisplayStorageKey)
    return saved === 'table' || saved === 'both' || saved === 'flow' ? saved : 'pipeline'
  })
  const viewMode = displayMode ?? internalViewMode
  const setViewMode = (mode: RecruitmentPipelineDisplayMode) => {
    if (displayMode === undefined) setInternalViewMode(mode)
    onDisplayModeChange?.(mode)
  }
  const [loadedAt, setLoadedAt] = useState(Date.now())
  // Only an active SLA filter needs to re-evaluate the board on clock changes.
  // Live labels subscribe separately, leaving large cards/tables untouched.
  const tick = usePipelineClock(slaFilter !== 'All')
  const [transitions, setTransitions] = useState<Record<number, RecruitmentPipelineTransition[]>>({})
  const [transitionDraft, setTransitionDraft] = useState<TransitionDraft | null>(null)
  const [transitionSaving, setTransitionSaving] = useState(false)
  const transitionInFlight = useRef(false)
  const [pauseDraft, setPauseDraft] = useState<PauseDraft | null>(null)
  const [recoveryDraft, setRecoveryDraft] = useState<RecoveryDraft | null>(null)
  const [selectedRecoveryIds, setSelectedRecoveryIds] = useState<Record<number, number[]>>({})
  const [recoveryLoading, setRecoveryLoading] = useState(false)
  const [documentDraft, setDocumentDraft] = useState<DocumentDraft | null>(null)
  const [historyCard, setHistoryCard] = useState<RecruitmentPipelineBoardCard | null>(null)
  const [historyRows, setHistoryRows] = useState<RecruitmentApplicationStageTimelineItem[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const historyRequest = useRef(0)
  const [loading, setLoading] = useState(true)
  const boardRequest = useRef(0)
  const targetsRequest = useRef(0)
  const pipelineScroller = usePipelineScroller<HTMLDivElement>({ pageScrollsVertically: viewMode === 'both' })

  const loadTargets = useCallback(async (preferredPositionId = 0, preferredPostingId = 0) => {
    const requestId = ++targetsRequest.current
    ++boardRequest.current
    setLoading(true)
    setBoard(null)
    const { postings: allPostings, positions: nextPositions } = await getRecruitmentPipelineTargets(clientId, workLocationId)
    if (requestId !== targetsRequest.current) return
    // Only a published public posting is a candidate-pipeline target. A draft or
    // closed posting must not hide its underlying open position.
    const nextPostings = allPostings.filter(row => row.status === 'Published')
    setPostings(nextPostings)
    setPositions(nextPositions)

    const requestedPositionId = suppliedPositionId || preferredPositionId
    const requestedPosting = nextPostings.find(row => row.id === preferredPostingId && (!requestedPositionId || row.positionId === requestedPositionId))
    const matchingPosition = nextPositions.find(row => row.id === requestedPositionId)
    // An explicit position route is the all-source view. Published application
    // links remain separate targets, while referrals, agencies and Talent Pool
    // candidates without a public PostingId stay visible on the position view.
    const matchingPosting = requestedPosting ?? (!matchingPosition ? nextPostings.find(row => row.positionId === requestedPositionId) : undefined)
    const firstPosting = nextPostings[0]
    const candidatePosition = nextPositions.find(row => row.candidateCount > 0)
    const firstPosition = candidatePosition ?? nextPositions[0]
    const nextPositionId = matchingPosting?.positionId ?? matchingPosition?.id ?? candidatePosition?.id ?? firstPosting?.positionId ?? firstPosition?.id ?? 0
    const nextPostingId = matchingPosting?.id ?? (!matchingPosition && !candidatePosition && firstPosting && nextPositionId === firstPosting.positionId ? firstPosting.id : 0)
    setPositionId(nextPositionId)
    setPostingId(nextPostingId)
    if (!nextPositionId) { setBoard(null); setLoading(false) }
    return { positionId: nextPositionId, postingId: nextPostingId }
  }, [clientId, suppliedPositionId, workLocationId])

  useEffect(() => { void loadTargets(suppliedPositionId, 0); return () => { ++targetsRequest.current; ++boardRequest.current } }, [loadTargets, suppliedPositionId])
  useEffect(() => { setClientId(initialClientId) }, [initialClientId])
  useEffect(() => {
    let active = true
    if (suppliedWorkLocationId !== undefined || !clientId) { setWorkLocations([]); return }
    void getRecruitmentWorkLocations(clientId).then(rows => {
      if (!active) return
      setWorkLocations(rows)
      setLocalWorkLocationId(current => current && !rows.some(row => row.id === current) ? 0 : current)
    })
    return () => { active = false }
  }, [clientId, suppliedWorkLocationId])
  useEffect(() => { if (suppliedPositionId) setPositionId(suppliedPositionId) }, [suppliedPositionId])
  useEffect(() => { if (positionId) void loadBoard(positionId, postingId || undefined) }, [positionId, postingId, workLocationId])
  useEffect(() => {
    if (displayMode === undefined) window.localStorage.setItem(recruitmentPipelineDisplayStorageKey, internalViewMode)
  }, [displayMode, internalViewMode])

  const loadBoard = async (targetPositionId = positionId, targetPostingId?: number) => {
    if (!targetPositionId) return
    const requestId = ++boardRequest.current
    setLoading(true)
    try {
      const next = await getRecruitmentPipelineBoard(targetPositionId, targetPostingId, workLocationId)
      if (requestId !== boardRequest.current) return
      setBoard(next ?? null)
      setLoadedAt(Date.now())
      setTransitions({})
      setSelectedRecoveryIds({})
      return next
    } finally {
      if (requestId === boardRequest.current) setLoading(false)
    }
  }
  const pipelineTargets = useMemo<PipelineTarget[]>(() => {
    const postingPositionIds = new Set(postings.map(row => row.positionId))
    const postingTargets = postings.map(row => ({
      key: `posting:${row.id}`,
      clientId: row.clientId,
      clientName: row.clientName,
      positionId: row.positionId,
      postingId: row.id,
      workLocationId: positions.find(position => position.id === row.positionId)?.branchId || 0,
      workLocationName: positions.find(position => position.id === row.positionId)?.branchName || '',
      label: `${row.positionCode} · ${row.publicTitle || row.positionTitle} (Job posting)${positions.find(position => position.id === row.positionId)?.branchName ? ` · ${positions.find(position => position.id === row.positionId)?.branchName}` : ''}`,
    }))
    const positionTargets = positions
      .map(row => ({
        key: `position:${row.id}`,
        clientId: row.clientId,
        clientName: row.clientName,
        positionId: row.id,
        postingId: 0,
        workLocationId: row.branchId || 0,
        workLocationName: row.branchName || '',
        label: `${row.positionCode} · ${row.positionTitle} (${postingPositionIds.has(row.id) ? 'All sources' : 'Open position'})${row.branchName ? ` · ${row.branchName}` : ''} · ${row.candidateCount || 0} applications`,
      }))
    return [...postingTargets, ...positionTargets]
  }, [postings, positions])
  const clientOptions = useMemo(() => {
    const catalogue = new Map(availableClients.map(client => [client.value, client]))
    const targetNames = new Map(pipelineTargets.map(row => [row.clientId, row.clientName]))
    return Array.from(targetNames, ([value, label]) => catalogue.get(value) ?? { value, label })
  }, [availableClients, pipelineTargets])
  const targetOptions = pipelineTargets.filter(row => (!clientId || row.clientId === clientId) && matchesRecruitmentWorkLocation(row.workLocationId, workLocationId)).map(row => ({ value: row.key, label: row.label }))
  const selectedTargetKey = postingId ? `posting:${postingId}` : positionId ? `position:${positionId}` : undefined
  const elapsedSinceLoad = Math.max(0, Math.floor((tick - loadedAt) / 1000))
  const normalizedQuery = query.trim().toLowerCase()
  const templateLanes = useMemo<RecruitmentPipelineBoardLane[]>(() => clientPipelineLanes
    .filter(lane => lane.cardScope === 'Application')
    .map(lane => ({
      stageId: lane.stageId,
      stageCode: lane.stageCode,
      stageName: lane.stageName,
      stageType: lane.stageType,
      accessPolicy: lane.accessPolicy,
      displayOrder: lane.displayOrder,
      slaDurationMinutes: lane.slaDurationMinutes,
      slaWarningMinutes: lane.slaWarningMinutes,
      allowPause: true,
      pauseBehavior: 'ShiftStageAndOverall',
      isTerminal: ['Completed', 'Rejected', 'Withdrawn'].includes(lane.stageType),
      processDocumentRequirements: [],
      applications: lane.applications.filter(card => matchesRecruitmentWorkLocation(card.workLocationId, workLocationId)),
    })), [clientPipelineLanes, workLocationId])
  const activeLanes = board?.lanes ?? (!positionId && !postingId ? templateLanes : [])
  const selectedCandidateCount = activeLanes.reduce((count, lane) => count + lane.applications.length, 0)
  useEffect(() => { onCandidateCountChange?.(loading ? null : selectedCandidateCount) }, [loading, selectedCandidateCount, onCandidateCountChange])
  const filtered = activeLanes.map(lane => ({
    ...lane,
    applications: lane.applications.filter(card => {
      const searchMatch = !normalizedQuery || `${card.candidateName} ${card.applicationCode} ${card.candidateEmail}`.toLowerCase().includes(normalizedQuery)
      const sla = slaState(lane, card, elapsedSinceLoad)
      return searchMatch && (slaFilter === 'All' || slaFilter === sla.label)
    }),
  }))
  const tableRows: PipelineTableRow[] = filtered.flatMap(lane => lane.applications.map(card => ({
    id: card.applicationId,
    lane,
    card,
    sla: slaState(lane, card, elapsedSinceLoad),
    liveElapsed: lane.isTerminal ? 0 : card.elapsedSeconds + (card.stageStatus === 'Paused' ? 0 : elapsedSinceLoad),
  })))

  const chooseTarget = (key: string) => {
    const target = pipelineTargets.find(row => row.key === key)
    if (!target) return
    if (target.positionId === positionId && target.postingId === postingId) return
    ++boardRequest.current
    setBoard(null)
    setLoading(true)
    setQuery('')
    setSlaFilter('All')
    setPostingId(target.postingId)
    setPositionId(target.positionId)
  }
  const loadTransitions = async (applicationId: number) => {
    if (transitions[applicationId]) return
    const rows = await getRecruitmentApplicationTransitions(applicationId)
    setTransitions(current => ({ ...current, [applicationId]: rows }))
  }
  const performTransition = async () => {
    if (!transitionDraft || transitionInFlight.current) return
    transitionInFlight.current = true; setTransitionSaving(true)
    try {
      const response = await transitionRecruitmentApplication(transitionDraft.card.applicationId, transitionDraft.transition.id, transitionDraft.reason)
      if (!response.ok) return
      message.success(response.data?.message || `${transitionDraft.card.candidateName} moved successfully.`)
      setTransitionDraft(null)
      agenticPipeline.complete(response.data?.message || `Candidate stage request saved${response.data?.status ? ` (${response.data.status})` : ''}.`, {
        candidateId: transitionDraft.card.candidateId, applicationId: transitionDraft.card.applicationId,
        positionId: transitionDraft.card.positionId || positionId,
      }, { suggestNext: response.data?.status !== 'Pending Approval' && !activeLanes.find(lane => lane.stageId === transitionDraft.transition.toStageId)?.isTerminal })
      await loadBoard(positionId, postingId || undefined)
    } finally { transitionInFlight.current = false; setTransitionSaving(false) }
  }
  const pauseApplication = async () => {
    if (!pauseDraft?.reason.trim()) return
    const response = await pauseRecruitmentApplication(pauseDraft.card.applicationId, pauseDraft.reason.trim())
    if (!response.ok) return
    setPauseDraft(null)
    setSlaFilter('All')
    await loadBoard(positionId, postingId || undefined)
  }
  const resumeApplication = async (card: RecruitmentPipelineBoardCard) => {
    const response = await resumeRecruitmentApplication(card.applicationId)
    if (response.ok) {
      setSlaFilter('All')
      await loadBoard(positionId, postingId || undefined)
    }
  }
  const toggleRecoverySelection = (lane: RecruitmentPipelineBoardLane, applicationId: number, selected: boolean) => {
    setSelectedRecoveryIds(current => {
      const ids = current[lane.stageId] ?? []
      return { ...current, [lane.stageId]: selected ? Array.from(new Set([...ids, applicationId])) : ids.filter(id => id !== applicationId) }
    })
  }
  const openRecovery = async (lane: RecruitmentPipelineBoardLane, explicitCards?: RecruitmentPipelineBoardCard[]) => {
    const selectedIds = new Set(selectedRecoveryIds[lane.stageId] ?? [])
    const cards = explicitCards ?? lane.applications.filter(card => selectedIds.has(card.applicationId))
    if (!cards.length) return message.warning('Select at least one rejected candidate.')
    setRecoveryLoading(true)
    try {
      const first = cards[0]
      const available = transitions[first.applicationId] ?? await getRecruitmentApplicationTransitions(first.applicationId)
      setTransitions(current => ({ ...current, [first.applicationId]: available }))
      if (!available.length) return message.warning('No return route is configured for this lane. Add an outgoing transition from this terminal stage in the next pipeline version.')
      setRecoveryDraft({ lane, cards, transitions: available, transitionId: available[0].id, reason: '' })
    } finally { setRecoveryLoading(false) }
  }
  const performRecovery = async () => {
    if (!recoveryDraft) return
    const selectedTransition = recoveryDraft.transitions.find(row => row.id === recoveryDraft.transitionId)
    if (!selectedTransition || (selectedTransition.requiresReason && !recoveryDraft.reason.trim())) return
    setRecoveryLoading(true)
    try {
      const results = await Promise.all(recoveryDraft.cards.map(card => transitionRecruitmentApplication(card.applicationId, selectedTransition.id, recoveryDraft.reason.trim())))
      const completed = results.filter(result => result.ok).length
      if (completed === recoveryDraft.cards.length) message.success(`${completed} candidate(s) returned through ${selectedTransition.actionLabel}.`)
      else message.warning(`${completed} of ${recoveryDraft.cards.length} candidates were returned. Review the remaining candidates individually.`)
      setRecoveryDraft(null)
      await loadBoard(positionId, postingId || undefined)
    } finally { setRecoveryLoading(false) }
  }
  const removeApplication = async (card: RecruitmentPipelineBoardCard) => {
    const response = await deleteApplication(card.applicationId)
    if (!response.ok) throw new Error(response.error)
    if (response.ok) await loadBoard()
  }
  const openHistory = async (card: RecruitmentPipelineBoardCard) => {
    const request = ++historyRequest.current
    setHistoryCard(card); setHistoryRows([]); setHistoryLoading(true)
    try { const rows = await getRecruitmentApplicationStageHistory(card.applicationId); if (request === historyRequest.current) setHistoryRows(rows) }
    finally { if (request === historyRequest.current) setHistoryLoading(false) }
  }
  const hasAssignedPipeline = Boolean(board?.pipelineVersionId && board.lanes.length) || (!positionId && !postingId && templateLanes.length > 0)
  const templatePipeline = clientPipelineLanes.find(lane => lane.cardScope === 'Application')
  const agenticPipeline = useRecruitmentAgenticTask({ id: 'candidate-journey', clientId, ready: !loading && !transitionSaving,
    run: async context => {
      const scoped = pipelineTargets.filter(item => item.clientId === clientId)
      const preferred = context.positionId ? scoped.find(item => item.positionId === context.positionId && !item.postingId) : undefined
      const targetKey = preferred?.key ?? await agenticPipeline.choose({ title: 'Which position should we review?', choices: scoped.map(item => ({ value: item.key, label: item.label })) })
      if (targetKey == null) return agenticPipeline.cancel()
      const target = scoped.find(item => item.key === targetKey)
      if (!target) throw new Error('This position is no longer available for the selected client.')
      const selectedBoard = target.positionId === positionId && target.postingId === postingId && board ? board : await loadBoard(target.positionId, target.postingId || undefined)
      if (!selectedBoard || selectedBoard.clientId !== clientId) throw new Error('The selected candidate pipeline could not be loaded.')
      if (target.positionId !== positionId || target.postingId !== postingId) chooseTarget(target.key)
      const cards = selectedBoard.lanes.flatMap(lane => lane.applications)
      const matched = context.applicationId ? cards.find(card => card.applicationId === context.applicationId) : undefined
      const candidateChoice = matched?.applicationId ?? await agenticPipeline.choose({ title: 'Which candidate should move to the next stage?', choices: cards.map(card => ({ value: card.applicationId, label: `${card.candidateName} · ${card.applicationCode}` })) })
      if (candidateChoice == null) return agenticPipeline.cancel()
      const card = cards.find(item => item.applicationId === Number(candidateChoice))
      if (!card) throw new Error('This application is no longer available in the selected pipeline.')
      const allowed = await getRecruitmentApplicationTransitions(card.applicationId)
      const choice = await agenticPipeline.choose({ title: 'Which configured action should we review?', description: 'The existing confirmation will show the required reason and approval flow.', choices: allowed.map(item => ({ value: item.id, label: item.actionLabel })) })
      if (choice == null) return agenticPipeline.cancel()
      const transition = allowed.find(item => item.id === Number(choice))
      if (transition) setTransitionDraft({ card, transition, reason: '' })
    },
  })

  return <section className="orchestration-shell" data-testid="recruitment-hiring-pipeline">
    {!embedded && <div className="orchestration-toolbar">
      <div><span className="orchestration-kicker">Candidate progress</span><h2 className="orchestration-title">Candidate stages</h2><p className="orchestration-subtitle">See where every candidate is, what is due next and how long each stage has taken.</p></div>
      <ViewMenu className="pipeline-view-select" aria-label="Pipeline display view" value={viewMode} onChange={setViewMode} options={recruitmentPipelineDisplayOptions} />
    </div>}
    <Card size="small" className="candidate-pipeline-filters"><div className="candidate-pipeline-filter-grid">
      {!clientScopeManaged && <div className="candidate-pipeline-filter-field"><span>Client</span><RecruitmentOfferClientSelect includeSetup aria-label="Pipeline client" allowClear value={clientId || undefined} placeholder="All clients" options={clientOptions} onChange={value => { const next = Number(value || 0); setClientId(next); const first = pipelineTargets.find(row => !next || row.clientId === next); if (first) chooseTarget(first.key); else { ++boardRequest.current; setPositionId(0); setPostingId(0); setBoard(null); setLoading(false) } }} /></div>}
      {suppliedWorkLocationId === undefined && <div className="candidate-pipeline-filter-field"><span>Work location</span><Select aria-label="Candidate pipeline work location" disabled={!clientId} showSearch optionFilterProp="label" value={workLocationId} options={[{ value: 0, label: 'All permitted work locations' }, ...workLocations.map(row => ({ value: row.id, label: recruitmentWorkLocationLabel(row) }))]} onChange={setLocalWorkLocationId} /></div>}
      <div className="candidate-pipeline-filter-field"><span>Position / job posting {board?.pipelineVersionId && <Tag>Pipeline #{board.pipelineVersionId}</Tag>}</span><Select aria-label="Pipeline position or job posting" showSearch optionFilterProp="label" value={selectedTargetKey} placeholder="Select position or job posting" options={targetOptions} onChange={chooseTarget} /></div>
      <div className="candidate-pipeline-filter-field"><span>Search candidates</span><Input aria-label="Search pipeline candidates" allowClear prefix={<SearchOutlined />} value={query} onChange={event => setQuery(event.target.value)} placeholder="Candidate, email or application" /></div>
      <div className="candidate-pipeline-filter-field"><span>SLA status</span><Select aria-label="Candidate SLA status" value={slaFilter} onChange={setSlaFilter} options={['All', 'On track', 'Due soon', 'Overdue', 'Paused', 'Completed'].map(value => ({ value, label: value === 'All' ? 'All SLA states' : value }))} /></div>
      {displayMode === undefined && <ViewMenu className="pipeline-view-select" aria-label="Pipeline display view" value={viewMode} onChange={setViewMode} options={recruitmentPipelineDisplayOptions} />}
    </div><div className="candidate-pipeline-scope" data-testid="candidate-pipeline-scope"><strong>{loading ? 'Loading selected pipeline…' : `${selectedCandidateCount} candidates in selected pipeline`}</strong>{clientPipelineCandidateCount != null && <span>{clientPipelineCandidateCount} across client pipeline</span>}</div></Card>
    {loading ? <Card loading data-testid="candidate-pipeline-loading" /> : !hasAssignedPipeline ? <Card className="candidate-pipeline-empty"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<div><strong>{positionId ? `Candidate pipeline not assigned${board?.positionTitle ? ` — ${board.positionTitle}` : ''}` : 'Select a position'}</strong><p>{positionId ? 'This position needs its own published pipeline assignment. The client-wide candidate total includes other positions.' : targetOptions.length ? 'Choose a position or published job posting above.' : 'No open positions or published job postings found for this client.'}</p></div>}><Space wrap>{positions.filter(row => row.id !== positionId && row.candidateCount > 0 && (!clientId || row.clientId === clientId)).slice(0, 3).map(row => <Button key={row.id} onClick={() => chooseTarget(`position:${row.id}`)}>View {row.positionTitle} ({row.candidateCount})</Button>)}<Button href={`/recruitment/hiring-pipeline?manage=1${clientId ? `&clientId=${clientId}` : ''}`}>Manage pipeline</Button><Button type="primary" href={`/recruitment/applications?upload=single${clientId ? `&clientId=${clientId}` : ''}${positionId ? `&positionId=${positionId}` : ''}`}>Add candidate resume</Button></Space></Empty></Card> : <>
      {!board && <div className="candidate-pipeline-summary"><Space wrap><Tag color="blue">Published template</Tag><strong>{templatePipeline?.pipelineName || 'Candidate pipeline'}</strong><Tag>Pipeline version #{templatePipeline?.pipelineVersionNumber || '-'}</Tag></Space></div>}
      <div className={`pipeline-results${viewMode === 'both' ? ' is-both' : ''}`}>
      {viewMode !== 'table' && <div ref={pipelineScroller.ref} className="pipeline-board" data-testid="pipeline-board-view" tabIndex={0} onKeyDown={pipelineScroller.onKeyDown} aria-label="Scrollable candidate pipeline"><div className="pipeline-board-columns">{filtered.map(lane => <section key={lane.stageId} data-testid={`pipeline-lane-${lane.stageCode}`} className="pipeline-board-column" style={{ '--stage-color': pipelineStageOwnership(lane).color } as CSSProperties}>
        <header><div><h4>{lane.stageName}</h4><Tag color={pipelineStageOwnership(lane).color}>{pipelineStageOwnership(lane).label}</Tag></div><Badge count={lane.applications.length} showZero color={pipelineStageOwnership(lane).color} /></header>
        <div className="pipeline-board-column-body">
          {isRecoveryLane(lane) && !!lane.applications.length && <div className="pipeline-recovery-toolbar"><Checkbox indeterminate={(selectedRecoveryIds[lane.stageId]?.length ?? 0) > 0 && (selectedRecoveryIds[lane.stageId]?.length ?? 0) < lane.applications.length} checked={(selectedRecoveryIds[lane.stageId]?.length ?? 0) === lane.applications.length} onChange={event => setSelectedRecoveryIds(current => ({ ...current, [lane.stageId]: event.target.checked ? lane.applications.map(card => card.applicationId) : [] }))}>Select all</Checkbox><Button data-testid={`pipeline-return-selected-${lane.stageCode}`} size="small" icon={<RollbackOutlined />} loading={recoveryLoading} disabled={!(selectedRecoveryIds[lane.stageId]?.length)} onClick={() => void openRecovery(lane)}>Return selected</Button></div>}
          {!lane.applications.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No candidates" />}
          {lane.applications.map(card => <CandidateCard key={card.applicationId} lane={lane} card={card} loadedAt={loadedAt} transitions={transitions[card.applicationId] ?? []} recoverySelected={(selectedRecoveryIds[lane.stageId] ?? []).includes(card.applicationId)} onRecoverySelected={isRecoveryLane(lane) ? selected => toggleRecoverySelection(lane, card.applicationId, selected) : undefined} onLoadTransitions={() => void loadTransitions(card.applicationId)} onOpen={onOpenCandidate ? () => onOpenCandidate(card.candidateId, card.applicationId) : undefined} onHistory={() => void openHistory(card)} onSchedule={onScheduleInterview && lane.stageType === 'Interview' ? () => onScheduleInterview(card.applicationId) : undefined} onDocuments={lane.processDocumentRequirements?.length ? () => setDocumentDraft({ lane, card }) : undefined} onDelete={canDelete ? () => removeApplication(card) : undefined} onPause={() => setPauseDraft({ card, reason: '' })} onResume={() => void resumeApplication(card)} onTransition={transition => setTransitionDraft({ card, transition, reason: '' })} />)}
        </div>
      </section>)}</div></div>}
      {viewMode !== 'pipeline' && <Card size="small" className="pipeline-table-view" data-testid="pipeline-table-view"><DataTable fillHeight hideSearch
        rows={tableRows}
        getRowId={row => row.id}
        exportFileName="hiring-pipeline"
        emptyText="No candidates match the selected filters."
        columns={[
          { key: 'candidate', label: 'Candidate', width: '210px', value: row => row.card.candidateName, render: row => <div className="pipeline-table-candidate"><strong>{row.card.candidateName}</strong><small>{row.card.candidateEmail}</small></div> },
          { key: 'application', label: 'Application', width: '150px', value: row => row.card.applicationCode },
          { key: 'workLocation', label: 'Work location', width: '200px', value: row => row.card.workLocationName || 'Not linked' },
          { key: 'stage', label: 'Stage', width: '210px', value: row => row.lane.stageName, render: row => <div className="pipeline-table-candidate"><Tag color={pipelineStageOwnership(row.lane).color}>{row.lane.stageName}</Tag>{row.lane.stageType === 'Rejected' && row.card.rejectedFromStageName && <small>Rejected after {row.card.rejectedFromStageName}</small>}</div> },
          { key: 'owner', label: 'Responsible team', width: '170px', value: row => pipelineStageOwnership(row.lane).label },
          { key: 'ats', label: 'ATS score', width: '100px', value: row => recruitmentEligibility(row.card).showScore ? row.card.atsScore ?? '' : recruitmentEligibility(row.card).label, render: row => <RecruitmentEligibilityBadge row={row.card} showScore /> },
          { key: 'interview', label: 'Interview score', width: '120px', value: row => row.card.interviewScore ?? '', render: row => row.card.interviewScore == null ? '-' : `${row.card.interviewScore.toFixed(1)} / 100` },
          { key: 'sla', label: 'SLA', width: '160px', value: row => { const sla = slaState(row.lane, row.card, elapsedAt(loadedAt)); return `${sla.label} ${sla.clock}` }, render: row => <CandidateSlaClock lane={row.lane} card={row.card} loadedAt={loadedAt} /> },
          { key: 'timeInStage', label: 'Time in stage', width: '145px', value: row => row.lane.isTerminal ? '' : row.card.elapsedSeconds + (row.card.stageStatus === 'Paused' ? 0 : elapsedAt(loadedAt)), render: row => row.lane.isTerminal ? '—' : <CandidateElapsedClock card={row.card} loadedAt={loadedAt} /> },
          { key: 'status', label: 'Status', width: '110px', value: row => row.lane.isTerminal ? 'Completed' : row.card.stageStatus },
          { key: 'entered', label: 'Entered', width: '170px', value: row => row.card.enteredAtUtc, render: row => new Date(row.card.enteredAtUtc).toLocaleString('en-IN') },
          { key: 'actions', label: 'Actions', width: '390px', sortable: false, filterable: false, render: row => <Space className="pipeline-table-actions" size={4} wrap>
            {onOpenCandidate && <Button size="small" onClick={() => onOpenCandidate(row.card.candidateId, row.card.applicationId)}>Profile</Button>}
            <Button size="small" icon={<HistoryOutlined />} onClick={() => void openHistory(row.card)}>History</Button>
            {onScheduleInterview && row.lane.stageType === 'Interview' && <Button size="small" icon={<CalendarOutlined />} onClick={() => onScheduleInterview(row.card.applicationId)}>Schedule</Button>}
            {!!row.lane.processDocumentRequirements?.length && <Button size="small" icon={<FileProtectOutlined />} onClick={() => setDocumentDraft({ lane: row.lane, card: row.card })}>Documents</Button>}
            <RecruitmentNegotiationAction applicationId={row.card.applicationId} onSaved={async () => { await loadBoard(positionId, postingId || undefined) }} />
            <RecruitmentCandidateActionManager applicationId={row.card.applicationId} candidateName={row.card.candidateName} stageName={row.lane.stageName} stageType={row.lane.stageType} />
            {isRecoveryLane(row.lane) && <Button size="small" icon={<RollbackOutlined />} loading={recoveryLoading} onClick={() => void openRecovery(row.lane, [row.card])}>Return</Button>}
            {!row.lane.isTerminal && (row.card.stageStatus === 'Paused' ? <Button size="small" icon={<PlayCircleOutlined />} onClick={() => void resumeApplication(row.card)}>Resume</Button> : row.lane.allowPause && <Button size="small" icon={<PauseCircleOutlined />} onClick={() => setPauseDraft({ card: row.card, reason: '' })}>Pause SLA</Button>)}
            {(!row.lane.isTerminal || isRecoveryLane(row.lane)) && <Select size="small" placeholder="Next action" popupMatchSelectWidth={false} onDropdownVisibleChange={open => open && void loadTransitions(row.card.applicationId)} notFoundContent="No allowed action" options={(transitions[row.card.applicationId] ?? []).map(item => ({ value: item.id, label: item.actionLabel }))} onChange={id => { const transition = (transitions[row.card.applicationId] ?? []).find(item => item.id === id); if (transition) setTransitionDraft({ card: row.card, transition, reason: '' }) }} />}
            {canDelete && <RecruitmentDeleteConfirm kind="applications" recordId={row.card.applicationId} title="Delete this application?" description="The application and ATS data are deleted; the candidate profile and resume are retained." okText="Delete" okButtonProps={{ danger: true }} onConfirm={() => removeApplication(row.card)}><Button danger size="small" icon={<DeleteOutlined />}>Delete</Button></RecruitmentDeleteConfirm>}
          </Space> },
        ]}
      /></Card>}
      </div>
    </>}
    <Modal open={!!transitionDraft} title={transitionDraft ? `${transitionDraft.transition.actionLabel}: ${transitionDraft.card.candidateName}` : 'Move candidate'} confirmLoading={transitionSaving} onCancel={() => { if (!transitionSaving) { setTransitionDraft(null); agenticPipeline.cancel() } }} onOk={() => void performTransition()} okButtonProps={{ disabled: Boolean(transitionDraft?.transition.requiresReason && !transitionDraft.reason.trim()) }}>
      {transitionDraft && <Form layout="vertical"><p>This controlled action is audit logged. A mapped approval workflow starts automatically.</p><Form.Item label="Reason / note" required={transitionDraft.transition.requiresReason}><Input.TextArea rows={4} value={transitionDraft.reason} onChange={event => setTransitionDraft({ ...transitionDraft, reason: event.target.value })} placeholder="Add a clear decision note." /></Form.Item></Form>}
    </Modal>
    <Modal open={!!pauseDraft} title={pauseDraft ? `Pause SLA: ${pauseDraft.card.candidateName}` : 'Pause pipeline SLA'} onCancel={() => setPauseDraft(null)} onOk={() => void pauseApplication()} okText="Pause SLA" okButtonProps={{ disabled: !pauseDraft?.reason.trim() }}>
      {pauseDraft && <Form layout="vertical"><p>The stage timer stops until this application is resumed. Paused time is excluded from active SLA time, and the configured due-date policy is applied automatically. Both actions remain audit logged.</p><Form.Item label="Pause reason" required><Input.TextArea rows={4} value={pauseDraft.reason} onChange={event => setPauseDraft({ ...pauseDraft, reason: event.target.value })} placeholder="Why is this application being put on hold?" /></Form.Item></Form>}
    </Modal>
    <Modal data-testid="pipeline-recovery-dialog" open={!!recoveryDraft} title={recoveryDraft ? `Return ${recoveryDraft.cards.length} candidate(s)` : 'Return candidates'} confirmLoading={recoveryLoading} okText="Return selected" onOk={() => void performRecovery()} onCancel={() => setRecoveryDraft(null)} okButtonProps={{ disabled: !recoveryDraft || Boolean(recoveryDraft.transitions.find(row => row.id === recoveryDraft.transitionId)?.requiresReason && !recoveryDraft.reason.trim()) }}>
      {recoveryDraft && <Form layout="vertical"><p>The configured recovery route reopens each selected application while retaining its rejection and stage-time history.</p><Form.Item label="Return route" required><Select value={recoveryDraft.transitionId} options={recoveryDraft.transitions.map(row => ({ value: row.id, label: row.actionLabel }))} onChange={transitionId => setRecoveryDraft({ ...recoveryDraft, transitionId })} /></Form.Item><Form.Item label="Reason / note" required={recoveryDraft.transitions.find(row => row.id === recoveryDraft.transitionId)?.requiresReason}><Input.TextArea rows={3} value={recoveryDraft.reason} onChange={event => setRecoveryDraft({ ...recoveryDraft, reason: event.target.value })} placeholder="Why is this candidate being returned?" /></Form.Item></Form>}
    </Modal>
    <Drawer open={!!documentDraft} width="min(900px, 96vw)" title={documentDraft ? `${documentDraft.card.candidateName} · ${documentDraft.lane.stageName} documents` : 'Stage documents'} onClose={() => setDocumentDraft(null)}>
      {documentDraft && board && <RecruitmentProcessDocumentPanel clientId={board.clientId} applicationId={documentDraft.card.applicationId} pipelineStageId={documentDraft.lane.stageId} requirements={documentDraft.lane.processDocumentRequirements ?? []} title="Candidate MoM, score annexure, proposal and joining documents" />}
    </Drawer>
    <Drawer data-testid="candidate-stage-history" open={!!historyCard} width="min(860px, 96vw)" title={historyCard ? `${historyCard.candidateName} · stage history` : 'Stage history'} onClose={() => { historyRequest.current += 1; setHistoryCard(null) }}>
      {historyLoading ? <Card loading /> : !historyRows.length ? <Empty description="No stage history recorded." /> : <RecruitmentJourneyPath visits={historyRows} renderDetails={row => <div><p>{formatClock(row.activeDurationSeconds * 1000)} active{row.pausedDurationSeconds > 0 ? ` · ${formatClock(row.pausedDurationSeconds * 1000)} paused` : ''}</p>{row.outcomeCode && <Tag color={row.outcomeCode === 'IMPORTED_OFFER' ? 'blue' : undefined}>{row.outcomeCode === 'IMPORTED_OFFER' ? 'Completed via bulk offer import' : row.outcomeCode.replaceAll('_', ' ')}</Tag>}{row.isSlaBreached && <Tag color="orange">Stage SLA breached</Tag>}{row.reason && <p>{row.reason}</p>}{row.exitedAtUtc && <small>Exited {new Date(row.exitedAtUtc).toLocaleString('en-IN')}</small>}<small>Recorded by {row.changedByName || 'System'}</small></div>} />}
    </Drawer>
  </section>
}

function CandidateCard({ lane, card, loadedAt, transitions, recoverySelected, onRecoverySelected, onLoadTransitions, onOpen, onHistory, onSchedule, onDocuments, onDelete, onPause, onResume, onTransition }: {
  lane: RecruitmentPipelineBoardLane
  card: RecruitmentPipelineBoardCard
  loadedAt: number
  transitions: RecruitmentPipelineTransition[]
  recoverySelected?: boolean
  onRecoverySelected?: (selected: boolean) => void
  onLoadTransitions: () => void
  onOpen?: () => void
  onHistory: () => void
  onSchedule?: () => void
  onDocuments?: () => void
  onDelete?: () => void
  onPause: () => void
  onResume: () => void
  onTransition: (transition: RecruitmentPipelineTransition) => void
}) {
  return <Card size="small" className="pipeline-card" data-testid={`pipeline-candidate-${card.applicationId}`}>
    {lane.stageType === 'Interview' && <RecruitmentInterviewRounds applicationId={card.applicationId} editable={false} onSchedule={onSchedule} />}
    {card.positionTitle && <div data-testid="candidate-job" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere', marginBottom: 8 }}><strong>{card.positionTitle}</strong>{card.positionCode && <div>{card.positionCode}</div>}</div>}
    <div className={`pipeline-card-name ${onRecoverySelected ? 'has-selection' : ''}`}>{onRecoverySelected && <Checkbox aria-label={`Select ${card.candidateName} for return`} checked={recoverySelected} onChange={event => onRecoverySelected(event.target.checked)} />}<strong title={card.candidateName}>{card.candidateName}</strong><RecruitmentEligibilityBadge row={card} showScore />{card.interviewScore != null && <Tag color={card.interviewScore >= 60 ? 'green' : 'orange'}>Interview {card.interviewScore.toFixed(1)}</Tag>}</div>
    {card.workLocationName && <div className="pipeline-card-meta"><span>Work location: {card.workLocationName}</span></div>}
    <div className="pipeline-card-meta"><span><UserOutlined /> {card.applicationCode}</span><span className="pipeline-card-email" title={card.candidateEmail}>{card.candidateEmail}</span>{lane.stageType === 'Rejected' && card.rejectedFromStageName && <span><RollbackOutlined /> Rejected after {card.rejectedFromStageName}{card.rejectedAtUtc ? ` · ${new Date(card.rejectedAtUtc).toLocaleString('en-IN')}` : ''}</span>}{!lane.isTerminal && <span data-testid="stage-elapsed-clock"><ClockCircleOutlined /> In stage <CandidateElapsedClock card={card} loadedAt={loadedAt} /></span>}{card.pausedDurationSeconds > 0 && <span>Paused total: {formatClock(card.pausedDurationSeconds * 1000)}</span>}<span>Status: {lane.isTerminal ? 'Completed' : card.stageStatus}</span>{card.pendingBlockingActionCount > 0 && <Tag color="gold">{card.pendingBlockingActionCount} required action pending</Tag>}{card.failedActionCount > 0 && <Tag color="error">{card.failedActionCount} automation failed</Tag>}</div>
    <div className="pipeline-card-footer"><CandidateSlaClock lane={lane} card={card} loadedAt={loadedAt} testId="sla-clock" /><Space size={4} wrap>
      {onOpen && <Button size="small" onClick={onOpen}>Profile</Button>}
      <Button size="small" icon={<HistoryOutlined />} onClick={onHistory}>History</Button>
      {onSchedule && <Button size="small" icon={<CalendarOutlined />} onClick={onSchedule}>Schedule</Button>}
      {onDocuments && <Button size="small" icon={<FileProtectOutlined />} onClick={onDocuments}>Documents</Button>}
      <RecruitmentNegotiationAction applicationId={card.applicationId} onSaved={onLoadTransitions} />
      <RecruitmentCandidateActionManager applicationId={card.applicationId} candidateName={card.candidateName} stageName={lane.stageName} stageType={lane.stageType} />
      {!lane.isTerminal && (card.stageStatus === 'Paused' ? <Button size="small" icon={<PlayCircleOutlined />} onClick={onResume}>Resume</Button> : lane.allowPause && <Button size="small" icon={<PauseCircleOutlined />} onClick={onPause}>Pause SLA</Button>)}
      {(!lane.isTerminal || isRecoveryLane(lane)) && <Select size="small" placeholder="Next action" style={{ minWidth: 130 }} popupMatchSelectWidth={false} onDropdownVisibleChange={open => open && onLoadTransitions()} notFoundContent="No allowed action" options={transitions.map(row => ({ value: row.id, label: row.actionLabel }))} onChange={id => { const transition = transitions.find(row => row.id === id); if (transition) onTransition(transition) }} />}
      {onDelete && <RecruitmentDeleteConfirm kind="applications" recordId={card.applicationId} title="Delete this application?" description="The application and ATS data are deleted; the candidate profile and resume are retained." okText="Delete" okButtonProps={{ danger: true }} onConfirm={onDelete}><Button danger size="small" icon={<DeleteOutlined />}>Delete</Button></RecruitmentDeleteConfirm>}
    </Space></div>
    <small>{lane.stageType} · entered {new Date(card.enteredAtUtc).toLocaleString('en-IN')}</small>
  </Card>
}

function elapsedAt(loadedAt: number, now = Date.now()) { return Math.max(0, Math.floor((now - loadedAt) / 1000)) }
function CandidateSlaClock({ lane, card, loadedAt, testId }: { lane: RecruitmentPipelineBoardLane; card: RecruitmentPipelineBoardCard; loadedAt: number; testId?: string }) {
  const now = usePipelineClock(!lane.isTerminal && card.stageStatus !== 'Paused')
  const sla = slaState(lane, card, elapsedAt(loadedAt, now))
  return <Tag data-testid={testId} className={`sla-chip ${sla.className}`}>{sla.label}{sla.clock && `: ${sla.clock}`}</Tag>
}
function CandidateElapsedClock({ card, loadedAt }: { card: RecruitmentPipelineBoardCard; loadedAt: number }) {
  const now = usePipelineClock(card.stageStatus !== 'Paused')
  const elapsed = card.elapsedSeconds + (card.stageStatus === 'Paused' ? 0 : elapsedAt(loadedAt, now))
  return <>{formatClock(elapsed * 1000)}</>
}
function slaState(lane: RecruitmentPipelineBoardLane, card: RecruitmentPipelineBoardCard, elapsedSinceLoad: number) {
  if (lane.isTerminal) return { label: 'Completed', className: 'safe', clock: '' }
  if (card.stageStatus === 'Paused') return { label: 'Paused', className: 'warning', clock: formatClock(card.elapsedSeconds * 1000) }
  if (!card.dueAtUtc) return { label: 'In stage', className: 'safe', clock: formatClock((card.elapsedSeconds + elapsedSinceLoad) * 1000) }
  const remaining = card.remainingSeconds - elapsedSinceLoad
  if (card.isSlaBreached || remaining < 0) return { label: 'Overdue', className: 'danger', clock: formatClock(Math.abs(remaining) * 1000) }
  if (card.isSlaWarning || remaining <= lane.slaWarningMinutes * 60) return { label: 'Due soon', className: 'warning', clock: formatClock(remaining * 1000) }
  return { label: 'On track', className: 'safe', clock: formatClock(remaining * 1000) }
}
function isRecoveryLane(lane: RecruitmentPipelineBoardLane) { return lane.isTerminal && ['Rejected', 'Withdrawn'].includes(lane.stageType) }
function formatClock(milliseconds: number) { const seconds = Math.max(0, Math.floor(milliseconds / 1000)); const days = Math.floor(seconds / 86400); const hours = Math.floor((seconds % 86400) / 3600); const minutes = Math.floor((seconds % 3600) / 60); const rest = seconds % 60; return `${days ? `${days}d ` : ''}${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}` }
