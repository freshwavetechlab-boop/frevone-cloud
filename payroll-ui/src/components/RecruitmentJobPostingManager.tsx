import RecruitmentDeleteConfirm, { RecruitmentDeleteUnavailable } from './RecruitmentDeleteConfirm'
import RecruitmentReportViewMenu from './RecruitmentReportViewMenu'
import { clientChoice, clientSelectProps } from './ClientOption'
import { useRecruitmentRefresh } from '../hooks/useRecruitmentRefresh'
import DataTable from './DataTable'
import { useRecruitmentPreference, useRecruitmentView } from '../hooks/useRecruitmentPreferences'
import RecruitmentHiringProgress from './RecruitmentHiringProgress'
import { RecruitmentFilterPanel, RecruitmentQuickFilters } from './RecruitmentRecordList'
import { formatPublicJobSalary, formatRecruitmentExperience } from '../utils/publicJobsBoard'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import dayjs from 'dayjs'
import {
  BranchesOutlined, CloseCircleOutlined, CopyOutlined, DeleteOutlined, DollarOutlined, EditOutlined, EnvironmentOutlined, FieldTimeOutlined, FormOutlined, GlobalOutlined,
  LaptopOutlined, LinkOutlined, RocketOutlined, SearchOutlined, TeamOutlined, UserAddOutlined,
} from '@ant-design/icons'
import {
  Alert, Avatar, Badge, Button, Card, Col, DatePicker, Descriptions, Empty, Form, Input,
  Modal, Row, Select, Space, Spin, Switch, Tag, Tooltip, Typography,
} from 'antd'
import { useAuthSession } from './AuthGate'
import { useRecruitmentAgenticTask } from './agentic/RecruitmentAgenticContext'
import { useToast, type ToastType } from './ToastProvider'
import { getClients } from '../services/payrollService'
import {
  closeRecruitmentJobPosting, deleteRecruitmentJobDescription, deleteRecruitmentJobPosting, getRecruitmentJobDescriptions,
  getRecruitmentJobPosting, getRecruitmentJobPostings, getRecruitmentOrchestrationLookups, getPublicCareerJob,
  normalizePublicCareerUrl, publishRecruitmentJobPosting, saveRecruitmentJobPosting, updateRecruitmentJobPostingAutomation,
} from '../services/recruitmentOrchestrationService'
import type { Client } from '../types/payroll'
import type {
  DynamicFormDefinition, RecruitmentJobDescriptionVersion, RecruitmentJobPosting, RecruitmentOrchestrationLookups,
  RecruitmentPositionOption,
} from '../types/recruitmentOrchestration'
import { recruitmentStageColor } from '../utils/recruitmentStage'
import './RecruitmentOrchestration.css'
import './RecruitmentTalentWorkspace.css'
import './RecruitmentJobCards.css'
import { currentRecruitmentJobPostings } from '../services/recruitmentJobVersions'
import { getRecruitmentRequisitions } from '../services/recruitmentService'
import type { RecruitmentRequisition } from '../types/payroll'
import { hasRecruitmentPermission } from '../utils/requisitionAccess'
import { rosterDraftRequest, withRosterDraftJobs } from '../utils/recruitmentRosterDraftJobs'

type Props = {
  initialClientId?: number
  clientScopeManaged?: boolean
  initialPositionId?: number
  onPublished?: (posting: RecruitmentJobPosting) => void
  onManageCandidateForms?: () => void
}

const emptyLookups: RecruitmentOrchestrationLookups = {
  lookupSources: [], attachmentConfigurations: [], attachmentFieldConfigurations: [], workflows: [], forms: [], positions: [], atsProfiles: [],
}
const editableStatuses = new Set(['Draft'])
type ActionFeedback = { type: ToastType; message: string; description?: string }
type ConfirmationAction = 'publish' | 'close'

export default function RecruitmentJobPostingManager({ initialClientId = 0, clientScopeManaged = false, initialPositionId = 0, onPublished, onManageCandidateForms }: Props) {
  const recordView = useRecruitmentView()
  const navigate = useNavigate()
  const session = useAuthSession()
  const notify = useToast()
  const canDelete = Boolean(session?.user.permissions.includes('settings.manage'))
  const canPublish = Boolean(session?.user.permissions.some(permission => ['recruitment.manage', 'settings.manage', 'recruitment.publish'].includes(permission)))
  const canAddCandidate = Boolean(session?.user.permissions.some(permission => ['recruitment.manage', 'settings.manage', 'recruitment.candidate.manage'].includes(permission)))
  const canViewAllClients = session?.user.clientId == null
  const [clients, setClients] = useState<Client[]>([])
  const [clientId, setClientId] = useState(initialClientId || session?.user.clientId || 0)
  const [lookups, setLookups] = useState(emptyLookups)
  const [postings, setPostings] = useState<RecruitmentJobPosting[]>([])
  const [draftRequests, setDraftRequests] = useState<RecruitmentRequisition[]>([])
  const [editor, setEditor] = useState<RecruitmentJobPosting | null>(null)
  const [jobDescriptions, setJobDescriptions] = useState<RecruitmentJobDescriptionVersion[]>([])
  const [listStatus, setListStatus] = useRecruitmentPreference('jobs:listStatus', 'All')
  const [search, setSearch] = useRecruitmentPreference('jobs:search', '')
  const [jobFilters, setJobFilters] = useRecruitmentPreference<Record<string, string>>('jobs:jobFilters', {})
  const [sortOrder, setSortOrder] = useRecruitmentPreference<'recent' | 'oldest'>('jobs:sortOrder', 'recent')
  const [loading, setLoading] = useState(false)
  const [agenticContextReady, setAgenticContextReady] = useState(false)
  const [actionBusy, setActionBusy] = useState(false)
  const [confirmationAction, setConfirmationAction] = useState<ConfirmationAction | null>(null)
  const [confirmationError, setConfirmationError] = useState('')
  const [actionFeedback, setActionFeedback] = useState<ActionFeedback | null>(null)
  const [quickPublishTarget, setQuickPublishTarget] = useState<RecruitmentJobPosting | null>(null)
  const [quickPublishingId, setQuickPublishingId] = useState(0)

  useEffect(() => {
    void getClients(true).then(rows => {
      setClients(rows)
      if (canViewAllClients) {
        setClientId(current => current > 0 && rows.some(row => row.id === current) ? current : 0)
      } else if (!clientId && rows.length) setClientId(session?.user.clientId || rows[0].id)
    })
  }, [])

  useEffect(() => {
    if (!clientId && !canViewAllClients) return
    void loadClient(clientId)
  }, [clientId])
  useEffect(() => {
    if (!clientScopeManaged) return
    const nextClientId = initialClientId || session?.user.clientId || 0
    if (nextClientId === clientId) return
    setClientId(nextClientId)
    setEditor(null)
    setActionFeedback(null)
  }, [clientScopeManaged, initialClientId, session?.user.clientId, clientId])

  const editorClientId = editor?.id ? editor.clientId : clientId
  const positions = useMemo(() => editorClientId > 0
    ? lookups.positions.filter(row => row.clientId === editorClientId)
    : lookups.positions, [lookups.positions, editorClientId])
  const currentPostings = useMemo(() => withRosterDraftJobs(currentRecruitmentJobPostings(postings), draftRequests, clientId), [postings, draftRequests, clientId])
  const historicalPostings = useMemo(() => postings.filter(row => !currentPostings.some(current => current.id === row.id)), [postings, currentPostings])
  const jobFilterDefinitions = useMemo(() => {
    const positionById = new Map(lookups.positions.map(row => [row.id, row]))
    return [
      { key: 'role', label: 'Job role', value: (row: RecruitmentJobPosting) => row.positionTitle || row.publicTitle },
      { key: 'employment', label: 'Employment type', value: (row: RecruitmentJobPosting) => positionById.get(row.positionId)?.employmentType || 'Not specified' },
      { key: 'mode', label: 'Work mode', value: (row: RecruitmentJobPosting) => { const position = positionById.get(row.positionId); return formatWorkMode(position?.requisitionWorkMode || position?.workMode) } },
      { key: 'location', label: 'Location', value: (row: RecruitmentJobPosting) => { const position = positionById.get(row.positionId); return position?.requisitionJobLocation || position?.jobLocation || 'Not specified' } },
      { key: 'stage', label: 'Pipeline stage', value: (row: RecruitmentJobPosting) => positionById.get(row.positionId)?.pipelineStageName || 'Not assigned' },
      { key: 'ats', label: 'Auto ATS', value: (row: RecruitmentJobPosting) => row.autoRunAts ? 'Enabled' : 'Disabled' },
    ]
  }, [lookups.positions])
  const visiblePostings = useMemo(() => currentPostings.filter(row => {
    const statusMatch = recordView === 'Table' || listStatus === 'All' || row.status === listStatus
    const needle = search.trim().toLowerCase()
    return statusMatch && (!needle || `${row.publicTitle} ${row.positionCode} ${row.positionTitle}`.toLowerCase().includes(needle))
      && (recordView === 'Table' || jobFilterDefinitions.every(filter => !jobFilters[filter.key] || filter.value(row) === jobFilters[filter.key]))
  }).sort((left, right) => {
    const a = dayjs(left.updatedAtUtc || left.createdAtUtc || 0).valueOf()
    const b = dayjs(right.updatedAtUtc || right.createdAtUtc || 0).valueOf()
    return sortOrder === 'recent' ? b - a : a - b
  }), [recordView, currentPostings, listStatus, search, sortOrder, jobFilterDefinitions, jobFilters])
  const statusCounts = useMemo(() => ({
    All: currentPostings.length,
    Draft: currentPostings.filter(row => row.status === 'Draft').length,
    Published: currentPostings.filter(row => row.status === 'Published').length,
    Closed: currentPostings.filter(row => row.status === 'Closed').length,
  }), [currentPostings])
  const selectedPosition = positions.find(row => row.id === editor?.positionId)
  const readOnly = !canPublish || (!!editor?.id && !editableStatuses.has(editor.status))
  const publicUrl = normalizePublicCareerUrl(editor?.publicUrl, editor?.publicSlug)
  const applicationFormOptions = useMemo(() => {
    const rows = lookups.forms.filter(row => row.status?.toLowerCase() === 'active' && formDefinitionBelongsToClient(row, editorClientId))
      .flatMap(row => {
        const versions = (row.versions || []).filter(version => ['published', 'retired'].includes(version.status?.toLowerCase()))
        if (versions.length) return versions.map(version => ({ value: version.id, label: `${row.formName} · v${version.versionNumber}${version.status === 'Retired' ? ' (retired)' : ''}` }))
        return row.currentPublishedVersionId ? [{ value: Number(row.currentPublishedVersionId), label: `${row.formName} · current published` }] : []
      })
    if (editor?.applicationFormVersionId && !rows.some(row => row.value === editor.applicationFormVersionId)) rows.push({ value: editor.applicationFormVersionId, label: `Assigned form version #${editor.applicationFormVersionId}` })
    return rows
  }, [lookups.forms, editorClientId, editor?.applicationFormVersionId])
  const automaticApplicationFormVersionId = uniqueCurrentPublishedApplicationFormVersionId(lookups.forms, editorClientId)
  const effectiveApplicationFormVersionId = editor?.applicationFormVersionId || automaticApplicationFormVersionId
  useEffect(() => {
    if (!editor || readOnly || editor.applicationFormVersionId || !automaticApplicationFormVersionId) return
    setEditor(current => current && !current.applicationFormVersionId ? { ...current, applicationFormVersionId: automaticApplicationFormVersionId } : current)
  }, [editor?.id, editor?.applicationFormVersionId, automaticApplicationFormVersionId, readOnly])

  async function loadClient(scope: number, preferredPostingId = 0) {
    setAgenticContextReady(false)
    setLoading(true)
    const [lookupRows, postingRows, requests] = await Promise.all([
      getRecruitmentOrchestrationLookups(scope), getRecruitmentJobPostings(scope, true),
      hasRecruitmentPermission(session?.user, 'recruitment.rfr.view', 'recruitment.rfr.create') ? getRecruitmentRequisitions({ clientId: scope || undefined }) : Promise.resolve([]),
    ])
    setDraftRequests(requests)
    setLookups(lookupRows); setPostings(postingRows)
    const preferred = postingRows.find(row => row.id === preferredPostingId)
    if (preferred) await choosePosting(preferred, lookupRows.positions)
    else if (!editor || editor.clientId !== scope) {
      setEditor(null); setJobDescriptions([])
      if (initialPositionId && lookupRows.positions.some(row => row.id === initialPositionId)) {
        const existing = postingRows.find(row => row.positionId === initialPositionId && ['Published', 'Draft'].includes(row.status))
        if (existing) await choosePosting(existing, lookupRows.positions)
        else await startNew(initialPositionId, lookupRows)
      }
    }
    setLoading(false)
    setAgenticContextReady(true)
  }

  useRecruitmentRefresh(clientId, async stillSafe => {
    const [lookupRows, postingRows, requests] = await Promise.all([
      getRecruitmentOrchestrationLookups(clientId), getRecruitmentJobPostings(clientId, true),
      hasRecruitmentPermission(session?.user, 'recruitment.rfr.view', 'recruitment.rfr.create') ? getRecruitmentRequisitions({ clientId: clientId || undefined }) : Promise.resolve([]),
    ])
    if (!stillSafe()) return false
    setDraftRequests(requests); setLookups(lookupRows); setPostings(postingRows)
  }, !editor && !actionBusy && !quickPublishTarget && !confirmationAction)

  async function loadPositionContext(positionId: number, allPositions = positions) {
    const position = allPositions.find(row => row.id === positionId)
    const descriptionPromise = position?.requisitionId ? getRecruitmentJobDescriptions(position.requisitionId) : Promise.resolve([])
    const descriptionRows = await descriptionPromise
    setJobDescriptions(descriptionRows.filter(row => row.status === 'Approved'))
    return descriptionRows
  }

  async function choosePosting(row: RecruitmentJobPosting, allPositions = positions) {
    const request = rosterDraftRequest(row)
    if (request) { navigate(`/recruitment/requisitions?clientId=${request.clientId}&requisitionId=${request.id}`); return }
    setLoading(true)
    const [detailed] = await Promise.all([
      getRecruitmentJobPosting(row.id),
      loadPositionContext(row.positionId, allPositions),
    ])
    setEditor(detailed ? { ...detailed } : {
      ...row,
      candidateProofReady: row.candidateProofReady ?? true,
      candidateProofValidationMessage: row.candidateProofValidationMessage ?? '',
    })
    setLoading(false)
  }

  async function startNew(positionId = 0, allLookups = lookups) {
    const existing = currentRecruitmentJobPostings(postings).find(row => row.positionId === positionId && ['Published', 'Draft'].includes(row.status))
    if (existing) { await choosePosting(existing, allLookups.positions); return }
    const position = allLookups.positions.find(row => row.id === positionId)
    setEditor(blankPosting(clientId, positionId, position?.positionTitle ?? ''))
    setJobDescriptions([])
    if (positionId) {
      const descriptions = await loadPositionContext(positionId, allLookups.positions)
      const approved = descriptions.find(row => row.status === 'Approved')
      setEditor(current => current ? { ...current, jobDescriptionVersionId: approved?.id ?? 0 } : current)
    }
  }

  const agenticPublishing = useRecruitmentAgenticTask({
    id: 'publish-job', clientId, enabled: canPublish, ready: agenticContextReady && !loading && !actionBusy,
    run: async context => {
      if (context.clientId !== clientId) return
      const scopedPostings = currentRecruitmentJobPostings(postings).filter(row => row.clientId === clientId)
      const scopedPositions = lookups.positions.filter(row => row.clientId === clientId)
      if (!scopedPostings.length && !scopedPositions.length) {
        notify('Approve a hiring request and its JD before publishing a job.', 'info')
        return agenticPublishing.cancel()
      }
      const existing = scopedPostings.find(row => row.id === context.jobPostingId)
      const currentPosition = scopedPositions.find(row => row.id === context.positionId)
      const choice = existing ? `posting:${existing.id}` : currentPosition ? `position:${currentPosition.id}` : await agenticPublishing.choose({
        title: 'Which job would you like to review for publishing?',
        description: 'The existing job editor retains approved JD, application form, parser/AI settings and publication checks.',
        choices: [
          ...scopedPostings.map(row => ({ value: `posting:${row.id}`, label: row.publicTitle || row.positionTitle, description: row.status })),
          ...scopedPositions.filter(row => !scopedPostings.some(posting => posting.positionId === row.id)).map(row => ({ value: `position:${row.id}`, label: row.positionTitle, description: 'Prepare a posting from this vacancy' })),
        ],
      })
      if (choice == null) return agenticPublishing.cancel()
      const [kind, rawId] = String(choice).split(':')
      const id = Number(rawId)
      if (kind === 'posting') {
        const selected = scopedPostings.find(row => row.id === id)
        if (selected) await choosePosting(selected)
      } else if (kind === 'position' && scopedPositions.some(row => row.id === id)) await startNew(id)
    },
  })

  async function changePosition(positionId: number) {
    const position = positions.find(row => row.id === positionId)
    setEditor(current => current ? {
      ...current, positionId, positionCode: position?.positionCode ?? '', positionTitle: position?.positionTitle ?? '',
      publicTitle: current.id ? current.publicTitle : position?.positionTitle ?? '', jobDescriptionVersionId: 0,
    } : blankPosting(clientId, positionId, position?.positionTitle ?? ''))
    const descriptions = await loadPositionContext(positionId)
    const approved = descriptions.find(row => row.status === 'Approved')
    if (approved) setEditor(current => current ? { ...current, jobDescriptionVersionId: approved.id } : current)
  }

  function report(type: ToastType, message: string, description = '') {
    setActionFeedback({ type, message, description })
    notify(description ? `${message} ${description}` : message, type)
  }

  function publish() {
    if (!editor) return
    const error = validatePosting(editor, false)
    if (error) { report('warning', 'Select an approved role', error); return }
    setQuickPublishTarget(withPublishDates({ ...editor, applicationFormVersionId: effectiveApplicationFormVersionId }, positions))
    setConfirmationError('')
    setConfirmationAction('publish')
  }

  async function publishFromCard(row: RecruitmentJobPosting) {
    setQuickPublishingId(row.id)
    const detailed = await getRecruitmentJobPosting(row.id)
    setQuickPublishingId(0)
    if (!detailed) return void report('error', 'Job could not be loaded', 'Refresh the Job Postings page and try again.')
    const scopedForms = lookups.forms.some(row => formDefinitionBelongsToClient(row, detailed.clientId))
      ? lookups.forms
      : (await getRecruitmentOrchestrationLookups(detailed.clientId)).forms
    const defaultFormVersionId = uniqueCurrentPublishedApplicationFormVersionId(scopedForms, detailed.clientId)
    const publishable = detailed.applicationFormVersionId || !defaultFormVersionId
      ? detailed
      : { ...detailed, applicationFormVersionId: defaultFormVersionId }
    setQuickPublishTarget(withPublishDates(publishable, lookups.positions))
    setConfirmationError('')
    setConfirmationAction('publish')
  }

  async function copyPostingLink(row: RecruitmentJobPosting) {
    const link = normalizePublicCareerUrl(row.publicUrl, row.publicSlug)
    if (!link) return void report('warning', 'Public link unavailable', 'Open the job and check the candidate portal configuration.')
    try {
      await copyText(link)
      notify('Public careers link copied.', 'success')
    } catch {
      notify('Browser copy was blocked. Open the job to copy its public URL.', 'warning')
    }
  }

  async function updateAutomationSetting(setting: 'autoRunAts' | 'enableResumeParsing' | 'enableAiParsing' | 'requireEmailOtp', value: boolean) {
    if (!editor) return
    const next = { ...editor, [setting]: value }
    if (setting === 'enableResumeParsing' && !value) {
      next.autoRunAts = false
      next.enableAiParsing = false
    } else if ((setting === 'autoRunAts' || setting === 'enableAiParsing') && value) {
      next.enableResumeParsing = true
    }
    if (!editor.id) return setEditor(next)
    setActionBusy(true)
    const response = await updateRecruitmentJobPostingAutomation(editor.id, {
      autoRunAts: next.autoRunAts,
      enableResumeParsing: next.enableResumeParsing,
      enableAiParsing: next.enableAiParsing,
      requireEmailOtp: next.requireEmailOtp,
    })
    setActionBusy(false)
    if (!response.ok || !response.data) return
    setEditor(response.data)
    setPostings(current => current.map(row => row.id === response.data!.id ? response.data! : row))
  }

  function unpublishPosting() {
    if (!editor?.id) { report('warning', 'Posting cannot be unpublished', 'Select a saved posting first.'); return }
    setConfirmationError('')
    setConfirmationAction('close')
  }

  async function confirmPublish() {
    const target = quickPublishTarget ?? editor
    if (!target) return
    const inputError = validatePosting(target, true)
    if (inputError) { setConfirmationError(inputError); return }
    setActionBusy(true)
    setConfirmationError('')
    setActionFeedback({ type: 'info', message: 'Preparing job posting...', description: 'Saving the approved role and publishing choices.' })
    const saved = await saveRecruitmentJobPosting({
      id: target.id, positionId: target.positionId, jobDescriptionVersionId: target.jobDescriptionVersionId,
      applicationFormVersionId: target.applicationFormVersionId || null, publicTitle: target.publicTitle.trim(),
      opensAtUtc: target.opensAtUtc || null, closesAtUtc: target.closesAtUtc || null,
      maximumApplications: null, autoRunAts: target.autoRunAts, enableResumeParsing: target.enableResumeParsing,
      enableAiParsing: target.enableAiParsing, requireEmailOtp: target.requireEmailOtp, searchEngineVisible: true,
    })
    if (!saved.ok || !saved.data) {
      const current = target.id ? await getRecruitmentJobPosting(target.id) : null
      if (current?.status === 'Published') {
        setConfirmationAction(null)
        setQuickPublishTarget(null)
        setActionBusy(false)
        setActionFeedback({ type: 'success', message: 'Job is already live.', description: normalizePublicCareerUrl(current.publicUrl, current.publicSlug) })
        notify('Job is already published.', 'success')
        await loadClient(clientId, editor ? current.id : 0)
        agenticPublishing.complete('Job is already published.', { positionId: current.positionId, jobPostingId: current.id, jobDescriptionId: current.jobDescriptionVersionId })
        return
      }
      const error = saved.error || 'The server could not prepare this job posting.'
      setActionBusy(false)
      setConfirmationError(error)
      return
    }
    // Retain the saved identity if publication needs a retry; do not create another draft.
    setQuickPublishTarget(saved.data)
    setPostings(current => [saved.data!, ...current.filter(row => row.id !== saved.data!.id)])
    if (editor) setEditor(saved.data)
    const targetUrl = normalizePublicCareerUrl(saved.data.publicUrl, saved.data.publicSlug)
    const issues = validatePublishing(saved.data, targetUrl)
    if (issues.length) {
      setActionBusy(false)
      setEditor(saved.data)
      setQuickPublishTarget(saved.data)
      setConfirmationError(issues.join(' '))
      return
    }
    // The publish endpoint reuses the hiring journey or links the unique published
    // hiring pipeline. A stale UI assignment must not prevent that server operation.
    setActionFeedback({ type: 'info', message: 'Publishing job posting...', description: 'Checking the hiring pipeline and activating the public careers page.' })
    const response = await publishRecruitmentJobPosting(saved.data.id)
    if (!response.ok || !response.data) {
      const error = response.error || 'The server did not return the published posting.'
      setActionBusy(false)
      setConfirmationError(error)
      setActionFeedback({ type: 'error', message: 'Publishing failed', description: error })
      notify(error, 'error')
      return
    }

    const publishedUrl = normalizePublicCareerUrl(response.data.publicUrl, response.data.publicSlug)
    const publicJob = publishedUrl ? await getPublicCareerJob(response.data.publicSlug) : null
    setConfirmationAction(null)
    setQuickPublishTarget(null)
    setActionBusy(false)
    if (!publishedUrl) {
      const error = 'The posting was published, but the server did not return a valid public careers URL. Check the configured candidate-portal base URL.'
      setActionFeedback({ type: 'error', message: 'Published link unavailable', description: error })
      notify(error, 'error')
    } else if (!publicJob) {
      const error = 'The posting is published, but the anonymous public-job API could not load it. Check the candidate-portal deployment route and API configuration before sharing this URL.'
      setActionFeedback({ type: 'warning', message: 'Published link needs attention', description: `${error} ${publishedUrl}` })
      notify(error, 'warning', { actions: [{ label: 'Check public URL', href: publishedUrl }] })
    } else {
      const scheduled = publicJob.availabilityStatus === 'Scheduled'
      const message = scheduled ? 'Job is published and scheduled.' : 'Job is live on the public careers page.'
      const description = scheduled && publicJob.opensAtUtc
        ? `${publishedUrl} Applications open ${dayjs(publicJob.opensAtUtc).format('DD MMM YYYY, hh:mm A')}.`
        : publishedUrl
      setActionFeedback({ type: 'success', message, description })
      notify(message, 'success', { actions: [{ label: 'Open public job', href: publishedUrl }] })
    }
    onPublished?.(response.data)
    await loadClient(clientId, editor ? response.data.id : 0)
    agenticPublishing.complete(publicJob ? 'Job published; public-job response verified.' : 'Job published; review the public-link warning before sharing.', {
      positionId: response.data.positionId, jobPostingId: response.data.id, jobDescriptionId: response.data.jobDescriptionVersionId,
    })
    if (agenticPublishing.active) setEditor(null)
  }

  async function confirmClose() {
    if (!editor?.id) return
    const postingId = editor.id
    setActionBusy(true)
    setConfirmationError('')
    setActionFeedback({ type: 'info', message: 'Unpublishing job posting...', description: 'Waiting for the server to stop new public applications.' })
    const response = await closeRecruitmentJobPosting(postingId)
    if (!response.ok) {
      const error = response.error || 'The server could not unpublish this posting.'
      setActionBusy(false)
      setConfirmationError(error)
      setActionFeedback({ type: 'error', message: 'Unpublish failed', description: error })
      notify(error, 'error')
      return
    }
    setConfirmationAction(null)
    setActionBusy(false)
    setActionFeedback({ type: 'success', message: 'Job posting unpublished.', description: 'New public applications are no longer accepted. You can publish it again from the archived tab.' })
    notify('Job posting unpublished.', 'success')
    await loadClient(clientId, postingId)
  }

  async function copyLink() {
    if (!publicUrl) { report('warning', 'Public link unavailable', 'Configure the client subdomain in Settings > Clients, then save or publish this posting.'); return }
    try {
      await copyText(publicUrl)
      setActionFeedback({ type: 'success', message: 'Public careers link copied.', description: publicUrl })
      notify('Public careers link copied.', 'success')
    } catch {
      setActionFeedback({ type: 'warning', message: 'Browser copy was blocked', description: 'Select and copy the public URL shown on this page.' })
      notify('Browser copy was blocked. Select and copy the public URL shown on this page.', 'warning')
    }
  }

  const postingActions = (row: RecruitmentJobPosting) => rosterDraftRequest(row)
    ? <Space direction="vertical"><Tag color="orange">Draft JD · Unpublished</Tag><Space wrap>
        <Button icon={<EditOutlined />} onClick={event => { event.stopPropagation(); void choosePosting(row) }}>Open hiring request</Button>
        {canDelete ? <RecruitmentDeleteConfirm kind="job-descriptions" recordId={row.jobDescriptionVersionId} reference={row.publicTitle || row.positionTitle} title="Delete this unpublished JD version?" onConfirm={async () => {
          const response = await deleteRecruitmentJobDescription(row.jobDescriptionVersionId)
          if (!response.ok) throw new Error(response.error)
          await loadClient(row.clientId)
        }}><Button danger size="small" icon={<DeleteOutlined />}>Delete JD</Button></RecruitmentDeleteConfirm> : <RecruitmentDeleteUnavailable />}
      </Space></Space>
    : (<div className="candidate-card-actions" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
                  <Space size={6}>
                    {row.status === 'Published' && <Tooltip title="Copy public link"><Button aria-label="Copy public link" size="small" shape="circle" icon={<CopyOutlined />} onClick={event => { event.stopPropagation(); void copyPostingLink(row) }} /></Tooltip>}
                    <PostingStatus status={row.status} />
                  </Space>
                  <Space wrap>
                  <Button icon={<EditOutlined />} onClick={event => { event.stopPropagation(); void choosePosting(row) }}>{canPublish && row.status === 'Draft' ? 'Edit' : 'View'}</Button>
                  {canDelete ? <RecruitmentDeleteConfirm kind="job-postings" recordId={row.id} reference={row.publicTitle || row.positionTitle} title="Delete this job posting?" onConfirm={async () => { const response = await deleteRecruitmentJobPosting(row.id); if (!response.ok) throw new Error(response.error); if (editor?.id === row.id) setEditor(null); await loadClient(row.clientId) }}><Button danger size="small" icon={<DeleteOutlined />}>Delete</Button></RecruitmentDeleteConfirm> : <RecruitmentDeleteUnavailable />}
                  {canPublish && row.status === 'Draft' && <Button type="primary" icon={<RocketOutlined />} loading={quickPublishingId === row.id} onClick={event => { event.stopPropagation(); void publishFromCard(row) }}>Publish</Button>}
                  {canAddCandidate && row.status === 'Published' && <Button type="primary" icon={<UserAddOutlined />} onClick={event => { event.stopPropagation(); navigate(`/recruitment/applications?clientId=${row.clientId}&upload=single&positionId=${row.positionId}&jobPostingId=${row.id}`) }}>Add candidate</Button>}
                </Space></div>)

  return <section className="orchestration-shell posting-manager">
    {!clientScopeManaged && <div className="orchestration-toolbar">
      <div>
        <span className="orchestration-kicker">Approved JD to external careers page</span>
        <h2 className="orchestration-title">Job Postings</h2>
        <p className="orchestration-subtitle">Publish approved roles and manage their public candidate intake.</p>
      </div>
      <Space wrap>
        {!clientScopeManaged && <Select value={clientId} placeholder="Select client" style={{ minWidth: 230 }}
          {...clientSelectProps([...(canViewAllClients ? [{ value: 0, label: 'All clients' }] : []), ...clients.map(clientChoice)])}
          onChange={value => { setClientId(value); setEditor(null); setActionFeedback(null) }} />}
      </Space>
    </div>}

    <Spin spinning={loading}>
      <div className={`posting-workspace-layout${editor ? ' has-editor' : ''}`}>
        {!editor && <section className="candidate-applications-workspace">
            <RecruitmentQuickFilters value={listStatus} onChange={setListStatus} label="Job status filters" metrics={[
              { key: 'All', label: 'All', count: statusCounts.All, tone: 'blue' },
              { key: 'Draft', label: 'Draft', count: statusCounts.Draft, tone: 'orange' },
              { key: 'Published', label: 'Active', count: statusCounts.Published, tone: 'green' },
              { key: 'Closed', label: 'Archived', count: statusCounts.Closed, tone: 'purple' },
            ]} />
          <div className="candidate-applications-layout">
           <div className="candidate-applications-main">
            <div className="candidate-list-toolbar job-list-toolbar"><RecruitmentReportViewMenu /><RecruitmentFilterPanel count={Object.values(jobFilters).filter(Boolean).length} onReset={() => { setJobFilters({}); setListStatus('All'); setSearch(''); setSortOrder('recent') }}>
             {jobFilterDefinitions.map(filter => <label key={filter.key}><span>{filter.label}</span><Select allowClear showSearch optionFilterProp="label" aria-label={filter.label}
               placeholder={`All ${filter.label.toLowerCase()}`} value={jobFilters[filter.key] || undefined}
               options={[...new Set(currentPostings.map(filter.value).filter(Boolean))].sort().map(value => ({ value, label: value }))}
               onChange={value => setJobFilters(current => ({ ...current, [filter.key]: value || '' }))} /></label>)}
           </RecruitmentFilterPanel>
              <Input allowClear prefix={<SearchOutlined />} value={search} onChange={event => setSearch(event.target.value)} placeholder="Search jobs by name or ID" aria-label="Search jobs" />
              <span>Showing <b>{visiblePostings.length}</b> of {currentPostings.length} jobs</span>
              <Select value={sortOrder} onChange={setSortOrder} options={[{ value: 'recent', label: 'Updated: recent first' }, { value: 'oldest', label: 'Updated: oldest first' }]} />
            </div>
            {recordView === 'Table' ? <DataTable fillHeight rows={visiblePostings} hideSearch exportFileName="recruitment-jobs" actionsWidth={280} actions={postingActions} columns={[
              { key: 'publicTitle', label: 'Job', value: row => row.publicTitle || row.positionTitle }, { key: 'positionCode', label: 'Job reference' },
              { key: 'clientName', label: 'Client' }, { key: 'status', label: 'Status', render: row => <PostingStatus status={row.status} /> },
              { key: 'applicationCount', label: 'Candidates' }, { key: 'autoRunAts', label: 'Automatic ATS', render: row => row.autoRunAts ? 'Enabled' : 'Disabled' },
              { key: 'updatedAtUtc', label: 'Updated', value: row => row.updatedAtUtc ? dayjs(row.updatedAtUtc).format('DD MMM YYYY') : '' },
            ]} /> : <div className="candidate-application-list job-application-list">{!visiblePostings.length && <Empty description="No matching jobs." />}{visiblePostings.map(row => {
              const position = positions.find(item => item.id === row.positionId)
              return <article key={row.id} className="candidate-application-card job-application-card" role="button" tabIndex={0} onClick={() => void choosePosting(row)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') void choosePosting(row) }}>
                <Avatar size={38}>{(row.publicTitle || row.positionTitle || 'J').trim().charAt(0).toUpperCase()}</Avatar>
                <div className="candidate-application-copy">
                  <div className="candidate-card-title"><h3>{row.publicTitle || row.positionTitle}</h3><Tag color="blue">ID: {row.positionCode || row.id}</Tag></div>
                <div className="job-card-facts"><Tag color="cyan"><UserAddOutlined /> Total candidates: {position?.candidateCount ?? row.applicationCount}</Tag><Tag>Required: {position?.requiredCandidateCount ?? position?.numberOfPositions ?? '—'}</Tag><Tag color="blue">In panel: {position?.inPanelCount ?? 0}</Tag><Tag color="green">Selected: {position?.selectedCandidateCount ?? 0}</Tag>{position?.pipelineStageName && <Tooltip title={position.pipelineStatus || 'Current vacancy pipeline stage'}><Tag color={recruitmentStageColor(position.pipelineStageType || '', position.pipelineStageName)}><BranchesOutlined /> {position.pipelineStageName}</Tag></Tooltip>}</div>
                {position?.hiringProgress?.pendingReason && <p className="job-card-readiness">{position.hiringProgress.pendingReason}</p>}
                <details className="job-card-details" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
                  <summary>More details</summary>
                  <div className="job-card-facts"><Tag>{position?.employmentType || 'Employment type not set'}</Tag>{row.autoRunAts && <Tag color="purple"><RocketOutlined /> Auto ATS</Tag>}</div>
                  <JobFact icon={<LaptopOutlined />} label="Work mode" value={formatWorkMode(position?.requisitionWorkMode || position?.workMode)} />
                  <RecruitmentHiringProgress progress={position?.hiringProgress} />
                  <small>Updated {row.updatedAtUtc ? dayjs(row.updatedAtUtc).format('DD MMM YYYY') : '—'}</small>
                </details>
                {clientId === 0 && <Typography.Text type="secondary">{row.clientName || `Client #${row.clientId}`}</Typography.Text>}
                </div>
                <div className="job-card-metrics candidate-card-contact">
                  <JobFact icon={<FieldTimeOutlined />} label="Experience" value={formatRecruitmentExperience({ experienceRange: position?.requisitionExperienceRange || position?.experienceRange, summary: position?.jobDescriptionText })} />
                  <JobFact icon={<DollarOutlined />} label="Annual salary" value={formatSalary(position)} />
                  <JobFact icon={<EnvironmentOutlined />} label="Location" value={rosterDraftRequest(row)?.jobLocation || position?.requisitionJobLocation || position?.jobLocation || 'Not specified'} />
                  <JobFact icon={<TeamOutlined />} label="Vacancies" value={position ? `${position.remainingPositions ?? 0} open / ${position.numberOfPositions || position.requisitionNumberOfOpenings || 0} total` : 'Not specified'} />
                </div>
                {postingActions(row)}
              </article>
            })}</div>}
           </div>

          </div>
          {!!historicalPostings.length && <details data-testid="job-posting-history"><summary>Earlier postings / history ({historicalPostings.length})</summary><p>Earlier records and their applications are retained. Pipeline updates do not change published URLs.</p><Space direction="vertical">{historicalPostings.map(row => <Button key={row.id} onClick={() => void choosePosting(row)}>{row.publicTitle || row.positionTitle} · Posting #{row.id} · {row.status}</Button>)}</Space></details>}
        </section>}

        {editor && <div className="posting-editor">
          <Button className="job-back-button" onClick={() => { setEditor(null); setActionFeedback(null); agenticPublishing.cancel() }}>Back to jobs</Button>
          <Card size="small">
            <div className="orchestration-toolbar">
              <Space wrap><PostingStatus status={editor.status} />{editor.applicationCount > 0 && <Badge count={editor.applicationCount} overflowCount={99999} showZero color="#6b4eff" />}</Space>
              <Space wrap>
                {publicUrl && <Button icon={<CopyOutlined />} disabled={actionBusy} onClick={() => void copyLink()}>Copy public link</Button>}
                {editor.status === 'Published' && publicUrl && <Button icon={<GlobalOutlined />} href={publicUrl} target="_blank" rel="noreferrer">Open public page</Button>}
                {canPublish && editor.status === 'Published' && <Button danger icon={<CloseCircleOutlined />} disabled={actionBusy} onClick={unpublishPosting}>Unpublish</Button>}
                {canPublish && (editor.status === 'Draft' || editor.status === 'Closed') && <Button data-testid="job-posting-publish-button" type="primary" icon={<RocketOutlined />} loading={actionBusy && confirmationAction === 'publish'} disabled={actionBusy} onClick={publish}>Publish</Button>}
                {canDelete && editor.id > 0 && <RecruitmentDeleteConfirm kind="job-postings" recordId={editor.id} title="Delete this job posting?" description="Delete linked applications first. This cannot be undone." okText="Delete" okButtonProps={{ danger: true }} onConfirm={async () => { const response = await deleteRecruitmentJobPosting(editor.id); if (!response.ok) throw new Error(response.error); if (response.ok) { setEditor(null); await loadClient(clientId) } }}><Button danger icon={<DeleteOutlined />}>Delete</Button></RecruitmentDeleteConfirm>}
              </Space>
            </div>
            {actionFeedback && <Alert data-testid="job-posting-action-feedback" style={{ marginBottom: 12 }} closable showIcon type={actionFeedback.type} message={actionFeedback.message} description={actionFeedback.description} onClose={() => setActionFeedback(null)} />}
            {editor.id > 0 && !editableStatuses.has(editor.status) && <Alert className="jd-readonly-alert" type="info" showIcon message="Published details are locked" description="Close this posting and create a new posting if the approved JD, form or schedule must change." />}
            <div className="posting-automation-settings">
              <div className="posting-automation-heading"><strong>Application automation</strong><span>These settings apply only to candidates received for this job.</span></div>
              <AutomationToggle disabled={!canPublish} label="Auto run ATS" description="Score each parsed resume automatically and send ATS-qualified candidates to interview scheduling." checked={editor.autoRunAts} busy={actionBusy} onChange={value => void updateAutomationSetting('autoRunAts', value)} />
              <AutomationToggle disabled={!canPublish} label="Enable Resume Parsing" description="Extract candidate details from uploaded resumes. Files are still stored when this is off." checked={editor.enableResumeParsing} busy={actionBusy} onChange={value => void updateAutomationSetting('enableResumeParsing', value)} />
              <AutomationToggle label="Enable AI Parsing" description="Enhance local resume extraction with the configured AI provider." checked={editor.enableAiParsing} busy={actionBusy} disabled={!canPublish || !editor.enableResumeParsing} onChange={value => void updateAutomationSetting('enableAiParsing', value)} />
              <AutomationToggle disabled={!canPublish} label="Email OTP Verification" description="Require candidates to verify their email before opening the public application form." checked={editor.requireEmailOtp} busy={actionBusy} onChange={value => void updateAutomationSetting('requireEmailOtp', value)} />
            </div>
            {publicUrl && <div className="public-link-banner"><GlobalOutlined /><div><Typography.Text type="secondary">{editor.status === 'Published' ? 'Live public candidate URL' : 'Public candidate URL preview'}</Typography.Text><Typography.Link href={publicUrl} target="_blank" rel="noreferrer">{publicUrl} <LinkOutlined /></Typography.Link>{editor.status !== 'Published' && <Typography.Text type="secondary">This URL starts accepting applications only after the posting is published and open.</Typography.Text>}</div></div>}
          </Card>

          <Card size="small" title={<Space><EditOutlined /> Approved role</Space>}>
            <Form layout="vertical" disabled={readOnly}>
              <Row gutter={14}>
                <Col span={24}><Form.Item label="Approved hiring request / position" required><Select value={editor.positionId || undefined} showSearch optionFilterProp="label" placeholder="Select an approved position" onChange={value => void changePosition(value)} options={positions.map(row => ({ value: row.id, label: `${row.positionCode} · ${row.positionTitle} · ${row.department || 'No department'}`, disabled: row.remainingPositions === 0 }))} /></Form.Item></Col>
              </Row>
              {selectedPosition && <Descriptions className="posting-position-summary" size="small" column={{ xs: 1, sm: 2, lg: 4 }}>
                <Descriptions.Item label="Role">{editor.publicTitle || selectedPosition.positionTitle}</Descriptions.Item><Descriptions.Item label="Approved JD">{jobDescriptions.find(row => row.id === editor.jobDescriptionVersionId)?.title || 'Auto-selected'}</Descriptions.Item><Descriptions.Item label="Location">{selectedPosition.jobLocation || '—'}</Descriptions.Item><Descriptions.Item label="Open seats">{selectedPosition.remainingPositions ?? '—'}</Descriptions.Item>
              </Descriptions>}
            </Form>
          </Card>

        </div>}
      </div>
    </Spin>
    <Modal
      width={720}
      open={confirmationAction !== null}
      title={confirmationAction === 'publish' ? 'Publish this job?' : 'Unpublish this job?'}
      okText={confirmationAction === 'publish' ? 'Publish now' : 'Unpublish'}
      okButtonProps={{ danger: confirmationAction === 'close' }}
      confirmLoading={actionBusy}
      cancelButtonProps={{ disabled: actionBusy }}
      closable={!actionBusy}
      maskClosable={!actionBusy}
      onCancel={() => { if (!actionBusy) { setConfirmationAction(null); setQuickPublishTarget(null); setConfirmationError('') } }}
      onOk={() => void (confirmationAction === 'publish' ? confirmPublish() : confirmClose())}
    >
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        {confirmationAction === 'publish' && quickPublishTarget ? <Form layout="vertical">
          <Row gutter={12}>
            <Col xs={24} md={12}><Form.Item label="Opens at"><DatePicker showTime style={{ width: '100%' }} value={quickPublishTarget.opensAtUtc ? dayjs(quickPublishTarget.opensAtUtc) : null} onChange={value => setQuickPublishTarget(current => current ? { ...current, opensAtUtc: value?.toISOString() ?? null } : current)} /></Form.Item></Col>
            <Col xs={24} md={12}><Form.Item label="Closes at"><DatePicker showTime style={{ width: '100%' }} value={quickPublishTarget.closesAtUtc ? dayjs(quickPublishTarget.closesAtUtc) : null} onChange={value => setQuickPublishTarget(current => current ? { ...current, closesAtUtc: value?.toISOString() ?? null } : current)} /></Form.Item></Col>
          </Row>
          <Form.Item label="Candidate application form" required extra="This published form version stays fixed for applicants of this job.">
            <div className="posting-form-picker">
              <Select value={quickPublishTarget.applicationFormVersionId || undefined} allowClear showSearch optionFilterProp="label" placeholder="Select published form" options={applicationFormOptions} onChange={applicationFormVersionId => setQuickPublishTarget(current => current ? { ...current, applicationFormVersionId: applicationFormVersionId ?? null } : current)} />
              {onManageCandidateForms && <Button icon={<FormOutlined />} onClick={onManageCandidateForms}>Create / manage</Button>}
            </div>
          </Form.Item>
        </Form> : <Typography.Text>The public careers link will stop accepting new applications. Existing candidate and pipeline records remain available.</Typography.Text>}
        {actionBusy && <Alert showIcon type="info" message={confirmationAction === 'publish' ? 'Publishing job posting...' : 'Unpublishing job posting...'} description="Please wait for the server response." />}
        {confirmationError && <Alert data-testid="job-posting-confirmation-error" showIcon type="error" message="The action could not be completed" description={confirmationError} />}
      </Space>
    </Modal>
  </section>
}

function PostingStatus({ status }: { status: string }) {
  const color = status === 'Published' ? 'green' : status === 'Closed' ? 'default' : 'gold'
  const label = status === 'Published' ? 'Active' : status === 'Closed' ? 'Archived' : status || 'Draft'
  return <Tag color={color}>{label}</Tag>
}

function JobFact({ icon, label, value }: { icon: ReactNode; label: string; value: string }) {
  return <span className="job-card-metric">{icon}<small>{label}</small><strong title={value}>{value}</strong></span>
}

function formatSalary(position?: RecruitmentPositionOption) {
  return formatPublicJobSalary({
    salaryMin: Number(position?.requisitionSalaryMin || position?.salaryMin || 0),
    salaryMax: Number(position?.requisitionSalaryMax || position?.salaryMax || 0),
    currency: position?.requisitionCurrency || position?.currency || 'INR',
    summary: position?.jobDescriptionText,
  })
}

function formatWorkMode(value?: string) {
  const normalized = (value || '').trim().toLowerCase().replace(/[\s_-]+/g, '')
  if (!normalized) return 'Not specified'
  if (normalized === 'office' || normalized === 'onsite' || normalized === 'workfromoffice') return 'On-site'
  if (normalized === 'remote' || normalized === 'workfromhome') return 'Remote'
  if (normalized === 'hybrid') return 'Hybrid'
  return value!.trim()
}

function blankPosting(clientId: number, positionId = 0, positionTitle = ''): RecruitmentJobPosting {
  return {
    id: 0, clientId, positionId, jobDescriptionVersionId: 0, applicationFormVersionId: null,
    publicSlug: '', publicTitle: positionTitle, status: 'Draft', opensAtUtc: null, closesAtUtc: null,
    maximumApplications: null, applicationCount: 0, autoRunAts: true, enableResumeParsing: true, enableAiParsing: true, requireEmailOtp: true, searchEngineVisible: true, publishedAtUtc: null,
    positionCode: '', positionTitle, clientName: '', candidatePortalReady: false, candidateProofReady: true, candidateProofValidationMessage: '', publicUrl: '',
  }
}

function AutomationToggle({ label, description, checked, busy, disabled = false, onChange }: { label: string; description: string; checked: boolean; busy: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  return <div className="posting-automation-row"><div><strong>{label}</strong><span>{description}</span></div><Switch checked={checked} loading={busy} disabled={busy || disabled} onChange={onChange} /></div>
}

function withPublishDates(posting: RecruitmentJobPosting, positions: RecruitmentPositionOption[]) {
  const position = positions.find(row => row.id === posting.positionId)
  return {
    ...posting,
    opensAtUtc: posting.opensAtUtc || (position?.requestDate ? dayjs(position.requestDate).startOf('day').toISOString() : null),
    closesAtUtc: posting.closesAtUtc || (position?.targetJoiningDate ? dayjs(position.targetJoiningDate).endOf('day').toISOString() : null),
  }
}

function formDefinitionBelongsToClient(row: DynamicFormDefinition, clientId: number) {
  const rowClientId = Number(row.clientId || 0)
  return clientId <= 0 || rowClientId === 0 || rowClientId === clientId
}

function uniqueCurrentPublishedApplicationFormVersionId(forms: DynamicFormDefinition[], clientId: number) {
  const ids = [...new Set(forms
    .filter(row => row.status?.toLowerCase() === 'active' && formDefinitionBelongsToClient(row, clientId) && row.currentPublishedVersionId)
    .map(row => Number(row.currentPublishedVersionId))
    .filter(id => Number.isFinite(id) && id > 0))]
  return ids.length === 1 ? ids[0] : null
}

function validatePosting(row: RecruitmentJobPosting, publishing: boolean) {
  if (!row.positionId) return 'Select an open position.'
  if (!row.jobDescriptionVersionId) return 'Select an approved job-description version.'
  if (!row.publicTitle.trim()) return 'Enter the public job title.'
  if (row.opensAtUtc && row.closesAtUtc && !dayjs(row.closesAtUtc).isAfter(dayjs(row.opensAtUtc))) return 'Closing date must be after the opening date.'
  if (publishing && !row.applicationFormVersionId) return 'Select a published candidate application form before publishing.'
  if (publishing && row.closesAtUtc && !dayjs(row.closesAtUtc).isAfter(dayjs())) return 'Closing date must be in the future.'
  return ''
}

function validatePublishing(
  row: RecruitmentJobPosting,
  publicUrl: string,
) {
  const issues: string[] = []
  if (!row.id) issues.push('Save the posting draft before publishing.')
  if (!['Draft', 'Closed'].includes(row.status)) issues.push('Only a draft or closed posting can be published.')
  if (!row.positionId) issues.push('Select an open position.')
  if (!row.jobDescriptionVersionId) issues.push('Select an approved job-description version.')
  if (!row.publicTitle.trim()) issues.push('Enter the public job title.')
  if (!row.applicationFormVersionId) issues.push('Select a published candidate application form.')
  if (row.opensAtUtc && row.closesAtUtc && !dayjs(row.closesAtUtc).isAfter(dayjs(row.opensAtUtc))) issues.push('Closing date must be after the opening date.')
  if (row.closesAtUtc && !dayjs(row.closesAtUtc).isAfter(dayjs())) issues.push('Closing date must be in the future.')
  if (!row.candidatePortalReady || !publicUrl) issues.push('Configure the client subdomain in Settings > Clients before publishing.')
  if (row.candidateProofReady === false) issues.push(row.candidateProofValidationMessage || 'Add each configured certification proof upload to exactly one published candidate form.')
  return issues
}

async function copyText(value: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value)
    return
  }
  const input = document.createElement('textarea')
  input.value = value
  input.setAttribute('readonly', '')
  input.style.position = 'fixed'
  input.style.opacity = '0'
  document.body.appendChild(input)
  input.select()
  const copied = document.execCommand('copy')
  input.remove()
  if (!copied) throw new Error('Copy command was rejected.')
}
