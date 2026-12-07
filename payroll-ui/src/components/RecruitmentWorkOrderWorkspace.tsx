import RecruitmentDeleteConfirm from './RecruitmentDeleteConfirm'
import { clientChoice, clientSelectProps } from './ClientOption'
import { useRecruitmentRefresh } from '../hooks/useRecruitmentRefresh'
import { apiUtcDate, apiUtcDateTimeInput, localDateTimeToApiUtc } from '../utils/apiDateTime'
import RecruitmentJourneyPath from './RecruitmentJourneyPath'
import { recruitmentDuration, recruitmentJobSla } from '../utils/recruitmentSla'
import RecruitmentMomSignature from './RecruitmentMomSignature'
import RecruitmentMomActions from './RecruitmentMomActions'
import { RecruitmentMomVersion } from './RecruitmentMomDetails'
import { PageHeaderPortal } from './layout/AppPageHeader'
import RecruitmentWorkOrderFields from './RecruitmentWorkOrderFields'
import RecruitmentBatchCandidateEditor from './RecruitmentBatchCandidateEditor'
import { useEffect, useMemo, useRef, useState } from 'react'
import { currentRecruitmentHiringCases } from '../services/recruitmentJobVersions'
import { Alert, Button, Card, Divider, Drawer, Empty, Form, Input, Modal, Select, Space, Tabs, Tag, Timeline, Tooltip, message } from 'antd'
import { ArrowLeftOutlined, ArrowRightOutlined, ClockCircleOutlined, DeleteOutlined, FileProtectOutlined, HistoryOutlined, PauseCircleOutlined, PlayCircleOutlined, PlusOutlined } from '@ant-design/icons'
import { useNavigate } from 'react-router-dom'
import { useAuthSession } from './AuthGate'
import { useRecruitmentAgenticTask } from './agentic/RecruitmentAgenticContext'
import { hasRecruitmentPermission } from '../utils/requisitionAccess'
import EntityAttachmentPanel from './EntityAttachmentPanel'
import { getClients } from '../services/payrollService'
import { getRecruitmentPipelineVersions, getRecruitmentPipelines } from '../services/recruitmentOrchestrationService'
import { advanceRecruitmentHiringCase, approveRecruitmentProfileBatch, createRecruitmentProfileBatch, deleteRecruitmentHiringCase, deleteRecruitmentWorkOrder, forwardRecruitmentProfileBatch, generateRecruitmentProcessDocument, getRecruitmentHiringCase, getRecruitmentHiringCases, getRecruitmentHiringCaseTransitions, getRecruitmentProcessDocuments, getRecruitmentProfileBatches, getRecruitmentWorkOrder, getRecruitmentWorkOrders, pauseRecruitmentHiringCase, resumeRecruitmentHiringCase, saveRecruitmentProcessDocument, saveRecruitmentWorkOrder, startRecruitmentHiringCase } from '../services/recruitmentCaseService'
import { getApplications } from '../services/recruitmentTalentService'
import type { Client, RecruitmentCandidateApplication } from '../types/payroll'
import type { RecruitmentPipelineTransition } from '../types/recruitmentOrchestration'
import type { RecruitmentHiringCase, RecruitmentProcessDocument, RecruitmentProfileSubmissionBatch, RecruitmentProfileSubmissionBatchItem, RecruitmentWorkOrder, SaveRecruitmentWorkOrder } from '../types/recruitmentCases'
import type { RecruitmentPipelineDisplayMode } from '../types/recruitmentPipelineView'
import { hiringTransitionLabel, isDivisionRejectionOutcome } from '../utils/recruitmentTransitions'
import RecruitmentRecordList from './RecruitmentRecordList'
import './RecruitmentWorkOrderWorkspace.css'

type WorkOrderDraft = SaveRecruitmentWorkOrder
type PublishedPipelineSla = { id: number; pipelineName: string; versionNumber: number; slaMode: string; overallSlaMinutes: number }

const blankWorkOrder = (clientId = 0): WorkOrderDraft => ({ id: 0, clientId, workOrderNumber: '', receivedAtUtc: apiUtcDateTimeInput(new Date()), receivedFrom: '', subject: '', remarks: '', status: 'Active', overallSlaMinutes: 0, lines: [] })
const dateTimeText = (value?: string | null) => value ? apiUtcDate(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : 'Not set'
const durationText = (minutes?: number | null) => minutes == null ? 'No target' : minutes === 0 ? 'Day 0' : `${(minutes / 1440).toFixed(minutes % 1440 ? 1 : 0)} days`
const formatStageDuration = recruitmentDuration
const remainingDuration = (job: RecruitmentHiringCase, now: number, syncedAt = now) => recruitmentJobSla(job, now, syncedAt).text

const statusColor = (status: string) => status === 'Completed' ? 'green' : status === 'Active' ? 'blue' : status === 'On Hold' ? 'orange' : ['Cancelled', 'Rejected'].includes(status) ? 'red' : 'default'

export default function RecruitmentWorkOrderWorkspace({ initialClientId = 0, clientScopeManaged = false, displayMode = 'pipeline', postInterview = false }: { initialClientId?: number; clientScopeManaged?: boolean; displayMode?: RecruitmentPipelineDisplayMode; postInterview?: boolean }) {
  const session = useAuthSession()
  const navigate = useNavigate()
  const canDelete = Boolean(session?.user.permissions.includes('settings.manage'))
  const [clients, setClients] = useState<Client[]>([])
  const [clientId, setClientId] = useState(initialClientId)
  const [workOrders, setWorkOrders] = useState<RecruitmentWorkOrder[]>([])
  const [agenticContextReady, setAgenticContextReady] = useState(false)
  const [cases, setCases] = useState<RecruitmentHiringCase[]>([])
  const [casesSyncedAt, setCasesSyncedAt] = useState(Date.now())
  const [draft, setDraft] = useState<WorkOrderDraft>(() => blankWorkOrder(initialClientId))
  const [editorOpen, setEditorOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [pipelineSlaLoading, setPipelineSlaLoading] = useState(false)
  const [publishedPipelineSlas, setPublishedPipelineSlas] = useState<PublishedPipelineSla[]>([])
  const [selectedWorkOrder, setSelectedWorkOrder] = useState<RecruitmentWorkOrder | null>(null)
  const [selectedCase, setSelectedCase] = useState<RecruitmentHiringCase | null>(null)
  const [caseSyncedAt, setCaseSyncedAt] = useState(Date.now())
  const [clockNow, setClockNow] = useState(Date.now())
  const [stageLogOpen, setStageLogOpen] = useState(false)
  const [processDocuments, setProcessDocuments] = useState<RecruitmentProcessDocument[]>([])
  const [documentSaving, setDocumentSaving] = useState(false)
  const [signatureDocument, setSignatureDocument] = useState<RecruitmentProcessDocument | null>(null)
  const [candidateApplications, setCandidateApplications] = useState<RecruitmentCandidateApplication[]>([])
  const [profileBatches, setProfileBatches] = useState<RecruitmentProfileSubmissionBatch[]>([])
  const [selectedApplicationIds, setSelectedApplicationIds] = useState<number[]>([])
  const [batchSaving, setBatchSaving] = useState(false)
  const batchInFlight = useRef(false)
  const [editingCandidate, setEditingCandidate] = useState<RecruitmentProfileSubmissionBatchItem | null>(null)
  const canUpdateCandidate = Boolean(session?.user.permissions.some(permission => ['recruitment.manage', 'settings.manage'].includes(permission)))
  const [caseActionBusy, setCaseActionBusy] = useState(false)
  const [caseActionError, setCaseActionError] = useState('')
  const [caseActionDialog, setCaseActionDialog] = useState<'pause' | 'advance' | null>(null)
  const [caseActionReason, setCaseActionReason] = useState('')
  const [caseDialogError, setCaseDialogError] = useState('')
  const [caseTransitions, setCaseTransitions] = useState<RecruitmentPipelineTransition[]>([])
  const [selectedCaseOutcome, setSelectedCaseOutcome] = useState('ADVANCE')
  const deepLinkOpened = useRef('')
  const queryParams = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search)
  const requestedWorkOrderId = Number(queryParams.get('workOrderId') || 0)
  const requestedHiringCaseId = Number(queryParams.get('hiringCaseId') || 0)
  const requestedStageLog = queryParams.get('stageLog') === '1'

  const load = async (stillSafe: () => boolean = () => true) => {
    setAgenticContextReady(false)
    const [orders, hiringCases] = await Promise.all([getRecruitmentWorkOrders(clientId), getRecruitmentHiringCases(clientId, true)])
    if (!stillSafe()) return false
    setWorkOrders(orders); setCases(hiringCases); setCasesSyncedAt(Date.now())
    setAgenticContextReady(true)
  }
  useRecruitmentRefresh(clientId, stillSafe => load(stillSafe), !editorOpen && !saving && !documentSaving && !batchSaving && !caseActionBusy && !selectedCase)
  useEffect(() => { void getClients(true).then(setClients) }, [])
  useEffect(() => { setClientId(initialClientId) }, [initialClientId])
  useEffect(() => { void load() }, [clientId])
  useEffect(() => {
    if (!editorOpen || !draft.clientId) {
      setPipelineSlaLoading(false)
      setPublishedPipelineSlas([])
      return
    }
    let cancelled = false
    setPipelineSlaLoading(true)
    void (async () => {
      try {
        const definitions = (await getRecruitmentPipelines(draft.clientId)).filter(definition => definition.isActive)
        const groups = await Promise.all(definitions.map(async definition => ({ definition, versions: await getRecruitmentPipelineVersions(definition.id) })))
        const rows = groups.flatMap(({ definition, versions }) => versions
          .filter(version => version.status === 'Published'
            && ['Position', 'Hybrid'].includes(version.scopeType ?? 'Application')
            && (!definition.currentPublishedVersionId || definition.currentPublishedVersionId === version.id))
          .map(version => ({ id: version.id, pipelineName: definition.pipelineName, versionNumber: version.versionNumber, slaMode: version.slaMode ?? 'StageEntry', overallSlaMinutes: version.overallSlaMinutes ?? 0 })))
        if (!cancelled) setPublishedPipelineSlas(rows)
      } catch {
        if (!cancelled) setPublishedPipelineSlas([])
      } finally {
        if (!cancelled) setPipelineSlaLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [draft.clientId, editorOpen])
  useEffect(() => {
    const timer = window.setInterval(() => setClockNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [])

  const currentCases = useMemo(() => currentRecruitmentHiringCases(cases), [cases])
  const postInterviewCases = useMemo(() => currentCases.filter(row => row.isPostInterviewStage), [currentCases])
  const historicalCases = useMemo(() => cases.filter(row => !currentCases.some(current => current.id === row.id)), [cases, currentCases])
  const historicalSelection = Boolean(selectedCase && historicalCases.some(row => row.id === selectedCase.id))


  const openNew = () => { setDraft(blankWorkOrder(clientId)); setEditorOpen(true) }
  const openEdit = async (row: RecruitmentWorkOrder) => {
    const detail = await getRecruitmentWorkOrder(row.id)
    if (!detail) return message.error('Unable to load this work order.')
    setDraft({ ...detail, receivedAtUtc: apiUtcDateTimeInput(detail.receivedAtUtc), overallSlaMinutes: 0, lines: detail.lines.map(line => ({ ...line })) })
    setEditorOpen(true)
  }
  const patchDraft = (patch: Partial<WorkOrderDraft>) => setDraft(current => ({ ...current, ...patch }))

  const agenticWorkOrder = useRecruitmentAgenticTask({
    id: 'work-order', clientId,
    enabled: !postInterview && hasRecruitmentPermission(session?.user, 'recruitment.work-order.manage'),
    ready: agenticContextReady && !saving && clients.some(row => row.id === clientId),
    run: async context => {
      if (context.clientId !== clientId) return
      const scoped = workOrders.filter(row => row.clientId === clientId)
      const existing = scoped.find(row => row.id === context.workOrderId)
      const choice = existing?.id ?? (scoped.length ? await agenticWorkOrder.choose({
        title: 'Which work order would you like to prepare?',
        description: 'Review and save it in the existing work-order editor.',
        choices: [{ value: 'new', label: 'Create a new work order' }, ...scoped.map(row => ({ value: row.id, label: row.workOrderNumber, description: row.status }))],
        initialValue: 'new',
      }) : 'new')
      if (choice == null) return agenticWorkOrder.cancel()
      const selected = scoped.find(row => row.id === Number(choice))
      if (selected) await openEdit(selected)
      else if (choice === 'new') openNew()
    },
  })

  const save = async () => {
    if (!draft.clientId) return message.warning('Select the client that issued this work order.')
    if (!draft.workOrderNumber.trim() || !draft.receivedAtUtc) return message.warning('Work order number and received time are required.')
    setSaving(true)
    const clientName = clients.find(row => row.id === draft.clientId)?.name || draft.receivedFrom
    const response = await saveRecruitmentWorkOrder({ ...draft, receivedFrom: clientName, subject: '', receivedAtUtc: localDateTimeToApiUtc(draft.receivedAtUtc), overallSlaMinutes: 0 })
    setSaving(false)
    if (!response.ok || !response.data) return
    if (response.data.slaLaunchMessage) {
      if (/started/i.test(response.data.slaLaunchMessage)) message.success(response.data.slaLaunchMessage)
      else message.warning(response.data.slaLaunchMessage)
    }
    setEditorOpen(false); await load()
    if (agenticWorkOrder.active) agenticWorkOrder.complete('Work order saved.', { workOrderId: response.data.id })
    else setSelectedWorkOrder(response.data)
  }

  const viewWorkOrder = async (row: RecruitmentWorkOrder) => setSelectedWorkOrder(await getRecruitmentWorkOrder(row.id))
  const addHiringRequest = (workOrder: RecruitmentWorkOrder) => {
    setSelectedWorkOrder(null)
    navigate(`/recruitment/requisitions?new=1&clientId=${workOrder.clientId}&workOrderId=${workOrder.id}`)
  }
  const removeWorkOrder = async (row: RecruitmentWorkOrder) => {
    const response = await deleteRecruitmentWorkOrder(row.id)
    if (!response.ok) throw new Error(response.error)
    if (selectedWorkOrder?.id === row.id) setSelectedWorkOrder(null)
    await load()
  }
  const viewCase = async (row: RecruitmentHiringCase) => {
    setCaseActionError('')
    const [detail, documents, batches, transitions] = await Promise.all([getRecruitmentHiringCase(row.id), getRecruitmentProcessDocuments(row.id), postInterview ? Promise.resolve([]) : getRecruitmentProfileBatches(row.id), getRecruitmentHiringCaseTransitions(row.id)])
    const applications = !postInterview && detail?.positionId ? await getApplications({ positionId: detail.positionId }) : []
    if (!detail) setCaseActionError('This hiring journey could not be loaded. Refresh the page and try again.')
    setSelectedCase(detail); setCaseSyncedAt(Date.now()); setProcessDocuments(documents); setProfileBatches(batches); setCandidateApplications(applications); setSelectedApplicationIds([]); setCaseTransitions(transitions); setSelectedCaseOutcome(transitions[0]?.outcomeCode ?? 'ADVANCE')
  }
  const agenticJourney = useRecruitmentAgenticTask({
    id: 'hiring-journey', clientId,
    enabled: hasRecruitmentPermission(session?.user, 'recruitment.hiring-case.manage'),
    ready: agenticContextReady && !caseActionBusy,
    run: async context => {
      if (context.clientId !== clientId) return
      const eligible = currentCases.filter(row => row.clientId === clientId && !['Cancelled', 'Completed'].includes(row.status))
      const matches = eligible.filter(row => context.positionId ? row.positionId === context.positionId
        : context.requisitionId ? row.requisitionId === context.requisitionId
        : context.workOrderId ? row.workOrderId === context.workOrderId : false)
      const selectedId = matches.length === 1 ? matches[0].id : await agenticJourney.choose({
        title: 'Which hiring journey would you like to review?',
        description: 'Review stage documents, MoM/signatures and the existing Move action. Its evidence and approval checks remain in force.',
        choices: eligible.map(row => ({ value: row.id, label: `${row.positionName} · ${row.workOrderNumber}`, description: `${row.currentStageName} · ${row.status}` })),
      })
      if (selectedId == null) return agenticJourney.cancel()
      const selected = eligible.find(row => row.id === Number(selectedId))
      if (selected) await viewCase(selected)
    },
  })
  const profileBatchTask = useRecruitmentAgenticTask({ id: 'profile-batches', clientId, enabled: hasRecruitmentPermission(session?.user, 'recruitment.hiring-case.manage'), ready: agenticContextReady && !batchSaving,
    run: async context => {
      const available = currentCases.filter(row => row.clientId === clientId && !['Cancelled', 'Completed', 'Superseded'].includes(row.status))
      const selectedId = await profileBatchTask.choose({ title: 'Which job’s candidate profiles should we work on in bulk?', description: 'Select the applications in the existing review. You can create a batch, review it, approve it or forward an approved batch.',
        choices: available.map(row => ({ value: row.id, label: `${row.positionName} · ${row.workOrderNumber}` })),
        initialValue: available.find(row => context.positionId && row.positionId === context.positionId)?.id,
      })
      const selected = available.find(row => row.id === Number(selectedId))
      if (!selected) return profileBatchTask.cancel()
      await viewCase(selected)
    },
  })
  useEffect(() => {
    const key = requestedHiringCaseId ? `case-${requestedHiringCaseId}-${requestedStageLog}` : requestedWorkOrderId ? `order-${requestedWorkOrderId}` : ''
    if (!key || deepLinkOpened.current === key) return
    if (requestedHiringCaseId) {
      const row = cases.find(item => item.id === requestedHiringCaseId)
      if (!row) return
      deepLinkOpened.current = key
      setStageLogOpen(requestedStageLog)
      void viewCase(row)
      return
    }
    const row = workOrders.find(item => item.id === requestedWorkOrderId)
    if (!row) return
    deepLinkOpened.current = key
    void viewWorkOrder(row)
  }, [cases, requestedHiringCaseId, requestedStageLog, requestedWorkOrderId, workOrders])
  const removeHiringCase = async (row: RecruitmentHiringCase) => {
    const response = await deleteRecruitmentHiringCase(row.id)
    if (!response.ok) throw new Error(response.error)
    if (selectedCase?.id === row.id) setSelectedCase(null)
    await load()
  }

  const prepareStart = async (workOrder: RecruitmentWorkOrder, line: RecruitmentWorkOrder['lines'][number]) => {
    if (!line.requisitionId) {
      navigate(`/recruitment/requisitions?new=1&clientId=${workOrder.clientId}&workOrderId=${workOrder.id}&workOrderLineId=${line.id}`)
      return
    }
    const definitions = await getRecruitmentPipelines(workOrder.clientId)
    const versionGroups = await Promise.all(definitions.map(async definition => ({ definition, versions: await getRecruitmentPipelineVersions(definition.id) })))
    const options = versionGroups.flatMap(group => group.versions
      .filter(version => version.status === 'Published' && ['Position', 'Hybrid'].includes(version.scopeType ?? 'Application') && (!group.definition.currentPublishedVersionId || group.definition.currentPublishedVersionId === version.id))
      .map(version => ({ ...version, label: `${group.definition.pipelineName} · v${version.versionNumber} · ${version.slaMode === 'CumulativeFromAnchor' ? 'Cumulative SLA' : 'Stage SLA'}` })))
    if (!options.length) return message.warning('Publish a Position or Hybrid pipeline for this client first.')
    if (options.length > 1) return message.warning('Keep one current Position or Hybrid pipeline for automatic SLA start.')
    const response = await startRecruitmentHiringCase(line.id, options[0].id)
    if (!response.ok || !response.data) return
    setSelectedCase(response.data); setCaseSyncedAt(Date.now()); setProcessDocuments([]); setSelectedWorkOrder(null); await load()
  }

  const prepareProcessDocument = async (documentType: string, templateId?: number | null, pipelineStageId = activeStage?.pipelineStageId) => {
    if (!selectedCase || !pipelineStageId) return
    setDocumentSaving(true)
    const response = await saveRecruitmentProcessDocument({ id: 0, clientId: selectedCase.clientId, hiringCaseId: selectedCase.id, applicationId: null, interviewId: null, pipelineStageId, documentType, templateId: templateId || null, attachmentPublicId: null, status: 'Draft', workflowInstanceId: null })
    setDocumentSaving(false)
    if (response.ok && response.data) setProcessDocuments(await getRecruitmentProcessDocuments(selectedCase.id))
  }

  const markProcessDocumentSigned = async (document: RecruitmentProcessDocument) => {
    const response = await saveRecruitmentProcessDocument({ ...document, status: 'Signed' })
    if (response.ok && selectedCase) setProcessDocuments(await getRecruitmentProcessDocuments(selectedCase.id))
  }

  const openSignature = (document: RecruitmentProcessDocument) => setSignatureDocument(document)

  const generateProcessDocument = async (document: RecruitmentProcessDocument) => {
    setDocumentSaving(true)
    const response = await generateRecruitmentProcessDocument(document.id)
    setDocumentSaving(false)
    if (response.ok && selectedCase) setProcessDocuments(await getRecruitmentProcessDocuments(selectedCase.id))
  }

  const pause = () => {
    if (!selectedCase || pauseBlockedReason) return setCaseActionError(pauseBlockedReason || 'This SLA cannot be paused right now.')
    setCaseActionError('')
    setCaseActionReason('')
    setCaseDialogError('')
    setCaseActionDialog('pause')
  }
  const submitPause = async () => {
    if (!selectedCase) return
    if (caseActionReason.trim().length < 3) return setCaseDialogError('Enter a clear reason using at least 3 characters.')
    setCaseDialogError(''); setCaseActionBusy(true)
    const response = await pauseRecruitmentHiringCase(selectedCase.id, caseActionReason.trim())
    setCaseActionBusy(false)
    if (!response.ok || !response.data) {
      const error = response.error || 'The SLA could not be paused.'
      setCaseDialogError(error); setCaseActionError(error); return
    }
    setCaseActionDialog(null); setSelectedCase(response.data); setCaseSyncedAt(Date.now()); await load()
  }
  const resume = async () => {
    if (!selectedCase || !activeStage?.isPaused) return setCaseActionError('This stage SLA is not paused.')
    setCaseActionError(''); setCaseActionBusy(true)
    const response = await resumeRecruitmentHiringCase(selectedCase.id)
    setCaseActionBusy(false)
    if (!response.ok || !response.data) return setCaseActionError(response.error || 'The SLA could not be resumed.')
    setSelectedCase(response.data); setCaseSyncedAt(Date.now()); await load()
  }
  const advance = () => {
    if (!selectedCase || moveBlockedReason) return setCaseActionError(moveBlockedReason || 'This hiring journey cannot move right now.')
    setCaseActionError('')
    setCaseActionReason('')
    setCaseDialogError('')
    setSelectedCaseOutcome(caseTransitions[0]?.outcomeCode ?? 'ADVANCE')
    setCaseActionDialog('advance')
  }
  const submitAdvance = async () => {
    if (!selectedCase) return
    if (caseTransitions.find(row => row.outcomeCode === selectedCaseOutcome)?.requiresReason && caseActionReason.trim().length < 3) return setCaseDialogError('Enter a clear reason using at least 3 characters.')
    setCaseDialogError(''); setCaseActionBusy(true)
    const response = await advanceRecruitmentHiringCase(selectedCase.id, caseActionReason.trim(), selectedCaseOutcome)
    setCaseActionBusy(false)
    if (!response.ok || !response.data) {
      const error = response.error || 'The stage could not be moved.'
      setCaseDialogError(error); setCaseActionError(error); return
    }
    const transitions = await getRecruitmentHiringCaseTransitions(response.data.id)
    setCaseActionDialog(null); setSelectedCase(response.data); setCaseTransitions(transitions); setSelectedCaseOutcome(transitions[0]?.outcomeCode ?? 'ADVANCE'); setCaseSyncedAt(Date.now()); await load()
    if (response.data.advanceStatus === 'Pending Approval') message.info(response.data.advanceMessage || 'Stage movement is pending in My Tasks.')
    else message.success(response.data.advanceMessage || 'Hiring case moved in the pipeline.')
    if (agenticJourney.active) {
      agenticJourney.complete(response.data.advanceStatus === 'Pending Approval'
        ? 'Stage movement submitted; it is pending the configured workflow approval.'
        : `Hiring journey moved to ${response.data.currentStageName || response.data.status}.`, {
        workOrderId: response.data.workOrderId,
        ...(response.data.requisitionId ? { requisitionId: response.data.requisitionId } : {}),
        ...(response.data.positionId ? { positionId: response.data.positionId } : {}),
      }, { suggestNext: response.data.advanceStatus !== 'Pending Approval' })
      setSelectedCase(null)
    }
  }

  const reloadProfileBatches = async () => {
    if (selectedCase) setProfileBatches(await getRecruitmentProfileBatches(selectedCase.id))
  }
  const profileBatchContext = () => ({ workOrderId: selectedCase?.workOrderId || 0, requisitionId: selectedCase?.requisitionId || 0, positionId: selectedCase?.positionId || 0,
    candidateId: 0, applicationId: 0, interviewId: 0, offerId: 0, rosterId: 0 })
  const createProfileBatch = async () => {
    if (batchInFlight.current) return
    if (!selectedCase || !selectedApplicationIds.length) return message.warning('Select at least one candidate application.')
    batchInFlight.current = true; setBatchSaving(true)
    try {
      const response = await createRecruitmentProfileBatch(selectedCase.id, selectedApplicationIds)
      if (response.ok) {
        setSelectedApplicationIds([]); await reloadProfileBatches()
        if (profileBatchTask.active) { profileBatchTask.complete('Candidate profile batch created. Its approval and forwarding remain separate actions.', profileBatchContext(), { suggestNext: false }); setSelectedCase(null) }
      }
    } finally { batchInFlight.current = false; setBatchSaving(false) }
  }
  const approveProfileBatch = async (id: number) => {
    if (batchInFlight.current) return
    batchInFlight.current = true; setBatchSaving(true)
    try {
      const response = await approveRecruitmentProfileBatch(id)
      if (response.ok) { await reloadProfileBatches(); if (profileBatchTask.active) { profileBatchTask.complete('Candidate profile batch approved. Forwarding remains a separate action.', profileBatchContext(), { suggestNext: false }); setSelectedCase(null) } }
    } finally { batchInFlight.current = false; setBatchSaving(false) }
  }
  const forwardProfileBatch = async (id: number) => {
    if (batchInFlight.current) return
    batchInFlight.current = true; setBatchSaving(true)
    try {
      const response = await forwardRecruitmentProfileBatch(id)
      if (response.ok) { await reloadProfileBatches(); if (profileBatchTask.active) { profileBatchTask.complete('Candidate profile batch forwarded through the existing client submission flow.', profileBatchContext(), { suggestNext: false }); setSelectedCase(null) } }
    } finally { batchInFlight.current = false; setBatchSaving(false) }
  }

  const activeStage = selectedCase?.stages.find(stage => stage.status === 'Active')
  const selectedCaseTransition = caseTransitions.find(row => row.outcomeCode === selectedCaseOutcome)
  const selectedCaseMovingBack = selectedCaseOutcome.startsWith('MOVE_BACK_TO_')
  const liveStageSeconds = (stage: RecruitmentHiringCase['stages'][number]) => stage.activeDurationSeconds + (stage.status === 'Active' && !stage.isPaused ? Math.max(0, Math.floor((clockNow - caseSyncedAt) / 1000)) : 0)
  const activeStageSeconds = activeStage ? liveStageSeconds(activeStage) : 0
  const caseEventItems = (selectedCase?.events ?? []).map(event => ({
    color: event.eventType === 'RejectedByDivision' ? 'red' : event.eventType === 'ProfilesReworkStarted' ? 'orange' : 'blue',
    children: <div><b>{event.eventTitle}</b><p>{event.eventDetails || 'No additional note.'}</p><small>{dateTimeText(event.createdAtUtc)} · {event.actorName || 'System'}</small></div>,
  })) ?? []
  const lastCohortRework = Math.max(0, ...(selectedCase?.events ?? []).filter(event => event.eventType === 'ProfilesReworkStarted').map(event => new Date(event.createdAtUtc).getTime()))
  const currentCohortDocument = (row: RecruitmentProcessDocument) => !['MOM', 'SIGNED_MOM'].includes(row.documentType) || (row.isCurrentJobMom && (!lastCohortRework || new Date(row.createdAtUtc).getTime() >= lastCohortRework))
  const documentRequirements = postInterview ? selectedCase?.stages.flatMap(stage => stage.processDocumentRequirements.filter(requirement => ['MOM', 'SIGNED_MOM'].includes(requirement.documentType) || stage.id === activeStage?.id)) ?? [] : activeStage?.processDocumentRequirements ?? []
  const missingRequiredDocuments = activeStage?.processDocumentRequirements.filter(requirement => {
    if (!requirement.isRequired) return false
    const document = processDocuments.find(row => row.pipelineStageId === activeStage.pipelineStageId && row.documentType === requirement.documentType && currentCohortDocument(row))
    if (!document) return true
    return Boolean(requirement.requiresSignature && (document.status !== 'Signed' || (!document.capturedSignaturesComplete && (['MOM', 'SIGNED_MOM'].includes(document.documentType) || !document.hasFinalSignedAttachment))))
  }) ?? []
  const pauseBlockedReason = historicalSelection ? 'This earlier journey is retained for history.' : !activeStage
    ? 'There is no active stage to pause.'
    : activeStage.isPaused
      ? 'This stage SLA is already paused.'
      : activeStage.allowPause === false
        ? 'SLA pause is disabled in this stage configuration.'
        : ''
  const moveBlockedReason = canDelete && !historicalSelection && selectedCase?.status !== 'Superseded' ? '' : historicalSelection ? 'Open the currently linked journey to take action; this earlier journey is retained for history.' : selectedCase?.status !== 'Active'
    ? 'Only an active hiring journey can move to another stage.'
    : !activeStage
      ? 'There is no active stage to move.'
      : activeStage.isPaused
        ? 'Resume the SLA before moving this hiring journey.'
        : selectedCase.advanceStatus === 'Pending Approval'
          ? selectedCase.advanceMessage || 'This stage movement is already awaiting approval in My Tasks.'
          : missingRequiredDocuments.length
            ? `Complete the required stage document${missingRequiredDocuments.length === 1 ? '' : 's'} first: ${missingRequiredDocuments.map(row => row.documentType.replaceAll('_', ' ')).join(', ')}.`
            : ''
  return <section className="work-order-workspace" data-testid="recruitment-work-orders">
    {postInterview && <><PageHeaderPortal slot="recruitment-page-controls"><Button onClick={() => void load()}>Refresh</Button></PageHeaderPortal>
      <Alert showIcon type="info" message="Individual agreed terms → One job MoM → Panel signatures → HR approval" />
      <RecruitmentRecordList<RecruitmentHiringCase> rows={postInterviewCases} title={row => row.positionName} subtitle={row => row.workOrderNumber} exportFileName="recruitment-mom"
        filters={[{ key: 'job', label: 'Job role', value: row => row.positionName }, { key: 'stage', label: 'Hiring stage', value: row => row.currentStageName }, { key: 'order', label: 'Work order', value: row => row.workOrderNumber }]}
        quickFilters={[...new Set(postInterviewCases.map(row => row.currentStageName).filter(Boolean))].map(stage => ({ key: stage, label: stage, tone: 'purple', matches: row => row.currentStageName === stage }))}
        actions={row => <Button type="primary" onClick={() => void viewCase(row)}>Open MoM / stage documents</Button>}
        emptyText="No hiring journeys have reached MoM signing yet." columns={[
        { key: 'positionName', label: 'Job' }, { key: 'workOrderNumber', label: 'Work order' },
        { key: 'currentStageName', label: 'Hiring stage' },
      ]} />
    </>}
    {!postInterview && <>
    <PageHeaderPortal slot="recruitment-page-controls"><Button data-testid="work-order-add" type="primary" icon={<PlusOutlined />} onClick={openNew}>Add work order</Button></PageHeaderPortal>
    {!clientScopeManaged && <Select allowClear value={clientId || undefined} placeholder="All accessible clients" {...clientSelectProps(clients.map(clientChoice))} onChange={value => setClientId(value || 0)} />}
    <Tabs className="work-order-list-tabs" items={[
      { key: 'orders', label: 'Work orders', children: <RecruitmentRecordList<RecruitmentWorkOrder> view={displayMode === 'table' ? 'Table' : 'Cards'} title={row => row.workOrderNumber} subtitle={row => row.subject || row.clientName}
        actions={row =>  <Space size={4} wrap><Button size="small" onClick={() => void viewWorkOrder(row)}>View</Button><Button size="small" onClick={() => void openEdit(row)}>Edit</Button>{canDelete && <RecruitmentDeleteConfirm kind="work-orders" recordId={row.id} title="Delete this work order?" description="Delete its live cumulative pipeline cases first. This cannot be undone." okText="Delete" okButtonProps={{ danger: true }} onConfirm={() => removeWorkOrder(row)}><Button danger size="small" icon={<DeleteOutlined />}>Delete</Button></RecruitmentDeleteConfirm>}</Space>}
        filters={[{ key: 'status', label: 'Status', value: row => row.status }, { key: 'client', label: 'Client', value: row => row.clientName || '' }]}
        quickFilters={[{ key: 'active', label: 'Active', tone: 'green', matches: row => row.status === 'Active' }, { key: 'completed', label: 'Completed', tone: 'purple', matches: row => row.status === 'Completed' }]}
        rows={workOrders}
        exportFileName="recruitment-work-orders"
        emptyText="No work order has been entered for this client."
        columns={[
          { key: 'workOrderNumber', label: 'Work order', width: '190px', render: row => <div className="pipeline-table-candidate"><strong>{row.workOrderNumber}</strong><small>{row.subject || 'No subject entered'}</small></div> },
          { key: 'clientName', label: 'Client', width: '180px' },
          { key: 'receivedAtUtc', label: 'Received', width: '170px', render: row => dateTimeText(row.receivedAtUtc) },
          { key: 'lineCount', label: 'Hiring requests', width: '130px' },
          { key: 'status', label: 'Status', width: '110px', render: row => <Tag color={statusColor(row.status)}>{row.status}</Tag> },

        ]} /> },
      { key: 'progress', label: 'Position-wise hiring progress', children: <RecruitmentRecordList<RecruitmentHiringCase> view={displayMode === 'table' ? 'Table' : 'Cards'} title={row => row.positionName} subtitle={row => row.workOrderNumber}
        actions={row =>  <Space size={4} wrap><Button size="small" onClick={() => void viewCase(row)}>Open</Button>{canDelete && <RecruitmentDeleteConfirm kind="hiring-cases" recordId={row.id} title="Delete this hiring journey?" description="Only empty test journeys can be deleted safely." okText="Delete" okButtonProps={{ danger: true }} onConfirm={() => removeHiringCase(row)}><Button danger size="small" icon={<DeleteOutlined />}>Delete</Button></RecruitmentDeleteConfirm>}</Space>}
        filters={[{ key: 'status', label: 'Status', value: row => row.status }, { key: 'stage', label: 'Hiring stage', value: row => row.currentStageName || 'Completed' }, { key: 'order', label: 'Work order', value: row => row.workOrderNumber }]}
        quickFilters={[{ key: 'active', label: 'Active', tone: 'green', matches: row => row.status === 'Active' }, { key: 'completed', label: 'Completed', tone: 'purple', matches: row => row.status === 'Completed' }, { key: 'overdue', label: 'Overdue', tone: 'red', matches: row => row.status === 'Active' && Boolean(row.overallDueAtUtc && new Date(row.overallDueAtUtc).getTime() < clockNow) }]}
        rows={currentCases}
        exportFileName="recruitment-hiring-journeys"
        emptyText="No governed hiring journey has started for this client."
        columns={[
          { key: 'positionName', label: 'Position', width: '200px', render: row => <div className="pipeline-table-candidate"><strong>{row.positionName}</strong><small>{row.workOrderNumber}</small></div> },
          { key: 'pipelineName', label: 'Pipeline', width: '190px' },
          { key: 'currentStageName', label: 'Current stage', width: '180px', render: row => row.currentStageName || 'Completed' },
          { key: 'currentStakeholderCode', label: 'Stakeholder', width: '160px', render: row => row.currentStakeholderCode || 'Unassigned' },
          { key: 'overallDueAtUtc', label: 'Overall due', width: '170px', render: row => <div className="pipeline-table-candidate"><span>{dateTimeText(row.overallDueAtUtc)}</span>{row.status === 'Active' && <small><ClockCircleOutlined /> {remainingDuration(row, clockNow, casesSyncedAt)}</small>}</div> },
          { key: 'status', label: 'Status', width: '110px', render: row => <Tag color={statusColor(row.status)}>{row.status}</Tag> },

        ]} /> },
      ...(historicalCases.length ? [{ key: 'history', label: 'Earlier journeys', children: <RecruitmentRecordList<RecruitmentHiringCase>
        view={displayMode === 'table' ? 'Table' : 'Cards'} rows={historicalCases} title={row => row.positionName} subtitle={row => `Journey #${row.id}`}
        exportFileName="recruitment-journey-history" filters={[{ key: 'status', label: 'Status', value: row => row.status }]}
        columns={[{ key: 'workOrderNumber', label: 'Work order' }, { key: 'currentStageName', label: 'Stage' }, { key: 'status', label: 'Status' }]}
        actions={row => <Button onClick={() => void viewCase(row)}>View history</Button>} /> }] : []),
    ]} /></>}

    <Drawer width={860} title={draft.id ? `Edit ${draft.workOrderNumber}` : 'New client work order'} open={editorOpen} onClose={() => { if (!saving) { setEditorOpen(false); agenticWorkOrder.cancel() } }} extra={<Button data-testid="work-order-save" type="primary" loading={saving} onClick={() => void save()}>Save work order</Button>}>
      <Alert showIcon type="info" message="Pipeline-driven SLA" description="Record the approved work order here. When a role journey starts, its cumulative SLA and stage targets are applied automatically from the published client pipeline." />
      <div className="work-order-derived-sla" data-testid="work-order-derived-sla">
        <div><span>Overall SLA</span><small>Read-only · from published client pipeline</small></div>
        <Space size={[6, 6]} wrap>
          {!draft.clientId
            ? <Tag>Select client</Tag>
            : pipelineSlaLoading
              ? <Tag color="processing">Loading pipeline…</Tag>
              : publishedPipelineSlas.length
                ? publishedPipelineSlas.map(row => <Tag key={row.id} color={row.slaMode === 'CumulativeFromAnchor' ? 'purple' : 'blue'}>{row.pipelineName} · v{row.versionNumber} · {row.overallSlaMinutes > 0 ? durationText(row.overallSlaMinutes) : 'Stage-based SLA'}</Tag>)
                : <Tag color="warning">No published Position/Hybrid pipeline</Tag>}
        </Space>
      </div>
      <Form layout="vertical" className="work-order-form">
        <RecruitmentWorkOrderFields value={draft} clients={clients} clientDisabled={clientScopeManaged && initialClientId > 0}
          onChange={patch => patchDraft({ ...patch, ...(patch.clientId ? { receivedFrom: clients.find(row => row.id === patch.clientId)?.name || '' } : {}) })} />
      </Form>
    </Drawer>

    <Drawer width={980} title={selectedWorkOrder ? `${selectedWorkOrder.workOrderNumber} · ${selectedWorkOrder.clientName}` : 'Work order'} open={!!selectedWorkOrder} onClose={() => setSelectedWorkOrder(null)} extra={selectedWorkOrder && <Button data-testid="work-order-add-hiring-request" type="primary" icon={<PlusOutlined />} onClick={() => addHiringRequest(selectedWorkOrder)}>Add hiring request</Button>}>
      {selectedWorkOrder && <><div className="work-order-detail-strip"><div><span>Received</span><b>{dateTimeText(selectedWorkOrder.receivedAtUtc)}</b></div><div><span>Hiring requests</span><b>{selectedWorkOrder.lineCount}</b></div><div><span>Source</span><b>{selectedWorkOrder.receivedFrom || 'Manual entry'}</b></div><Tag color={statusColor(selectedWorkOrder.status)}>{selectedWorkOrder.status}</Tag></div>
        {!selectedWorkOrder.lines.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No hiring request has been added against this work order yet." />}
        <div className="work-order-detail-lines">{selectedWorkOrder.lines.map(line => { const hiringCase = cases.find(row => row.workOrderLineId === line.id); return <article key={line.id}><div><span>{line.requisitionId ? `Role ${line.lineNumber}` : 'Work order intake'}</span><h3>{line.requisitionId ? line.positionName : 'Hiring request pending'}</h3><p>{line.requisitionId ? [line.payBandLevelCode, line.division, line.location].filter(Boolean).join(' · ') || 'Role details not entered' : 'SLA is already running from the work-order received time.'}</p></div><div>{line.requisitionId && <Tag>{line.numberOfPositions} opening{line.numberOfPositions === 1 ? '' : 's'}</Tag>}<Button type="primary" onClick={() => hiringCase && line.requisitionId ? void viewCase(hiringCase) : void prepareStart(selectedWorkOrder, line)}>{hiringCase && line.requisitionId ? 'Open journey' : 'Add hiring request'}</Button></div></article> })}</div>
        <EntityAttachmentPanel entityType="RECRUITMENT_WORK_ORDER" entityId={selectedWorkOrder.id} clientId={selectedWorkOrder.clientId} moduleCode="RECRUITMENT" formCodes={['WORK_ORDER']} title="Original work order & JD annexure" description="Stored through the existing secured attachment service and storage policy." />
      </>}
    </Drawer>

    <Drawer rootClassName="hiring-journey-drawer" width="min(1180px, 96vw)" title={selectedCase ? `${selectedCase.positionName} · ${selectedCase.workOrderNumber}` : 'Hiring journey'} open={!!selectedCase} onClose={() => { setSelectedCase(null); setStageLogOpen(false); setProcessDocuments([]); setProfileBatches([]); setCandidateApplications([]); setSelectedApplicationIds([]); setCaseActionError(''); setCaseActionDialog(null); setCaseDialogError(''); agenticJourney.cancel(); profileBatchTask.cancel() }} extra={selectedCase && <Space wrap><Button data-testid="hiring-case-time-log" icon={<HistoryOutlined />} onClick={() => setStageLogOpen(true)}>Stage time log</Button>{(selectedCase.status === 'Active' || canDelete) && <>{activeStage?.isPaused ? <Button data-testid="hiring-case-resume" loading={caseActionBusy} icon={<PlayCircleOutlined />} onClick={() => void resume()}>Resume SLA</Button> : <Tooltip title={pauseBlockedReason}><span><Button data-testid="hiring-case-pause" loading={caseActionBusy} disabled={Boolean(pauseBlockedReason)} icon={<PauseCircleOutlined />} onClick={pause}>Pause SLA</Button></span></Tooltip>}<Tooltip title={moveBlockedReason}><span><Button data-testid="hiring-case-move" type="primary" loading={caseActionBusy} disabled={Boolean(moveBlockedReason)} onClick={advance}>{selectedCase.advanceStatus === 'Pending Approval' ? 'Approval pending' : activeStage?.isTerminal ? 'Complete journey' : <><ArrowLeftOutlined /> Move <ArrowRightOutlined /></>}</Button></span></Tooltip></>}{canDelete && <RecruitmentDeleteConfirm kind="hiring-cases" recordId={selectedCase.id} title="Delete this hiring case?" description="Its SLA history and generated process records will be removed. This cannot be undone." okText="Delete" okButtonProps={{ danger: true }} onConfirm={() => removeHiringCase(selectedCase)}><Button danger icon={<DeleteOutlined />}>Delete</Button></RecruitmentDeleteConfirm>}</Space>}>
      {selectedCase && <><div className="case-hero"><div><span>{selectedCase.pipelineName}</span><h2>{selectedCase.currentStageName || 'Pipeline complete'}</h2><p>SLA anchored at {dateTimeText(selectedCase.slaAnchorAtUtc)} · overall due {dateTimeText(selectedCase.overallDueAtUtc)}</p></div><Tag color={statusColor(selectedCase.status)}>{selectedCase.status}</Tag></div>
        {caseActionError && <Alert data-testid="hiring-case-action-error" showIcon closable type="error" message="Action could not be completed" description={caseActionError} onClose={() => setCaseActionError('')} />}
        {moveBlockedReason && selectedCase.advanceStatus !== 'Pending Approval' && <Alert data-testid="hiring-case-action-guidance" showIcon type="warning" message="Next action needed" description={moveBlockedReason} />}
        {selectedCase.advanceStatus === 'Pending Approval' && <Alert data-testid="hiring-case-approval-pending" showIcon type="info" message="Stage movement awaiting approval" description={selectedCase.advanceMessage || 'The configured approver can action this request from global My Tasks.'} />}
        <div className="case-live-timers" data-testid="hiring-case-live-timers"><div><span>Current stage active time</span><b><ClockCircleOutlined /> {formatStageDuration(activeStageSeconds)}</b><small>{activeStage?.isPaused ? 'Paused — inactive time is excluded' : activeStage ? 'Live timer' : 'Journey completed'}</small></div><div><span>Overall SLA</span><b>{remainingDuration(selectedCase, clockNow, caseSyncedAt)}</b><Tag color={!selectedCase.overallDueAtUtc ? 'default' : recruitmentJobSla(selectedCase, clockNow, caseSyncedAt).breached ? 'red' : 'green'}>{recruitmentJobSla(selectedCase, clockNow, caseSyncedAt).label}</Tag><small>Anchored at {dateTimeText(selectedCase.slaAnchorAtUtc)}</small></div><Button icon={<HistoryOutlined />} onClick={() => setStageLogOpen(true)}>View stage history</Button></div>
        <Card title="Documents for this stage" extra={<Tag color="purple">Stage requirements</Tag>}>
          <p className="work-order-document-guidance">Prepare one combined MoM for this job with its selected candidates and agreed terms. All assigned panel members sign the same MoM. Use a new version when terms change or HR returns it.</p>
          {!documentRequirements.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="This stage has no process-document requirement." />}
          {documentRequirements.flatMap(requirement => {
            const latest = processDocuments.filter(row => row.pipelineStageId === requirement.pipelineStageId && row.documentType === requirement.documentType).slice(0, 1)
            return (latest.length ? latest : [undefined]).map(document => <div className="work-order-document" key={document?.id || requirement.id} data-testid={`hiring-document-${requirement.documentType}`}>
              <header className="work-order-document-header"><div><b><FileProtectOutlined /> {requirement.documentType.replaceAll('_', ' ')}{document?.applicationId ? ` - ${candidateApplications.find(row => row.id === document.applicationId)?.candidateName || `Application #${document.applicationId}`}` : ''}</b><span>{requirement.isRequired ? 'Required' : 'Optional'}{requirement.requiresSignature ? ' · signature required' : ''}</span></div><Space wrap className="work-order-document-actions">
              {!document ? !['MOM', 'SIGNED_MOM'].includes(requirement.documentType) && <Button data-testid={`hiring-document-create-${requirement.documentType}`} loading={documentSaving} onClick={() => void prepareProcessDocument(requirement.documentType, requirement.templateId, requirement.pipelineStageId)}>Prepare</Button> : ['MOM', 'SIGNED_MOM'].includes(requirement.documentType) ? <RecruitmentMomVersion document={document} /> : <Tag color={document.status === 'Signed' ? 'green' : 'blue'}>v{document.versionNumber} · {document.status}</Tag>}
              {document && !['MOM', 'SIGNED_MOM'].includes(document.documentType) && requirement.templateId && document.status !== 'Signed' && <Button loading={documentSaving} onClick={() => void generateProcessDocument(document)}>{document.attachmentPublicId ? 'Regenerate PDF' : 'Generate PDF'}</Button>}
              {document && !['MOM', 'SIGNED_MOM'].includes(document.documentType) && requirement.requiresSignature && document.status !== 'Signed' && currentCohortDocument(document) && <Button data-testid={`hiring-document-sign-${requirement.documentType}`} onClick={() => void openSignature(document)}>Sign document</Button>}
              {document && !['MOM', 'SIGNED_MOM'].includes(document.documentType) && requirement.requiresSignature && document.status !== 'Signed' && (document.capturedSignaturesComplete || (!['MOM', 'SIGNED_MOM'].includes(document.documentType) && document.hasFinalSignedAttachment)) && <Button type="primary" onClick={() => void markProcessDocumentSigned(document)}>Finalize signed</Button>}
              {document && requirement.requiresSignature && document.status !== 'Signed' && <Tag color={document.capturedSignaturesComplete ? 'green' : 'orange'}>{document.signatureCount || 0}/{document.requiredSignatureCount ?? 0} signatures</Tag>}
              </Space></header>
              {['MOM', 'SIGNED_MOM'].includes(requirement.documentType) && <RecruitmentMomActions document={document} clientId={selectedCase.clientId} hiringCaseId={selectedCase.id} pipelineStageId={requirement.pipelineStageId} documentType={requirement.documentType} templateId={requirement.templateId} job={{ jobName: selectedCase.positionName, jobStatus: selectedCase.status, workOrderNumber: selectedCase.workOrderNumber }} onChanged={() => viewCase(selectedCase)} />}
              {document && <EntityAttachmentPanel entityType="RECRUITMENT_PROCESS_DOCUMENT" entityId={document.id} clientId={selectedCase.clientId} moduleCode="RECRUITMENT" formCodes={['PROCESS_DOCUMENT']} title="Document file" description="Private, versioned storage with secure preview and download." singleFieldLabel={requirement.documentType.replaceAll('_', ' ')} singleFieldHelp={requirement.requiresSignature ? 'A PDF upload does not replace the required panel signatures.' : 'Upload the source document for this requirement. Use Generate PDF only when a template is configured.'} onChanged={() => void viewCase(selectedCase)} />}
            </div>)
          })}
        </Card>
        {!postInterview && <Card className="profile-batch-card" title="Approved candidate profile batches" extra={<Tag color="cyan">Client forwarding</Tag>}>
          {!selectedCase.positionId ? <Alert showIcon type="warning" message="Link this work-order line to its open position before batching candidates." description="Candidate applications are position-scoped, so the system will never mix profiles from another role or client." /> : <>
            <div className="profile-batch-compose">
              <Select data-testid="profile-batch-candidates" mode="multiple" allowClear showSearch optionFilterProp="label" value={selectedApplicationIds} placeholder="Select shortlisted candidates for this client batch" options={candidateApplications.filter(application => !['Rejected', 'Withdrawn', 'Joined'].includes(application.currentStage)).map(application => ({ value: application.id, label: `${application.candidateName} · ${application.applicationCode} · ${application.currentStage} · ATS ${application.atsScore ?? 'not scored'}` }))} onChange={setSelectedApplicationIds} />
              <Button data-testid="profile-batch-create" type="primary" loading={batchSaving} disabled={!selectedApplicationIds.length} onClick={() => void createProfileBatch()}>Create draft batch</Button>
            </div>
            {!candidateApplications.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No application is linked to this hiring-case position yet." />}
          </>}
          <div className="profile-batch-list">{profileBatches.map(batch => <article key={batch.id} data-testid={`profile-batch-${batch.id}`}>
            <header><div><span>{batch.batchNumber}</span><b>{batch.items.length} candidate{batch.items.length === 1 ? '' : 's'}</b></div><Tag color={batch.status === 'Forwarded' ? 'green' : batch.status === 'Approved' ? 'blue' : 'gold'}>{batch.status}</Tag></header>
            <div className="profile-batch-people">{batch.items.map(item => <div key={item.id}><span><b>{item.candidateName}</b>{item.atsScore != null && <Tag>ATS {item.atsScore}</Tag>}</span><Space wrap className="profile-batch-row-actions">{item.readinessStatus === 'Ready' ? <Tag color="green">Ready</Tag> : <Tag color="red">Missing: {item.missingFields || 'candidate information'}</Tag>}{canUpdateCandidate && <Button size="small" data-testid={`profile-batch-update-${item.id}`} onClick={() => setEditingCandidate(item)}>Update fields</Button>}</Space></div>)}</div>
            <footer><span>{batch.deliveries.length ? `${batch.deliveries.length} audited delivery queue record${batch.deliveries.length === 1 ? '' : 's'}` : `Created ${dateTimeText(batch.createdAtUtc)}`}</span><Space>{batch.status === 'Draft' && <Button data-testid={`profile-batch-approve-${batch.id}`} loading={batchSaving} disabled={batch.items.some(item => item.readinessStatus !== 'Ready')} onClick={() => void approveProfileBatch(batch.id)}>Approve complete profiles</Button>}{batch.status === 'Approved' && <Button data-testid={`profile-batch-forward-${batch.id}`} type="primary" loading={batchSaving} onClick={() => void forwardProfileBatch(batch.id)}>Forward to configured client recipients</Button>}</Space></footer>
          </article>)}</div>
        </Card>}
      </>}
    </Drawer>

    {editingCandidate && <RecruitmentBatchCandidateEditor key={editingCandidate.candidateId} item={editingCandidate} clients={clients}
      onClose={() => setEditingCandidate(null)} onSaved={async () => { if (selectedCase) setProfileBatches(await getRecruitmentProfileBatches(selectedCase.id)) }} />}
    {signatureDocument && <RecruitmentMomSignature key={signatureDocument.id} document={signatureDocument} onClose={() => setSignatureDocument(null)} onSaved={async () => {
      if (selectedCase) {
        const rows = await getRecruitmentProcessDocuments(selectedCase.id)
        setProcessDocuments(rows)
        setSignatureDocument(rows.find(row => row.id === signatureDocument.id) || null)
      }
    }} />}

    <Modal className="stage-time-log-modal" width={820} open={stageLogOpen && !!selectedCase} title={selectedCase ? `Stage time log · ${selectedCase.positionName}` : 'Stage time log'} footer={null} onCancel={() => setStageLogOpen(false)} destroyOnClose>
      <p className="stage-time-log-help">Active time excludes every recorded pause. Completed stages stay fixed; the current stage updates live.</p>
      <RecruitmentJourneyPath visits={selectedCase?.stages ?? []} renderDetails={stage => <div data-testid={`hiring-stage-log-${stage.id}`}>
        <p><b>{formatStageDuration(liveStageSeconds(stage))}</b> active · {stage.pausedDurationSeconds > 0 ? `${formatStageDuration(stage.pausedDurationSeconds)} paused · ` : ''}Due {dateTimeText(stage.dueAtUtc)}</p>
        {stage.completedAtUtc && <small>Completed {dateTimeText(stage.completedAtUtc)}</small>}
        {stage.outcomeCode && <Tag color={isDivisionRejectionOutcome(stage.outcomeCode) ? 'red' : 'default'}>{stage.outcomeCode.replaceAll('_', ' ')}</Tag>}
        {stage.stakeholderCode && <Tag>{stage.stakeholderCode}</Tag>}<Tag>{durationText(stage.targetOffsetMinutes)} target</Tag>{stage.isPaused && <Tag color="gold">SLA paused</Tag>}{stage.isSlaBreached && <Tag color="orange">Stage SLA breached</Tag>}
        {(selectedCase?.events ?? []).filter(event => event.positionStageInstanceId === stage.id && ['ProfilesReworkStarted', 'StageEntered', 'Entered', 'CaseStarted', 'StageMoved', 'StageMovedBack', 'AdminStageMove'].includes(event.eventType)).map(event => <small key={event.id}>{event.eventDetails} · {event.actorName || 'System'}</small>)}
        {stage.pauseHistory.map(pause => <small key={pause.id}>Paused by {pause.pausedByName} on {dateTimeText(pause.pausedAtUtc)} · {pause.reason}{pause.resumedAtUtc ? ` · resumed ${dateTimeText(pause.resumedAtUtc)}${pause.resumedByName ? ` by ${pause.resumedByName}` : ''}` : ' · still paused'}</small>)}
      </div>} />
      {selectedCase?.stages.some(stage => stage.status === 'Pending' && !stage.enteredAtUtc) && <details className="recruitment-journey-audit"><summary>Upcoming stages</summary>{selectedCase.stages.filter(stage => stage.status === 'Pending' && !stage.enteredAtUtc).map(stage => <p key={stage.id}>{stage.stageName} · {durationText(stage.targetOffsetMinutes)} target</p>)}</details>}
      {!!caseEventItems.length && <details className="recruitment-journey-audit"><summary>Process audit events ({caseEventItems.length})</summary><Timeline className="case-event-log" items={caseEventItems} /></details>}
    </Modal>

    <Modal
      className="hiring-case-action-modal"
      open={caseActionDialog === 'pause'}
      title="Pause this stage SLA?"
      okText="Pause SLA"
      confirmLoading={caseActionBusy}
      cancelButtonProps={{ disabled: caseActionBusy }}
      onOk={() => void submitPause()}
      onCancel={() => { if (!caseActionBusy) { setCaseActionDialog(null); setCaseDialogError('') } }}
      destroyOnClose
    >
      <Form component="div" layout="vertical" className="case-action-confirm">
        <p>The SLA clock will pause. The reason is required and will remain in the journey audit history.</p>
        {caseDialogError && <Alert data-testid="hiring-case-dialog-error" showIcon type="error" message={caseDialogError} />}
        <Form.Item label="Reason for pause" required>
          <Input.TextArea data-testid="hiring-case-pause-reason" autoFocus rows={3} value={caseActionReason} placeholder="For example: awaiting documents from the client" onChange={event => { setCaseActionReason(event.target.value); setCaseDialogError('') }} />
        </Form.Item>
      </Form>
    </Modal>

    <Modal
      className="hiring-case-action-modal"
      open={caseActionDialog === 'advance'}
      title={isDivisionRejectionOutcome(selectedCaseOutcome) ? 'Reject this hiring demand?' : activeStage?.isTerminal ? 'Complete this hiring journey?' : 'Move hiring journey?'}
      okText={isDivisionRejectionOutcome(selectedCaseOutcome) ? 'Rejected by Division' : activeStage?.requiresApproval && !selectedCaseMovingBack ? 'Send for approval' : activeStage?.isTerminal ? 'Complete journey' : 'Move'}
      confirmLoading={caseActionBusy}
      cancelButtonProps={{ disabled: caseActionBusy }}
      onOk={() => void submitAdvance()}
      onCancel={() => { if (!caseActionBusy) { setCaseActionDialog(null); setCaseDialogError('') } }}
      destroyOnClose
    >
      <Form component="div" layout="vertical" className="case-action-confirm">
        <Alert
          showIcon
          type={isDivisionRejectionOutcome(selectedCaseOutcome) || missingRequiredDocuments.length ? 'warning' : 'info'}
          message={isDivisionRejectionOutcome(selectedCaseOutcome) ? 'Rejected by Division' : selectedCaseMovingBack ? 'Previous-stage movement will be audit logged' : activeStage?.requiresApproval ? 'Approval will be requested' : activeStage?.isTerminal ? 'This will complete the journey' : missingRequiredDocuments.length ? 'Admin movement: required documents are still pending' : 'Stage checks will run when you confirm'}
          description={isDivisionRejectionOutcome(selectedCaseOutcome) ? 'This is recorded as a process outcome. Business SLA breach remains an independent deadline-based status.' : selectedCaseMovingBack ? 'The original stage history remains unchanged and a new stage cycle starts.' : activeStage?.requiresApproval ? 'The configured approver will receive this action in My Tasks. The stage moves only after approval.' : missingRequiredDocuments.length ? `Pending: ${missingRequiredDocuments.map(row => row.documentType.replaceAll('_', ' ')).join(', ')}. Manual movement is audit logged; it does not sign or approve documents.` : undefined}
        />
        {caseDialogError && <Alert data-testid="hiring-case-dialog-error" showIcon type="error" message={caseDialogError} />}
        {!!caseTransitions.length && <Form.Item label="Stage action" required><Select data-testid="hiring-case-transition" value={selectedCaseOutcome} options={caseTransitions.map(row => ({ value: row.outcomeCode, label: hiringTransitionLabel(row) }))} onChange={setSelectedCaseOutcome} /></Form.Item>}
        <Form.Item label={selectedCaseTransition?.requiresReason ? 'Reason' : 'Movement note (optional)'} required={selectedCaseTransition?.requiresReason}>
          <Input.TextArea data-testid="hiring-case-move-note" rows={3} value={caseActionReason} placeholder="Add a short note for the audit history" onChange={event => { setCaseActionReason(event.target.value); setCaseDialogError('') }} />
        </Form.Item>
      </Form>
    </Modal>
  </section>
}
